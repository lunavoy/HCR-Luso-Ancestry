"""Curadoria do treino: pontos por área, linha e palavra e decisão da administração."""
from copy import deepcopy
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4
import json

import pytest
from fastapi.testclient import TestClient

from app.backend.app.api import curation as curation_api
from app.backend.app.core import curation
from app.backend.app.core.auth import current_user, require_workspace_access
from app.backend.app.core.segmentation_review import signature
from app.backend.app.core.training_sources import exclusion_reason, mark_returned
from app.backend.app.main import app

BOOK, PAGE, CAPTURE, REGION, LINE, WORD, VERSION = (str(uuid4()) for _ in range(7))
POLY = [[0, 0], [100, 0], [100, 50], [0, 50]]


class Query:
    def __init__(self, db, table):
        self.db, self.table, self.filters, self.payload, self.bounds, self.orders, self.maximum = db, table, [], None, None, [], None

    def select(self, *args): return self
    def eq(self, k, v): self.filters.append(lambda r: r.get(k) == v); return self
    def in_(self, k, v): self.filters.append(lambda r: r.get(k) in v); return self

    def contains(self, k, v):
        if isinstance(v, str):
            v = json.loads(v)
        self.filters.append(lambda r: any(all(item.get(key) == value for key, value in needle.items())
                                          for item in r.get(k, []) for needle in v)); return self

    def order(self, key, desc=False): self.orders.append((key, desc)); return self
    def range(self, a, b): self.bounds = (a, b); return self
    def limit(self, n): self.maximum = n; return self
    def insert(self, p): self.payload = p; return self

    def execute(self):
        rows = self.db.setdefault(self.table, [])
        if self.payload is not None:
            value = {"id": len(rows) + 1, "created_at": datetime.now(timezone.utc).isoformat(), **deepcopy(self.payload)}
            rows.append(value)
            return SimpleNamespace(data=[deepcopy(value)])
        result = [r for r in rows if all(test(r) for test in self.filters)]
        for key, desc in reversed(self.orders):
            result.sort(key=lambda r: r.get(key, 0), reverse=desc)
        if self.bounds:
            result = result[self.bounds[0]:self.bounds[1] + 1]
        if self.maximum is not None:
            result = result[:self.maximum]
        return SimpleNamespace(data=deepcopy(result))


def change(page, user, *events):
    return {"page_id": page, "user_id": user, "changes": list(events)}


@pytest.fixture
def world(monkeypatch):
    region = {"id": REGION, "capture_id": CAPTURE, "parent_id": None, "polygon": POLY, "reading_order": 1,
              "region_type": "main_text", "record_id": None, "source_xml_id": "r1"}
    line = {"id": LINE, "region_id": REGION, "polygon": POLY, "baseline": [[0, 40], [100, 40]], "reading_order": 1,
            "is_verified": True}
    word = {"id": WORD, "line_id": LINE, "polygon": POLY, "seq": 1, "text": "Pedro"}
    image = {"id": PAGE, "document_id": BOOK, "digital_order": 1, "width_px": 200, "height_px": 100,
             "storage_bucket": "pages", "storage_path": "p1.jpg", "source_url": None, "sha256": None}
    vinho = str(uuid4())
    db = {
        "images": [image], "face_captures": [{"id": CAPTURE, "image_id": PAGE}],
        "regions": [region], "lines": [line], "words": [word],
        "line_transcriptions": [{"id": VERSION, "line_id": LINE, "text": "Pedro", "source": "human", "is_current": True,
                                 "is_verified": True, "created_at": "2026-12-01T00:00:00+00:00"}],
        "line_validation_events": [{"id": 1, "line_id": LINE, "transcription_id": VERSION, "user_id": vinho,
                                    "decision": "confirmed", "weight": 10, "created_at": "2026-12-01T00:00:00+00:00"}],
        "workspace_changes": [
            change(PAGE, vinho,
                   {"kind": "segmentation", "event": "decision", "stage": "regions", "id": REGION, "status": "confirmed",
                    "signature": signature(region, "regions"), "weight": 10},
                   {"kind": "segmentation", "event": "label", "id": REGION, "label_kind": "classification",
                    "value": "main_text", "status": "confirmed", "weight": 10},
                   {"kind": "segmentation", "event": "decision", "stage": "lines", "id": LINE, "status": "confirmed",
                    "signature": signature(line, "lines"), "weight": 10},
                   {"kind": "segmentation", "event": "decision", "stage": "words", "id": WORD, "status": "confirmed",
                    "signature": signature(word, "words"), "weight": 10}),
            change(PAGE, vinho, {"kind": "reading", "event": "word", "line_id": LINE, "target": "t0",
                                 "decision": "confirmed", "text": "Pedro", "weight": 10}),
        ],
    }
    for index, row in enumerate(db["workspace_changes"], start=1):
        row.update({"id": index, "created_at": f"2026-12-0{index}T00:00:00+00:00"})
    client = SimpleNamespace(table=lambda table: Query(db, table))
    pages = curation_api.pages
    monkeypatch.setattr(pages, "_client", lambda: client)
    monkeypatch.setattr(pages, "_image", lambda pid: deepcopy(next(i for i in db["images"] if i["id"] == pid)))
    monkeypatch.setattr(pages, "with_image_urls", lambda rows: [{**r, "image_url": f"https://img/{r['id']}"} for r in rows])
    monkeypatch.setattr(pages, "_select_in", lambda table, column, ids, *args, **kwargs:
                        deepcopy([r for r in db.get(table, []) if r.get(column) in ids]))
    admin = SimpleNamespace(id=str(uuid4()), app_metadata={"workspace_admin": True}, is_anonymous=False)
    app.dependency_overrides[current_user] = lambda: admin
    try:
        with TestClient(app) as session:
            yield db, client, admin, session
    finally:
        app.dependency_overrides.pop(current_user, None)
        app.dependency_overrides.pop(require_workspace_access, None)


