from __future__ import annotations

import json
from datetime import date
from typing import Any, Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, ValidationError, model_validator
from postgrest.exceptions import APIError

from ..core.supabase_client import get_supabase_client
from ..core.auth import current_user, require_workspace_admin
from supabase_auth.types import User

router = APIRouter(prefix="/api/places", tags=["places"])

FIELDS = ("id,name,kind,parent_id,freguesia_code,concelho_code,distrito_code,"
          "aliases,valid_from,valid_to,valid_from_precision,valid_to_precision,"
          "latitude,longitude,area_km2,population,perimeter_km,altitude_max_m,"
          "altitude_min_m,notes,created_at,updated_at")
FIELDS_WITH_STATUS = FIELDS.replace("notes,", "administrative_status,notes,")
FIELDS_WITH_PARISH = FIELDS_WITH_STATUS + ",parish_details"


def _client():
    return get_supabase_client()


def _geojson_geometries(value: Any) -> list[Any]:
    if not isinstance(value, dict):
        raise ValueError("O GeoJSON deve ser uma geometria, Feature ou FeatureCollection.")
    if len(json.dumps(value, separators=(",", ":"))) > 2_000_000:
        raise ValueError("O GeoJSON excede o limite de 2 MB.")

    geojson_type = value.get("type")
    if geojson_type == "Feature":
        features = [value]
    elif geojson_type == "FeatureCollection":
        features = value.get("features")
        if not isinstance(features, list):
            raise ValueError("A FeatureCollection precisa conter uma lista de features.")
    elif geojson_type in {"Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon"}:
        features = [{"geometry": value}]
    else:
        raise ValueError("Tipo GeoJSON não suportado.")

    if not features:
        raise ValueError("O GeoJSON precisa conter pelo menos uma geometria.")

    from shapely.geometry import shape

    geometries = []
    for feature in features:
        if not isinstance(feature, dict):
            raise ValueError("Cada feature GeoJSON precisa ser um objeto.")
        geometry = feature.get("geometry")
        if not isinstance(geometry, dict) or geometry.get("type") not in {
            "Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon",
        }:
            raise ValueError("Cada feature precisa conter uma geometria suportada.")
        parsed = shape(geometry)
        if parsed.is_empty or not parsed.is_valid:
            raise ValueError("A geometria GeoJSON está vazia ou é inválida.")
        min_x, min_y, max_x, max_y = parsed.bounds
        if min_x < -180 or max_x > 180 or min_y < -90 or max_y > 90:
            raise ValueError("As coordenadas GeoJSON devem estar em longitude/latitude WGS84.")
        geometries.append(parsed)
    return geometries


def _union_geojson(values: list[Any]) -> dict:
    from shapely.geometry import mapping
    from shapely.ops import unary_union

    geometries = [geometry for value in values for geometry in _geojson_geometries(value)]
    if any(geometry.geom_type not in {"Polygon", "MultiPolygon"} for geometry in geometries):
        raise ValueError("Unir Contornos exige GeoJSON de polígonos nas freguesias históricas.")
    merged = unary_union(geometries)
    if merged.is_empty or not merged.is_valid or merged.geom_type not in {"Polygon", "MultiPolygon"}:
        raise ValueError("A união não produziu um contorno válido.")
    return mapping(merged)


class CemeteryIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    official_name: str | None = Field(None, min_length=1, max_length=200)
    parish_id: UUID
    locality_id: UUID
    successor_id: UUID | None = None
    status: Literal["active", "extinct", "unknown"] = "unknown"
    opened_year: int | None = Field(None, ge=1, le=9999)
    closed_year: int | None = Field(None, ge=1, le=9999)
    area_m2: float | None = Field(None, gt=0, allow_inf_nan=False)
    perimeter: list[tuple[float, float]] = Field(default_factory=list, max_length=500)
    geojson: dict[str, Any] | None = None
    notes: str | None = Field(None, max_length=4000)

    @model_validator(mode="after")
    def validate_history(self):
        if self.opened_year and self.closed_year and self.closed_year < self.opened_year:
            raise ValueError("O encerramento deve ser posterior à abertura.")
        if self.status == "active" and (self.closed_year or self.successor_id):
            raise ValueError("Só um cemitério encerrado pode ter sucessor ou ano de encerramento.")
        if self.perimeter:
            from shapely.geometry import Polygon
            if (len(self.perimeter) < 4 or self.perimeter[0] != self.perimeter[-1]
                    or any(not (-180 <= x <= 180 and -90 <= y <= 90) for x, y in self.perimeter)):
                raise ValueError("Informe um anel fechado de coordenadas [longitude, latitude].")
            shape = Polygon(self.perimeter)
            if not shape.is_valid or not shape.area:
                raise ValueError("O perímetro precisa delimitar uma área sem cruzamentos.")
        if self.geojson is not None:
            _geojson_geometries(self.geojson)
        return self


@router.get("/cemeteries")
def cemeteries(user: User = Depends(current_user)) -> list[dict]:
    from .pages import _select_in
    try:
        rows = _select_in("places", "kind", ["cemiterio"], "id,name,parent_id,notes,cemetery_details", paginate=True)
    except APIError as exc:
        if exc.code in {"42703", "PGRST204"}:
            raise HTTPException(503, "Aplique a migração 083 para abrir o cadastro de cemitérios.") from exc
        raise
    ids = {row["parent_id"] for row in rows}
    ids.update((row.get("cemetery_details") or {}).get("locality_id") for row in rows)
    names = {row["id"]: row["name"] for row in _select_in("places", "id", sorted(ids - {None}), "id,name")}
    return sorted(({**row, "parish_name": names.get(row["parent_id"]),
                    "locality_name": names.get((row.get("cemetery_details") or {}).get("locality_id"))}
                   for row in rows), key=lambda row: row["name"].casefold())


