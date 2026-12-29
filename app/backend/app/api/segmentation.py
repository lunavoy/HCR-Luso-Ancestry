"""Per-user, three-pass review of geometry. Never classifies or confirms text."""
import json
from uuid import UUID, uuid4
from typing import Literal
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, FiniteFloat
from supabase_auth.types import User
from . import pages
from ..core.auth import current_user
from ..core.segmentation_review import STAGES, TABLES, geometry, signature, digest, events_for_pages, decisions, adjusted_signatures, consensus_weights, THRESHOLD
from ..core import contribution_rules as rules

router = APIRouter(prefix="/api/segmentation", tags=["segmentation"])
Stage = Literal["regions", "lines", "words"]
REGION_COLUMNS = "id,capture_id,parent_id,polygon,original_polygon,reading_order,source_xml_id,region_type"
# Na camada Áreas, a Videira só vê a área inteira do registro paroquial e as
# áreas ainda sem função. As sub-áreas (parágrafo principal, número, título,
# assinatura, selo, notas) e as partes da página ou do livro ficam para o Cacho.
RECORD_AREA_TYPES = {None, "", "unclassified", "record"}
View = Literal["videira"]


def record_areas_only(user, view=None) -> bool:
    """Lista reduzida da Videira; a administração a vê ao «ver o painel como Videira»."""
    return view == "videira" or rules.level_of(user) == "videira"


def _shown(row, stage, record_areas) -> bool:
    return stage != "regions" or not record_areas or (row.get("region_type") or None) in RECORD_AREA_TYPES
LINE_COLUMNS = "id,region_id,polygon,original_polygon,baseline,original_baseline,reading_order"
WORD_COLUMNS = "id,line_id,polygon,seq"


# Child rows per parent are many (≈11 lines per region, ≈7 words per line).
# Small id chunks keep each parallel request to one page of results instead of
# several sequential pages per chunk.
LINE_CHUNK = 25
WORD_CHUNK = 50


def book_items(document_id, stages=STAGES, images=None, record_areas=False):
    images, regions_by_page = pages_region_book(document_id, images)
    items = []
    region_page = {}
    for image in images:
        for region in regions_by_page[image["id"]]:
            region_page[region["id"]] = image["id"]
            if region.get("source_xml_id") != pages.ORPHAN_REGION_MARKER:
                if "regions" in stages and _shown(region, "regions", record_areas):
                    items.append(item_wire(region, "regions", image["id"]))
    lines = pages._select_in("lines", "region_id", list(region_page), LINE_COLUMNS, paginate=True, chunk_size=LINE_CHUNK) if "lines" in stages or "words" in stages else []
    line_page = {row["id"]: region_page[row["region_id"]] for row in lines}
    if "lines" in stages:
        items += [item_wire(row, "lines", line_page[row["id"]]) for row in lines]
    words = pages._select_in("words", "line_id", list(line_page), WORD_COLUMNS, paginate=True, chunk_size=WORD_CHUNK, workers=12) if "words" in stages else []
    items += [item_wire(row, "words", line_page[row["line_id"]]) for row in words]
    page_order = {row["id"]: i for i, row in enumerate(images)}
    by_id = {row["id"]: row for row in items}
    def reading_path(item, seen=None):
        seen = (seen or set()) | {item["id"]}
        parent = by_id.get(item.get("parentId"))
        prefix = reading_path(parent, seen) if parent and parent["id"] not in seen else ()
        return (*prefix, item["readingOrder"], item["id"])
    items.sort(key=lambda a: (STAGES.index(a["stage"]), page_order[a["pageId"]], reading_path(a)))
    return images, items


def book_images(document_id):
    images = []
    while True:
        batch = pages._client().table("images").select("id,pagexml_storage_path,digital_order").eq("document_id", str(document_id)).order("digital_order").order("id").range(len(images), len(images) + 499).execute().data or []
        images.extend(batch)
        if len(batch) < 500:
            break
    if not images:
        raise HTTPException(404, "Livro sem páginas disponíveis.")
    return images


