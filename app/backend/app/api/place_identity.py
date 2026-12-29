"""Identidade da freguesia: heráldica, referência da Wikipédia e ficha resumida.

Importação (admin) por link, como os livros: prévia → confirmação. As imagens
ficam na origem (Heráldica Cívica) e são exibidas com crédito.
"""
from __future__ import annotations

import unicodedata
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Response
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field
from supabase_auth.types import User

from database import heraldica_civica, wikipedia
from ..core.auth import current_user
from ..core.supabase_client import get_supabase_client
from .places import FIELDS_WITH_STATUS, _status_fallback, _with_parent_names

router = APIRouter(prefix="/api", tags=["place-identity"])
FREGUESIA_KINDS = ("freguesia", "freguesia_atual")
CONCELHO_KINDS = ("concelho", "concelho_atual")
HERALDRY_KINDS = FREGUESIA_KINDS + CONCELHO_KINDS
HERALDRY_CREDIT = {"name": "Heráldica Cívica", "url": "https://www.heraldicacivica.com/"}


def _client():
    return get_supabase_client()


def _missing(exc: APIError) -> bool:
    return exc.code in {"PGRST205", "42P01", "PGRST204", "42703"}


def _unavailable(exc: APIError) -> HTTPException:
    if _missing(exc):
        return HTTPException(503, "A identidade das freguesias aguarda a migração 054 no banco de dados.")
    return HTTPException(502, "Não foi possível acessar a identidade da freguesia.")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _fold(value: str) -> str:
    text = unicodedata.normalize("NFKD", value or "")
    return "".join(ch for ch in text if not unicodedata.combining(ch)).casefold().strip()


def _place(place_id: str) -> dict:
    rows = _client().table("places_expanded").select(FIELDS_WITH_STATUS).eq("id", place_id).limit(1).execute().data or []
    if not rows:
        raise HTTPException(404, "Lugar não encontrado.")
    return _with_parent_names([_status_fallback(rows[0])])[0]


def _heraldry_rows(place_ids: list[str]) -> dict[str, dict]:
    if not place_ids:
        return {}
    rows = _client().table("place_heraldry_expanded").select("*").in_("place_id", place_ids).execute().data or []
    return {row["place_id"]: {**row, "credit": HERALDRY_CREDIT} for row in rows}


def _references(place_ids: list[str]) -> dict[str, dict]:
    if not place_ids:
        return {}
    rows = _client().table("place_references").select("*").in_("place_id", place_ids).eq("kind", "wikipedia").execute().data or []
    return {row["place_id"]: row for row in rows}


def _collections(place_ids: list[str]) -> list[dict]:
    if not place_ids:
        return []
    client = _client()
    collections = client.table("collections").select(
        "id,title,subtitle,book_type,place_id,is_private").in_("place_id", place_ids).execute().data or []
    ids = [row["id"] for row in collections]
    documents = client.table("documents").select("id,collection_id,metadata").in_(
        "collection_id", ids).execute().data or [] if ids else []
    pages = {}
    doc_ids = [row["id"] for row in documents]
    for start in range(0, len(doc_ids), 100):
        for row in client.table("images").select("document_id").in_(
                "document_id", doc_ids[start:start + 100]).limit(20000).execute().data or []:
            pages[row["document_id"]] = pages.get(row["document_id"], 0) + 1
    result = []
    for collection in collections:
        own = [doc for doc in documents if doc["collection_id"] == collection["id"]]
        years = [int(year) for doc in own for year in ((doc.get("metadata") or {}).get("start_year"),
                                                      (doc.get("metadata") or {}).get("end_year")) if year]
        result.append({**collection, "books": len(own), "pages": sum(pages.get(doc["id"], 0) for doc in own),
                       "period": (f"{min(years)}–{max(years)}" if min(years) != max(years) else str(min(years))) if years else ""})
    return sorted(result, key=lambda row: row["title"])


