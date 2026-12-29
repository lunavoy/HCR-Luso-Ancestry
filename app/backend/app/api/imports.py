from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from postgrest.exceptions import APIError
from urllib.parse import urlparse
from typing import Literal
from uuid import UUID


from database.digitarq import (
    DigitArqError, DigitArqDocument, doc_id_from_url, fetch_document,
    parse_reference_code, series_record_type,
)
from database.archeevo import (
    ArcheevoError, ArcheevoDocument, description_id_from_url,
    fetch_document as fetch_archeevo_document,
)

from supabase_auth.types import User

from ..core.auth import current_user, is_workspace_admin
from ..core.collection_naming import book_title, canonical_book_type, collection_title
from ..core.supabase_client import get_supabase_client
from .pages import with_image_urls
from .places import _with_parent_names

router = APIRouter(prefix="/api/imports", tags=["imports"])

ARCHEEVO_HOST = "pesquisa.auc.uc.pt"


def _client():
    return get_supabase_client()


class ResolveIn(BaseModel):
    url: str


class ConfirmPage(BaseModel):
    file_id: str
    filename: str
    frame_label: str = ""
    page_number: int
    source_url: str
    thumbnail_url: str = ""


class ConfirmIn(BaseModel):
    person_code: str | None = Field(None, pattern=r"^[A-Z0-9]{8}$")
    event: Literal["birth", "marriage", "death"] | None = None
    provider: str = Field(default="digitarq", pattern=r"^(digitarq|archeevo)$")
    doc_id: str = Field(pattern=r"^(?:[0-9a-f]{32}|[1-9][0-9]{0,11})$")
    # Ignorados: a coleção (tipo + freguesia) e o título do livro são calculados.
    collection_id: str | None = None
    title: str | None = None
    record_type: str | None = None
    start_year: int | None = Field(default=None, ge=1, le=9999)
    end_year: int | None = Field(default=None, ge=1, le=9999)
    unit_code: str | None = None
    place_id: str | None = None       # freguesia (IMP-01.02)
    parish: str = ""
    municipality: str = ""
    district: str = ""
    notes: str = ""
    book_number: str | None = None        # IMP-03: opcional
    conservation_state: str | None = None # IMP-03: opcional
    pages: list[ConfirmPage] = Field(min_length=1)


def _place_row(place_id: str) -> dict | None:
    rows = _client().table("places").select(
        "id,name,kind,parent_id").eq("id", place_id).limit(1).execute().data or []
    if not rows:
        return None
    return _with_parent_names(rows)[0]


def _place_location(place: dict) -> dict:
    return {
        "place_id": place["id"],
        "parish": place.get("name") or "",
        "municipality": place.get("concelho_name") or "",
        "district": place.get("distrito_name") or "",
    }


def _suggested_place(parts: dict) -> dict | None:
    """Resolve fundo do código arquivístico → freguesia já curada em
    `archival_funds.place_id` (IMP-01.02)."""
    if not (parts["archive"] and parts["fund"]):
        return None
    archives = _client().table("archives").select("id").eq(
        "code", parts["archive"]).limit(1).execute().data or []
    if not archives:
        return None
    funds = _client().table("archival_funds").select("id,place_id").eq(
        "archive_id", archives[0]["id"]).eq(
        "group_code", parts["group"] or "PRQ").eq(
        "code", parts["fund"]).limit(1).execute().data or []
    if not funds or not funds[0].get("place_id"):
        return None
    place = _place_row(funds[0]["place_id"])
    return _place_location(place) if place and place.get("kind") in {"freguesia", "freguesia_atual"} and all(_place_location(place)[key] for key in ("parish", "municipality", "district")) else None


def _fund_title(parts: dict) -> str:
    """Título do fundo já registado (ex.: "Paróquia de Tinhela"), se houver."""
    if not (parts.get("archive") and parts.get("fund")):
        return ""
    archives = _client().table("archives").select("id").eq("code", parts["archive"]).limit(1).execute().data or []
    if not archives:
        return ""
    funds = _client().table("archival_funds").select("title").eq("archive_id", archives[0]["id"]).eq(
        "group_code", parts.get("group") or "PRQ").eq("code", parts["fund"]).limit(1).execute().data or []
    return (funds[0].get("title") or "") if funds else ""