def pages_region_book(document_id, images=None):
    # Geometry does not need record labels, transcriptions, or a second read of
    # every region. Select only the primary capture and contour columns.
    images = images if images is not None else book_images(document_id)
    captures = pages._select_in("face_captures", "image_id", [p["id"] for p in images], "id,image_id,is_primary", paginate=True)
    chosen = {}
    for capture in captures:
        if capture.get("is_primary") or capture["image_id"] not in chosen:
            chosen[capture["image_id"]] = capture["id"]
    capture_page = {cid: pid for pid, cid in chosen.items()}
    raw = pages._select_in("regions", "capture_id", list(capture_page), REGION_COLUMNS, paginate=True)
    result = {p["id"]: [] for p in images}
    for row in raw:
        result[capture_page[row["capture_id"]]].append(row)
    return images, result


def item_wire(row, stage, page_id):
    return {"id": row["id"], "stage": stage, "pageId": page_id,
            "geometry": geometry(row, stage),
            "parentId": geometry(row, stage)["parent_id"],
            "readingOrder": row.get("reading_order") or row.get("seq") or 0,
            **({"regionType": row.get("region_type") or None} if stage == "regions" else {}),
            "signature": signature(row, stage), "status": "pending",
            "adjusted": signature({**row, "polygon": row.get("original_polygon") or row.get("polygon"), "baseline": row.get("original_baseline") or row.get("baseline")}, stage) != signature(row, stage)}


@router.get("/pages/{page_id}")
def page_state(page_id: UUID, response: Response, user: User = Depends(current_user), stage: Stage | None = None,
               view: View | None = None):
    response.headers["Cache-Control"] = "no-store"
    return page_value(pages._image(str(page_id)), str(user.id), stage, record_areas_only(user, view))


def page_value(image, actor, stage=None, record_areas=False):
    pid = image["id"]
    selected = (stage,) if stage else STAGES
    def contours():
        capture = pages._ensure_capture(image)
        regions = pages._client().table("regions").select(REGION_COLUMNS).eq("capture_id", capture["id"]).execute().data or []
        lines = pages._select_in("lines", "region_id", [r["id"] for r in regions], LINE_COLUMNS, paginate=True) if "lines" in selected or "words" in selected else []
        words = pages._select_in("words", "line_id", [r["id"] for r in lines], WORD_COLUMNS, paginate=True) if "words" in selected else []
        return regions, lines, words

    (regions, lines, words), all_events = pages._gather(
        contours, lambda: events_for_pages(pages._client(), [pid]))
    items = [item_wire(row, kind, pid) for kind, rows in (("regions", regions), ("lines", lines), ("words", words)) for row in rows if kind in selected and (kind != "regions" or row.get("source_xml_id") != pages.ORPHAN_REGION_MARKER)
             and _shown(row, kind, record_areas)]
    events = [e for e in all_events if e.get("actor") == actor]
    latest = decisions(events)
    adjusted = adjusted_signatures(all_events)
    weights = consensus_weights(items, all_events)
    for item in items:
        item["adjusted"] = item["adjusted"] or (item["stage"], item["id"], item["signature"]) in adjusted
        vote = latest.get((actor, item["stage"], item["id"]))
        if vote and vote.get("signature") == item["signature"]:
            item["status"] = vote["status"]
        # "Este exemplo geométrico atingiu o peso de validação" (coletivo).
        item["score"] = min(THRESHOLD, weights.get((item["stage"], item["id"]), 0))
        item["validated"] = item["score"] >= THRESHOLD
    marks = {}
    for e in events:
        if e.get("event") == "page":
            marks.setdefault(e.get("stage"), set()).add(e.get("signature"))
    checked = {kind: kind in selected and bool(marks.get(kind)) and all(i["status"] != "pending" for i in items if i["stage"] == kind) and snapshot([i for i in items if i["stage"] == kind]) in marks[kind] for kind in STAGES}
    return {"items": items, "page": {"id": pid, "number": image.get("digital_order"), "segmented": bool(image.get("pagexml_storage_path")), "checked": checked}, **({"stage": stage} if stage else {})}


