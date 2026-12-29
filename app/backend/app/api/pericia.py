"""Perícia: classificação da folha, conservação, validade e marcas físicas.

Etapa exclusiva do nível Vinho (e administradores). Não lê nem altera
áreas, linhas, palavras ou registros.
"""
import logging
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.routing import APIRoute
from postgrest.exceptions import APIError
from supabase_auth.types import User

from ..core.auth import current_user
from ..core.pericia import ExaminationIn, MarkIn, MarkPatch, RevisionIn
from ..core.supabase_client import get_supabase_client

logger = logging.getLogger(__name__)

EXAMINATIONS = "page_examinations"
MARKS = "page_examination_marks"
HISTORY = "page_examination_history"
EXAMINATION_FIELDS = (
    "layout", "faces", "support_material", "conservation", "legibility_impact",
    "authenticity", "digitization_quality", "support_notes", "condition_notes",
    "margin_notes", "technical_notes", "validity_notes",
)


class PericiaRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def checked(request):
            try:
                return await handler(request)
            except APIError as exc:
                logger.exception("Falha na persistência da Perícia")
                if exc.code in ("PGRST202", "PGRST205", "42P01"):
                    raise HTTPException(503, "Perícia indisponível: aplique 047_pericia.sql no SQL Editor do Supabase.") from exc
                raise HTTPException(503, "Não foi possível salvar a Perícia. Nada foi confirmado; recarregue a página.") from exc
        return checked


router = APIRouter(prefix="/api/pericia", tags=["pericia"], route_class=PericiaRoute)


def _client():
    return get_supabase_client()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _image(page_id: str) -> dict:
    rows = _client().table("images").select("id,document_id,digital_order").eq("id", page_id).limit(1).execute().data
    if not rows:
        raise HTTPException(404, "Imagem não encontrada.")
    return rows[0]


def _examination(page_id: str) -> dict | None:
    rows = _client().table(EXAMINATIONS).select("*").eq("image_id", page_id).limit(1).execute().data
    return rows[0] if rows else None


def _mark(mark_id: UUID) -> dict:
    rows = _client().table(MARKS).select("*").eq("id", str(mark_id)).is_("deleted_at", "null").limit(1).execute().data
    if not rows:
        raise HTTPException(404, "Marca não encontrada.")
    return rows[0]


def _marks(page_id: str) -> list[dict]:
    return _client().table(MARKS).select("*").eq("image_id", page_id).is_("deleted_at", "null").order(
        "created_at").order("id").execute().data or []


def _history(page_id: str, entity: str, entity_id: str, operation: str, user: User, snapshot: dict) -> None:
    _client().table(HISTORY).insert({
        "image_id": page_id, "entity": entity, "entity_id": entity_id,
        "operation": operation, "changed_by": str(user.id), "snapshot": snapshot,
    }).execute()


def _polygon(points) -> list[list[int]]:
    return [[round(x), round(y)] for x, y in points]


@router.get("/documents/{document_id}")
def document_overview(document_id: str) -> list[dict]:
    """Resumo por imagem do livro: classificação, estado e número de marcas."""
    client = _client()
    images = client.table("images").select("id,digital_order,original_filename").eq(
        "document_id", document_id).order("digital_order").execute().data or []
    ids = [row["id"] for row in images]
    exams, counts = {}, {}
    for start in range(0, len(ids), 200):
        chunk = ids[start:start + 200]
        for row in client.table(EXAMINATIONS).select("image_id,layout,faces,conservation,status,authenticity").in_(
                "image_id", chunk).execute().data or []:
            exams[row["image_id"]] = row
        for row in client.table(MARKS).select("image_id").in_("image_id", chunk).is_("deleted_at", "null").execute().data or []:
            counts[row["image_id"]] = counts.get(row["image_id"], 0) + 1
    return [{
        "page_id": row["id"], "page_number": row.get("digital_order"), "filename": row.get("original_filename"),
        "examination": exams.get(row["id"]), "marks": counts.get(row["id"], 0),
    } for row in images]


@router.get("/pages/{page_id}")
def get_page_examination(page_id: str) -> dict:
    _image(page_id)
    return {"examination": _examination(page_id), "marks": _marks(page_id)}


