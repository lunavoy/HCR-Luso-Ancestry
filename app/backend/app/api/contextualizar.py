"""Contextualizar: transformar leituras validadas em informação histórica.

docs/human/product/etapas-e-niveis-de-contribuicao.md, Parte I §3:
- Só abre quando todas as linhas textuais do registro têm a versão corrente
  validada (inclusive nas continuações). Enquanto houver pendência, a tela
  mostra o motivo e o acesso direto à linha em Lapidar.
- Selecionar um trecho e atribuir um campo permitido ao nível: Videira marca
  nomes, data do evento, nascimento declarado e local; Cacho acrescenta datas
  secundárias, papéis, parentescos explícitos, assinaturas, moradia e
  ocupação; Vinho registra hipóteses fundamentadas, com alternativas.
- Origem de cada afirmação: registro, versão da linha, intervalo de palavras,
  trecho literal, campo e autor. Local vindo dos metadados do livro fica com
  `place_source = book_metadata`. Hipóteses ficam fora dos fatos.
- Cada marcação recebe votos por peso (>= 10 valida). Uma correção posterior
  da linha deixa a marcação em "reconferir".
- Contribuição pontual: marcar um campo nunca apaga o trabalho de outras
  pessoas em outros campos.
"""
from __future__ import annotations

import uuid
from contextlib import ExitStack
from datetime import date
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field
from supabase_auth.types import User

from . import lapidar, pages, places
from .records import _sync_persons, _upsert_content
from ..core import contribution_rules as rules
from ..core import reading
from ..core.historical_dates import HistoricalDate, day_detail
from ..core.occupations import occupation_key
from ..core.historical_birth import HistoricalBirthStatus, historical_birth_status
from ..core.archive_access import ensure_visible_record
from ..core.auth import current_user

router = APIRouter(prefix="/api/contextualizar", tags=["contextualizar"])
PLACE_FIELDS = {"place"}
BAPTISM_PERSON_FIELDS = rules.BAPTISM_PERSON_ROLES
DATE_CONTENT = {
    "event_datetime": ("record_content", "event_date_detail"),
    "birth_datetime": ("baptism_record_content", "birth_date_detail"),
    "burial_datetime": ("death_record_content", "burial_date_detail"),
}
CONTEXT_CONTENT = {"event_date", "event_date_detail", "birth_date_detail", "burial_date_detail", "parish"}
MARRIAGE_ROLE_SEX = {
    "spouse_a_gender": ("spouse_a_name", "masculino"),
    "spouse_b_gender": ("spouse_b_name", "feminino"),
}
VALUE_COLUMNS = {"age": "age_years", "civil_status": "civil_status", "assertion": "assertion_value", "occupation": "occupation_id",
                 "place": "place_id", "person": "person_id"}
CIVIL_STATUS = {"single": "Solteiro(a)", "widowed": "Viúvo(a)", "married": "Casado(a)",
                "divorced": "Divorciado(a)", "separated": "Separado(a)", "other": "Outro"}


class OccupationIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(None, max_length=600)


def _typed_schema_error(exc: APIError) -> None:
    if exc.code in {"PGRST202", "PGRST204", "PGRST205", "42P01", "42703", "42883"}:
        raise HTTPException(503, "A migração 069 é necessária para salvar dados estruturados.") from exc


@router.get("/occupations")
def list_occupations(q: str = Query("", max_length=120), user: User = Depends(current_user)) -> list[dict]:
    try:
        query = pages._client().table("occupations").select("id,name")
        if q.strip():
            query = query.ilike("name", f"%{occupation_key(q)}%")
        return query.order("name").limit(30).execute().data or []
    except APIError as exc:
        _typed_schema_error(exc)
        raise


@router.post("/occupations", status_code=201)
def add_occupation(payload: OccupationIn, user: User = Depends(current_user)) -> dict:
    if not rules.at_least(user, "cacho"):
        raise HTTPException(403, "Cadastrar profissões exige o nível Cacho.")
    name = " ".join(payload.name.split())
    key = occupation_key(name)
    name = {"jornaleiro(a)": "Jornaleiro(a)", "doméstica": "Doméstica"}.get(key, name)
    table = pages._client().table("occupations")
    try:
        description = (payload.description or "").strip()
        row = {"name": name, "name_key": key}
        if description:
            row["description"] = description
        try:
            table.upsert(row, on_conflict="name_key", ignore_duplicates=True).execute()
        except APIError as exc:
            if description and exc.code in {"PGRST204", "42703"}:
                raise HTTPException(503, "A migração 074 é necessária para salvar a descrição da profissão.") from exc
            raise
        return table.select("id,name").eq("name_key", key).execute().data[0]
    except APIError as exc:
        _typed_schema_error(exc)
        raise


def _typed_values(mentions: list[dict]) -> dict:
    references = {}
    for column, table in (("occupation_id", "occupations"), ("place_id", "places"), ("person_id", "persons")):
        ids = sorted({item[column] for item in mentions if item.get(column)})
        if column == "place_id":
            rows = places._with_parent_names(pages._select_in(table, "id", ids, "id,name,kind,parent_id"))
            references[column] = {row["id"]: places.place_hierarchy_label(row) for row in rows}
        else:
            references[column] = {row["id"]: row["name"] for row in pages._select_in(table, "id", ids, "id,name")}
    result = {}
    for mention in mentions:
        for kind, column in VALUE_COLUMNS.items():
            value = mention.get(column)
            if value is None:
                continue
            label = CIVIL_STATUS[value] if kind == "civil_status" else {"yes": "Sim", "no": "Não"}.get(value) if kind == "assertion" else references.get(column, {}).get(value)
            result[mention["id"]] = {"kind": kind, "value": value, "label": label}
    return result


def _book_parish(document_id: str) -> dict | None:
    try:
        document, collection, location = pages.document_metadata_context(document_id)
    except HTTPException:
        return None
    meta = document.get("metadata") or {}
    sources = (location or {}, meta, collection or {})
    civil_name = next((str(source["parish"]).strip() for source in sources if source.get("parish")), "")
    municipality = next((str(source["municipality"]).strip() for source in sources if source.get("municipality")), "")
    district = next((str(source["district"]).strip() for source in sources if source.get("district")), "")
    parish = places.ecclesiastical_parish((location or {}).get("place_id"), civil_name, municipality)
    address = ", ".join(filter(None, ((parish or {}).get("name"), civil_name, municipality, district)))
    return {"id": parish["id"] if parish else None, "address": address if parish else None,
            "aliases": (parish or {}).get("aliases") or [],
            "civil_name": civil_name, "civil_id": (location or {}).get("place_id")}


def _matches_book_place(text: str | None, address: str | None, aliases: tuple[str, ...] | list[str] = ()) -> bool:
    # As marcações anteriores guardavam apenas o nome da paróquia.
    if not address or not text:
        return False
    name, separator, hierarchy = address.partition(", ")
    return any(text in (label, f"{label}{separator}{hierarchy}") for label in (name, *aliases))


def _all_mention_rows(record_id: str) -> list[dict]:
    return pages._client().table("record_field_mentions").select("*").eq("record_id", record_id).order("seq").execute().data or []


SPAN = ":span:"


def _span_key(field: str, mention_id: str) -> str:
    """Linhas seguintes de um trecho que atravessa linhas: uma linha por segmento."""
    return f"ctx:{field}{SPAN}{mention_id}"


def _mentions(record_id: str) -> list[dict]:
    """Marcações (a primeira linha do trecho), cada uma com todos os seus segmentos."""
    return _mentions_from_rows(_all_mention_rows(record_id))


def _mentions_from_rows(rows: list[dict]) -> list[dict]:
    rows = sorted(rows, key=lambda row: row.get("seq") or 0)
    extra: dict[str, list[dict]] = {}
    for row in rows:
        if SPAN in (row.get("group_key") or ""):
            extra.setdefault(row["group_key"].split(SPAN, 1)[1], []).append(row)
    result = []
    for row in rows:
        if SPAN in (row.get("group_key") or ""):
            continue
        parts = [row, *sorted(extra.get(row["id"], []), key=lambda r: r.get("seq") or 0)]
        result.append({**row, "segments": [
            {key: part.get(key) for key in ("line_id", "token_start", "token_end", "char_start", "char_end")}
            for part in parts if part.get("line_id")]})
    return result


def _context_events(page_ids: list[str], record_id: str) -> list[dict]:
    return [e for e in rules.events_for_pages(pages._client(), page_ids, "context") if e.get("record_id") == record_id]


def _record_pages(record_id: str) -> list[str]:
    regions = pages._select_in("regions", "record_id", [record_id], "id,capture_id")
    captures = pages._select_in("face_captures", "id", sorted({r["capture_id"] for r in regions}), "id,image_id")
    images = pages._select_in("images", "id", sorted({c["image_id"] for c in captures}), "id,digital_order")
    return [i["id"] for i in sorted(images, key=lambda i: i.get("digital_order") or 0)]


