"""Sequential geometry review and explicit, transactional continuation edges."""
from collections import defaultdict
from uuid import UUID
from typing import Literal
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, StrictBool
from supabase_auth.types import User
from . import pages, region_workflow as flow
from ..core.auth import current_user
router=APIRouter(prefix="/api/region-reviews",tags=["region-reviews"])

def snapshot(row):
    return {k:row.get(k) for k in ("id","polygon","region_type","record_id","parent_id")}


def _restore_record_links(rows, reviews, incoming, outgoing):
    """Resolve whole areas already assigned to one record in the legacy editor."""
    by_record = defaultdict(list)
    for row in rows:
        if row.get("region_type") == "record" and row.get("record_id"):
            by_record[row["record_id"]].append(row)

    for parts in by_record.values():
        if len(parts) < 2:
            continue
        fragment_orders = [part.get("fragment_order") for part in parts]
        page_numbers = [part["page_number"] for part in parts]
        if all(fragment_orders) and len(set(fragment_orders)) == len(parts):
            ordered = sorted(parts, key=lambda part: part["fragment_order"])
        elif not any(fragment_orders) and None not in page_numbers and len(set(page_numbers)) == len(parts):
            ordered = sorted(parts, key=lambda part: part["page_number"])
        else:
            continue

        for source, target in zip(ordered, ordered[1:]):
            source_id, target_id = source["id"], target["id"]
            if source_id in outgoing or target_id in incoming:
                continue
            # Uma decisão salva de início/fim prevalece sobre a associação do registro.
            if (reviews.get(source_id, {}).get("next_status") in ("end", "linked") or
                reviews.get(target_id, {}).get("previous_status") in ("start", "linked") or
                source.get("fragment_role") == "end" or target.get("fragment_role") == "start"):
                continue
            # Uma ligação explícita pode percorrer as páginas em outra ordem.
            seen = {source_id}
            cursor = target_id
            while cursor and cursor not in seen:
                seen.add(cursor)
                cursor = outgoing.get(cursor)
            if cursor:
                continue
            outgoing[source_id] = target_id
            incoming[target_id] = source_id


def state(document_id, book=None):
    images,annotations=book or flow._book(document_id)
    rows=[dict(row,page_id=image["id"],page_number=image.get("digital_order")) for image in images
          for row in sorted(annotations[image["id"]],key=lambda a:(a.get("reading_order") or 0,a["id"]))]
    ids=[r["id"] for r in rows]
    available = True
    try:
        saved=pages._select_in("region_review_steps","region_id",ids,paginate=True,order_columns=("region_id",))
        edges=pages._select_in("region_continuations","source_id",ids,paginate=True,order_columns=("source_id",))
    except Exception as exc:
        if getattr(exc,"code",None) not in ("42P01","PGRST205"):
            raise
        saved, edges, available = [], [], False
    reviews={r["region_id"]:r for r in saved}; incoming={e["target_id"]:e["source_id"] for e in edges}; outgoing={e["source_id"]:e["target_id"] for e in edges}
    by_id={r["id"]:r for r in rows}
    areas=[]
    def edge_valid(source,target_id):
        if not source or not target_id: return True
        a,b=by_id.get(source),by_id.get(target_id)
        return bool(a and b and a.get("region_type")==b.get("region_type") and
                    (not a.get("record_id") or not b.get("record_id") or a["record_id"]==b["record_id"]))
    # A classificação também gravava o predecessor diretamente na área.
    # As ligações da revisão têm prioridade quando os dois formatos coexistem.
    for row in rows:
        source, target_id = row.get("continues_region_id"), row["id"]
        if source and edge_valid(source, target_id) and source not in outgoing and target_id not in incoming:
            outgoing[source] = target_id
            incoming[target_id] = source
    _restore_record_links(rows, reviews, incoming, outgoing)
    def target(id):
        r=by_id.get(id)
        return {"regionId":id,"pageId":r["page_id"],"pageNumber":r["page_number"]} if r else None
    for r in rows:
        review=reviews.get(r["id"],{}); prev=incoming.get(r["id"]); nxt=outgoing.get(r["id"])
        links_valid=edge_valid(prev,r["id"]) and edge_valid(r["id"],nxt)
        compatible=review.get("snapshot")==snapshot(r) and links_valid
        valid=bool(review.get("reviewed_at") and compatible and
             (review.get("previous_status")=="linked" if prev else review.get("previous_status")=="start") and
             (review.get("next_status")=="linked" if nxt else review.get("next_status")=="end"))
        previous_declared = not prev and r.get("fragment_role") in ("continuation", "end") and review.get("previous_status") != "start"
        areas.append({"id":r["id"],"pageId":r["page_id"],"pageNumber":r["page_number"],"regionType":r.get("region_type"),"recordId":r.get("record_id"),
            "uncertain":bool(review.get("uncertain") and compatible),"polygon":r.get("polygon"),"firstPass":r["id"] in {a["id"] for a in flow.overview_regions(annotations[r["page_id"]])},"reviewed":valid,"signature":flow.digest(snapshot(r)),
            "previousStatus":"linked" if prev else ("pending" if previous_declared or review.get("previous_status")=="linked" else review.get("previous_status")),"nextStatus":"linked" if nxt else ("pending" if review.get("next_status")=="linked" else review.get("next_status")),
            "previous":target(prev),"next":target(nxt),"previousDeclared":previous_declared,
            "stale":bool((review and not compatible) or not links_valid)})
    next_area=next((a for a in areas if a["firstPass"] and not a["reviewed"] and not a["uncertain"]),None)
    return {"available":available,"areas":areas,"next":next_area if available else None}

