"""Registros semânticos e conteúdo estruturado.

O conteúdo é dividido em record_content (campos comuns aos tipos) +
<tipo>_record_content (peculiaridades: baptism/marriage/death).

GET  /api/records                    fila de registros com status do conteúdo
GET  /api/records/{id}               detalhe + transcrição montada por áreas
PUT  /api/records/{id}/content       grava os campos estruturados (upsert)
PUT  /api/records/{id}/mentions      grava menções palavra→campo e deriva o conteúdo
"""
from __future__ import annotations

import unicodedata
import json
from collections import defaultdict
from typing import Any
from uuid import UUID, uuid5

from fastapi import APIRouter, Body, Depends, HTTPException
from postgrest.exceptions import APIError
from pydantic import BaseModel
from supabase_auth.types import User

from ..core.archive_access import visible_document_ids
from ..core.auth import current_user
from ..core.supabase_client import get_supabase_client
from .pages import _display_label, _record_contents, _select_in, SPECIFIC_CONTENT_TABLES

router = APIRouter(prefix="/api/records", tags=["records"])


COMMON_FIELDS = [
    "full_transcription", "sections", "event_datetime",
    "place", "parish", "parish_id", "scribe_name",
]

# Nome do referido → record_persons (não é coluna de conteúdo).
# field_name → (role, seq). Batismo/óbito: 1 pessoa; casamento: 2 noivos.
PERSON_FIELDS: dict[str, tuple[str, int]] = {
    "baptized_given_name": ("referred", 1),
    "deceased_name": ("referred", 1),
    "spouse_a_name": ("spouse_a", 1),
    "spouse_b_name": ("spouse_b", 2),
}

SPECIFIC_FIELDS: dict[str, list[str]] = {
    "baptism": [
        "birth_datetime", "birth_place",
        "baptized_gender", "legitimacy_status",
        "father_name", "father_origin", "father_residence", "father_occupation",
        "father_civil_status",
        "mother_name", "mother_origin", "mother_residence", "mother_occupation",
        "mother_civil_status",
        "family_residence", "parents_marriage_place",
        "paternal_grandfather", "paternal_grandmother",
        "maternal_grandfather", "maternal_grandmother",
        "paternal_grandfather_origin", "paternal_grandmother_origin",
        "maternal_grandfather_origin", "maternal_grandmother_origin",
        "godfather_name", "godmother_name", "witness_a", "witness_b",
        "godfather_civil_status", "godmother_civil_status",
        "witness_a_civil_status", "witness_b_civil_status",
        "additional_information",
    ],
    "marriage": [
        "spouse_a_father_name", "spouse_a_mother_name",
        "spouse_a_birth_date",
        "spouse_b_father_name", "spouse_b_mother_name",
        "spouse_b_birth_date",
        "witness_a", "witness_b", "dispensations", "regime",
        "additional_information",
    ],
    "death": [
        "deceased_age", "deceased_birth_date",
        "deceased_birth_place", "burial_datetime", "burial_place",
        "cause_of_death", "informant_name", "informant_relation",
        "sacraments", "additional_information",
    ],
}

ALL_CONTENT_FIELDS = COMMON_FIELDS + list(PERSON_FIELDS) + [
    field for fields in SPECIFIC_FIELDS.values() for field in fields]

# baptism_datetime virou event_datetime (comum); aceito como alias na entrada.
# priest_name → scribe_name: o campo é o padre que ESCREVEU o assento.
FIELD_ALIASES = {"baptism_datetime": "event_datetime", "priest_name": "scribe_name"}


def _client():
    return get_supabase_client()


def _region_sort_key(region: dict) -> tuple:
    order = region.get("reading_order")
    if order:
        return (0, order)
    polygon = region.get("polygon") or []
    top = min((p[1] for p in polygon if isinstance(p, list) and len(p) >= 2), default=0)
    left = min((p[0] for p in polygon if isinstance(p, list) and len(p) >= 2), default=0)
    return (1, top, left)


