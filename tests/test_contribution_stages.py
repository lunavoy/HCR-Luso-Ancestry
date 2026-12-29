"""Segmentar, Lapidar e Contextualizar (docs/human/product/etapas-e-niveis-de-contribuicao.md)."""
from __future__ import annotations

import json
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from app.backend.app.api import contextualizar, lapidar, pages, records, segmentar
from app.backend.app.core import contribution_rules as rules
from app.backend.app.core import line_review, reading
from app.backend.app.core.auth import current_user, require_workspace_access
from app.backend.app.core.segmentation_review import consensus_weights
from app.backend.app.main import app

T0 = datetime(2026, 12, 3, tzinfo=timezone.utc)


def person(level: str, name: str | None = None):
    meta = {"workspace_admin": True} if level == "admin" else {"workspace_level": level}
    return SimpleNamespace(id=name or f"{level}-{uuid4().hex[:6]}", app_metadata=meta, is_anonymous=False)


def test_context_selection_preserves_attached_punctuation():
    text = "Nº15 Vale Passos, Santa Valha. N°20 encomendad° continua_"
    tokens = reading.context_tokens(text)
    assert [token["text"] for token in tokens] == [
        "Nº15", "Vale", "Passos,", "Santa", "Valha.", "N°20", "encomendad°", "continua_",
    ]
    state = {"lines": [{"id": "line", "page_id": "page", "validated": True,
                        "version": {"id": "version", "text": text}}]}
    payload = contextualizar.MentionIn(field_name="place", line_id="line",
                                        transcription_id="version", token_start=1, token_end=2,
                                        tokenization="context")
    selected, = contextualizar._segments_of(payload, state)
    assert selected["text"] == "Vale Passos,"
    # Marcações antigas conservam o intervalo original, mesmo com novos índices.
    bounds = contextualizar._segment_bounds({"token_start": 1, "token_end": 2}, text)
    assert bounds is not None and text[bounds[0]:bounds[1]] == "Vale Passos,"
    assert [token["text"] for token in reading.context_tokens("D. d’ Reverendᵒ Santa-Valha , fim.")] == [
        "D.", "d’", "Reverendᵒ", "Santa-Valha", ",", "fim.",
    ]


# ---------------------------------------------------------------------------
# Regras puras.
# ---------------------------------------------------------------------------

def test_levels_are_cumulative_and_admin_is_separate():
    videira, cacho, vinho, admin = (person(x) for x in ("videira", "cacho", "vinho", "admin"))
    assert [rules.weight_of(u) for u in (videira, cacho, vinho, admin)] == [2, 5, 10, 10]
    assert rules.can(videira, "lapidar.word") and not rules.can(videira, "lapidar.line")
    assert rules.can(cacho, "lapidar.line") and not rules.can(cacho, "lapidar.gabarito")
    assert not rules.can(vinho, "lapidar.gabarito") and rules.can(vinho, "segment.composition")
    assert not rules.can(cacho, "context.hypothesis") and rules.can(admin, "context.hypothesis")
    assert "father_name" not in rules.allowed_fields(videira) and "father_name" in rules.allowed_fields(cacho)
    assert {"baptized_given_name", "event_datetime", "birth_datetime", "place"} <= set(rules.allowed_fields(videira))
    with pytest.raises(HTTPException) as refused:
        rules.require_field(videira, "godmother_name")
    assert refused.value.status_code == 403
    with pytest.raises(HTTPException):
        rules.require_field(cacho, "deceased_name", "baptism")   # não se aplica a batismo


def _vote(actor, line, version, decision="confirmed", weight=None, minutes=0, order=0):
    return {"id": order, "line_id": line, "transcription_id": version, "user_id": actor,
            "decision": decision, "weight": weight, "created_at": (T0 + timedelta(minutes=minutes)).isoformat()}


def test_line_votes_reach_nine_ten_eleven_and_keep_one_active_vote_per_account():
    rows = [_vote("c1", "L", "v1", weight=5, minutes=1, order=1),
            _vote("w1", "L", "v1", weight=2, minutes=2, order=2),
            _vote("w2", "L", "v1", weight=2, minutes=3, order=3)]
    assert sum(line_review.line_votes(rows)["v1"].values()) == 9
    rows.append(_vote("w3", "L", "v1", weight=2, minutes=4, order=4))
    assert sum(line_review.line_votes(rows)["v1"].values()) == 11
    # Repetir a confirmação conserva um único voto.
    rows.append(_vote("w3", "L", "v1", weight=2, minutes=5, order=5))
    assert sum(line_review.line_votes(rows)["v1"].values()) == 11
    # Trocar a confirmação por dúvida retira o voto da soma.
    rows.append(_vote("c1", "L", "v1", decision="ambiguity_marked", minutes=6, order=6))
    assert sum(line_review.line_votes(rows)["v1"].values()) == 6
    assert line_review.doubters(rows) == {"L": {"c1"}}
    # Reconfirmar depois (evento de leitura) devolve o voto.
    events = [{"event": "line", "actor": "c1", "line_id": "L", "transcription_id": "v1", "decision": "confirmed",
               "weight": 5, "at": (T0 + timedelta(minutes=7)).isoformat(), "order": 1}]
    assert sum(line_review.line_votes(rows, events)["v1"].values()) == 11
    assert line_review.doubters(rows, events) == {}


def test_legacy_votes_without_weight_count_as_videira():
    rows = [_vote(f"p{i}", "L", "v1", order=i, minutes=i) for i in range(3)]
    assert sum(line_review.line_votes(rows)["v1"].values()) == 6


def test_weighted_geometry_needs_ten_and_legacy_three_people_are_not_enough():
    items = [{"id": "L", "stage": "lines", "signature": "s"}]

    def decision(actor, weight=None, status="confirmed", signature="s"):
        event = {"event": "decision", "actor": actor, "stage": "lines", "id": "L", "status": status, "signature": signature}
        if weight is not None:
            event["weight"] = weight
        return event
    legacy = [decision(f"p{i}") for i in range(3)]
    assert consensus_weights(items, legacy)[("lines", "L")] == 6
    five = [decision(f"w{i}", 2) for i in range(5)]
    assert consensus_weights(items, five)[("lines", "L")] == 10
    assert consensus_weights(items, [decision("v", 10)])[("lines", "L")] == 10
    changed = [decision("v", 10, signature="old")]
    assert consensus_weights(items, changed).get(("lines", "L"), 0) == 0
    assert consensus_weights(items, [decision("v", 10), decision("v", 10, "uncertain")]).get(("lines", "L"), 0) == 0