def _save_cemetery(payload: CemeteryIn, cemetery_id: UUID | None = None) -> dict:
    from .pages import _select_in
    refs = {payload.parish_id: {"paroquia"}}
    refs[payload.locality_id] = {"freguesia", "freguesia_atual", "aldeia", "lugar"}
    if payload.successor_id:
        refs[payload.successor_id] = {"cemiterio"}
    rows = _select_in("places", "id", [str(key) for key in refs], "id,kind,name")
    kinds = {row["id"]: row["kind"] for row in rows}
    names = {row["id"]: row["name"] for row in rows}
    if (len(refs) != 2 + bool(payload.successor_id)
            or not all(kinds.get(str(key)) in allowed for key, allowed in refs.items())
            or (cemetery_id is not None and payload.successor_id == cemetery_id)):
        raise HTTPException(422, "Confira a paróquia, o lugar e o cemitério sucessor selecionados.")
    civil_place_id = _cemetery_civil_place(payload.locality_id)
    parish = _client().table("places").select("parent_id").eq("id", str(payload.parish_id)).single().execute().data
    if not civil_place_id or parish.get("parent_id") != civil_place_id:
        raise HTTPException(422, "A paróquia deve estar vinculada à freguesia do cemitério.")
    civil = _client().table("places").select(
        "freguesia_code,concelho_code,distrito_code").eq("id", civil_place_id).single().execute().data
    name = payload.official_name or f"Cemitério de {names[str(payload.locality_id)]}"
    data = {"name": name, "kind": "cemiterio", "parent_id": str(payload.parish_id),
            "freguesia_code": civil.get("freguesia_code"),
            "concelho_code": civil.get("concelho_code"),
            "distrito_code": civil.get("distrito_code"),
            "notes": payload.notes,
            "cemetery_details": payload.model_dump(
                mode="json", exclude={"parish_id", "notes", "geojson"}, exclude_none=True)}
    if payload.geojson is not None:
        data["geojson"] = payload.geojson
    table = _client().table("places")
    query = table.insert(data) if cemetery_id is None else table.update(data).eq("id", str(cemetery_id)).eq("kind", "cemiterio")
    try:
        saved = query.execute().data or []
    except APIError as exc:
        if exc.code in {"42703", "PGRST204"} and payload.geojson is not None:
            raise HTTPException(503, "O GeoJSON do cemitério aguarda a migração 095.") from exc
        raise
    if not saved:
        raise HTTPException(404, "Cemitério não encontrado.")
    return saved[0]


def _cemetery_civil_place(place_id: UUID) -> str | None:
    rows = _client().table("places").select("id,kind,parent_id").eq("id", str(place_id)).limit(1).execute().data or []
    if not rows:
        raise HTTPException(404, "Local não encontrado.")
    place = rows[0]
    for _ in range(8):
        if place["kind"] in {"freguesia", "freguesia_atual"}:
            return place["id"]
        if not place.get("parent_id"):
            break
        parents = _client().table("places").select("id,kind,parent_id").eq("id", place["parent_id"]).limit(1).execute().data or []
        if not parents:
            break
        place = parents[0]
    return None


@router.get("/cemeteries/parish-for-place/{place_id}")
def cemetery_parish_for_place(place_id: UUID, user: User = Depends(current_user)) -> dict:
    civil_place_id = _cemetery_civil_place(place_id)
    parishes = _client().table("places").select("id,name").eq("kind", "paroquia").eq(
        "parent_id", civil_place_id).order("name").execute().data if civil_place_id else []
    return {"parish": parishes[0] if len(parishes) == 1 else None, "parishes": parishes,
            "civil_place_id": civil_place_id}


@router.post("/cemeteries", dependencies=[Depends(require_workspace_admin)])
def create_cemetery(payload: CemeteryIn) -> dict:
    return _save_cemetery(payload)


@router.put("/cemeteries/{cemetery_id}", dependencies=[Depends(require_workspace_admin)])
def update_cemetery(cemetery_id: UUID, payload: CemeteryIn) -> dict:
    return _save_cemetery(payload, cemetery_id)


@router.get("/cemeteries/{cemetery_id}/burials")
def cemetery_burials(cemetery_id: UUID, user: User = Depends(current_user)) -> list[dict]:
    from ..core.archive_access import visible_record_ids
    from .contextualizar import _record_pages
    from .pages import _select_in
    from .persons import _place_key, _profile_context_claims

    mentions = _select_in("record_field_mentions", "place_id", [str(cemetery_id)], "record_id,field_name", paginate=True)
    record_ids = visible_record_ids(user, {row["record_id"] for row in mentions if row["field_name"] == "person_burial_place"})
    record_ids = {row["id"] for row in _select_in("records", "id", sorted(record_ids), "id,record_type") if row["record_type"] == "death"}
    claims, _ = _profile_context_claims([
        {"record_id": rid, "pages": [{"id": pid} for pid in _record_pages(rid)]} for rid in sorted(record_ids)
    ], fields={"deceased_name", "person_burial_place", "burial_datetime", "event_datetime"})
    people = _select_in("record_persons", "record_id", sorted(record_ids), "record_id,person_id,context_mention_id,role,name")
    output = []
    for rid, fields in claims.items():
        deceased = fields.get("deceased_name")
        if not deceased or not any(c.get("place_id") == str(cemetery_id) and c["subjects"] == [deceased["id"]]
                                  for c in fields.get("_death_attributes", [])):
            continue
        matches = [p for p in people if p["record_id"] == rid and p["role"] == "referred"
                   and (p["context_mention_id"] == deceased["id"] or
                        (not p["context_mention_id"] and _place_key(p["name"]) == _place_key(deceased["text"])))]
        linked = matches[0] if len(matches) == 1 else None
        output.append({"record_id": rid, "name": (linked or {}).get("name") or deceased["text"],
                       "person_id": (linked or {}).get("person_id"),
                       "date_detail": (fields.get("burial_datetime") or {}).get("date_detail")})
    return sorted(output, key=lambda row: row["name"].casefold())