def _profile(places: list[dict]) -> list[dict]:
    ids = [row["id"] for row in places]
    try:
        heraldry, references = _heraldry_rows(ids), _references(ids)
    except APIError as exc:
        if not _missing(exc):
            raise _unavailable(exc) from exc
        heraldry, references = {}, {}
    collections = _collections(ids)
    return [{"place": row, "heraldry": heraldry.get(row["id"]), "wikipedia": references.get(row["id"]),
             "collections": [c for c in collections if c["place_id"] == row["id"]]} for row in places]


@router.get("/places/{place_id}/profile")
def place_profile(place_id: str) -> dict:
    """Ficha da freguesia: identidade (heráldica e Wikipédia) e acervo."""
    return _profile([_place(place_id)])[0]


@router.get("/map/areas/{code}/profile")
def area_profile(code: str) -> dict:
    """Freguesias (atual e históricas) associadas a um código CAOP do mapa."""
    if not code.isdigit() or len(code) != 6:
        raise HTTPException(422, "Código de freguesia inválido.")
    rows = _client().table("places_expanded").select(FIELDS_WITH_STATUS).eq("freguesia_code", code).in_(
        "kind", list(FREGUESIA_KINDS)).execute().data or []
    places = _with_parent_names([_status_fallback(row) for row in rows])
    # A freguesia atual vem primeiro; as históricas (extintas) depois, por nome.
    places.sort(key=lambda row: (row["kind"] != "freguesia_atual", row["name"]))
    return {"code": code, "entries": _profile(places)}


@router.get("/map/heraldry")
def map_heraldry() -> dict:
    """Miniaturas do brasão por código CAOP de freguesia (para o mapa)."""
    try:
        rows = _client().table("place_heraldry").select("place_id,arms_image_url,source_name").not_.is_(
            "arms_image_url", "null").execute().data or []
    except APIError as exc:
        if _missing(exc):
            return {}
        raise _unavailable(exc) from exc
    if not rows:
        return {}
    places = {row["id"]: row for row in _client().table("places").select(
        "id,name,kind,freguesia_code,administrative_status").in_("id", [row["place_id"] for row in rows]).execute().data or []}
    result: dict[str, list[dict]] = {}
    for row in rows:
        place = places.get(row["place_id"])
        if place and place.get("freguesia_code"):
            result.setdefault(place["freguesia_code"], []).append({
                "place_id": place["id"], "name": place["name"], "kind": place["kind"],
                "status": place.get("administrative_status"), "arms_image_url": row["arms_image_url"]})
    for entries in result.values():
        entries.sort(key=lambda item: (item["kind"] != "freguesia_atual", item["name"]))
    return result


class LinkIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    url: str = Field(min_length=10, max_length=600)


def _heraldry_dict(value: heraldica_civica.Heraldry) -> dict:
    data = {key: getattr(value, key) for key in (
        "source_url", "source_name", "orago", "seat", "area_km2", "arms_image_url", "arms_blazon",
        "flag_image_url", "flag_blazon", "opinion_date", "assembly_date", "publication",
        "publication_date", "dgal_registry", "creation_act", "merged_from")}
    for key in ("opinion_date", "assembly_date", "publication_date"):
        data[key] = data[key].isoformat() if data[key] else None
    data["has_official_arms"] = value.has_official_arms
    return data


def _fetch_heraldry(url: str) -> heraldica_civica.Heraldry:
    try:
        return heraldica_civica.fetch(url)
    except heraldica_civica.HeraldicaError as exc:
        raise HTTPException(422, str(exc)) from exc