def test_tokens_select_the_second_occurrence_and_keep_spacing_and_punctuation():
    text = "a pedra  e a pedra."
    found = reading.tokens(text)
    assert [t["text"] for t in found] == ["a", "pedra", "e", "a", "pedra."]
    assert reading.replace_token(text, 4, "Pedro.") == "a pedra  e a Pedro."
    assert reading.replace_token(text, 1, "Pedro") == "a Pedro  e a pedra."
    segments = reading.diff_segments("no mez de Maio.", "no mes de maio")
    assert any(s["op"] != "equal" and "z" in s["a"] for s in segments)
    assert any(s["op"] != "equal" and s["a"] == "." for s in segments)


# ---------------------------------------------------------------------------
# API com banco simulado.
# ---------------------------------------------------------------------------

def save_content(db, params):
    rid = params["rid"]
    for table, fields in [("record_content",params["common_fields"]),
                          (params["kind"]+"_record_content",params["specific_fields"])]:
        if fields:
            Query(db,table).upsert(dict(fields,record_id=rid),on_conflict="record_id").execute()
    for subject in params["subjects"]:
        Query(db,"record_persons").upsert(dict(subject,record_id=rid,person_id=subject["new_id"]),
                                           on_conflict="record_id,seq").execute()
    return SimpleNamespace(execute=lambda: SimpleNamespace(data=None))


class Query:
    def __init__(self, db, table):
        self.db, self.table, self.filters, self.payload, self.mode = db, table, [], None, "select"
        self.orders, self.bounds, self.maximum = [], None, None

    def select(self, *args, **kwargs): return self
    def eq(self, key, value): self.filters.append(lambda r: r.get(key) == value); return self
    def is_(self, key, value): self.filters.append(lambda r: r.get(key) is None if value == "null" else r.get(key) == value); return self
    def in_(self, key, values): self.filters.append(lambda r: r.get(key) in values); return self

    def contains(self, key, value):
        needles = json.loads(value) if isinstance(value, str) else value
        self.filters.append(lambda r: any(all(item.get(k) == v for k, v in needle.items())
                                          for item in r.get(key, []) for needle in needles))
        return self

    def order(self, key, desc=False): self.orders.append((key, desc)); return self
    def range(self, a, b): self.bounds = (a, b); return self
    def limit(self, n): self.maximum = n; return self
    def insert(self, payload): self.payload, self.mode = payload, "insert"; return self
    def update(self, payload): self.payload, self.mode = payload, "update"; return self
    def delete(self): self.mode = "delete"; return self

    def upsert(self, payload, on_conflict="", ignore_duplicates=False):
        self.payload, self.mode, self.conflict = payload, "upsert", [c for c in on_conflict.split(",") if c]
        self.ignore_duplicates = ignore_duplicates
        return self

    def execute(self):
        rows = self.db.setdefault(self.table, [])
        if self.mode == "upsert":
            items = self.payload if isinstance(self.payload, list) else [self.payload]
            result = []
            for item in items:
                found = next((r for r in rows if self.conflict and all(r.get(c) == item.get(c) for c in self.conflict)), None)
                if found is not None and self.ignore_duplicates:
                    continue
                if found is None:
                    found = {"id": item.get("id") or len(rows) + 1}
                    rows.append(found)
                found.update(deepcopy(item))
                result.append(deepcopy(found))
            return SimpleNamespace(data=result)
        if self.mode == "insert":
            items = self.payload if isinstance(self.payload, list) else [self.payload]
            created = []
            for item in items:
                value = {"id": item.get("id") or len(rows) + 1, "created_at": datetime.now(timezone.utc).isoformat(),
                         **deepcopy(item)}
                rows.append(value)
                created.append(deepcopy(value))
            return SimpleNamespace(data=created)
        matched = [r for r in rows if all(test(r) for test in self.filters)]
        if self.mode == "update":
            for row in matched:
                row.update(deepcopy(self.payload))
            return SimpleNamespace(data=deepcopy(matched))
        if self.mode == "delete":
            self.db[self.table] = [r for r in rows if r not in matched]
            return SimpleNamespace(data=deepcopy(matched))
        for key, desc in reversed(self.orders):
            matched.sort(key=lambda r: (r.get(key) is None, r.get(key) or 0), reverse=desc)
        if self.bounds:
            matched = matched[self.bounds[0]:self.bounds[1] + 1]
        if self.maximum is not None:
            matched = matched[:self.maximum]
        return SimpleNamespace(data=deepcopy(matched))


BOOK, PAGE, CAPTURE = "book", "page", "cap"
RECORD, NEIGHBOUR, L1, L2, N1, MAIN, SIGN, OTHER = (str(uuid4()) for _ in range(8))
POLY = [[0, 0], [100, 0], [100, 20], [0, 20]]


@pytest.fixture
def world(monkeypatch):
    db = {
        "records": [{"id": RECORD, "document_id": BOOK, "record_type": "baptism", "is_verified": False},
                    {"id": NEIGHBOUR, "document_id": BOOK, "record_type": "baptism", "is_verified": False}],
        "regions": [{"id": MAIN, "capture_id": CAPTURE, "region_type": "main_text", "record_id": RECORD,
                     "reading_order": 1, "polygon": POLY},
                    {"id": SIGN, "capture_id": CAPTURE, "region_type": "signature", "record_id": RECORD,
                     "reading_order": 2, "polygon": POLY},
                    {"id": OTHER, "capture_id": CAPTURE, "region_type": "main_text", "record_id": NEIGHBOUR,
                     "reading_order": 3, "polygon": POLY}],
        "face_captures": [{"id": CAPTURE, "image_id": PAGE}],
        "images": [{"id": PAGE, "document_id": BOOK, "digital_order": 1, "width": 100, "height": 100}],
        "lines": [{"id": L1, "region_id": MAIN, "polygon": POLY, "baseline": [], "reading_order": 1,
                   "is_verified": False, "is_ambiguous": False},
                  {"id": L2, "region_id": SIGN, "polygon": POLY, "baseline": [], "reading_order": 1,
                   "is_verified": False, "is_ambiguous": False},
                  {"id": N1, "region_id": OTHER, "polygon": POLY, "baseline": [], "reading_order": 1,
                   "is_verified": False, "is_ambiguous": False}],
        "line_transcriptions": [
            {"id": "t1", "line_id": L1, "text": "baptisei a pedra filho de pedra", "source": "htr", "is_current": True,
             "is_verified": False, "created_at": T0.isoformat()},
            {"id": "t2", "line_id": L2, "text": "O Abbade Jayme", "source": "htr", "is_current": True,
             "is_verified": False, "created_at": T0.isoformat()},
            {"id": "tn", "line_id": N1, "text": "outro assento", "source": "htr", "is_current": True,
             "is_verified": False, "created_at": T0.isoformat()}],
        "words": [], "line_validation_events": [], "workspace_changes": [], "record_field_mentions": [],
        "record_persons": [], "record_content": [], "baptism_record_content": [], "persons": [], "documents": [{"id": BOOK, "title": "Livro de teste", "metadata": {"parish": "Tinhela"}}],
        "workspace_profiles": [],
    }
    def content_rpc(name, params):
        if name != "save_record_event":
            raise APIError({"code": "PGRST202", "message": "RPC ausente no banco simulado"})
        return save_content(db, params)
    client = SimpleNamespace(table=lambda name: Query(db, name), rpc=content_rpc)
    select_in = lambda table, column, ids, select="*", **kw: deepcopy(  # noqa: E731
        [r for r in db.get(table, []) if r.get(column) in set(ids)])
    # Nenhum teste pode alcançar o Supabase real: todos os módulos usam o banco simulado.
    for module in (pages, records):
        monkeypatch.setattr(module, "_client", lambda: client)
        monkeypatch.setattr(module, "_select_in", select_in)
    monkeypatch.setattr(records, "_record_contents", lambda ids: {})
    monkeypatch.setattr("app.backend.app.core.supabase_client.get_supabase_client",
                        lambda: (_ for _ in ()).throw(AssertionError("acesso ao Supabase real em teste")))
    monkeypatch.setattr(pages, "_image", lambda image_id: deepcopy(next(i for i in db["images"] if i["id"] == image_id)))
    monkeypatch.setattr(pages, "with_image_urls", lambda rows: [{**r, "image_url": "https://example.test/p.jpg"} for r in rows])
    monkeypatch.setattr(pages, "_record_contents", lambda ids: {})
    monkeypatch.setattr(pages, "document_metadata_context",
                        lambda document_id: ({"id": BOOK, "metadata": {"parish": "Tinhela"}}, None, None))
    state = {"user": person("videira", "ana")}
    app.dependency_overrides[current_user] = lambda: state["user"]
    app.dependency_overrides[require_workspace_access] = lambda: state["user"]
    try:
        yield db, state, TestClient(app)
    finally:
        app.dependency_overrides.clear()