def _with_parent_names(rows: list[dict]) -> list[dict]:
    """Enriquece a hierarquia de lugares até o distrito."""
    if not rows:
        return rows
    client = _client()
    by_id = {row["id"]: row for row in rows}
    frontier = [row["parent_id"] for row in rows if row.get("parent_id")]
    ancestors: dict[str, dict] = {}
    visited = set()
    for _depth in range(5):
        current = set(frontier) - visited
        if not current:
            break
        visited.update(current)
        missing = sorted(current - by_id.keys() - ancestors.keys())
        parents = client.table("places").select(
            "id,name,kind,parent_id").in_("id", missing).execute().data or [] if missing else []
        for parent in parents:
            ancestors[parent["id"]] = parent
        frontier = [node["parent_id"] for pid in current
                    if (node := (ancestors.get(pid) or by_id.get(pid))) and node.get("parent_id")]

    def ancestor_of(row: dict, needle: str) -> str | None:
        current = row.get("parent_id")
        seen = set()
        while current and current not in seen:
            seen.add(current)
            node = ancestors.get(current) or by_id.get(current)
            if not node:
                break
            if needle in (node.get("kind") or ""):
                return node.get("name")
            current = node.get("parent_id")
        return None

    parent_names = {pid: node.get("name") for pid, node in (by_id | ancestors).items()}
    return [{**row,
             "parent_name": parent_names.get(row.get("parent_id") or ""),
             "aldeia_name": ancestor_of(row, "aldeia") or ancestor_of(row, "lugar"),
             "freguesia_name": ancestor_of(row, "freguesia"),
             "concelho_name": ancestor_of(row, "concelho"),
             "distrito_name": ancestor_of(row, "distrito")}
            for row in rows]


def place_hierarchy_label(place: dict) -> str:
    parts = (place.get(key) for key in ("name", "aldeia_name", "freguesia_name", "concelho_name", "distrito_name"))
    return ", ".join(dict.fromkeys(filter(None, parts)))


def _status_fallback(row: dict) -> dict:
    if row.get("administrative_status"):
        return row
    kind = row.get("kind") or ""
    status = "active" if kind in {"distrito_atual", "concelho_atual", "freguesia_atual", "regiao_atual"} else (
        "extinct" if kind in {"distrito", "concelho", "freguesia"} and row.get("valid_to") else
        "historical" if kind in {"distrito", "concelho", "freguesia"} else "unknown"
    )
    return {**row, "administrative_status": status}


@router.get("")
def list_places(q: str | None = None, kind: str | None = None,
                limit: int = 100) -> list[dict]:
    """Busca lugares por nome (ou alias) e tipo — autocomplete e listagem."""
    client = _client()
    count = max(1, min(limit, 1000))
    q = q.strip() if q else ""

    def query_for(columns):
        query = client.table("places_expanded").select(columns).order("name").limit(count)
        if kind:
            query = query.eq("kind", kind)
        return query

    def fetch(columns):
        if not q:
            return query_for(columns).execute().data or []
        # Valores enviados em filtros separados suportam vírgulas, parênteses
        # e aspas sem abrir uma expressão lógica do PostgREST.
        names = query_for(columns).ilike("name", f"%{q}%").execute().data or []
        alias = "{" + json.dumps(q, ensure_ascii=False) + "}"
        aliases = query_for(columns).contains("aliases", alias).execute().data or []
        codes = query_for(columns).ilike("parish_details->>code", f"%{q}%").execute().data or [] if columns == FIELDS_WITH_PARISH else []
        return list({row["id"]: row for row in [*names, *aliases, *codes]}.values())

    columns = FIELDS_WITH_PARISH if kind == "paroquia" else FIELDS_WITH_STATUS
    try:
        rows = fetch(columns)
    except APIError as exc:
        if exc.code not in {"PGRST204", "42703"}:
            raise
        columns = FIELDS_WITH_STATUS if kind == "paroquia" else FIELDS
        rows = fetch(columns)
    if q:
        try:
            variants = client.table("place_name_variants").select("place_id").ilike(
                "name", f"%{q}%",
            ).limit(count).execute().data or []
            variant_ids = list({row["place_id"] for row in variants})
            existing = {row["id"] for row in rows}
            missing_ids = [place_id for place_id in variant_ids if place_id not in existing]
            for start in range(0, len(missing_ids), 500):
                batch_ids = missing_ids[start:start + 500]
                extra = client.table("places_expanded").select(columns).in_(
                    "id", batch_ids,
                )
                if kind:
                    extra = extra.eq("kind", kind)
                rows.extend(extra.execute().data or [])
        except APIError as exc:
            if exc.code not in {"PGRST202", "PGRST205", "42P01"}:
                raise
    return _with_parent_names([_status_fallback(row) for row in rows[:count]])


def place_location(place_id: str) -> dict | None:
    """Localização efetiva de uma freguesia: paróquia/concelho/distrito.

    `parish` só é preenchido quando o lugar é do tipo freguesia; os nomes
    administrativos vêm dos ancestrais em `places`."""
    rows = _client().table("places").select(
        "id,name,kind,parent_id").eq("id", place_id).limit(1).execute().data or []
    if not rows:
        return None
    place = _with_parent_names(rows)[0]
    parish = place.get("name") if (place.get("kind") or "").startswith("freguesia") else ""
    return {"place_id": place["id"], "parish": parish or "",
            "municipality": place.get("concelho_name") or "",
            "district": place.get("distrito_name") or ""}


