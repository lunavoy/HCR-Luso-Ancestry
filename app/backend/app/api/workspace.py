from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Response
from postgrest.exceptions import APIError
from pydantic import BaseModel, Field, ConfigDict
from supabase_auth.types import User

from ..core.auth import current_user, is_workspace_admin
from ..core.collection_naming import book_title, canonical_book_type, collection_title
from ..core.supabase_client import get_supabase_client
from .pages import (
    _display_label, _gather, _record_contents, document_metadata_context,
    document_missing_metadata, with_image_urls,
)

router = APIRouter(prefix="/api", tags=["workspace"])


def _sort_documents(rows: list[dict]) -> list[dict]:
    return sorted(rows, key=lambda row: (row.get("start_year") or 0, str(row.get("title") or "")))


def _sort_pages(rows: list[dict]) -> list[dict]:
    return sorted(rows, key=lambda row: (str(row.get("document_id")), row.get("digital_order") or 0))


PAGE_SIZE = 1000
_canonical_book_type = canonical_book_type


def _private_collection_ids() -> set[str]:
    try:
        rows = get_supabase_client().table("collections").select("id").eq("is_private", True).execute().data or []
    except APIError as exc:
        if exc.code == "42703":  # migração 053 ainda não aplicada
            return set()
        raise
    return {row["id"] for row in rows}


def _ensure_visible_document(document_id: str, user: User) -> None:
    """Livros de coleções privadas só existem para administradores."""
    if is_workspace_admin(user):
        return
    private = _private_collection_ids()
    if not private:
        return
    rows = get_supabase_client().table("documents").select("collection_id").eq(
        "id", document_id).limit(1).execute().data or []
    if rows and rows[0].get("collection_id") in private:
        raise HTTPException(404, "Livro não encontrado.")


def _select_all(table: str, order: str) -> list[dict]:
    """Percorre todas as linhas; o PostgREST devolve no máximo 1000 por pedido."""
    query = get_supabase_client().table(table).select("*").order(order).order("id")
    rows: list[dict] = []
    while True:
        batch = query.range(len(rows), len(rows) + PAGE_SIZE - 1).execute().data or []
        rows += batch
        if len(batch) < PAGE_SIZE:
            return rows


def _insert(table: str, payload: dict[str, Any], label: str) -> dict:
    try:
        result = get_supabase_client().table(table).insert(payload).execute()
    except Exception as exc:
        raise HTTPException(
            status_code=502, detail=f"Supabase não aceitou {label}: {exc}"
        ) from exc
    if not result.data:
        raise HTTPException(status_code=502, detail=f"Supabase não retornou {label}.")
    return result.data[0]


def _scribe_tables() -> tuple[list[dict], list[dict]]:
    client = get_supabase_client()
    return tuple(_gather(
        lambda: client.table("document_scribes").select(
            "document_id,scribe_id,is_primary").execute().data or [],
        lambda: client.table("scribes_expanded").select(
            "id,name,aliases,active_from,active_to").execute().data or [],
    ))


def _with_scribes(rows: list[dict], tables: tuple[list[dict], list[dict]] | None = None) -> list[dict]:
    """Anexa `scribes` (id, nome, is_primary) a cada documento — N:N via
    document_scribes, com fallback para documents.scribe_id legado."""
    if not rows:
        return rows
    links, scribe_rows = tables if tables is not None else _scribe_tables()
    scribes = {row["id"]: row for row in scribe_rows}
    by_doc: dict[str, list[dict]] = {}
    for link in links:
        scribe = scribes.get(link["scribe_id"])
        if not scribe:
            continue
        by_doc.setdefault(link["document_id"], []).append(
            {**scribe, "is_primary": link["is_primary"]})
    for row in rows:
        attached = by_doc.get(row["id"], [])
        if not attached and row.get("scribe_id") and row["scribe_id"] in scribes:
            attached = [{**scribes[row["scribe_id"]], "is_primary": True}]
        row["scribes"] = attached
    return rows