def snapshot(items):
    return digest(sorted((item["id"], item["signature"]) for item in items))


def state(document_id, user_id, stages=STAGES, record_areas=False):
    # Events depend only on the page ids, so they load in parallel with the
    # captures → regions → lines → words chain instead of after it.
    images = book_images(document_id)
    (images, items), events = pages._gather(
        lambda: book_items(document_id, stages, images, record_areas),
        lambda: events_for_pages(pages._client(), [p["id"] for p in images], user_id))
    latest = decisions(events)
    adjusted = adjusted_signatures(events)
    for item in items:
        item["adjusted"] = item["adjusted"] or (item["stage"], item["id"], item["signature"]) in adjusted
        vote = latest.get((user_id, item["stage"], item["id"]))
        if vote and vote.get("signature") == item["signature"]:
            item["status"] = vote["status"]
    stages = []
    for stage in STAGES:
        subset = [item for item in items if item["stage"] == stage]
        stamp = snapshot(subset)
        completed = all(i["status"] != "pending" for i in subset) and any(e.get("event") == "stage" and e.get("stage") == stage and e.get("signature") == stamp for e in events)
        stages.append({"id": stage, "completed": completed,
                       "total": len(subset), "resolved": sum(item["status"] != "pending" for item in subset)})
    # Reopened geometry invalidates later stages too.
    for i in range(1, 3):
        stages[i]["completed"] = stages[i]["completed"] and stages[i - 1]["completed"]
    # Group once and hash each page/stage once (previously the items were
    # re-filtered per page and the snapshot recomputed for every event).
    by_page_stage = {}
    for item in items:
        by_page_stage.setdefault((item["pageId"], item["stage"]), []).append(item)
    page_marks = {}
    for e in events:
        if e.get("event") == "page":
            page_marks.setdefault((e["pageId"], e.get("stage")), set()).add(e.get("signature"))
    page_rows = []
    for image in images:
        empty_done = {}
        for stage in STAGES:
            marks = page_marks.get((image["id"], stage))
            empty_done[stage] = bool(marks) and all(i["status"] != "pending" for i in by_page_stage.get((image["id"], stage), [])) and snapshot(by_page_stage.get((image["id"], stage), [])) in marks
        page_rows.append({"id": image["id"], "number": image.get("digital_order"),
                          "segmented": bool(image.get("pagexml_storage_path")), "checked": empty_done})
    return {"pages": page_rows, "items": items, "stages": stages}


def append_event(page_id, actor, event):
    pages._client().table("workspace_changes").insert({
        "page_id": page_id, "user_id": str(actor), "changes": [{"kind": "segmentation", **event}],
    }).execute()


@router.get("/documents/{document_id}")
def get_state(document_id: UUID, response: Response, user: User = Depends(current_user), view: View | None = None):
    response.headers["Cache-Control"] = "no-store"
    return state(str(document_id), str(user.id), record_areas=record_areas_only(user, view))


class GeometryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    polygon: list[tuple[FiniteFloat, FiniteFloat]] = Field(max_length=512)
    baseline: list[tuple[FiniteFloat, FiniteFloat]] = Field(default_factory=list, max_length=512)
    parent_id: UUID | None = None


class DecisionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stage: Stage
    # "not_record": a área não é um registro paroquial (batismo, casamento ou
    # óbito). Resolve o item para quem decidiu sem validar a geometria.
    status: Literal["confirmed", "uncertain", "not_record"]
    geometry: GeometryIn
    # Na camada Áreas, a Videira confirma que a área é um registro paroquial.
    is_record: bool | None = None


class BatchItemIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    geometry: GeometryIn


class BatchConfirmationIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stage: Stage
    items: list[BatchItemIn] = Field(min_length=1, max_length=10000)
    selection_only: bool = False