def ecclesiastical_parish(place_id: str | None, civil_name: str = "", municipality: str = "") -> dict | None:
    """Resolve o vínculo eclesiástico, inclusive para livros antigos sem place_id."""
    client = _client()
    if place_id:
        civil_ids = [place_id]
    elif civil_name:
        rows = client.table("places").select("id,name,kind,parent_id,freguesia_code").eq(
            "name", civil_name).in_("kind", ["freguesia", "freguesia_atual"]).execute().data or []
        if municipality:
            rows = [row for row in _with_parent_names(rows)
                    if (row.get("concelho_name") or "").casefold() == municipality.casefold()]
        if not rows or (len(rows) > 1 and (not all(row.get("freguesia_code") for row in rows)
                                         or len({row["freguesia_code"] for row in rows}) > 1)):
            return None
        civil_ids = [row["id"] for row in rows]
    else:
        return None

    links = client.table("place_relationships").select("target_place_id").in_(
        "subject_place_id", civil_ids).eq("relationship_type", "ecclesiastical_parish").execute().data or []
    columns = "id,name,parent_id,aliases"
    linked = client.table("places_expanded").select(columns).eq("kind", "paroquia").in_(
        "id", list({link["target_place_id"] for link in links})).execute().data or [] if links else []
    direct = client.table("places_expanded").select(columns).eq("kind", "paroquia").in_(
        "parent_id", civil_ids).execute().data or []
    matches = {row["id"]: row for row in [*linked, *direct]
               if not row.get("parent_id") or row["parent_id"] in civil_ids}
    return next(iter(matches.values())) if len(matches) == 1 else None