def current_text(db, line_id):
    return next(r for r in db["line_transcriptions"] if r["line_id"] == line_id and r["is_current"])


@pytest.mark.parametrize("same_page", [True, False])
def test_lapidar_moves_line_into_empty_area_without_changing_reading(world, same_page):
    db, state, session = world
    state["user"] = person("admin")
    db["regions"][0]["region_type"] = "record"
    db["regions"][1]["region_type"] = "record_number"
    db["lines"][0]["is_verified"] = True
    db["lines"][1]["region_id"] = OTHER
    original = deepcopy(current_text(db, L1))
    if not same_page:
        db["face_captures"].append({"id": "cap2", "image_id": "page2"})
        db["images"].append({"id": "page2", "document_id": BOOK, "digital_order": 2})
        db["regions"][1]["capture_id"] = "cap2"
    result = session.post(f"/api/contextualizar/records/{RECORD}/order?compact=true", json={
        "areas": [MAIN, SIGN], "lines": {MAIN: [], SIGN: [L1]},
        "expected_lines": {MAIN: [L1], SIGN: []},
    })
    assert result.status_code == (200 if same_page else 422), result.text
    assert db["lines"][0]["region_id"] == (SIGN if same_page else MAIN)
    assert db["lines"][0]["is_verified"]
    assert current_text(db, L1) == original


def test_marriage_age_keeps_evidence_and_new_value_does_not_inherit_votes(world, monkeypatch):
    db, state, session = world
    db["records"][0]["record_type"] = "marriage"
    db["lines"][0]["is_verified"] = True
    db["line_transcriptions"][0]["text"] = "da idade de trinta annos"
    monkeypatch.setattr(contextualizar, "_book_parish", lambda _: None)

    def store(name, params):
        if name == rules.EVENTS_RPC:
            raise APIError({"code": "PGRST202", "message": "RPC indisponível no banco simulado"})
        if name == "save_record_event":
            return save_content(db, params)
        assert name == "store_marriage_mention"
        Query(db, "record_field_mentions").insert(params["mention_rows"]).execute()
        return Query(db, "workspace_changes").insert({
            "page_id": params["image_id"], "user_id": params["actor_id"], "changes": [params["event"]],
        })

    monkeypatch.setattr(pages._client(), "rpc", store, raising=False)
    route = f"/api/contextualizar/records/{RECORD}/mentions"
    payload = {"field_name": "spouse_b_age", "line_id": L1, "transcription_id": "t1",
               "token_start": 3, "token_end": 4, "occurrence": "primary"}
    state["user"] = person("admin")
    assert session.post(route, json=payload).status_code == 422
    result = session.post(route, json={**payload, "normalized_value": {"age_years": 30}})
    assert result.status_code == 200, result.text
    original, = result.json()["context"]["mentions"]
    assert original["text"] == "trinta annos"
    assert original["normalized_value"]["value"] == 30
    assert original["status"] == "validated"
    state["user"] = person("cacho")
    result = session.post(route, json={**payload, "normalized_value": {"age_years": 31}})
    assert result.status_code == 200, result.text
    values = {item["normalized_value"]["value"]: item["status"] for item in result.json()["context"]["mentions"]}
    assert values == {30: "validated", 31: "pending"}


@pytest.mark.parametrize("kind", ["baptism", "marriage", "death"])
def test_indirect_events_and_age(world, monkeypatch, kind):
    db, state, session = world
    state["user"] = person("admin")
    db["records"][0]["record_type"] = kind
    db["lines"][0]["is_verified"] = True
    db["line_transcriptions"][0]["text"] = "Abel trinta anos natural de Borbella"
    monkeypatch.setattr(contextualizar, "_book_parish", lambda _: None)
    def store(name, params):
        if name == rules.EVENTS_RPC:
            raise APIError({"code": "PGRST202", "message": "RPC indisponível"})
        if name == "save_record_event":
            return save_content(db, params)
        assert name == "store_marriage_mention"
        Query(db, "record_field_mentions").insert(params["mention_rows"]).execute()
        return Query(db, "workspace_changes").insert({
            "page_id": params["image_id"], "user_id": params["actor_id"], "changes": [params["event"]]})
    monkeypatch.setattr(pages._client(), "rpc", store, raising=False)
    route = f"/api/contextualizar/records/{RECORD}"
    base = dict(line_id=L1, transcription_id="t1", occurrence="primary")
    result = session.post(route + "/mentions", json=dict(base, field_name="person_name", note="Pessoa",
                          token_start=0, token_end=0))
    assert result.status_code == 200, result.text
    subject = result.json()["context"]["mentions"][0]["id"]
    base["subjects"] = [subject]
    result = session.post(route + "/mentions/batch", json={"mentions": [
        dict(base, field_name="person_age", token_start=1, token_end=2, normalized_value={"age_years": 30}),
        dict(base, field_name="mentioned_birth", token_start=3, token_end=5)]})
    assert result.json()["saved"] == 2, result.text
    mentions = {m["field_name"]: m for m in session.get(route).json()["mentions"]}
    assert mentions["person_age"]["normalized_value"]["value"] == 30
    assert mentions["mentioned_birth"]["subjects"] == [subject]
    assert mentions["mentioned_birth"]["text"] == "natural de Borbella"