def _segment_bounds(segment: dict, text: str) -> tuple[int, int] | None:
    start, end = segment.get("char_start"), segment.get("char_end")
    if start is not None and end is not None:
        return start, end
    start, end = segment.get("token_start"), segment.get("token_end")
    words = reading.tokens(text)
    if start is not None and end is not None and 0 <= start <= end < len(words):
        return words[start]["start"], words[end]["end"]
    return None


def _review_mention(mention: dict, own: list[dict], lines: dict[str, dict]) -> tuple:
    created = next((e for e in own if e.get("event") == "mention"), None)
    votes = rules.latest_by((e for e in own if e.get("event") in ("mention", "mention_vote")), lambda e: e["actor"])
    confirmed = {actor: rules.event_weight(e) for actor, e in votes.items() if e.get("decision", "confirmed") == "confirmed"}
    # Versão de cada linha no momento da marcação (trechos antigos: só a primeira).
    versions = {s.get("line_id"): s.get("transcription_id") for s in (created or {}).get("segments") or []}
    if created and mention.get("line_id") and mention["line_id"] not in versions:
        versions[mention["line_id"]] = created.get("transcription_id")
    stale_reason = None
    for segment in mention.get("segments") or []:
        line = lines.get(segment.get("line_id") or "")
        if not line:
            stale_reason = "A linha deixou de pertencer a este registro."
        elif not created:
            stale_reason = "Marcação anterior às regras de origem: confira o trecho."
        elif (line.get("version") or {}).get("id") != versions.get(segment["line_id"]):
            stale_reason = "A leitura da linha mudou depois da marcação."
        elif not line.get("validated"):
            stale_reason = "A linha voltou a ficar pendente em Lapidar."
        if stale_reason:
            break
    status = "recheck" if stale_reason else "validated" if rules.validated(confirmed) else "pending"
    editorial = next((event for event in reversed(own) if event.get("occurrence")), {})
    return created or {}, votes, status, stale_reason, editorial, sum(confirmed.values())


def _mention_state(mention: dict, events: list[dict], lines: dict[str, dict], user: User, names: dict[str, str]) -> dict:
    me = str(user.id)
    own = [e for e in events if e.get("mention_id") == mention["id"]]
    created, votes, status, stale_reason, editorial, weight = _review_mention(mention, own, lines)
    segments = mention.get("segments") or []
    source = created.get("place_source") or ("text" if mention.get("line_id") else "book_metadata"
                                            if mention.get("field_name") in PLACE_FIELDS else "legacy")
    visible_segments = []
    for segment in segments:
        line = lines.get(segment["line_id"])
        if not line or not line.get("version"):
            continue
        bounds = _segment_bounds(segment, line["version"]["text"])
        if bounds:
            selected = [token["index"] for token in line["context_tokens"]
                        if token["start"] < bounds[1] and token["end"] > bounds[0]]
            if selected:
                visible_segments.append({"line_id": segment["line_id"], "token_start": selected[0], "token_end": selected[-1]})
    first = visible_segments[0] if visible_segments else {}
    state = {
        "id": mention["id"], "seq": mention["seq"], "field_name": mention.get("field_name"),
        "legacy": not (mention.get("group_key") or "").startswith("ctx:"),
        "label": rules.FIELD_LABEL.get(mention.get("field_name"), mention.get("field_name")),
        "line_id": first.get("line_id"), "token_start": first.get("token_start"), "token_end": first.get("token_end"),
        "segments": visible_segments,
        "text": mention.get("text"), "place_source": source, "note": (created or {}).get("note"),
        "transcription_id": (created or {}).get("transcription_id"),
        "author": names.get((created or {}).get("actor")), "author_level": (created or {}).get("level"),
        "mine_author": (created or {}).get("actor") == me,
        "mine": (votes.get(me) or {}).get("decision", "confirmed") if me in votes else None,
        "status": status,
        "stale_reason": stale_reason, "at": (created or {}).get("at"),
    }
    state.update(documented_sex=editorial.get("documented_sex"), historical_birth_status=editorial.get("historical_birth_status"),
                 source_inconsistency=bool(created.get("source_inconsistency")),
                 subjects=created.get("subjects") or [], kinship=created.get("kinship"),
                 occurrence=editorial.get("occurrence"), related_mention_id=editorial.get("related_mention_id"),
                 normalized_date=editorial.get("normalized_date"), approximate_time=editorial.get("approximate_time"),
                 date_detail=editorial.get("date_detail") or day_detail(editorial.get("normalized_date"), editorial.get("approximate_time")),
                 occurrence_at=editorial.get("at"))
    if rules.level_of(user) == "admin":
        state["weight"] = weight
    return state


def _hypotheses(events: list[dict], user: User, names: dict[str, str]) -> list[dict]:
    reviews: dict[str, list[dict]] = {}
    for e in events:
        if e.get("event") == "hypothesis_review":
            reviews.setdefault(e.get("hypothesis_id"), []).append(e)
    result = []
    for e in events:
        if e.get("event") != "hypothesis":
            continue
        own = reviews.get(e.get("id"), [])
        latest = own[-1] if own else None
        result.append({
            "id": e.get("id"), "statement": e.get("statement"), "subject": e.get("subject"),
            "relation": e.get("relation"), "alternatives": e.get("alternatives") or [],
            "evidence_mentions": e.get("evidence_mentions") or [], "evidence_note": e.get("evidence_note"),
            "place": e.get("place"), "period": e.get("period"), "approximate": bool(e.get("approximate")),
            "author": names.get(e["actor"]), "author_level": e.get("level"), "at": e.get("at"),
            "mine": e["actor"] == str(user.id),
            "status": (latest or {}).get("status") or "open",
            "reviews": [{"status": r.get("status"), "note": r.get("note"), "author": names.get(r["actor"]),
                         "level": r.get("level"), "at": r.get("at")} for r in own],
            # Hipótese nunca vira fato documentado nem exemplo positivo de parentesco.
            "kind": "hypothesis",
        })
    return result


def _apply_context_status(mentions: list[dict], lines: dict[str, dict], book_place: str | None,
                          book_aliases: tuple[str, ...] | list[str] = ()) -> dict:
    """Mesma regra de validação para a ficha e para a fila do livro."""
    by_id = {mention["id"]: mention for mention in mentions}
    primary = _primary_mentions(mentions, lines)
    for mention in mentions:
        mention["primary"] = primary.get(mention["field_name"]) == mention
        mention["area_type"] = lines.get(mention["line_id"], {}).get("region_type")
        if mention["subjects"]:
            subject_states = [by_id.get(subject, {}).get("status") for subject in mention["subjects"]]
            if any(status in {None, "recheck"} for status in subject_states):
                mention.update(status="recheck", stale_reason="Confira os nomes associados a este atributo.")
            elif mention["status"] == "validated" and "pending" in subject_states:
                mention["status"] = "pending"
    for mention in mentions:
        if mention["place_source"] == "book_metadata":
            if _matches_book_place(mention["text"], book_place, book_aliases):
                mention["text"] = book_place
            else:
                mention.update(status="recheck", stale_reason="Confira o local com o vínculo eclesiástico atual do livro.")
    return primary


def context_done_from_material(record_type: str | None, rows: list[dict], events: list[dict],
                               lines: dict[str, dict], book_place: str | None, user: User,
                               book_aliases: tuple[str, ...] | list[str] = ()) -> bool:
    """Calcula apenas o estado essencial, sem montar imagens, perfis ou lugares."""
    by_mention: dict[str, list[dict]] = {}
    for event in events:
        if event.get("mention_id"):
            by_mention.setdefault(event["mention_id"], []).append(event)
    mentions = [_mention_state(row, by_mention.get(row["id"], []), lines, user, {})
                for row in _mentions_from_rows(rows)]
    _apply_context_status(mentions, lines, book_place, book_aliases)
    return essential_fields(record_type).issubset(validated_fields({"mentions": mentions}))


LEGACY_BIRTHPLACE_ROLES = {"father_origin": "father_name", "mother_origin": "mother_name",
                           "spouse_a_origin": "spouse_a_name", "spouse_b_origin": "spouse_b_name"}
PLACE_ATTRIBUTE_FIELDS = {"birth_place", "person_birth_place", "person_residence", "family_residence",
                          "father_residence", "mother_residence", "spouse_a_residence", "spouse_b_residence",
                          *LEGACY_BIRTHPLACE_ROLES.keys()}
OCCUPATION_ATTRIBUTE_FIELDS = {"person_occupation", "father_occupation", "mother_occupation",
                               "spouse_a_occupation", "spouse_b_occupation"}


