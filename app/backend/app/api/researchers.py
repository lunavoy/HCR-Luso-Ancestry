"""Perfis e reputação dos pesquisadores, visíveis no espaço autenticado."""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, Literal, NoReturn
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from supabase_auth.errors import AuthApiError
from supabase_auth.types import User

from ..core import researcher_reputation as reputation
from ..core.auth import current_user, workspace_level
from ..core.supabase_client import get_supabase_client
from . import profiles
from .pages import _select_in

router = APIRouter(prefix="/api/researchers", tags=["researchers"])
Account = Annotated[User, Depends(current_user)]
MISSING = {"PGRST202", "PGRST204", "PGRST205", "42P01", "42703", "42883"}
PUBLIC_FIELDS = (
    profiles.PUBLIC_FIELDS + ",researcher_visibility,researcher_show_contributions,researcher_primary_specialty"
)
SETTINGS_FIELDS = {
    "visibility": "researcher_visibility",
    "showBio": "researcher_show_bio",
    "showContributions": "researcher_show_contributions",
    "showProgress": "researcher_show_progress",
    "interests": "researcher_interests",
    "primarySpecialtyKey": "researcher_primary_specialty",
    "featuredAchievementKeys": "researcher_featured_achievements",
}
Interest = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
MilestoneKey = Annotated[str, StringConstraints(min_length=1, max_length=80)]


def _unavailable(exc: APIError) -> NoReturn:
    if exc.code in MISSING:
        raise HTTPException(503, "Os perfis de pesquisadores aguardam a aplicação da migração 077.") from exc
    raise exc


def _rpc(name: str, params: dict) -> Any:
    try:
        return get_supabase_client().rpc(name, params).execute().data
    except APIError as exc:
        _unavailable(exc)


def _samples(user_id: str, public_only: bool) -> list[dict]:
    client = get_supabase_client()
    observations = []
    try:
        while True:
            batch = client.rpc("researcher_accuracy_samples", {
                "p_user_id": user_id, "p_public_only": public_only,
            }).order("line_id").range(len(observations), len(observations) + 999).execute().data or []
            observations.extend(batch)
            if len(batch) < 1000:
                return reputation.scored_samples(observations)
    except APIError as exc:
        _unavailable(exc)


def _progress(user_id: str, public_only: bool, featured: list[str]) -> tuple[dict, list[dict], dict]:
    progress = _rpc("researcher_progress", {"p_user_id": user_id, "p_public_only": public_only})
    samples = _samples(user_id, public_only)
    achievements = reputation.achievement_views(progress["milestones"], samples, featured)
    return progress["counts"], achievements, reputation.accuracy_view(samples)


def _activity(user_id: str) -> dict:
    rows = _rpc("researcher_activity", {"p_user_id": user_id})
    counts = {row["day"]: row["total"] for row in rows}
    end = datetime.now(timezone.utc).date()
    days = [(end - timedelta(days=age)).isoformat() for age in range(27, -1, -1)]
    return {"windowDays": len(days), "activeDays": sum(day in counts for day in days),
            "series": [{"date": day, "count": counts.get(day, 0)} for day in days]}


def _specialties(user_id: str, public_only: bool, primary: str | None) -> list[dict]:
    rows = _rpc("researcher_specialty_evidence", {"p_user_id": user_id, "p_public_only": public_only})
    return reputation.specialty_views({r["specialty"]: r["evidence_count"] for r in rows}, primary)


def _primary(specialties: list[dict]) -> dict | None:
    return next((s for s in specialties if s["primary"]), None)