@router.get("/workspace")
def workspace(user: User = Depends(current_user)) -> dict[str, list[dict]]:
    """Carrega coleções, livros, páginas e escribas em paralelo (sem N+1).

    Coleções privadas (e seus livros e páginas) só aparecem para administradores."""
    collections, documents, pages, scribe_tables = _gather(
        lambda: _select_all("collections", "title"),
        lambda: _select_all("documents", "id"),
        lambda: _select_all("images", "id"),
        _scribe_tables,
    )
    if not is_workspace_admin(user):
        hidden = {row["id"] for row in collections if row.get("is_private")}
        collections = [row for row in collections if row["id"] not in hidden]
        hidden_books = {row["id"] for row in documents if row.get("collection_id") in hidden}
        documents = [row for row in documents if row["id"] not in hidden_books]
        pages = [row for row in pages if row.get("document_id") not in hidden_books]
    return {
        "collections": collections,
        "documents": _sort_documents(_with_scribes(documents, scribe_tables)),
        "pages": with_image_urls(_sort_pages(pages)),
    }


@router.get("/collections")
def list_collections() -> list[dict]:
    return get_supabase_client().table("collections").select("*").order("title").execute().data or []


class CollectionCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    book_type: str
    place_id: str | None = None
    parish: str = Field(default="", max_length=300)
    municipality: str = Field(default="", max_length=300)
    district: str = Field(default="", max_length=300)
    subtitle: str = Field(default="", max_length=300)
    source_url: str | None = None
    reuse_notes: str | None = None


def _collection_location(payload: CollectionCreate) -> dict:
    if payload.place_id:
        from .imports import _place_location, _place_row
        place = _place_row(payload.place_id)
        if not place or place.get("kind") not in {"freguesia", "freguesia_atual"}:
            raise HTTPException(422, "Escolha uma freguesia cadastrada.")
        return _place_location(place)
    if not payload.parish:
        raise HTTPException(422, "Toda coleção pertence a uma freguesia. Escolha a freguesia.")
    return {"place_id": None, "parish": payload.parish,
            "municipality": payload.municipality, "district": payload.district}


@router.post("/collections")
def create_collection(payload: CollectionCreate) -> dict:
    """Cria a coleção de um tipo + freguesia; o título é calculado (admin)."""
    book_type = _canonical_book_type(payload.book_type)
    if not book_type:
        raise HTTPException(422, "O tipo da coleção deve ser batismo, casamento ou óbito.")
    location = _collection_location(payload)
    row = {
        **location, "book_type": book_type, "subtitle": payload.subtitle,
        "title": collection_title(book_type, location["parish"], location["municipality"], location["district"]),
        "source_url": payload.source_url, "reuse_notes": payload.reuse_notes,
    }
    try:
        return _insert("collections", {k: v for k, v in row.items() if v is not None}, "a coleção")
    except HTTPException as exc:
        if "23505" in str(exc.detail):
            raise HTTPException(409, "Já existe uma coleção deste tipo para esta freguesia.") from exc
        raise


class CollectionUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str | None = Field(default=None, min_length=3, max_length=300)
    reset_title: bool = False
    subtitle: str | None = Field(default=None, max_length=300)
    is_private: bool | None = None
    book_type: str | None = None
    place_id: str | None = None
    source_url: str | None = None
    reuse_notes: str | None = None


@router.patch("/collections/{collection_id}")
def update_collection(collection_id: str, payload: CollectionUpdate) -> dict:
    """Admin: renomear (trava o nome), voltar ao nome automático, subtítulo,
    privacidade, tipo e freguesia."""
    client = get_supabase_client()
    rows = client.table("collections").select("*").eq("id", collection_id).limit(1).execute().data or []
    if not rows:
        raise HTTPException(404, "Coleção não encontrada.")
    current = rows[0]
    data: dict[str, Any] = {key: value for key, value in payload.model_dump(
        exclude={"title", "reset_title", "book_type", "place_id"}, exclude_none=True).items()}
    if payload.book_type is not None:
        canonical = _canonical_book_type(payload.book_type)
        if not canonical:
            raise HTTPException(422, "O tipo da coleção deve ser batismo, casamento ou óbito.")
        data["book_type"] = canonical
    if payload.place_id:
        data.update(_collection_location(CollectionCreate(book_type=data.get("book_type") or current["book_type"],
                                                          place_id=payload.place_id)))
    merged = {**current, **data}
    if payload.title is not None and not payload.reset_title:
        data.update(title=payload.title, title_locked=True)
    elif payload.reset_title or not current.get("title_locked"):
        data.update(title=collection_title(merged.get("book_type"), merged.get("parish"),
                                           merged.get("municipality"), merged.get("district")),
                    title_locked=False)
    try:
        result = client.table("collections").update(data).eq("id", collection_id).execute().data or []
    except APIError as exc:
        if exc.code == "23505":
            raise HTTPException(409, "Já existe uma coleção deste tipo para esta freguesia.") from exc
        if exc.code == "23514" and "documents" in (exc.message or ""):
            raise HTTPException(409, "Os livros desta coleção são de outro tipo.") from exc
        raise HTTPException(502, "O banco não aceitou a atualização da coleção.") from exc
    if not result:
        raise HTTPException(404, "Coleção não encontrada.")
    return result[0]


