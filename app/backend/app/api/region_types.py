from __future__ import annotations

import re
import unicodedata

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ..core.pericia import LEGACY_PHYSICAL_REGION_TYPES
from ..core.supabase_client import get_supabase_client

router = APIRouter(prefix="/api/region-types", tags=["region-types"])

FIELDS = "code,label_pt,has_text,transcribe,relation,phase,active"


def _client():
    return get_supabase_client()


def _slug(label: str) -> str:
    text = unicodedata.normalize("NFKD", label)
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")
    return text[:60]


@router.get("")
def list_region_types() -> list[dict]:
    """Categorias de área ativas — inclui as criadas pelo usuário."""
    return (_client().table("region_types").select(FIELDS)
            .eq("active", True).order("code").execute().data or [])


class RegionTypeIn(BaseModel):
    label: str


@router.post("")
def create_region_type(payload: RegionTypeIn) -> dict:
    """Cria uma categoria de componente documental (ex.: «Testemunha»).

    O código é derivado do rótulo; se já existir, devolve a categoria
    existente em vez de duplicar.
    """
    label = payload.label.strip()
    if not label:
        raise HTTPException(status_code=422, detail="Nome da categoria é obrigatório.")
    base = _slug(label)
    if not base:
        raise HTTPException(status_code=422, detail="Nome inválido para categoria.")
    if base in LEGACY_PHYSICAL_REGION_TYPES:
        raise HTTPException(status_code=422, detail="Características físicas são marcadas na Perícia, não como área.")

    client = _client()
    codes=[base]+[f"{base}_{suffix}" for suffix in range(2,100)]
    existing_by_code={row["code"]:row for row in client.table("region_types").select(FIELDS).in_("code",codes).execute().data or []}
    for code in codes:
        existing = existing_by_code.get(code)
        if existing is None:
            break
        if existing.get("label_pt", "").lower() == label.lower():
            return existing
    else:
        raise HTTPException(status_code=409, detail="Não foi possível gerar um código único.")

    row = {
        "code": code,
        "label_pt": label,
        "has_text": True,
        "transcribe": True,
        "relation": "componente documental",
        "phase": 1,
        "active": True,
    }
    rows = client.table("region_types").insert(row).execute().data or []
    if not rows:
        raise HTTPException(status_code=502, detail="Supabase não retornou a categoria.")
    return rows[0]
