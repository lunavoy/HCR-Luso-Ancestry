"""Evidências documentais, revisão independente e patronato territorial."""
from __future__ import annotations

from datetime import UTC, datetime
from math import isfinite
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field
from shapely.geometry import Polygon
from supabase_auth.types import User

from .genealogy import MISSING_SCHEMA, _person_names
from .pages import _client, _select_in
from .records import _record_pages
from ..core.archive_access import ensure_visible_record, visible_record_ids
from ..core.auth import contributions_paused, current_user, is_workspace_admin, workspace_level

router = APIRouter(prefix="/api/historical", tags=["história documentada"])

KINDS = {
    "family": {"parent", "marriage", "former_spouse", "sibling_of", "grandparent_of", "cousin_of"},
    "social": {"godparent_of", "witness", "compadre", "neighbor", "employer"},
    "documentary": {"co_occurrence"},
    "residence": {"residence"},
    "life_place": {"birth", "relocation", "marriage_place", "death", "burial", "property"},
}
PLACE_KINDS = {"historical_locality", "historical_name", "parish_correspondence", "historical_perimeter"}
RECIPROCAL = {"marriage", "former_spouse", "sibling_of", "cousin_of", "compadre", "neighbor", "co_occurrence"}


class EvidenceIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    kind: Literal["family", "social", "residence", "life_place", "documentary", "historical_locality",
                  "historical_name", "parish_correspondence", "historical_perimeter"]
    relation_type: str | None = Field(None, max_length=50)
    person_id: UUID | None = None
    related_person_id: UUID | None = None
    place_id: UUID | None = None
    related_place_id: UUID | None = None
    record_id: UUID | None = None
    page_id: UUID | None = None
    excerpt: str = Field(min_length=3, max_length=4000)
    source_reference: str | None = Field(None, min_length=3, max_length=500)
    historical_name: str | None = Field(None, min_length=1, max_length=150)
    polygon: list[tuple[float, float]] | None = Field(None, min_length=3, max_length=600)
    start_year: int | None = Field(None, ge=1, le=9999)
    end_year: int | None = Field(None, ge=1, le=9999)
    uncertainty: str | None = Field(None, min_length=3, max_length=500)
    certainty: Literal["explicit", "inferred"]


class DecisionIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    decision: Literal["approved", "rejected"]
    justification: str = Field(min_length=3, max_length=4000)