class ParishDetails(BaseModel):
    code: str = Field(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
    category: str | None = Field(default=None, max_length=120)
    jurisdiction: str | None = Field(default=None, max_length=200)
    deanery: str | None = Field(default=None, max_length=200)
    rite: str | None = Field(default=None, max_length=100)
    address: str | None = Field(default=None, max_length=300)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    plus_code: str | None = Field(default=None, max_length=20)
    source_url: HttpUrl | None = None
    locality_id: UUID | None = None

    @model_validator(mode="after")
    def coordinate_pair(self):
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("Informe latitude e longitude em conjunto.")
        return self


class PlaceIn(BaseModel):
    name: str
    kind: str = "lugar"
    parent_id: str | None = None
    freguesia_code: str | None = None
    concelho_code: str | None = None
    distrito_code: str | None = None
    aliases: list[str] | None = None
    valid_from: str | None = None
    valid_to: str | None = None
    valid_from_precision: Literal['exact', 'approx', 'century', 'range'] | None = None
    valid_to_precision: Literal['exact', 'approx', 'century', 'range'] | None = None
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    area_km2: float | None = Field(default=None, ge=0)
    population: int | None = Field(default=None, ge=0)
    notes: str | None = None
    administrative_status: Literal['active', 'extinct', 'historical', 'unknown', 'unida'] | None = None
    parish_details: ParishDetails | None = None
    geojson: dict[str, Any] | None = None

    @model_validator(mode="after")
    def coordinate_pair(self):
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("Informe latitude e longitude em conjunto.")
        if self.geojson is not None:
            _geojson_geometries(self.geojson)
        return self


def _parish_payload(data: dict, current: dict | None = None) -> dict:
    if (current or {}).get("kind") == "paroquia" and data.get("kind", "paroquia") != "paroquia":
        raise HTTPException(422, "A paróquia deve permanecer no cadastro de paróquias.")
    if data.get("kind", (current or {}).get("kind")) != "paroquia":
        raise HTTPException(422, "Os dados eclesiásticos pertencem a uma paróquia.")
    try:
        details = ParishDetails.model_validate(data.get("parish_details", (current or {}).get("parish_details")))
        parent_id = str(UUID(data.get("parent_id") or (current or {}).get("parent_id") or ""))
    except (ValidationError, ValueError, AttributeError) as exc:
        raise HTTPException(422, "Informe um código válido, a freguesia e um par de coordenadas válido quando houver.") from exc
    rows = _client().table("places").select("freguesia_code,concelho_code,distrito_code").eq(
        "id", parent_id).in_("kind", ["freguesia", "freguesia_atual"]).execute().data or []
    if not rows:
        raise HTTPException(422, "Selecione uma freguesia civil cadastrada.")
    if details.locality_id:
        localities = _client().table("places").select("id").eq(
            "id", str(details.locality_id)).in_("kind", ["aldeia", "lugar"]).limit(1).execute().data or []
        if not localities or _cemetery_civil_place(details.locality_id) != parent_id:
            raise HTTPException(422, "Selecione uma aldeia ou lugar vinculado à freguesia civil da paróquia.")
    return {**rows[0], "parent_id": parent_id, "parish_details": details.model_dump(mode="json", exclude_none=True)}


def _payload(payload: PlaceIn | dict, partial: bool = False) -> dict[str, Any]:
    data = payload.model_dump() if isinstance(payload, PlaceIn) else payload
    out: dict[str, Any] = {}
    for key in ("name", "kind", "parent_id", "freguesia_code", "concelho_code",
                "distrito_code", "aliases", "valid_from", "valid_to",
                "valid_from_precision", "valid_to_precision", "latitude",
                "longitude", "area_km2", "population", "notes", "administrative_status", "geojson"):
        if key == "geojson" and data.get(key) is None and not partial:
            continue
        if key == "administrative_status" and data.get(key) is None:
            continue
        if key in data and (not partial or data[key] is not None or key in
                            ("parent_id", "freguesia_code", "concelho_code",
                "distrito_code", "valid_from", "valid_to", "valid_from_precision",
                "valid_to_precision", "latitude", "longitude", "area_km2",
                "population", "notes", "administrative_status", "geojson")):
            value = data[key]
            if isinstance(value, str):
                value = value.strip() or None
            out[key] = value
    return out


@router.post("")
def create_place(payload: PlaceIn, user: User = Depends(current_user)) -> dict:
    if payload.kind == "cemiterio":
        raise HTTPException(422, "Use o cadastro de cemitérios.")
    if not payload.name.strip():
        raise HTTPException(status_code=422, detail="Nome do lugar é obrigatório.")
    if payload.geojson is not None:
        require_workspace_admin(user)
    data = _payload(payload)
    if payload.kind == "paroquia" or payload.parish_details is not None:
        require_workspace_admin(user)
        data.update(_parish_payload(payload.model_dump(mode="json")))
    try:
        rows = _client().rpc("save_list_owner", {"target": "places", "owner_key": None, "payload": data}).execute().data or []
    except APIError as exc:
        if exc.code == "23505" and "parish_details" in data:
            raise HTTPException(409, "Já existe uma paróquia com esse código.") from exc
        if exc.code in {"PGRST204", "42703"} and "parish_details" in data:
            raise HTTPException(503, "O cadastro de paróquias aguarda a migração 079.") from exc
        if exc.code in {"PGRST204", "42703"} and payload.administrative_status:
            raise HTTPException(503, "A edição da situação legal aguarda a migração 033.") from exc
        if exc.code in {"PGRST204", "42703"} and "geojson" in data:
            raise HTTPException(503, "O cadastro de GeoJSON aguarda a migração 095.") from exc
        raise
    if not rows:
        raise HTTPException(status_code=502, detail="Supabase não retornou o lugar.")
    return rows[0]


def _all_rows(table: str, columns: str) -> list[dict]:
    output: list[dict] = []
    batch_size = 1000
    for start in range(0, 100_000, batch_size):
        batch = _client().table(table).select(columns).order("id").range(
            start, start + batch_size - 1,
        ).execute().data or []
        output.extend(batch)
        if len(batch) < batch_size:
            return output
    raise HTTPException(503, "A organização excede o limite de leitura configurado.")


@router.get("/organization")
def get_organization() -> dict:
    """Retorna a hierarquia atual e os vínculos administrativos temporais."""
    try:
        migration_pending = False
        try:
            places = _all_rows("places_expanded", FIELDS_WITH_STATUS)
        except APIError as exc:
            if exc.code not in {"PGRST204", "42703"}:
                raise
            migration_pending = True
            places = _all_rows("places_expanded", FIELDS)
        try:
            relationships = _all_rows(
                "place_relationships",
                "id,subject_place_id,target_place_id,relationship_type,"
                "valid_from_year,valid_to_year,source_reference,notes,created_at,updated_at",
            )
        except APIError as exc:
            if exc.code not in {"PGRST202", "PGRST205", "42P01"}:
                raise
            migration_pending = True
            relationships = []
    except APIError as exc:
        if exc.code in {"PGRST202", "PGRST205", "42P01", "42703"}:
            raise HTTPException(503, "A hierarquia temporal aguarda a migração 033 no banco de dados.") from exc
        raise HTTPException(502, "Não foi possível carregar a organização territorial.") from exc
    try:
        name_variants = _all_rows(
            "place_name_variants",
            "id,place_id,name,name_type,valid_from,valid_to,source_reference,notes,created_at,updated_at",
        )
        name_variants_pending = False
    except APIError as exc:
        if exc.code not in {"PGRST202", "PGRST205", "42P01"}:
            raise HTTPException(502, "Não foi possível carregar as formas de nome.") from exc
        name_variants = []
        name_variants_pending = True
    return {"places": _with_parent_names([_status_fallback(row) for row in places]),
            "relationships": relationships, "name_variants": name_variants,
            "migration_pending": migration_pending,
            "name_variants_pending": name_variants_pending}


@router.get("/geometries")
def place_geometries(concelho_code: str, user: User = Depends(current_user)) -> list[dict]:
    if len(concelho_code) != 4 or not concelho_code.isdigit():
        raise HTTPException(422, "Informe um código CAOP de concelho válido.")
    from .pages import _select_in
    try:
        municipal_places = _select_in(
            "places", "concelho_code", [concelho_code], "id,kind", paginate=True)
        current_ids = [row["id"] for row in municipal_places if row["kind"] == "freguesia_atual"]
        predecessor_ids: list[str] = []
        if current_ids:
            links = _select_in(
                "place_relationships", "target_place_id", current_ids,
                "subject_place_id,target_place_id,relationship_type,valid_from_year", paginate=True)
            predecessor_ids = [
                row["subject_place_id"] for row in links
                if row["relationship_type"] == "administrative_successor"
                and row["valid_from_year"] is not None and row["valid_from_year"] >= 2013
            ]
        place_ids = list({row["id"] for row in municipal_places} | set(predecessor_ids))
        rows = _select_in("places", "id", place_ids, "id,kind,geojson", paginate=True) if place_ids else []
    except APIError as exc:
        if exc.code in {"PGRST204", "42703"}:
            raise HTTPException(503, "O GeoJSON territorial aguarda a migração 095.") from exc
        if exc.code in {"PGRST202", "PGRST205", "42P01"}:
            raise HTTPException(503, "As geometrias históricas aguardam a migração 033.") from exc
        raise HTTPException(502, "Não foi possível carregar as geometrias territoriais.") from exc
    return [row for row in rows if row.get("geojson") is not None]


@router.get("/{place_id}")
def get_place(place_id: str) -> dict:
    try:
        rows = _client().table("places_expanded").select(FIELDS_WITH_STATUS).eq("id", place_id).execute().data or []
    except APIError as exc:
        if exc.code not in {"PGRST204", "42703"}:
            raise
        rows = _client().table("places_expanded").select(FIELDS).eq("id", place_id).execute().data or []
    if not rows:
        raise HTTPException(status_code=404, detail="Lugar não encontrado.")
    return _status_fallback(rows[0])


@router.get("/{place_id}/geometry")
def get_place_geometry(place_id: UUID, user: User = Depends(current_user)) -> dict:
    try:
        rows = _client().table("places").select("id,geojson").eq(
            "id", str(place_id)).limit(1).execute().data or []
    except APIError as exc:
        if exc.code in {"PGRST204", "42703"}:
            raise HTTPException(503, "O GeoJSON territorial aguarda a migração 095.") from exc
        raise HTTPException(502, "Não foi possível carregar o GeoJSON deste lugar.") from exc
    if not rows:
        raise HTTPException(404, "Lugar não encontrado.")
    return {"place_id": rows[0]["id"], "geojson": rows[0].get("geojson")}


NameType = Literal[
    "official_name", "historical_name", "alternative_name", "archive_name", "orago",
]


class PlaceNameVariantIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    place_id: str
    name: str = Field(min_length=1, max_length=300)
    name_type: NameType
    valid_from: date | None = None
    valid_to: date | None = None
    source_reference: str | None = None
    notes: str | None = None


def _validate_name_variant(payload: dict) -> None:
    name = (payload.get("name") or "").strip()
    if not name:
        raise HTTPException(422, "O nome alternativo é obrigatório.")
    start, end = payload.get("valid_from"), payload.get("valid_to")
    if start and end and end < start:
        raise HTTPException(422, "A data final não pode ser anterior à inicial.")
    found = _client().table("places").select("id").eq(
        "id", payload.get("place_id", "")).limit(1).execute().data or []
    if not found:
        raise HTTPException(422, "A unidade territorial selecionada não existe.")


def _name_variant_db_error(exc: APIError) -> HTTPException:
    if exc.code in {"PGRST202", "PGRST205", "42P01", "42703"}:
        return HTTPException(503, "A gestão de nomes aguarda a migration 035 no banco de dados.")
    if exc.code in {"23505", "23P01"}:
        return HTTPException(409, "Esta forma de nome já está cadastrada para a unidade e período.")
    if exc.code in {"23514", "23503", "22P02"}:
        return HTTPException(422, "A forma de nome ou unidade territorial não é válida.")
    return HTTPException(502, "Não foi possível salvar a forma de nome.")


@router.post("/name-variants")
def create_name_variant(payload: PlaceNameVariantIn) -> dict:
    body = payload.model_dump(mode="json")
    _validate_name_variant(body)
    body["name"] = body["name"].strip()
    for key in ("source_reference", "notes"):
        body[key] = body[key].strip() or None if body.get(key) else None
    try:
        rows = _client().table("place_name_variants").insert(body).execute().data or []
    except APIError as exc:
        raise _name_variant_db_error(exc) from exc
    if not rows:
        raise HTTPException(502, "O banco não retornou a forma de nome.")
    return rows[0]


@router.patch("/name-variants/{variant_id}")
def update_name_variant(variant_id: str, changes: dict) -> dict:
    allowed = {"place_id", "name", "name_type", "valid_from", "valid_to",
               "source_reference", "notes"}
    if not changes or not set(changes).issubset(allowed):
        raise HTTPException(422, "Campos de forma de nome inválidos.")
    client = _client()
    try:
        current = client.table("place_name_variants").select(
            "id,place_id,name,name_type,valid_from,valid_to,source_reference,notes"
        ).eq("id", variant_id).limit(1).execute().data or []
    except APIError as exc:
        raise _name_variant_db_error(exc) from exc
    if not current:
        raise HTTPException(404, "Forma de nome não encontrada.")
    body = {**current[0], **changes}
    try:
        validated = PlaceNameVariantIn.model_validate(body).model_dump()
        _validate_name_variant(validated)
        if "name" in changes:
            changes["name"] = changes["name"].strip()
        for key in ("source_reference", "notes"):
            if key in changes:
                changes[key] = changes[key].strip() or None if changes[key] else None
        rows = client.table("place_name_variants").update(changes).eq(
            "id", variant_id).execute().data or []
    except APIError as exc:
        raise _name_variant_db_error(exc) from exc
    except ValueError as exc:
        raise HTTPException(422, "A forma de nome ou período não é válido.") from exc
    if not rows:
        raise HTTPException(404, "Forma de nome não encontrada.")
    return rows[0]


@router.delete("/name-variants/{variant_id}")
def delete_name_variant(variant_id: str) -> dict:
    try:
        rows = _client().table("place_name_variants").delete().eq(
            "id", variant_id).execute().data or []
    except APIError as exc:
        raise _name_variant_db_error(exc) from exc
    if not rows:
        raise HTTPException(404, "Forma de nome não encontrada.")
    return {"deleted": True}


RelationshipType = Literal[
    "administrative_parent", "ecclesiastical_parish", "administrative_successor",
]


class PlaceRelationshipIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subject_place_id: str
    target_place_id: str
    relationship_type: RelationshipType
    valid_from_year: int | None = Field(default=None, ge=1, le=9999)
    valid_to_year: int | None = Field(default=None, ge=1, le=9999)
    source_reference: str | None = None
    notes: str | None = None


def _validate_relationship(payload: dict) -> None:
    start, end = payload.get("valid_from_year"), payload.get("valid_to_year")
    if start and end and end < start:
        raise HTTPException(422, "O ano final não pode ser anterior ao inicial.")
    ids = [payload["subject_place_id"], payload["target_place_id"]]
    rows = _client().table("places").select("id,kind").in_("id", ids).execute().data or []
    by_id = {row["id"]: row["kind"] for row in rows}
    subject, target = by_id.get(ids[0]), by_id.get(ids[1])
    if not subject or not target or ids[0] == ids[1]:
        raise HTTPException(422, "Selecione duas unidades diferentes existentes.")
    relation = payload["relationship_type"]
    valid = (
        (relation == "administrative_parent" and (
            (subject in {"freguesia", "freguesia_atual"} and target in {"concelho", "concelho_atual"})
            or (subject in {"concelho", "concelho_atual"} and target in {"distrito", "distrito_atual", "regiao_atual"})
            or (subject in {"aldeia", "lugar", "quinta", "casal", "sitio", "toponimo", "igreja", "cemiterio"}
                and target in {"freguesia", "freguesia_atual"})
        ))
        or (relation == "ecclesiastical_parish" and subject in {"freguesia", "freguesia_atual"} and target == "paroquia")
        or (relation == "administrative_successor" and (
            (subject == "freguesia" and target == "freguesia_atual")
            or (subject == "concelho" and target == "concelho_atual")
            or (subject == "distrito" and target == "distrito_atual")
        ))
    )
    if not valid:
        raise HTTPException(422, "O vínculo não respeita os níveis da hierarquia territorial.")


def _relationship_db_error(exc: APIError) -> HTTPException:
    if exc.code in {"PGRST202", "PGRST205", "42P01", "42703"}:
        return HTTPException(503, "A gestão de vigências aguarda a migração 033 no banco de dados.")
    if exc.code in {"23P01", "23505"}:
        return HTTPException(409, "Já existe um vínculo do mesmo tipo com período sobreposto.")
    if exc.code in {"23514", "23503", "22P02"}:
        return HTTPException(422, "O vínculo ou seus lugares não são válidos.")
    return HTTPException(502, "Não foi possível salvar o vínculo territorial.")


@router.post("/relationships")
def create_relationship(payload: PlaceRelationshipIn) -> dict:
    body = payload.model_dump()
    _validate_relationship(body)
    try:
        rows = _client().table("place_relationships").insert(body).execute().data or []
    except APIError as exc:
        raise _relationship_db_error(exc) from exc
    if not rows:
        raise HTTPException(502, "O banco não retornou o vínculo.")
    return rows[0]


class HistoricalParishIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=160)
    successor_id: UUID
    valid_to: date | None = None
    successor_year: int | None = Field(default=None, ge=1, le=9999)
    source_reference: str = Field(min_length=1, max_length=500)