def test_context_birth_place_links_a_locality_without_replacing_the_excerpt(world, monkeypatch):
    db, state, session = world
    place_id = "4297ca35-757b-4548-a84e-694dd322d545"
    db["places"] = [{"id": place_id, "name": "Lama de Arcos", "kind": "aldeia"}]
    db["lines"][0]["is_verified"] = True
    db["line_transcriptions"][0]["text"] = "nasceu em Lama d'Arcos"
    monkeypatch.setattr(contextualizar, "_book_parish", lambda _: {"address": "Santa Eulália, Santa Valha"})
    def store(name, params):
        if name == rules.EVENTS_RPC:
            raise APIError({"code": "PGRST202", "message": "RPC indisponível no banco simulado"})
        if name == "save_record_event":
            return save_content(db, params)
        assert name == "store_marriage_mention"
        Query(db, "record_field_mentions").insert(params["mention_rows"]).execute()
        return Query(db, "workspace_changes").insert({
            "page_id": params["image_id"], "user_id": params["actor_id"], "changes": [params["event"]],
        })

    monkeypatch.setattr(pages._client(), "rpc", store, raising=False)
    state["user"] = person("admin")
    result = session.post(f"/api/contextualizar/records/{RECORD}/mentions/batch", json={"mentions": [{
        "field_name": "birth_place", "line_id": L1, "transcription_id": "t1", "token_start": 2, "token_end": 3,
        "occurrence": "primary", "normalized_value": {"place_id": place_id},
    }]})
    assert result.status_code == 200, result.text
    assert result.json()["saved"] == 1, result.text
    context = result.json()["context"]
    mention, = context["mentions"]
    assert mention["text"] == "Lama d'Arcos"
    assert mention["normalized_value"] == {"kind": "place", "value": place_id, "label": "Lama de Arcos"}
    assert context["book_place"] == "Santa Eulália, Santa Valha"


def test_context_residence_links_three_people_to_one_place_and_one_excerpt(world, monkeypatch):
    db, state, session = world
    place_id = "4297ca35-757b-4548-a84e-694dd322d545"
    db["places"] = [{"id": place_id, "name": "Santa Valha", "kind": "freguesia"}]
    db["lines"][0]["is_verified"] = True
    db["line_transcriptions"][0]["text"] = "Maria António Júlia moradores nesta freguesia"
    monkeypatch.setattr(contextualizar, "_book_parish", lambda _: None)

    def store(name, params):
        if name == rules.EVENTS_RPC:
            raise APIError({"code": "PGRST202", "message": "RPC indisponível no banco simulado"})
        if name == "save_record_event":
            return save_content(db, params)
        assert name == "store_marriage_mention"
        Query(db, "record_field_mentions").insert(params["mention_rows"]).execute()
        return Query(db, "workspace_changes").insert({
            "page_id": params["image_id"], "user_id": params["actor_id"], "changes": [params["event"]],
        })

    monkeypatch.setattr(pages._client(), "rpc", store, raising=False)
    state["user"] = person("admin")
    route = f"/api/contextualizar/records/{RECORD}/mentions/batch"
    source = {"line_id": L1, "transcription_id": "t1"}
    names = [{"field_name": field, **source, "token_start": i, "token_end": i, "occurrence": "primary"}
             for i, field in enumerate(("baptized_given_name", "father_name", "mother_name"))]
    result = session.post(route, json={"mentions": names})
    assert result.json()["saved"] == 3, result.text
    subjects = [mention["id"] for mention in result.json()["context"]["mentions"]]
    fields = {field["name"]: field for field in result.json()["context"]["fields"]}
    assert fields["person_residence"]["category"] == "attribute"
    residence = {"field_name": "person_residence", **source, "token_start": 3, "token_end": 5,
                 "normalized_value": {"place_id": place_id}, "subjects": subjects}
    result = session.post(route, json={"mentions": [residence, {**residence, "subjects": subjects[::-1]}]})
    assert result.json()["saved"] == 2, result.text
    mention, = [item for item in result.json()["context"]["mentions"] if item["field_name"] == "person_residence"]
    assert mention["status"] == "validated"
    assert mention["text"] == "moradores nesta freguesia"
    assert set(mention["subjects"]) == set(subjects)
    assert mention["normalized_value"]["value"] == place_id
    refused = session.post(route, json={"mentions": [{**residence, "subjects": [place_id]}]})
    assert refused.json()["saved"] == 0
    absence = session.post(route, json={"mentions": [{"field_name": "person_occupation", "availability": "not_stated"}]})
    assert absence.json()["context"]["availability"] == {"person_occupation": "not_stated"}
    assert "legitimacy_status" in contextualizar.essential_fields("baptism")
    signature = {"field_name": "signer", **source, "token_start": 1, "token_end": 1, "occurrence": "primary"}
    response = session.post(route, json={"mentions": [signature]})
    assert response.json()["saved"] == 0
    response = session.post(route, json={"mentions": [{**signature, "subjects": subjects[:2]}]})
    assert response.json()["saved"] == 0
    response = session.post(route, json={"mentions": [{**signature, "subjects": subjects[:1]}]})
    assert response.json()["saved"] == 1, response.text
    saved = next(item for item in response.json()["context"]["mentions"] if item["field_name"] == "signer")
    assert saved["subjects"] == subjects[:1]
    birthplace = {**residence, "field_name": "person_birth_place", "subjects": subjects[:1]}
    result = session.post(route, json={"mentions": [birthplace]})
    assert result.json()["saved"] == 1, result.text
    marked = next(item for item in result.json()["context"]["mentions"] if item["field_name"] == "person_birth_place")
    assert marked["subjects"] == subjects[:1]
    assert marked["normalized_value"]["value"] == place_id
    refused = session.post(route, json={"mentions": [{**birthplace, "subjects": subjects}]})
    assert refused.json()["saved"] == 0

    inferred_birthplace = {
        "field_name": "person_birth_place", "place_source": "inferred", "occurrence": "primary",
        "normalized_value": {"place_id": place_id}, "subjects": subjects[:1],
    }
    result = session.post(route, json={"mentions": [inferred_birthplace, inferred_birthplace]})
    assert result.json()["saved"] == 2, result.text
    inferred, = [item for item in result.json()["context"]["mentions"] if item["place_source"] == "inferred"]
    assert inferred["text"] == "Santa Valha"
    assert inferred["subjects"] == subjects[:1]
    assert inferred["normalized_value"]["value"] == place_id
    assert inferred["status"] == "validated" and inferred["segments"] == [] and inferred["line_id"] is None
    assert "person_birth_place" not in result.json()["context"]["availability"]