def _document_payload(doc: DigitArqDocument | ArcheevoDocument, payload: ConfirmIn,
                      location: dict) -> dict:
    parts = (parse_reference_code(doc.reference_code) if isinstance(doc, DigitArqDocument)
             else _archeevo_reference_parts(doc.reference_code))
    return {
        "collection_id": payload.collection_id,
        "title": payload.title,
        "source_url": doc.url,
        "source_reference": doc.reference_code,
        "external_id": doc.doc_id,
        "provider": payload.provider,
        "unit_code": payload.unit_code or parts["unit"],
        "metadata": {
            "record_type": payload.record_type or _record_type(doc, parts),
            "start_year": payload.start_year,
            "end_year": payload.end_year,
            "parish": location["parish"],
            "municipality": location["municipality"],
            "district": location["district"],
            "place_id": location["place_id"],
            "notes": payload.notes,
            "book_number": payload.book_number or None,
            "conservation_state": (payload.conservation_state
                                   or doc.conservation_state or None),
            "date_initial": doc.date_initial,
            "date_final": doc.date_final,
            "holder": doc.holder,
            "provider_metadata": doc.metadata,
        },
    }


def ensure_collection(book_type: str, location: dict, subtitle: str = "") -> dict:
    """Coleção do tipo + freguesia: reutiliza a existente ou cria uma nova.

    O título é recalculado a cada importação, exceto se um admin o travou."""
    client = _client()
    title = collection_title(book_type, location["parish"], location["municipality"], location["district"])
    query = client.table("collections").select("*").eq("book_type", book_type)
    query = (query.eq("place_id", location["place_id"]) if location.get("place_id")
             else query.eq("parish", location["parish"]).eq("municipality", location["municipality"]))
    rows = query.limit(1).execute().data or []
    if rows:
        current = rows[0]
        updates = {}
        if not current.get("title_locked") and current.get("title") != title:
            updates["title"] = title
        if subtitle and not current.get("subtitle"):
            updates["subtitle"] = subtitle
        if updates:
            current = client.table("collections").update(updates).eq("id", current["id"]).execute().data[0]
        return current
    row = {**location, "book_type": book_type, "title": title}
    if subtitle:
        row["subtitle"] = subtitle
    try:
        return client.table("collections").insert(row).execute().data[0]
    except APIError as exc:
        if exc.code == "23505":  # criada por outra importação simultânea
            return ensure_collection(book_type, location, subtitle)
        if exc.code == "PGRST204":  # migração 053 ainda não aplicada
            row.pop("subtitle", None)
            return client.table("collections").insert(row).execute().data[0]
        raise


def _provenance(doc: DigitArqDocument | ArcheevoDocument) -> dict:
    """Consulta ancestrais e verifica cada referência antes de qualquer escrita."""
    if isinstance(doc, ArcheevoDocument):
        return _archeevo_provenance(doc)
    parts = parse_reference_code(doc.reference_code)
    if not all(parts[k] for k in ("country", "archive", "group", "fund", "series", "unit")):
        raise DigitArqError("Selecione um livro com referência arquivística completa.")
    expected = doc.reference_code.rsplit("/", 1)[0]
    ancestors = {}
    current = doc
    seen = {doc.doc_id}
    for _ in range(12):
        if not current.parent_id or current.parent_id in seen:
            break
        seen.add(current.parent_id)
        current = fetch_document(current.parent_id, with_pages=False)
        ancestors[current.reference_code] = current
        if current.reference_code == expected.rsplit("/", 1)[0]:
            break
    series = ancestors.get(expected)
    fund = ancestors.get(expected.rsplit("/", 1)[0])
    if not series or not fund or series.parent_id != fund.doc_id:
        raise DigitArqError("Não foi possível verificar a hierarquia fundo → série → livro.")
    return {
        "archive": {"code": parts["archive"], "country_code": parts["country"],
                    "name": doc.holder or parts["archive"]},
        "fund": {"code": parts["fund"], "group_code": parts["group"],
                 "title": fund.title, "external_id": fund.doc_id, "source_url": fund.url},
        "series": {"code": parts["series"], "title": series.title,
                   "external_id": series.doc_id, "source_url": series.url,
                   "record_type": series_record_type(parts["series"])},
    }