@router.post("/historical-parishes", dependencies=[Depends(require_workspace_admin)])
def create_historical_parish(payload: HistoricalParishIn) -> dict:
    client = _client()
    successor_id = str(payload.successor_id)
    successors = client.table("places_expanded").select(FIELDS).eq("id", successor_id).eq(
        "kind", "freguesia_atual").limit(1).execute().data or []
    if not successors or not successors[0].get("parent_id"):
        raise HTTPException(422, "Selecione a freguesia atual que sucedeu à histórica.")
    successor = successors[0]
    name = " ".join(payload.name.split())
    matches = client.table("places_expanded").select(FIELDS_WITH_STATUS).eq("kind", "freguesia").eq(
        "parent_id", successor["parent_id"]).eq("name", name).limit(2).execute().data or []
    if len(matches) > 1:
        raise HTTPException(409, "Há mais de uma freguesia histórica com esse nome no concelho.")
    if matches:
        place = matches[0]
    else:
        place_id = str(uuid5(NAMESPACE_URL, f'lusoancestry:historical-parish:{successor["parent_id"]}:{name.casefold()}'))
        body = {"id": place_id, "name": name, "kind": "freguesia", "parent_id": successor["parent_id"],
                "concelho_code": successor.get("concelho_code"), "distrito_code": successor.get("distrito_code"),
                "administrative_status": "extinct",
                "valid_to": payload.valid_to.isoformat() if payload.valid_to else None}
        client.table("places").upsert(body, on_conflict="id", ignore_duplicates=True).execute()
        place = get_place(place_id)

    links = client.table("place_relationships").select("target_place_id").eq(
        "subject_place_id", place["id"]).eq("relationship_type", "administrative_successor").execute().data or []
    if links and not any(link["target_place_id"] == successor_id for link in links):
        raise HTTPException(409, "A freguesia histórica já tem outra sucessora registrada.")
    if not links:
        try:
            create_relationship(PlaceRelationshipIn(
                subject_place_id=place["id"], target_place_id=successor_id,
                relationship_type="administrative_successor",
                valid_from_year=payload.successor_year or (payload.valid_to.year if payload.valid_to else None),
                source_reference=payload.source_reference,
            ))
        except HTTPException as exc:
            if exc.status_code != 409:
                raise
            # Um pedido simultâneo pode ter gravado o mesmo vínculo.
            matching = client.table("place_relationships").select("id").eq(
                "subject_place_id", place["id"]).eq("target_place_id", successor_id).eq(
                "relationship_type", "administrative_successor").limit(1).execute().data
            if not matching:
                raise
    return _with_parent_names([place])[0]