@router.delete("/collections/{collection_id}", status_code=204)
def delete_collection(collection_id: str) -> Response:
    """Admin: apaga a coleção, seus livros, páginas e anotações (cascata) e as
    imagens guardadas no Storage. Recortes paleográficos e reservas de treino
    bloqueiam a exclusão."""
    client = get_supabase_client()
    if not client.table("collections").select("id").eq("id", collection_id).limit(1).execute().data:
        raise HTTPException(404, "Coleção não encontrada.")
    books = [row["id"] for row in client.table("documents").select("id").eq(
        "collection_id", collection_id).execute().data or []]
    images = []
    for start in range(0, len(books), 100):
        chunk = books[start:start + 100]
        offset = 0
        while True:
            batch = client.table("images").select("id,storage_bucket,storage_path").in_(
                "document_id", chunk).order("id").range(offset, offset + PAGE_SIZE - 1).execute().data or []
            images += batch
            if len(batch) < PAGE_SIZE:
                break
            offset += PAGE_SIZE
    image_ids = [row["id"] for row in images]
    for start in range(0, len(image_ids), 200):
        if client.table("glyphs").select("id").in_("page_id", image_ids[start:start + 200]).limit(1).execute().data:
            raise HTTPException(409, "Há caracteres paleográficos anotados nesta coleção. Exclua-os antes.")
    if books and client.table("training_book_reservations").select("id").in_("document_id", books).limit(1).execute().data:
        raise HTTPException(409, "Um livro desta coleção tem reserva de treino. Libere a reserva antes.")
    client.table("collections").delete().eq("id", collection_id).execute()
    stored: dict[str, list[str]] = {}
    for row in images:
        if row.get("storage_bucket") and row.get("storage_path"):
            stored.setdefault(row["storage_bucket"], []).append(row["storage_path"])
    for bucket, paths in stored.items():
        for start in range(0, len(paths), 100):
            try:
                client.storage.from_(bucket).remove(paths[start:start + 100])
            except Exception:  # Registo já apagado; arquivo órfão não bloqueia a exclusão.
                pass
    return Response(status_code=204)


@router.get("/collections/{collection_id}/documents")
def list_documents(collection_id: str) -> list[dict]:
    rows = get_supabase_client().table("documents").select("*").eq(
        "collection_id", collection_id).execute().data or []
    return _sort_documents(_with_scribes(rows))


class DocumentCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    collection_id: str
    # Ignorado: o título do livro é calculado do tipo e do período.
    title: str | None = Field(default=None, max_length=500)
    record_type: str | None = None
    start_year: int | None = Field(default=None, ge=1, le=9999)
    end_year: int | None = Field(default=None, ge=1, le=9999)
    archival_reference: str | None = None
    source_url: str | None = None
    book_number: str | None = None
    conservation_state: str | None = None
    notes: str | None = None
    holder: str | None = None
    unit_code: str | None = None
    scribe_id: str | None = None
    scribe_ids: list[str] | None = None