def _record_pages(record_ids: list[str]) -> dict[str, list[dict]]:
    """record_id → páginas (imagem) que contêm áreas do registro.

    A pertinência vem de regions.record_id: main_text obrigatório e
    componentes adicionais mantêm áreas independentes, inclusive entre páginas.
    A hierarquia física não determina a associação semântica.
    """
    regions = _select_in("regions", "record_id", record_ids,
                         "id,record_id,capture_id")
    capture_ids = sorted({row["capture_id"] for row in regions
                          if row.get("capture_id")})
    captures = {row["id"]: row for row in _select_in(
        "face_captures", "id", capture_ids, "id,image_id")}
    image_ids = sorted({row["image_id"] for row in captures.values()
                        if row.get("image_id")})
    images = {row["id"]: row for row in _select_in(
        "images", "id", image_ids, "id,original_filename,digital_order")}

    result: dict[str, list[dict]] = {}
    for region in regions:
        capture = captures.get(region.get("capture_id") or "") or {}
        image = images.get(capture.get("image_id") or "") or {}
        if not image:
            continue
        entry = {
            "id": image["id"],
            "filename": image.get("original_filename"),
            "page_number": image.get("digital_order"),
        }
        entries = result.setdefault(region["record_id"], [])
        if entry not in entries:
            entries.append(entry)
    for entries in result.values():
        entries.sort(key=lambda page: page.get("page_number") or 0)
    return result


def _record_transcription(record_id: str) -> dict:
    """Monta a transcrição do registro agrupada por área, na ordem de
    leitura: páginas por digital_order, áreas por reading_order/posição,
    linhas por reading_order. Cada seção conserva o identificador da área
    independente; regions.record_id confirma sua associação à unidade.
    A montagem textual não funde polígonos nem substitui o componente main_text."""
    regions = _select_in("regions", "record_id", [record_id])
    if not regions:
        return {"sections": [], "full_text": ""}

    capture_ids = sorted({row["capture_id"] for row in regions
                          if row.get("capture_id")})
    captures = {row["id"]: row for row in _select_in(
        "face_captures", "id", capture_ids, "id,image_id")}
    image_ids = sorted({row["image_id"] for row in captures.values()
                        if row.get("image_id")})
    images = {row["id"]: row for row in _select_in(
        "images", "id", image_ids, "id,digital_order")}

    def capture_order_key(capture_id: str) -> int:
        image = images.get((captures.get(capture_id) or {}).get("image_id") or "") or {}
        return image.get("digital_order") or 0

    ordered_captures = sorted(capture_ids, key=capture_order_key)

    # Linhas de cada área do registro + transcrições correntes.
    region_ids = [row["id"] for row in regions]
    lines = _select_in("lines", "region_id", region_ids)
    line_ids = [row["id"] for row in lines]
    transcriptions = _select_in(
        "line_transcriptions", "line_id", line_ids, "line_id,text,is_current")
    current_text = {row["line_id"]: row["text"] for row in transcriptions
                    if row.get("is_current")}

    lines_by_region: dict[str, list[dict]] = {}
    for line in lines:
        lines_by_region.setdefault(line.get("region_id"), []).append(line)

    sections: list[dict] = []
    capture_regions: dict[str, list[dict]] = {}
    for region in regions:
        capture_regions.setdefault(region.get("capture_id"), []).append(region)

    for capture_id in ordered_captures:
        cap_regions = sorted(
            capture_regions.get(capture_id, []), key=_region_sort_key)
        for region in cap_regions:
            region_lines = sorted(
                lines_by_region.get(region["id"], []),
                key=lambda line: line.get("reading_order") or 0)
            if not region_lines:
                continue
            section = {
                "region_id": region["id"],
                "region_type": region.get("region_type") or "unclassified",
                "lines": [{
                    "line_id": line["id"],
                    "reading_order": line.get("reading_order") or 0,
                    "text": current_text.get(line["id"]) or "",
                } for line in region_lines],
            }
            texts = [item["text"] for item in section["lines"] if item["text"]]
            section["text"] = " ".join(texts)
            sections.append(section)

    full_text = "\n".join(section["text"] for section in sections if section["text"])
    return {"sections": sections, "full_text": full_text}


