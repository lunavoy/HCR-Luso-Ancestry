from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from supabase_auth.types import User

from ..core.auth import current_user, is_workspace_admin
from ..core.supabase_client import get_supabase_client
from ..core.segmentation_review import enrich_training_lines
from ..core.training_sources import EXCLUSION_LABELS, attach_page_sources, exclusion_reason, is_training_eligible, mark_returned
from . import pages as pages_api
from ..core import ai_queue

router = APIRouter(prefix="/api/training", tags=["training"])
RESERVATION_HOURS = 8


def _eligible(row: dict) -> bool:
    """Mesma regra do exportador HTR (core.training_sources.exclusion_reason)."""
    return is_training_eligible(row)


def _active_reservation(client) -> dict | None:
    rows = client.table("training_book_reservations").select("*").eq(
        "status", "reserved").order("reserved_at", desc=True).limit(1).execute().data or []
    if not rows:
        return None
    row = rows[0]
    expires = datetime.fromisoformat(row["expires_at"].replace("Z", "+00:00"))
    if expires <= datetime.now(timezone.utc):
        client.table("training_book_reservations").update({"status": "expired"}).eq(
            "id", row["id"]).execute()
        return None
    document = client.table("documents").select("id,title").eq(
        "id", row["document_id"]).limit(1).execute().data or []
    return {**row, "document_title": document[0]["title"] if document else "Livro indisponível"}


@router.get("/reservation")
def get_reservation(user: User = Depends(current_user)) -> dict | None:
    return _active_reservation(get_supabase_client())


class ReservationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    document_id: str = Field(min_length=1)


@router.post("/reservation")
def reserve_book(payload: ReservationInput, user: User = Depends(current_user)) -> dict:
    client = get_supabase_client()
    current = _active_reservation(client)
    if current:
        if current["document_id"] == payload.document_id and current.get("reserved_by") == str(user.id):
            return current
        raise HTTPException(409, f"O livro {current['document_title']} já está reservado para treino.")
    books = client.table("documents").select("id,title").eq(
        "id", payload.document_id).limit(1).execute().data or []
    if not books:
        raise HTTPException(404, "Livro não encontrado.")
    pages = client.table("images").select("id").eq("document_id", payload.document_id).limit(1).execute().data or []
    if not pages:
        raise HTTPException(422, "O livro precisa ter páginas importadas antes de ser reservado.")
    now = datetime.now(timezone.utc)
    reservation = client.table("training_book_reservations").insert({
        "document_id": payload.document_id,
        "reserved_by": str(user.id),
        "reserved_at": now.isoformat(),
        "expires_at": (now + timedelta(hours=RESERVATION_HOURS)).isoformat(),
        "status": "reserved",
    }).execute().data or []
    if not reservation:
        raise HTTPException(409, "Não foi possível reservar o livro; atualize e tente novamente.")
    return {**reservation[0], "document_title": books[0]["title"]}


@router.post("/reservation/release")
def release_reservation(user: User = Depends(current_user)) -> dict:
    client = get_supabase_client()
    current = _active_reservation(client)
    if not current:
        return {"released": False}
    if current.get("reserved_by") != str(user.id) and not is_workspace_admin(user):
        raise HTTPException(403, "Só quem reservou o livro pode liberar esta reserva.")
    client.table("training_book_reservations").update({
        "status": "released", "released_at": datetime.now(timezone.utc).isoformat(),
    }).eq("id", current["id"]).eq("status", "reserved").execute()
    return {"released": True, "reservation_id": current["id"]}


