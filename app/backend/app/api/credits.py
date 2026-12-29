"""Créditos da Vila dos Antepassados (recompensa e autoria).

docs/human/product/etapas-e-niveis-de-contribuicao.md, "Vila dos Antepassados":
- Cada crédito liga a contribuição (o ato gravado), o registro e a pessoa
  histórica. Reabrir a tela ou repetir uma confirmação não concede outro
  crédito: cada papel conta alvos distintos.
- A placa reconhece quem encontrou uma palavra difícil, quem reviu a linha e
  quem fixou o gabarito. O Vinho recebe destaque pelos atos de maior
  responsabilidade (gabarito, composição, hipótese), com o motivo exposto.
- A Videira consegue ver onde a sua contribuição foi usada (/mine).
A fórmula de destaque por freguesia e o número de pessoas liberadas por marco
continuam como decisões de produto em aberto.
"""
from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from supabase_auth.types import User

from . import pages
from ..core import contribution_rules as rules
from ..core.auth import current_user

router = APIRouter(prefix="/api/credits", tags=["credits"])

ROLE_LABELS = {
    "gabarito": "Fixou o gabarito da linha",
    "hypothesis": "Registrou hipótese histórica",
    "composition": "Conferiu a composição do assento",
    "line": "Reviu a linha inteira",
    "word_found": "Encontrou uma palavra difícil",
    "context": "Marcou nomes, datas e lugares",
    "classify": "Classificou e associou as partes",
    "segment": "Delimitou áreas, linhas e palavras",
    "word_confirmed": "Confirmou palavras",
    "suggestion": "Sugeriu leituras",
}
ROLE_STAGE = {"segment": "Segmentar", "classify": "Segmentar", "composition": "Segmentar",
              "word_found": "Lapidar", "word_confirmed": "Lapidar", "line": "Lapidar", "gabarito": "Lapidar",
              "suggestion": "Lapidar", "context": "Contextualizar", "hypothesis": "Contextualizar"}
HIGHLIGHT_ROLES = ("gabarito", "composition", "hypothesis")


def _names(user_ids: set[str]) -> dict[str, str]:
    ids = sorted(u for u in user_ids if u)
    try:
        rows = pages._select_in("workspace_profiles", "user_id", ids, "user_id,display_name") if ids else []
    except Exception:
        rows = []
    return {r["user_id"]: r.get("display_name") or "Colaborador(a)" for r in rows}


def _village_of(person_ids: list[str]) -> str | None:
    try:
        from .village import _world
        world = _world()
    except Exception:
        return None
    for place_id, village in world.get("villages", {}).items():
        if any(pid in village.get("persons", {}) for pid in person_ids):
            return place_id
    return None


def _record_meta(record_id: str) -> dict:
    rows = pages._client().table("records").select("id,record_type,record_label,document_id").eq(
        "id", record_id).limit(1).execute().data or []
    if not rows:
        raise HTTPException(404, "Registro não encontrado.")
    content = pages._record_contents([record_id]).get(record_id)
    persons = pages._select_in("record_persons", "record_id", [record_id], "seq,role,name,person_id")
    persons = [p for p in sorted(persons, key=lambda p: p.get("seq") or 0) if p.get("name")]
    return {"id": record_id, "record_type": rows[0].get("record_type"),
            "label": pages._display_label(rows[0].get("record_type"), content) or rows[0].get("record_label"),
            "persons": [{"name": p["name"], "role": p.get("role"), "person_id": p.get("person_id")} for p in persons],
            "village_place_id": _village_of([p["person_id"] for p in persons if p.get("person_id")])}