@router.get("")
def list_records() -> list[dict]:
    client = _client()
    records = client.table("records").select(
        "id,document_id,record_type,record_label,completeness,extraction_status,"
        "is_verified,verified_at").order("created_at").execute().data or []
    if not records:
        return []
    document_ids = sorted({row["document_id"] for row in records})
    documents = {row["id"]: row for row in _select_in(
        "documents", "id", document_ids, "id,title,collection_id")}
    record_ids = [row["id"] for row in records]
    contents = _record_contents(record_ids)
    content_by_record = contents
    pages_by_record = _record_pages(record_ids)
    return [{
        **row,
        "display_label": _display_label(row["record_type"], content_by_record.get(row["id"])),
        "document_title": (documents.get(row["document_id"]) or {}).get("title"),
        "content": content_by_record.get(row["id"]),
        "pages": pages_by_record.get(row["id"], []),
    } for row in records]


@router.get("/{record_id}")
def get_record(record_id: UUID, user: User = Depends(current_user)) -> dict:
    record_id = str(record_id)
    client = _client()
    rows = client.table("records").select("*").eq("id", record_id).limit(1).execute().data
    if not rows:
        raise HTTPException(status_code=404, detail="Registro não encontrado.")
    record = rows[0]
    if record["document_id"] not in visible_document_ids(user, [record["document_id"]]):
        raise HTTPException(404, "Registro não encontrado.")
    document = client.table("documents").select(
        "id,title,collection_id").eq("id", record["document_id"]).limit(1).execute().data
    content = _record_contents([record_id]).get(record_id)
    mentions = client.table("record_field_mentions").select("*").eq(
        "record_id", record_id).order("seq").execute().data or []
    pages_by_record = _record_pages([record_id])
    pages = pages_by_record.get(record_id, [])
    return {
        "record": {**record, "display_label": _display_label(
            record.get("record_type"), content)},
        "document": (document[0] if document else None),
        "content": content,
        "mentions": mentions,
        "page_ids": [page["id"] for page in pages],
        "pages": pages,
        "transcription": _record_transcription(record_id),
    }


def _record_content_target(record_id: str) -> str:
    """record_type do registro — 400 se o tipo não tem tabela de conteúdo."""
    client = _client()
    rows = client.table("records").select("record_type").eq(
        "id", record_id).limit(1).execute().data
    if not rows:
        raise HTTPException(status_code=404, detail="Registro não encontrado.")
    record_type = rows[0].get("record_type")
    if record_type not in SPECIFIC_CONTENT_TABLES:
        raise HTTPException(
            status_code=400,
            detail=f"O tipo '{record_type}' ainda não tem conteúdo estruturado.")
    return record_type


def _split_content_fields(record_type: str, fields: dict) -> tuple[dict, dict, dict]:
    """Separa campos comuns (record_content), específicos do tipo e pessoas
    referidas (record_persons), aplicando aliases (baptism_datetime →
    event_datetime). Retorna (common, specific, persons_by_seq)."""
    specific_names = set(SPECIFIC_FIELDS.get(record_type, []))
    common, specific, persons = {}, {}, {}
    for key, value in fields.items():
        key = FIELD_ALIASES.get(key, key)
        if key in COMMON_FIELDS:
            common[key] = value
        elif key in PERSON_FIELDS:
            role, seq = PERSON_FIELDS[key]
            persons[seq] = {"seq": seq, "role": role, "name": str(value).strip() if value is not None else ""}
        elif key in specific_names:
            specific[key] = value
    return common, specific, persons


