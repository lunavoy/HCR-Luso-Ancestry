"""Lapidar: corrigir a leitura da IA no contexto do registro inteiro.

docs/human/product/etapas-e-niveis-de-contribuicao.md, Parte I §2 e "Validação por peso":
- A unidade de trabalho é o registro: todas as linhas das áreas associadas
  por `record_id`, em todas as páginas, em ordem documental. O registro vizinho
  fica de fora.
- Correção pontual (todos os níveis): a pessoa seleciona UMA ocorrência,
  digita como aparece no papel e confirma. Salvar e confirmar no mesmo gesto é
  uma contribuição só (peso do autor sobre aquela leitura). Alterar a palavra
  gera nova versão da linha e reabre a validação integral.
- Sugerir leitura (todos): fica para a comparação do Vinho; não muda o texto.
- Linha inteira (Cacho+): edita e dá o veredito, com justificativa ao alterar.
- Gabarito (Vinho+): fixa a versão integral, identificada por versão,
  responsável e data. O peso 10 basta para validar.
- Concorrência: toda escrita informa a versão de base; se mudou, o servidor
  recusa (409) e devolve o estado atual, sem perder a proposta local.
Pular, abrir ou salvar rascunho nunca equivale a confirmar.
"""
from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import Body, APIRouter, Depends, HTTPException, Response
from fastapi.responses import JSONResponse
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field
from supabase_auth.types import User

from . import pages
from .records import _region_sort_key
from ..core import contribution_rules as rules
from ..core import line_review, reading
from ..core.auth import current_user
from ..core.archive_access import visible_document_ids

router = APIRouter(prefix="/api/lapidar", tags=["lapidar"])

TEXT_COMPONENTS_WITHOUT_LINES = {"seal", "stamp", "SealZone", "StampZone"}
VERSION_COLUMNS = ("id,line_id,text,source,ai_text,author_level,justification,created_at,created_by,"
                   "prediction_action,is_current,is_verified,confidence,model_name")
VERSION_COLUMNS_LEGACY = ("id,line_id,text,source,ai_text,created_at,created_by,prediction_action,is_current,"
                          "is_verified,confidence,model_name")


class Conflict(Exception):
    def __init__(self, message: str, state: dict | None):
        super().__init__(message)
        self.message, self.state = message, state


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _select(table: str, column: str, ids: list[str], columns: str, legacy: str | None = None) -> list[dict]:
    if not ids:
        return []
    try:
        return pages._select_in(table, column, ids, columns, paginate=True)
    except APIError:
        if legacy is None:
            raise
        return pages._select_in(table, column, ids, legacy, paginate=True)


def _validation_rows(line_ids: list[str]) -> list[dict]:
    return _select("line_validation_events", "line_id", line_ids,
                   "id,line_id,transcription_id,user_id,decision,weight,user_level,created_at",
                   "id,line_id,transcription_id,user_id,decision,created_at")


def _profiles(user_ids: set[str]) -> dict[str, str]:
    ids = sorted(u for u in user_ids if u)
    if not ids:
        return {}
    try:
        rows = pages._select_in("workspace_profiles", "user_id", ids, "user_id,display_name")
    except Exception:
        return {}
    return {r["user_id"]: r.get("display_name") or "Colaborador(a)" for r in rows}


# ---------------------------------------------------------------------------
# Montagem do registro.
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Ordem de leitura do registro.
#
# Em cada página, as áreas do registro seguem a ordem que a pessoa arrastou no
# índice (evento `reading_order` do registro, em workspace_changes). Sem ela,
# vale a ordem da página (reading_order da área, senão a posição). Não há ordem
# automática por função: cada tipo de registro se organiza de um jeito. As linhas de cada
# área seguem a ordem gravada; linhas sem ordem (desenhadas depois da IA ficam
# com 0) entram pela posição vertical, entre as já ordenadas.
# ---------------------------------------------------------------------------

def _middle_y(line: dict) -> float:
    points = [p for p in (line.get("baseline") or line.get("polygon") or []) if isinstance(p, (list, tuple)) and len(p) >= 2]
    return sum(float(p[1]) for p in points) / len(points) if points else 0.0


def order_regions(regions: list[dict], page_order, saved: list[str] | None = None) -> list[dict]:
    rank = {region_id: i for i, region_id in enumerate(saved or [])}
    by_page: dict = {}
    for region in regions:
        by_page.setdefault(page_order(region), []).append(region)
    result = []
    for page in sorted(by_page):
        rows = by_page[page]
        rows.sort(key=lambda r: (rank.get(r["id"], len(rank)), *_region_sort_key(r)))
        result.extend(rows)
    return result


def saved_area_order(page_ids: list[str], record_id: str) -> list[str] | None:
    """Última ordem de áreas salva para o registro em «Organizar a ordem»."""
    if not page_ids:
        return None
    events = [e for e in rules.events_for_pages(pages._client(), page_ids, "context")
              if e.get("event") == "reading_order" and e.get("record_id") == record_id]
    return events[-1].get("areas") if events else None