@router.patch("/relationships/{relationship_id}")
def update_relationship(relationship_id: str, changes: dict) -> dict:
    allowed = {"subject_place_id", "target_place_id", "relationship_type",
               "valid_from_year", "valid_to_year", "source_reference", "notes"}
    if not changes or not set(changes).issubset(allowed):
        raise HTTPException(422, "Campos de vínculo inválidos.")
    client = _client()
    current = client.table("place_relationships").select(
        "id,subject_place_id,target_place_id,relationship_type,valid_from_year,"
        "valid_to_year,source_reference,notes").eq("id", relationship_id).limit(1).execute().data or []
    if not current:
        raise HTTPException(404, "Vínculo não encontrado.")
    body = {**current[0], **changes}
    _validate_relationship(body)
    try:
        rows = client.table("place_relationships").update(changes).eq(
            "id", relationship_id).execute().data or []
    except APIError as exc:
        raise _relationship_db_error(exc) from exc
    if not rows:
        raise HTTPException(404, "Vínculo não encontrado.")
    return rows[0]


@router.delete("/relationships/{relationship_id}")
def delete_relationship(relationship_id: str) -> dict:
    try:
        rows = _client().table("place_relationships").delete().eq(
            "id", relationship_id).execute().data or []
    except APIError as exc:
        raise _relationship_db_error(exc) from exc
    if not rows:
        raise HTTPException(404, "Vínculo não encontrado.")
    return {"deleted": True}


