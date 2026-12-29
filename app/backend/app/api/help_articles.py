from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from postgrest.exceptions import APIError
from pydantic import BaseModel, Field, HttpUrl, StringConstraints
from supabase_auth.types import User

from ..core.auth import current_user, is_workspace_admin, require_workspace_admin
from ..core.supabase_client import get_supabase_client

router = APIRouter(prefix="/api/help-articles", tags=["help"])
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]


class Resource(BaseModel):
    kind: Literal["source", "image"]
    title: Title
    url: HttpUrl


class Article(BaseModel):
    id: UUID | None = None
    updated_at: datetime | None = None
    title: Title
    category: Title
    body: str = Field(max_length=50000)
    published: bool
    resources: list[Resource] = Field(max_length=100)


@router.get("")
def articles(response: Response, user: Annotated[User, Depends(current_user)]):
    response.headers["Cache-Control"] = "private, no-store"
    query = get_supabase_client().table("help_articles").select(
        "*,resources:help_resources(kind,title,url,position)"
    )
    if not is_workspace_admin(user):
        query = query.eq("published", True)
    rows = query.order("updated_at", desc=True).order("title").execute().data
    for row in rows:
        row["resources"].sort(key=lambda item: item.pop("position"))
    return rows


@router.post("", dependencies=[Depends(require_workspace_admin)])
def save_article(article: Article):
    if article.published and (not article.body.strip() or not any(
        item.kind == "source" for item in article.resources
    )):
        raise HTTPException(422, "Para publicar, inclua o texto e pelo menos uma fonte.")
    try:
        result = get_supabase_client().rpc("save_help_article", {
            "article": article.model_dump(mode="json")
        }).execute()
    except APIError as exc:
        if exc.code == "PT409":
            raise HTTPException(409, "O artigo mudou. Copie suas alterações e recarregue a página.") from exc
        raise
    return {"id": result.data}
