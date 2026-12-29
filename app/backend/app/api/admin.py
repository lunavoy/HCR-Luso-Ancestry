from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field
from supabase_auth.errors import AuthApiError
from supabase_auth.types import User

from ..core.auth import WorkspaceLevel, contributions_paused, current_user, is_workspace_admin, require_workspace_admin, workspace_level
from ..core.supabase_client import get_supabase_client

router = APIRouter(
    prefix="/api/admin", tags=["admin"], dependencies=[Depends(require_workspace_admin)],
)
PAGE_SIZE = 50


def display_name(user: User) -> str | None:
    metadata = getattr(user, "user_metadata", None) or {}
    for key in ("display_name", "full_name", "name"):
        value = metadata.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()[:160]
    return None


def is_active(user: User) -> bool:
    """USR-02: conta desativada = banida no Supabase Auth (não inicia sessão)."""
    banned = getattr(user, "banned_until", None)
    if not banned:
        return True
    until = banned if isinstance(banned, datetime) else datetime.fromisoformat(str(banned).replace("Z", "+00:00"))
    return until <= datetime.now(timezone.utc)


def serialize_user(user: User, count: int) -> dict:
    return {
        "active": is_active(user),
        "id": user.id, "email": user.email,
        "displayName": display_name(user),
        "role": "admin" if is_workspace_admin(user) else "contributor",
        "level": workspace_level(user),
        "contributionsPaused": contributions_paused(user),
        "changeCount": count,
    }


def change_counts(user_ids: list[str]) -> dict[str, int]:
    if not user_ids:
        return {}
    rows = get_supabase_client().rpc(
        "workspace_change_counts", {"account_ids": user_ids},
    ).execute().data or []
    return {row["user_id"]: row["change_count"] for row in rows}


