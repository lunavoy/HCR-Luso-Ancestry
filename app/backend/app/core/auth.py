import os
from typing import Annotated, Literal

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from supabase_auth.errors import AuthApiError, AuthRetryableError
from supabase_auth.types import User

from .supabase_client import _jwt_role, get_supabase_client
from .table_trace import trace

bearer = HTTPBearer(auto_error=False)


def public_auth_config() -> dict[str, str]:
    url = os.getenv("SUPABASE_URL")
    key = (os.getenv("SUPABASE_PUBLISHABLE_KEY")
           or os.getenv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"))
    if not url or not key or not (key.startswith("sb_publishable_") or _jwt_role(key) == "anon"):
        raise HTTPException(503, "Configure a URL e a chave pública do Supabase Auth no backend.")
    return {"url": url, "publishableKey": key}


def current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> User:
    unauthorized = HTTPException(
        401, "Entre na sua conta para continuar.", headers={"WWW-Authenticate": "Bearer"},
    )
    if not credentials:
        raise unauthorized
    try:
        response = get_supabase_client().auth.get_user(credentials.credentials)
    except AuthRetryableError as exc:
        raise HTTPException(503, "Serviço de autenticação temporariamente indisponível.") from exc
    except AuthApiError as exc:
        if exc.status >= 500:
            raise HTTPException(503, "Serviço de autenticação temporariamente indisponível.") from exc
        raise unauthorized from exc
    if not response or not response.user or response.user.is_anonymous:
        raise unauthorized
    current = trace.get()
    if current is not None:
        current.admin = is_workspace_admin(response.user)
    return response.user


def is_workspace_admin(user: User) -> bool:
    return (user.app_metadata or {}).get("workspace_admin") is True


def contributions_paused(user: User) -> bool:
    return (user.app_metadata or {}).get("workspace_contributions_paused") is True


def require_workspace_admin(user: Annotated[User, Depends(current_user)]) -> None:
    if not is_workspace_admin(user):
        raise HTTPException(403, "Esta operação exige acesso de administrador.")


WorkspaceLevel = Literal["videira", "cacho", "vinho"]


def workspace_level(user: User) -> WorkspaceLevel:
    value = (user.app_metadata or {}).get("workspace_level")
    return value if value in ("cacho", "vinho") else "videira"


_VIDEIRA_ROUTES = {
    ("GET", "/api/imports/sources/{code}"),
    ("GET", "/api/imports/coverage/{place_id}"),
    ("GET", "/api/segmentation/documents/{document_id}"),
    ("GET", "/api/segmentation/pages/{page_id}"),
    ("PUT", "/api/segmentation/pages/{page_id}/items/{item_id}"),
    ("PUT", "/api/segmentation/pages/{page_id}/confirm-all"),
    ("PUT", "/api/segmentation/pages/{page_id}/undo-confirmation"),
    ("POST", "/api/segmentation/documents/{document_id}/complete"),
    ("GET", "/api/documents/{document_id}/records"),
    ("GET", "/api/region-reviews/documents/{document_id}"),
    ("GET", "/api/region-workflow/documents/{document_id}"),
    ("PUT", "/api/region-workflow/pages/{page_id}"),
    ("GET", "/api/contributions"),
    ("PUT", "/api/contributions/visits"),
    ("GET", "/api/workspace"),
    ("GET", "/api/places"),
    ("GET", "/api/stats/dashboard"),
    ("GET", "/api/documents/{document_id}/pages"),
    ("GET", "/api/pages/{page_id}"),
    ("GET", "/api/pages/documents/{document_id}/workflow"),
    ("GET", "/api/pages/{page_id}/annotations"),
    ("GET", "/api/pages/{page_id}/suggestions"),
    ("GET", "/api/pages/{page_id}/review-segment-status"),
    ("GET", "/api/pages/{page_id}/line-review"),
    ("GET", "/api/accuracy/me"),
    ("GET", "/api/pages/{page_id}/workflow-status/history"),
    ("PATCH", "/api/pages/{page_id}/workflow-status"),
    ("GET", "/api/training/reservation"),
    ("GET", "/api/training/preview"),
    ("GET", "/api/training/runs"),
    ("POST", "/api/training/reservation"),
    ("POST", "/api/training/reservation/release"),
    ("PUT", "/api/pages/{page_id}/annotations"),
    # Missão da Videira (docs/human/product/plano-jornada-videira.md) e mapa em modo leitura.
    ("GET", "/api/missions/current"),
    ("GET", "/api/missions/done"),
    ("GET", "/api/missions/example"),
    ("POST", "/api/missions/start"),
    ("POST", "/api/missions/{mission_id}/skip"),
    ("POST", "/api/missions/{mission_id}/advance"),
    ("POST", "/api/missions/{mission_id}/tag"),
    ("PUT", "/api/missions/{mission_id}/basics"),
    ("PUT", "/api/missions/{mission_id}/date"),
    ("GET", "/api/missions/{mission_id}/plaque"),
    # Etapas Segmentar, Lapidar e Contextualizar (docs/human/product/etapas-e-niveis-de-contribuicao.md).
    # A rota é aberta a todos os níveis; o handler confere a operação pedida
    # (ex.: a Videira corrige palavras, mas não confirma a linha inteira).
    ("GET", "/api/segmentar/pages/{page_id}"),
    ("PUT", "/api/segmentar/regions/{region_id}/label"),
    ("GET", "/api/lapidar/records/{record_id}"),
    ("GET", "/api/lapidar/documents/{document_id}/records"),
    ("POST", "/api/lapidar/lines/{line_id}/word"),
    ("POST", "/api/lapidar/lines/{line_id}/suggestion"),
    ("POST", "/api/lapidar/lines/{line_id}/line"),
    ("POST", "/api/lapidar/lines/batch"),
    ("GET", "/api/lapidar/lines/{line_id}/history"),
    ("POST", "/api/lapidar/compare"),
    ("GET", "/api/contextualizar/records/{record_id}"),
    ("GET", "/api/qualidade/criterios"),
    ("GET", "/api/qualidade/registros/{record_id}"),
    ("GET", "/api/persons/directory"),
    ("GET", "/api/persons/name-variants"),
    ("GET", "/api/persons/{person_id}"),
    ("GET", "/api/persons/{person_id}/parish-timeline"),
    ("GET", "/api/records/{record_id}"),
    ("GET", "/api/genealogy/people/{person_id}"),
    ("GET", "/api/genealogy/relationship"),
    ("POST", "/api/contextualizar/records/{record_id}/mentions"),
    ("POST", "/api/contextualizar/mentions/{mention_id}/decision"),
    ("DELETE", "/api/contextualizar/mentions/{mention_id}"),
    ("POST", "/api/contextualizar/records/{record_id}/hypotheses"),
    ("POST", "/api/contextualizar/records/{record_id}/hypotheses/{hypothesis_id}/review"),
    ("GET", "/api/map/stats"),
    ("GET", "/api/map/heraldry"),
    ("GET", "/api/map/areas/{code}/profile"),
    ("GET", "/api/places/{place_id}/profile"),
}

_CACHO_ROUTES = {
    ("POST", "/api/paleography/annotations"),
    ("GET", "/api/paleography/annotations/{glyph_id}"),
    ("PATCH", "/api/paleography/annotations/{glyph_id}"),
    ("DELETE", "/api/paleography/annotations/{glyph_id}"),
    ("GET", "/api/paleography/annotations/{glyph_id}/history"),
    ("GET", "/api/paleography/lines/{line_id}/glyphs"),
    ("GET", "/api/paleography/pages/{page_id}/glyphs"),
    ("POST", "/api/paleography/glyphs/{glyph_id}/process"),
    ("POST", "/api/paleography/glyphs/{glyph_id}/validate"),
    ("GET", "/api/imports/quota"),
    ("POST", "/api/imports/resolve"),
    ("POST", "/api/imports/confirm"),
}

_VINHO_ROUTES = {
    # Perícia: exame do documento físico, exclusivo do nível Vinho.
    ("GET", "/api/pericia/documents/{document_id}"),
    ("GET", "/api/pericia/pages/{page_id}"),
    ("PUT", "/api/pericia/pages/{page_id}"),
    ("POST", "/api/pericia/pages/{page_id}/validate"),
    ("POST", "/api/pericia/pages/{page_id}/marks"),
    ("PATCH", "/api/pericia/marks/{mark_id}"),
    ("DELETE", "/api/pericia/marks/{mark_id}"),
    ("GET", "/api/pericia/pages/{page_id}/history"),
    ("GET", "/api/pages/summary"),
    # Composição e continuidade entre partes do assento.
    ("PUT", "/api/region-reviews/areas/{region_id}"),
    ("POST", "/api/segmentar/records/{record_id}/composition"),
    ("PUT", "/api/records/{record_id}/mentions"),
}


def require_workspace_access(request: Request, user: Annotated[User, Depends(current_user)]) -> None:
    if is_workspace_admin(user):
        return
    route = request.scope.get("route")
    operation = (request.method, getattr(route, "path", None))
    if contributions_paused(user) and request.method != "GET" and operation not in {
        ("PUT", "/api/contributions/visits"),
        ("POST", "/api/training/reservation/release"),
    }:
        raise HTTPException(403, "Suas contribuições estão pausadas pela administração.")
    level = workspace_level(user)
    if not (operation in _VIDEIRA_ROUTES or level in ("cacho", "vinho") and operation in _CACHO_ROUTES
            or level == "vinho" and operation in _VINHO_ROUTES):
        raise HTTPException(403, "Esta área não está disponível para o seu nível.")
