"""Avaliações de especificidade vinculadas à evidência do registro."""
from __future__ import annotations

from hashlib import sha256
import json
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from supabase_auth.types import User

from . import contextualizar, pages
from ..core import contribution_rules as rules
from ..core.archive_access import ensure_visible_record, visible_record_ids
from ..core.auth import current_user, is_workspace_admin
from ..core.information_quality import RUBRICS, date_level

router = APIRouter(prefix="/api/qualidade", tags=["qualidade"])
Basis = Literal["documented", "inferred", "uncertain", "inconclusive"]
RECORD_TYPES = {"baptism": "Batismo", "marriage": "Casamento", "death": "Óbito"}
SECONDARY_EVENTS = {
    "birth": ("Nascimento", ("birth_datetime", "birth_place")),
    "burial": ("Sepultamento", ("burial_datetime", "burial_place")),
}


class AssessmentIn(BaseModel):
    level: Annotated[int, Field(strict=True, ge=1, le=10)] | None
    basis: Basis
    note: str = Field(default="", max_length=1200)
    source_record_ids: list[UUID] = Field(default_factory=list, max_length=12)
    evidence_version: str = Field(min_length=64, max_length=64)


def _assessment_allowed(user: User) -> bool:
    return is_workspace_admin(user)


def _mention_category(field: str) -> str:
    group = rules.FIELD_GROUP.get(field)
    if field.endswith("_gender") or field == "relationship":
        return "attribute"
    if group == "place" or field.endswith(("_residence", "_origin")):
        return "location"
    return {"person": "name", "relation": "name", "date": "date"}.get(group, "attribute")


def _targets(context: dict) -> list[dict]:
    """A menção principal e suas repetições pertencem à mesma avaliação."""
    record, document = context["record"], context["document"]
    mention_by_field = {m["field_name"]: m for m in context["mentions"] if m["primary"] and m.get("text")
                        and m["status"] != "recheck" and not (record["record_type"] == "marriage"
                                                               and m["field_name"] in contextualizar.MARRIAGE_ROLE_SEX)}
    lines = {line["id"]: line for line in context["lines"]}
    references = {}
    targets = []

    def add(target_id, category, label, value, mentions=(), required_version=(), date_detail=None, page=None):
        evidence = [references[m["id"]] for m in mentions]
        versions = [(m.get("transcription_id"), m.get("segments"), m.get("normalized_value"), m.get("date_detail"))
                    for m in mentions]
        version = json.dumps([label, value, [{k: v for k, v in ref.items() if k != "status"} for ref in evidence], versions,
                              required_version, date_detail],
                             sort_keys=True, ensure_ascii=False).encode()
        targets.append({
            "id": target_id, "category": category, "label": label, "value": value,
            "evidence": evidence, "evidence_version": sha256(version).hexdigest(),
            "date_detail": date_detail,
            "suggested_level": date_level(date_detail),
            "page_id": page or next((ref["page_id"] for ref in evidence if ref["page_id"]), None),
        })

    repeated = {}
    for mention in context["mentions"]:
        if not mention.get("text") or mention["status"] == "recheck":
            continue
        line = lines.get(mention.get("line_id")) or {}
        references[mention["id"]] = {
            "id": mention["id"], "label": mention["label"], "text": mention["text"],
            "status": mention["status"], "origin": mention["place_source"],
            "page_id": line.get("page_id"), "page_number": line.get("page_number"),
        }
        if mention.get("occurrence") == "repeat":
            repeated.setdefault(mention["field_name"], []).append(mention)

    first_page = next(iter(context["pages"]), {}).get("id")
    add("record-source", "source", "Fonte do registro", document["title"], page=first_page,
        required_version=(document["id"], [(p["id"], p["number"]) for p in context["pages"]]))
    event_fields = ("event_datetime", "place", "baptized_given_name", "deceased_name", "spouse_a_name", "spouse_b_name",
                    "witness_a", "witness_b", "godfather_name", "godmother_name", "scribe_name")
    event_mentions = [mention_by_field[f] for f in event_fields if f in mention_by_field]
    add("record-event", "event", RECORD_TYPES.get(record["record_type"], "Evento do registro"),
        None, event_mentions, page=first_page,
        required_version=(record["record_type"], context["ready"]))
    for key, (label, fields) in SECONDARY_EVENTS.items():
        event_mentions = [mention_by_field[f] for f in fields if f in mention_by_field]
        if event_mentions:
            add(f"event-{key}", "event", label, None, event_mentions)

    for field, mention in mention_by_field.items():
        category = _mention_category(field)
        normalized = mention.get("normalized_value") or {}
        detail = mention.get("date_detail") or normalized.get("date_detail")
        value = normalized.get("label") or mention.get("documented_sex") or mention["text"]
        if normalized.get("kind") == "age":
            age = normalized["value"]
            value = f"{age} {'ano' if age == 1 else 'anos'}"
        repetitions = [item for item in repeated.get(field, []) if item.get("related_mention_id") in (None, mention["id"])]
        add(f"mention-{mention['id']}", category, mention["label"],
            value, [mention, *repetitions],
            required_version=(normalized, mention.get("transcription_id")), date_detail=detail)
        if field in ("family_residence", "father_residence", "mother_residence", "spouse_a_residence", "spouse_b_residence", "signer"):
            label = "Assinatura" if field == "signer" else mention["label"]
            add(f"attribute-{mention['id']}", "attribute", label, mention["text"], [mention])
    return targets