def _catalog_normalizations(mentions: list[dict], primary: dict, parish: dict) -> None:
    """Resolve valores antigos pelo catálogo, sem alterar a evidência literal.
    Só oferece gravação de correspondências únicas em marcações validadas.
    """
    from .persons import resolve_birthplace_mention, _place_key
    pending = [m for m in mentions if m["status"] == "validated" and not m.get("normalized_value")
               and m.get("text") and m["field_name"] in PLACE_ATTRIBUTE_FIELDS | OCCUPATION_ATTRIBUTE_FIELDS]
    occupation_keys = {occupation_key(m["text"].strip(" .,;")) for m in pending
                       if m["field_name"] in OCCUPATION_ATTRIBUTE_FIELDS}
    occupations = {}
    if occupation_keys:
        for row in pages._select_in("occupations", "name_key", sorted(occupation_keys), "id,name,name_key"):
            occupations.setdefault(row.get("name_key") or occupation_key(row["name"]), []).append(row)
    resolved_places = {}
    for mention in mentions:
        field = mention["field_name"]
        if field in LEGACY_BIRTHPLACE_ROLES and not mention.get("subjects"):
            subject = primary.get(LEGACY_BIRTHPLACE_ROLES[field])
            if subject and subject["status"] == "validated":
                mention["subjects"] = [subject["id"]]
    for mention in pending:
        field, raw = mention["field_name"], mention["text"]
        if field in OCCUPATION_ATTRIBUTE_FIELDS:
            matches = occupations.get(occupation_key(raw.strip(" .,;")), [])
            if len(matches) != 1:
                continue
            match = matches[0]
            value = {"kind": "occupation", "value": match["id"], "label": match["name"]}
        else:
            if raw not in resolved_places:
                if _place_key(raw) in {"nesta freguesia", "desta freguesia", "morador nesta freguesia",
                                      "moradores nesta freguesia", "moradora nesta freguesia", "residentes nesta freguesia"} and parish.get("civil_id"):
                    resolved_places[raw] = {"id": parish["civil_id"], "label": parish.get("civil_name")}
                else:
                    resolved_places[raw] = resolve_birthplace_mention(raw)
            match = resolved_places[raw]
            if not match:
                continue
            value = {"kind": "place", "value": match["id"], "label": match["label"]}
        mention["normalized_value"] = value
        mention["normalization_pending"] = True


def record_context(record_id: str, user: User) -> dict:
    ensure_visible_record(user, record_id)
    state = lapidar.record_state(record_id, user)
    for line in state["lines"]:
        line["context_tokens"] = reading.context_tokens((line.get("version") or {}).get("text"))
    lines = {l["id"]: l for l in state["lines"]}
    page_ids = [p["id"] for p in state["pages"]]
    events = _context_events(page_ids, record_id)
    names = lapidar._profiles({e["actor"] for e in events})
    parish = _book_parish(state["document"]["id"]) or {}
    book_place = parish.get("address")
    persons = pages._select_in("record_persons", "record_id", [record_id])
    resolved = {person["context_mention_id"]: person["person_id"] for person in persons
                if person.get("context_mention_id") and person.get("person_id")}
    raw_mentions = _mentions(record_id)
    typed_values = _typed_values([
        {**item, "person_id": resolved[item["id"]]} if item["id"] in resolved else item
        for item in raw_mentions
    ])
    mentions = [_mention_state(m, events, lines, user, names) for m in raw_mentions]
    availability = {event["field"]: event["availability"] for event in events
                    if event.get("event") == "field_availability"}
    for mention in mentions:
        mention["normalized_value"] = typed_values.get(mention["id"])
    primary = _apply_context_status(mentions, lines, book_place, parish.get("aliases", []))
    _catalog_normalizations(mentions, primary, parish)
    pending = [{"id": l["id"], "page_number": l["page_number"], "region_type": l["region_type"],
                "reason": "sem leitura" if l["status"] == "empty" else "com dúvida" if l["status"] == "doubt"
                else "aguardando validação da linha inteira"}
               for l in state["lines"] if not l["validated"]]
    content = pages._record_contents([record_id]).get(record_id) or {}
    sex_values = {field: mention["documented_sex"] for field, mention in primary.items()
                  if mention.get("documented_sex") and mention["status"] == "validated"}
    if state["record"]["record_type"] == "marriage":
        for field, (name_field, sex) in MARRIAGE_ROLE_SEX.items():
            sex_values.pop(field, None)
            mention = primary.get(name_field, {})
            if mention.get("status") == "validated" and mention.get("text"):
                sex_values[field] = sex
    content = {**content, **sex_values}
    if book_place and state["record"]["record_type"] != "death":
        content = {**content, "place": book_place}
    title_content = {**content, "event_date": None, "parish": None, "place": None}
    record_name = pages._display_label(state["record"]["record_type"], title_content) or "Registro"
    date_label = "/".join(str(content.get("event_date") or "").split("-")[::-1])
    title = " — ".join(filter(None, (record_name, date_label, parish.get("civil_name"))))
    return {
        "record": {**state["record"], "label": title}, "document": state["document"], "pages": state["pages"],
        "lines": [{"id": l["id"], "region_id": l["region_id"], "page_id": l["page_id"], "page_number": l["page_number"], "region_type": l["region_type"],
                   "polygon": l["polygon"], "validated": l["validated"], "version": l["version"],
                   "tokens": [{**t, "polygon": None} for t in l["context_tokens"]]}
                  for l in state["lines"]],
        "areas": [{"id": c["id"], "region_type": c["region_type"], "page_number": c["page_number"]}
                  for c in state["components"] if c["lines"]],
        "can_order": rules.can(user, "segment.classify"),
        "ready": state["summary"]["ready_for_context"],
        "pending": pending, "main_text_without_lines": state["summary"]["main_text_without_lines"],
        "mentions": mentions, "availability": availability, "hypotheses": _hypotheses(events, user, names),
        "fields": rules.field_catalog(state["record"]["record_type"]),
        "allowed_fields": [f for f in rules.allowed_fields(user)
                           if rules.field_applies(f, state["record"]["record_type"]) and f not in MARRIAGE_ROLE_SEX],
        "can_hypothesis": rules.can(user, "context.hypothesis"),
        "book_place": book_place, "book_parish_id": parish.get("id"),
        "book_civil_place_id": parish.get("civil_id"), "book_civil_name": parish.get("civil_name"),
        "persons": [{"name": p.get("name"), "role": p.get("role"), "person_id": p.get("person_id")}
                    for p in sorted(persons, key=lambda p: p.get("seq") or 0) if p.get("name")],
        "content": {k: v for k, v in content.items() if k in rules.FIELD_LEVEL or k in CONTEXT_CONTENT},
        "level": rules.level_of(user),
    }