@router.post("/documents")
def create_document(payload: DocumentCreate) -> dict:
    if payload.start_year and payload.end_year and payload.start_year > payload.end_year:
        raise HTTPException(422, "O ano inicial não pode ser posterior ao final.")
    if payload.start_year is None and payload.end_year is None:
        raise HTTPException(422, "Informe o ano (ou o período) do livro.")
    client = get_supabase_client()
    collections = client.table("collections").select("id,book_type").eq(
        "id", payload.collection_id).limit(1).execute().data or []
    if not collections:
        raise HTTPException(404, "Coleção não encontrada.")
    collection_type = _canonical_book_type(collections[0].get("book_type"))
    if not collection_type:
        raise HTTPException(409, "A coleção não tem um tipo documental válido.")
    supplied_type = _canonical_book_type(payload.record_type) if payload.record_type else collection_type
    if supplied_type != collection_type:
        raise HTTPException(422, "O tipo do livro deve ser igual ao tipo da coleção.")
    metadata = {key: value for key, value in {
        "record_type": collection_type, "start_year": payload.start_year,
        "end_year": payload.end_year, "book_number": payload.book_number,
        "conservation_state": payload.conservation_state, "notes": payload.notes, "holder": payload.holder,
    }.items() if value is not None}
    row = {
        "collection_id": payload.collection_id,
        "title": book_title(collection_type, payload.start_year, payload.end_year),
        "source_url": payload.source_url, "source_reference": payload.archival_reference,
        "metadata": metadata, "scribe_id": payload.scribe_id, "unit_code": payload.unit_code,
    }
    created = _insert("documents", {k: v for k, v in row.items() if v is not None}, "o livro")
    ids = payload.scribe_ids or ([payload.scribe_id] if payload.scribe_id else [])
    ids = [sid for sid in ids if sid]
    if ids:
        get_supabase_client().table("document_scribes").insert([
            {"document_id": created["id"], "scribe_id": sid, "is_primary": i == 0}
            for i, sid in enumerate(ids)
        ]).execute()
        if not created.get("scribe_id"):
            get_supabase_client().table("documents").update(
                {"scribe_id": ids[0]}).eq("id", created["id"]).execute()
    return created


class DocumentMetadataUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    # Ignorado: o título do livro é calculado do tipo e do período.
    title: str | None = Field(default=None, max_length=500)
    record_type: str = Field(min_length=1, max_length=100)
    parish: str = Field(min_length=1, max_length=300)
    municipality: str = Field(min_length=1, max_length=300)
    district: str = Field(min_length=1, max_length=300)
    start_year: int | None = Field(default=None, ge=1, le=9999)
    end_year: int | None = Field(default=None, ge=1, le=9999)
    book_number: str | None = Field(default=None, max_length=100)
    conservation_state: str | None = Field(default=None, max_length=2000)
    notes: str | None = Field(default=None, max_length=10000)
    holder: str | None = Field(default=None, max_length=500)
    unit_code: str | None = Field(default=None, max_length=100)


@router.put("/documents/{document_id}/metadata")
def update_document_metadata(document_id: str, payload: DocumentMetadataUpdate) -> dict:
    client = get_supabase_client()
    rows = client.table("documents").select("*").eq("id", document_id).limit(1).execute().data or []
    if not rows:
        raise HTTPException(404, "Livro não encontrado.")
    before = rows[0]
    collection = client.table("collections").select("book_type").eq(
        "id", before.get("collection_id")).limit(1).execute().data or []
    collection_type = _canonical_book_type(collection[0].get("book_type")) if collection else None
    if not collection_type or _canonical_book_type(payload.record_type) != collection_type:
        raise HTTPException(422, "O tipo do livro deve ser igual ao tipo da coleção.")
    original = before.get("metadata") or {}
    values = payload.model_dump()
    meta = {**original, **{k: v for k, v in values.items() if k not in {"title", "unit_code"}}, "record_type": collection_type}
    # Edição textual explícita da localização não mantém vínculo geográfico conflitante.
    if any(original.get(k) != meta[k] for k in ("parish", "municipality", "district")):
        meta.pop("place_id", None)
    if payload.start_year is None and payload.end_year is None:
        raise HTTPException(422, "Informe pelo menos um limite do período.")
    title = book_title(collection_type, payload.start_year, payload.end_year)
    candidate = {**before, "title": title, "metadata": meta}
    missing = document_missing_metadata(candidate)
    if missing:
        raise HTTPException(422, "Campos ausentes ou inválidos: " + ", ".join(missing))
    # Compare-and-swap preserva alterações simultâneas e metadados desconhecidos.
    query = client.table("documents").update({"title": title, "unit_code": payload.unit_code, "metadata": meta}).eq("id", document_id)
    if before.get("updated_at"):
        query = query.eq("updated_at", before["updated_at"])
    result = query.execute().data or []
    if not result:
        raise HTTPException(409, "O livro foi alterado por outra pessoa. Atualize antes de salvar.")
    return result[0]


