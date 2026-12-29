"""Guided region checkpoints. Geometry, composition and data validation stay separate."""
from datetime import datetime, timezone
from hashlib import sha256
import json
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, StrictBool, Field
from supabase_auth.types import User
from . import pages
from ..core.auth import current_user
from ..core import contribution_rules as rules

router = APIRouter(prefix="/api/region-workflow", tags=["region-workflow"])
EVENTS = {"baptism", "marriage", "death", "baptism_record", "marriage_record", "death_record"}

# Match the viewer's first-pass visibility: only broad independent areas.
COMPONENTS = {"main_text", "page_number", "folio_number", "record_number", "heading", "signature",
              "seal", "stamp", "marginal_note", "margin_note", "annotation", "date_annotation",
              "page_heading", "page_annotation", "NumberingZone", "StampZone", "SealZone",
              "MarginTextZone", "RunningTitleZone", "QuireMarksZone", "DropCapitalZone"}

def overview_regions(rows):
    frames={a.get("record_id") or a["id"] for a in rows if a["type"]=="record" and a.get("region_type")!="main_text"}
    return [a for a in rows if not a.get("parent_id") and (a.get("region_type") not in COMPONENTS or (a.get("region_type")=="main_text" and a.get("record_id") and a["record_id"] not in frames))]

class EventFacts(BaseModel):
    model_config = ConfigDict(extra="forbid")
    person: StrictBool = False
    date: StrictBool = False
    place: StrictBool = False
    place_source: Literal["text", "book_metadata"] = "text"
    place_value: str | None = Field(default=None, max_length=300)

class CheckpointIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    phase: Literal[1, 2]
    empty_page: StrictBool = False
    event_facts: dict[UUID, EventFacts] = Field(default_factory=dict)
    expected_signature: str

def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

def region_rows(annotations):
    return [a for a in annotations if a.get("type") in ("region", "record")]

def signature(annotations, phase):
    rows = region_rows(annotations)
    if phase == 1:
        # Existing reviewed outlines must survive. Later independent components
        # may be added without turning the first pass into a composition check.
        return {a["id"]: digest(a.get("polygon", [])) for a in overview_regions(rows)}
    fields = ("id", "type", "polygon", "parent_id", "region_type", "record_id", "record_type")
    return {"page": digest(sorted([{k: a.get(k) for k in fields} for a in rows], key=lambda a: a["id"]))}

def checkpoint_valid(row, annotations):
    if not row:
        return False
    current = signature(annotations, row["phase"])
    saved = row.get("annotation_signature") or {}
    if row["phase"] == 1:
        return all(current.get(key) == value for key, value in saved.items()) and (bool(saved) or not current)
    return saved == current

def _checkpoints(page_ids):
    try:
        return pages._select_in("page_region_checkpoints", "page_id", page_ids, paginate=True, order_columns=("page_id", "phase"))
    except Exception as exc:
        if getattr(exc, "code", None) in ("42P01", "PGRST205"):
            raise HTTPException(503, "O fluxo de áreas ainda precisa ser habilitado pelo administrador (migração 042).") from exc
        raise

def _book(document_id):
    images = []
    while True:
        offset = len(images)
        batch = pages._client().table("images").select("id,pagexml_storage_path,digital_order,original_filename").eq("document_id", str(document_id)).order("digital_order").order("id").range(offset, offset + 499).execute().data or []
        images.extend(batch)
        if len(batch) < 500:
            break
    if not images:
        raise HTTPException(404, "Livro sem páginas disponíveis.")
    # Only region rows are required: never load all words/transcriptions of a book.
    captures = pages._select_in("face_captures", "image_id", [p["id"] for p in images], "id,image_id,is_primary", paginate=True)
    by_image = {}
    for capture in captures:
        if capture.get("is_primary") or capture["image_id"] not in by_image:
            by_image[capture["image_id"]] = capture["id"]
    regions = pages._select_in("regions", "capture_id", list(by_image.values()), paginate=True)
    capture_image = {v: k for k, v in by_image.items()}
    records = pages._select_in("records", "id", list({r["record_id"] for r in regions if r.get("record_id")}), "id,record_type", paginate=True)
    types = {r["id"]: r["record_type"] for r in records}
    annotations = {p["id"]: [] for p in images}
    for region in regions:
        image_id = capture_image.get(region["capture_id"])
        if image_id and region.get("source_xml_id") != pages.ORPHAN_REGION_MARKER:
            # Use the exact wire geometry and type emitted by list_annotations.
            annotations[image_id].append(_region_wire(region, types))
    return images, annotations

