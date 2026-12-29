"""Perfil do colaborador (migração 051).

Privacidade: o próprio titular vê tudo (incluindo e-mail, localidade e
preferências). Outros colaboradores só recebem o cartão público — nome,
@identificador, foto e função — e as contribuições no livro consultado.
Nunca devolver e-mail, localidade ou preferências de outra conta.
"""
from __future__ import annotations

import base64
import io
import re
import secrets
import threading
import time
import unicodedata
from datetime import datetime, timezone
from typing import Annotated, Any, NoReturn
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from PIL import Image, ImageOps, UnidentifiedImageError
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field, field_validator
from supabase_auth.errors import AuthApiError
from supabase_auth.types import User

from ..core.auth import current_user, is_workspace_admin, workspace_level
from ..core.supabase_client import get_supabase_client
from .contributions import personal_stats
from .pages import _select_in

router = APIRouter(prefix="/api/profile", tags=["profile"])
public_router = APIRouter(prefix="/api/profiles", tags=["profile"])
Account = Annotated[User, Depends(current_user)]
TABLE = "workspace_profiles"
AVATAR_SIZE = 500
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
HANDLE_RE = re.compile(r"^[a-z0-9][a-z0-9._]{1,28}[a-z0-9]$")
LEVEL_NAMES = {"videira": "Videira", "cacho": "Cacho", "vinho": "Vinho"}
PUBLIC_FIELDS = "user_id,handle,display_name,bio,avatar_updated_at"


def _missing(exc: APIError) -> NoReturn:
    if exc.code in {"PGRST205", "42P01"}:
        raise HTTPException(503, "O perfil aguarda a aplicação da migração 051.") from exc
    raise exc


def role_label(user: User) -> str:
    return "Administração" if is_workspace_admin(user) else f"Colaborador(a) · {LEVEL_NAMES[workspace_level(user)]}"


def metadata_name(user: User) -> str:
    value = (getattr(user, "user_metadata", None) or {}).get("display_name")
    return " ".join(value.split())[:80] if isinstance(value, str) and value.strip() else "Colaborador(a)"


def slug(text: str) -> str:
    folded = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    cleaned = re.sub(r"[^a-z0-9]+", ".", folded).strip(".")
    cleaned = re.sub(r"\.{2,}", ".", cleaned)[:24].strip(".")
    return cleaned if len(cleaned) >= 3 else f"colab.{cleaned}".strip(".")


def avatar_url(row: dict | None) -> str | None:
    if not row or not row.get("avatar_updated_at"):
        return None
    version = int(datetime.fromisoformat(str(row["avatar_updated_at"]).replace("Z", "+00:00")).timestamp())
    return f"/api/profiles/{row['user_id']}/avatar?v={version}"


def _rows(user_ids: list[str], fields: str = PUBLIC_FIELDS) -> dict[str, dict]:
    try:
        return {row["user_id"]: row for row in _select_in("workspace_profiles_expanded", "user_id", user_ids, fields)}
    except APIError as exc:
        _missing(exc)


def ensure_profile(user: User) -> dict:
    """Cria o perfil na primeira visita. O @identificador nasce do nome, nunca do e-mail."""
    client = get_supabase_client()
    try:
        found = client.table("workspace_profiles_expanded").select("*").eq("user_id", str(user.id)).limit(1).execute().data
    except APIError as exc:
        _missing(exc)
    if found:
        return found[0]
    name = metadata_name(user)
    base = slug(name)
    for attempt in range(6):
        handle = base if attempt == 0 else f"{base[:24]}{secrets_suffix()}"
        try:
            return client.table(TABLE).insert({
                "user_id": str(user.id), "handle": handle, "display_name": name,
            }).execute().data[0]
        except APIError as exc:
            if exc.code != "23505":  # identificador já em uso: tenta outro
                _missing(exc)
            again = client.table("workspace_profiles_expanded").select("*").eq("user_id", str(user.id)).limit(1).execute().data
            if again:  # corrida com outra aba: o perfil já existe
                return again[0]
    raise HTTPException(409, "Não foi possível escolher um identificador livre. Tente novamente.")


def secrets_suffix() -> str:
    return f".{secrets.randbelow(9000) + 1000}"


def level_progress(user: User, confirmed: int) -> dict:
    level = workspace_level(user)
    current = {"id": level, "name": LEVEL_NAMES[level]}
    return {"current": current, "next": None, "confirmedLines": confirmed, "target": None, "remaining": 0}