def _confirmable_marking(stage: Stage, polygon: list) -> bool:
    # A revisão aceita marcadores de palavras já gravados como segmentos.
    # A assinatura continua vinculando o voto à geometria exata que se vê.
    return len(polygon) >= 3 or (stage == "words" and len(polygon) == 2 and polygon[0] != polygon[1])


@router.put("/pages/{page_id}/confirm-all")
def confirm_all(page_id: UUID, payload: BatchConfirmationIn, user: User = Depends(current_user), view: View | None = None):
    pid = str(page_id)
    with pages._segment_lock:
        if pid in pages._saving_annotations or pid in pages._segmenting:
            raise HTTPException(409, "Aguarde o salvamento da página antes de confirmar.")
        pages._saving_annotations.add(pid)
    try:
        value = page_value(pages._image(pid), str(user.id), payload.stage, record_areas_only(user, view))
        current = {item["id"]: item for item in value["items"]}
        requested = {str(item.id): item for item in payload.items}
        if len(requested) != len(payload.items):
            raise HTTPException(422, "Uma marcação aparece mais de uma vez na confirmação.")
        # Confirm exactly what was displayed, never an added/changed contour
        # the reviewer has not seen. Validate the entire batch before writing.
        matches = requested.keys() <= current.keys() if payload.selection_only else requested.keys() == current.keys()
        if not matches:
            raise HTTPException(409, "As marcações desta imagem mudaram. Atualize e confira antes de confirmar todas.")
        for iid, item in requested.items():
            if signature(item.geometry.model_dump(mode="json"), payload.stage) != current[iid]["signature"]:
                raise HTTPException(409, "Um contorno mudou. Atualize e confira antes de confirmar todas.")
            polygon = current[iid]["geometry"]["polygon"]
            if not _confirmable_marking(payload.stage, polygon):
                raise HTTPException(422, "Todas as marcações precisam de um contorno antes de confirmar.")
        batch_id = str(uuid4())
        changes = [{"kind": "segmentation", "batch_id": batch_id, "prior_status": item["status"], "event": "decision", "id": item["id"], "stage": payload.stage,
                    "status": "confirmed", "signature": item["signature"], "geometry": item["geometry"],
                    "confirmation_mode": "selection" if payload.selection_only else "page",
                    "level": rules.level_of(user), "weight": rules.weight_of(user)}
                   for item in value["items"] if item["id"] in requested and item["status"] not in ("confirmed", "not_record")]
        if changes:
            # One insert contains every per-item vote. A failed insert cannot
            # partially confirm a page, and retries skip already accepted votes.
            pages._client().table("workspace_changes").insert({
                "page_id": pid, "user_id": str(user.id), "changes": changes,
            }).execute()
        value["batchId"] = batch_id if changes else None
        value["confirmedCount"] = len(changes)
        for item in value["items"]:
            # «Não é registro paroquial» continua valendo: confirmar todas não a desfaz.
            if item["id"] in requested and item["status"] != "not_record":
                if item["status"] != "confirmed":
                    item["score"] = min(THRESHOLD, item.get("score", 0) + rules.weight_of(user))
                    item["validated"] = item["score"] >= THRESHOLD
                item["status"] = "confirmed"
        return value
    finally:
        with pages._segment_lock:
            pages._saving_annotations.discard(pid)