@router.get("/users")
def list_users(response: Response, page: int = Query(1, ge=1), q: str = Query("", max_length=160)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    admin = get_supabase_client().auth.admin
    query = q.strip().casefold()
    if query:
        skip = (page - 1) * PAGE_SIZE
        users = []
        source_page = 1
        while len(users) <= PAGE_SIZE:
            batch = admin.list_users(page=source_page, per_page=PAGE_SIZE)
            for user in batch:
                if not any(query in value.casefold() for value in (display_name(user) or "", user.email or "", str(user.id))):
                    continue
                if skip:
                    skip -= 1
                else:
                    users.append(user)
            if len(batch) < PAGE_SIZE:
                break
            source_page += 1
        has_next = len(users) > PAGE_SIZE
        users = users[:PAGE_SIZE]
    else:
        users = admin.list_users(page=page, per_page=PAGE_SIZE)
        has_next = len(users) == PAGE_SIZE
    counts = change_counts([str(user.id) for user in users])
    return {
        "users": [serialize_user(user, counts.get(str(user.id), 0)) for user in users],
        "hasNext": has_next,
    }


class LevelAccess(BaseModel):
    model_config = ConfigDict(extra="forbid")
    level: WorkspaceLevel


@router.patch("/users/{user_id}/level")
def update_level(user_id: UUID, input: LevelAccess) -> dict:
    admin = get_supabase_client().auth.admin
    try:
        target = admin.get_user_by_id(str(user_id)).user
        if not target:
            raise HTTPException(404, "Conta não encontrada.")
        updated = admin.update_user_by_id(str(user_id), {
            "app_metadata": {"workspace_level": input.level},
        }).user
    except AuthApiError as exc:
        if exc.status == 404:
            raise HTTPException(404, "Conta não encontrada.") from exc
        raise
    return serialize_user(updated, change_counts([str(user_id)]).get(str(user_id), 0))


class ContributionAccess(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    paused: bool


def require_wine_admin(user: User) -> None:
    if workspace_level(user) != "vinho":
        raise HTTPException(403, "Esta operação exige acesso de administrador no nível Vinho.")


@router.patch("/users/{user_id}/contributions")
def set_contribution_access(user_id: UUID, payload: ContributionAccess, user: User = Depends(current_user)) -> dict:
    require_wine_admin(user)
    admin = get_supabase_client().auth.admin
    try:
        target = admin.get_user_by_id(str(user_id)).user
        if not target:
            raise HTTPException(404, "Conta não encontrada.")
        if is_workspace_admin(target):
            raise HTTPException(409, "A pausa de contribuições se aplica a contas de colaboradores.")
        updated = admin.update_user_by_id(str(user_id), {
            "app_metadata": {"workspace_contributions_paused": payload.paused},
        }).user
    except AuthApiError as exc:
        if exc.status == 404:
            raise HTTPException(404, "Conta não encontrada.") from exc
        raise
    return serialize_user(updated, change_counts([str(user_id)]).get(str(user_id), 0))


class AccountActive(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    active: bool


# ~100 anos: o Supabase Auth não tem bloqueio permanente; «none» remove o bloqueio.
DEACTIVATED = "876000h"


@router.patch("/users/{user_id}/active")
def set_account_active(user_id: UUID, payload: AccountActive, user: User = Depends(current_user)) -> dict:
    """USR-02: desativa/reativa um colaborador. Desativado não consegue iniciar sessão
    e os tokens já emitidos deixam de valer, porque cada pedido revalida a conta."""
    if str(user_id) == str(user.id):
        raise HTTPException(409, "Você não pode desativar a sua própria conta.")
    admin = get_supabase_client().auth.admin
    try:
        target = admin.get_user_by_id(str(user_id)).user
        if not target:
            raise HTTPException(404, "Conta não encontrada.")
        if is_workspace_admin(target):
            raise HTTPException(409, "Contas de administração não são desativadas por aqui.")
        updated = admin.update_user_by_id(str(user_id), {
            "ban_duration": "none" if payload.active else DEACTIVATED,
        }).user
    except AuthApiError as exc:
        if exc.status == 404:
            raise HTTPException(404, "Conta não encontrada.") from exc
        raise
    return serialize_user(updated, change_counts([str(user_id)]).get(str(user_id), 0))


@router.get("/users/{user_id}/changes")
def list_changes(user_id: UUID, response: Response, page: int = Query(1, ge=1)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    start = (page - 1) * PAGE_SIZE
    client = get_supabase_client()
    result = client.table("workspace_changes").select(
        "id,page_id,created_at,changes", count="exact",
    ).eq("user_id", str(user_id)).order("id", desc=True).range(
        start, start + PAGE_SIZE - 1,
    ).execute()
    entries = result.data or []
    reviews = []
    try:
        quality = client.rpc("workspace_line_review_quality", {"p_contributor": str(user_id)}).execute().data
        if entries:
            query = client.table("admin_line_reviews").select(
                "change_id,line_id,reviewed_text,submitted_text,reviewed_at",
            ).eq("contributor_id", str(user_id)).in_("change_id", [entry["id"] for entry in entries]).order("transcription_id")
            offset = 0
            while True:
                batch = query.range(offset, offset + PAGE_SIZE - 1).execute().data
                reviews.extend(batch)
                if len(batch) < PAGE_SIZE:
                    break
                offset += PAGE_SIZE
    except APIError as exc:
        if exc.code not in {"PGRST202", "PGRST205", "42P01"}:
            raise
        quality = None
    return {"entries": entries, "reviews": reviews, "quality": quality, "hasNext": start + PAGE_SIZE < (result.count or 0)}


class LineReview(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=1, max_length=10000)


@router.put("/users/{user_id}/changes/{change_id}/lines/{line_id}/review", status_code=204)
def review_line(user_id: UUID, change_id: int, line_id: UUID, payload: LineReview, user: User = Depends(current_user)):
    require_wine_admin(user)
    try:
        get_supabase_client().rpc("review_workspace_line", {
            "p_contributor": str(user_id), "p_reviewer": str(user.id), "p_change": change_id,
            "p_line": str(line_id), "p_text": payload.text,
        }).execute()
    except APIError as exc:
        if exc.code in {"PT404", "PT409", "PT422"}:
            raise HTTPException(int(exc.code[2:]), exc.message) from exc
        if exc.code == "23505":
            raise HTTPException(409, "A linha foi alterada durante a revisão. Atualize o histórico.") from exc
        if exc.code == "PGRST202":
            raise HTTPException(503, "A revisão administrativa aguarda a migração 046.") from exc
        raise
    return Response(status_code=204)
