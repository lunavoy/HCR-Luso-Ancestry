from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict
from postgrest.exceptions import APIError
from supabase_auth.errors import AuthApiError
from supabase_auth.types import User

from ..core.auth import contributions_paused, current_user, is_workspace_admin, workspace_level
from ..core.supabase_client import get_supabase_client

router = APIRouter(prefix="/api/account", tags=["account"])
Account = Annotated[User, Depends(current_user)]
TABLE = "account_tutorial_completions"
BOOK_KEY = "workspace_book_id"
NAME_DISPLAY_KEY = "genealogy_name_display"


def participating_book(user: User) -> str | None:
    value = (user.app_metadata or {}).get(BOOK_KEY)
    return value if isinstance(value, str) and value else None


def tutorial_unavailable(exc: APIError) -> None:
    if exc.code in {"PGRST205", "42P01"}:
        raise HTTPException(503, "O tutorial aguarda a ativação da migração 045.") from exc
    raise exc


@router.get("")
def get_account(user: Account, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    admin = is_workspace_admin(user)
    completed = False
    if not admin:
        try:
            completed = bool(get_supabase_client().table(TABLE).select("user_id")
                             .eq("user_id", str(user.id)).execute().data)
        except APIError as exc:
            tutorial_unavailable(exc)
    return {
        "level": workspace_level(user), "admin": admin, "tutorialCompleted": completed,
        "contributionsPaused": not admin and contributions_paused(user),
        "bookId": participating_book(user),
        "nameDisplay": "standard" if (getattr(user, "user_metadata", None) or {}).get(NAME_DISPLAY_KEY) == "standard" else "historical",
        **identity(user),
    }


def identity(user: User) -> dict:
    """Nome e foto do próprio perfil para o cabeçalho (sem criar o perfil)."""
    from .profiles import avatar_url, metadata_name
    try:
        rows = get_supabase_client().table("workspace_profiles").select(
            "user_id,display_name,avatar_updated_at").eq("user_id", str(user.id)).limit(1).execute().data or []
    except APIError:
        rows = []  # migração 051 ainda não aplicada: usa o nome do cadastro
    row = rows[0] if rows else None
    return {"displayName": row["display_name"] if row else metadata_name(user), "avatarUrl": avatar_url(row)}


class BookChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    documentId: UUID | None = None


class NameDisplayChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    nameDisplay: Literal["historical", "standard"]


@router.put("/name-display")
def choose_name_display(payload: NameDisplayChoice, user: Account, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    try:
        get_supabase_client().auth.admin.update_user_by_id(str(user.id), {
            "user_metadata": {NAME_DISPLAY_KEY: payload.nameDisplay},
        })
    except AuthApiError as exc:
        raise HTTPException(503, "Não foi possível guardar a preferência de nomes.") from exc
    return {"nameDisplay": payload.nameDisplay}


@router.put("/book")
def choose_book(payload: BookChoice, user: Account, response: Response) -> dict:
    """Livro em que a pessoa escolheu participar. Só orienta a próxima tarefa
    sugerida; não reserva o livro nem restringe o acesso aos outros."""
    response.headers["Cache-Control"] = "no-store"
    client = get_supabase_client()
    book_id = str(payload.documentId) if payload.documentId else None
    if book_id:
        found = client.table("images").select("id").eq("document_id", book_id).limit(1).execute().data
        if not found:
            raise HTTPException(404, "Livro não encontrado ou ainda sem páginas.")
    try:
        client.auth.admin.update_user_by_id(str(user.id), {"app_metadata": {BOOK_KEY: book_id}})
    except AuthApiError as exc:
        raise HTTPException(503, "Não foi possível guardar o livro escolhido. Tente novamente.") from exc
    return {"bookId": book_id}


@router.put("/tutorial", status_code=204)
def complete_tutorial(user: Account) -> Response:
    if not is_workspace_admin(user):
        try:
            get_supabase_client().table(TABLE).upsert(
                {"user_id": str(user.id)}, on_conflict="user_id", ignore_duplicates=True,
            ).execute()
        except APIError as exc:
            tutorial_unavailable(exc)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