def test_context_saves_selected_words_as_one_excerpt_with_an_ellipsis(world, monkeypatch):
    db, state, session = world
    db["lines"][0]["is_verified"] = True
    db["line_transcriptions"][0]["text"] = "naturaes recebidos parochianos e moradores nesta freguesia"
    monkeypatch.setattr(contextualizar, "_book_parish", lambda _: None)
    state["user"] = person("admin")
    route = f"/api/contextualizar/records/{RECORD}"
    spans = [{"line_id": L1, "transcription_id": "t1", "token_start": start, "token_end": end}
             for start, end in [(0, 0), (3, 6)]]
    saved = session.post(f"{route}/mentions", json={"field_name": "family_residence",
                         "tokenization": "context", "allow_gaps": True, "segments": spans})
    assert saved.status_code == 200, saved.text
    mention, = [m for m in session.get(route).json()["mentions"] if m["field_name"] == "family_residence"]
    assert mention["text"] == "naturaes [...] e moradores nesta freguesia"
    assert [(s["token_start"], s["token_end"]) for s in mention["segments"]] == [(0, 0), (3, 6)]


def test_context_source_inconsistency_preserves_literal_and_validates_interpreted_sex(world, monkeypatch):
    db, state, session = world
    db["lines"][0]["is_verified"] = True
    db["line_transcriptions"][0]["text"] = "do sexo feminino"
    monkeypatch.setattr(contextualizar, "_book_parish", lambda _: None)
    state["user"] = person("admin")
    route = f"/api/contextualizar/records/{RECORD}"
    payload = {"field_name": "baptized_gender", "line_id": L1, "transcription_id": "t1",
               "token_start": 2, "token_end": 2, "occurrence": "primary"}
    original = session.post(f"{route}/mentions", json={**payload, "documented_sex": "feminino"})
    assert original.status_code == 200, original.text
    assert session.post(f"{route}/mentions", json={**payload, "source_inconsistency": True}).status_code == 422
    state["user"] = person("videira", "ana")
    correction = session.post(f"{route}/mentions/batch", json={"mentions": [{
        **payload, "documented_sex": "masculino", "source_inconsistency": True,
    }]})
    assert correction.status_code == 200, correction.text
    assert correction.json()["saved"] == 1
    proposed, = [item for item in correction.json()["context"]["mentions"] if item["source_inconsistency"]]
    assert proposed["status"] == "pending"
    assert db["baptism_record_content"][0]["baptized_gender"] == "feminino"
    state["user"] = person("admin")
    decision = session.post(f"/api/contextualizar/mentions/{proposed['id']}/decision", json={"decision": "confirmed"})
    assert decision.status_code == 200, decision.text
    context = session.get(route).json()
    marked, = [item for item in context["mentions"] if item["source_inconsistency"]]
    assert marked["primary"] and marked["status"] == "validated"
    assert marked["text"] == "feminino" and marked["documented_sex"] == "masculino"
    assert marked["segments"] == [{"line_id": L1, "token_start": 2, "token_end": 2}]
    assert current_text(db, L1)["text"] == "do sexo feminino"
    assert context["content"]["baptized_gender"] == "masculino"
    assert db["baptism_record_content"][0]["baptized_gender"] == "masculino"


def test_record_reunites_its_lines_and_excludes_the_neighbour(world):
    db, state, session = world
    value = session.get(f"/api/lapidar/records/{RECORD}").json()
    assert [l["id"] for l in value["lines"]] == [L1, L2]
    assert value["summary"] == {**value["summary"], "total": 2, "validated": 0, "first_pending": L1,
                                "ready_for_context": False}
    assert "weight" not in value["lines"][0]   # números só para a administração


def test_videira_corrects_only_the_selected_occurrence_once_and_cannot_confirm_the_line(world):
    db, state, session = world
    route = f"/api/lapidar/lines/{L1}/word"
    response = session.post(route, json={"base_transcription_id": "t1", "token_index": 5, "text": "Pedro"})
    assert response.status_code == 200, response.text
    new = current_text(db, L1)
    assert new["text"] == "baptisei a pedra filho de Pedro" and new["author_level"] == "videira"
    assert not any(r["is_current"] for r in db["line_transcriptions"] if r["id"] == "t1")
    word_events = [e for row in db["workspace_changes"] for e in row["changes"] if e.get("event") == "word"]
    assert len(word_events) == 1 and word_events[0]["weight"] == 2 and word_events[0]["target"] == "t5"
    # Repetir a confirmação não gera outra contribuição.
    again = session.post(route, json={"base_transcription_id": new["id"], "token_index": 5, "text": "Pedro"})
    assert again.status_code == 200
    assert len([e for row in db["workspace_changes"] for e in row["changes"] if e.get("event") == "word"]) == 1
    # Base antiga: conflito com o estado atual, sem gravar.
    stale = session.post(route, json={"base_transcription_id": "t1", "token_index": 2, "text": "Pedra"})
    assert stale.status_code == 409 and stale.json()["current"]["version"]["id"] == new["id"]
    # A Videira não substitui nem confirma a linha inteira.
    refused = session.post(f"/api/lapidar/lines/{L1}/line", json={"base_transcription_id": new["id"]})
    assert refused.status_code == 403
    assert db["line_validation_events"] == []


def test_five_videiras_validate_a_word_but_not_the_line(world):
    db, state, session = world
    for i in range(5):
        state["user"] = person("videira", f"v{i}")
        base = current_text(db, L1)["id"]
        assert session.post(f"/api/lapidar/lines/{L1}/word",
                            json={"base_transcription_id": base, "token_index": 2, "text": "Pedro"}).status_code == 200
    state["user"] = person("admin", "adm")
    line = session.get(f"/api/lapidar/records/{RECORD}").json()["lines"][0]
    assert line["tokens"][2]["text"] == "Pedro" and line["tokens"][2]["validated"] and line["tokens"][2]["weight"] == 10
    assert not line["tokens"][4]["validated"] and not line["validated"]


def test_two_cachos_validate_a_line_edited_without_justification(world):
    db, state, session = world
    state["user"] = person("cacho", "c1")
    first = session.post(f"/api/lapidar/lines/{L2}/line", json={"base_transcription_id": "t2", "text": "O Abbade Jayme."})
    assert first.status_code == 200 and "Aguardando" in first.json()["message"]
    version = current_text(db, L2)
    assert version["text"] == "O Abbade Jayme." and version["justification"] is None
    state["user"] = person("cacho", "c2")
    second = session.post(f"/api/lapidar/lines/{L2}/line", json={"base_transcription_id": version["id"]})
    assert second.status_code == 200 and second.json()["message"] == "Linha validada."
    assert next(l for l in db["lines"] if l["id"] == L2)["is_verified"] is True


