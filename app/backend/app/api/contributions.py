"""Personal resume state and contributions derived from persisted review events.

Access timestamps are user preferences, never evidence for rewards. Counts come
from authenticated validation events and current verified human transcriptions.
"""
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict
from supabase_auth.types import User

from ..core.auth import current_user
from ..core.supabase_client import get_supabase_client
from .pages import _select_in, pages_summary

router = APIRouter(prefix="/api/contributions", tags=["contributions"])


class Visit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pageId: UUID
    documentId: UUID
    stage: Literal["regions", "lines", "characters", "validation", "completion"]
    tab: Literal["flow", "transcription", "annotations", "page", "syntax"]
    annotationId: UUID | None = None
    recordId: UUID | None = None
    openedAt: datetime


def _missing_history(exc: Exception) -> bool:
    return str(getattr(exc, "code", "")) in {"42P01", "PGRST205"}


def _visits(user_id: str) -> tuple[list[dict], bool]:
    try:
        rows = get_supabase_client().table("contribution_visits").select(
            "page_id,document_id,stage,editor_tab,annotation_id,record_id,opened_at"
        ).eq("user_id", user_id).order("opened_at", desc=True).limit(20).execute().data or []
    except Exception as exc:
        if _missing_history(exc):
            return [], False
        raise HTTPException(503, "Não foi possível consultar o histórico da sua conta.") from exc
    return [{"pageId": r["page_id"], "documentId": r["document_id"], "stage": r["stage"],
             "tab": r["editor_tab"], "annotationId": r.get("annotation_id"), "recordId":r.get("record_id"), "openedAt": r["opened_at"]} for r in rows], True


def personal_stats(user_id: str) -> dict:
    client = get_supabase_client()
    if hasattr(client,"rpc"):
        try:
            totals = client.rpc("personal_contribution_totals",{"p_user_id":user_id}).execute().data
            if isinstance(totals,dict): return totals
        except Exception as exc:
            if str(getattr(exc,"code","")) not in {"PGRST202","42883"}: raise
            # Compatibility before manual migration 041. Never fabricate credit.
    events: list[dict] = []
    while True:
        batch = client.table("line_validation_events").select(
            "id,line_id,page_id,transcription_id,decision"
        ).eq("user_id",user_id).order("id").range(len(events),len(events)+999).execute().data or []
        events.extend(batch)
        if len(batch) < 1000:
            break
    ids = list({e["transcription_id"] for e in events})
    versions = {r["id"]: r for r in _select_in(
        "line_transcriptions", "id", ids, "id,line_id,is_current,is_verified,source")}
    confirmed: set[str] = set()
    pending: set[str] = set()
    for event in events:
        version = versions.get(event["transcription_id"], {})
        if event["decision"] != "confirmed" or not version.get("is_current") or version.get("source") != "human":
            continue
        (confirmed if version.get("is_verified") else pending).add(event["line_id"])
    adjusted: set[str] = set()
    words: set[str] = set()
    contributed_pages = {e["page_id"] for e in events}
    offset = 0
    while True:
        changes = client.table("workspace_changes").select("id,page_id,changes").eq(
            "user_id",user_id).order("id").range(offset,offset+999).execute().data or []
        for row in changes:
            contributed_pages.add(row["page_id"])
            for change in row.get("changes") or []:
                after,before = change.get("after") or {},change.get("before") or {}
                if after.get("type") in {"region","line","word"} and after.get("polygon") and after.get("polygon") != before.get("polygon"):
                    adjusted.add(change["id"])
                if after.get("type") == "word" and any(after.get(key) != before.get(key) and after.get(key) is not None for key in ("corrected_text","text","context_label","token_kind")):
                    words.add(change["id"])
        if len(changes)<1000: break
        offset+=len(changes)
    return {
        "confirmedLines": len(confirmed),
        "awaitingSecondReading": len(pending - confirmed),
        "doubtsMarked": len({e["line_id"] for e in events if e["decision"] == "ambiguity_marked"}),
        "pagesContributed": len(contributed_pages),
        "geometriesAdjusted": len(adjusted), "wordsWorked": len(words),
    }


@router.get("")
def summary(response: Response, user: User = Depends(current_user)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    visits, available = _visits(str(user.id))
    try:
        stats = personal_stats(str(user.id))
        pages = pages_summary()
    except Exception as exc:
        raise HTTPException(503, "Não foi possível calcular as contribuições confirmadas. Nenhum progresso foi estimado.") from exc
    return {"stats": stats, "visits": visits, "historyAvailable": available,
            "pages": [{"pageId": p["page_id"], "linesTotal": p["lines_total"],
                       "linesConfirmed": p.get("lines_confirmed",0),
                       "recordsTotal": len(p.get("records",[])),
                       "recordsValidated": sum(bool(r.get("is_verified")) for r in p.get("records",[]))} for p in pages]}


@router.put("/visits")
def record_visit(payload: Visit, response: Response, user: User = Depends(current_user)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    client = get_supabase_client()
    images = client.table("images").select("id,document_id").eq("id",str(payload.pageId)).limit(1).execute().data or []
    if not images:
        raise HTTPException(404,"Página não encontrada.")
    if images[0]["document_id"] != str(payload.documentId):
        raise HTTPException(422,"A página não pertence ao livro informado.")
    if payload.recordId:
        records=client.table("records").select("id").eq("id",str(payload.recordId)).eq("document_id",str(payload.documentId)).limit(1).execute().data or []
        if not records: raise HTTPException(422,"O registro não pertence ao livro informado.")
    if payload.openedAt.tzinfo is None:
        raise HTTPException(422,"O horário do acesso precisa incluir o fuso horário.")
    stamp = min(payload.openedAt,datetime.now(timezone.utc)).isoformat()
    row = {"user_id":str(user.id),"page_id":str(payload.pageId),"document_id":str(payload.documentId),
           "stage":payload.stage,"editor_tab":payload.tab,"annotation_id":str(payload.annotationId) if payload.annotationId else None,
           "record_id":str(payload.recordId) if payload.recordId else None,
           "opened_at":stamp}
    try:
        # DB trigger rejects delayed offline writes older than the latest visit.
        client.table("contribution_visits").upsert(row,on_conflict="user_id,page_id").execute()
    except Exception as exc:
        if _missing_history(exc):
            raise HTTPException(503,"Aplique a migração 041 para sincronizar a retomada entre dispositivos.") from exc
        raise HTTPException(503,"A posição permanece no navegador; não foi possível sincronizar agora.") from exc
    return {**payload.model_dump(mode="json"),"openedAt":stamp}