def order_lines(lines: list[dict], region_ids: list[str]) -> list[dict]:
    by_region: dict[str, list[dict]] = {}
    for line in lines:
        by_region.setdefault(line["region_id"], []).append(line)
    result = []
    for region_id in region_ids:
        rows = by_region.get(region_id, [])
        counts: dict[int, int] = {}
        for row in rows:
            counts[row.get("reading_order") or 0] = counts.get(row.get("reading_order") or 0, 0) + 1
        ordered = sorted((r for r in rows if (r.get("reading_order") or 0) > 0 and counts[r["reading_order"]] == 1),
                         key=lambda r: r["reading_order"])
        loose = sorted((r for r in rows if r not in ordered), key=_middle_y)
        merged = list(ordered)
        for row in loose:
            y = _middle_y(row)
            index = next((i for i, other in enumerate(merged) if other in ordered and _middle_y(other) > y), len(merged))
            merged.insert(index, row)
        result.extend(merged)
    return result


def record_material(record_id: str) -> dict:
    client = pages._client()
    rows = client.table("records").select("id,document_id,record_type,record_label,is_verified").eq(
        "id", record_id).limit(1).execute().data or []
    if not rows:
        raise HTTPException(404, "Registro não encontrado.")
    record = rows[0]
    regions = pages._select_in("regions", "record_id", [record_id],
                               "id,capture_id,region_type,reading_order,polygon,continues_region_id")
    captures = {c["id"]: c for c in pages._select_in("face_captures", "id", sorted({r["capture_id"] for r in regions}),
                                                       "id,image_id")}
    images = {i["id"]: i for i in pages.with_image_urls(pages._select_in(
        "images", "id", sorted({c["image_id"] for c in captures.values()}),
        "id,digital_order,width_px,height_px,storage_bucket,storage_path,source_url,original_filename"))}
    page_of_region = {r["id"]: (captures.get(r["capture_id"]) or {}).get("image_id") for r in regions}
    saved = saved_area_order(sorted({p for p in page_of_region.values() if p}), record_id)
    regions = order_regions(regions, lambda r: (images.get(page_of_region[r["id"]]) or {}).get("digital_order") or 0, saved)
    lines = _select("lines", "region_id", [r["id"] for r in regions],
                    "id,region_id,polygon,baseline,reading_order,is_verified,is_ambiguous")
    lines = order_lines(lines, [r["id"] for r in regions])
    line_ids = [l["id"] for l in lines]
    versions = _select("line_transcriptions", "line_id", line_ids, VERSION_COLUMNS, VERSION_COLUMNS_LEGACY)
    current = {}
    for row in sorted(versions, key=lambda v: str(v.get("created_at") or "")):
        if row.get("is_current"):
            current[row["line_id"]] = row
    words = _select("words", "line_id", line_ids, "id,line_id,seq,text,polygon")
    documents = client.table("documents").select("id,title").eq("id", record["document_id"]).limit(1).execute().data or []
    content = pages._record_contents([record_id]).get(record_id)
    return {"record": record, "regions": regions, "images": images, "page_of_region": page_of_region,
            "lines": lines, "current": current, "words": words,
            "document": documents[0] if documents else {"id": record["document_id"], "title": "Livro"},
            "label": pages._display_label(record.get("record_type"), content) or record.get("record_label")}


def _my_word_decision(vote: dict | None, text: str) -> str | None:
    if not vote:
        return None
    if vote["decision"] == "doubt":
        return "doubt"
    return "confirmed" if vote["text"] == text else None


def _line_state(line: dict, version: dict | None, words: list[dict], page: dict, region: dict,
                validation_rows: list[dict], events: list[dict], user: User, names: dict[str, str]) -> dict:
    me = str(user.id)
    admin = rules.level_of(user) == "admin"
    text = (version or {}).get("text") or ""
    ai_text = (version or {}).get("ai_text")
    if ai_text is None and (version or {}).get("source") in ("htr", "lexicon"):
        ai_text = text
    line_events = [e for e in events if e.get("line_id") == line["id"]]
    votes = line_review.line_votes(validation_rows, line_events)
    version_votes = votes.get((version or {}).get("id"), {})
    doubters = line_review.doubters(validation_rows, line_events).get(line["id"], set())
    weight = sum(version_votes.values())
    validated = bool(line.get("is_verified")) or (bool(version) and weight >= rules.THRESHOLD)
    ordered_words = sorted(words, key=lambda w: w.get("seq") or 0)
    found = reading.tokens(text)
    aligned = bool(ordered_words) and len(ordered_words) == len(found)
    wvotes = reading.word_votes(line_events, line["id"])
    token_rows = []
    for token in found:
        key = reading.target(token["index"])
        tv = wvotes.get(key, {})
        word = ordered_words[token["index"]] if aligned else None
        item = {"index": token["index"], "text": token["text"], "target": key,
                "word_id": (word or {}).get("id"),
                "polygon": (word or {}).get("polygon") if word else None,
                "validated": reading.word_weight(tv, token["text"]) >= rules.THRESHOLD,
                "mine": _my_word_decision(tv.get(me), token["text"]),
                "doubt": any(v["decision"] == "doubt" for v in tv.values())}
        if admin:
            item["weight"] = reading.word_weight(tv, token["text"])
        token_rows.append(item)
    gabaritos = [e for e in line_events if e.get("event") == "gabarito"]
    gabarito = next((e for e in reversed(gabaritos) if e.get("transcription_id") == (version or {}).get("id")), None)
    suggestions = [{"id": e.get("id"), "target": e.get("target"), "token_index": e.get("token_index"),
                    "text": e.get("text"), "note": e.get("note"), "level": e.get("level"),
                    "author": names.get(e["actor"]), "at": e.get("at"), "mine": e["actor"] == me,
                    "base_transcription_id": e.get("base_transcription_id"),
                    "current_version": e.get("base_transcription_id") == (version or {}).get("id")}
                   for e in line_events if e.get("event") == "suggestion"]
    mine = "confirmed" if me in version_votes else "doubt" if me in doubters else None
    state = {
        "id": line["id"], "page_id": page.get("id"), "page_number": page.get("digital_order"),
        "region_id": region["id"], "region_type": region.get("region_type") or "unclassified",
        "polygon": line.get("polygon") or [], "baseline": line.get("baseline") or [], "reading_order": line.get("reading_order") or 0,
        "version": {"id": version["id"], "text": text, "source": version.get("source"),
                    "author_level": version.get("author_level"), "justification": version.get("justification"),
                    "created_at": version.get("created_at")} if version else None,
        "ai_text": ai_text,
        "status": "validated" if validated else "doubt" if doubters else "empty" if not text.strip() else "pending",
        "validated": validated, "doubt": bool(doubters) or bool(line.get("is_ambiguous")),
        "mine": mine, "aligned": aligned, "alignment_pending": bool(found) and not aligned,
        "tokens": token_rows, "suggestions": suggestions,
        "gabarito": {"transcription_id": gabarito.get("transcription_id"), "level": gabarito.get("level"),
                     "author": names.get(gabarito["actor"]), "at": gabarito.get("at")} if gabarito else None,
    }
    if admin:
        state["weight"] = weight
    return state