@router.get("/preview")
def preview_training_set(user: User = Depends(current_user)) -> dict:
    client = get_supabase_client()
    reservation = _active_reservation(client)
    if not reservation:
        raise HTTPException(409, "Reserve um livro antes de preparar o conjunto de treino.")
    rows: list[dict] = []
    start, page_size = 0, 1000
    while True:
        batch = client.table("v_training_lines").select(
            "id,page_id,document_id,corrected_text,polygon,storage_bucket,storage_path,is_verified,transcription_source").eq(
            "document_id", reservation["document_id"]).range(start, start + page_size - 1).execute().data or []
        rows.extend(batch)
        if len(batch) < page_size:
            break
        start += page_size
    enriched = mark_returned(client, attach_page_sources(client, enrich_training_lines(client, rows)))
    eligible = [row for row in enriched if _eligible(row)]
    pending: dict[str, int] = {}
    for row in enriched:
        reason = exclusion_reason(row)
        if reason:
            pending[reason] = pending.get(reason, 0) + 1
    try:
        unvalidated = _unvalidated_text_lines(reservation["document_id"])
    except Exception:  # a prévia continua útil sem esta contagem
        unvalidated = None
    if unvalidated:
        pending["text"] = pending.get("text", 0) + unvalidated
    return {
        "reservation": reservation,
        "line_count": len(eligible),
        "page_count": len({row["page_id"] for row in eligible}),
        # Pendências de material, pela mesma regra do exportador.
        "pending": [{"reason": key, "label": EXCLUSION_LABELS[key], "lines": value}
                    for key, value in sorted(pending.items(), key=lambda item: -item[1])],
        "rule": "Entram linhas cuja geometria e cujo texto integral atingiram peso 10, com imagem recuperável.",
        "warning": None if len(eligible) >= 3 else "São necessárias ao menos 3 linhas para separar treino, validação e teste.",
    }


def _unvalidated_text_lines(document_id: str) -> int:
    """Linhas do livro com texto corrente ainda sem validação integral."""
    images = pages_api._select_in("images", "document_id", [document_id], "id", paginate=True)
    captures = pages_api._select_in("face_captures", "image_id", [i["id"] for i in images], "id", paginate=True)
    regions = pages_api._select_in("regions", "capture_id", [c["id"] for c in captures], "id", paginate=True)
    lines = pages_api._select_in("lines", "region_id", [r["id"] for r in regions], "id,is_verified", paginate=True)
    pending = [line["id"] for line in lines if not line.get("is_verified")]
    current = pages_api._select_in("line_transcriptions", "line_id", pending, "line_id,text,is_current", paginate=True)
    return len({row["line_id"] for row in current if row.get("is_current") and (row.get("text") or "").strip()})


@router.get("/runs")
def list_training_runs(limit: int = 30, user: User = Depends(current_user)) -> list[dict]:
    return get_supabase_client().table("training_runs").select(
        "id,document_id,model_version,dataset_sha256,train_lines,validation_lines,test_lines,page_count,status,parameters,test_metrics,started_at,completed_at,error").order(
        "started_at", desc=True).limit(max(1, min(limit, 100))).execute().data or []



class TrainingJobInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    epochs: int = Field(default=20, ge=1, le=200)
    batch_size: int = Field(default=8, ge=1, le=64)


@router.post("/jobs", status_code=201)
def queue_training(payload: TrainingJobInput, user: User = Depends(current_user)) -> dict:
    """Põe o treino do livro reservado na fila do PC com GPU (worker)."""
    client = get_supabase_client()
    reservation = _active_reservation(client)
    if not reservation:
        raise HTTPException(409, "Reserve um livro antes de pedir o treino.")
    preview = preview_training_set(user)
    if preview["line_count"] < 3:
        raise HTTPException(422, "O livro reservado ainda não tem 3 linhas validadas para treinar.")
    try:
        return ai_queue.enqueue_training(client, reservation["document_id"], str(user.id), {
            "epochs": payload.epochs, "batch_size": payload.batch_size,
            "reservation_id": reservation["id"], "line_count": preview["line_count"],
        })
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/jobs")
def list_training_jobs(user: User = Depends(current_user)) -> list[dict]:
    try:
        return get_supabase_client().table("ai_jobs").select(
            "id,document_id,status,stage,percent,detail,error,result,params,created_at,started_at,finished_at").eq(
            "kind", "train").order("created_at", desc=True).limit(10).execute().data or []
    except Exception:
        return []