def _sync_persons(record_id: str, persons: dict[int, dict],
                  replace: bool) -> None:
    """Grava as pessoas referidas em record_persons.

    replace=True (menções, estado completo): exclui só as seqs removidas.
    replace=False (conteúdo parcial): altera só as seqs informadas.
    Vínculos sem mudanças conservam seus IDs e não são regravados.
    Cada menção resolve/cria a entidade em persons (person_id).
    """
    client = _client()
    existing = client.table("record_persons").select("*").eq("record_id",record_id).execute().data or []
    by_seq = {row["seq"]:row for row in existing}
    rows = [persons[seq] for seq in sorted(persons) if persons[seq]["name"]]
    if rows:
        new_people = []
        for row in rows:
            previous = by_seq.get(row["seq"], {})
            row["record_id"] = record_id
            mention_id = row.get("context_mention_id")
            if mention_id and mention_id == previous.get("context_mention_id") and previous.get("person_id"):
                row["person_id"] = previous["person_id"]
                continue
            if row.get("person_id"):
                continue
            # O papel no mesmo assento conserva o vínculo quando uma leitura
            # confirmada substitui a grafia anterior. Um vínculo explícito tem prioridade.
            if mention_id and previous.get("role") == row.get("role") and previous.get("person_id"):
                row["person_id"] = previous["person_id"]
                continue
            if previous.get("name") == row["name"] and previous.get("person_id"):
                row["person_id"] = previous["person_id"]
                continue
            person_id = str(uuid5(UUID(record_id), f'{row["seq"]}:{row["name"]}'))
            row["person_id"] = person_id
            new_people.append({"id": person_id, "name": row["name"]})
        if new_people:
            client.table("persons").upsert(new_people, on_conflict="id", ignore_duplicates=True).execute()
        changed = [row for row in rows if any(by_seq.get(row["seq"], {}).get(k) != v for k, v in row.items())]
        # PostgREST expects uniform JSON keys across rows.
        for with_source in (False, True):
            batch = [row for row in changed if ("context_mention_id" in row) == with_source]
            if batch:
                client.table("record_persons").upsert(batch, on_conflict="record_id,seq").execute()
    removed = [seq for seq in by_seq if (replace and seq not in persons) or (seq in persons and not persons[seq]["name"])]
    if removed:
        client.table("record_persons").delete().eq("record_id",record_id).in_("seq",removed).execute()


def _upsert_content(record_id: str, record_type: str, clean: dict,
                    mark_verified: bool, replace_persons: bool = False, *,
                    added_mentions: list[dict] | None = None,
                    removed_mentions: list[str] | None = None) -> dict:
    """Grava conteúdo, evidências e protagonistas na mesma transação."""
    common, specific, persons = _split_content_fields(record_type, clean)
    subjects = [
        {**row, "new_id": str(uuid5(UUID(record_id), f'{seq}:{row["name"]}'))}
        for seq, row in persons.items()
    ]
    try:
        _client().rpc("save_record_event", {
            "rid": record_id, "kind": record_type, "common_fields": common,
            "specific_fields": specific, "subjects": subjects, "verified": mark_verified,
            "replace_subjects": replace_persons, "added_mentions": added_mentions or [],
            "removed_mentions": removed_mentions or [],
        }).execute()
    except APIError as exc:
        if str(exc.code).startswith(("22", "23")):
            raise HTTPException(422, "Verifique as datas, pessoas e vínculos do registro.") from exc
        raise
    return _record_contents([record_id]).get(record_id) or {}


class ContentIn(BaseModel):
    fields: dict[str, Any]
    mark_verified: bool = False


@router.put("/{record_id}/content")
def put_record_content(record_id: str, payload: ContentIn) -> dict:
    record_type = _record_content_target(record_id)
    if payload.mark_verified:
        from ..core.document_semantics import composition_issues
        issues = composition_issues(record_type, _select_in("regions", "record_id", [record_id]))
        if issues:
            raise HTTPException(422, issues[0])
    clean = {}
    for key, value in payload.fields.items():
        aliased = FIELD_ALIASES.get(key, key)
        subjects = {"baptism": {"baptized_given_name"}, "death": {"deceased_name"},
                    "marriage": {"spouse_a_name", "spouse_b_name"}}
        if aliased not in (*COMMON_FIELDS, *SPECIFIC_FIELDS[record_type], *subjects[record_type]):
            raise HTTPException(422, f"Campo incompatível com o tipo de registro: {key}")
        if aliased != "sections" and value is not None and not isinstance(value, str):
            raise HTTPException(422, f"O campo {key} exige texto.")
        clean[aliased] = value
    return {"ok": True, "content": _upsert_content(
        record_id, record_type, clean, payload.mark_verified)}