def _card_rows(rows: dict[str, dict], user_ids: list[str], *, with_patronages: bool = False) -> dict[str, dict]:
    specialty_totals: dict[str, dict[str, int]] = defaultdict(dict)
    if rows:
        try:
            evidence = get_supabase_client().rpc("researcher_card_specialties", {"p_user_ids": list(rows)}).execute().data or []
        except APIError as exc:
            if exc.code not in MISSING:
                raise
            evidence = []
        for row in evidence:
            specialty_totals[row["user_id"]][row["specialty"]] = row["evidence_count"]
    result = {}
    for uid in user_ids:
        row = rows.get(uid)
        _, auth_name, level = profiles._account_identity(uid)
        visible = bool(row and row.get("researcher_visibility", "public") == "public")
        specialties = reputation.specialty_views(specialty_totals[uid], (row or {}).get("researcher_primary_specialty"))
        result[uid] = {
            "userId": uid, "displayName": row["display_name"] if row else auth_name,
            "handle": row["handle"] if visible else None, "avatarUrl": profiles.avatar_url(row) if visible else None,
            "level": level,
            "profileVisible": visible, "specialties": specialties, "primarySpecialty": _primary(specialties),
            "showContributions": visible and bool(row.get("researcher_show_contributions", True)),
        }
    if with_patronages:
        eligible = [uid for uid, card in result.items() if card["showContributions"]]
        try:
            patronages = _select_in("parish_patronages", "researcher_id", eligible, "researcher_id,parish_id")
        except APIError as exc:
            if exc.code not in MISSING:
                raise
            patronages = []
        names = {r["id"]: r["name"] for r in _select_in(
            "places", "id", sorted({r["parish_id"] for r in patronages}), "id,name")}
        for card in result.values():
            card["patronages"] = []
        for row in patronages:
            name = names.get(row["parish_id"])
            if name:
                result[row["researcher_id"]]["patronages"].append({"placeId": row["parish_id"], "placeName": name})
    return result


def author_cards(user_ids: list[str], *, with_patronages: bool = True) -> dict[str, dict]:
    """Cartões mínimos para autoria pública, com atribuição também para perfil privado."""
    if not user_ids:
        return {}
    try:
        rows = profiles._rows(list(dict.fromkeys(user_ids)), fields=PUBLIC_FIELDS)
    except APIError as exc:
        if exc.code not in MISSING:
            raise
        rows = profiles._rows(list(dict.fromkeys(user_ids)))
    return _card_rows(rows, list(dict.fromkeys(user_ids)), with_patronages=with_patronages)


def _follow_state(user_id: str, viewer_id: str) -> dict:
    client = get_supabase_client()
    try:
        total = client.table("researcher_follows").select("follower_id", count="exact", head=True).eq(
            "researcher_id", user_id).execute().count or 0
        following = viewer_id != user_id and bool(client.table("researcher_follows").select("follower_id").eq(
            "researcher_id", user_id).eq("follower_id", viewer_id).limit(1).execute().data)
    except APIError as exc:
        _unavailable(exc)
    return {"followers": total, "following": following}


def _patronage(row: dict) -> dict:
    return {"placeId": row["parish_id"], "placeName": row["parish_name"], "earnedAt": row["earned_at"],
            "criteria": row["criteria"], "contributions": row["contributions"]}


def _patronage_achievements(patronages: list[dict], featured: list[str]) -> list[dict]:
    result = []
    for patronage in patronages:
        key = f"patronage-{patronage['placeId']}"
        result.append({"key": key, "family": "patronato", "title": f"Patrono de {patronage['placeName']}",
                       "description": "Patronato reconhecido pelos critérios documentais desta freguesia.",
                       "current": 1, "target": 1, "unit": "patronato", "earnedAt": patronage["earnedAt"],
                       "featured": key in featured})
    return result


def _settings(row: dict) -> dict:
    if "researcher_visibility" not in row:
        raise HTTPException(503, "Os perfis de pesquisadores aguardam a aplicação da migração 077.")
    return {key: row.get(column, [] if key in ("interests", "featuredAchievementKeys") else None)
            for key, column in SETTINGS_FIELDS.items()}