def record_state(record_id: str, user: User) -> dict:
    material = record_material(record_id)
    regions_by_id = {r["id"]: r for r in material["regions"]}
    line_ids = [l["id"] for l in material["lines"]]
    validation_rows = _validation_rows(line_ids)
    page_ids = sorted({p for p in material["page_of_region"].values() if p})
    events = rules.events_for_pages(pages._client(), page_ids, "reading")
    names = _profiles({e["actor"] for e in events if e.get("event") in ("suggestion", "gabarito")})
    words_by_line: dict[str, list[dict]] = {}
    for word in material["words"]:
        words_by_line.setdefault(word["line_id"], []).append(word)
    lines = []
    for line in material["lines"]:
        region = regions_by_id[line["region_id"]]
        page = material["images"].get(material["page_of_region"][region["id"]]) or {}
        lines.append(_line_state(line, material["current"].get(line["id"]), words_by_line.get(line["id"], []), page,
                                 region, [r for r in validation_rows if r["line_id"] == line["id"]], events, user, names))
    text_lines = [l for l in lines if l["version"] and l["version"]["text"].strip()]
    pending = [l for l in lines if not l["validated"]]
    lined_regions = {l["region_id"] for l in lines}
    main_without_lines = [r["id"] for r in material["regions"]
                          if r.get("region_type") == "main_text" and r["id"] not in lined_regions]
    components = [{"id": r["id"], "region_type": r.get("region_type") or "unclassified",
                   "page_id": material["page_of_region"][r["id"]],
                   "page_number": (material["images"].get(material["page_of_region"][r["id"]]) or {}).get("digital_order"),
                   "polygon": r.get("polygon") or [],
                   "lines": sum(1 for l in lines if l["region_id"] == r["id"]),
                   "without_writing": r["id"] not in lined_regions and r.get("region_type") in TEXT_COMPONENTS_WITHOUT_LINES}
                  for r in material["regions"]]
    pages_out = [{"id": i["id"], "number": i.get("digital_order"), "image_url": i.get("image_url"),
                  "width": i.get("width_px"), "height": i.get("height_px")}
                 for i in sorted(material["images"].values(), key=lambda i: i.get("digital_order") or 0)]
    return {
        "record": {"id": record_id, "label": material["label"], "record_type": material["record"].get("record_type"),
                   "composition_verified": bool(material["record"].get("is_verified"))},
        "document": {"id": material["document"]["id"], "title": material["document"].get("title")},
        "pages": pages_out, "components": components, "lines": lines,
        "summary": {"total": len(lines), "with_text": len(text_lines),
                    "validated": sum(1 for l in lines if l["validated"]),
                    "first_pending": pending[0]["id"] if pending else None,
                    "ready_for_context": bool(lines) and not pending and not main_without_lines,
                    "main_text_without_lines": main_without_lines},
        "me": {"level": rules.level_of(user),
               "can": {op: rules.can(user, op) for op in ("lapidar.word", "lapidar.suggest", "lapidar.line", "lapidar.gabarito")}
                      | {"order": rules.can(user, "segment.classify")},
               "needs_justification": line_review.needs_justification(user)},
    }