def _references(ids: list[str]) -> list[dict]:
    records = pages._select_in("records", "id", ids, "id,document_id,record_type,record_label") if ids else []
    documents = pages._select_in("documents", "id", sorted({r["document_id"] for r in records}), "id,title") if records else []
    titles = {d["id"]: d.get("title") for d in documents}
    return [dict(row, title=titles.get(row["document_id"]) or RECORD_TYPES.get(row["record_type"]) or "Registro")
            for row in records]


def _response(context: dict, targets: list[dict], user: User) -> dict:
    record_id = context["record"]["id"]
    events = rules.events_for_pages(pages._client(), [p["id"] for p in context["pages"]], "quality")
    latest = {}
    for event in events:
        if (event.get("record_id") != record_id or event.get("event") != "assessment"
                or event.get("authority") != "admin"):
            continue
        latest[event["target_id"]] = event
    source_ids = {rid for event in latest.values() for rid in event["source_record_ids"]}
    visible = visible_record_ids(user, source_ids)
    refs = {row["id"]: row for row in _references(sorted(visible))}
    result = []
    for target in targets:
        event = latest.get(target["id"])
        assessment = None
        if event and set(event["source_record_ids"]).issubset(visible):
            assessment = {key: event[key] for key in ("level", "basis", "note", "at")}
            assessment.update(mine=event["actor"] == str(user.id),
                              sources=[refs[r] for r in event["source_record_ids"] if r in refs],
                              stale=event["evidence_version"] != target["evidence_version"])
        result.append({**target, "assessment": assessment})
    return {"record": context["record"], "document": context["document"], "ready": context["ready"],
            "targets": result, "can_assess": _assessment_allowed(user)}


def _validate(payload: AssessmentIn, target: dict, references: list[dict]) -> None:
    category = target["category"]
    max_level = len(RUBRICS[category]["levels"])
    if payload.level is not None and payload.level > max_level:
        raise HTTPException(422, f"O nível máximo de {RUBRICS[category]['label'].lower()} é {max_level}.")
    if (payload.level is None) != (payload.basis == "inconclusive"):
        raise HTTPException(422, f"Selecione um nível de 1 a {max_level} ou registre como inconclusivo.")
    if payload.basis in ("inferred", "uncertain") and not payload.note.strip():
        raise HTTPException(422, "Explique brevemente a inferência ou a incerteza.")
    minimum = {"source": 7, "event": 9}.get(category, 10)
    if payload.level is not None and (payload.level >= minimum or (category == "name" and payload.level == 4)) and (not payload.note.strip() or not references):
        raise HTTPException(422, "Vincule outra fonte e descreva o que ela sustenta.")
    if category == "name" and payload.level in (4, 5) and payload.basis != "documented":
        raise HTTPException(422, "A consistência e a assinatura exigem evidência documentada.")
    if category == "name" and payload.level == 5 and not payload.note.strip():
        raise HTTPException(422, "Indique em qual fonte está a assinatura do próprio indivíduo.")
    if payload.level == 10 and payload.basis != "documented":
        raise HTTPException(422, "O nível 10 exige uma afirmação documentada e corroborada por fonte independente.")
    if target["category"] == "date" and payload.level is not None:
        maximum = date_level(target["date_detail"], corroborated=payload.level == 10)
        if maximum is not None and payload.level > maximum:
            raise HTTPException(422, f"A precisão registrada para esta data permite até o nível {maximum}.")
        if maximum is None and payload.level >= 6:
            raise HTTPException(422, "Registre a precisão da data em Contextualizar antes de usar este nível.")


@router.get("/criterios")
def criteria() -> dict:
    return RUBRICS


@router.get("/registros/{record_id}")
def get_record_quality(record_id: UUID, response: Response, user: User = Depends(current_user)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    ensure_visible_record(user, str(record_id))
    context = contextualizar.record_context(str(record_id), user)
    return _response(context, _targets(context), user)


@router.put("/registros/{record_id}/avaliacoes/{target_id}")
def save_assessment(record_id: UUID, target_id: str, payload: AssessmentIn, user: User = Depends(current_user)) -> dict:
    if not _assessment_allowed(user):
        raise HTTPException(403, "Somente a administração pode classificar a qualidade.")
    rid = str(record_id)
    context = contextualizar.record_context(rid, user)
    targets = _targets(context)
    target = next((item for item in targets if item["id"] == target_id), None)
    if not target:
        raise HTTPException(404, "Esta informação não está mais disponível no registro.")
    if target["evidence_version"] != payload.evidence_version:
        raise HTTPException(409, "A informação mudou. Reabra o registro para avaliar a versão atual.")
    source_ids = list(dict.fromkeys(str(r) for r in payload.source_record_ids))
    if rid in source_ids:
        raise HTTPException(422, "Escolha outro registro como fonte complementar.")
    references = _references(source_ids)
    if len(references) != len(source_ids):
        raise HTTPException(422, "Uma das fontes complementares não foi encontrada no acervo.")
    _validate(payload, target, references)
    page_id = target["page_id"] or next(iter(context["pages"]), {}).get("id")
    if not page_id:
        raise HTTPException(409, "Associe uma página ao registro antes de avaliar a informação.")
    rules.append_events(pages._client(), page_id, str(user.id), [{
        "kind": "quality", "event": "assessment", "record_id": rid, "target_id": target_id,
        "authority": "admin",
        "category": target["category"], "level": payload.level, "basis": payload.basis,
        "note": payload.note.strip(), "source_record_ids": source_ids, "evidence_version": target["evidence_version"],
    }])
    return _response(context, targets, user)
