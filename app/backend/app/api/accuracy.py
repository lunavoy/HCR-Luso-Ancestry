"""Taxa de acerto de Videira e Cacho (substitui a consulta de versões do PER-05).

Quando um Vinho ou a administração valida uma linha, essa versão vira a
referência ("gabarito"). Tudo o que Videiras e Cachos fizeram naquela linha é
comparado com ela, caractere a caractere:
- versões que a pessoa escreveu (Cacho);
- versões que a pessoa confirmou (Videira e Cacho).
A média dá a taxa de acerto. Quem acerta muito é avisado e ganha o selo
"Leitor preciso"; quem acerta pouco recebe um aviso para ler com mais atenção.
"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from postgrest.exceptions import APIError
from supabase_auth.types import User

from ..core.auth import current_user
from .pages import _client, _select_in

router = APIRouter(prefix="/api/accuracy", tags=["accuracy"])

REVIEWER_LEVELS = {"vinho", "admin"}
LEARNER_LEVELS = {"videira", "cacho"}
MIN_SAMPLES = 5
HIGH, LOW = 0.90, 0.70


def similarity(a: str, b: str) -> float:
    """1 − distância de Levenshtein normalizada (1 = idêntico)."""
    a, b = " ".join((a or "").split()), " ".join((b or "").split())
    if a == b:
        return 1.0
    if not a or not b:
        return 0.0
    previous = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        current = [i]
        for j, cb in enumerate(b, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (ca != cb)))
        previous = current
    return max(0.0, 1 - previous[-1] / max(len(a), len(b)))


def _events(line_ids: list[str]) -> list[dict]:
    try:
        return _select_in("line_validation_events", "line_id", line_ids,
                          "line_id,transcription_id,user_id,decision,weight,user_level", paginate=True)
    except APIError:  # antes da migration 057
        return []


def _versions(line_ids: list[str]) -> list[dict]:
    try:
        return _select_in("line_transcriptions", "line_id", line_ids,
                          "id,line_id,text,source,is_verified,created_by,author_level", paginate=True)
    except APIError:
        return []


def scores(line_ids: list[str]) -> dict[str, list[float]]:
    """pessoa → notas (0..1) nas linhas que já têm gabarito de Vinho/adm."""
    if not line_ids:
        return {}
    versions = _versions(line_ids)
    events = _events(line_ids)
    by_id = {v["id"]: v for v in versions}
    gold: dict[str, str] = {}
    for event in events:
        version = by_id.get(event.get("transcription_id"))
        if version and event.get("decision") == "confirmed" and event.get("user_level") in REVIEWER_LEVELS and version.get("is_verified"):
            gold[version["line_id"]] = version.get("text") or ""
    for version in versions:
        if version.get("is_verified") and version.get("author_level") in REVIEWER_LEVELS:
            gold.setdefault(version["line_id"], version.get("text") or "")
    result: dict[str, dict[str, float]] = {}

    def add(user_id: str | None, line_id: str, text: str) -> None:
        if not user_id or line_id not in gold:
            return
        # Uma nota por pessoa e linha: a melhor tentativa dela.
        bucket = result.setdefault(user_id, {})
        bucket[line_id] = max(bucket.get(line_id, 0.0), similarity(text, gold[line_id]))

    for version in versions:
        if version.get("author_level") in LEARNER_LEVELS and version.get("source") == "human":
            add(version.get("created_by"), version["line_id"], version.get("text") or "")
    for event in events:
        version = by_id.get(event.get("transcription_id"))
        if version and event.get("decision") == "confirmed" and event.get("user_level") in LEARNER_LEVELS:
            add(event.get("user_id"), version["line_id"], version.get("text") or "")
    return {user_id: list(lines.values()) for user_id, lines in result.items()}


def summary(values: list[float]) -> dict:
    samples = len(values)
    rate = sum(values) / samples if samples else None
    if samples < MIN_SAMPLES or rate is None:
        status, message = "building", f"Sua taxa de acerto aparece depois de {MIN_SAMPLES} linhas conferidas por um Vinho."
    elif rate >= HIGH:
        status, message = "high", "Excelente leitura! Você ganhou o selo «Leitor preciso». Continue assim."
    elif rate < LOW:
        status, message = "low", "Atenção à escrita: compare letra por letra com a imagem e mantenha a grafia antiga (ex.: «mez», «anno»)."
    else:
        status, message = "ok", "Boa leitura. Confira com calma as letras parecidas (u/n, c/e, s longo) para subir a taxa."
    return {"rate": round(rate, 3) if rate is not None else None, "samples": samples,
            "status": status, "message": message, "badge": status == "high"}


def _my_lines(user_id: str) -> list[str]:
    client = _client()
    lines: set[str] = set()
    try:
        for row in client.table("line_validation_events").select("line_id").eq("user_id", user_id).limit(5000).execute().data or []:
            lines.add(row["line_id"])
        for row in client.table("line_transcriptions").select("line_id").eq("created_by", user_id).eq(
                "source", "human").limit(5000).execute().data or []:
            lines.add(row["line_id"])
    except APIError:
        return []
    return sorted(lines)


@router.get("/me")
def my_accuracy(user: Annotated[User, Depends(current_user)]) -> dict:
    return summary(scores(_my_lines(str(user.id))).get(str(user.id), []))


@router.get("")
def everyone(user: Annotated[User, Depends(current_user)]) -> list[dict]:
    """Administração: taxa de cada Videira e Cacho (rota restrita em core/auth)."""
    try:
        rows = _client().table("line_validation_events").select("line_id").eq("decision", "confirmed").limit(20000).execute().data or []
    except APIError:
        return []
    by_user = scores(sorted({row["line_id"] for row in rows}))
    profiles = {row["user_id"]: row.get("display_name") for row in _select_in(
        "workspace_profiles", "user_id", list(by_user), "user_id,display_name")} if by_user else {}
    out = [{"user_id": uid, "name": profiles.get(uid) or "Sem perfil", **summary(values)} for uid, values in by_user.items()]
    return sorted(out, key=lambda row: (row["rate"] is None, -(row["rate"] or 0)))