def test_vinho_can_correct_a_legacy_gabarito_and_confirm_with_normal_weight(world):
    db, state, session = world
    state["user"] = person("cacho", "c1")
    assert session.post(f"/api/lapidar/lines/{L1}/line", json={"base_transcription_id": "t1", "gabarito": True}).status_code == 403
    state["user"] = person("admin", "adm")
    fixed = session.post(f"/api/lapidar/lines/{L1}/line", json={
        "base_transcription_id": "t1", "text": "baptisei a Pedro filho de Pedro", "justification": "Nome próprio",
        "gabarito": True})
    assert fixed.status_code == 200 and fixed.json()["message"].startswith("Gabarito fixado")
    line = fixed.json()["line"]
    assert line["validated"] and line["gabarito"]["level"] == "admin"
    history = session.get(f"/api/lapidar/lines/{L1}/history").json()
    assert history["versions"][-1]["gabarito"] and history["ai_text"] == "baptisei a pedra filho de pedra"
    state["user"] = person("vinho", "vi")
    corrected = session.post(f"/api/lapidar/lines/{L1}/line", json={
        "base_transcription_id": line["version"]["id"], "text": "baptisei a Pedro filho de Paulo",
    })
    assert corrected.status_code == 200, corrected.text
    assert corrected.json()["line"]["validated"] and corrected.json()["line"]["gabarito"] is None
    state["user"] = person("videira", "ana")
    base = current_text(db, L1)["id"]
    word = session.post(f"/api/lapidar/lines/{L1}/word", json={
        "base_transcription_id": base, "token_index": 0, "text": "baptizei",
    })
    assert word.status_code == 200, word.text
    assert current_text(db, L1)["text"] == "baptizei a Pedro filho de Paulo"
    assert next(l for l in db["lines"] if l["id"] == L1)["is_verified"] is False


def test_suggestion_and_doubt_do_not_change_text_or_weight(world):
    db, state, session = world
    assert session.post(f"/api/lapidar/lines/{L1}/suggestion", json={
        "base_transcription_id": "t1", "token_index": 2, "text": "talvez Adriana", "note": "A maiúscula inicial"}).status_code == 200
    assert session.post(f"/api/lapidar/lines/{L1}/word", json={
        "base_transcription_id": "t1", "token_index": 2, "decision": "doubt"}).status_code == 200
    assert current_text(db, L1)["id"] == "t1"
    line = session.get(f"/api/lapidar/records/{RECORD}").json()["lines"][0]
    assert line["suggestions"][0]["text"] == "talvez Adriana" and line["tokens"][2]["mine"] == "doubt"
    assert not line["tokens"][2]["validated"]


def _validate_all(db, state, session):
    state["user"] = person("vinho", "vi")
    for line_id in (L1, L2):
        base = current_text(db, line_id)["id"]
        assert session.post(f"/api/lapidar/lines/{line_id}/line",
                            json={"base_transcription_id": base}).status_code == 200


def test_context_opens_only_after_every_line_is_validated_and_respects_levels(world, monkeypatch):
    db, state, session = world
    book_place = "Nossa Senhora de Assunção, Tinhela"
    monkeypatch.setattr(contextualizar, "_book_parish", lambda _: {"address": book_place})
    blocked = session.get(f"/api/contextualizar/records/{RECORD}").json()
    assert not blocked["ready"] and {p["id"] for p in blocked["pending"]} == {L1, L2}
    _validate_all(db, state, session)
    ready = session.get(f"/api/contextualizar/records/{RECORD}").json()
    assert ready["ready"]
    t1 = current_text(db, L1)["id"]
    state["user"] = person("videira", "ana")
    refused = session.post(f"/api/contextualizar/records/{RECORD}/mentions", json={
        "field_name": "father_name", "line_id": L1, "transcription_id": t1, "token_start": 5, "token_end": 5})
    assert refused.status_code == 403
    marked = session.post(f"/api/contextualizar/records/{RECORD}/mentions", json={
        "field_name": "baptized_given_name", "line_id": L1, "transcription_id": t1, "token_start": 2, "token_end": 2})
    assert marked.status_code == 200, marked.text
    mention = marked.json()["context"]["mentions"][0]
    assert mention["text"] == "pedra" and mention["place_source"] == "text" and mention["transcription_id"] == t1
    metadata = session.post(f"/api/contextualizar/records/{RECORD}/mentions", json={
        "field_name": "place", "place_source": "book_metadata"})
    assert metadata.status_code == 200
    place = next(m for m in metadata.json()["context"]["mentions"] if m["field_name"] == "place")
    assert place["place_source"] == "book_metadata" and place["text"] == book_place and place["line_id"] is None
    # Uma correção posterior da linha deixa a marcação para reconferir.
    state["user"] = person("vinho", "vi")
    session.post(f"/api/lapidar/lines/{L1}/word", json={"base_transcription_id": t1, "token_index": 2, "text": "Pedro"})
    after = session.get(f"/api/contextualizar/records/{RECORD}").json()
    assert next(m for m in after["mentions"] if m["field_name"] == "baptized_given_name")["status"] == "recheck"


def test_hypotheses_are_vinho_only_and_never_become_facts(world):
    db, state, session = world
    payload = {"statement": "A madrinha pode ser tia do batizado", "alternatives": ["avó"],
               "evidence_note": "Mesmo sobrenome da mãe"}
    state["user"] = person("cacho", "c1")
    assert session.post(f"/api/contextualizar/records/{RECORD}/hypotheses", json=payload).status_code == 403
    state["user"] = person("vinho", "vi")
    created = session.post(f"/api/contextualizar/records/{RECORD}/hypotheses", json=payload)
    assert created.status_code == 200
    hypothesis = created.json()["context"]["hypotheses"][0]
    assert hypothesis["kind"] == "hypothesis" and hypothesis["alternatives"] == ["avó"]
    assert session.post(f"/api/contextualizar/records/{RECORD}/hypotheses/{hypothesis['id']}/review",
                        json={"status": "supported"}).status_code == 403   # o autor não revisa a própria
    state["user"] = person("vinho", "vi2")
    reviewed = session.post(f"/api/contextualizar/records/{RECORD}/hypotheses/{hypothesis['id']}/review",
                            json={"status": "supported", "note": "Indício consistente"})
    assert reviewed.json()["context"]["hypotheses"][0]["status"] == "supported"
    assert db["record_field_mentions"] == []