def own_view(user: User, row: dict) -> dict:
    try:
        stats = personal_stats(str(user.id))
    except Exception:
        stats = None
    confirmed = int((stats or {}).get("confirmedLines") or 0)
    return {
        "userId": str(user.id),
        "handle": row["handle"], "displayName": row["display_name"], "bio": row.get("bio") or "",
        "location": row.get("location") or "", "email": user.email,
        "avatarUrl": avatar_url(row), "role": role_label(user), "admin": is_workspace_admin(user),
        "memberSince": str(getattr(user, "created_at", "") or "") or None,
        "preferences": {"notifyProgress": bool(row.get("notify_progress", True))},
        "progress": level_progress(user, confirmed), "stats": stats,
    }


@router.get("")
def get_profile(user: Account, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return own_view(user, ensure_profile(user))


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    displayName: str | None = Field(default=None, max_length=80)
    handle: str | None = Field(default=None, max_length=30)
    bio: str | None = Field(default=None, max_length=500)
    location: str | None = Field(default=None, max_length=120)
    notifyProgress: bool | None = None

    @field_validator("displayName")
    @classmethod
    def name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = " ".join(value.split())
        if not value:
            raise ValueError("Digite o nome pelo qual você quer ser chamado.")
        return value

    @field_validator("handle")
    @classmethod
    def valid_handle(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip().lstrip("@").lower()
        if not HANDLE_RE.match(value):
            raise ValueError("Use de 3 a 30 letras minúsculas, números, ponto ou _, sem começar ou terminar com símbolo.")
        return value

    @field_validator("bio", "location")
    @classmethod
    def trimmed(cls, value: str | None) -> str | None:
        return None if value is None else value.strip()


@router.patch("")
def update_profile(payload: ProfileUpdate, user: Account, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    ensure_profile(user)
    changes = {column: value for column, value in (
        ("display_name", payload.displayName), ("handle", payload.handle), ("bio", payload.bio),
        ("location", payload.location), ("notify_progress", payload.notifyProgress)) if value is not None}
    client = get_supabase_client()
    if changes:
        changes["updated_at"] = datetime.now(timezone.utc).isoformat()
        try:
            client.table(TABLE).update(changes).eq("user_id", str(user.id)).execute()
        except APIError as exc:
            if exc.code == "23505":
                raise HTTPException(409, "Este identificador já está em uso. Escolha outro.") from exc
            _missing(exc)
    if payload.displayName is not None:
        # Mantém o nome do tutorial e das saudações igual ao do perfil.
        try:
            client.auth.admin.update_user_by_id(str(user.id), {"user_metadata": {"display_name": payload.displayName}})
        except AuthApiError:
            pass
    row = client.table("workspace_profiles_expanded").select("*").eq("user_id", str(user.id)).limit(1).execute().data[0]
    return own_view(user, row)


def normalized_avatar(data: bytes) -> bytes:
    """Recorte central quadrado, 500 × 500 px, WebP sem metadados."""
    if not data:
        raise HTTPException(422, "Envie uma imagem.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "A imagem é grande demais (máximo de 5 MB).")
    try:
        with Image.open(io.BytesIO(data)) as source:
            if source.format not in {"JPEG", "PNG", "WEBP"}:
                raise HTTPException(415, "Use uma imagem JPG, PNG ou WebP.")
            if source.width * source.height > 40_000_000:
                raise HTTPException(413, "A imagem tem resolução grande demais.")
            image = ImageOps.exif_transpose(source).convert("RGB")
    except UnidentifiedImageError as exc:
        raise HTTPException(415, "Não foi possível ler esta imagem. Use JPG, PNG ou WebP.") from exc
    side = min(image.size)
    left, top = (image.width - side) // 2, (image.height - side) // 2
    square = image.crop((left, top, left + side, top + side)).resize((AVATAR_SIZE, AVATAR_SIZE), Image.LANCZOS)
    output = io.BytesIO()
    square.save(output, "WEBP", quality=85, method=4)  # sem exif=…: metadados descartados
    return output.getvalue()


@router.put("/avatar")
async def upload_avatar(request: Request, user: Account) -> dict:
    data = await request.body()
    webp = normalized_avatar(data)
    ensure_profile(user)
    get_supabase_client().table(TABLE).update({
        "avatar_webp": base64.b64encode(webp).decode(), "avatar_updated_at": datetime.now(timezone.utc).isoformat(),
    }).eq("user_id", str(user.id)).execute()
    row = get_supabase_client().table(TABLE).select("*").eq("user_id", str(user.id)).limit(1).execute().data[0]
    return own_view(user, row)


@router.delete("/avatar")
def remove_avatar(user: Account) -> dict:
    ensure_profile(user)
    get_supabase_client().table(TABLE).update({"avatar_webp": None, "avatar_updated_at": None}).eq(
        "user_id", str(user.id)).execute()
    row = get_supabase_client().table(TABLE).select("*").eq("user_id", str(user.id)).limit(1).execute().data[0]
    return own_view(user, row)


@public_router.get("/{user_id}/avatar")
def get_avatar(user_id: UUID, user: Account) -> Response:
    """Foto do próprio perfil ou de um perfil compartilhado no espaço autenticado."""
    client = get_supabase_client()
    uid = str(user_id)
    try:
        rows = client.table(TABLE).select("avatar_webp,researcher_visibility").eq("user_id", uid).limit(1).execute().data
    except APIError as exc:
        if exc.code not in {"42703", "PGRST204"}:
            _missing(exc)
        rows = client.table(TABLE).select("avatar_webp").eq("user_id", uid).limit(1).execute().data
    if (not rows or not rows[0].get("avatar_webp")
            or (uid != str(user.id) and rows[0].get("researcher_visibility") == "private")):
        raise HTTPException(404, "Sem foto de perfil.")
    return Response(base64.b64decode(rows[0]["avatar_webp"]), media_type="image/webp",
                    headers={"Cache-Control": "private, no-store"})


# Função (nível/administração) de cada conta, lida do Auth no servidor.
_ROLE_CACHE: dict[str, tuple[float, str, str, str]] = {}
_ROLE_LOCK = threading.Lock()
ROLE_TTL = 300


def _account_card(user_id: str) -> tuple[str, str]:
    """(função, nome do Auth) de outra conta. Nunca devolve o e-mail."""
    role, name, _ = _account_identity(user_id)
    return role, name


def _account_identity(user_id: str) -> tuple[str, str, str]:
    now = time.monotonic()
    with _ROLE_LOCK:
        cached = _ROLE_CACHE.get(user_id)
        if cached and now - cached[0] < ROLE_TTL:
            return cached[1], cached[2], cached[3]
    try:
        account = get_supabase_client().auth.admin.get_user_by_id(user_id).user
    except AuthApiError:
        account = None
    value = (role_label(account), metadata_name(account), workspace_level(account)) if account else (
        "Colaborador(a)", "Colaborador(a)", "videira")
    with _ROLE_LOCK:
        _ROLE_CACHE[user_id] = (now, *value)
    return value


def _count_by_user(table: str, page_ids: list[str]) -> dict[str, int]:
    counts: dict[str, int] = {}
    if not page_ids:
        return counts
    rows = _select_in(table, "page_id", page_ids, "id,user_id", paginate=True)
    for row in rows:
        if row.get("user_id"):
            counts[row["user_id"]] = counts.get(row["user_id"], 0) + 1
    return counts


@public_router.get("/books/{document_id}/contributors")
def book_contributors(document_id: UUID, user: Account, response: Response) -> list[dict[str, Any]]:
    """Quem já trabalhou neste livro: cartão público + contribuições gravadas no livro.

    Uma contribuição = um salvamento (alterações, decisões de revisão) ou uma
    validação de linha numa página do livro. Visitas não contam.
    """
    from .workspace import _ensure_visible_document

    response.headers["Cache-Control"] = "no-store"
    _ensure_visible_document(str(document_id), user)
    pages = [row["id"] for row in get_supabase_client().table("images").select("id").eq(
        "document_id", str(document_id)).limit(5000).execute().data or []]
    counts = _count_by_user("workspace_changes", pages)
    for uid, value in _count_by_user("line_validation_events", pages).items():
        counts[uid] = counts.get(uid, 0) + value
    if not counts:
        return []
    try:
        profiles = _rows(list(counts), PUBLIC_FIELDS + ",researcher_visibility,researcher_show_contributions")
    except APIError as exc:
        if exc.code not in {"42703", "PGRST204"}:
            raise
        profiles = _rows(list(counts))
    result = []
    for uid, total in counts.items():
        role, auth_name = _account_card(uid)
        profile = profiles.get(uid)
        is_you = uid == str(user.id)
        visible = bool(profile and profile.get("researcher_visibility", "public") == "public")
        share_total = is_you or bool(visible and profile.get("researcher_show_contributions", True))
        result.append({
            "userId": uid,
            "displayName": profile["display_name"] if profile else auth_name,
            "handle": profile["handle"] if visible or (profile and is_you) else None,
            "avatarUrl": avatar_url(profile) if visible or is_you else None,
            "role": role,
            "contributions": total if share_total else None,
            "isYou": is_you,
            "profileVisible": visible,
        })
    return sorted(result, key=lambda card: (card["contributions"] is None, -(card["contributions"] or 0), card["displayName"].casefold()))