class ReviewIn(BaseModel):
    model_config=ConfigDict(extra="forbid")
    expected_signature:str
    previous_status:Literal["start","linked","pending"]
    next_status:Literal["end","linked","pending"]
    previous_id:UUID|None=None
    next_id:UUID|None=None
    confirm:StrictBool=False
    uncertain:StrictBool=False

@router.get("/documents/{document_id}")
def get_reviews(document_id:UUID,response:Response):
    response.headers["Cache-Control"]="no-store"
    return state(str(document_id))

@router.put("/areas/{region_id}")
def save_review(region_id:UUID,payload:ReviewIn,user:User=Depends(current_user)):
    regions=pages._client().table("regions").select("*").eq("id",str(region_id)).limit(1).execute().data or []
    if not regions: raise HTTPException(404,"Área não encontrada.")
    region=regions[0]
    capture=pages._client().table("face_captures").select("image_id").eq("id",region["capture_id"]).limit(1).execute().data or []
    if not capture: raise HTTPException(409,"Origem da área não encontrada.")
    image=pages._image(capture[0]["image_id"])
    current=state(image["document_id"])
    if not current["available"]: raise HTTPException(503,"A confirmação por área precisa ser habilitada pelo administrador (migração 043).")
    item=next((a for a in current["areas"] if a["id"]==str(region_id)),None)
    if not item or item["signature"]!=payload.expected_signature: raise HTTPException(409,"A área mudou. Atualize e confira antes de confirmar.")
    if payload.confirm and payload.uncertain:
        raise HTTPException(422,"Uma área incerta não pode ser confirmada.")
    if (payload.confirm or payload.uncertain) and (not item["firstPass"] or (current["next"] and current["next"]["id"]!=str(region_id))):
        raise HTTPException(409,"Confirme primeiro a próxima área pendente da sequência.")
    try:
        arguments={
            "p_region":str(region_id),"p_snapshot":snapshot(region),"p_previous":payload.previous_status,"p_next":payload.next_status,
            "p_previous_id":str(payload.previous_id) if payload.previous_id else None,"p_next_id":str(payload.next_id) if payload.next_id else None,
            "p_confirm":payload.confirm,"p_actor":str(user.id),
        }
        if payload.uncertain:
            arguments["p_uncertain"]=True
            pages._client().rpc("save_region_decision",arguments).execute()
        else:
            # Use the new wrapper when available, retaining compatibility with 043.
            try:
                pages._client().rpc("save_region_decision",{**arguments,"p_uncertain":False}).execute()
            except Exception as missing:
                if getattr(missing,"code",None) not in ("PGRST202","42883"): raise
                pages._client().rpc("save_region_review",arguments).execute()
    except Exception as exc:
        if getattr(exc,"code",None) in ("PGRST202","42883"):
            raise HTTPException(503,"Aplique a migração 044 para habilitar decisões de incerteza.") from exc
        if getattr(exc,"code",None) in ("P0001","23505","23503"):
            raise HTTPException(409,getattr(exc,"message",None) or "Não foi possível vincular estas partes.") from exc
        raise
    return state(image["document_id"])