def test_new_record_takes_the_book_type_and_signatures_can_belong_to_a_record(world):
    db, state, session = world
    state["user"] = person("cacho", "c1")
    sign, other = f"/api/segmentar/regions/{SIGN}/label", f"/api/segmentar/regions/{OTHER}/label"
    # A assinatura (padre, padrinhos, testemunhas) pertence ao registro; tirar o vínculo é uma decisão.
    value = session.put(sign, json={"kind": "association", "value": None, "expected": RECORD}).json()
    region = next(r for r in value["regions"] if r["id"] == SIGN)
    assert region["record_id"] is None and region["labels"]["association"]["decided"]
    assert value["book_record_type"] is None
    # Sem o tipo nos metadados do livro não se cria registro; o tipo enviado pelo painel é ignorado.
    body = {"kind": "association", "value": "new", "expected": None, "new_record_type": "opening_term"}
    assert session.put(sign, json=body).status_code == 422
    db["documents"][0]["metadata"]["record_type"] = "casamento"
    value = session.put(sign, json=body).json()
    created = next(r for r in db["records"] if r["id"] not in (RECORD, NEIGHBOUR))
    assert created["record_type"] == "marriage" and value["book_record_type"] == "marriage"
    assert next(r for r in value["records"] if r["id"] == created["id"])["pages"] == [1]
    # Componente de página não forma registro; termo de abertura forma a sua própria unidade.
    session.put(other, json={"kind": "association", "value": None, "expected": NEIGHBOUR})
    session.put(other, json={"kind": "classification", "value": "page_number", "expected": "main_text"})
    assert session.put(other, json={"kind": "association", "value": "new", "expected": None}).status_code == 422
    session.put(other, json={"kind": "classification", "value": "opening_term", "expected": "page_number"})
    assert session.put(other, json={"kind": "association", "value": "new", "expected": None}).status_code == 200
    assert db["records"][-1]["record_type"] == "opening_term"


def test_videira_sees_only_record_areas_and_unclassified_areas(world):
    from app.backend.app.api import segmentation
    db, _, _ = world
    image = db["images"][0]
    shown = lambda record_areas: segmentation.page_value(image, "ana", "regions", record_areas)["items"]  # noqa: E731
    # Sub-áreas (parágrafo principal, assinatura) ficam fora da lista da Videira.
    assert shown(True) == [] and len(shown(False)) == 3
    db["regions"][2]["region_type"] = "record"       # área inteira do registro paroquial
    db["regions"][1]["region_type"] = None           # área ainda sem função
    items = shown(True)
    assert {item["id"] for item in items} == {SIGN, OTHER}
    assert {item["regionType"] for item in items} == {None, "record"}
    # Quem é Videira vê a lista reduzida; o Cacho só quando pede a vista da Videira.
    assert segmentation.record_areas_only(person("videira", "v")) and not segmentation.record_areas_only(person("cacho", "c"))
    assert segmentation.record_areas_only(person("cacho", "c"), "videira")


def test_classification_is_cacho_and_continuity_is_vinho(world):
    db, state, session = world
    route = f"/api/segmentar/regions/{SIGN}/label"
    assert session.put(route, json={"kind": "classification", "value": "heading", "expected": "signature"}).status_code == 403
    state["user"] = person("cacho", "c1")
    stale = session.put(route, json={"kind": "classification", "value": "heading", "expected": "main_text"})
    assert stale.status_code == 409
    ok = session.put(route, json={"kind": "classification", "value": "signature", "expected": "signature"})
    assert ok.status_code == 200
    assert next(r for r in ok.json()["regions"] if r["id"] == SIGN)["labels"]["classification"]["mine"]
    assert session.put(f"/api/segmentar/regions/{MAIN}/label",
                       json={"kind": "continuation", "value": SIGN, "expected": None}).status_code == 403
    assert session.post(f"/api/segmentar/records/{RECORD}/composition", json={"decision": "confirmed"}).status_code == 403
    state["user"] = person("vinho", "vi")
    composition = session.post(f"/api/segmentar/records/{RECORD}/composition", json={"decision": "confirmed"})
    assert composition.status_code == 200 and composition.json()["verified"]


def test_page_labels_apply_in_one_request_and_share_new_records(world):
    """«Salvar alterações» grava todas as escolhas da página num pedido só."""
    db, state, session = world
    state["user"] = person("cacho", "c1")
    db["documents"][0]["metadata"]["record_type"] = "batismo"
    route = f"/api/segmentar/pages/{PAGE}/labels"
    labels = [
        # A função antes do registro: a segunda escolha vê a primeira.
        {"region_id": SIGN, "kind": "classification", "value": "marginal_note", "expected": "signature"},
        {"region_id": SIGN, "kind": "association", "value": "new:a", "expected": RECORD},
        {"region_id": OTHER, "kind": "association", "value": "new:a", "expected": NEIGHBOUR},
        # Recusadas não impedem as outras: valor visto desatualizado e continuidade sem nível Vinho.
        {"region_id": MAIN, "kind": "classification", "value": "heading", "expected": "signature"},
        {"region_id": MAIN, "kind": "continuation", "value": SIGN, "expected": None},
        {"region_id": "00000000-0000-0000-0000-000000000000", "kind": "classification", "value": "heading",
         "expected": None},
    ]
    before_rows = len(db["workspace_changes"])
    response = session.put(route, json={"labels": labels})
    assert response.status_code == 200
    results = response.json()["results"]
    assert [r["status"] for r in results] == [200, 200, 200, 409, 403, 404]
    created = [r for r in db["records"] if r["id"] not in (RECORD, NEIGHBOUR)]
    assert len(created) == 1 and created[0]["record_type"] == "baptism"
    regions = {r["id"]: r for r in db["regions"]}
    assert regions[SIGN]["region_type"] == "marginal_note"
    assert regions[SIGN]["record_id"] == regions[OTHER]["record_id"] == created[0]["id"]
    assert results[1]["value"] == results[2]["value"] == created[0]["id"]
    assert regions[MAIN]["region_type"] == "main_text"
    # Os dois registros antigos perderam partes: a composição deles volta a ser conferida.
    assert all(not r["is_verified"] for r in db["records"])
    # Uma linha só de histórico, com os três eventos e o id real do registro novo.
    assert len(db["workspace_changes"]) == before_rows + 1
    events = db["workspace_changes"][-1]["changes"]
    assert [(e["id"], e["label_kind"]) for e in events] == [(SIGN, "classification"), (SIGN, "association"),
                                                         (OTHER, "association")]
    assert events[1]["value"] == created[0]["id"] and events[1]["previous"] == RECORD
    assert all(e["level"] == "cacho" and e["weight"] == 5 for e in events)
    # Repetir as mesmas decisões não é nova contribuição nem novo registro.
    again = [{"region_id": SIGN, "kind": "classification", "value": "marginal_note", "expected": "marginal_note"},
             {"region_id": SIGN, "kind": "association", "value": created[0]["id"], "expected": created[0]["id"]}]
    repeated = session.put(route, json={"labels": again})
    assert repeated.status_code == 200, repeated.text
    assert all(r["ok"] for r in repeated.json()["results"])
    assert len(db["workspace_changes"]) == before_rows + 1
    assert len(db["records"]) == 3