def _view(account: User, row: dict, viewer: User, own: bool) -> dict:
    from .historical import list_patronage

    settings = _settings(row)
    if not own and settings["visibility"] == "private":
        raise HTTPException(404, "Perfil de pesquisador indisponível.")
    user_id = str(account.id)
    counts, achievements, accuracy, specialties, patronages = {}, [], None, [], []
    visible = own or settings["showContributions"]
    if visible:
        counts, achievements, accuracy = _progress(user_id, not own, settings["featuredAchievementKeys"])
        specialties = _specialties(user_id, not own, settings["primarySpecialtyKey"])
        patronages = [_patronage(item) for item in list_patronage(researcher_id=user_id)]
        achievements.extend(_patronage_achievements(patronages, settings["featuredAchievementKeys"]))
    show_progress = own or settings["showProgress"]
    return {
        "userId": user_id, "displayName": row["display_name"], "handle": row["handle"],
        "avatarUrl": profiles.avatar_url(row), "level": workspace_level(account),
        "memberSince": account.created_at.isoformat(), "isYou": own,
        "bio": row["bio"] if own or settings["showBio"] else "",
        "primarySpecialty": _primary(specialties), "specialties": specialties, "interests": settings["interests"],
        "metrics": reputation.metric_views(counts) if visible else [],
        "achievements": achievements if show_progress else [a for a in achievements if a["earnedAt"]],
        "nextMilestones": reputation.next_milestones(achievements) if visible and show_progress else [],
        "patronages": patronages, "settings": settings if own else None, "accuracy": accuracy,
        "community": {"discussions": counts.get("discussions", 0), "helpfulAnswers": counts.get("helpfulAnswers", 0),
                      "solvedQuestions": counts.get("solvedQuestions", 0)} if visible else None,
        "participation": _activity(user_id) if own else None,
        **_follow_state(user_id, str(viewer.id)),
    }


@router.get("")
def find_researchers(user: Account, response: Response, query: Annotated[str, Query(max_length=100)] = "",
                     specialty: Annotated[str | None, Query(max_length=60)] = None,
                     offset: Annotated[int, Query(ge=0)] = 0, limit: Annotated[int, Query(ge=1, le=50)] = 20) -> dict:
    response.headers["Cache-Control"] = "no-store"
    if specialty is not None and specialty not in reputation.SPECIALTIES:
        raise HTTPException(422, "Área de especialização desconhecida.")
    found = _rpc("researcher_directory", {"p_query": " ".join(query.strip().lstrip("@").split()), "p_specialty": specialty,
                                          "p_offset": offset, "p_limit": limit})
    rows = {row["user_id"]: row for row in found["items"]}
    return {"items": list(_card_rows(rows, list(rows)).values()), "total": found["total"],
            "specialties": [{"key": key, "label": label} for key, label in reputation.SPECIALTIES.items()]}