@router.put("/pages/{page_id}/items/{item_id}")
def decide(page_id: UUID, item_id: UUID, payload: DecisionIn, user: User = Depends(current_user)):
    pid, iid = str(page_id), str(item_id)
    # Use the same lock as geometry saves so a vote never races an edit.
    with pages._segment_lock:
        if pid in pages._saving_annotations or pid in pages._segmenting:
            raise HTTPException(409, "Aguarde o salvamento da página antes de confirmar.")
        pages._saving_annotations.add(pid)
    try:
        client = pages._client()
        found = client.table(TABLES[payload.stage]).select("*").eq("id", iid).limit(1).execute().data or []
        if not found:
            raise HTTPException(404, "Item não encontrado nesta página e etapa.")
        current = found[0]
        if payload.stage == "regions" and current.get("source_xml_id") == pages.ORPHAN_REGION_MARKER:
            raise HTTPException(404, "Item não encontrado nesta página e etapa.")
        region = current
        if payload.stage == "words":
            lines = client.table("lines").select("region_id").eq("id", current["line_id"]).limit(1).execute().data or []
            region = {"region_id": lines[0]["region_id"]} if lines else {}
        if payload.stage != "regions":
            regions = client.table("regions").select("capture_id").eq("id", region.get("region_id")).limit(1).execute().data or []
            region = regions[0] if regions else {}
        captures = client.table("face_captures").select("image_id").eq("id", region.get("capture_id")).limit(1).execute().data or []
        if not captures or captures[0]["image_id"] != pid:
            raise HTTPException(404, "Item não encontrado nesta página e etapa.")
        if signature(current, payload.stage) != signature(payload.geometry.model_dump(mode="json"), payload.stage):
            raise HTTPException(409, "O contorno mudou. Atualize a página e confira novamente.")
        shape = geometry(current, payload.stage)
        if payload.status == "confirmed" and not _confirmable_marking(payload.stage, shape["polygon"]):
            raise HTTPException(422, "Desenhe um contorno antes de confirmar.")
        if payload.stage != "regions" and (payload.status == "not_record" or payload.is_record is not None):
            raise HTTPException(422, "Só uma área pode ser indicada como registro paroquial ou não.")
        # Julgamento «é ou não é registro paroquial», separado da classificação
        # (função da parte), que continua com o Cacho.
        record_check = "not_record" if payload.status == "not_record" else "record" if payload.status == "confirmed" and payload.is_record else None
        # A retry of the same decision is not a second contribution. The page
        # lock serializes this lookup with other decisions/geometry writes.
        latest = client.table("workspace_changes").select("changes").eq("page_id", pid).eq("user_id", str(user.id)).contains(
            "changes", json.dumps([{"kind": "segmentation", "event": "decision", "stage": payload.stage, "id": iid}])).order("id", desc=True).limit(1).execute().data or []
        previous = next((e for row in latest for e in reversed(row.get("changes") or []) if e.get("event") == "decision" and e.get("stage") == payload.stage and e.get("id") == iid), {})
        if previous.get("status") != payload.status or previous.get("signature") != signature(current, payload.stage) or previous.get("record_check") != record_check:
            append_event(pid, user.id, {"event": "decision", "id": iid, "stage": payload.stage,
                                      "status": payload.status, "signature": signature(current, payload.stage), "geometry": shape,
                                      **({"record_check": record_check} if record_check else {}),
                                      "level": rules.level_of(user), "weight": rules.weight_of(user)})
        return {**item_wire(current, payload.stage, pid), "status": payload.status}
    finally:
        with pages._segment_lock:
            pages._saving_annotations.discard(pid)


class CompleteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stage: Stage
    page_id: UUID | None = None
    compact: bool = False


@router.post("/documents/{document_id}/complete")
def complete(document_id: UUID, payload: CompleteIn, user: User = Depends(current_user), view: View | None = None):
    pid = str(payload.page_id) if payload.page_id else None
    if pid:
        with pages._segment_lock:
            if pid in pages._saving_annotations or pid in pages._segmenting:
                raise HTTPException(409, "Aguarde o salvamento da página antes de concluir.")
            pages._saving_annotations.add(pid)
    try:
        return complete_value(document_id, payload, user, record_areas_only(user, view))
    finally:
        if pid:
            with pages._segment_lock:
                pages._saving_annotations.discard(pid)