@router.get("/records/{record_id}")
def get_context(record_id: UUID, response: Response, user: User = Depends(current_user)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return record_context(str(record_id), user)


@router.post("/records/{record_id}/normalize")
def normalize_existing_mentions(record_id: UUID, user: User = Depends(current_user)) -> dict:
    """Grava as associações inequívocas ao catálogo sem alterar a marcação.
    A decisão é explícita (Salvar), nunca um efeito colateral da consulta GET.
    """
    rid = str(record_id)
    context = record_context(rid, user)
    if not context["ready"]:
        raise HTTPException(409, "Confira a leitura do registro antes de padronizar.")
    client = pages._client()
    page_by_line = {line["id"]: line["page_id"] for line in context["lines"]}
    saved = 0
    for mention in context["mentions"]:
        if not mention.get("normalization_pending") or mention["status"] != "validated":
            continue
        rules.require_field(user, mention["field_name"], context["record"]["record_type"])
        value = mention["normalized_value"]
        column = VALUE_COLUMNS[value["kind"]]
        # Respeita normalizações concorrentes e mantém o texto e a autoria.
        changed = client.table("record_field_mentions").update({column: value["value"]}).eq(
            "id", mention["id"]).eq("record_id", rid).eq("text", mention["text"]).is_(column, "null").execute().data or []
        if not changed:
            continue
        page_id = page_by_line.get(mention["line_id"]) or (context["pages"][0]["id"] if context["pages"] else None)
        if page_id:
            rules.append_events(client, page_id, str(user.id), [{
                "kind": "context", "event": "mention_normalization", "record_id": rid,
                "mention_id": mention["id"], "field": mention["field_name"],
                "normalized_value": value, "text": mention["text"],
            }])
        saved += 1
    return {"message": f"{saved} valor(es) padronizado(s).", "saved": saved, "context": record_context(rid, user)}


def _primary_mentions(mentions: list[dict], lines: dict[str, dict]) -> dict[str, dict]:
    result: dict[str, dict] = {}
    repeated: dict[str, dict] = {}
    for item in mentions:
        if item["field_name"] in rules.PERSON_ATTRIBUTES or item.get("status") == "recheck":
            continue
        field = item["field_name"]
        def rank(mention: dict) -> tuple:
            main = lines.get(mention.get("line_id"), {}).get("region_type") == "main_text"
            explicit = mention.get("occurrence") == "primary"
            validated_birth_condition = field == "legitimacy_status" and mention.get("status") == "validated"
            return (validated_birth_condition, explicit, (mention.get("occurrence_at") or "") if explicit else "",
                    main, len(mention.get("text") or ""))
        destination = repeated if item.get("occurrence") == "repeat" else result
        if field not in destination or rank(item) >= rank(destination[field]):
            destination[field] = item
    # Uma ocorrência restante assume o papel principal quando a original foi removida.
    for field, item in repeated.items():
        result.setdefault(field, item)
    return result


def essential_fields(record_type: str | None) -> set[str]:
    base = {"event_datetime", "place", "legitimacy_status"} if record_type == "baptism" else {"event_datetime", "place"}
    return base | {
        field["name"] for field in rules.field_catalog(record_type)
        if (field["name"].endswith("_gender") and field["name"] not in MARRIAGE_ROLE_SEX) or field["name"] in {
            "baptized_given_name", "deceased_name", "spouse_a_name", "spouse_b_name",
        }
    }


def validated_fields(context: dict) -> dict:
    return {item["field_name"]: item for item in context["mentions"]
            if item["primary"] and item["status"] == "validated" and item.get("text")}


def _person_row(seq: int, role: str, mention: dict | None, literal: str | None = None) -> dict:
    if not mention:
        return {"seq": seq, "role": role, "name": ""}
    value = mention.get("normalized_value") or {}
    row = {"seq": seq, "role": role, "name": literal or mention["text"], "context_mention_id": mention["id"]}
    if value.get("kind") == "person":
        row["person_id"] = value["value"]
    return row


@router.post("/records/{record_id}/village")
def open_village(record_id: UUID, user: User = Depends(current_user)) -> dict:
    from .village import invalidate_cache

    rid = str(record_id)
    context = record_context(rid, user)
    required = essential_fields(context["record"]["record_type"])
    validated = validated_fields(context)
    if not context["ready"] or not required.issubset(validated):
        raise HTTPException(409, "Valide as informações essenciais antes de abrir a vila.")
    parish = _book_parish(context["document"]["id"]) or {}
    place_id = parish.get("civil_id")
    if not place_id:
        raise HTTPException(422, "Associe a freguesia ao livro para abrir a vila.")
    if context["record"]["record_type"] == "baptism":
        people = {}
        for field, (seq, role) in BAPTISM_PERSON_FIELDS.items():
            mention = validated.get(field)
            if mention:
                linked = next((item for item in validated.values() if item["id"] == mention.get("related_mention_id")), None)
                people[seq] = _person_row(seq, role, mention, (linked or mention)["text"])
        _sync_persons(rid, people, replace=False)
    elif context["record"]["record_type"] == "marriage":
        former_fields = ("spouse_a_late_partner_name", "spouse_b_late_partner_name")
        if any(field in validated for field in former_fields) and not context["content"].get("event_date"):
            raise HTTPException(422, "Normalize a data do casamento para registrar o limite do óbito.")
        people = {}
        for field, (seq, role) in rules.MARRIAGE_PERSON_ROLES.items():
            if field == "person_name":
                continue
            mention = validated.get(field)
            if not mention and seq not in (120, 121):
                continue
            row = _person_row(seq, role, mention)
            if mention and not mention.get("normalized_value"):
                linked = next((item for item in validated.values()
                               if item["id"] == mention.get("related_mention_id")), None)
                if linked:
                    row["name"] = linked["text"]
            people[seq] = row
        _sync_persons(rid, people, replace=False)
    _upsert_content(rid, context["record"]["record_type"], {"parish_id": place_id}, False)
    invalidate_cache(str(user.id))
    linked = pages._select_in("record_persons", "record_id", [rid], "seq,person_id")
    return {"place_id": place_id, "person_id": next((row["person_id"] for row in linked if row["seq"] == 1), None)}


def _date_destination(field: str, record_type: str) -> tuple[str, str]:
    if field == "birth_datetime" and record_type == "death":
        return "death_record_content", "birth_date_detail"
    return DATE_CONTENT[field]


def _save_date_detail(record_id: str, record_type: str, field: str, primary: dict | None) -> None:
    table, column = _date_destination(field, record_type)
    validated = primary if (primary or {}).get("status") == "validated" else {}
    detail = validated.get("date_detail")
    details = {column: detail}
    if field == "event_datetime":
        details["event_date"] = validated.get("normalized_date") if detail else None
    try:
        if detail and field == "birth_datetime" and record_type == "death":
            pages._client().table(table).upsert({"record_id": record_id, **details}, on_conflict="record_id").execute()
        else:
            query = pages._client().table(table).update(details).eq("record_id", record_id)
            if not detail:
                # Preserva datas normalizadas por fluxos antigos sem metadados de contexto.
                query = query.not_.is_(column, "null")
            query.execute()
    except APIError as exc:
        if exc.code not in {"PGRST204", "42703"}:
            raise
        if details.get("event_date"):
            pages._client().table(table).update({"event_date": details["event_date"]}).eq("record_id", record_id).execute()


def _derive_field(record_id: str, record_type: str, field: str, state: dict | None = None,
                  editorial: list[dict] | None = None) -> None:
    """Valor estruturado do campo = trechos literais marcados, sem duplicar."""
    if editorial is not None:
        occurrences = [item for item in editorial if item["field_name"] == field]
        if any(item.get("source_inconsistency") and item["status"] != "validated" for item in occurrences):
            eligible = [item for item in occurrences if not item.get("source_inconsistency") or item["status"] == "validated"]
            if not eligible:
                return
            editorial = [item for item in editorial if item["field_name"] != field] + eligible
    if record_type == "baptism" and field == "legitimacy_status" and editorial is not None:
        primary = next((item for item in editorial if item["field_name"] == field and item["primary"]
                        and item["status"] == "validated"), None) or {}
        status = primary.get("historical_birth_status") or historical_birth_status(primary.get("text"))
        _upsert_content(record_id, record_type, {field: status}, False)
        return
    if record_type == "baptism" and field in BAPTISM_PERSON_FIELDS and editorial is not None:
        primary = _primary_mentions(editorial, {line["id"]: line for line in (state or {}).get("lines", [])}).get(field)
        if primary and primary["status"] == "validated":
            seq, role = BAPTISM_PERSON_FIELDS[field]
            related = next((item for item in editorial if item["id"] == primary.get("related_mention_id")
                            and item["status"] == "validated"), None)
            name = (related or primary)["text"]
            _sync_persons(record_id, {seq: _person_row(seq, role, primary, name)}, replace=False)
            if field != "baptized_given_name":
                _upsert_content(record_id, record_type, {field: name}, False)
        return
    death_roles = rules.DEATH_PERSON_ROLES
    if record_type == "death" and field in death_roles and editorial is not None:
        primary = next((item for item in editorial if item["field_name"] == field
                        and item.get("primary") and item["status"] == "validated"), None)
        seq, role = death_roles[field]
        if primary:
            _sync_persons(record_id, {seq: _person_row(seq, role, primary)}, replace=False)
        elif seq != 1:
            _sync_persons(record_id, {seq: {"name": ""}}, replace=False)
        return
    if field == "person_name" and editorial is not None:
        saved = []
        for item in editorial:
            if item["field_name"] != field or item["status"] != "validated":
                continue
            seq = 1000 + item["seq"]
            value = item.get("normalized_value") or {}
            row = {"seq": seq, "role": "other", "name": item["text"], "context_mention_id": item["id"]}
            if value.get("kind") == "person":
                row["person_id"] = value["value"]
            saved.append(row)
        current = pages._select_in("record_persons", "record_id", [record_id], "seq,context_mention_id")
        by_mention = {row["context_mention_id"]: row["seq"] for row in current if row.get("context_mention_id")}
        rows = {}
        for row in saved:
            row["seq"] = by_mention.get(row["context_mention_id"], row["seq"])
            if row["context_mention_id"] not in by_mention:
                rows[row["seq"]] = row
        if rows:
            _sync_persons(record_id, rows, replace=False)
        return
    if record_type == "marriage" and editorial is not None and field in rules.MARRIAGE_PERSON_ROLES:
        primary = next((item for item in editorial if item["field_name"] == field and item["primary"]), None)
        if primary and primary["status"] == "validated":
            row = _person_row(*rules.MARRIAGE_PERSON_ROLES[field], primary)
            _sync_persons(record_id, {row["seq"]: row}, replace=False)
            return
    if field in rules.MENTION_ONLY_FIELDS or record_type not in pages.SPECIFIC_CONTENT_TABLES:
        return
    if field in PLACE_FIELDS:
        if record_type == "death":
            primary = next((item for item in (editorial or []) if item["field_name"] == field
                            and item.get("primary") and item.get("status") == "validated"), None)
            if primary and (primary.get("normalized_value") or {}).get("kind") == "place":
                _upsert_content(record_id, record_type, {field: primary["normalized_value"]["label"]}, False)
            return
        address = (state or {}).get("book_place")
        if address:
            _upsert_content(record_id, record_type, {field: address}, False)
        return
    if editorial is not None and any(m["field_name"] == field and m.get("occurrence") for m in editorial):
        primary = _primary_mentions(editorial, {line["id"]: line for line in (state or {}).get("lines", [])}).get(field)
        value = (primary or {}).get("documented_sex") or (primary or {}).get("text")
        linked = next((item for item in editorial if primary and
                       item["id"] == primary.get("related_mention_id") and item["status"] != "recheck"), None)
        if linked and any(name == field and group == "person" for name, _, group, _ in rules.CONTEXT_FIELDS):
            value = linked["text"]
        _upsert_content(record_id, record_type, {field: value}, False)
        if field in DATE_CONTENT:
            _save_date_detail(record_id, record_type, field, primary)
        return
    rows = [m for m in _mentions(record_id) if m.get("field_name") == field]  # o texto da 1ª linha é o trecho inteiro
    order = {l["id"]: i for i, l in enumerate((state or {}).get("lines") or [])}
    rows.sort(key=lambda m: (order.get(m.get("line_id") or "", -1), m.get("token_start") or 0, m.get("seq") or 0))
    seen, values = set(), []
    for row in rows:
        text = " ".join((row.get("text") or "").split())
        if text and text.casefold() not in seen:
            seen.add(text.casefold())
            values.append(text)
    _upsert_content(record_id, record_type, {field: " ".join(values) if values else None}, False)
    if field in DATE_CONTENT:
        _save_date_detail(record_id, record_type, field, None)


class SegmentIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    line_id: str
    transcription_id: str | None = None
    token_start: int = Field(ge=0, le=500)
    token_end: int = Field(ge=0, le=500)


class NormalizedValueIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    age_years: int | None = Field(default=None, ge=0, le=130, strict=True)
    civil_status: Literal["single", "widowed", "married", "divorced", "separated", "other"] | None = None
    assertion_value: Literal["yes", "no"] | None = None
    occupation_id: UUID | None = None
    place_id: UUID | None = None
    person_id: UUID | None = None
    new_person_name: str | None = Field(default=None, min_length=1, max_length=250)


class MentionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    field_name: str = Field(min_length=1, max_length=60)
    line_id: str | None = None
    transcription_id: str | None = None
    token_start: int | None = Field(default=None, ge=0, le=500)
    token_end: int | None = Field(default=None, ge=0, le=500)
    # Trecho que atravessa linhas: um segmento por linha, na ordem do texto.
    segments: list[SegmentIn] | None = Field(default=None, max_length=40)
    tokenization: Literal["context"] | None = None
    allow_gaps: bool = False
    occurrence: Literal["primary", "repeat"] | None = None
    related_mention_id: UUID | None = None
    documented_sex: Literal["masculino", "feminino", "não informado"] | None = None
    source_inconsistency: bool = False
    subjects: list[UUID] = Field(default_factory=list)
    kinship: Literal["parent_of", "child_of", "grandparent_of", "grandchild_of", "sibling_of", "spouse_of", "godparent_of", "uncle_of", "maternal_uncle_of", "paternal_uncle_of", "cousin_of", "family_member_of"] | None = None
    availability: Literal["not_stated", "unreviewed"] | None = None
    historical_birth_status: HistoricalBirthStatus | None = None
    normalized_value: NormalizedValueIn | None = None
    normalized_date: date | None = None
    date_detail: HistoricalDate | None = None
    approximate_time: str | None = Field(default=None, pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")
    place_source: Literal["text", "book_metadata", "inferred"] = "text"
    note: str | None = Field(default=None, max_length=500)


def _normalized_columns(rid: str, record_type: str, payload: MentionIn, excerpt: str) -> tuple[dict, dict | None]:
    kind = rules.context_value_kind(payload.field_name, record_type)
    values = payload.normalized_value.model_dump(mode="json", exclude_none=True) if payload.normalized_value else {}
    if payload.field_name == "place" and record_type == "death":
        kind = "place"
    if payload.field_name in (PLACE_FIELDS | rules.MENTIONED_EVENTS.keys()) and values:
        kind = "place"
    if not kind:
        if values:
            raise HTTPException(422, "Este campo não aceita esse tipo de valor.")
        return {}, None
    column = VALUE_COLUMNS[kind]
    if kind == "person" and not values and record_type != "marriage":
        return {}, None
    if kind == "person" and (not values or set(values) == {"new_person_name"}):
        name = " ".join((values.get("new_person_name") or excerpt).split())
        if not name or len(name) > 250:
            raise HTTPException(422, "Informe o nome da pessoa em até 250 caracteres.")
        roles = {"marriage": rules.MARRIAGE_PERSON_ROLES, "baptism": BAPTISM_PERSON_FIELDS,
                 "death": rules.DEATH_PERSON_ROLES}[record_type]
        seq, _ = roles.get(payload.field_name, (129, "mentioned"))
        identity_key = f"{seq}:{name}"
        if payload.field_name == "person_name":
            first = (payload.segments or [payload])[0]
            identity_key += f":{first.line_id}:{first.token_start}"
        person_id = str(uuid.uuid5(UUID(rid), identity_key))
        return {column: person_id}, {"id": person_id, "name": name}
    if set(values) != {column}:
        raise HTTPException(422, "Preencha o valor estruturado desse campo.")
    table = {"occupation": "occupations", "place": "places", "person": "persons"}.get(kind)
    if table:
        try:
            rows = pages._select_in(table, "id", [values[column]], "id,kind" if kind == "place" else "id")
        except APIError as exc:
            _typed_schema_error(exc)
            raise
        place_kinds = rules.BIRTH_PLACE_KINDS if payload.field_name in rules.MENTIONED_EVENTS or payload.field_name in {"birth_place", "person_birth_place", "person_residence", "person_burial_place"} else {"freguesia", "freguesia_atual"}
        if payload.field_name in PLACE_FIELDS:
            place_kinds = rules.BIRTH_PLACE_KINDS if record_type == "death" else {"paroquia"}
        if payload.field_name == "person_burial_place":
            place_kinds = rules.BIRTH_PLACE_KINDS | {"cemiterio"}
        if not rows or (kind == "place" and rows[0]["kind"] not in place_kinds):
            raise HTTPException(422, "Escolha um item válido do cadastro.")
    return values, None


def _segments_of(payload: MentionIn, state: dict) -> list[dict]:
    """Valida o trecho (uma ou várias linhas seguidas) e devolve cada segmento com o texto literal."""
    wanted = payload.segments or ([SegmentIn(line_id=payload.line_id or "", transcription_id=payload.transcription_id,
                                             token_start=payload.token_start if payload.token_start is not None else 0,
                                             token_end=payload.token_end if payload.token_end is not None else (payload.token_start or 0))]
                                  if payload.line_id and payload.token_start is not None else [])
    if not wanted:
        raise HTTPException(422, "Selecione palavras do texto.")
    lines = {line["id"]: line for line in state["lines"]}
    reading_order = state["lines"]
    if payload.tokenization == "context" and all(
        lines.get(segment.line_id, {}).get("region_type") == "main_text" for segment in wanted
    ):
        reading_order = [line for line in reading_order if line.get("region_type") == "main_text"]
    position = {line["id"]: i for i, line in enumerate(reading_order)}
    result, previous = [], None
    allow_gaps = payload.allow_gaps and payload.tokenization == "context"
    for index, segment in enumerate(wanted):
        line = lines.get(segment.line_id)
        if not line:
            raise HTTPException(422, "Escolha um trecho de uma linha deste registro.")
        if not line["validated"]:
            raise HTTPException(409, "Esta linha ainda não tem a leitura validada. Conclua-a em Lapidar.")
        if (line.get("version") or {}).get("id") != segment.transcription_id:
            raise HTTPException(409, "A leitura desta linha mudou. A tela foi atualizada; selecione o trecho novamente.")
        current = position[line["id"]]
        if previous is not None and not allow_gaps and current != previous + 1:
            raise HTTPException(422, "O trecho precisa seguir linhas consecutivas do texto.")
        tokenize = reading.context_tokens if payload.tokenization == "context" else reading.tokens
        found = tokenize(line["version"]["text"])
        start, end = segment.token_start, segment.token_end
        if start > end or end >= len(found):
            raise HTTPException(422, "Selecione palavras da linha.")
        # Entre linhas, o trecho é contínuo: vai até o fim de uma e começa no início da outra.
        if not allow_gaps and index < len(wanted) - 1 and end != len(found) - 1:
            raise HTTPException(422, "O trecho precisa ser contínuo de uma linha para a outra.")
        if not allow_gaps and index > 0 and start != 0:
            raise HTTPException(422, "O trecho precisa ser contínuo de uma linha para a outra.")
        char_start, char_end = found[start]["start"], found[end]["end"]
        gap = False
        if previous is not None and allow_gaps:
            last = result[-1]
            if current < previous or (current == previous and start <= last["token_end"]):
                raise HTTPException(422, "Selecione trechos em ordem, sem sobreposição.")
            gap = (start > last["token_end"] + 1 if current == previous else
                   current > previous + 1 or start > 0 or last["token_end"] < last["last_token"])
        result.append({"line": line, "line_id": line["id"], "page_id": line["page_id"], "transcription_id": line["version"]["id"],
                       "token_start": start, "token_end": end, "char_start": char_start, "char_end": char_end,
                       "text": line["version"]["text"][char_start:char_end], "gap": gap, "last_token": len(found) - 1})
        previous = current
    return result


@router.post("/records/{record_id}/mentions")
def add_mention(record_id: UUID, payload: MentionIn, user: User = Depends(current_user)) -> dict:
    state = lapidar.record_state(str(record_id), user)
    message = _write_mention(str(record_id), payload, user, state)
    if payload.availability:
        return {"message": message, "context": record_context(str(record_id), user)}
    return _finish_mention(str(record_id), payload.field_name, user, state, message)


def _write_mention(rid: str, payload: MentionIn, user: User, state: dict) -> str:
    record_type = state["record"]["record_type"]
    rules.require_field(user, payload.field_name, record_type)
    if payload.availability:
        if payload.model_fields_set - {"field_name", "availability", "place_source"} or not state["pages"]:
            raise HTTPException(422, "Registre a ausência sem selecionar um trecho.")
        rules.append_events(pages._client(), state["pages"][0]["id"], str(user.id), [{
            "kind": "context", "event": "field_availability", "record_id": rid,
            "field": payload.field_name, "availability": payload.availability,
        }])
        return "Disponibilidade registrada."
    segments: list[dict] = []
    metadata_place_fields = PLACE_FIELDS | {"person_birth_place", "birth_place"}
    if payload.field_name in metadata_place_fields and "book_place" not in state:
        parish = _book_parish(state["document"]["id"]) or {}
        state.update(book_place=parish.get("address"), book_parish_id=parish.get("id"),
                     book_place_aliases=parish.get("aliases", []), book_civil_place_id=parish.get("civil_id"),
                     book_civil_name=parish.get("civil_name"))
    if payload.place_source == "inferred":
        if payload.field_name not in {"person_birth_place", "birth_place"}:
            raise HTTPException(422, "Selecione um campo de local de nascimento.")
        if payload.segments or payload.line_id or payload.token_start is not None or payload.token_end is not None:
            raise HTTPException(422, "Vincule o local inferido sem selecionar um trecho.")
        place_id = payload.normalized_value.place_id if payload.normalized_value else None
        if not place_id:
            raise HTTPException(422, "Selecione o local de nascimento.")
        locations = pages._select_in("places", "id", [str(place_id)], "name")
        if not locations:
            raise HTTPException(422, "Escolha um lugar cadastrado.")
        text = locations[0]["name"]
        page_id = state["pages"][0]["id"] if state["pages"] else None
    elif payload.place_source == "book_metadata":
        if record_type == "death" and payload.field_name in PLACE_FIELDS:
            raise HTTPException(422, "Marque o trecho e selecione o local declarado do óbito.")
        if payload.field_name not in metadata_place_fields:
            raise HTTPException(422, "Este local não pode vir dos metadados do livro.")
        civil_place = payload.field_name in {"person_birth_place", "birth_place"}
        text = state.get("book_civil_name") if civil_place else state.get("book_place")
        if civil_place and not payload.normalized_value:
            payload.normalized_value = NormalizedValueIn(place_id=state.get("book_civil_place_id"))
        if not text:
            raise HTTPException(422, "O lugar dos metadados do livro não está disponível.")
        page_id = state["pages"][0]["id"] if state["pages"] else None
    else:
        segments = _segments_of(payload, state)
        text = ""
        for segment in segments:
            if segment["gap"]:
                text += " [...] " + segment["text"]
            else:
                text = text[:-1] + segment["text"] if text.endswith("_") else " ".join(filter(None, (text, segment["text"])))
        page_id = segments[0]["page_id"]
    if not page_id:
        raise HTTPException(422, "O registro não tem página.")
    first = segments[0] if segments else {}
    client = pages._client()
    line_texts = {s["line_id"]: s["line"]["version"]["text"] for s in segments}
    shape = [(s["line_id"], (s["char_start"], s["char_end"])) for s in segments]
    mentions = _mentions(rid)
    subjects = [str(subject) for subject in payload.subjects]
    is_attribute = payload.field_name in rules.PERSON_ATTRIBUTES
    if payload.field_name == "person_other_attribute" and not (payload.note or "").strip():
        raise HTTPException(422, "Especifique o tipo de atributo.")
    if is_attribute:
        names = {item["id"] for item in mentions if item.get("field_name") in rules.CONTEXT_NAME_FIELDS}
        is_kinship = payload.field_name == "person_kinship"
        if (
            len(set(subjects)) != len(subjects) or not set(subjects).issubset(names)
            or (len(subjects) != 2 if is_kinship else len(subjects) != 1 if payload.field_name in rules.MENTIONED_EVENTS or payload.field_name in {"person_age", "signer", "person_occupation", "person_birth_place", "person_burial_place", "person_will", "person_left_children", "person_last_sacraments"} else len(subjects) < 1) or is_kinship != bool(payload.kinship)
        ):
            raise HTTPException(422, "Selecione as pessoas mencionadas neste registro e o tipo de parentesco, quando aplicável.")
        if not is_kinship:
            subjects.sort()
    elif subjects or payload.kinship:
        raise HTTPException(422, "O vínculo com pessoas é exclusivo dos atributos.")
    related = str(payload.related_mention_id) if payload.related_mention_id else None
    if related and not any(m["id"] == related for m in mentions):
        raise HTTPException(422, "Selecione uma marcação deste registro.")
    if payload.field_name in rules.MENTIONED_EVENTS:
        if payload.normalized_date or payload.approximate_time:
            raise HTTPException(422, "Use a data histórica do evento mencionado.")
    elif (payload.normalized_date or payload.approximate_time or payload.date_detail) and (
        rules.FIELD_GROUP.get(payload.field_name) != "date" or payload.occurrence != "primary"
        or not (payload.normalized_date or payload.date_detail)
    ):
        raise HTTPException(422, "Informe a data normalizada na ocorrência principal da data do evento.")
    if payload.documented_sex and not payload.field_name.endswith("_gender"):
        raise HTTPException(422, "O sexo documentado só se aplica a campos de sexo.")
    if payload.source_inconsistency and (
        payload.place_source != "text" or not (
            payload.documented_sex in {"masculino", "feminino"} or payload.historical_birth_status
            or payload.date_detail or payload.normalized_date or payload.normalized_value
        )
    ):
        raise HTTPException(422, "Selecione o trecho divergente e preencha o valor interpretado.")
    if payload.field_name in {"legitimacy_status", "person_legitimacy_status"} and not payload.historical_birth_status:
        raise HTTPException(422, "Selecione a condição de nascimento indicada no trecho.")
    if payload.historical_birth_status and payload.field_name not in {"legitimacy_status", "person_legitimacy_status"}:
        raise HTTPException(422, "Use a classificação no campo de condição de nascimento.")
    typed, new_person = _normalized_columns(rid, state["record"]["record_type"], payload, text)
    if (person_id := typed.get("person_id")) and not new_person:
        from .persons import person_name_summaries

        already_in_record = any(
            item.get("person_id") == person_id and item.get("field_name") == payload.field_name
            for item in mentions
        )
        registered_scribe = payload.field_name == "scribe_name" and pages._select_in(
            "scribes", "person_id", [person_id], "id"
        )
        if not (already_in_record or registered_scribe or person_name_summaries([person_id], user)):
            raise HTTPException(404, "Perfil do acervo não encontrado ou indisponível.")
    if payload.date_detail and payload.field_name in DATE_CONTENT:
        # Verifica a migração antes de gravar a evidência e o voto.
        try:
            table, column = _date_destination(payload.field_name, state["record"]["record_type"])
            client.table(table).select(column).limit(0).execute()
        except APIError as exc:
            if exc.code in {"PGRST204", "42703"}:
                raise HTTPException(503, "A migração 070 é necessária para salvar a precisão da data.") from exc
            raise
    exact_day = payload.date_detail.exact_day if payload.date_detail else payload.normalized_date
    editorial = {"documented_sex": payload.documented_sex, "book_parish_id": state.get("book_parish_id") if payload.field_name in PLACE_FIELDS else None,
                 "historical_birth_status": payload.historical_birth_status,
                 "occurrence": payload.occurrence, "related_mention_id": related,
                 "approximate_time": payload.approximate_time,
                 "date_detail": payload.date_detail.model_dump(mode="json", exclude_none=True) if payload.date_detail else None,
                 "normalized_date": exact_day.isoformat() if exact_day else None}
    candidates = [m for m in mentions if m.get("field_name") == payload.field_name
                  and (segments or payload.place_source == "inferred"
                       or _matches_book_place(m.get("text"), text, state.get("book_place_aliases", [])))
                  and all(m.get(column) == value for column, value in typed.items())
                  and [(s["line_id"], _segment_bounds(s, line_texts.get(s["line_id"], "")))
                       for s in m.get("segments") or []] == shape]
    is_gender = payload.field_name.endswith("_gender")
    has_specification = payload.field_name in {"person_name", "person_other_attribute"}
    if candidates and (has_specification or is_attribute or typed or payload.historical_birth_status or is_gender or rules.FIELD_GROUP.get(payload.field_name) == "date"):
        creations = {event["mention_id"]: event for event in _context_events([page["id"] for page in state["pages"]], rid)
                     if event.get("event") == "mention" and event.get("mention_id")}
        expected_versions = {segment["line_id"]: segment["transcription_id"] for segment in segments}
        matching = []
        for mention in candidates:
            creation = creations.get(mention["id"], {})
            if payload.place_source == "inferred" and creation.get("place_source") != "inferred":
                continue
            if has_specification and creation.get("note") != (" ".join((payload.note or "").split()) or None):
                continue
            original_versions = {segment["line_id"]: segment.get("transcription_id")
                                 for segment in creation.get("segments") or []}
            if (is_attribute or typed or payload.historical_birth_status or payload.source_inconsistency or is_gender) and original_versions != expected_versions:
                continue
            if payload.field_name in rules.MENTIONED_EVENTS and creation.get("date_detail") != editorial["date_detail"]:
                continue
            if is_attribute and (creation.get("subjects") != subjects or creation.get("kinship") != payload.kinship):
                continue
            if bool(creation.get("source_inconsistency")) != payload.source_inconsistency:
                continue
            if is_gender and creation.get("documented_sex") != payload.documented_sex:
                continue
            if payload.source_inconsistency and any(
                creation.get(key) != editorial[key] for key in ("date_detail", "normalized_date", "approximate_time")
            ):
                continue
            if payload.historical_birth_status and (
                creation.get("historical_birth_status") or historical_birth_status(mention.get("text"))
            ) != payload.historical_birth_status:
                continue
            matching.append(mention)
        candidates = matching
    existing = next(iter(candidates), None)
    if existing:
        # O mesmo trecho no mesmo campo é o mesmo alvo: vira confirmação.
        rules.append_events(client, page_id, str(user.id), [{
            "kind": "context", "event": "mention_vote", "mention_id": existing["id"], "record_id": rid,
            "decision": "confirmed", "transcription_id": first.get("transcription_id"),
            "level": rules.level_of(user), "weight": rules.weight_of(user), **editorial}])
        return "Marcação atualizada."
    seq = max([m.get("seq") or 0 for m in _all_mention_rows(rid)] or [0]) + 1
    mention_id = str(uuid.uuid4())
    head = {
        "id": mention_id, "record_id": rid, "group_key": f"ctx:{payload.field_name}", "field_name": payload.field_name,
        "line_id": first.get("line_id"), "token_start": first.get("token_start"), "token_end": first.get("token_end"),
        "char_start": first.get("char_start"), "char_end": first.get("char_end"), "text": text, "seq": seq, **typed}
    tail = [{
        "record_id": rid, "group_key": _span_key(payload.field_name, mention_id), "field_name": payload.field_name,
        "line_id": s["line_id"], "token_start": s["token_start"], "token_end": s["token_end"],
        "char_start": s["char_start"], "char_end": s["char_end"], "text": s["text"], "seq": seq + i}
        for i, s in enumerate(segments[1:], start=1)]
    event = {
        "kind": "context", "event": "mention", "mention_id": mention_id, "record_id": rid,
        "field": payload.field_name, "line_id": first.get("line_id"), "transcription_id": first.get("transcription_id"),
        "token_start": first.get("token_start"), "token_end": first.get("token_end"),
        "char_start": first.get("char_start"), "char_end": first.get("char_end"),
        "segments": [{k: s[k] for k in ("line_id", "transcription_id", "token_start", "token_end")} for s in segments],
        "text": text, "place_source": payload.place_source, "source_inconsistency": payload.source_inconsistency,
        "subjects": subjects, "kinship": payload.kinship,
        "note": " ".join((payload.note or "").split()) or None,
        "decision": "confirmed", "level": rules.level_of(user), "weight": rules.weight_of(user), **editorial}
    if typed:
        try:
            client.rpc("store_marriage_mention", {
                "mention_rows": [head, *({"id": str(uuid.uuid4()), **row} for row in tail)],
                "new_person": new_person, "image_id": page_id, "actor_id": str(user.id), "event": event,
            }).execute()
        except APIError as exc:
            if payload.field_name in {"person_will", "person_left_children", "person_last_sacraments"} and exc.code in {"PGRST204", "42703", "23514"}:
                raise HTTPException(503, "A migração 082 é necessária para salvar os atributos de óbito.") from exc
            _typed_schema_error(exc)
            raise
    else:
        client.table("record_field_mentions").insert(head).execute()
        if tail:
            client.table("record_field_mentions").insert(tail).execute()
        rules.append_events(client, page_id, str(user.id), [event])
    return "Trecho marcado."


class MentionBatch(BaseModel):
    mentions: list[MentionIn] = Field(min_length=1, max_length=20)


@router.post("/records/{record_id}/mentions/batch")
def save_mentions(record_id: UUID, payload: MentionBatch, user: User = Depends(current_user)) -> dict:
    rid = str(record_id)
    state = lapidar.record_state(rid, user)
    saved = []
    error = None
    for mention in payload.mentions:
        try:
            _write_mention(rid, mention, user, state)
        except HTTPException as exc:
            error = exc.detail
            break
        saved.append(mention.field_name)
    context = record_context(rid, user)
    fields = dict.fromkeys(mention.field_name for mention in payload.mentions[:len(saved)] if not mention.availability)
    for field in fields:
        _derive_field(rid, state["record"]["record_type"], field, state, context["mentions"])
    _refresh_village_dates(saved)
    if any(field in rules.CONTEXT_NAME_FIELDS for field in fields):
        return {"saved": len(saved), "error": error, "context": record_context(rid, user)}
    context["content"].update({key: value for key, value in (pages._record_contents([rid]).get(rid) or {}).items()
                          if key in rules.FIELD_LEVEL or key in CONTEXT_CONTENT})
    return {"saved": len(saved), "error": error, "context": context}


def _finish_mention(record_id: str, field: str, user: User, state: dict, message: str) -> dict:
    context = record_context(record_id, user)
    _derive_field(record_id, state["record"]["record_type"], field, state, context["mentions"])
    _refresh_village_dates([field])
    context["content"].update({k: v for k, v in (pages._record_contents([record_id]).get(record_id) or {}).items()
                          if k in rules.FIELD_LEVEL or k in CONTEXT_CONTENT})
    return {"message": message, "context": context}


def _refresh_village_dates(fields: list[str]) -> None:
    if any(field in DATE_CONTENT or field in BAPTISM_PERSON_FIELDS or field.endswith("_residence")
           or field in rules.CONTEXT_NAME_FIELDS or field in {"place", "spouse_a_age", "spouse_b_age", "legitimacy_status"}
           for field in fields):
        from .village import invalidate_cache
        invalidate_cache()


class OrderIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # Áreas do registro, inclusive destinos ainda sem linhas.
    areas: list[str] = Field(max_length=200)
    # Linhas de cada área, na ordem de leitura.
    lines: dict[str, list[str]]
    expected_lines: dict[str, list[str]] | None = None


@router.post("/records/{record_id}/order")
def save_order(record_id: UUID, payload: OrderIn, user: User = Depends(current_user), compact: bool = False) -> dict:
    """Salva a ordem de leitura e a associação explícita de linhas a áreas."""
    rules.require(user, "segment.classify", "Organizar a ordem do texto exige o nível Cacho.")
    rid = str(record_id)
    with ExitStack() as locks:
        page_ids = set(_record_pages(rid))
        for page_id in sorted(page_ids):
            lapidar._guard(page_id)
            locks.callback(lapidar._release, page_id)
        state = lapidar.record_state(rid, user)
        area_pages = {item["id"]: item["page_id"] for item in state["components"]}
        record_areas = {item["id"] for item in state["components"] if item.get("region_type") == "record"}
        current = {line["id"]: line for line in state["lines"]}
        current_areas = {line["region_id"] for line in current.values()}
        requested_areas = set(payload.areas)
        requested_lines = [line_id for ids in payload.lines.values() for line_id in ids]
        if (len(requested_areas) != len(payload.areas) or set(payload.lines) != requested_areas
                or not current_areas <= requested_areas <= area_pages.keys()
                or sorted(requested_lines) != sorted(current)
                or any(page["id"] not in page_ids for page in state["pages"])):
            raise HTTPException(409, "As áreas ou linhas do registro mudaram. Atualize a página antes de organizar.")
        if payload.expected_lines is not None:
            current_layout: dict[str, list[str]] = {}
            for line in current.values():
                current_layout.setdefault(line["region_id"], []).append(line["id"])
            desired_layout = {area: ids for area, ids in payload.lines.items() if ids}
            expected_layout = {area: ids for area, ids in payload.expected_lines.items() if ids}
            if current_layout not in (expected_layout, desired_layout):
                raise HTTPException(409, "A ordem das linhas mudou. Atualize o registro antes de organizar novamente.")
        changes = []
        for area_id, ids in payload.lines.items():
            for order, line_id in enumerate(ids, start=1):
                previous = current[line_id]
                if area_id in record_areas and previous["region_id"] != area_id:
                    raise HTTPException(422, "Mova a linha para uma sub-área de texto do registro paroquial.")
                if area_pages[area_id] != previous["page_id"]:
                    raise HTTPException(422, "A linha só pode ser movida para uma área da mesma página.")
                if previous["region_id"] != area_id or previous["reading_order"] != order:
                    changes.append((line_id, previous["region_id"], {"region_id": area_id, "reading_order": order}))
        client = pages._client()
        for line_id, previous_area, patch in changes:
            updated = client.table("lines").update(patch).eq("id", line_id).eq("region_id", previous_area).execute()
            if not updated.data:
                raise HTTPException(409, "Uma linha foi alterada durante o salvamento. Atualize o registro.")
        if state["pages"]:
            rules.append_events(client, state["pages"][0]["id"], str(user.id), [{
                "kind": "context", "event": "reading_order", "record_id": rid, "areas": payload.areas,
                "lines": payload.lines, "level": rules.level_of(user)}])
    result = {"message": "Ordem do texto gravada."}
    if not compact:
        result["context"] = record_context(rid, user)
    return result


def _mention_or_404(mention_id: str) -> dict:
    rows = pages._client().table("record_field_mentions").select("*").eq("id", mention_id).limit(1).execute().data or []
    if not rows:
        raise HTTPException(404, "Marcação não encontrada.")
    return rows[0]


class MentionDecisionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["confirmed", "doubt"]


@router.post("/mentions/{mention_id}/decision")
def decide_mention(mention_id: UUID, payload: MentionDecisionIn, user: User = Depends(current_user)) -> dict:
    mention = _mention_or_404(str(mention_id))
    rules.require_field(user, mention["field_name"])
    rid = mention["record_id"]
    context = record_context(rid, user)
    state = next(m for m in context["mentions"] if m["id"] == mention["id"])
    if payload.decision == "confirmed" and state["status"] == "recheck":
        raise HTTPException(409, f"{state['stale_reason']} Remova e marque o trecho novamente.")
    if state["mine"] == payload.decision:
        return {"message": "Sua decisão já estava registrada.", "context": context}
    line = next((l for l in context["lines"] if l["id"] == mention.get("line_id")), None)
    page_id = (line or {}).get("page_id") or (context["pages"][0]["id"] if context["pages"] else None)
    rules.append_events(pages._client(), page_id, str(user.id), [{
        "kind": "context", "event": "mention_vote", "mention_id": mention["id"], "record_id": rid,
        "decision": payload.decision, "transcription_id": ((line or {}).get("version") or {}).get("id"),
        "level": rules.level_of(user), "weight": rules.weight_of(user)}])
    updated = record_context(rid, user)
    field = mention["field_name"]
    record_type = updated["record"]["record_type"]
    if (state.get("source_inconsistency") or field in DATE_CONTENT
            or (record_type == "baptism" and (field in BAPTISM_PERSON_FIELDS or field == "legitimacy_status"))
            or (record_type == "marriage" and field in rules.MARRIAGE_PERSON_ROLES)
            or (record_type == "death" and field in rules.DEATH_PERSON_ROLES)
            or field == "person_name"):
        _derive_field(rid, record_type, field, updated, updated["mentions"])
        updated["content"].update({key: value for key, value in (pages._record_contents([rid]).get(rid) or {}).items()
                                   if key in rules.FIELD_LEVEL or key in CONTEXT_CONTENT})
    _refresh_village_dates([field])
    return {"message": "Marcação confirmada." if payload.decision == "confirmed" else "Dúvida registrada.",
            "context": updated}


@router.delete("/mentions/{mention_id}")
def remove_mention(mention_id: UUID, user: User = Depends(current_user)) -> dict:
    mention = _mention_or_404(str(mention_id))
    rid = mention["record_id"]
    context = record_context(rid, user)
    state = next(m for m in context["mentions"] if m["id"] == mention["id"])
    if not (state["mine_author"] or rules.can(user, "context.hypothesis")):
        raise HTTPException(403, "Só quem marcou, o Vinho ou a administração removem esta marcação.")
    pages._client().table("record_field_mentions").delete().eq("id", mention["id"]).execute()
    pages._client().table("record_field_mentions").delete().eq("record_id", rid).eq(
        "group_key", _span_key(mention.get("field_name") or "", mention["id"])).execute()
    page_id = context["pages"][0]["id"] if context["pages"] else None
    if page_id:
        rules.append_events(pages._client(), page_id, str(user.id), [{
            "kind": "context", "event": "mention_removed", "mention_id": mention["id"], "record_id": rid,
            "field": mention.get("field_name"), "text": mention.get("text"), "level": rules.level_of(user)}])
    editorial = [item for item in context["mentions"] if item["id"] != mention["id"]]
    _derive_field(rid, context["record"]["record_type"], mention["field_name"], context, editorial)
    _refresh_village_dates([mention["field_name"]])
    return {"message": "Marcação removida.", "context": record_context(rid, user)}


class HypothesisIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    statement: str = Field(min_length=3, max_length=800)
    subject: str | None = Field(default=None, max_length=200)
    relation: str | None = Field(default=None, max_length=120)
    alternatives: list[str] = Field(default_factory=list, max_length=10)
    evidence_mentions: list[str] = Field(default_factory=list, max_length=30)
    evidence_note: str = Field(min_length=3, max_length=1500)
    place: str | None = Field(default=None, max_length=300)
    period: str | None = Field(default=None, max_length=120)
    approximate: bool = False


@router.post("/records/{record_id}/hypotheses")
def add_hypothesis(record_id: UUID, payload: HypothesisIn, user: User = Depends(current_user)) -> dict:
    rules.require(user, "context.hypothesis", "Registrar hipóteses exige o nível Vinho.")
    rid = str(record_id)
    page_ids = _record_pages(rid)
    if not page_ids:
        raise HTTPException(422, "O registro não tem página.")
    known = {m["id"] for m in _mentions(rid)}
    if any(m not in known for m in payload.evidence_mentions):
        raise HTTPException(422, "A evidência precisa ser uma marcação deste registro.")
    clean = lambda value: " ".join((value or "").split()) or None  # noqa: E731
    rules.append_events(pages._client(), page_ids[0], str(user.id), [{
        "kind": "context", "event": "hypothesis", "id": str(uuid.uuid4()), "record_id": rid,
        "statement": clean(payload.statement), "subject": clean(payload.subject), "relation": clean(payload.relation),
        "alternatives": [a for a in (clean(x) for x in payload.alternatives) if a],
        "evidence_mentions": payload.evidence_mentions, "evidence_note": clean(payload.evidence_note),
        "place": clean(payload.place), "period": clean(payload.period), "approximate": payload.approximate,
        "level": rules.level_of(user), "weight": rules.weight_of(user)}])
    return {"message": "Hipótese registrada, identificada como tal.", "context": record_context(rid, user)}


class HypothesisReviewIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["supported", "contested", "withdrawn"]
    note: str | None = Field(default=None, max_length=800)


@router.post("/records/{record_id}/hypotheses/{hypothesis_id}/review")
def review_hypothesis(record_id: UUID, hypothesis_id: str, payload: HypothesisReviewIn,
                      user: User = Depends(current_user)) -> dict:
    rid = str(record_id)
    page_ids = _record_pages(rid)
    events = _context_events(page_ids, rid)
    hypothesis = next((e for e in events if e.get("event") == "hypothesis" and e.get("id") == hypothesis_id), None)
    if not hypothesis:
        raise HTTPException(404, "Hipótese não encontrada.")
    author = hypothesis["actor"] == str(user.id)
    if payload.status == "withdrawn":
        if not (author or rules.level_of(user) == "admin"):
            raise HTTPException(403, "Só quem registrou a hipótese pode retirá-la.")
    else:
        rules.require(user, "context.hypothesis", "Revisar hipóteses exige o nível Vinho.")
        if author:
            raise HTTPException(403, "A revisão de uma hipótese cabe a outra pessoa.")
    rules.append_events(pages._client(), page_ids[0], str(user.id), [{
        "kind": "context", "event": "hypothesis_review", "hypothesis_id": hypothesis_id, "record_id": rid,
        "status": payload.status, "note": " ".join((payload.note or "").split()) or None,
        "level": rules.level_of(user), "weight": rules.weight_of(user)}])
    return {"message": "Revisão registrada. A hipótese continua identificada como hipótese.",
            "context": record_context(rid, user)}
