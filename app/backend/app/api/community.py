"""Fórum autenticado, com referências ao acervo e moderação auditável."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from supabase_auth.types import User

from ..core.auth import contributions_paused, current_user, is_workspace_admin
from ..core.supabase_client import get_supabase_client


def _private_response(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/api/community", tags=["community"], dependencies=[Depends(_private_response)])
Account = Annotated[User, Depends(current_user)]
Kind = Literal["document", "page", "record", "place", "person", "relationship", "researcher"]
Filter = Literal["recent", "unanswered", "discussion", "answered", "mine", "following"]
Category = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40,
                                            pattern=r"^[a-z0-9-]+$")]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=4, max_length=160)]
Body = Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=12000)]
ReplyBody = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=8000)]
Tag = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=30)]
REFERENCE_FIELDS = ("document", "page", "record", "place", "person", "relationship", "researcher")
REFERENCE_VIEW = "community_reference_options"
CARD_VIEW = "community_discussion_cards"
REPLY_VIEW = "community_visible_replies"


class ForumInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DiscussionInput(ForumInput):
    title: Title
    body: Body
    category_key: Category
    tags: list[Tag] = Field(default_factory=list, max_length=6)
    request_id: UUID
    document_id: UUID | None = None
    page_id: UUID | None = None
    record_id: UUID | None = None
    place_id: UUID | None = None
    person_id: UUID | None = None
    relationship_id: UUID | None = None
    researcher_id: UUID | None = None

    @field_validator("tags")
    @classmethod
    def unique_tags(cls, tags: list[str]) -> list[str]:
        return list(dict.fromkeys(tag.lower() for tag in tags))


class ReplyInput(ForumInput):
    body: ReplyBody
    request_id: UUID
    parent_id: UUID | None = None
    record_id: UUID | None = None


class SolutionInput(ForumInput):
    reply_id: UUID | None


class ReportInput(ForumInput):
    reply_id: UUID | None = None
    reason: Literal["spam", "inadequado", "privacidade", "outro"]
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] = ""


class ModerationInput(ForumInput):
    action: Literal["hide", "restore", "close", "open", "categorize", "dismiss_report"]
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=500)]
    reply_id: UUID | None = None
    report_id: UUID | None = None
    category_key: Category | None = None


def _db():
    return get_supabase_client()


def _execute(query):
    try:
        return query.execute().data
    except APIError as exc:
        if exc.code in {"42P01", "42883", "PGRST202", "PGRST205"}:
            raise HTTPException(503, "A Comunidade aguarda a aplicação da migração 076.") from exc
        if exc.code == "P0002":
            raise HTTPException(404, exc.message) from exc
        if exc.code == "42501":
            raise HTTPException(403, "Você não tem permissão para esta ação.") from exc
        if exc.code == "23514":
            raise HTTPException(409, exc.message if not exc.message.startswith("new row") else "Dados inválidos.") from exc
        if exc.code == "23503":
            raise HTTPException(422, "A categoria ou uma das referências deixou de existir.") from exc
        if exc.code == "23505":
            raise HTTPException(409, "Esta publicação já foi enviada.") from exc
        raise


def _rpc(name: str, **values):
    return _execute(_db().rpc(f"community_{name}", {
        key: str(value) if isinstance(value, UUID) else value for key, value in values.items()
    }))


def _first(query) -> dict | None:
    rows = _execute(query.limit(1)) or []
    return rows[0] if rows else None


def _moderator(user: User) -> bool:
    return is_workspace_admin(user) or (user.app_metadata or {}).get("workspace_community_moderator") is True


def _require_moderator(user: User) -> None:
    if not _moderator(user):
        raise HTTPException(403, "Esta ação exige acesso à moderação.")


def _require_posting(user: User) -> None:
    if contributions_paused(user) and not is_workspace_admin(user):
        raise HTTPException(403, "Suas contribuições estão pausadas pela administração.")


def _authors(ids) -> dict[str, dict]:
    user_ids = sorted({str(uid) for uid in ids if uid})
    if not user_ids:
        return {}
    from .researchers import author_cards

    return author_cards(user_ids)


def _thread(discussion_id: UUID, *, include_hidden: bool = False) -> dict:
    query = _db().table(CARD_VIEW).select("*").eq("id", str(discussion_id))
    if not include_hidden:
        query = query.is_("hidden_at", "null")
    row = _first(query)
    if not row:
        raise HTTPException(404, "Discussão indisponível.")
    return row


def _reference(row: dict) -> dict:
    return {key: row.get(key) for key in ("kind", "id", "label", "context", "document_id", "record_id", "person_id")}


def _researcher_reference(author: dict) -> dict:
    return _reference({"kind": "researcher", "id": author["userId"], "label": author["displayName"],
                       "context": (author.get("primarySpecialty") or {}).get("label", "")})


def _get_reference(kind: Kind, reference_id: UUID | str, document_id: UUID | str | None = None) -> dict:
    if kind == "researcher":
        author = _authors([reference_id]).get(str(reference_id))
        if author and author["profileVisible"]:
            return _researcher_reference(author)
    else:
        query = _db().table(REFERENCE_VIEW).select("*").eq("kind", kind).eq("id", str(reference_id))
        if document_id and kind in {"page", "record", "relationship"}:
            query = query.eq("document_id", str(document_id))
        row = _first(query.order("record_id"))
        if row:
            return _reference(row)
    raise HTTPException(404, "Referência indisponível. Consulte os documentos do acervo compartilhado.")


def _views(discussions: list[dict], replies: list[dict] | None = None) -> tuple[dict, dict]:
    people = _authors(
        [d.get(key) for d in discussions for key in ("author_id", "researcher_id")]
        + [r.get("author_id") for r in replies or []]
    )
    ids = {d[f"{kind}_id"] for d in discussions for kind in REFERENCE_FIELDS if kind != "researcher" and d.get(f"{kind}_id")}
    ids.update(r["record_id"] for r in replies or [] if r.get("record_id"))
    references = {}
    if ids:
        for row in _execute(_db().table(REFERENCE_VIEW).select("*").in_("id", sorted(ids)).order("record_id")) or []:
            document = row.get("document_id") if row["kind"] == "relationship" else None
            references.setdefault((row["kind"], row["id"], document), _reference(row))
    for author in people.values():
        if author["profileVisible"]:
            references[("researcher", author["userId"], None)] = _researcher_reference(author)
    return people, references


def _discussion_view(row: dict, authors: dict, references: dict, *, detail: bool = False) -> dict:
    body = row["body"]
    excerpt = " ".join(body.split())
    if len(excerpt) > 230:
        excerpt = excerpt[:230].rstrip() + "…"
    result = {key: row.get(key) for key in ("id", "title", "category_key", "category_name", "created_at", "reply_count",
                                            "status", "tags", "accepted_reply_id", "closed_at", "hidden_at")}
    result["author"] = authors.get(row["author_id"])
    result["excerpt"] = excerpt
    result["references"] = [ref for kind in REFERENCE_FIELDS if (ref := references.get(
        (kind, row.get(f"{kind}_id"), row["document_id"] if kind == "relationship" else None)))]
    if detail:
        result["body"] = body
    return result


def _reply_view(row: dict, authors: dict, references: dict) -> dict:
    return {**{key: row.get(key) for key in ("id", "parent_id", "body", "created_at", "hidden_at", "hidden")},
            "author": authors.get(row["author_id"]), "reference": references.get(("record", row["record_id"], None))}


@router.get("/categories")
def categories(user: Account) -> list[dict]:
    return _execute(_db().table("community_categories").select("key,name").order("sort_order")) or []


@router.get("/references")
def find_references(user: Account, kind: Kind, q: str = Query("", max_length=120),
                    document_id: UUID | None = None, record_id: UUID | None = None) -> list[dict]:
    if kind == "researcher":
        raise HTTPException(400, "Pesquise os pesquisadores no diretório.")
    if (kind in {"page", "record"} and not document_id and not q.strip()
            or kind == "relationship" and not record_id):
        return []
    return [_reference(row) for row in _rpc("find_references", p_kind=kind, p_query=q.strip(),
                                           p_document=document_id, p_record=record_id) or []]


@router.get("/references/{kind}/{reference_id}")
def reference(user: Account, kind: Kind, reference_id: UUID) -> dict:
    return _get_reference(kind, reference_id)


@router.get("/discussions")
def list_discussions(user: Account, q: str = Query("", max_length=120), category: str = Query("", max_length=40),
                     filter: Filter = "recent", author_id: UUID | None = None,
                     reference_kind: Kind | None = None, reference_id: UUID | None = None,
                     offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=50)) -> dict:
    if author_id and str(author_id) != str(user.id):
        author = _authors([author_id]).get(str(author_id)) or {}
        if not author.get("showContributions"):
            return {"items": [], "has_more": False}
    rows = _rpc("list_discussions", p_user=str(user.id), p_query=q.strip(), p_category=category, p_filter=filter,
                p_author=author_id, p_reference_kind=reference_kind or "", p_reference_id=reference_id,
                p_offset=offset, p_limit=limit + 1) or []
    visible = rows[:limit]
    authors, references = _views(visible)
    return {"items": [_discussion_view(row, authors, references) for row in visible], "has_more": len(rows) > limit}


@router.post("/discussions", status_code=201)
def create_discussion(payload: DiscussionInput, user: Account) -> dict:
    _require_posting(user)
    values = payload.model_dump(mode="json", exclude={"request_id"})
    document = payload.document_id
    for kind in REFERENCE_FIELDS:
        value = values[f"{kind}_id"]
        if value:
            ref = _get_reference(kind, value, document)
            if ref["document_id"]:
                document = ref["document_id"]
    values["document_id"] = str(document) if document else None
    from .profiles import ensure_profile

    ensure_profile(user)
    thread_id = _rpc("create_discussion", p_user=str(user.id), p_request=payload.request_id, p_payload=values)
    return {"id": thread_id}


@router.get("/discussions/{discussion_id}")
def get_discussion(discussion_id: UUID, user: Account, offset: int = Query(0, ge=0), focus: UUID | None = None) -> dict:
    can_moderate = _moderator(user)
    row = _thread(discussion_id, include_hidden=can_moderate)
    query = _db().table(REPLY_VIEW).select("*").eq("discussion_id", str(discussion_id)).eq("source_visible", True)
    if not can_moderate:
        query = query.eq("hidden", False)
    replies = _execute(query.order("created_at").order("id").range(offset, offset + 30)) or []
    has_more = len(replies) > 30
    replies = replies[:30]
    solution = None
    if row["accepted_reply_id"]:
        solution = _first(_db().table(REPLY_VIEW).select("*").eq("id", row["accepted_reply_id"]).eq("source_visible", True).eq("hidden", False))
    focused = None
    if focus and str(focus) != row["accepted_reply_id"] and all(reply["id"] != str(focus) for reply in replies):
        focus_query = _db().table(REPLY_VIEW).select("*").eq("discussion_id", str(discussion_id))
        focus_query = focus_query.eq("id", str(focus)).eq("source_visible", True)
        if not can_moderate:
            focus_query = focus_query.eq("hidden", False)
        focused = _first(focus_query)
    authors, references = _views([row], replies + [item for item in (solution, focused) if item])
    follows = _first(_db().table("community_follows").select("discussion_id")
                     .eq("discussion_id", str(discussion_id)).eq("user_id", str(user.id)))
    can_post = not contributions_paused(user) or is_workspace_admin(user)
    is_visible = row["hidden_at"] is None
    return {
        "discussion": _discussion_view(row, authors, references, detail=True),
        "replies": [_reply_view(reply, authors, references) for reply in replies],
        "solution": _reply_view(solution, authors, references) if solution else None,
        "focused_reply": _reply_view(focused, authors, references) if focused else None,
        "has_more": has_more,
        "following": bool(follows),
        "you": str(user.id),
        "can_reply": can_post and is_visible and row["closed_at"] is None,
        "can_solve": is_visible and ((can_post and row["author_id"] == str(user.id)) or can_moderate),
        "can_moderate": can_moderate,
    }


@router.post("/discussions/{discussion_id}/replies", status_code=201)
def add_reply(discussion_id: UUID, payload: ReplyInput, user: Account) -> dict:
    _require_posting(user)
    reply_id = _rpc("add_reply", p_discussion=discussion_id, p_user=str(user.id), p_request=payload.request_id,
                    p_body=payload.body, p_parent=payload.parent_id, p_record=payload.record_id)
    return {"id": reply_id}


@router.put("/discussions/{discussion_id}/solution")
def set_solution(discussion_id: UUID, payload: SolutionInput, user: Account) -> dict:
    if not _moderator(user):
        _require_posting(user)
    _rpc("set_solution", p_discussion=discussion_id, p_reply=payload.reply_id, p_actor=str(user.id),
         p_moderator=_moderator(user))
    return {"saved": True}


@router.put("/discussions/{discussion_id}/follow")
def follow(discussion_id: UUID, user: Account) -> dict:
    _thread(discussion_id)
    _execute(_db().table("community_follows").upsert({"user_id": str(user.id), "discussion_id": str(discussion_id)},
                                                     on_conflict="user_id,discussion_id", ignore_duplicates=True))
    return {"following": True}


@router.delete("/discussions/{discussion_id}/follow")
def unfollow(discussion_id: UUID, user: Account) -> dict:
    _execute(_db().table("community_follows").delete().eq("user_id", str(user.id)).eq("discussion_id", str(discussion_id)))
    return {"following": False}


@router.post("/discussions/{discussion_id}/reports", status_code=201)
def report(discussion_id: UUID, payload: ReportInput, user: Account) -> dict:
    _thread(discussion_id)
    if payload.reply_id and not _first(_db().table(REPLY_VIEW).select("id").eq("id", str(payload.reply_id))
                                      .eq("discussion_id", str(discussion_id)).eq("hidden", False).eq("source_visible", True)):
        raise HTTPException(404, "Resposta indisponível.")
    values = {**payload.model_dump(mode="json"), "reporter_id": str(user.id), "discussion_id": str(discussion_id)}
    _execute(_db().table("community_reports").upsert(
        values, on_conflict="discussion_id,reply_id,reporter_id", ignore_duplicates=True))
    return {"saved": True}


@router.get("/capabilities")
def capabilities(user: Account) -> dict:
    return {"can_moderate": _moderator(user)}


@router.get("/reports")
def list_reports(user: Account, offset: int = Query(0, ge=0)) -> list[dict]:
    _require_moderator(user)
    return _execute(_db().table("community_moderation_queue").select("*").order("created_at").range(offset, offset + 29)) or []


@router.get("/moderation/history")
def moderation_history(user: Account, offset: int = Query(0, ge=0)) -> list[dict]:
    _require_moderator(user)
    return _execute(_db().table("community_moderation_history").select("*").order("created_at", desc=True)
                    .order("id").range(offset, offset + 29)) or []


@router.post("/discussions/{discussion_id}/moderation")
def moderate(discussion_id: UUID, payload: ModerationInput, user: Account) -> dict:
    _require_moderator(user)
    _rpc("moderate", p_discussion=discussion_id, p_actor=str(user.id), p_action=payload.action, p_reason=payload.reason,
         p_reply=payload.reply_id, p_report=payload.report_id, p_category=payload.category_key)
    return {"saved": True}


@router.get("/notifications")
def notifications(user: Account, offset: int = Query(0, ge=0)) -> list[dict]:
    return _execute(_db().table("community_alerts").select("id,kind,created_at,read_at,reply_id,discussion_id,title")
                    .eq("user_id", str(user.id)).order("created_at", desc=True).range(offset, offset + 19)) or []


@router.put("/notifications/{notification_id}")
def mark_notification_read(notification_id: UUID, user: Account) -> dict:
    _execute(_db().table("community_notifications").update({"read_at": datetime.now(timezone.utc).isoformat()})
             .eq("id", str(notification_id)).eq("user_id", str(user.id)).is_("read_at", "null"))
    return {"saved": True}
