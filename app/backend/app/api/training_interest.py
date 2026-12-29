from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, StringConstraints

from ..core.auth import require_workspace_admin
from ..core.supabase_client import get_supabase_client

router = APIRouter(tags=["training-interest"])
PAGE_SIZE = 25
TABLE = "training_interest"


def _client():
    return get_supabase_client()


class TrainingInterest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: Annotated[str, StringConstraints(min_length=2, max_length=120)]
    email: Annotated[str, StringConstraints(max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")]
    experience: Annotated[str, StringConstraints(max_length=800)] = ""
    # WEB-05: consentimento explícito ao aviso de privacidade (o formulário envia "true").
    consent: Literal["true", True]


def _unavailable(exc: APIError) -> HTTPException:
    if exc.code in ("PGRST205", "42P01"):
        return HTTPException(503, "Candidaturas indisponíveis: aplique 052_training_interest.sql no Supabase.")
    return HTTPException(503, "Não foi possível registar a candidatura. Tente novamente.")


@router.post("/api/training-interest", status_code=204)
def submit_interest(entry: TrainingInterest) -> Response:
    now = datetime.now(timezone.utc).isoformat()
    email = entry.email.lower()
    try:
        # Uma nova tentativa sem login nunca sobrescreve a candidatura de outra pessoa.
        if not _client().table(TABLE).select("email").eq("email", email).limit(1).execute().data:
            _client().table(TABLE).insert({
                "email": email, "name": entry.name, "experience": entry.experience,
                "submitted_at": now, "consented_at": now,
            }).execute()
    except APIError as exc:
        if exc.code != "23505":
            raise _unavailable(exc) from exc
    return Response(status_code=204)


@router.get("/api/admin/training-interest", dependencies=[Depends(require_workspace_admin)])
def list_interest(response: Response, page: int = Query(1, ge=1, le=1_000_000)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    offset = (page - 1) * PAGE_SIZE
    try:
        rows = _client().table(TABLE).select("email,name,experience,submitted_at").order(
            "submitted_at", desc=True).order("email").range(offset, offset + PAGE_SIZE).execute().data or []
    except APIError as exc:
        raise _unavailable(exc) from exc
    return {"entries": rows[:PAGE_SIZE], "hasNext": len(rows) > PAGE_SIZE}