def _region_wire(row, types):
    # The editor's stable wire representation comes from the same serializer.
    polygon = row.get("polygon") or []
    if isinstance(polygon, dict):
        polygon = polygon.get("points", [])
    return {"id": row["id"], "reading_order":row.get("reading_order"), "type": "record" if row.get("region_type") == "record" and row.get("record_id") else "region",
            "polygon": polygon, "parent_id": row.get("parent_id"), "region_type": row.get("region_type"),
            "record_id": row.get("record_id"), "record_type": types.get(row.get("record_id")),
            "continues_region_id": row.get("continues_region_id"),
            "fragment_order": row.get("fragment_order"), "fragment_role": row.get("fragment_role")}

def composition_valid(rows, all_rows):
    if any(a.get("region_type") in (None, "", "unclassified", "other") for a in rows if a["type"] == "region"):
        return False
    if any(a.get("region_type") in ("main_text", "record") and not a.get("record_id") for a in rows):
        return False
    ids = {a["record_id"] for a in rows if a.get("record_id") and a.get("record_type") in EVENTS}
    return all(any(a.get("record_id") == rid and a.get("region_type") == "main_text" for a in all_rows) for rid in ids)

def metadata_context_valid(checkpoint, metadata):
    for facts in (checkpoint.get("event_facts") or {}).values():
        if facts.get("place_source")!="book_metadata": continue
        context=facts.get("place_context") or {}
        if not context.get("parish") or any((context.get(k) or "").strip()!=(metadata.get(k) or "").strip() for k in ("parish","municipality","district")):
            return False
    return True

def _state(document_id, context=None):
    images, annotations = _book(document_id)
    checkpoints = {(r["page_id"], r["phase"]): r for r in _checkpoints(list(annotations))}
    metadata={}
    if any(f.get("place_source")=="book_metadata" for row in checkpoints.values() for f in (row.get("event_facts") or {}).values()):
        books=pages._client().table("documents").select("metadata").eq("id",document_id).limit(1).execute().data or []
        metadata=(books[0].get("metadata") or {}) if books else {}
    result = []
    all_rows = [a for rows in annotations.values() for a in rows]
    for image in images:
        pid = image["id"]
        rows = annotations[pid]
        result.append({"pageId": pid, "segmented": bool(image.get("pagexml_storage_path") or rows),
                       "regionsReviewed": checkpoint_valid(checkpoints.get((pid, 1)), rows),
                       "componentsReviewed": checkpoint_valid(checkpoints.get((pid, 2)), rows) and composition_valid(rows, all_rows) and metadata_context_valid(checkpoints.get((pid,2)) or {}, metadata),
                       "signature": digest(signature(rows, 2))})
    from .region_reviews import state as review_state
    review_data=review_state(document_id,book=(images,annotations))
    if context is not None:context['reviews']=review_data
    for item in result:
        item["regionsReviewed"] = item["regionsReviewed"] and review_data["available"] and all(
            a["reviewed"] for a in review_data["areas"] if a["firstPass"] and a["pageId"]==item["pageId"])
    for item in result:
        item["eventFacts"]=(checkpoints.get((item["pageId"],2)) or {}).get("event_facts",{}) if item["componentsReviewed"] else {}
    all_reviewed = bool(result) and all(p["regionsReviewed"] for p in result)
    for item in result:
        item["componentsReviewed"] = item["componentsReviewed"] and all_reviewed
    return {"pages": result, "allRegionsReviewed": all_reviewed}, annotations

@router.get("/documents/{document_id}")
def get_workflow(document_id: UUID, response: Response):
    response.headers["Cache-Control"] = "no-store"
    return _state(str(document_id))[0]