def _archeevo_reference_parts(reference: str) -> dict:
    parts = reference.split("/")
    if len(parts) != 6 or parts[:3] != ["PT", "AUC", "PAR"]:
        raise ArcheevoError("A unidade não apresenta uma referência PT/AUC/PAR/livro reconhecida.")
    return {"country": parts[0], "archive": parts[1], "group": parts[2],
            "fund": parts[3], "series": parts[4], "unit": parts[5]}


def _archeevo_provenance(doc: ArcheevoDocument) -> dict:
    parts = _archeevo_reference_parts(doc.reference_code)
    series = next((item for item in doc.ancestors
                   if item.get("DescriptionLevel") == "SR"), None)
    fund = next((item for item in doc.ancestors
                 if item.get("DescriptionLevel") == "F"), None)
    if not series or not fund:
        raise ArcheevoError("Não foi possível verificar a hierarquia fundo → série → livro no Archeevo.")
    series_ref = str(series.get("CompleteUnitId") or "").replace("-", "/")
    fund_ref = str(fund.get("CompleteUnitId") or "").replace("-", "/")
    if series_ref != "/".join(doc.reference_code.split("/")[:-1]) or fund_ref != "/".join(doc.reference_code.split("/")[:-2]):
        raise ArcheevoError("A referência dos ancestrais do Archeevo não corresponde à do livro.")
    return {
        "archive": {"code": "AUC", "country_code": "PT",
                    "name": doc.holder or "Arquivo da Universidade de Coimbra"},
        "fund": {"code": parts["fund"], "group_code": parts["group"],
                 "title": fund.get("UnitTitle"), "external_id": str(fund["ID"]),
                 "source_url": f"https://pesquisa.auc.uc.pt/viewer/descriptions/{fund['ID']}"},
        "series": {"code": parts["series"], "title": series.get("UnitTitle"),
                   "external_id": str(series["ID"]),
                   "source_url": f"https://pesquisa.auc.uc.pt/viewer/descriptions/{series['ID']}",
                   "record_type": _record_type(doc, parts)},
    }


def _record_type(doc: DigitArqDocument | ArcheevoDocument, parts: dict) -> str | None:
    if isinstance(doc, DigitArqDocument):
        return series_record_type(parts["series"])
    series = next((item for item in doc.ancestors if item.get("DescriptionLevel") == "SR"), {})
    title = str(series.get("UnitTitle") or doc.title).casefold()
    if "batism" in title:
        return "baptism"
    if "casament" in title or "matrim" in title:
        return "marriage"
    if "óbito" in title or "obito" in title or "morte" in title:
        return "death"
    return None


def _resolve_document(url: str) -> DigitArqDocument | ArcheevoDocument:
    host = (urlparse(url).hostname or "").lower()
    if host in {"digitarq.arquivos.pt", "www.digitarq.arquivos.pt"}:
        return fetch_document(doc_id_from_url(url))
    if host == ARCHEEVO_HOST:
        return fetch_archeevo_document(description_id_from_url(url))
    raise ValueError("Origem não suportada. Use DIGITARQ ou Archeevo (AUC).")


def _doc_from_provider(provider: str, doc_id: str) -> DigitArqDocument | ArcheevoDocument:
    if provider == "digitarq":
        return fetch_document(doc_id)
    if provider == "archeevo":
        return fetch_archeevo_document(doc_id)
    raise ValueError("Provedor de importação inválido.")


