"""Fila de tarefas de IA (tabela `ai_jobs`).

O site hospedado (Vercel) não tem Kraken nem GPU: ele só enfileira. O worker
no PC da administração (`scripts/ai_worker.py`) pega cada tarefa, executa e
grava o andamento na própria linha, que o site lê para mostrar o progresso.
Rodando localmente com Kraken instalado, o backend continua a segmentar
direto, como antes (a fila é opcional: `AI_EXECUTION=queue` força a fila).
"""
from __future__ import annotations

import logging
import os
from datetime import datetime, timedelta, timezone

from postgrest.exceptions import APIError

logger = logging.getLogger(__name__)

WORKER_ONLINE_SECONDS = 90
RECENT_DONE = timedelta(minutes=10)


def use_queue() -> bool:
    """Enfileirar em vez de executar aqui? Sim na Vercel ou sem Kraken."""
    mode = (os.getenv("AI_EXECUTION") or "").strip().lower()
    if mode in ("queue", "local"):
        return mode == "queue"
    if os.getenv("VERCEL"):
        return True
    try:
        from segmentation.kraken import executable
        executable()
        return False
    except Exception:
        return True


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _is_duplicate(exc: APIError) -> bool:
    return getattr(exc, "code", None) == "23505" or "duplicate key" in str(exc)


def enqueue_segment(client, page_id: str, document_id: str | None, user_id: str | None) -> bool:
    """Põe a página na fila. False quando ela já está na fila ou rodando."""
    try:
        client.table("ai_jobs").insert({
            "kind": "segment_page", "page_id": page_id, "document_id": document_id,
            "requested_by": user_id, "detail": "Na fila — aguardando o PC com a IA",
        }).execute()
        return True
    except APIError as exc:
        if _is_duplicate(exc):
            return False
        raise


def enqueue_align_words(client, page_id: str, document_id: str | None, user_id: str | None) -> bool:
    """Põe na fila o alinhamento das palavras ao texto corrigido (migração 064).

    False quando a página já tem esse pedido na fila ou rodando. ValueError
    quando o banco ainda não aceita o tipo de tarefa (migração não aplicada).
    """
    try:
        client.table("ai_jobs").insert({
            "kind": "align_words", "page_id": page_id, "document_id": document_id,
            "requested_by": user_id, "detail": "Na fila — aguardando o PC com a IA",
        }).execute()
        return True
    except APIError as exc:
        if _is_duplicate(exc):
            return False
        if getattr(exc, "code", None) == "23514" or "ai_jobs_kind_check" in str(exc):
            raise ValueError("O banco ainda não aceita este pedido: aplique a migração 064_ai_jobs_align_words.sql.") from exc
        raise


def align_progress_from_queue(client, page_id: str) -> dict | None:
    """Andamento do último pedido de alinhamento de palavras da página."""
    try:
        rows = client.table("ai_jobs").select(
            "status,stage,percent,detail,error,result,created_at,heartbeat_at,finished_at").eq(
            "kind", "align_words").eq("page_id", page_id).order(
            "created_at", desc=True).limit(1).execute().data or []
    except APIError:
        return None
    if not rows:
        return None
    job = rows[0]
    status = {"queued": "running", "running": "running", "done": "done",
              "failed": "failed", "cancelled": "failed"}.get(job["status"], "idle")
    return {"status": status, "percent": job.get("percent"), "detail": job.get("detail") or "",
            "error": job.get("error"), "result": job.get("result"),
            "updated_at": job.get("finished_at") or job.get("heartbeat_at") or job.get("created_at")}


def enqueue_training(client, document_id: str, user_id: str | None, params: dict) -> dict:
    try:
        rows = client.table("ai_jobs").insert({
            "kind": "train", "document_id": document_id, "requested_by": user_id,
            "params": params, "detail": "Na fila — aguardando o PC com a IA",
        }).execute().data or []
    except APIError as exc:
        if _is_duplicate(exc):
            raise ValueError("Já há um treino na fila ou em andamento.") from exc
        raise
    return rows[0] if rows else {}


def worker_status(client) -> dict:
    """Há algum PC ligado pegando tarefas? E quantas estão esperando?"""
    try:
        workers = client.table("ai_workers_expanded").select("id,kinds,device,last_seen_at").order(
            "last_seen_at", desc=True).limit(5).execute().data or []
        queued = client.table("ai_jobs").select("id", count="exact").eq(
            "status", "queued").limit(1).execute().count or 0
        running = client.table("ai_jobs").select("id,kind,detail,percent,page_id,document_id").eq(
            "status", "running").limit(5).execute().data or []
    except APIError as exc:
        logger.warning("Fila de IA indisponível: %s", exc)
        return {"available": False, "online": False, "workers": [], "queued": 0, "running": []}
    limit = _now() - timedelta(seconds=WORKER_ONLINE_SECONDS)
    online = [w for w in workers if datetime.fromisoformat(w["last_seen_at"].replace("Z", "+00:00")) >= limit]
    return {"available": True, "online": bool(online), "workers": online,
            "last_seen_at": workers[0]["last_seen_at"] if workers else None,
            "queued": queued, "running": running}


def segment_progress_from_queue(client, page_id: str) -> dict | None:
    """Andamento da página lido da fila, no formato de `segment-status`."""
    try:
        rows = client.table("ai_jobs").select(
            "status,stage,percent,detail,error,created_at,heartbeat_at,finished_at").eq(
            "kind", "segment_page").eq("page_id", page_id).order(
            "created_at", desc=True).limit(1).execute().data or []
    except APIError:
        return None
    if not rows:
        return None
    job = rows[0]
    base = {"stage": job.get("stage") or "prepare", "percent": job.get("percent"),
            "lines_done": None, "lines_total": None, "detail": job.get("detail") or ""}
    if job["status"] in ("queued", "running"):
        return {**base, "status": "running", "updated_at": job.get("heartbeat_at") or job["created_at"]}
    finished = job.get("finished_at")
    if not finished or datetime.fromisoformat(finished.replace("Z", "+00:00")) < _now() - RECENT_DONE:
        return None
    if job["status"] == "done":
        return {**base, "status": "done", "updated_at": finished}
    if job["status"] == "failed":
        return {**base, "status": "error", "error": job.get("error") or "Falha no PC", "updated_at": finished}
    return None