def detail(session):
    response = session.get(f"/api/curation/pages/{PAGE}")
    assert response.status_code == 200
    return response.json()


def test_points_for_region_line_and_word_and_training_rule(world):
    _, _, _, session = world
    value = detail(session)
    region, line, word = value["regions"][0], value["lines"][0], value["words"][0]
    assert (region["geometry_weight"], region["classification_weight"], region["status"]) == (10, 10, "ready")
    assert (line["geometry_weight"], line["text_weight"], line["ready"], line["status"]) == (10, 10, True, "ready")
    assert (word["geometry_weight"], word["reading_weight"], word["text"], word["status"]) == (10, 10, "Pedro", "ready")
    assert value["page"]["image_url"] == f"https://img/{PAGE}"
    summary = session.get(f"/api/curation/documents/{BOOK}").json()
    assert summary["totals"]["lines"]["ready"] == 1 and summary["pages"][0]["words"]["ready"] == 1


def test_partial_weight_is_near_and_below(world):
    db, _, _, session = world
    db["line_validation_events"][0]["weight"] = 5  # um Cacho
    line = detail(session)["lines"][0]
    # A marca antiga de verificada não basta: o texto precisa de peso 10 (migração 059).
    assert (line["text_weight"], line["ready"], line["reason"], line["status"]) == (5, False, "text", "near")
    db["line_validation_events"][0]["weight"] = 2
    assert detail(session)["lines"][0]["status"] == "below"


def test_admin_returns_a_line_and_it_leaves_training_until_revised(world):
    db, client, _, session = world
    line = detail(session)["lines"][0]
    route = "/api/curation/items"
    body = {"page_id": PAGE, "target": "lines", "id": LINE, "decision": "returned", "version": line["version"]}
    assert session.put(route, json=body).status_code == 422  # devolver pede o motivo
    value = session.put(route, json={**body, "note": "Corta a cauda do p"}).json()
    returned = value["lines"][0]
    assert returned["status"] == "returned" and returned["reason"] == "returned" and not returned["ready"]
    assert returned["curation"]["note"] == "Corta a cauda do p"
    rows = mark_returned(client, [{"id": LINE, "page_id": PAGE}])
    assert exclusion_reason(rows[0]) == "returned"
    # Repetir não grava outro evento.
    before = len(db["workspace_changes"])
    session.put(route, json={**body, "note": "Corta a cauda do p"})
    assert len(db["workspace_changes"]) == before
    # O contorno mudou: a devolução caduca (e o peso do contorno recomeça).
    db["lines"][0]["polygon"] = [[0, 0], [100, 0], [100, 60], [0, 60]]
    line = detail(session)["lines"][0]
    assert line["curation"] is None and line["geometry_weight"] == 0 and line["reason"] == "geometry"
    assert not curation.returned_lines(client, [{"id": LINE, "page_id": PAGE}])
    # Decidir sobre a versão antiga é recusado.
    assert session.put(route, json={**body, "decision": "approved"}).status_code == 409


def test_approve_and_clear_and_only_admin(world):
    _, _, _, session = world
    word = detail(session)["words"][0]
    body = {"page_id": PAGE, "target": "words", "id": WORD, "decision": "approved", "version": word["version"]}
    assert session.put("/api/curation/items", json=body).json()["words"][0]["curation"]["decision"] == "approved"
    summary = session.get(f"/api/curation/documents/{BOOK}").json()
    assert summary["totals"]["words"]["approved"] == 1
    assert session.put("/api/curation/items", json={**body, "decision": "clear"}).json()["words"][0]["curation"] is None
    app.dependency_overrides[current_user] = lambda: SimpleNamespace(id=str(uuid4()), app_metadata={"workspace_level": "vinho"},
                                                                    is_anonymous=False)
    assert session.get(f"/api/curation/pages/{PAGE}").status_code == 403
    assert session.put("/api/curation/items", json=body).status_code == 403