@router.post("/resolve")
def resolve_import(payload: ResolveIn, user: User = Depends(current_user)) -> dict:
    """Resolve uma URL DIGITARQ em metadados + páginas, sem persistir nada.

    Devolve também `missing_required`: campos obrigatórios (IMP-03) que o
    utilizador tem de confirmar antes de associar o livro."""
    try:
        doc = _resolve_document(payload.url)
    except (DigitArqError, ArcheevoError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    quota = import_quota(str(user.id), is_workspace_admin(user))
    parts = (parse_reference_code(doc.reference_code) if isinstance(doc, DigitArqDocument)
             else _archeevo_reference_parts(doc.reference_code))
    existing = (_client().table("documents").select("id,collections(is_private),images(digital_order)")
                .eq("provider", "digitarq" if isinstance(doc, DigitArqDocument) else "archeevo")
                .eq("external_id", doc.doc_id).limit(1).execute().data)
    if existing and (existing[0].get("collections") or {}).get("is_private") and not is_workspace_admin(user):
        raise HTTPException(403, "Livro privado.")
    suggested = _suggested_place(parts)
    missing = []
    if not doc.title:
        missing.append("title")
    # Paróquia/concelho/distrito derivam da freguesia curada (fund.place_id);
    # só são exigidos quando nem a sugestão nem a escolha manual existem.
    if not suggested:
        missing.append("place")
    if not (doc.date_initial or doc.date_final):
        missing.append("period")
    if not _record_type(doc, parts):
        missing.append("record_type")
    return {
        "provider": "digitarq" if isinstance(doc, DigitArqDocument) else "archeevo",
        "doc_id": doc.doc_id,
        "url": doc.url,
        "reference_code": doc.reference_code,
        "segments": parts,
        "title": doc.title,
        "description_level": doc.description_level,
        "date_initial": doc.date_initial,
        "date_final": doc.date_final,
        "holder": doc.holder,
        "parent_title": doc.parent_title,
        "parent_reference": doc.parent_reference,
        "has_images": doc.has_images,
        "conservation_state": doc.conservation_state,
        "suggested_place": suggested,
        "existing_pages": sorted(i["digital_order"] for i in existing[0]["images"]) if existing else [],
        "pages": [{
            "file_id": p.file_id, "filename": p.filename,
            "frame_label": p.frame_label, "page_number": p.page_number,
            "source_url": p.source_url, "thumbnail_url": p.thumbnail_url,
        } for p in doc.pages],
        "missing_required": missing,
        "record_type": _record_type(doc, parts),
        # Prévia dos nomes calculados (a confirmação recalcula no servidor).
        "naming": {
            "collection_title": collection_title(_record_type(doc, parts), *(
                (suggested["parish"], suggested["municipality"], suggested["district"]) if suggested else ("", "", ""))),
            "collection_subtitle": _fund_title(parts) or (f"Paróquia de {suggested['parish']}" if suggested else ""),
            "book_title": book_title(_record_type(doc, parts),
                                     int(doc.date_initial[:4]) if doc.date_initial else None,
                                     int(doc.date_final[:4]) if doc.date_final else None),
        },
        "import_quota": quota,
    }


def import_quota(user_id: str, is_admin: bool) -> dict:
    if is_admin:
        return {"is_admin": True, "can_import": True, "active_count": 0, "books": []}
    try:
        return _client().rpc("import_quota_status", {"p_user_id": user_id}).execute().data
    except APIError as exc:
        if exc.code == "PGRST202":
            raise HTTPException(503, "Aplique a migração 039 para habilitar os limites de importação.") from exc
        raise HTTPException(502, "Não foi possível consultar o limite de importação.") from exc


@router.get("/quota")
def get_import_quota(user: User = Depends(current_user)) -> dict:
    return import_quota(str(user.id), is_workspace_admin(user))


@router.post("/confirm")
def confirm_import(payload: ConfirmIn, user: User = Depends(current_user)) -> dict:
    """Valida a fonte e confirma todas as entidades em uma transação SQL."""
    try:
        doc = _doc_from_provider(payload.provider, payload.doc_id)
        provenance = _provenance(doc)
    except (DigitArqError, ArcheevoError, ValueError) as exc:
        raise HTTPException(422, str(exc)) from exc
    canonical = {p.file_id: p for p in doc.pages}
    requested = [p.file_id for p in payload.pages]
    if (len(canonical) != len(doc.pages) or len(set(requested)) != len(requested)
            or any(file_id not in canonical for file_id in requested)):
        raise HTTPException(422, "A lista contém imagens repetidas ou que não pertencem ao livro.")
    # URLs, nomes e ordem do cliente nunca são usados como fonte de verdade.
    selected = sorted((canonical[file_id] for file_id in requested), key=lambda p: p.page_number)
    if (any(not p.file_id or p.page_number < 1 for p in selected)
            or len({p.page_number for p in selected}) != len(selected)):
        raise HTTPException(422, "A fonte devolveu uma ordem de imagens ambígua.")
    parts = (parse_reference_code(doc.reference_code) if isinstance(doc, DigitArqDocument)
             else _archeevo_reference_parts(doc.reference_code))
    # Ausência de escolha não deve restaurar silenciosamente uma sugestão descartada.
    if not payload.place_id:
        raise HTTPException(422, "Selecione uma freguesia cadastrada em Places.")
    place = _place_row(payload.place_id)
    if not place or place.get("kind") not in {"freguesia", "freguesia_atual"}:
        raise HTTPException(422, "O lugar selecionado deve ser uma freguesia.")
    location = _place_location(place)
    missing = [label for key, label in (("parish", "paróquia"),
               ("municipality", "concelho"), ("district", "distrito")) if not location[key].strip()]
    start = payload.start_year if payload.start_year is not None else (int(doc.date_initial[:4]) if doc.date_initial else None)
    end = payload.end_year if payload.end_year is not None else (int(doc.date_final[:4]) if doc.date_final else None)
    record_type = (payload.record_type or _record_type(doc, parts) or "").strip()
    if start is None and end is None:
        missing.append("período")
    if not record_type:
        missing.append("tipo de livro")
    if missing:
        raise HTTPException(422, "Campos obrigatórios em falta: " + ", ".join(missing) + ".")
    if start is not None and end is not None and start > end:
        raise HTTPException(422, "O ano inicial não pode ser posterior ao ano final.")
    book_type = canonical_book_type(record_type)
    if not book_type:
        raise HTTPException(422, "O tipo do livro deve ser batismo, casamento ou óbito.")
    if payload.person_code or payload.event:
        expected = {"birth": "batismo", "marriage": "casamento", "death": "obito"}.get(payload.event)
        if not payload.person_code or book_type != expected:
            raise HTTPException(422, "Confira a pessoa e o tipo de livro para este evento.")
    try:
        collection = ensure_collection(book_type, location, provenance.get("fund", {}).get("title") or "")
    except APIError as exc:
        raise HTTPException(502, "Não foi possível preparar a coleção do livro; nada foi importado.") from exc
    if collection.get("is_private") and not is_workspace_admin(user):
        raise HTTPException(403, "Coleção privada.")
    normalized = payload.model_copy(update={
        "collection_id": collection["id"], "title": book_title(book_type, start, end),
        "start_year": start, "end_year": end, "record_type": record_type})
    body = _document_payload(doc, normalized, location)
    body["metadata"]["total_pages"] = len(doc.pages)
    if payload.person_code:
        body.update(person_code=payload.person_code, event=payload.event)
    rows = [{"digital_order": p.page_number, "original_filename": p.filename,
             "external_page_id": p.file_id, "external_filename": p.filename,
             "frame_label": p.frame_label or None, "source_url": p.source_url,
             "thumbnail_url": p.thumbnail_url or None} for p in selected]
    try:
        if payload.provider == "digitarq":
            # Mantém a RPC 030 para instalações que ainda não aplicaram 032.
            result = _client().rpc("confirm_digitarq_import", {
                "p_document": body, "p_provenance": provenance, "p_pages": rows,
                "p_importer": str(user.id), "p_is_admin": is_workspace_admin(user),
            }).execute().data
        else:
            result = _client().rpc("confirm_archival_import", {
                "p_document": body, "p_provenance": provenance, "p_pages": rows,
                "p_provider": payload.provider, "p_importer": str(user.id),
                "p_is_admin": is_workspace_admin(user),
            }).execute().data
    except APIError as exc:
        if exc.code == "P0001" and "IMPORT_QUOTA_REACHED" in exc.message:
            raise HTTPException(409, "Você já tem um livro em andamento. Verifique pelo menos 60% das linhas para importar outro.") from exc
        if exc.code == "PGRST202":
            required = "032" if payload.provider == "archeevo" else "030"
            raise HTTPException(503, f"A confirmação aguarda a migração {required} no banco de dados.") from exc
        if exc.code == "23505" or "IMPORT_CONFLICT" in exc.message:
            raise HTTPException(409, "A coleção, referência ou ordem das imagens diverge do livro existente.") from exc
        if exc.code in {"23503", "22023", "22P02"}:
            raise HTTPException(422, "Coleção, localização ou dados de importação inválidos.") from exc
        raise HTTPException(502, "Não foi possível confirmar a importação; nenhuma alteração parcial foi gravada.") from exc
    if not result:
        raise HTTPException(502, "O banco não retornou o resultado. Repita a confirmação com a mesma seleção.")
    result["pages"] = with_image_urls(result["pages"])
    return result


class Period(BaseModel):
    place_id: UUID
    kind: Literal["baptism", "marriage", "death"]
    first_year: int = Field(ge=1, le=9999)
    last_year: int = Field(ge=1, le=9999)
    available: bool
    note: str = Field(default="", max_length=300)


@router.get("/coverage/{place_id}")
def coverage(place_id: UUID, user: User = Depends(current_user)):
    db = _client()
    periods = db.table("parish_periods").select("*").eq("place_id", str(place_id)).order("first_year").execute().data
    books = (db.table("documents").select("id,title,metadata,collections(is_private),images(count)")
             .eq("metadata->>place_id", str(place_id)).execute().data)
    return {"periods": periods, "books": [
        {"id": b["id"], "title": b["title"], "count": b["images"][0]["count"],
         "total": b["metadata"].get("total_pages"), "kind": canonical_book_type(b["metadata"].get("record_type")),
         "start": b["metadata"].get("start_year"), "end": b["metadata"].get("end_year")}
        for b in books if is_workspace_admin(user) or not (b.get("collections") or {}).get("is_private")]}


@router.post("/coverage")
def add_period(period: Period, user: User = Depends(current_user)):
    place = _place_row(str(period.place_id))
    if not is_workspace_admin(user):
        raise HTTPException(403, "Somente administradores.")
    if not place or place["kind"] not in {"freguesia", "freguesia_atual"} or period.first_year > period.last_year:
        raise HTTPException(422, "Confira a freguesia e os anos.")
    try:
        return _client().table("parish_periods").insert(period.model_dump(mode="json")).execute().data
    except APIError as exc:
        raise HTTPException(409, "Este período já existe ou contradiz outro período cadastrado.") from exc


@router.delete("/coverage/{period_id}")
def remove_period(period_id: UUID, user: User = Depends(current_user)):
    if not is_workspace_admin(user):
        raise HTTPException(403, "Somente administradores.")
    return _client().table("parish_periods").delete().eq("id", str(period_id)).execute().data


@router.get("/sources/{code}")
def sources(code: str, user: User = Depends(current_user)):
    db = _client()
    owned = db.table("family_people").select("code").eq("owner_id", str(user.id)).eq("code", code).execute().data
    if not owned:
        return None
    rows = (db.table("family_page_sources").select("event,image_id,imported_at,images(document_id,digital_order,status,pagexml_storage_path,documents(title,collections(is_private)))")
            .eq("person_code", code).execute().data)
    visible = []
    for row in rows:
        image = row["images"]
        if not is_workspace_admin(user) and (image["documents"].get("collections") or {}).get("is_private"):
            continue
        xml = image.pop("pagexml_storage_path", None)
        row["unsegmented"] = image["status"] == "imported" and not xml
        visible.append(row)
    return visible