class MentionIn(BaseModel):
    group_key: str
    field_name: str
    line_id: str | None = None
    token_start: int | None = None
    token_end: int | None = None
    char_start: int | None = None
    char_end: int | None = None
    text: str
    seq: int = 0


class MentionsIn(BaseModel):
    mentions: list[MentionIn]
    mark_verified: bool = False


@router.put("/{record_id}/mentions")
def put_record_mentions(record_id: str, payload: MentionsIn) -> dict:
    """Substitui as menções do registro e deriva os campos estruturados.

    Cada menção vira uma linha de record_field_mentions (treino da IA de
    sintaxe). O valor de cada campo é o texto literal das menções daquele
    campo, na ordem — gravado como source='human' em record_content +
    tabela específica do tipo.
    """
    record_type = _record_content_target(record_id)
    if payload.mark_verified:
        from ..core.document_semantics import composition_issues
        issues = composition_issues(record_type, _select_in("regions", "record_id", [record_id]))
        if issues:
            raise HTTPException(422, issues[0])
    client = _client()
    rows = [{
        "record_id": record_id,
        "group_key": mention.group_key,
        "field_name": mention.field_name,
        "line_id": mention.line_id,
        "token_start": mention.token_start,
        "token_end": mention.token_end,
        "char_start": mention.char_start,
        "char_end": mention.char_end,
        "text": mention.text,
        "seq": mention.seq,
    } for mention in payload.mentions]
    existing = client.table("record_field_mentions").select("*").eq("record_id",record_id).execute().data or []
    keys = ("record_id","group_key","field_name","line_id","token_start","token_end","char_start","char_end","text","seq")
    def fingerprint(row):
        return json.dumps({k:row.get(k) for k in keys},sort_keys=True,ensure_ascii=False)
    buckets = defaultdict(list)
    for row in existing:
        buckets[fingerprint(row)].append(row["id"])
    added=[]
    for row in rows:
        matching=buckets[fingerprint(row)]
        if matching:matching.pop()
        else:added.append(row)
    removed = [iid for values in buckets.values() for iid in values]

    # O mesmo nome pode aparecer em várias instâncias (título + parágrafo);
    # o valor canônico guarda o texto uma única vez — as menções já registram
    # todas as ocorrências para o treino.
    by_field: dict[str, list[str]] = {}
    seen: dict[str, set[str]] = {}
    for mention in sorted(payload.mentions, key=lambda m: m.seq):
        text = " ".join(mention.text.split())
        # Dedupe por forma normalizada: "José" pré-composto e "Jose+acento"
        # combinante são a mesma palavra para o valor canônico.
        norm = unicodedata.normalize("NFC", text).casefold()
        bucket = by_field.setdefault(mention.field_name, [])
        keys = seen.setdefault(mention.field_name, set())
        if text and norm not in keys:
            keys.add(norm)
            bucket.append(text)
    clean = {}
    for field, texts in by_field.items():
        key = FIELD_ALIASES.get(field, field)
        if key in ALL_CONTENT_FIELDS and key not in ("full_transcription", "sections"):
            clean[key] = " ".join(texts) if texts else None
    transcription = _record_transcription(record_id)
    clean["full_transcription"] = transcription["full_text"]
    clean["sections"] = transcription["sections"]
    # Menções = estado completo dos campos → pessoas referidas substituídas.
    content = _upsert_content(record_id, record_type, clean,
                             payload.mark_verified, replace_persons=True,
                             added_mentions=added, removed_mentions=removed)
    return {"ok": True, "content": content}


@router.patch("/{record_id}")
def update_record(record_id: str, payload: dict = Body(...)) -> dict:
    """Atribui o escriba que redigiu este registro (assinatura)."""
    data = {key: payload[key] for key in ("scribe_id",) if key in payload}
    if not data:
        raise HTTPException(status_code=422, detail="Nada para atualizar.")
    rows = _client().table("records").update(data).eq(
        "id", record_id).execute().data or []
    if not rows:
        raise HTTPException(status_code=404, detail="Registro não encontrado.")
    return rows[0]
