"""Estado da IA para a administração: PC ligado, fila e tarefas recentes.

Rotas não listadas em `core/auth.py` ficam restritas aos administradores.
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException
from postgrest.exceptions import APIError

from ..core import ai_queue
from ..core.supabase_client import get_supabase_client

router = APIRouter(prefix="/api/ai", tags=["ai"])


@router.get("/status")
def ai_status() -> dict:
    return {**ai_queue.worker_status(get_supabase_client()), "mode": "queue" if ai_queue.use_queue() else "local"}


@router.get("/jobs")
def list_jobs(document_id: str | None = None, kind: str | None = None, limit: int = 30) -> list[dict]:
    query = get_supabase_client().table("ai_jobs").select(
        "id,kind,page_id,document_id,status,stage,percent,detail,error,result,params,worker_id,created_at,started_at,finished_at")
    if document_id:
        query = query.eq("document_id", document_id)
    if kind:
        query = query.eq("kind", kind)
    try:
        return query.order("created_at", desc=True).limit(max(1, min(limit, 200))).execute().data or []
    except APIError:
        return []


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: str) -> dict:
    """Só tarefas ainda na fila: as que estão rodando terminam no PC."""
    rows = get_supabase_client().table("ai_jobs").update({
        "status": "cancelled", "finished_at": datetime.now(timezone.utc).isoformat(),
        "detail": "Cancelada pela administração",
    }).eq("id", job_id).eq("status", "queued").execute().data or []
    if not rows:
        raise HTTPException(409, "A tarefa já começou ou terminou.")
    return {"cancelled": True}


@router.post("/documents/{document_id}/cancel")
def cancel_document_jobs(document_id: str) -> dict:
    rows = get_supabase_client().table("ai_jobs").update({
        "status": "cancelled", "finished_at": datetime.now(timezone.utc).isoformat(),
        "detail": "Cancelada pela administração",
    }).eq("document_id", document_id).eq("kind", "segment_page").eq("status", "queued").execute().data or []
    return {"cancelled": len(rows)}