@router.get("/me")
def own_researcher(user: Account, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return _view(user, profiles.ensure_profile(user), user, True)


@router.get("/me/summary")
def researcher_summary(user: Account, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    uid = str(user.id)
    counts, achievements, accuracy = _progress(uid, False, [])
    candidates = reputation.next_milestones(achievements)
    next_milestone = next((m for m in candidates if m["family"] == "transcricao" or m["current"] > 0), None)
    return {"accuracy": accuracy, "participation": _activity(uid), "confirmedLines": counts.get("confirmedLines", 0),
            "nextMilestone": next_milestone}


class SettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    visibility: Literal["public", "private"] | None = None
    showBio: bool | None = None
    showContributions: bool | None = None
    showProgress: bool | None = None
    interests: list[Interest] | None = Field(default=None, max_length=12)
    primarySpecialtyKey: str | None = Field(default=None, max_length=60)
    featuredAchievementKeys: list[MilestoneKey] | None = Field(default=None, max_length=4)

    @field_validator("interests")
    @classmethod
    def unique_interests(cls, values: list[str] | None) -> list[str] | None:
        if values is None:
            return None
        keys = set()
        result = []
        for value in values:
            value = " ".join(value.split())
            if value.casefold() not in keys:
                keys.add(value.casefold())
                result.append(value)
        return result


@router.patch("/me")
def update_researcher(payload: SettingsIn, user: Account, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    row = profiles.ensure_profile(user)
    settings = _settings(row)
    uid = str(user.id)
    changes = {key: value for key, value in payload.model_dump(exclude_unset=True).items()
               if (value is not None or key == "primarySpecialtyKey") and value != settings[key]}
    specialty = changes.get("primarySpecialtyKey")
    if specialty and specialty not in {s["key"] for s in _specialties(uid, False, None)}:
        raise HTTPException(422, "Escolha uma especialização com evidência validada.")
    if changes.get("featuredAchievementKeys"):
        from .historical import list_patronage

        _, achievements, _ = _progress(uid, False, [])
        achievements.extend(_patronage_achievements([_patronage(item) for item in list_patronage(researcher_id=uid)], []))
        allowed = {a["key"] for a in achievements if a["earnedAt"]}
        if not set(changes["featuredAchievementKeys"]) <= allowed:
            raise HTTPException(422, "Só é possível destacar conquistas já obtidas.")
        changes["featuredAchievementKeys"] = list(dict.fromkeys(changes["featuredAchievementKeys"]))
    if changes:
        try:
            row = get_supabase_client().rpc("save_list_owner", {"target": "workspace_profiles", "owner_key": uid, "payload": {SETTINGS_FIELDS[k]: v for k, v in changes.items()}}).execute().data[0]
        except APIError as exc:
            _unavailable(exc)
    return _view(user, row, user, True)


@router.get("/parishes/{place_id}/patrons")
def parish_patrons(place_id: UUID, user: Account, response: Response) -> list[dict]:
    from .historical import list_patronage

    response.headers["Cache-Control"] = "no-store"
    records = list_patronage(parish_id=str(place_id))
    cards = author_cards([row["researcher_id"] for row in records], with_patronages=False)
    return [{**cards[row["researcher_id"]], "patronage": _patronage(row)}
            for row in records if cards[row["researcher_id"]]["showContributions"]]


@router.get("/{user_id}")
def researcher(user_id: UUID, user: Account, response: Response, preview: bool = False) -> dict:
    response.headers["Cache-Control"] = "no-store"
    uid = str(user_id)
    own = uid == str(user.id)
    if own and not preview:
        return _view(user, profiles.ensure_profile(user), user, True)
    try:
        row = profiles._rows([uid], fields=PUBLIC_FIELDS + "," + ",".join(
            field for field in SETTINGS_FIELDS.values() if field not in PUBLIC_FIELDS)).get(uid)
    except APIError as exc:
        _unavailable(exc)
    if not row or row["researcher_visibility"] != "public":
        raise HTTPException(404, "Perfil de pesquisador indisponível.")
    try:
        account = user if own else get_supabase_client().auth.admin.get_user_by_id(uid).user
    except AuthApiError as exc:
        if exc.status != 404:
            raise HTTPException(503, "A identidade do pesquisador está temporariamente indisponível.") from exc
        account = None
    if not account:
        raise HTTPException(404, "Perfil de pesquisador indisponível.")
    return _view(account, row, user, False)


@router.put("/{user_id}/follow")
def follow_researcher(user_id: UUID, user: Account, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    uid, me = str(user_id), str(user.id)
    if uid == me:
        raise HTTPException(422, "Você já pode acessar o próprio perfil na sua conta.")
    if not _rpc("researcher_follow", {"p_follower": me, "p_researcher": uid}):
        raise HTTPException(404, "Perfil de pesquisador indisponível.")
    return _follow_state(uid, me)


@router.delete("/{user_id}/follow")
def unfollow_researcher(user_id: UUID, user: Account, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    uid, me = str(user_id), str(user.id)
    try:
        get_supabase_client().table("researcher_follows").delete().eq("researcher_id", uid).eq("follower_id", me).execute()
        visible = bool(profiles._rows([uid], fields="user_id,researcher_visibility").get(uid, {}).get(
            "researcher_visibility") == "public")
    except APIError as exc:
        _unavailable(exc)
    return _follow_state(uid, me) if visible else {"following": False, "followers": 0}