@router.put("/pages/{page_id}")
def confirm_checkpoint(page_id: UUID, payload: CheckpointIn, user: User = Depends(current_user)):
    if payload.phase == 2:
        # A segunda passagem confere classificação e associação (nível Cacho).
        rules.require(user, "segment.associate", "Conferir classificação e associação exige o nível Cacho.")
    page = pages._image(str(page_id))
    with pages._segment_lock:
        if str(page_id) in pages._segmenting or str(page_id) in pages._saving_annotations:
            raise HTTPException(409, "A página está sendo salva ou segmentada.")
        pages._saving_annotations.add(str(page_id))
    try:
        context={}
        state, annotations = _state(page["document_id"],context)
        rows = annotations[str(page_id)]
        if digest(signature(rows, 2)) != payload.expected_signature:
            raise HTTPException(409, "As áreas mudaram. Atualize o fluxo e confira antes de confirmar.")
        current = next(p for p in state["pages"] if p["pageId"] == str(page_id))
        if not current["segmented"]:
            raise HTTPException(409, "Execute a segmentação antes de revisar as áreas.")
        confirmed_facts = {str(k): v.model_dump() for k,v in payload.event_facts.items()}
        if payload.phase == 1:
            per_area=context['reviews']
            if not per_area["available"]:
                raise HTTPException(503,"Habilite a confirmação por área com a migração 043.")
            if any(a["pageId"]==str(page_id) and a["firstPass"] and not a["reviewed"] for a in per_area["areas"]):
                raise HTTPException(422,"Confirme cada área e sua continuidade antes de concluir a página.")
            coarse = overview_regions(rows)
            if not coarse and not payload.empty_page:
                raise HTTPException(422, "Confirme explicitamente que não há áreas gerais nesta página.")
            if any(a["type"] == "region" and (a.get("region_type") or "").strip() in ("", "unclassified", "other") for a in coarse):
                raise HTTPException(422, "Classifique todas as áreas antes de confirmar esta página.")
        else:
            if not state["allRegionsReviewed"]:
                raise HTTPException(409, "Revise as áreas de todas as páginas do livro primeiro.")
            all_rows = [a for items in annotations.values() for a in items]
            if not composition_valid(rows, all_rows):
                raise HTTPException(422, "Classifique os componentes e vincule o texto principal de cada evento ao registro correto.")
            event_ids = {a["record_id"] for a in rows if a.get("record_id") and a.get("record_type") in EVENTS}
            if any(a.get("region_type") == "main_text" and not a.get("record_id") for a in rows):
                raise HTTPException(422, "Associe cada texto principal explicitamente ao registro correspondente.")
            for rid in event_ids:
                if not any(a.get("record_id") == rid and a.get("region_type") == "main_text" for a in all_rows):
                    raise HTTPException(422, "Todo evento precisa de texto principal vinculado, inclusive quando continua em outra página.")
                facts = payload.event_facts.get(UUID(rid))
                if not facts or not (facts.person and facts.date and facts.place):
                    raise HTTPException(422, "Confira nome da pessoa, data e local no texto principal de cada evento.")
            book_facts=[facts for facts in payload.event_facts.values() if facts.place_source=="book_metadata"]
            if book_facts:
                documents=pages._client().table("documents").select("id,metadata").eq("id",page["document_id"]).limit(1).execute().data or []
                metadata=(documents[0].get("metadata") or {}) if documents else {}
                parish=(metadata.get("parish") or "").strip()
                if not parish:
                    raise HTTPException(422,"Cadastre a paróquia do livro antes de confirmar um local por metadados.")
                for rid,facts in payload.event_facts.items():
                    if facts.place_source!="book_metadata": continue
                    if facts.place_value!=parish:
                        raise HTTPException(409,"A paróquia do livro mudou ou não corresponde à confirmação. Atualize e confira novamente.")
                    confirmed_facts[str(rid)]["place_context"]={"document_id":page["document_id"],"parish":parish,"municipality":metadata.get("municipality"),"district":metadata.get("district")}
            if {str(rid) for rid in payload.event_facts} - event_ids:
                raise HTTPException(422, "Há confirmações de eventos que não pertencem a esta página.")
        pages._client().table("page_region_checkpoints").upsert({
            "page_id": str(page_id), "phase": payload.phase, "annotation_signature": signature(rows, payload.phase),
            "event_facts": confirmed_facts,
            "confirmed_by": str(user.id), "confirmed_at": datetime.now(timezone.utc).isoformat(),
        }, on_conflict="page_id,phase").execute()
        if payload.phase==1:current['regionsReviewed']=True
        else:
            current['componentsReviewed']=True
            current['eventFacts']=confirmed_facts
        state['allRegionsReviewed']=all(p['regionsReviewed'] for p in state['pages'])
        return state
    finally:
        with pages._segment_lock:
            pages._saving_annotations.discard(str(page_id))