def complete_value(document_id, payload, user, record_areas=False):
    previous = STAGES[:STAGES.index(payload.stage)]
    if payload.compact and payload.page_id:
        image = pages._image(str(payload.page_id))
        if image.get("document_id") != str(document_id):
            raise HTTPException(404, "Página não encontrada neste livro.")
        # The first pass only reads this image. Later passes validate the
        # preceding layers, never all words of the book to conclude a region.
        if previous:
            prior = state(str(document_id), str(user.id), stages=previous, record_areas=record_areas)
            if any(not s["completed"] for s in prior["stages"] if s["id"] in previous):
                raise HTTPException(409, "Conclua a etapa anterior primeiro.")
        value = page_value(image, str(user.id), payload.stage, record_areas)
        if any(a["status"] == "pending" for a in value["items"]):
            raise HTTPException(409, "Confira os itens que ainda estão Para revisar.")
        if not value["page"]["checked"][payload.stage]:
            append_event(image["id"], user.id, {"event": "page", "stage": payload.stage, "signature": snapshot(value["items"])})
        value["page"]["checked"][payload.stage] = True
        return value
    value = state(str(document_id), str(user.id), record_areas=record_areas)
    if any(not s["completed"] for s in value["stages"] if s["id"] in previous):
        raise HTTPException(409, "Conclua a etapa anterior primeiro.")
    subset = [a for a in value["items"] if a["stage"] == payload.stage and (not payload.page_id or a["pageId"] == str(payload.page_id))]
    if any(a["status"] == "pending" for a in subset):
        raise HTTPException(409, "Confira os itens que ainda estão Para revisar.")
    page = next((p for p in value["pages"] if p["id"] == str(payload.page_id)), None) if payload.page_id else value["pages"][0]
    if not page:
        raise HTTPException(404, "Página não encontrada neste livro.")
    if not payload.page_id:
        for p in value["pages"]:
            if not any(a["pageId"] == p["id"] for a in subset) and not p["checked"][payload.stage]:
                raise HTTPException(409, "Confira também as páginas sem itens.")
    already_done = page["checked"][payload.stage] if payload.page_id else next(s["completed"] for s in value["stages"] if s["id"] == payload.stage)
    if not already_done:
        append_event(page["id"], user.id, {"event": "page" if payload.page_id else "stage", "stage": payload.stage, "signature": snapshot(subset)})
    if payload.page_id:
        page["checked"][payload.stage] = True
    else:
        next(s for s in value["stages"] if s["id"] == payload.stage)["completed"] = True
    # Return the snapshot just validated, with the persisted marker applied;
    # rebuilding it from Supabase would read the entire book a second time.
    return value

class UndoBatchIn(BaseModel):
    stage: Stage
    batch_id: UUID


@router.put("/pages/{page_id}/undo-confirmation")
def undo_confirmation(page_id: UUID, payload: UndoBatchIn, user: User = Depends(current_user), view: View | None = None):
    pid, actor, token = str(page_id), str(user.id), str(payload.batch_id)
    with pages._segment_lock:
        if pid in pages._saving_annotations or pid in pages._segmenting:
            raise HTTPException(409, "Aguarde o salvamento.")
        pages._saving_annotations.add(pid)
    try:
        image = pages._image(pid)
        scope = record_areas_only(user, view)
        events = events_for_pages(pages._client(), [pid], actor)
        votes = [e for e in events if e.get("actor") == actor and e.get("event") == "decision"
                 and e.get("stage") == payload.stage]
        batch = [e for e in votes if e.get("batch_id") == token]
        if not batch or votes[-1].get("batch_id") != token:
            raise HTTPException(409, "A confirmação já mudou.")
        value = page_value(image, actor, payload.stage, scope)
        current = {i["id"]: i for i in value["items"]}
        changes = []
        for vote in batch:
            item = current.get(vote["id"])
            if not item or item["signature"] != vote["signature"] or item["status"] != "confirmed":
                raise HTTPException(409, "Os contornos mudaram. Revise a página.")
            changes.append({"kind": "segmentation", "event": "decision", "id": item["id"],
                            "stage": payload.stage, "status": vote["prior_status"], "signature": item["signature"],
                            "geometry": item["geometry"], "undo_batch": token,
                            "level": rules.level_of(user), "weight": rules.weight_of(user)})
        rules.append_events(pages._client(), pid, actor, changes)
        return page_value(image, actor, payload.stage, scope)
    finally:
        with pages._segment_lock:
            pages._saving_annotations.discard(pid)
