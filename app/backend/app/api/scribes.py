from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Depends
from ..core.auth import current_user
from uuid import UUID, uuid5
from pydantic import BaseModel

from ..core.supabase_client import get_supabase_client

router = APIRouter(prefix="/api/scribes", tags=["scribes"])

FIELDS = "id,name,aliases,notes,active_from,active_to,person_id,created_at,updated_at"


def _client():
    return get_supabase_client()


@router.get("")
def list_scribes(q: str | None = None) -> list[dict]:
    """Lista escribas com o número de documentos atribuídos."""
    query = _client().table("scribes_expanded").select(FIELDS).order("name")
    if q:
        safe = q.replace('{', '').replace('}', '').replace(',', '').replace('"', '').replace('%', '').replace('_', '')
        query = query.or_(f"name.ilike.*{q}*,aliases.cs.{{{safe}}}")
    rows = query.execute().data or []
    docs = _client().table("documents").select("id,scribe_id").not_.is_("scribe_id", "null").execute().data or []
    counts: dict[str, int] = {}
    for doc in docs:
        counts[doc["scribe_id"]] = counts.get(doc["scribe_id"], 0) + 1
    return [{**row, "document_count": counts.get(row["id"], 0)} for row in rows]


@router.get("/{scribe_id}/activity")
def scribe_activity(scribe_id: str) -> dict:
    """Assentos associados à identidade do padre, com o referido em cada ato."""
    client = _client()
    rows = client.table("scribes_expanded").select(FIELDS).eq("id", scribe_id).execute().data or []
    if not rows:
        raise HTTPException(status_code=404, detail="Escriba não encontrado.")
    scribe = rows[0]
    found: dict[str, dict] = {}
    if scribe.get("person_id"):
        mentions = client.table("record_persons").select("record_id").eq(
            "person_id", scribe["person_id"]).eq("role", "scribe").execute().data or []
        for mention in mentions:
            found[mention["record_id"]] = {}
    assigned = client.table("records").select("id").eq("scribe_id", scribe_id).execute().data or []
    for record in assigned:
        found[record["id"]] = {}
    ids = list(found)
    records = []
    participants = {}
    for offset in range(0, len(ids), 100):
        records.extend(client.table("records").select("id,record_type").in_(
            "id", ids[offset:offset + 100]).execute().data or [])
        for person in client.table("record_persons").select("record_id,person_id,name,role").in_("record_id", ids[offset:offset + 100]).in_("role", ["referred", "spouse_a", "spouse_b"]).execute().data or []:
            participants.setdefault(person["record_id"], []).append(person)
    counts = {"baptism": 0, "marriage": 0, "death": 0}
    for record in records:
        record["participants"] = participants.get(record["id"], [])
        kind = record.get("record_type")
        if kind in counts:
            counts[kind] += 1
    return {"scribe": scribe, "counts": {**counts, "total": len(records)}, "records": records}


@router.post("/{scribe_id}/person")
def scribe_person(scribe_id: UUID, user=Depends(current_user)):
    client = _client()
    rows = client.table("scribes").select("id,name,person_id").eq("id", str(scribe_id)).execute().data
    if not rows:
        raise HTTPException(404, "Escriba não encontrado.")
    row = rows[0]
    pid = row.get("person_id") or str(uuid5(scribe_id, "scribe-person"))
    if not row.get("person_id"):
        client.table("persons").upsert({"id": pid, "name": row["name"]}, on_conflict="id", ignore_duplicates=True).execute()
        client.table("scribes").update({"person_id": pid}).eq("id", str(scribe_id)).is_("person_id", "null").execute()
    return {"person_id": pid}


class ScribeIn(BaseModel):
    name: str
    aliases: list[str] | None = None
    notes: str | None = None
    active_from: str | None = None
    active_to: str | None = None
    person_id: str | None = None


def _payload(data: dict, partial: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key in ("name", "aliases", "notes", "active_from", "active_to", "person_id"):
        if key in data and (not partial or data[key] is not None or
                            key in ("aliases", "notes", "active_from", "active_to")):
            value = data[key]
            if isinstance(value, str):
                value = value.strip() or None
            out[key] = value
    if "aliases" in out and out["aliases"] is None:
        out["aliases"] = []
    if not partial and "aliases" not in out:
        out["aliases"] = []
    return out


@router.post("")
def create_scribe(payload: ScribeIn) -> dict:
    if not payload.name.strip():
        raise HTTPException(status_code=422, detail="Nome do escriba é obrigatório.")
    rows = _client().rpc("save_list_owner", {"target": "scribes", "owner_key": None, "payload": _payload(payload.model_dump())}).execute().data or []
    if not rows:
        raise HTTPException(status_code=502, detail="Supabase não retornou o escriba.")
    return rows[0]


@router.patch("/{scribe_id}")
def update_scribe(scribe_id: str, payload: dict) -> dict:
    data = _payload(payload, partial=True)
    if not data:
        raise HTTPException(status_code=422, detail="Nada para atualizar.")
    rows = _client().rpc("save_list_owner", {"target": "scribes", "owner_key": scribe_id, "payload": data}).execute().data or []
    if not rows:
        raise HTTPException(status_code=404, detail="Escriba não encontrado.")
    return rows[0]