@router.patch("/documents/{document_id}")
def update_document(document_id: str, payload: dict = Body(...)) -> dict:
    """Atualiza campos do livro — scriba único ou lista de escribas (N:N)."""
    client = get_supabase_client()

    if "scribe_ids" in payload:
        ids = [str(s) for s in (payload.get("scribe_ids") or []) if s]
        client.table("document_scribes").delete().eq(
            "document_id", document_id).execute()
        if ids:
            client.table("document_scribes").insert([
                {"document_id": document_id, "scribe_id": sid,
                 "is_primary": i == 0}
                for i, sid in enumerate(ids)
            ]).execute()
        rows = client.table("documents").update(
            {"scribe_id": ids[0] if ids else None}).eq(
            "id", document_id).execute().data or []
    else:
        data = {key: payload[key] for key in ("scribe_id",) if key in payload}
        if not data:
            raise HTTPException(status_code=422, detail="Nada para atualizar.")
        rows = client.table("documents").update(data).eq(
            "id", document_id).execute().data or []
    if not rows:
        raise HTTPException(status_code=404, detail="Livro não encontrado.")
    return rows[0]


@router.get("/documents/{document_id}/scribes")
def list_document_scribes(document_id: str) -> list[dict]:
    """Escribas atribuídos ao livro, com flag de primário."""
    client = get_supabase_client()
    links = client.table("document_scribes").select(
        "scribe_id,is_primary").eq("document_id", document_id).execute().data or []
    if not links:
        return []
    ids = [link["scribe_id"] for link in links]
    scribes = {row["id"]: row for row in client.table("scribes_expanded").select(
        "id,name,aliases,active_from,active_to").in_("id", ids).execute().data or []}
    return [{**scribes.get(link["scribe_id"], {"id": link["scribe_id"], "name": "?"}),
             "is_primary": link["is_primary"]} for link in links]


@router.get("/documents/{document_id}/scribe-map")
def document_scribe_map(document_id: str) -> list[dict]:
    """Escriba atribuído a cada área do livro (dado detalhado — só com
    'informações detalhadas' ligadas no frontend)."""
    client = get_supabase_client()
    images = client.table("images").select(
        "id,digital_order,original_filename").eq(
        "document_id", document_id).execute().data or []
    if not images:
        return []
    image_order = {row["id"]: row for row in images}
    captures = client.table("face_captures").select(
        "id,image_id").in_("image_id", list(image_order)).execute().data or []
    if not captures:
        return []
    capture_image = {row["id"]: row["image_id"] for row in captures}
    regions = client.table("regions").select(
        "id,capture_id,parent_id,region_type,record_id,scribe_id,scribe_role,reading_order"
    ).in_("capture_id", list(capture_image)).order("reading_order").execute().data or []
    if not regions:
        return []
    scribe_ids = {row["scribe_id"] for row in regions if row.get("scribe_id")}
    record_ids = {row["record_id"] for row in regions if row.get("record_id")}
    scribes = {row["id"]: row for row in client.table("scribes").select(
        "id,name").in_("id", list(scribe_ids)).execute().data or []} if scribe_ids else {}
    records = {row["id"]: row for row in client.table("records").select(
        "id,record_type,record_label").in_("id", list(record_ids)).execute().data or []} if record_ids else {}
    out = []
    for row in regions:
        image = image_order.get(capture_image.get(row["capture_id"]))
        record = records.get(row.get("record_id") or "")
        scribe = scribes.get(row.get("scribe_id") or "")
        is_record = bool(row.get("record_id")) and row.get("region_type") == "record"
        out.append({
            "region_id": row["id"],
            "page_id": image["id"] if image else None,
            "page_label": (image or {}).get("original_filename") or "—",
            "kind": "Registro" if is_record else (
                "Sub-área" if row.get("parent_id") else "Área"),
            "label": row.get("region_type") or (
                record or {}).get("record_label") or (record or {}).get("record_type") or "—",
            "record_type": (record or {}).get("record_type"),
            "scribe_id": row.get("scribe_id"),
            "scribe_name": (scribe or {}).get("name"),
            "scribe_role": row.get("scribe_role"),
        })
    return out