@router.post("/{place_id}/merge-boundaries", dependencies=[Depends(require_workspace_admin)])
def merge_place_boundaries(place_id: UUID) -> dict:
    client = _client()
    current = client.table("places").select("id,kind").eq(
        "id", str(place_id)).limit(1).execute().data or []
    if not current:
        raise HTTPException(404, "Freguesia atual não encontrada.")
    if current[0]["kind"] != "freguesia_atual":
        raise HTTPException(422, "Unir Contornos só está disponível para a freguesia atual sucessora.")
    try:
        links = client.table("place_relationships").select(
            "subject_place_id,valid_from_year").eq("target_place_id", str(place_id)).eq(
            "relationship_type", "administrative_successor").gte("valid_from_year", 2013).execute().data or []
    except APIError as exc:
        if exc.code in {"PGRST202", "PGRST205", "42P01"}:
            raise HTTPException(503, "A união de contornos aguarda a migração 033.") from exc
        raise HTTPException(502, "Não foi possível carregar as freguesias históricas sucessoras.") from exc
    source_ids = sorted({row["subject_place_id"] for row in links})
    if not source_ids:
        raise HTTPException(422, "Não há freguesias históricas unidas depois de 28 de janeiro de 2013.")
    sources = client.table("places").select("id,name,kind,geojson").in_(
        "id", source_ids).execute().data or []
    source_by_id = {row["id"]: row for row in sources}
    if len(source_by_id) != len(source_ids):
        raise HTTPException(422, "Uma das freguesias históricas vinculadas já não existe.")
    if any(source_by_id[source_id]["kind"] != "freguesia" for source_id in source_ids):
        raise HTTPException(422, "O vínculo sucessor não aponta apenas para freguesias históricas.")
    missing = [source_by_id[source_id]["name"] for source_id in source_ids
               if source_by_id[source_id].get("geojson") is None]
    if missing:
        raise HTTPException(422, "Adicione o GeoJSON das freguesias históricas antes de unir: "
                                 + ", ".join(sorted(missing)))
    try:
        merged = _union_geojson([source_by_id[source_id]["geojson"] for source_id in source_ids])
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    try:
        saved = client.table("places").update({"geojson": merged}).eq(
            "id", str(place_id)).execute().data or []
    except APIError as exc:
        if exc.code in {"PGRST204", "42703"}:
            raise HTTPException(503, "A união de contornos aguarda a migração 095.") from exc
        raise HTTPException(502, "Não foi possível guardar o contorno unido.") from exc
    if not saved:
        raise HTTPException(404, "A freguesia atual deixou de existir.")
    return {"place_id": str(place_id), "geojson": merged}


@router.patch("/{place_id}")
def update_place(place_id: str, payload: dict, user: User = Depends(current_user)) -> dict:
    if "geojson" in payload:
        if payload["geojson"] is not None:
            try:
                _geojson_geometries(payload["geojson"])
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
        require_workspace_admin(user)
    data = _payload(payload, partial=True)
    current = get_place(place_id)
    if current["kind"] == "cemiterio" or data.get("kind") == "cemiterio":
        raise HTTPException(422, "Use o cadastro de cemitérios.")
    if current["kind"] == "paroquia" or data.get("kind") == "paroquia" or "parish_details" in payload:
        require_workspace_admin(user)
        if "parish_details" in payload or "kind" in data or "parent_id" in data:
            data.update(_parish_payload({**payload, **data}, current))
    if not data:
        raise HTTPException(status_code=422, detail="Nada para atualizar.")
    try:
        rows = _client().rpc("save_list_owner", {"target": "places", "owner_key": place_id, "payload": data}).execute().data or []
    except APIError as exc:
        if exc.code == "23505" and "parish_details" in data:
            raise HTTPException(409, "Já existe uma paróquia com esse código.") from exc
        if exc.code in {"PGRST204", "42703"} and "parish_details" in data:
            raise HTTPException(503, "O cadastro de paróquias aguarda a migração 079.") from exc
        if exc.code in {"PGRST204", "42703"} and "administrative_status" in data:
            raise HTTPException(503, "A edição da situação legal aguarda a migração 033.") from exc
        if exc.code in {"PGRST204", "42703"} and "geojson" in data:
            raise HTTPException(503, "A edição do GeoJSON aguarda a migração 095.") from exc
        raise
    if not rows:
        raise HTTPException(status_code=404, detail="Lugar não encontrado.")
    return rows[0]