def test_single_label_and_page_labels_share_the_same_rules(world):
    db, state, session = world
    state["user"] = person("vinho", "v1")
    single = f"/api/segmentar/regions/{SIGN}/label"
    batch = f"/api/segmentar/pages/{PAGE}/labels"
    # Continuidade só entre partes do mesmo tipo e registro, nos dois caminhos.
    assert session.put(single, json={"kind": "continuation", "value": MAIN, "expected": None}).status_code == 422
    result = session.put(batch, json={"labels": [
        {"region_id": SIGN, "kind": "continuation", "value": MAIN, "expected": None}]}).json()["results"][0]
    assert result["status"] == 422 and "mesmo tipo" in result["detail"]
    assert db["workspace_changes"] == []
    ok = session.put(batch, json={"labels": [
        {"region_id": SIGN, "kind": "classification", "value": "main_text", "expected": "signature"},
        {"region_id": SIGN, "kind": "continuation", "value": MAIN, "expected": None}]}).json()["results"]
    assert [r["ok"] for r in ok] == [True, True]
    assert next(r for r in db["regions"] if r["id"] == SIGN)["continues_region_id"] == MAIN
    # Um ciclo é recusado mesmo quando a outra ponta foi escolhida no mesmo pedido.
    cycle = session.put(batch, json={"labels": [
        {"region_id": MAIN, "kind": "continuation", "value": SIGN, "expected": None}]}).json()["results"][0]
    assert cycle["status"] == 422 and "ciclo" in cycle["detail"]

def test_book_context_queue_batches_validated_fields_and_detects_stale_sources(world, monkeypatch):
    from fastapi import Response
    db, state, _ = world
    user = person("admin")
    address = "Nossa Senhora de Assunção, Tinhela"
    monkeypatch.setattr(contextualizar, "_book_parish", lambda _: {"address": address})
    for record in db["records"]:
        record["created_at"] = T0.isoformat()
    for line in db["lines"]:
        line["is_verified"] = True
    events = []
    for seq, field in enumerate(sorted(contextualizar.essential_fields("baptism"))):
        mid = f"mark-{seq}"
        metadata = field == "place"
        lid = None if metadata else L1
        row = {"id": mid, "record_id": RECORD, "field_name": field, "group_key": f"ctx:{field}",
               "line_id": lid, "token_start": None if metadata else 0, "token_end": None if metadata else 0,
               "text": address if metadata else "baptisei", "seq": seq}
        db["record_field_mentions"].append(row)
        events.append({"event": "mention", "field": field, "record_id": RECORD, "mention_id": mid,
                       "line_id": lid, "transcription_id": None if metadata else "t1",
                       "place_source": "book_metadata" if metadata else "text",
                       "occurrence": "primary", "actor": str(user.id), "weight": 10,
                       "at": T0.isoformat(), "pageId": PAGE})
    calls = []
    def events_for_pages(client, ids, kind):
        calls.append(kind)
        return events if kind == "context" else []
    monkeypatch.setattr(rules, "events_for_pages", events_for_pages)
    expected = contextualizar.record_context(RECORD, user)
    assert contextualizar.essential_fields("baptism").issubset(contextualizar.validated_fields(expected))
    def forbid_full_context(*args, **kwargs):
        raise AssertionError("A fila não deve montar fichas individuais.")
    monkeypatch.setattr(contextualizar, "record_context", forbid_full_context)
    calls.clear()
    queue = {row["id"]: row for row in lapidar.book_records(BOOK, Response(), user, include_context=True)}
    assert queue[RECORD]["context_done"] and queue[RECORD]["ready"]
    assert queue[NEIGHBOUR]["ready"] and not queue[NEIGHBOUR]["context_done"]
    assert calls == ["reading", "context"]
    # A mesma regra invalida as marcações quando a leitura muda.
    db["line_transcriptions"][0]["id"] = "replacement"
    queue = {row["id"]: row for row in lapidar.book_records(BOOK, Response(), user, include_context=True)}
    assert queue[RECORD]["ready"] and not queue[RECORD]["context_done"]
    db["line_transcriptions"][0]["id"] = "t1"
    address = "Outra paróquia"
    queue = {row["id"]: row for row in lapidar.book_records(BOOK, Response(), user, include_context=True)}
    assert not queue[RECORD]["context_done"]

def test_catalog_normalization_resolves_legacy_values_and_saves_only_on_request(world, monkeypatch):
    from app.backend.app.api import persons
    db, state, _ = world
    user = person("admin")
    db["occupations"] = [{"id": "occupation", "name": "Jornaleiro(a)", "name_key": "jornaleiro(a)"}]
    raw_residence = "moradores na freguesia de Lama de Arcas"
    monkeypatch.setattr(persons, "resolve_birthplace_mention", lambda text: {
        "id": "freguesia", "label": "Lama de Arcos, Chaves, Vila Real"} if text == raw_residence else None)
    mentions = [
        {"id": "residence", "field_name": "family_residence", "text": raw_residence, "status": "validated", "line_id": L1},
        {"id": "job", "field_name": "mother_occupation", "text": "jornaleira", "status": "validated", "line_id": L1},
        {"id": "unmatched", "field_name": "father_occupation", "text": "desconhecida", "status": "validated", "line_id": L1},
    ]
    db["record_field_mentions"] = [{**mention, "record_id": RECORD} for mention in mentions]
    contextualizar._catalog_normalizations(mentions, {}, {})
    assert mentions[0]["normalized_value"]["value"] == "freguesia"
    assert mentions[1]["normalized_value"]["label"] == "Jornaleiro(a)"
    assert "normalized_value" not in mentions[2]
    assert "place_id" not in db["record_field_mentions"][0]
    monkeypatch.setattr(contextualizar, "record_context", lambda rid, user: {
        "ready": True, "record": {"record_type": "baptism"}, "mentions": mentions,
        "lines": [{"id": L1, "page_id": PAGE}], "pages": [{"id": PAGE}]})
    result = contextualizar.normalize_existing_mentions(RECORD, user)
    assert result["saved"] == 2
    assert db["record_field_mentions"][0]["place_id"] == "freguesia"
    assert db["record_field_mentions"][0]["text"] == raw_residence
    assert db["record_field_mentions"][1]["occupation_id"] == "occupation"
    assert db["record_field_mentions"][1]["text"] == "jornaleira"
    assert contextualizar.normalize_existing_mentions(RECORD, user)["saved"] == 0
