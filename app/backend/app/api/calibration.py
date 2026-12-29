"""Calibragem silenciosa (rotas). O cálculo está em core/calibration.py.

Gabarito = versão atual, validada e humana de uma linha que a administração
escreveu ou confirmou (peso 10: já pronta para o fine-tuning). As 207 versões
validadas antes do login existir foram gravadas como da administração em
02/12/2026 (author_level = 'admin'), por decisão da administração.

Fluxo principal (decisão da administração, 02/12/2026):
1. Videira e Cacho corrigem ou confirmam linhas na correção normal.
2. Essas linhas aparecem em «Pendências» no painel da calibragem enquanto a
   administração não as validou.
3. A administração corrige a pendência: a leitura dela vira o gabarito (peso
   10, pronta para o fine-tuning).
4. O que cada pessoa tinha escrito ou confirmado na linha é comparado com o
   gabarito, caractere a caractere, e entra na taxa dela.
As tentativas da tabela calibration_attempts (tela de calibragem dedicada, ainda
não exposta ao colaborador) somam-se a essas. Só a administração vê a taxa.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field
from supabase_auth.types import User

from ..core import calibration
from ..core.auth import current_user, is_workspace_admin, workspace_level
from ..core.supabase_client import get_supabase_client
from . import pages

router = APIRouter(prefix="/api/calibration", tags=["calibration"])

TABLE = "calibration_attempts"
MIN_UNIT_LINES = 2
MISSING_TABLE = "Calibragem indisponível: aplique 058_silent_calibration.sql no SQL Editor do Supabase."


def _accounts() -> dict[str, dict]:
    """conta → {admin, level}."""
    admin = get_supabase_client().auth.admin
    out: dict[str, dict] = {}
    page = 1
    while True:
        batch = admin.list_users(page=page, per_page=1000)
        for u in batch:
            meta = u.app_metadata or {}
            level = meta.get("workspace_level")
            out[str(u.id)] = {"admin": meta.get("workspace_admin") is True,
                              "level": level if level in ("cacho", "vinho") else "videira"}
        if len(batch) < 1000:
            return out
        page += 1


def _admin_ids() -> set[str]:
    return {uid for uid, account in _accounts().items() if account["admin"]}


def _all(table: str, select: str, **eq) -> list[dict]:
    """Todas as linhas de uma tabela (paginado), com filtros de igualdade."""
    client = pages._client()
    rows: list[dict] = []
    start = 0
    while True:
        query = client.table(table).select(select)
        for column, value in eq.items():
            query = query.eq(column, value)
        batch = query.order("id").range(start, start + 999).execute().data or []
        rows += batch
        if len(batch) < 1000:
            return rows
        start += 1000


def gold_versions(admin_ids: set[str]) -> dict[str, dict]:
    """linha → versão-gabarito (id, texto, leitura da IA)."""
    client = pages._client()
    rows: list[dict] = []
    start = 0
    while True:
        batch = client.table("line_transcriptions").select(
            "id,line_id,text,ai_text,created_by,author_level,source,created_at").eq("is_current", True).eq(
            "is_verified", True).eq("source", "human").order("id").range(start, start + 999).execute().data or []
        rows += batch
        if len(batch) < 1000:
            break
        start += 1000
    try:
        confirmed_by_admin = {e["transcription_id"] for e in pages._select_in(
            "line_validation_events", "transcription_id", [r["id"] for r in rows],
            "transcription_id,user_id,decision,user_level", paginate=True)
            if e.get("decision") == "confirmed" and (e.get("user_level") == "admin" or e.get("user_id") in admin_ids)}
    except APIError:
        confirmed_by_admin = set()
    gold: dict[str, dict] = {}
    for row in rows:
        if (row.get("author_level") == "admin" or row.get("created_by") in admin_ids
                or row["id"] in confirmed_by_admin) and calibration.normalize(row.get("text")):
            gold[row["line_id"]] = row
    return gold


def units(gold: dict[str, dict]) -> list[dict]:
    """Áreas com pelo menos MIN_UNIT_LINES linhas de gabarito, na ordem do livro."""
    lines = pages._select_in("lines", "id", list(gold), "id,region_id,polygon,reading_order")
    by_region: dict[str, list[dict]] = {}
    for line in lines:
        if line.get("region_id"):
            by_region.setdefault(line["region_id"], []).append(line)
    by_region = {rid: ls for rid, ls in by_region.items() if len(ls) >= MIN_UNIT_LINES}
    regions = pages._select_in("regions", "id", list(by_region), "id,capture_id,record_id,region_type,reading_order")
    captures = {c["id"]: c for c in pages._select_in(
        "face_captures", "id", sorted({r["capture_id"] for r in regions if r.get("capture_id")}), "id,image_id")}
    images = {i["id"]: i for i in pages._select_in(
        "images", "id", sorted({c["image_id"] for c in captures.values()}), "id,document_id,digital_order")}
    records = {r["id"]: r for r in pages._select_in(
        "records", "id", sorted({r["record_id"] for r in regions if r.get("record_id")}), "id,record_type")}
    out = []
    for region in regions:
        image = images.get((captures.get(region.get("capture_id")) or {}).get("image_id"))
        if not image:
            continue
        record = records.get(region.get("record_id") or "") or {}
        out.append({"region_id": region["id"], "page_id": image["id"], "document_id": image.get("document_id"),
                    "page_number": image.get("digital_order"), "record_type": record.get("record_type"),
                    "region_type": region.get("region_type"), "reading_order": region.get("reading_order") or 0,
                    "lines": sorted(by_region[region["id"]], key=lambda l: l.get("reading_order") or 0)})
    # Registros inteiros primeiro (batismo, casamento, óbito), depois o resto.
    out.sort(key=lambda u: (u["record_type"] is None, str(u["document_id"]), u["page_number"] or 0, u["reading_order"]))
    return out


def _attempts(user_id: str | None = None) -> list[dict]:
    query = pages._client().table(TABLE).select(
        "id,user_id,user_level,line_id,region_id,page_id,gold_text,seed_text,typed_text,correct_chars,"
        "compared_chars,accuracy,error_kinds,ops,created_at")
    if user_id:
        query = query.eq("user_id", user_id)
    try:
        return query.order("created_at").limit(20000).execute().data or []
    except APIError as exc:
        raise HTTPException(503, MISSING_TABLE) from exc


def _touched_lines(user_id: str, line_ids: list[str]) -> set[str]:
    """Linhas em que a pessoa já trabalhou de verdade: ela pode ter visto o gabarito."""
    touched = {row["line_id"] for row in pages._select_in(
        "line_transcriptions", "line_id", line_ids, "line_id,created_by", paginate=True)
        if row.get("created_by") == user_id}
    try:
        touched |= {row["line_id"] for row in pages._select_in(
            "line_validation_events", "line_id", line_ids, "line_id,user_id", paginate=True)
            if row.get("user_id") == user_id}
    except APIError:
        pass
    return touched


def _units_done(attempts: list[dict], all_units: list[dict]) -> int:
    answered = {a["line_id"] for a in attempts}
    return sum(all(line["id"] in answered for line in unit["lines"]) for unit in all_units)


def _calibrated_level(user: User) -> str:
    if is_workspace_admin(user):
        raise HTTPException(409, "A administração é o gabarito da calibragem: não precisa calibrar.")
    return workspace_level(user)


def _wire_unit(unit: dict, gold: dict[str, dict], answered: set[str]) -> dict:
    # Nunca enviar o texto do gabarito: só a leitura da IA, como na correção normal.
    return {
        "region_id": unit["region_id"], "page_id": unit["page_id"], "page_number": unit["page_number"],
        "record_type": unit["record_type"],
        "lines": [{"id": line["id"], "polygon": line.get("polygon") or [],
                   "seed_text": calibration.normalize(gold[line["id"]].get("ai_text")),
                   "done": line["id"] in answered} for line in unit["lines"]],
    }


@router.get("/next")
def next_unit(user: Annotated[User, Depends(current_user)]) -> dict:
    """Próxima unidade a calibrar (ou a que ficou pela metade) e o progresso."""
    _calibrated_level(user)
    user_id = str(user.id)
    attempts = _attempts(user_id)
    answered = {a["line_id"] for a in attempts}
    gold = gold_versions(_admin_ids())
    all_units = units(gold)
    touched = _touched_lines(user_id, [l["id"] for u in all_units for l in u["lines"]])
    eligible = [u for u in all_units if not any(l["id"] in touched and l["id"] not in answered for l in u["lines"])]
    started = [u for u in eligible if any(l["id"] in answered for l in u["lines"])
               and not all(l["id"] in answered for l in u["lines"])]
    fresh = [u for u in eligible if not any(l["id"] in answered for l in u["lines"])]
    unit = (started or fresh or [None])[0]
    return {
        "unit": _wire_unit(unit, gold, answered) if unit else None,
        "progress": {"lines_done": len(attempts), "units_done": _units_done(attempts, all_units),
                     "units_available": len(eligible)},
    }


class AttemptIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(max_length=2000)


@router.post("/lines/{line_id}", status_code=201)
def submit(line_id: str, payload: AttemptIn, user: Annotated[User, Depends(current_user)]) -> dict:
    """Grava a leitura da pessoa e o acerto por caractere. Resposta sem nota (silenciosa)."""
    level = _calibrated_level(user)
    gold = gold_versions(_admin_ids())
    version = gold.get(line_id)
    if not version:
        raise HTTPException(404, "Esta linha não faz parte da calibragem.")
    line = (pages._select_in("lines", "id", [line_id], "id,region_id") or [{}])[0]
    region = (pages._select_in("regions", "id", [line.get("region_id")], "id,capture_id") or [{}])[0] if line.get("region_id") else {}
    capture = (pages._select_in("face_captures", "id", [region.get("capture_id")], "id,image_id") or [{}])[0] if region.get("capture_id") else {}
    result = calibration.compare(version.get("text"), payload.text)
    row = {
        "user_id": str(user.id), "user_level": level, "line_id": line_id,
        "region_id": line.get("region_id"), "page_id": capture.get("image_id"),
        "gold_transcription_id": version["id"], "gold_text": result["gold"],
        "seed_text": calibration.normalize(version.get("ai_text")) or None, "typed_text": result["typed"],
        "correct_chars": result["correct"], "compared_chars": result["compared"],
        "accuracy": round(result["accuracy"], 4), "error_kinds": result["error_kinds"], "ops": result["ops"],
    }
    try:
        pages._client().table(TABLE).insert(row).execute()
    except APIError as exc:
        if exc.code == "23505":
            raise HTTPException(409, "Você já corrigiu esta linha.") from exc
        if exc.code in ("PGRST205", "42P01"):
            raise HTTPException(503, MISSING_TABLE) from exc
        raise
    return {"saved": True}


def readings(admin_ids: set[str]) -> list[dict]:
    """O que cada pessoa (não administração) leu em cada linha: escreveu, confirmou ou duvidou.

    Por pessoa e linha fica uma leitura: a última versão que ela escreveu; sem
    versão própria, o último texto que ela confirmou; senão, a dúvida.
    """
    versions = [v for v in _all("line_transcriptions", "id,line_id,text,created_by,author_level,created_at", source="human")
                if v.get("created_by") and v["created_by"] not in admin_ids]
    try:
        events = [e for e in _all("line_validation_events", "id,line_id,transcription_id,user_id,decision,user_level,created_at")
                  if e.get("user_id") and e["user_id"] not in admin_ids]
    except APIError:
        events = []
    confirmed_ids = sorted({e["transcription_id"] for e in events
                            if e.get("decision") == "confirmed" and e.get("transcription_id")})
    texts = {row["id"]: row.get("text") or "" for row in pages._select_in("line_transcriptions", "id", confirmed_ids, "id,text")}
    rank = {"wrote": 3, "confirmed": 2, "doubt": 1}
    best: dict[tuple[str, str], dict] = {}

    def keep(reading: dict) -> None:
        key = (reading["user_id"], reading["line_id"])
        old = best.get(key)
        if not old or (rank[reading["kind"]], reading["at"] or "") > (rank[old["kind"]], old["at"] or ""):
            best[key] = reading

    for v in versions:
        keep({"user_id": v["created_by"], "line_id": v["line_id"], "kind": "wrote", "text": v.get("text") or "",
              "version_id": v["id"], "level": v.get("author_level"), "at": v.get("created_at")})
    for e in events:
        if e.get("decision") == "confirmed" and e.get("transcription_id") in texts:
            keep({"user_id": e["user_id"], "line_id": e["line_id"], "kind": "confirmed", "text": texts[e["transcription_id"]],
                  "version_id": e["transcription_id"], "level": e.get("user_level"), "at": e.get("created_at")})
        elif e.get("decision") == "ambiguity_marked":
            keep({"user_id": e["user_id"], "line_id": e["line_id"], "kind": "doubt", "text": None,
                  "version_id": None, "level": e.get("user_level"), "at": e.get("created_at")})
    return list(best.values())


def live_attempts(gold: dict[str, dict], reads: list[dict]) -> list[dict]:
    """Compara cada leitura com o gabarito da administração (só leituras anteriores a ele)."""
    out = []
    for r in reads:
        version = gold.get(r["line_id"])
        if not version or r["text"] is None or r["version_id"] == version["id"]:
            continue
        if version.get("created_at") and r["at"] and r["at"] > version["created_at"]:
            continue  # leu depois do gabarito: pode ter visto a resposta
        result = calibration.compare(version.get("text"), r["text"])
        out.append({"id": f"{r['user_id']}:{r['line_id']}", "user_id": r["user_id"], "user_level": r.get("level"),
                    "line_id": r["line_id"], "gold_text": result["gold"], "seed_text": None, "typed_text": result["typed"],
                    "correct_chars": result["correct"], "compared_chars": result["compared"],
                    "accuracy": round(result["accuracy"], 4), "error_kinds": result["error_kinds"], "ops": result["ops"],
                    "created_at": r["at"], "source": r["kind"]})
    return out


def _scored(accounts: dict[str, dict], gold: dict[str, dict]) -> list[dict]:
    """Tentativas da tela dedicada + leituras reais já conferidas pela administração."""
    admin_ids = {uid for uid, a in accounts.items() if a["admin"]}
    stored = _attempts()
    seen = {(a["user_id"], a["line_id"]) for a in stored}
    return stored + [a for a in live_attempts(gold, readings(admin_ids)) if (a["user_id"], a["line_id"]) not in seen]


def _require_admin(user: User) -> None:
    if not is_workspace_admin(user):
        raise HTTPException(403, "Só a administração vê a calibragem.")


@router.get("")
def everyone(user: Annotated[User, Depends(current_user)]) -> dict:
    """Administração: gabarito, pendências e, por pessoa, taxa por caractere e nível recomendado."""
    _require_admin(user)
    accounts = _accounts()
    admin_ids = {uid for uid, a in accounts.items() if a["admin"]}
    gold = gold_versions(admin_ids)
    all_units = units(gold)
    by_user: dict[str, list[dict]] = {}
    for attempt in _scored(accounts, gold):
        by_user.setdefault(attempt["user_id"], []).append(attempt)
    profiles = {row["user_id"]: row.get("display_name") for row in pages._select_in(
        "workspace_profiles", "user_id", list(by_user), "user_id,display_name")} if by_user else {}
    people = [{"user_id": uid, "name": profiles.get(uid) or "Sem perfil",
               **calibration.summarize(rows, (accounts.get(uid) or {}).get("level", "videira"), _units_done(rows, all_units))}
              for uid, rows in by_user.items()]
    people.sort(key=lambda r: (r["rate"] is None, -(r["rate"] or 0)))
    pending_lines = {r["line_id"] for r in readings(admin_ids) if r["line_id"] not in gold}
    return {"gold_lines": len(gold), "units": len(all_units), "pending_lines": len(pending_lines),
            "record_units": sum(1 for u in all_units if u["record_type"]), "people": people}


@router.get("/users/{user_id}")
def detail(user_id: str, user: Annotated[User, Depends(current_user)]) -> list[dict]:
    """Administração: cada linha conferida da pessoa, com os caracteres certos e errados."""
    _require_admin(user)
    accounts = _accounts()
    gold = gold_versions({uid for uid, a in accounts.items() if a["admin"]})
    rows = [a for a in _scored(accounts, gold) if a["user_id"] == user_id]
    rows.sort(key=lambda a: a.get("created_at") or "", reverse=True)
    return rows[:200]


PENDING_PAGE = 40


@router.get("/pending")
def pending(user: Annotated[User, Depends(current_user)]) -> dict:
    """Linhas corrigidas por Videira, Cacho ou Vinho que a administração ainda não validou."""
    _require_admin(user)
    accounts = _accounts()
    admin_ids = {uid for uid, a in accounts.items() if a["admin"]}
    gold = gold_versions(admin_ids)
    reads = [r for r in readings(admin_ids) if r["line_id"] not in gold]
    by_line: dict[str, list[dict]] = {}
    for r in reads:
        by_line.setdefault(r["line_id"], []).append(r)
    lines = pages._select_in("lines", "id", list(by_line), "id,region_id,polygon,reading_order")
    regions = {r["id"]: r for r in pages._select_in(
        "regions", "id", sorted({l["region_id"] for l in lines if l.get("region_id")}), "id,capture_id,reading_order")}
    captures = {c["id"]: c for c in pages._select_in(
        "face_captures", "id", sorted({r["capture_id"] for r in regions.values() if r.get("capture_id")}), "id,image_id")}
    images = {i["id"]: i for i in pages._select_in(
        "images", "id", sorted({c["image_id"] for c in captures.values()}), "id,document_id,digital_order")}
    documents = {d["id"]: d for d in pages._select_in(
        "documents", "id", sorted({i["document_id"] for i in images.values() if i.get("document_id")}), "id,title")}
    current = {row["line_id"]: row for row in pages._select_in(
        "line_transcriptions", "line_id", [l["id"] for l in lines], "line_id,text,ai_text,source,is_current", paginate=True)
        if row.get("is_current")}
    profiles = {row["user_id"]: row.get("display_name") for row in pages._select_in(
        "workspace_profiles", "user_id", sorted({r["user_id"] for r in reads}), "user_id,display_name")}
    items = []
    for line in lines:
        region = regions.get(line.get("region_id") or "") or {}
        image = images.get((captures.get(region.get("capture_id")) or {}).get("image_id"))
        if not image:
            continue
        cur = current.get(line["id"]) or {}
        ai = cur.get("ai_text") or (cur.get("text") if cur.get("source") in ("htr", "lexicon") else None)
        document = documents.get(image.get("document_id")) or {}
        items.append({
            "line_id": line["id"], "page_id": image["id"], "page_number": image.get("digital_order"),
            "document_title": document.get("title"), "polygon": line.get("polygon") or [],
            "current_text": cur.get("text") or "", "ai_text": ai or "",
            "readings": [{"user_id": r["user_id"], "name": profiles.get(r["user_id"]) or "Sem perfil",
                          "level": (accounts.get(r["user_id"]) or {}).get("level", "videira"),
                          "kind": r["kind"], "text": r["text"], "at": r["at"]}
                         for r in sorted(by_line[line["id"]], key=lambda r: r["at"] or "")],
            "_order": (str(document.get("title") or ""), image.get("digital_order") or 0,
                       region.get("reading_order") or 0, line.get("reading_order") or 0),
        })
    items.sort(key=lambda item: item.pop("_order"))
    return {"total": len(items), "items": items[:PENDING_PAGE]}


class ReviewIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(max_length=2000)


@router.post("/pending/{line_id}")
def review_pending(line_id: str, payload: ReviewIn, user: Annotated[User, Depends(current_user)]) -> dict:
    """A administração corrige a linha: a leitura dela vira o gabarito validado (peso 10)."""
    _require_admin(user)
    text = " ".join(payload.text.split())
    if not text:
        raise HTTPException(422, "Escreva a leitura correta da linha.")
    client = pages._client()
    line = (client.table("lines").select("id,region_id").eq("id", line_id).limit(1).execute().data or [None])[0]
    if not line:
        raise HTTPException(404, "Linha não encontrada.")
    region = (pages._select_in("regions", "id", [line["region_id"]], "id,capture_id") or [{}])[0] if line.get("region_id") else {}
    capture = (pages._select_in("face_captures", "id", [region["capture_id"]], "id,image_id") or [{}])[0] \
        if region.get("capture_id") else {}
    cur = (client.table("line_transcriptions").select("id,text,source,ai_text,confidence,model_name").eq(
        "line_id", line_id).eq("is_current", True).limit(1).execute().data or [None])[0] or {}
    if cur:
        client.table("line_transcriptions").update({"is_current": False}).eq("id", cur["id"]).execute()
    ai = cur.get("ai_text") or (cur.get("text") if cur.get("source") in ("htr", "lexicon") else None)
    version_id = str(uuid.uuid4())
    client.table("line_transcriptions").insert({
        "id": version_id, "line_id": line_id, "text": text, "source": "human",
        "confidence": cur.get("confidence"), "model_name": cur.get("model_name"),
        "created_by": str(user.id), "is_current": True, "is_verified": True, "ai_text": ai,
        "author_level": "admin",
    }).execute()
    now = datetime.now(timezone.utc).isoformat()
    client.table("lines").update({"is_verified": True, "verified_by": str(user.id), "verified_at": now}).eq("id", line_id).execute()
    if capture.get("image_id"):
        client.table("line_validation_events").insert({
            "page_id": capture["image_id"], "line_id": line_id, "transcription_id": version_id, "user_id": str(user.id),
            "decision": "confirmed", "weight": 10, "user_level": "admin"}).execute()
    return {"saved": True, "version_id": version_id}