def _candidates(name: str, kind: str) -> list[dict]:
    """Freguesias ou concelhos (atuais e históricos) cujo nome corresponde ao da ficha."""
    kinds = list(CONCELHO_KINDS if kind == "concelho" else FREGUESIA_KINDS)
    words = sorted((word for word in name.replace(" e ", " ").split() if len(word) > 2), key=len, reverse=True)
    if not words:
        return []
    query = lambda needle: _client().table("places_expanded").select(FIELDS_WITH_STATUS).in_(  # noqa: E731
        "kind", kinds).ilike("name", f"%{needle}%").limit(40).execute().data or []
    # Nome completo primeiro; se nada corresponder, a palavra mais longa (a mais distintiva).
    rows = query(name.strip()) or query(words[0])
    target = _fold(name)
    scored = sorted(_with_parent_names([_status_fallback(row) for row in rows]), key=lambda row: (
        _fold(row["name"]) != target, not _fold(row["name"]).endswith(target), row["name"]))
    return scored[:12]


@router.post("/heraldry/resolve")
def resolve_heraldry(payload: LinkIn) -> dict:
    """Admin: lê a ficha (sem gravar) e sugere a freguesia correspondente."""
    value = _fetch_heraldry(payload.url)
    return {"heraldry": {**_heraldry_dict(value), "kind": value.kind, "credit": HERALDRY_CREDIT},
            "candidates": _candidates(value.source_name, value.kind)}


@router.put("/places/{place_id}/heraldry")
def save_heraldry(place_id: str, payload: LinkIn, user: User = Depends(current_user)) -> dict:
    """Admin: relê a ficha no servidor e grava a heráldica da autarquia."""
    place = _place(place_id)
    if place["kind"] not in HERALDRY_KINDS:
        raise HTTPException(422, "A heráldica é associada a uma freguesia ou a um concelho.")
    value = _fetch_heraldry(payload.url)
    expected = "concelho" if place["kind"] in CONCELHO_KINDS else "freguesia"
    if value.kind != expected:
        raise HTTPException(422, "A página é de um município; associe-a a um concelho."
                            if expected == "concelho" else
                            "A página é de uma freguesia; associe-a a uma freguesia.")
    row = {**_heraldry_dict(value), "place_id": place_id, "source": "heraldica_civica",
           "imported_by": str(user.id), "retrieved_at": _now(), "updated_at": _now()}
    try:
        saved = _client().rpc("save_list_owner", {"target": "place_heraldry", "owner_key": None, "payload": row}).execute().data or []
    except APIError as exc:
        raise _unavailable(exc) from exc
    return {**(saved[0] if saved else row), "credit": HERALDRY_CREDIT}


@router.delete("/places/{place_id}/heraldry", status_code=204)
def delete_heraldry(place_id: str) -> Response:
    try:
        _client().table("place_heraldry").delete().eq("place_id", place_id).execute()
    except APIError as exc:
        raise _unavailable(exc) from exc
    return Response(status_code=204)


def _fetch_wikipedia(url: str) -> wikipedia.WikipediaSummary:
    try:
        return wikipedia.fetch(url)
    except wikipedia.WikipediaError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/wikipedia/resolve")
def resolve_wikipedia(payload: LinkIn) -> dict:
    value = _fetch_wikipedia(payload.url)
    return {"url": value.url, "title": value.title, "extract": value.extract,
            "revision_id": value.revision_id, "language": value.language, "license": value.license}


@router.put("/places/{place_id}/wikipedia")
def save_wikipedia(place_id: str, payload: LinkIn, user: User = Depends(current_user)) -> dict:
    _place(place_id)
    value = _fetch_wikipedia(payload.url)
    row = {"place_id": place_id, "kind": "wikipedia", "url": value.url, "title": value.title,
           "extract": value.extract, "revision_id": value.revision_id, "language": value.language,
           "license": value.license, "imported_by": str(user.id), "retrieved_at": _now()}
    try:
        saved = _client().table("place_references").upsert(row, on_conflict="place_id,kind").execute().data or []
    except APIError as exc:
        raise _unavailable(exc) from exc
    return saved[0] if saved else row


@router.delete("/places/{place_id}/wikipedia", status_code=204)
def delete_wikipedia(place_id: str) -> Response:
    try:
        _client().table("place_references").delete().eq("place_id", place_id).eq("kind", "wikipedia").execute()
    except APIError as exc:
        raise _unavailable(exc) from exc
    return Response(status_code=204)