@router.put("/pages/{page_id}")
def save_examination(page_id: str, payload: ExaminationIn, user: User = Depends(current_user)) -> dict:
    _image(page_id)
    current = _examination(page_id)
    values = payload.model_dump(exclude={"expected_revision"})
    if current is None:
        if payload.expected_revision is not None:
            raise HTTPException(409, "A Perícia desta página foi removida ou alterada. Recarregue antes de salvar.")
        try:
            row = _client().table(EXAMINATIONS).insert({
                "image_id": page_id, **values, "created_by": str(user.id), "updated_by": str(user.id),
            }).execute().data[0]
        except APIError as exc:
            if exc.code == "23505":
                raise HTTPException(409, "Outra pessoa iniciou a Perícia desta página. Recarregue antes de salvar.") from exc
            raise
        _history(page_id, "examination", page_id, "create", user, row)
        return row
    if payload.expected_revision != current["revision"]:
        raise HTTPException(409, "A Perícia desta página foi alterada por outra pessoa. Recarregue antes de salvar.")
    if all(current.get(key) == value for key, value in values.items()):
        return current
    # Qualquer mudança no exame exige nova validação.
    rows = _client().table(EXAMINATIONS).update({
        **values, "revision": current["revision"] + 1, "updated_by": str(user.id), "updated_at": _now(),
        "status": "draft", "validated_by": None, "validated_at": None,
    }).eq("image_id", page_id).eq("revision", current["revision"]).execute().data or []
    if not rows:
        raise HTTPException(409, "A Perícia desta página foi alterada por outra pessoa. Recarregue antes de salvar.")
    _history(page_id, "examination", page_id, "update", user, rows[0])
    return rows[0]


@router.post("/pages/{page_id}/validate")
def validate_examination(page_id: str, payload: RevisionIn, user: User = Depends(current_user)) -> dict:
    current = _examination(page_id)
    if current is None:
        raise HTTPException(422, "Salve a classificação da página antes de validar.")
    faces = current.get("faces") or []
    if current["layout"] == "unknown" or any(face.get("leaf_kind") == "unknown" for face in faces):
        raise HTTPException(422, "Classifique o que a imagem mostra e o tipo de cada folha antes de validar.")
    rows = _client().table(EXAMINATIONS).update({
        "status": "validated", "validated_by": str(user.id), "validated_at": _now(),
        "revision": current["revision"] + 1, "updated_by": str(user.id), "updated_at": _now(),
    }).eq("image_id", page_id).eq("revision", payload.expected_revision).execute().data or []
    if not rows:
        raise HTTPException(409, "A Perícia desta página foi alterada por outra pessoa. Recarregue antes de validar.")
    _history(page_id, "examination", page_id, "validate", user, rows[0])
    return rows[0]


@router.post("/pages/{page_id}/marks", status_code=201)
def create_mark(page_id: str, payload: MarkIn, user: User = Depends(current_user)) -> dict:
    _image(page_id)
    row = _client().table(MARKS).insert({
        "image_id": page_id, "kind": payload.kind, "severity": payload.severity,
        "affects_text": payload.affects_text, "polygon": _polygon(payload.polygon), "notes": payload.notes,
        "origin": "human", "created_by": str(user.id), "updated_by": str(user.id),
    }).execute().data[0]
    _history(page_id, "mark", row["id"], "create", user, row)
    return row


@router.patch("/marks/{mark_id}")
def update_mark(mark_id: UUID, payload: MarkPatch, user: User = Depends(current_user)) -> dict:
    current = _mark(mark_id)
    changes = payload.model_dump(exclude_unset=True, exclude_none=True)
    if "polygon" in changes:
        changes["polygon"] = _polygon(payload.polygon)
    if all(current.get(key) == value for key, value in changes.items()):
        return current
    rows = _client().table(MARKS).update({
        **changes, "updated_by": str(user.id), "updated_at": _now(),
    }).eq("id", str(mark_id)).eq("updated_at", current["updated_at"]).is_("deleted_at", "null").execute().data or []
    if not rows:
        raise HTTPException(409, "Esta marca foi alterada por outra pessoa. Recarregue antes de salvar.")
    _history(current["image_id"], "mark", str(mark_id), "update", user, rows[0])
    return rows[0]


@router.delete("/marks/{mark_id}", status_code=204)
def delete_mark(mark_id: UUID, user: User = Depends(current_user)) -> None:
    # Exclusão lógica: o histórico da Perícia preserva a marca.
    current = _mark(mark_id)
    rows = _client().table(MARKS).update({
        "deleted_at": _now(), "updated_by": str(user.id), "updated_at": _now(),
    }).eq("id", str(mark_id)).is_("deleted_at", "null").execute().data or []
    if rows:
        _history(current["image_id"], "mark", str(mark_id), "delete", user, rows[0])


@router.get("/pages/{page_id}/history")
def page_history(page_id: str, offset: int = Query(default=0, ge=0)) -> list[dict]:
    return _client().table(HISTORY).select("*").eq("image_id", page_id).order(
        "changed_at", desc=True).range(offset, offset + 99).execute().data or []