class PatronCriteriaIn(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    record_coverage: float = Field(ge=0, le=100)
    page_coverage: float = Field(ge=0, le=100)
    records: int = Field(ge=1)
    books: int = Field(ge=0)
    reviews: int = Field(ge=0)
    periods: int = Field(ge=0)
    accuracy: float = Field(ge=0, le=100)
    accuracy_sample: int = Field(ge=0)
    independent: bool


def _error(exc: APIError) -> HTTPException:
    if exc.code in MISSING_SCHEMA:
        return HTTPException(503, "Aplique a migração 078 para usar as evidências históricas e o patronato.")
    if exc.code == "23505":
        return HTTPException(409, "Já existe uma evidência ativa para este vínculo ou identificação.")
    if exc.code in {"23503", "23514", "PT422"}:
        return HTTPException(422, exc.message if exc.code != "23503" else "A fonte ou o destino não existe.")
    if exc.code in {"PT403", "PT404", "PT409"}:
        return HTTPException(int(exc.code[2:]), exc.message)
    raise exc


def _assert_can_write(user: User) -> None:
    if contributions_paused(user):
        raise HTTPException(403, "Suas contribuições estão pausadas pela administração.")


def _can_review(user: User, kind: str) -> bool:
    return is_workspace_admin(user) or kind not in PLACE_KINDS and workspace_level(user) == "vinho"


def _polygon(points: list[tuple[float, float]]) -> dict:
    if any(not isfinite(lon) or not isfinite(lat) or not (-180 <= lon <= 180 and -90 <= lat <= 90) for lon, lat in points):
        raise HTTPException(422, "Informe longitude e latitude válidas em graus decimais.")
    polygon = Polygon(points)
    if not polygon.is_valid or polygon.area <= 0:
        raise HTTPException(422, "Os pontos devem formar um polígono simples, sem cruzamentos.")
    return {"type": "Polygon", "coordinates": [list(polygon.exterior.coords)]}


def _identity(item: dict) -> str:
    a, b = item["person_id"], item["related_person_id"]
    if item["relation_type"] in RECIPROCAL:
        a, b = sorted((a, b))
    parts = [item["kind"], item["relation_type"], a, b, item["place_id"], item["related_place_id"]]
    if item["kind"] in {"residence", "life_place", "historical_perimeter"}:
        parts.extend((item["start_year"], item["end_year"]))
    if item["historical_name"]:
        parts.append(" ".join(item["historical_name"].casefold().split()))
    return "|".join(str(part) if part is not None else "" for part in [*parts, item["certainty"]])


def _visible_sources(user: User, rows: list[dict]) -> list[dict]:
    records = {row["record_id"] for row in rows if row.get("record_id")}
    visible = visible_record_ids(user, records)
    return [row for row in rows if not row.get("record_id") or row["record_id"] in visible]


def village_evidence(user: User, person_ids: list[str]) -> list[dict]:
    try:
        rows = _select_in("historical_evidence", "person_id", person_ids,
            "id,kind,relation_type,person_id,related_person_id,place_id,record_id,start_year,end_year,certainty,validation_status",
            paginate=True)
    except APIError as exc:
        if exc.code in MISSING_SCHEMA:
            return []
        raise
    return _visible_sources(user, [row for row in rows if row["validation_status"] == "approved" and row["certainty"] == "explicit"])


def _enrich(user: User, rows: list[dict]) -> list[dict]:
    people = _person_names({row[column] for row in rows for column in ("person_id", "related_person_id") if row.get(column)}, user)
    places = {place["id"]: place["name"] for place in _select_in("places", "id", sorted({row[column] for row in rows
              for column in ("place_id", "related_place_id") if row.get(column)}), "id,name")}
    decisions = {row["evidence_id"]: row for row in _select_in("historical_evidence_decisions", "evidence_id", [row["id"] for row in rows],
                 "evidence_id,decision,decided_at,justification")}
    authors = {row["user_id"]: row["display_name"] for row in _select_in("workspace_profiles", "user_id",
               sorted({row["created_by"] for row in rows}), "user_id,display_name,researcher_visibility,researcher_show_contributions")
               if row["researcher_visibility"] == "public" and row["researcher_show_contributions"]}
    return [{**{k: v for k, v in row.items() if k not in {"identity_key", "created_by"}},
             "subject_name": people.get(row["person_id"], {}).get("name"),
             "related_person_name": people.get(row["related_person_id"], {}).get("name"),
             "place_name": places.get(row["place_id"]), "related_place_name": places.get(row["related_place_id"]),
             "public_author": ({"id": row["created_by"], "name": authors[row["created_by"]]} if row["created_by"] in authors else None),
             "decision": decisions.get(row["id"]), "own": row["created_by"] == str(user.id),
             "can_review": row["validation_status"] == "pending" and row["created_by"] != str(user.id)
             and _can_review(user, row["kind"]) and not contributions_paused(user)} for row in rows]


@router.post("/evidence", status_code=201)
def submit_evidence(payload: EvidenceIn, user: User = Depends(current_user)) -> dict:
    _assert_can_write(user)
    item = payload.model_dump(mode="json", exclude={"polygon"})
    kind = payload.kind
    if payload.start_year and payload.end_year and payload.end_year < payload.start_year:
        raise HTTPException(422, "O fim do período precisa ser igual ou posterior ao início.")
    if kind in KINDS:
        if payload.relation_type not in KINDS[kind] or not payload.person_id or not payload.record_id:
            raise HTTPException(422, "Informe o tipo de vínculo, a pessoa de origem e o assento que o sustenta.")
        if kind in {"residence", "life_place"}:
            if not payload.place_id or not payload.start_year or payload.related_person_id or (kind == "residence" and not payload.end_year):
                raise HTTPException(422, "Informe a localidade e o período documentado para a pessoa.")
        elif not payload.related_person_id or payload.person_id == payload.related_person_id or payload.place_id:
            raise HTTPException(422, "Selecione duas pessoas diferentes identificadas no assento.")
    elif payload.person_id or payload.related_person_id or not payload.place_id or payload.relation_type:
        raise HTTPException(422, "Selecione uma localidade para esta evidência geográfica.")
    if kind == "parish_correspondence":
        if not payload.related_place_id or payload.place_id == payload.related_place_id:
            raise HTTPException(422, "Selecione a freguesia ou concelho atual relacionado.")
        places = {p["id"]: p for p in _select_in("places", "id", [str(payload.place_id), str(payload.related_place_id)], "id,kind")}
        if places.get(str(payload.related_place_id), {}).get("kind") not in {"freguesia_atual", "concelho_atual"}:
            raise HTTPException(422, "O destino deve ser uma freguesia ou concelho atual do cadastro.")
    elif payload.related_place_id:
        raise HTTPException(422, "A localidade atual vinculada só se aplica à correspondência territorial.")
    if bool(payload.historical_name) != (kind == "historical_name"):
        raise HTTPException(422, "Informe a grafia que aparece na fonte ao propor um topónimo histórico.")
    if kind == "historical_perimeter":
        if not (payload.polygon and payload.source_reference and payload.start_year and payload.end_year and payload.uncertainty):
            raise HTTPException(422, "Informe o mapa de origem, o perímetro, o período e o grau de incerteza.")
        item["geometry"] = _polygon(payload.polygon)
    elif payload.polygon:
        raise HTTPException(422, "O desenho de um polígono só se aplica à delimitação de perímetros.")
    if payload.record_id:
        rid = str(payload.record_id)
        ensure_visible_record(user, rid)
        pages = _record_pages([rid]).get(rid, [])
        if payload.page_id and str(payload.page_id) not in {page["id"] for page in pages}:
            raise HTTPException(422, "A página precisa pertencer ao assento citado.")
        if not payload.page_id:
            if len(pages) != 1:
                raise HTTPException(422, "Selecione a página que contém o trecho citado.")
            item["page_id"] = pages[0]["id"]
        if payload.person_id:
            occurrences = _select_in("record_persons", "record_id", [rid], "person_id", paginate=True, order_columns=("seq",))
            linked = {row["person_id"] for row in occurrences}
            if not {item["person_id"], item["related_person_id"]} - {None} <= linked:
                raise HTTPException(422, "A fonte precisa identificar as pessoas do vínculo.")
    elif payload.page_id or not payload.source_reference:
        raise HTTPException(422, "Informe uma referência documental para a proposta.")
    item.update(created_by=str(user.id), identity_key=_identity(item))
    try:
        rows = _client().table("historical_evidence").insert(item).execute().data or []
        return {"id": rows[0]["id"], "status": "pending"}
    except APIError as exc:
        raise _error(exc) from exc


@router.get("/records/{record_id}/participants")
def evidence_participants(record_id: UUID, user: User = Depends(current_user)) -> list[dict]:
    rid = str(record_id)
    ensure_visible_record(user, rid)
    people = _select_in("record_persons", "record_id", [rid], "person_id,name", paginate=True, order_columns=("seq",))
    return list({row["person_id"]: {"id": row["person_id"], "name": row["name"]} for row in people if row.get("person_id")}.values())


@router.get("/evidence")
def evidence_for_subject(person: UUID | None = None, place: UUID | None = None,
                         offset: int = Query(0, ge=0), user: User = Depends(current_user)) -> list[dict]:
    if bool(person) == bool(place):
        raise HTTPException(422, "Selecione uma pessoa ou localidade.")
    client = _client()
    admin = is_workspace_admin(user)

    def subject_query():
        query = client.table("historical_evidence").select("*")
        states = "in.(approved,pending)" if person and workspace_level(user) == "vinho" else "eq.approved"
        visibility = f"validation_status.{states},created_by.eq.{user.id}"
        if person:
            subjects = f"person_id.eq.{person},related_person_id.eq.{person}"
            query = query.or_(subjects if admin else f"and(or({subjects}),or({visibility}))")
        else:
            query = query.eq("place_id", str(place)).is_("person_id", "null")
            if not admin:
                query = query.or_(visibility)
        return query.order("created_at", desc=True).order("id")

    try:
        readable = []
        start = 0
        while len(readable) < offset + 50:
            batch = subject_query().range(start, start + 199).execute().data or []
            readable.extend(_visible_sources(user, batch))
            if len(batch) < 200:
                break
            start += 200
        return _enrich(user, readable[offset:offset + 50])
    except APIError as exc:
        raise _error(exc) from exc


@router.post("/evidence/{evidence_id}/decision", status_code=204)
def decide_evidence(evidence_id: UUID, payload: DecisionIn, user: User = Depends(current_user)) -> None:
    _assert_can_write(user)
    try:
        rows = _select_in("historical_evidence", "id", [str(evidence_id)], "kind,record_id")
        if not rows or not _visible_sources(user, rows):
            raise HTTPException(404, "Evidência não encontrada.")
        if not _can_review(user, rows[0]["kind"]):
            raise HTTPException(403, "Você não tem permissão para validar este tipo de evidência.")
        _client().rpc("decide_historical_evidence", {"p_evidence": str(evidence_id), "p_reviewer": str(user.id),
            "p_decision": payload.decision, "p_justification": payload.justification}).execute()
    except APIError as exc:
        raise _error(exc) from exc
    if payload.decision == "approved":
        from .village import invalidate_cache

        invalidate_cache()


def list_patronage(researcher_id: str | None = None, parish_id: str | None = None) -> list[dict]:
    if not (researcher_id or parish_id):
        raise ValueError("Filtro de patronato obrigatório")
    try:
        query = _client().table("parish_patronages").select("researcher_id,parish_id,earned_at,criteria,contributions")
        if researcher_id:
            query = query.eq("researcher_id", researcher_id)
        if parish_id:
            query = query.eq("parish_id", parish_id)
        rows = query.order("earned_at").execute().data or []
    except APIError as exc:
        if exc.code in MISSING_SCHEMA:
            return []
        raise
    places = {row["id"]: row["name"] for row in _select_in("places", "id", sorted({p["parish_id"] for p in rows}), "id,name")}
    books = {book["id"] for row in rows for book in row["contributions"].get("books", [])}
    from .workspace import _private_collection_ids

    private = _private_collection_ids() if books else set()
    public_books = {book["id"] for book in _select_in("documents", "id", sorted(books), "id,collection_id")
                    if book.get("collection_id") not in private}
    return [{**row, "parish_name": places.get(row["parish_id"]),
             "contributions": {**{k: v for k, v in row["contributions"].items() if k not in {"record_ids", "books"}},
                               "books": [book for book in row["contributions"].get("books", []) if book["id"] in public_books]}}
            for row in rows]


def _patron_admin(user: User, parish: UUID) -> None:
    if not is_workspace_admin(user):
        raise HTTPException(403, "Esta operação exige acesso de administrador.")
    rows = _select_in("places", "id", [str(parish)], "id,kind")
    if not rows or rows[0]["kind"] not in {"freguesia", "freguesia_atual"}:
        raise HTTPException(404, "Freguesia não encontrada.")


@router.get("/parishes/{parish}/criteria")
def get_patron_criteria(parish: UUID, user: User = Depends(current_user)) -> dict | None:
    _patron_admin(user, parish)
    try:
        rows = _select_in("parish_patronage_criteria", "parish_id", [str(parish)], "criteria")
        return rows[0]["criteria"] if rows else None
    except APIError as exc:
        raise _error(exc) from exc


@router.put("/parishes/{parish}/criteria")
def set_patron_criteria(parish: UUID, payload: PatronCriteriaIn, user: User = Depends(current_user)) -> dict:
    _patron_admin(user, parish)
    _assert_can_write(user)
    if payload.accuracy and not payload.accuracy_sample:
        raise HTTPException(422, "Informe o tamanho mínimo da amostra para exigir precisão.")
    criteria = payload.model_dump()
    try:
        _client().table("parish_patronage_criteria").upsert({"parish_id": str(parish), "criteria": criteria,
            "updated_by": str(user.id), "updated_at": datetime.now(UTC).isoformat()}).execute()
    except APIError as exc:
        raise _error(exc) from exc
    return criteria


@router.post("/parishes/{parish}/researchers/{researcher}")
def evaluate_patron(parish: UUID, researcher: UUID, award: bool = False, user: User = Depends(current_user)) -> dict:
    _patron_admin(user, parish)
    _assert_can_write(user)
    try:
        return _client().rpc("evaluate_parish_patronage", {"p_parish": str(parish), "p_researcher": str(researcher),
            "p_reviewer": str(user.id), "p_award": award}).execute().data
    except APIError as exc:
        raise _error(exc) from exc