@router.get("/documents/{document_id}/missing-required")
def document_missing_required(document_id: str) -> dict:
    """IMP-03: campos obrigatórios em falta antes de associar imagens."""
    document, collection, location = document_metadata_context(document_id)
    return {"document_id": document_id,
            "missing": document_missing_metadata(document, collection, location)}


@router.get("/documents/{document_id}/pages")
def list_document_pages(document_id: str, user: User = Depends(current_user)) -> list[dict]:
    _ensure_visible_document(document_id, user)
    rows = get_supabase_client().table("images").select("*").eq(
        "document_id", document_id).order("digital_order").execute().data or []
    return with_image_urls(rows)


@router.get("/documents/{document_id}/records")
def list_document_records(document_id: str) -> list[dict]:
    """Registros semânticos do livro — usados para vincular continuações.

    Cada registro recebe `seq`: numeração sequencial pela posição no livro
    (primeira página → último), não por página nem por created_at.
    Continuações do mesmo ato compartilham record_id, logo o mesmo seq.
    """
    client = get_supabase_client()
    rows = client.table("records").select(
        "id,record_type,record_label,completeness,extraction_status,created_at").eq(
        "document_id", document_id).order("created_at").execute().data or []
    if not rows:
        return []
    record_ids = [row["id"] for row in rows]

    # Posição de cada registro = sua primeira área de assento no livro
    # (menor digital_order da página, depois reading_order dentro da página).
    images = client.table("images").select("id,digital_order").eq(
        "document_id", document_id).execute().data or []
    image_order = {row["id"]: row["digital_order"] for row in images}
    captures = client.table("face_captures").select("id,image_id").in_(
        "image_id", list(image_order)).execute().data or [] if image_order else []
    capture_order = {row["id"]: image_order.get(row["image_id"], 9999)
                     for row in captures}
    cap_to_image = {row["id"]: row.get("image_id") for row in captures}
    regions = client.table("regions").select(
        "record_id,capture_id,reading_order,region_type,polygon").in_(
        "record_id", record_ids).execute().data or []
    best: dict[str, tuple[int, int]] = {}
    # Fragmento de prévia: a área-raiz do assento (region_type='record')
    # na primeira posição do livro — miniatura do retângulo no seletor.
    preview_region: dict[str, dict] = {}
    for region in regions:
        key = (capture_order.get(region["capture_id"], 9999),
               region.get("reading_order") or 0)
        rid = region["record_id"]
        if rid not in best or key < best[rid]:
            best[rid] = key
        if region.get("region_type") == "record":
            current = preview_region.get(rid)
            if current is None or key < current[0]:
                preview_region[rid] = (key, region)

    indexed = list(enumerate(rows))
    indexed.sort(key=lambda pair: (best.get(pair[1]["id"], (10**6, 10**6)), pair[0]))
    seq_by_id = {row["id"]: seq for seq, (_, row) in enumerate(indexed, start=1)}

    contents = _record_contents(record_ids)
    out = []
    for row in rows:
        preview = None
        chosen = preview_region.get(row["id"])
        if chosen:
            _, region = chosen
            image_id = cap_to_image.get(region["capture_id"])
            if image_id:
                preview = {"page_id": image_id,
                           "page_number": image_order.get(image_id),
                           "polygon": region.get("polygon")}
        content = contents.get(row["id"], {})
        out.append({**row, "seq": seq_by_id[row["id"]],
                    # ORG-01: a data normalizada (dia/mês/ano) vale mais que o texto por extenso.
                    "event_datetime": content.get("event_date") or content.get("event_datetime"),
                    "display_label": _display_label(
                        row.get("record_type"), content),
                    "preview": preview})
    return out
