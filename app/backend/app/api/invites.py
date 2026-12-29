"""USR-01 — cadastro somente com convite válido (migração 048).

A administração emite um convite para um e-mail; o código aparece uma única
vez na resposta e só o seu hash SHA-256 fica no banco. O cadastro público
reivindica o convite com um UPDATE condicional (uso único, não revogado, não
expirado, mesmo e-mail) e só depois cria a conta pelo Auth Admin. Se a criação
falhar, a reivindicação é desfeita para que a pessoa possa tentar de novo.
"""
from __future__ import annotations

import hashlib
import logging
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Annotated, NoReturn
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field, field_validator
from supabase_auth.errors import AuthApiError
from supabase_auth.types import User

from ..core.auth import current_user, require_workspace_admin
from ..core.supabase_client import get_supabase_client

TABLE = "workspace_invites"
logger = logging.getLogger(__name__)
admin_router = APIRouter(prefix="/api/admin/invites", tags=["admin"], dependencies=[Depends(require_workspace_admin)])
public_router = APIRouter(prefix="/api/auth", tags=["auth"])


def _hash(code: str) -> str:
    return hashlib.sha256(code.strip().upper().encode()).hexdigest()


def _new_code() -> str:
    # 12 caracteres sem ambiguidades visuais (sem 0/O, 1/I/L), agrupados para ditar.
    alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    raw = "".join(secrets.choice(alphabet) for _ in range(12))
    return f"{raw[:4]}-{raw[4:8]}-{raw[8:]}"


def _missing_table(exc: APIError) -> NoReturn:
    if exc.code in {"PGRST205", "42P01"}:
        raise HTTPException(503, "Os convites aguardam a aplicação da migração 048.") from exc
    raise exc


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _status(row: dict) -> str:
    if row.get("used_at"):
        return "used"
    if row.get("revoked_at"):
        return "revoked"
    expires = datetime.fromisoformat(str(row["expires_at"]).replace("Z", "+00:00"))
    return "expired" if expires <= _now() else "pending"


def _wire(row: dict) -> dict:
    return {"id": row["id"], "email": row["email"], "createdAt": row["created_at"],
            "expiresAt": row["expires_at"], "usedAt": row.get("used_at"), "status": _status(row)}


class InviteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=254)
    days: int = Field(default=14, ge=1, le=90)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        value = value.strip().lower()
        local, _, domain = value.partition("@")
        if not local or "." not in domain or " " in value:
            raise ValueError("E-mail inválido.")
        return value


@admin_router.post("", status_code=201)
def create_invite(payload: InviteIn, request: Request, response: Response,
                  user: Annotated[User, Depends(current_user)]) -> dict:
    response.headers["Cache-Control"] = "no-store"
    code = _new_code()
    row = {"email": payload.email, "code_hash": _hash(code), "created_by": str(user.id),
           "expires_at": (_now() + timedelta(days=payload.days)).isoformat()}
    try:
        saved = get_supabase_client().table(TABLE).insert(row).execute().data or []
    except APIError as exc:
        _missing_table(exc)
    invite = _wire(saved[0])
    origin = request.headers.get("origin") or str(request.base_url).rstrip("/")
    # O código só existe nesta resposta; quem cria o convite deve enviá-lo à pessoa.
    return {**invite, "code": code, "link": f"{origin}/cadastro?convite={code}"}


@admin_router.get("")
def list_invites(response: Response) -> list[dict]:
    response.headers["Cache-Control"] = "no-store"
    try:
        rows = get_supabase_client().table(TABLE).select(
            "id,email,created_at,expires_at,used_at,revoked_at").order("created_at", desc=True).limit(100).execute().data or []
    except APIError as exc:
        _missing_table(exc)
    return [_wire(row) for row in rows]


@admin_router.post("/{invite_id}/revoke")
def revoke_invite(invite_id: UUID) -> dict:
    try:
        rows = get_supabase_client().table(TABLE).update({"revoked_at": _now().isoformat()}).eq(
            "id", str(invite_id)).is_("used_at", "null").is_("revoked_at", "null").execute().data or []
    except APIError as exc:
        _missing_table(exc)
    if not rows:
        raise HTTPException(409, "Este convite já foi usado, revogado ou não existe.")
    return _wire(rows[0])


class RegistrationIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(min_length=6, max_length=40)
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=8, max_length=128)
    displayName: str = Field(min_length=1, max_length=80)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        return value.strip().lower()

    @field_validator("displayName")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = " ".join(value.split())
        if not value:
            raise ValueError("Digite o nome pelo qual você quer ser chamado.")
        return value


# Limite simples contra adivinhação de códigos: 10 tentativas por IP a cada 15 min.
_ATTEMPTS: dict[str, list[float]] = {}
_ATTEMPTS_LOCK = threading.Lock()
WINDOW_SECONDS = 15 * 60
MAX_ATTEMPTS = 10


def _throttle(request: Request) -> None:
    key = request.client.host if request.client else "unknown"
    now = time.monotonic()
    with _ATTEMPTS_LOCK:
        recent = [t for t in _ATTEMPTS.get(key, []) if now - t < WINDOW_SECONDS]
        if len(recent) >= MAX_ATTEMPTS:
            raise HTTPException(429, "Muitas tentativas. Aguarde alguns minutos e tente de novo.")
        recent.append(now)
        _ATTEMPTS[key] = recent


INVALID = "Convite inválido, expirado ou já usado, ou e-mail diferente do convidado."


@public_router.post("/register", status_code=201)
def register(payload: RegistrationIn, request: Request, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    _throttle(request)
    client = get_supabase_client()
    now = _now().isoformat()
    try:
        claimed = client.table(TABLE).update({"used_at": now}).eq("code_hash", _hash(payload.code)).eq(
            "email", payload.email).is_("used_at", "null").is_("revoked_at", "null").gt(
            "expires_at", now).execute().data or []
    except APIError as exc:
        _missing_table(exc)
    if not claimed:
        raise HTTPException(403, INVALID)
    invite_id = claimed[0]["id"]
    try:
        created = client.auth.admin.create_user({
            "email": payload.email, "password": payload.password,
            # O código chegou ao e-mail convidado: ele comprova o endereço.
            "email_confirm": True,
            "user_metadata": {"display_name": payload.displayName},
        }).user
    except AuthApiError as exc:
        client.table(TABLE).update({"used_at": None}).eq("id", invite_id).execute()
        # Só status e mensagem do Auth: nunca a senha nem o código.
        logger.warning("Cadastro por convite recusado pelo Auth (%s): %s", exc.status, exc)
        message = str(exc).lower()
        if exc.status == 422 and ("already" in message or "registered" in message or "exists" in message):
            raise HTTPException(409, "Já existe uma conta com este e-mail. Use «Entrar».") from exc
        if exc.status == 422 and "password" in message:
            raise HTTPException(422, "Escolha uma senha mais forte.") from exc
        raise HTTPException(502, "Não foi possível criar a conta agora. O convite continua válido; tente de novo.") from exc
    client.table(TABLE).update({"used_by": str(created.id)}).eq("id", invite_id).execute()
    return {"email": payload.email}