@router.get("/records/{record_id}")
def get_record(record_id: UUID, response: Response, user: User = Depends(current_user)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return record_state(str(record_id), user)


@router.get("/documents/{document_id}/records")
def book_records(document_id: UUID, response: Response, user: User = Depends(current_user),
                 include_context: bool = False) -> list[dict]:
    """Fila do livro: registros com linhas e quantas já têm versão validada."""
    response.headers["Cache-Control"] = "no-store"
    if str(document_id) not in visible_document_ids(user, [str(document_id)]):
        raise HTTPException(404, "Livro não encontrado.")
    records = pages._select_in("records", "document_id", [str(document_id)], "id,record_type,record_label,created_at",
                               paginate=True)
    if not records:
        return []
    regions = pages._select_in("regions", "record_id", [r["id"] for r in records],
                               "id,record_id,capture_id,region_type,polygon,reading_order", paginate=True)
    captures = {row["id"]: row["image_id"] for row in pages._select_in(
        "face_captures", "id", sorted({r["capture_id"] for r in regions}), "id,image_id")}
    images = {row["id"]: row.get("digital_order") or 0 for row in pages._select_in(
        "images", "id", sorted(set(captures.values())), "id,digital_order")}
    page_order = lambda region: images.get(captures.get(region["capture_id"]), 0)
    regions_by_record = {}
    for region in order_regions(regions, page_order):
        regions_by_record.setdefault(region["record_id"], []).append(region)
    lines_by_region = {}
    lines = _select("lines", "region_id", [r["id"] for r in regions], "id,region_id,is_verified")
    for line in lines:
        lines_by_region.setdefault(line["region_id"], []).append(line)
    line_ids = [line["id"] for line in lines]
    versions = _select("line_transcriptions", "line_id", line_ids, "id,line_id,is_current,created_at")
    current = {row["line_id"]: row["id"] for row in sorted(versions, key=lambda v: str(v.get("created_at") or ""))
               if row.get("is_current")}
    votes = line_review.line_votes(_validation_rows(line_ids), rules.events_for_pages(
        pages._client(), sorted(set(captures.values())), "reading"))
    contents = pages._record_contents([r["id"] for r in records])
    document, collection, location = pages.document_metadata_context(str(document_id))
    civil = next((row["parish"] for row in (location or {}, document.get("metadata") or {}, collection or {})
                  if row.get("parish")), "")
    records.sort(key=lambda record: (
        (page_order(own[0]), *_region_sort_key(own[0])) if (own := regions_by_record.get(record["id"])) else (10**6,),
        record["created_at"], record["id"]))
    from . import contextualizar

    # A fila já tem versões, áreas, votos e as páginas de todo o livro.
    # Nunca reconstruir a ficha completa de cada registro contextualizado.
    context_fields = defaultdict(set)
    context_events = defaultdict(list)
    validated_lines = {line["id"]: bool(line.get("is_verified")) or
                       sum(votes.get(current.get(line["id"]), {}).values()) >= rules.THRESHOLD for line in lines}
    ready_records = {}
    for record in records:
        own = regions_by_record.get(record["id"], [])
        own_lines = [line for region in own for line in lines_by_region.get(region["id"], [])]
        main = [region for region in own if region.get("region_type") == "main_text"]
        ready_records[record["id"]] = bool(own_lines) and all(validated_lines[line["id"]] for line in own_lines) and all(
            lines_by_region.get(region["id"]) for region in main)
    context_done_by_record = set()
    ready_ids = {rid for rid, ready in ready_records.items() if ready}
    if include_context and ready_ids:
        for event in rules.events_for_pages(pages._client(), sorted(set(captures.values())), "context"):
            rid = event.get("record_id")
            if rid not in ready_ids:
                continue
            context_events[rid].append(event)
            if event.get("event") == "mention":
                context_fields[rid].add(event.get("field"))
        candidates = {record["id"]: record for record in records if record["id"] in ready_ids and
                      contextualizar.essential_fields(record.get("record_type")).issubset(context_fields[record["id"]])}
        if candidates:
            # Apenas os registros que têm todas as marcações essenciais em potencial.
            raw_rows = _select("record_field_mentions", "record_id", sorted(candidates),
                               "id,record_id,field_name,group_key,line_id,token_start,token_end,char_start,char_end,text,seq")
            rows_by_record = defaultdict(list)
            for row in raw_rows:
                rows_by_record[row["record_id"]].append(row)
            marked_lines_by_record = {rid: {row["line_id"] for row in rows if row.get("line_id")}
                                      for rid, rows in rows_by_record.items()}
            candidate_lines = {line["id"] for rid in candidates for region in regions_by_record.get(rid, [])
                               for line in lines_by_region.get(region["id"], [])
                               if line["id"] in marked_lines_by_record.get(rid, set())}
            texts = {row["id"]: row.get("text") or "" for row in _select(
                "line_transcriptions", "id", sorted({current[lid] for lid in candidate_lines if lid in current}), "id,text")}
            parish = contextualizar._book_parish(str(document_id)) or {}
            book_place = parish.get("address")
            for rid, record in candidates.items():
                own_regions = regions_by_record.get(rid, [])
                record_page_ids = {captures.get(region["capture_id"]) for region in own_regions}
                record_events = [event for event in context_events[rid] if event.get("pageId") in record_page_ids]
                own_material = {}
                for region in own_regions:
                    for line in lines_by_region.get(region["id"], []):
                        lid = line["id"]
                        if lid not in marked_lines_by_record.get(rid, set()):
                            continue
                        version_id = current.get(lid)
                        text = texts.get(version_id, "")
                        own_material[lid] = {"id": lid, "region_type": region.get("region_type"),
                                             "validated": validated_lines[lid], "version": {"id": version_id, "text": text} if version_id else None,
                                             "context_tokens": reading.context_tokens(text)}
                if contextualizar.context_done_from_material(record.get("record_type"), rows_by_record[rid],
                                                              record_events, own_material, book_place, user, parish.get("aliases", [])):
                    context_done_by_record.add(rid)
    result = []
    for number, record in enumerate(records, 1):
        own = regions_by_record.get(record["id"], [])
        own_lines = [line for region in own for line in lines_by_region.get(region["id"], [])]
        validated = sum(validated_lines[line["id"]] for line in own_lines)
        main = [region for region in own if region.get("region_type") == "main_text"]
        ready = ready_records[record["id"]]
        content = contents.get(record["id"]) or {}
        kind = record.get("record_type")
        name = pages._display_label(kind, {**content, "event_date": None, "parish": None, "place": None})
        date_label = "/".join(str(content.get("event_date") or "").split("-")[::-1])
        type_label = {"baptism": "Batismo", "marriage": "Casamento", "death": "Óbito"}.get(kind, "Registro")
        label = " — ".join((name, date_label, civil)) if name and date_label and civil else f"{type_label} Nº {number}"
        context_done = record["id"] in context_done_by_record
        result.append({"id": record["id"], "record_type": kind, "label": label,
                       "pages": sorted({page_order(region) for region in own}),
                       "first_page_id": captures.get(own[0]["capture_id"]) if own else None,
                       "lines": len(own_lines), "validated": validated, "ready": ready,
                       "context_done": context_done, "has_main_text": bool(main)})

    return result


# ---------------------------------------------------------------------------
# Escrita.
# ---------------------------------------------------------------------------

def _line_context(line_id: str) -> tuple[dict, dict, str]:
    client = pages._client()
    rows = client.table("lines").select("id,region_id,polygon,baseline,is_verified,is_ambiguous").eq(
        "id", line_id).limit(1).execute().data or []
    if not rows:
        raise HTTPException(404, "Linha não encontrada.")
    region = (client.table("regions").select("id,capture_id,record_id,region_type").eq(
        "id", rows[0]["region_id"]).limit(1).execute().data or [None])[0]
    if not region:
        raise HTTPException(404, "Linha sem área.")
    capture = (client.table("face_captures").select("image_id").eq("id", region["capture_id"]).limit(1).execute().data or [None])[0]
    if not capture:
        raise HTTPException(404, "Linha sem página.")
    return rows[0], region, capture["image_id"]


def _current_version(line_id: str) -> dict | None:
    client = pages._client()
    try:
        rows = client.table("line_transcriptions").select(VERSION_COLUMNS).eq("line_id", line_id).eq(
            "is_current", True).limit(1).execute().data or []
    except APIError:
        rows = client.table("line_transcriptions").select(VERSION_COLUMNS_LEGACY).eq("line_id", line_id).eq(
            "is_current", True).limit(1).execute().data or []
    return rows[0] if rows else None


def _single_line_state(line_id: str, user: User) -> dict:
    line, region, page_id = _line_context(line_id)
    version = _current_version(line_id)
    words = pages._select_in("words", "line_id", [line_id], "id,line_id,seq,text,polygon")
    events = [e for e in rules.events_for_pages(pages._client(), [page_id], "reading") if e.get("line_id") == line_id]
    names = _profiles({e["actor"] for e in events if e.get("event") in ("suggestion", "gabarito")})
    image = pages._image(page_id)
    return _line_state(line, version, words, image, region, _validation_rows([line_id]), events, user, names)


def _write_version(line: dict, page_id: str, current: dict | None, text: str, user: User,
                   justification: str | None) -> dict:
    """Nova versão integral da linha. A versão validada é arquivada, nunca sobrescrita."""
    client = pages._client()
    if line.get("is_verified"):
        versions = client.table("line_revision_history").select("revision_no").eq("line_id", line["id"]).order(
            "revision_no", desc=True).limit(1).execute().data or []
        client.table("line_revision_history").insert({
            "page_id": page_id, "line_id": line["id"],
            "revision_no": (int(versions[0]["revision_no"]) if versions else 0) + 1,
            "polygon": line.get("polygon") or [], "baseline": line.get("baseline") or [],
            "transcription_snapshot": current, "changed_by": str(user.id)}).execute()
        client.table("lines").update({"is_verified": False, "verified_by": None, "verified_at": None}).eq(
            "id", line["id"]).execute()
        line["is_verified"] = False
    ai_text = (current or {}).get("ai_text")
    if ai_text is None and (current or {}).get("source") in ("htr", "lexicon"):
        ai_text = (current or {}).get("text")
    if current:
        client.table("line_transcriptions").update({"is_current": False}).eq("id", current["id"]).execute()
    row = {"id": str(uuid.uuid4()), "line_id": line["id"], "text": text, "source": "human",
           "confidence": (current or {}).get("confidence"), "model_name": (current or {}).get("model_name"),
           "created_by": str(user.id), "is_current": True, "is_verified": False, "ai_text": ai_text,
           "prediction_action": None if ai_text is None else "accepted" if ai_text == text else "edited",
           "justification": justification, "author_level": rules.level_of(user)}
    created = pages._insert_compat("line_transcriptions", [row], ("justification", "author_level")).data or [row]
    return created[0]


def _sync_words(line_id: str, text: str, only_index: int | None = None) -> None:
    """Mantém a palavra alinhada ao token correspondente (mesma contagem)."""
    words = sorted(pages._select_in("words", "line_id", [line_id], "id,seq,text"), key=lambda w: w.get("seq") or 0)
    found = reading.tokens(text)
    if not words or len(words) != len(found):
        return
    client = pages._client()
    for word, token in zip(words, found):
        if only_index is not None and token["index"] != only_index:
            continue
        if word.get("text") != token["text"]:
            client.table("words").update({"text": token["text"], "origin": "human"}).eq("id", word["id"]).execute()


def _tally_and_validate(line: dict, version: dict, page_id: str, user: User) -> tuple[bool, str | None]:
    client = pages._client()
    # Uma confirmação recém-gravada com peso suficiente já alcança o limite.
    if rules.weight_of(user) < rules.THRESHOLD:
        rows = _validation_rows([line["id"]])
        events = [e for e in rules.events_for_pages(client, [page_id], "reading") if e.get("line_id") == line["id"]]
        votes = line_review.line_votes(rows, events).get(version["id"], {})
        if sum(votes.values()) < rules.THRESHOLD:
            return False, None
    if line.get("is_verified"):
        return True, None
    try:
        client.table("lines").update({"is_verified": True, "verified_by": str(user.id), "verified_at": _now()}).eq(
            "id", line["id"]).execute()
        client.table("line_transcriptions").update({"is_verified": True}).eq("id", version["id"]).execute()
    except APIError as exc:
        pages.logger.warning("Validação ponderada recusada pelo banco na linha %s: %s", line["id"], exc)
        if exc.message and "Linha não pode pertencer a região sem texto" in exc.message:
            return False, "A linha pertence a uma área classificada como sem texto. Confira a função da área ou o vínculo da linha em Segmentar."
        return False, "A confirmação foi registrada, mas o banco recusou a validação da linha. Consulte o log do servidor para ver o motivo."
    return True, None


def _vote_line(line: dict, version: dict, page_id: str, user: User, decision: str) -> None:
    client = pages._client()
    row = {"page_id": page_id, "line_id": line["id"], "transcription_id": version["id"], "user_id": str(user.id),
           "decision": "confirmed" if decision == "confirmed" else "ambiguity_marked",
           "weight": rules.weight_of(user), "user_level": rules.level_of(user)}
    mine = sorted((r for r in _validation_rows([line["id"]]) if r.get("user_id") == str(user.id)),
                  key=lambda r: (str(r.get("created_at") or ""), r.get("id") or 0))
    latest = mine[-1] if mine else None
    # Um voto ativo por conta: só grava quando a decisão desta conta muda.
    if latest is None or latest.get("transcription_id") != version["id"] or latest.get("decision") != row["decision"]:
        try:
            pages._insert_compat("line_validation_events", [row], ("weight", "user_level"))
        except APIError as exc:
            # Antes da migration 059 a mesma decisão não se repete por versão; o
            # evento de leitura em workspace_changes guarda a mudança de decisão.
            pages.logger.info("Decisão repetida na linha %s mantida só no histórico de leitura: %s", line["id"], exc)
    if decision == "doubt" and not line.get("is_ambiguous"):
        client.table("lines").update({"is_ambiguous": True, "ambiguity_marked_by": str(user.id),
                                      "ambiguous_at": _now()}).eq("id", line["id"]).execute()


def _guard(page_id: str):
    with pages._segment_lock:
        if page_id in pages._saving_annotations or page_id in pages._segmenting:
            raise HTTPException(409, "A página está sendo salva por outra operação. Tente novamente em instantes.")
        pages._saving_annotations.add(page_id)


def _release(page_id: str):
    with pages._segment_lock:
        pages._saving_annotations.discard(page_id)


def _conflict_response(exc: Conflict) -> JSONResponse:
    return JSONResponse(status_code=409, content={"detail": exc.message, "current": exc.state})


def _check_base(line_id: str, base: str | None, current: dict | None, user: User) -> None:
    if (current or {}).get("id") != base:
        raise Conflict("Outra pessoa alterou esta linha enquanto você lia. O texto atual foi recarregado; "
                       "sua proposta continua na tela para comparar.", _single_line_state(line_id, user))


class WordIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_transcription_id: str | None = None
    token_index: int = Field(ge=0, le=500)
    text: str = Field(default="", max_length=120)
    decision: Literal["confirmed", "doubt"] = "confirmed"


@router.post("/lines/{line_id}/word")
def decide_word(line_id: UUID, payload: WordIn, user: User = Depends(current_user)):
    rules.require(user, "lapidar.word")
    line, region, page_id = _line_context(str(line_id))
    _guard(page_id)
    try:
        current = _current_version(line["id"])
        _check_base(line["id"], payload.base_transcription_id, current, user)
        text = (current or {}).get("text") or ""
        found = reading.tokens(text)
        if payload.token_index >= len(found):
            raise HTTPException(422, "Esta palavra não existe na versão atual da linha.")
        token = found[payload.token_index]
        new = payload.text.strip() if payload.decision == "confirmed" else token["text"]
        if payload.decision == "confirmed":
            if not new:
                raise HTTPException(422, "Escreva a palavra como aparece no papel.")
            if any(ch.isspace() for ch in new):
                raise HTTPException(422, "Uma correção pontual vale para uma palavra. Para separar ou juntar palavras, "
                                         "sugira a leitura ou peça a correção da linha.")
        version = current
        message = "Dúvida registrada. A palavra segue para outras pessoas." if payload.decision == "doubt" else "Palavra confirmada."
        if payload.decision == "confirmed" and new != token["text"]:
            version = _write_version(line, page_id, current, reading.replace_token(text, payload.token_index, new),
                                     user, None)
            _sync_words(line["id"], version["text"], payload.token_index)
            message = "Palavra corrigida e confirmada. A linha passa a ter uma nova versão para revisão."
        key = reading.target(payload.token_index)
        mine = reading.word_votes([e for e in rules.events_for_pages(pages._client(), [page_id], "reading", str(user.id))],
                                  line["id"]).get(key, {}).get(str(user.id))
        if not (version is current and mine and mine["decision"] == payload.decision and mine["text"] == new):
            rules.append_events(pages._client(), page_id, str(user.id), [{
                "kind": "reading", "event": "word", "line_id": line["id"], "record_id": region.get("record_id"),
                "target": key, "token_index": payload.token_index, "text": new, "previous_text": token["text"],
                "decision": payload.decision, "base_transcription_id": (current or {}).get("id"),
                "transcription_id": (version or {}).get("id"),
                "level": rules.level_of(user), "weight": rules.weight_of(user)}])
        return {"message": message, "line": _single_line_state(line["id"], user)}
    except Conflict as exc:
        return _conflict_response(exc)
    finally:
        _release(page_id)


class SuggestionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_transcription_id: str | None = None
    token_index: int | None = Field(default=None, ge=0, le=500)
    text: str = Field(min_length=1, max_length=500)
    note: str | None = Field(default=None, max_length=500)


@router.post("/lines/{line_id}/suggestion")
def suggest(line_id: UUID, payload: SuggestionIn, user: User = Depends(current_user)):
    """Leitura possível: entra na comparação do Vinho; texto e peso não mudam."""
    rules.require(user, "lapidar.suggest")
    line, region, page_id = _line_context(str(line_id))
    current = _current_version(line["id"])
    text = " ".join(payload.text.split())
    if not text:
        raise HTTPException(422, "Escreva a leitura que você sugere.")
    if payload.token_index is not None and payload.token_index >= len(reading.tokens((current or {}).get("text"))):
        raise HTTPException(422, "Esta palavra não existe na versão atual da linha.")
    rules.append_events(pages._client(), page_id, str(user.id), [{
        "kind": "reading", "event": "suggestion", "id": str(uuid.uuid4()), "line_id": line["id"],
        "record_id": region.get("record_id"),
        "target": reading.target(payload.token_index) if payload.token_index is not None else "line",
        "token_index": payload.token_index, "text": text, "note": " ".join((payload.note or "").split()) or None,
        "base_transcription_id": (current or {}).get("id"),
        "level": rules.level_of(user), "weight": rules.weight_of(user)}])
    return {"message": "Leitura sugerida. Ela fica disponível para a comparação, sem alterar o texto vigente.",
            "line": _single_line_state(line["id"], user)}


class LineIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_transcription_id: str | None = None
    text: str | None = Field(default=None, max_length=2000)
    justification: str | None = Field(default=None, max_length=500)
    decision: Literal["confirmed", "doubt"] = "confirmed"
    gabarito: bool = False
    note: str | None = Field(default=None, max_length=500)


@router.post("/lines/{line_id}/line")
def decide_line(line_id: UUID, payload: LineIn, user: User = Depends(current_user)):
    return _decide_line(line_id, payload, user, include_line=True)


def _decide_line(line_id: UUID, payload: LineIn, user: User, *, include_line: bool,
                 context: tuple[dict, dict, str] | None = None):
    rules.require(user, "lapidar.gabarito" if payload.gabarito else "lapidar.line",
                  "Apenas a administração pode gabaritar." if payload.gabarito
                  else "Confirmar a linha inteira exige o nível Cacho. Na Videira, confirme palavra por palavra.")
    line, region, page_id = context or _line_context(str(line_id))
    _guard(page_id)
    try:
        current = _current_version(line["id"])
        _check_base(line["id"], payload.base_transcription_id, current, user)
        version = current
        changed = payload.text is not None and payload.text != ((current or {}).get("text") or "")
        if payload.decision == "doubt" and changed:
            raise HTTPException(422, "Para registrar dúvida, mantenha o texto. Use “Sugerir leitura” para propor outra forma.")
        if changed:
            # O editor preserva espaços e sinais: só as bordas são aparadas.
            new_text = payload.text.strip()
            if not new_text:
                raise HTTPException(422, "A linha precisa de texto. Use “Tenho dúvida” se não for possível ler.")
            reason = line_review.check_text_change(user, payload.justification)
            version = _write_version(line, page_id, current, new_text, user, reason)
            _sync_words(line["id"], version["text"])
        if not version or not (version.get("text") or "").strip():
            raise HTTPException(422, "Não há leitura nesta linha para confirmar.")
        _vote_line(line, version, page_id, user, payload.decision)
        events = [{"kind": "reading", "event": "line", "line_id": line["id"], "record_id": region.get("record_id"),
                   "decision": payload.decision, "transcription_id": version["id"],
                   "base_transcription_id": (current or {}).get("id"), "changed": changed,
                   "justification": " ".join((payload.justification or "").split()) or None,
                   "note": " ".join((payload.note or "").split()) or None,
                   "level": rules.level_of(user), "weight": rules.weight_of(user)}]
        if payload.gabarito and payload.decision == "confirmed":
            events.append({"kind": "reading", "event": "gabarito", "line_id": line["id"],
                           "record_id": region.get("record_id"), "transcription_id": version["id"],
                           "text": version["text"], "level": rules.level_of(user), "weight": rules.weight_of(user)})
        rules.append_events(pages._client(), page_id, str(user.id), events)
        notice = None
        if payload.decision == "doubt":
            message = "Dúvida registrada. A linha continua pendente para o coletivo."
        else:
            validated, notice = _tally_and_validate(line, version, page_id, user)
            message = ("Gabarito fixado. A linha está validada." if payload.gabarito and validated
                       else "Linha validada." if validated else "Linha confirmada. Aguardando outra leitura.")
        result = {"message": message, "notice": notice}
        if include_line:
            result["line"] = _single_line_state(line["id"], user)
        return result
    except Conflict as exc:
        return _conflict_response(exc)
    finally:
        _release(page_id)


class BatchLineIn(LineIn):
    line_id: UUID


@router.post("/lines/batch")
def decide_lines(batch: list[BatchLineIn] = Body(max_length=100), user: User = Depends(current_user)):
    line_ids = sorted({str(item.line_id) for item in batch})
    lines = {row["id"]: row for row in _select(
        "lines", "id", line_ids, "id,region_id,polygon,baseline,is_verified,is_ambiguous")}
    regions = {row["id"]: row for row in _select(
        "regions", "id", sorted({row["region_id"] for row in lines.values() if row.get("region_id")}),
        "id,capture_id,record_id,region_type")}
    page_ids = {row["id"]: row["image_id"] for row in _select(
        "face_captures", "id", sorted({row["capture_id"] for row in regions.values() if row.get("capture_id")}),
        "id,image_id")}
    # Itens repetidos precisam reler o contexto depois da primeira escrita.
    seen = set()
    saved, failed = [], []
    for item in batch:
        line_id = str(item.line_id)
        try:
            line = lines.get(line_id) or {}
            region = regions.get(line.get("region_id")) or {}
            page_id = page_ids.get(region.get("capture_id"))
            context = (line, region, page_id) if page_id and line_id not in seen else None
            seen.add(line_id)
            result = _decide_line(item.line_id, item, user, include_line=False, context=context)
            if isinstance(result, JSONResponse):
                failed.append({"id": line_id, "message": "O texto da linha mudou. Confira a versão atual."})
            else:
                saved.append({"id": line_id, "notice": result["notice"]})
        except HTTPException as exc:
            failed.append({"id": line_id, "message": str(exc.detail)})
        except Exception:
            pages.logger.exception("Erro ao salvar linha %s no lote", line_id)
            failed.append({"id": line_id, "message": "Não foi possível gravar esta linha."})
    return {"saved": saved, "failed": failed}


@router.get("/lines/{line_id}/history")
def line_history(line_id: UUID, response: Response, user: User = Depends(current_user)) -> dict:
    """Versões, sugestões, decisões e gabaritos para a comparação editorial."""
    response.headers["Cache-Control"] = "no-store"
    line, region, page_id = _line_context(str(line_id))
    versions = sorted(_select("line_transcriptions", "line_id", [line["id"]], VERSION_COLUMNS, VERSION_COLUMNS_LEGACY),
                      key=lambda v: str(v.get("created_at") or ""))
    events = [e for e in rules.events_for_pages(pages._client(), [page_id], "reading") if e.get("line_id") == line["id"]]
    rows = _validation_rows([line["id"]])
    votes = line_review.line_votes(rows, events)
    admin = rules.level_of(user) == "admin"
    names = _profiles({v.get("created_by") for v in versions} | {e["actor"] for e in events})
    gabaritos = {e.get("transcription_id"): e for e in events if e.get("event") == "gabarito"}
    result = []
    for v in versions:
        weight = sum(votes.get(v["id"], {}).values())
        item = {"id": v["id"], "text": v.get("text") or "", "source": v.get("source"), "current": bool(v.get("is_current")),
                "validated": bool(v.get("is_verified")) or weight >= rules.THRESHOLD,
                "author": names.get(v.get("created_by")) if v.get("created_by") else ("IA" if v.get("source") != "human" else None),
                "author_level": v.get("author_level"), "justification": v.get("justification"),
                "created_at": v.get("created_at"),
                "gabarito": {"author": names.get(gabaritos[v["id"]]["actor"]), "at": gabaritos[v["id"]].get("at")}
                if v["id"] in gabaritos else None}
        if admin:
            item["weight"] = weight
        result.append(item)
    ai_text = next((v.get("ai_text") for v in reversed(versions) if v.get("ai_text")), None) or next(
        (v.get("text") for v in versions if v.get("source") in ("htr", "lexicon")), None)
    decisions = [{"event": e.get("event"), "decision": e.get("decision"), "text": e.get("text"),
                  "target": e.get("target"), "level": e.get("level"), "author": names.get(e["actor"]),
                  "justification": e.get("justification"), "note": e.get("note"), "at": e.get("at"),
                  "transcription_id": e.get("transcription_id")} for e in events]
    return {"line_id": line["id"], "ai_text": ai_text, "versions": result, "events": decisions,
            "suggestions": [d for d in decisions if d["event"] == "suggestion"]}


class CompareIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    a: str = Field(max_length=2000)
    b: str = Field(max_length=2000)


@router.post("/compare")
def compare(payload: CompareIn) -> dict:
    """Diferença caractere a caractere entre duas leituras do mesmo recorte."""
    return {"segments": reading.diff_segments(payload.a, payload.b)}