def record_credits(record_id: str) -> dict:
    meta = _record_meta(record_id)
    regions = pages._select_in("regions", "record_id", [record_id], "id,capture_id")
    region_ids = {r["id"] for r in regions}
    captures = pages._select_in("face_captures", "id", sorted({r["capture_id"] for r in regions}), "id,image_id")
    page_ids = sorted({c["image_id"] for c in captures})
    lines = pages._select_in("lines", "region_id", sorted(region_ids), "id") if region_ids else []
    line_ids = {l["id"] for l in lines}
    words = pages._select_in("words", "line_id", sorted(line_ids), "id") if line_ids else []
    item_ids = region_ids | line_ids | {w["id"] for w in words}
    client = pages._client()
    credits: dict[str, dict[str, set]] = {}
    levels: dict[str, str] = {}

    def give(actor: str, role: str, target: str, level: str | None):
        credits.setdefault(actor, {}).setdefault(role, set()).add(target)
        if level:
            levels[actor] = level

    for e in rules.events_for_pages(client, page_ids, "segmentation"):
        if e.get("event") in ("decision", "geometry") and e.get("id") in item_ids and e.get("status", "confirmed") == "confirmed":
            give(e["actor"], "segment", f"{e.get('stage')}:{e['id']}", e.get("level"))
        elif e.get("event") == "label" and e.get("label_kind") == "composition" and e.get("id") == record_id and e.get("status") == "confirmed":
            give(e["actor"], "composition", record_id, e.get("level"))
        elif e.get("event") == "label" and e.get("id") in region_ids and e.get("status", "confirmed") == "confirmed":
            give(e["actor"], "classify", f"{e.get('label_kind')}:{e['id']}", e.get("level"))
    for e in rules.events_for_pages(client, page_ids, "reading"):
        if e.get("line_id") not in line_ids:
            continue
        if e.get("event") == "word" and e.get("decision") == "confirmed":
            found = (e.get("text") or "") != (e.get("previous_text") or "")
            give(e["actor"], "word_found" if found else "word_confirmed", f"{e['line_id']}:{e.get('target')}", e.get("level"))
        elif e.get("event") == "line" and e.get("decision") == "confirmed":
            give(e["actor"], "line", e["line_id"], e.get("level"))
        elif e.get("event") == "gabarito":
            give(e["actor"], "gabarito", e["line_id"], e.get("level"))
        elif e.get("event") == "suggestion":
            give(e["actor"], "suggestion", f"{e['line_id']}:{e.get('target')}", e.get("level"))
    if line_ids:
        try:
            votes = pages._select_in("line_validation_events", "line_id", sorted(line_ids), "line_id,user_id,decision,user_level")
        except Exception:
            votes = pages._select_in("line_validation_events", "line_id", sorted(line_ids), "line_id,user_id,decision")
        for row in votes:
            if row.get("user_id") and row.get("decision") == "confirmed":
                give(row["user_id"], "line", row["line_id"], row.get("user_level"))
    for e in rules.events_for_pages(client, page_ids, "context"):
        if e.get("record_id") != record_id:
            continue
        if e.get("event") in ("mention", "mention_vote") and e.get("decision", "confirmed") == "confirmed":
            give(e["actor"], "context", e.get("mention_id") or "", e.get("level"))
        elif e.get("event") == "hypothesis":
            give(e["actor"], "hypothesis", e.get("id") or "", e.get("level"))
    names = _names(set(credits))
    order = list(ROLE_LABELS)
    contributors = []
    for actor, roles in credits.items():
        items = [{"role": role, "label": ROLE_LABELS[role], "stage": ROLE_STAGE[role], "count": len(targets)}
                 for role, targets in sorted(roles.items(), key=lambda item: order.index(item[0]))]
        reasons = [f"{ROLE_LABELS[r].lower()} ({len(roles[r])})" for r in HIGHLIGHT_ROLES if r in roles]
        contributors.append({"user_id": actor, "name": names.get(actor, "Colaborador(a)"), "level": levels.get(actor),
                             "roles": items, "highlight": bool(reasons),
                             "highlight_reason": ("Destaque por responsabilidade neste assento: " + "; ".join(reasons))
                             if reasons else None})
    contributors.sort(key=lambda c: (not c["highlight"], order.index(c["roles"][0]["role"]) if c["roles"] else 99, c["name"]))
    return {"record": meta, "contributors": contributors}


@router.get("/records/{record_id}")
def get_record_credits(record_id: UUID, response: Response,
                       user: Annotated[User, Depends(current_user)]) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return record_credits(str(record_id))


@router.get("/mine")
def my_credits(response: Response, user: Annotated[User, Depends(current_user)]) -> dict:
    """Onde a contribuição desta conta foi usada: registros, papéis e pessoas."""
    response.headers["Cache-Control"] = "no-store"
    client = pages._client()
    me = str(user.id)
    roles: dict[str, set[str]] = {}
    offset = 0
    while True:
        rows = client.table("workspace_changes").select("id,changes").eq("user_id", me).order("id", desc=True).range(
            offset, offset + 499).execute().data or []
        for row in rows:
            for e in row.get("changes") or []:
                if e.get("kind") not in ("reading", "context") or not e.get("record_id"):
                    continue
                role = {"word": "word_found" if (e.get("text") or "") != (e.get("previous_text") or "") else "word_confirmed",
                        "line": "line", "gabarito": "gabarito", "suggestion": "suggestion", "mention": "context",
                        "mention_vote": "context", "hypothesis": "hypothesis"}.get(e.get("event"))
                if role and e.get("decision", "confirmed") == "confirmed":
                    roles.setdefault(e["record_id"], set()).add(role)
        if len(rows) < 500 or len(roles) >= 60:
            break
        offset += len(rows)
    result = []
    for record_id, record_roles in list(roles.items())[:60]:
        try:
            meta = _record_meta(record_id)
        except HTTPException:
            continue
        result.append({**meta, "roles": [{"role": r, "label": ROLE_LABELS[r], "stage": ROLE_STAGE[r]}
                                         for r in ROLE_LABELS if r in record_roles]})
    return {"records": result}
