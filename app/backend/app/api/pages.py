from __future__ import annotations

import io
import json
import hashlib
import logging
import os
import re
import subprocess
import tempfile
import threading
import time
import uuid
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from datetime import datetime, timezone
from typing import Literal
from pathlib import Path
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Response, UploadFile
from httpx import ConnectError, RemoteProtocolError
from PIL import Image
from pydantic import BaseModel, Field
from postgrest.exceptions import APIError
from starlette.concurrency import run_in_threadpool

from database.annotations import (
    element_id, pagexml_to_rows, rows_to_pagexml, translate_rows,
)
from lexicon import build_lexicon, rescore_text
from segmentation import crops as segment_crops
from segmentation import records as record_proposals
from segmentation.kraken import KrakenError, device as kraken_device_for_run, executable as kraken_executable
from segmentation.refine import decode_gray, ink_mask, refine_lines, subtract_areas
from segmentation.tokens import join_tokens
from ..core.supabase_client import get_supabase_client

from supabase_auth.types import User

from ..core.auth import current_user
from ..core import ai_queue, line_review
from ..core import contribution_rules as rules
from ..core.page_description import ENTITY_TYPES
from ..core.pericia import LEGACY_PHYSICAL_REGION_TYPES
from ..core.document_semantics import resolve_memberships, composition_issues, RECORD_TYPE_ALIASES
from .places import place_location

router = APIRouter(prefix="/api/pages", tags=["pages"])
logger = logging.getLogger(__name__)
SIGNED_URL_TTL = 86400
ORPHAN_REGION_MARKER = "__htr_orphan_lines__"
# Fontes remotas autorizadas para aquisição server-side (IMP-02/03).
# O backend só busca bytes de hosts explicitamente permitidos — nunca de
# URLs arbitrárias (proteção SSRF, diretriz §8.3).
REMOTE_IMAGE_HOSTS = {"digitarq.arquivos.pt"}
REMOTE_IMAGE_MAX_BYTES = 200 * 1024 * 1024
REMOTE_IMAGE_TIMEOUT = 60.0
_segmenting: set[str] = set()
_saving_annotations: set[str] = set()
_segment_lock = threading.Lock()
_segment_progress: dict[str, dict] = {}
_progress_lock = threading.Lock()
_segment_worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="book-segment")

_ANSI_RE = re.compile(
    r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|"
    r"\x1b[()][0-9A-Za-z]|\x1b[@-Z\\-_]|\r")
_PERCENT_RE = re.compile(r"(\d+)%\s+(\d+)/(\d+)")

_STAGE_LABELS = {
    "prepare": "A preparar a imagem",
    "layout": "Segmentação do layout",
    "ocr": "Reconhecimento de texto (OCR)",
    "refine": "Ajustando linhas às áreas e à tinta",
    "saving": "A gravar resultados",
}


# O worker do PC (scripts/ai_worker.py) registra aqui uma função que copia o
# andamento para a fila (`ai_jobs`), de onde o site o lê.
progress_listener = None


def _set_segment_progress(page_id: str, **fields) -> None:
    with _progress_lock:
        state = _segment_progress.setdefault(page_id, {})
        state.update(fields)
        state["updated_at"] = datetime.now(timezone.utc).isoformat()
        snapshot = dict(state)
    if progress_listener is not None:
        try:
            progress_listener(page_id, snapshot)
        except Exception:
            logger.debug("Falha ao repassar o andamento da página %s", page_id, exc_info=True)


def _segment_progress_snapshot(page_id: str) -> dict:
    with _progress_lock:
        state = dict(_segment_progress.get(page_id) or {})
    with _segment_lock:
        running = page_id in _segmenting
    if not state:
        return {"status": "running" if running else "idle", "stage": "prepare",
                "percent": None, "lines_done": None, "lines_total": None,
                "detail": "", "updated_at": None}
    state.setdefault("status", "running")
    state.setdefault("stage", "prepare")
    return state


_NOISE_RE = re.compile(
    r"Tensor Cores|CUDA device|torch|triton|flop_counter|UserWarning|"
    r"warnings\.warn|W\d{4}\s+\d{2}:\d{2}:\d{2}|^\s*$", re.IGNORECASE)


def _parse_kraken_output(page_id: str, text: str) -> None:
    """Extrai estágio e percentual dos frames do Kraken (rich progress bar)."""
    clean = _ANSI_RE.sub(" ", text)
    lines = [line.strip() for line in clean.splitlines()
             if line.strip() and not _NOISE_RE.search(line)]
    detail = lines[-1][:160] if lines else ""
    percent = lines_done = lines_total = None
    for match in _PERCENT_RE.finditer(clean):
        percent = int(match.group(1))
        lines_done = int(match.group(2))
        lines_total = int(match.group(3))
    if "Writing recognition results" in clean or (percent == 100 and "Writing" in text):
        stage = "saving"
    elif percent is not None:
        stage = "ocr"
    elif "Segmenting" in clean:
        stage = "layout"
    else:
        stage = "layout"
    _set_segment_progress(
        page_id, stage=stage, percent=percent,
        lines_done=lines_done, lines_total=lines_total, detail=detail)


def _run_kraken(command: list[str], page_id: str, timeout: int = 3600):
    """Executa o Kraken capturando a saída para progresso em tempo real.

    No Windows usa pywinpty para o Kraken enxergar um terminal e emitir os
    frames da barra de progresso (percentual por linha de OCR). Sem PTY,
    cai para subprocesso simples — os estágios ainda são reportados.
    """
    env = {**os.environ, "PYTHONUTF8": "1"}
    chunks: list[str] = []
    try:
        from winpty import PtyProcess
        proc = PtyProcess.spawn(command, dimensions=(30, 220), env=env)
        start = time.time()
        tail = ""
        while proc.isalive() and time.time() - start < timeout:
            try:
                chunk = proc.read(512)
            except Exception:
                break
            if not chunk:
                if not proc.isalive():
                    break
                time.sleep(0.05)
                continue
            chunks.append(chunk)
            tail = (tail + chunk)[-8000:]
            _parse_kraken_output(page_id, tail)
        if proc.isalive():
            proc.terminate()
            time.sleep(0.5)
        elif proc.exitstatus is None:
            try:
                proc.wait(timeout=5)
            except Exception:
                pass
        returncode = proc.exitstatus if proc.exitstatus is not None else (0 if not proc.isalive() else 1)
        return returncode, "".join(chunks)
    except ImportError:
        pass
    proc = subprocess.Popen(
        command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace", env=env)
    output_parts: list[str] = []

    def _reader() -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            output_parts.append(line)
            _parse_kraken_output(page_id, "".join(output_parts[-200:]))

    reader = threading.Thread(target=_reader, daemon=True)
    reader.start()
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        raise
    reader.join(timeout=5)
    return proc.returncode, "".join(output_parts)

def _ocr_model() -> str | None:
    """Modelo de reconhecimento Kraken: env KRAKEN_OCR_MODEL ou o mais recente em cache."""
    configured = os.getenv("KRAKEN_OCR_MODEL")
    if configured:
        return configured
    try:
        from platformdirs import user_data_dir
        models = [path for path in Path(user_data_dir("htrmopo")).rglob("*.mlmodel")
                  if path.is_file()]
    except Exception:
        return None
    if not models:
        return None
    return str(max(models, key=lambda path: path.stat().st_mtime))


class AnnotationIn(BaseModel):
    id: str
    type: str = Field(pattern="^(region|line|word|record)$")
    parent_id: str | None = None
    polygon: list[list[int]] | None = None
    baseline: list[list[int]] | None = None
    reading_order: int | None = None
    predicted_text: str | None = None
    corrected_text: str | None = None
    confidence: float | None = None
    is_verified: bool = False
    region_type: str | None = None
    line_type: str | None = None
    record_id: str | None = None
    record_type: str | None = None
    record_label: str | None = None
    completeness: str | None = None
    entity_type: ENTITY_TYPES | None = None
    token_kind: str | None = None
    legibility: str | None = None
    normalized_text: str | None = None
    continues_region_id: str | None = None
    continues_record_id: str | None = None
    fragment_order: int | None = None
    fragment_role: str | None = None
    scribe_id: str | None = None
    scribe_role: str | None = None
    context_label: Literal[
        "baptized_name", "father_name", "mother_name", "godfather_name",
        "godmother_name", "witness_name", "place", "occupation", "date",
        "clergy_name", "relationship", "other",
    ] | None = None
    is_ambiguous: bool = False
    prediction_action: Literal["accepted", "edited", "rejected"] | None = None
    # PER-04: motivo de uma alteração de texto (Cacho e Vinho são obrigados a dar).
    change_reason: str | None = Field(default=None, max_length=500)


def confirmation_quorum(is_ambiguous: bool) -> int:
    """Peso necessário para validar (STV-05/06): sempre 10, de pessoas diferentes.
    Na linha com dúvida, quem marcou a dúvida não conta."""
    return line_review.THRESHOLD


def _insert_compat(table: str, rows: list[dict], optional: tuple[str, ...]):
    """Grava com as colunas novas (migration 057); sem elas, grava o resto."""
    client = _client()
    try:
        return client.table(table).insert(rows).execute()
    except APIError as exc:
        if not any(key in str(exc) for key in optional):
            raise
        logger.warning("Coluna da migration 057 ausente em %s; gravando sem %s", table, optional)
        return client.table(table).insert([{k: v for k, v in row.items() if k not in optional} for row in rows]).execute()


def _client():
    return get_supabase_client()


def _image(image_id: str) -> dict:
    result = _client().table("images").select("*").eq(
        "id", image_id).limit(1).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Imagem não encontrada.")
    return result.data[0]


def _image_url(row: dict) -> str:
    return with_image_urls([row])[0]["image_url"]


def _byte_location(row: dict) -> str:
    """Onde estão os bytes da imagem: 'storage' (Supabase), 'remote'
    (source_url de provedor) ou 'browser' (só na cache do navegador — IMP-03)."""
    if row.get("storage_path"):
        return "storage"
    if row.get("source_url"):
        return "remote"
    return "browser"


def _remote_image_allowed(url: str | None) -> bool:
    if not url:
        return False
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    return parsed.scheme == "https" and parsed.hostname in REMOTE_IMAGE_HOSTS


def _acquire_image_bytes(page: dict) -> bytes:
    """Obtém os bytes da imagem para o Kraken: Storage, fonte remota
    permitida ou erro quando os bytes só existem no navegador (IMP-03)."""
    if page.get("storage_path") and page.get("storage_bucket"):
        return _client().storage.from_(page["storage_bucket"]).download(page["storage_path"])
    source = page.get("source_url") or ""
    if _remote_image_allowed(source):
        try:
            with httpx.stream("GET", source, timeout=REMOTE_IMAGE_TIMEOUT,
                              follow_redirects=False) as response:
                if response.status_code != 200:
                    raise HTTPException(
                        status_code=502,
                        detail=f"A fonte devolveu HTTP {response.status_code}.")
                content_type = response.headers.get("content-type", "")
                if not content_type.lower().startswith("image/"):
                    raise HTTPException(
                        status_code=502,
                        detail="A fonte não devolveu uma imagem.")
                chunks: list[bytes] = []
                total = 0
                for chunk in response.iter_bytes():
                    total += len(chunk)
                    if total > REMOTE_IMAGE_MAX_BYTES:
                        raise HTTPException(
                            status_code=502,
                            detail="A imagem da fonte excede o limite de tamanho.")
                    chunks.append(chunk)
                return b"".join(chunks)
        except httpx.HTTPError as exc:
            raise HTTPException(
                status_code=502, detail="Falha ao obter a imagem da fonte.") from exc
    raise HTTPException(
        status_code=422,
        detail="Imagem disponível apenas no cache do navegador. "
               "Envie o ficheiro para processamento.")


def _server_acquirable(row: dict) -> bool:
    """O backend consegue obter os bytes sem ajuda do navegador?"""
    return bool(row.get("storage_path")) or _remote_image_allowed(row.get("source_url"))


def _filled(value) -> bool:
    text = str(value if value is not None else "").strip()
    return bool(text) and text != "0"


def document_missing_metadata(document: dict, collection: dict | None = None,
                              location: dict | None = None) -> list[str]:
    """Campos obrigatórios em falta para associar imagens ao livro (IMP-03).

    O livro pode guardar os metadados em `metadata` (importação DIGITARQ) ou
    herdá-los da coleção (livro manual). `location` é a localização derivada
    de `place_id` quando os campos de texto estão vazios."""
    meta = document.get("metadata") or {}
    collection = collection or {}
    location = location or {}
    missing: list[str] = []
    if not _filled(document.get("title")):
        missing.append("título")
    # Uma localização explícita do livro não deve ser completada com outra
    # geografia da coleção. Places é a referência quando foi selecionado.
    book_location = bool(meta.get("place_id")) or any(_filled(meta.get(k)) for k in ("parish", "municipality", "district"))
    sources = (location, meta) if meta.get("place_id") else ((meta, location) if book_location else (location, collection))
    for key, label in (("parish", "paróquia"), ("municipality", "concelho"), ("district", "distrito")):
        if not any(_filled(source.get(key)) for source in sources):
            missing.append(label)
    def year(value):
        if isinstance(value, bool):
            return None
        match = re.fullmatch(r"([0-9]{1,4})(?:-[0-9]{2}-[0-9]{2})?", str(value or "").strip())
        if not match or not 1 <= int(match[1]) <= 9999:
            return None
        if '-' in str(value):
            try:
                datetime.strptime(str(value).strip(), "%Y-%m-%d")
            except ValueError:
                return None
        return int(match[1])
    period_source = meta if any(_filled(meta.get(k)) for k in ("start_year", "end_year", "date_initial", "date_final")) else collection
    if any(_filled(period_source.get(k)) for k in ("start_year", "end_year")):
        raw_start, raw_end = period_source.get("start_year"), period_source.get("end_year")
    else:
        raw_start = period_source.get("start_date") or period_source.get("date_initial")
        raw_end = period_source.get("end_date") or period_source.get("date_final")
    start, end = year(raw_start), year(raw_end)
    if ((start is None and end is None) or (raw_start and start is None)
            or (raw_end and end is None) or (start and end and start > end)):
        missing.append("período")
    record_type = next((v for v in (meta.get("record_type"), collection.get("book_type"), collection.get("record_type")) if _filled(v)), None)
    if not record_type:
        missing.append("tipo de livro")
    return missing


def document_metadata_context(document_id: str) -> tuple[dict, dict | None, dict | None]:
    """Livro + coleção + localização derivada de `place_id` (IMP-03)."""
    client = _client()
    rows = client.table("documents").select(
        "id,title,collection_id,metadata").eq(
        "id", document_id).limit(1).execute().data or []
    if not rows:
        raise HTTPException(status_code=404, detail="Livro não encontrado.")
    document = rows[0]
    collection = None
    if document.get("collection_id"):
        found = client.table("collections").select(
            "id,book_type,start_date,end_date,parish,municipality,district,place_id"
        ).eq("id", document["collection_id"]).limit(1).execute().data or []
        collection = found[0] if found else None
    meta = document.get("metadata") or {}
    place_id = meta.get("place_id")
    if not place_id and not any(_filled(meta.get(k)) for k in ("parish", "municipality", "district")):
        place_id = (collection or {}).get("place_id")
    return document, collection, place_location(place_id) if place_id else None


def require_document_metadata(document_id: str) -> dict:
    """Barreira IMP-03: sem metadados obrigatórios, nenhuma imagem é associada."""
    document, collection, location = document_metadata_context(document_id)
    missing = document_missing_metadata(document, collection, location)
    if missing:
        raise HTTPException(
            status_code=422,
            detail="Campos obrigatórios em falta: " + ", ".join(missing) + ".")
    return document


def with_image_urls(rows: list[dict]) -> list[dict]:
    """Assina as URLs das imagens em lote; uma imagem ausente não derruba a lista."""
    by_bucket: dict[str, set[str]] = defaultdict(set)
    for row in rows:
        if row.get("storage_bucket") and row.get("storage_path"):
            by_bucket[row["storage_bucket"]].add(row["storage_path"])
    urls: dict[tuple[str, str], str] = {}
    storage = _client().storage
    for bucket, paths in by_bucket.items():
        try:
            signed = storage.from_(bucket).create_signed_urls(sorted(paths), SIGNED_URL_TTL)
        except Exception:
            logger.exception("Falha ao assinar imagens do bucket %s", bucket)
            continue
        for item in signed:
            url = item.get("signedURL") or item.get("signedUrl")
            if url and not item.get("error"):
                urls[(bucket, item["path"])] = url
    return [{**row, "image_url": urls.get(
        (row.get("storage_bucket"), row.get("storage_path")),
        row.get("source_url") or ""),
        "byte_location": _byte_location(row)} for row in rows]


def _with_capture(rows: list[dict]) -> list[dict]:
    """Anexa capture_id (captura primária) a cada imagem."""
    ids = [row["id"] for row in rows]
    if not ids:
        return rows
    captures = _client().table("face_captures").select(
        "id,image_id,is_primary").in_("image_id", ids).execute().data or []
    primary = {row["image_id"]: row for row in captures if row.get("is_primary")}
    fallback = {row["image_id"]: row for row in captures}
    chosen = {image_id: primary.get(image_id) or fallback.get(image_id)
              for image_id in ids}
    return [{**row, "capture_id": (chosen.get(row["id"]) or {}).get("id")}
            for row in rows]


def _ensure_capture(image: dict) -> dict:
    """Garante leaf/face/face_capture para a imagem (modelo físico).

    Cada imagem de digitalização corresponde, por ora, a uma face
    'front' de uma folha provisória 'unclassified'.
    """
    client = _client()
    existing = client.table("face_captures").select("*").eq(
        "image_id", image["id"]).order("created_at").execute().data or []
    if existing:
        return next((row for row in existing if row.get("is_primary")), existing[0])

    document = client.table("documents").select("sides_default").eq(
        "id", image["document_id"]).limit(1).execute().data
    sides = (document[0].get("sides_default") if document else None) or "unknown"
    def ensure(table: str, payload: dict, filters: dict) -> dict:
        def lookup():
            query = client.table(table).select("*")
            for key, value in filters.items():
                query = query.eq(key, value)
            return query.limit(1).execute().data or []
        rows = lookup()
        if rows:
            return rows[0]
        try:
            rows = client.table(table).insert(payload).execute().data or []
        except APIError as exc:
            if exc.code != "23505":
                raise
            rows = lookup()
            if not rows:
                raise HTTPException(409, "Suporte físico já ocupado; nenhuma anotação foi alterada.") from exc
        if not rows:
            rows = lookup()  # Recupera INSERT confirmado sem representação retornada.
        if not rows:
            raise HTTPException(502, "Não foi possível completar o suporte físico; repita a importação.")
        return rows[0]

    leaf = ensure("leaves", {
        "document_id": image["document_id"], "physical_order": image.get("digital_order") or 1,
        "kind": "unclassified", "sides_used": sides,
    }, {"document_id": image["document_id"], "physical_order": image.get("digital_order") or 1, "kind": "unclassified"})
    face = ensure("faces", {"leaf_id": leaf["id"], "side": "front", "content_state": "unknown"},
                  {"leaf_id": leaf["id"], "side": "front"})
    return ensure("face_captures", {
        "face_id": face["id"], "image_id": image["id"],
        "position": "single", "coverage": "full", "is_primary": True,
    }, {"face_id": face["id"], "image_id": image["id"]})



def _parallel(fn, items, workers: int = 8) -> list:
    """Map paralelo sobre itens independentes (chunks de REST)."""
    items = list(items)
    if len(items) <= 1:
        return [fn(item) for item in items]
    with ThreadPoolExecutor(max_workers=min(workers, len(items))) as pool:
        futures = [pool.submit(copy_context().run, fn, item) for item in items]
        return [future.result() for future in futures]


def _gather(*callables) -> list:
    """Executa chamadas REST independentes em paralelo, na ordem pedida."""
    with ThreadPoolExecutor(max_workers=len(callables)) as pool:
        futures = [pool.submit(copy_context().run, fn) for fn in callables]
        return [future.result() for future in futures]


def _ensure_fallback_region(client, capture: dict, page: dict, *, exclude_ids: list[str] | None = None) -> str:
    """Área "unclassified" que recebe linhas sem área-mãe.

    lines.region_id é NOT NULL e FK para regions — linhas cujas áreas
    foram excluídas ou que nunca tiveram pai caem aqui em vez de sumir.
    """
    rows = client.table("regions").select("id,origin,source_xml_id").eq(
        "capture_id", capture["id"]).in_(
        "region_type", ["", "unclassified"]).execute().data or []
    rows = [row for row in rows if row["id"] not in (exclude_ids or [])]
    technical = [row for row in rows if row.get("source_xml_id") == ORPHAN_REGION_MARKER]
    if technical:
        return technical[0]["id"]
    width = int(page.get("width_px") or page.get("width") or 0)
    height = int(page.get("height_px") or page.get("height") or 0)
    polygon = ([[0, 0], [width, 0], [width, height], [0, height]]
               if width and height else [[0, 0], [1, 0], [1, 1], [0, 1]])
    created = client.table("regions").insert({
        "id": str(uuid.uuid5(uuid.NAMESPACE_URL, f"htr:orphan-lines:{capture['id']}")),
        "capture_id": capture["id"], "region_type": "unclassified",
        "source_xml_id": ORPHAN_REGION_MARKER,
        "polygon": polygon, "reading_order": 0, "origin": "human",
    }).execute().data or []
    if not created:
        raise HTTPException(
            status_code=502,
            detail="Não foi possível criar a área de fallback para a linha.")
    return created[0]["id"]


def _chunked_delete(table: str, column: str, ids: list[str]) -> None:
    client = _client()
    chunks = [ids[start:start + 50] for start in range(0, len(ids), 50)]
    _parallel(
        lambda chunk: client.table(table).delete().in_(
            column, chunk).execute(), chunks)


def _select_in(table: str, column: str, ids: list[str], select: str = "*", *, paginate: bool = False, order_columns: tuple[str, ...] = ("id",), chunk_size: int = 200, workers: int = 8) -> list[dict]:
    if not ids:
        return []
    client = _client()
    # Chunks run in parallel, but pages inside one chunk are sequential. For
    # many child rows per id, a smaller chunk_size keeps each chunk to a single
    # page so the whole fetch costs about one round trip per worker wave.
    chunks = [ids[start:start + chunk_size] for start in range(0, len(ids), chunk_size)]

    def fetch(chunk: list[str]) -> list[dict]:
        if not paginate:
            return client.table(table).select(select).in_(column, chunk).execute().data or []
        rows = []
        while True:
            offset = len(rows)
            query = client.table(table).select(select).in_(column, chunk)
            for order_column in order_columns:
                query = query.order(order_column)
            batch = query.range(offset, offset + 499).execute().data or []
            rows.extend(batch)
            if len(batch) < 500:
                return rows

    rows: list[dict] = []
    for chunk_rows in _parallel(fetch, chunks, workers):
        rows += chunk_rows
    return rows


SPECIFIC_CONTENT_TABLES = {
    "baptism": "baptism_record_content",
    "marriage": "marriage_record_content",
    "death": "death_record_content",
}


def _merge_event(content: dict, event: dict, record_type: str) -> None:
    """Preserva o texto da fonte e só expõe datas exatas nas colunas de dia."""
    kind = event["event_type_id"]
    if kind != record_type and (kind, record_type) != ("birth", "baptism"):
        return
    prefix = "birth" if kind == "birth" else "event"
    content[f"{prefix}_id"] = event["event_id"]
    key = f"{prefix}_date_detail"
    detail = dict(content.get(key) or {})
    if event.get("event_date") or event.get("period_description"):
        detail.update(anchor=event["event_date"], precision=event["date_precision"] or "day",
                      qualifier=event["qualifier"])
        for field, column in (("end", "date_end"), ("end_precision", "end_precision"),
                              ("description", "period_description"), ("time", "event_time"),
                              ("time_precision", "time_precision"), ("time_end", "time_end"),
                              ("day_part", "day_part"), ("time_approximate", "time_approximate")):
            if event.get(column) is not None:
                detail[field] = event[column]
        content[key] = detail
    if prefix == "event":
        content["event_date"] = (event["event_date"] if event["date_precision"] == "day"
                                 and event["qualifier"] == "on" else None)
        content["event_place_id"] = event.get("place_id")
        content["place"] = event.get("place_text") or content.get("place")
    else:
        content["birth_place"] = event.get("place_text") or content.get("birth_place")


def _record_contents(record_ids: list[str]) -> dict[str, dict]:
    """Conteúdo estruturado mesclado por registro: record_content (campos
    comuns) + tabela específica do tipo (baptism/marriage/death)."""
    if not record_ids:
        return {}
    common_rows, type_rows, person_rows, event_rows = _gather(
        lambda: _select_in("record_content", "record_id", record_ids),
        lambda: _select_in("records", "id", record_ids, "id,record_type"),
        lambda: _select_in("record_persons", "record_id", record_ids),
        lambda: _select_in("event_sources", "source_record_id", record_ids,
                           "source_record_id,sync_kind,events!event_sources_event_id_fkey(*)",
                           paginate=True, order_columns=("source_record_id", "event_id")),
    )
    type_of = {row["id"]: row.get("record_type") for row in type_rows}
    result: dict[str, dict] = {}
    for row in common_rows:
        result[row["record_id"]] = {
            key: value for key, value in row.items()
            if key not in ("id", "record_id", "created_at", "updated_at")}
    for record_type, table in SPECIFIC_CONTENT_TABLES.items():
        ids = [rid for rid in record_ids if type_of.get(rid) == record_type]
        for row in _select_in(table + "_expanded" if record_type in ("baptism","marriage") else table, "record_id", ids):
            merged = result.setdefault(row["record_id"], {})
            for key, value in row.items():
                if key not in ("id", "record_id", "created_at", "updated_at"):
                    merged[key] = value
    # Fontes secundárias não substituem a leitura do registro principal.
    for link in event_rows:
        rid = link["source_record_id"]
        event = link.get("events")
        if event and link.get("sync_kind"):
            _merge_event(result.setdefault(rid, {}), event, type_of.get(rid))
    # Pessoas referidas (nome do referido): 1 linha por pessoa em
    # record_persons — casamento tem 2 (noivos), batismo/óbito 1.
    for row in person_rows:
        merged = result.setdefault(row["record_id"], {})
        persons = merged.setdefault("persons", [])
        persons.append({
            "seq": row.get("seq"), "role": row.get("role"),
            "name": row.get("name"), "person_id": row.get("person_id")})
    for merged in result.values():
        persons = merged.get("persons")
        if persons:
            persons.sort(key=lambda p: p.get("seq") or 0)
    return result


def _display_label(record_type: str | None, content: dict | None) -> str | None:
    """Rótulo legível do registro a partir do conteúdo validado:
    'Batismo de José Maria, 19 de janeiro de 1903, Tinelhas'.
    Sem conteúdo validado retorna None → o front cai no placeholder."""
    if not content:
        return None
    place = (content.get("place") or content.get("parish") or "").strip()
    date = "/".join(str(content.get("event_date") or "").split("-")[::-1])
    persons = [p for p in (content.get("persons") or []) if p.get("name") and p.get("role") in (None, "referred", "spouse_a", "spouse_b")]
    names = [str(p["name"]).strip() for p in persons]
    if record_type == "baptism":
        label = "Batismo" + (f" de {names[0]}" if names else "")
    elif record_type == "marriage":
        label = "Casamento" + (" de " + " e ".join(names) if names else "")
    elif record_type == "death":
        label = "Óbito" + (f" de {names[0]}" if names else "")
    else:
        return None
    extras = [part for part in (date, place) if part]
    if extras:
        label += ", " + ", ".join(extras)
    has_detail = label not in ("Batismo", "Casamento", "Óbito") or bool(extras)
    return label if has_detail else None


def _bbox(polygon: list[list[int]] | None) -> list[list[int]]:
    if not polygon:
        return []
    xs = [p[0] for p in polygon]
    ys = [p[1] for p in polygon]
    x0, y0, x1, y1 = min(xs), min(ys), max(xs), max(ys)
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


def _center(polygon: list[list[int]] | None) -> tuple[float, float]:
    box = _bbox(polygon)
    if not box:
        return (0.0, 0.0)
    xs = [p[0] for p in polygon]
    ys = [p[1] for p in polygon]
    return ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2)


def _point_in_poly(x: float, y: float, polygon: list[list[int]]) -> bool:
    """Ray casting: o ponto está dentro do polígono?"""
    inside = False
    j = len(polygon) - 1
    for i in range(len(polygon)):
        xi, yi = polygon[i]
        xj, yj = polygon[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


@router.get("")
def list_pages(document_id: str | None = None) -> list[dict]:
    query = _client().table("images").select("*").order("digital_order")
    if document_id:
        query = query.eq("document_id", document_id)
    rows = query.execute().data or []
    return _with_capture(with_image_urls(rows))


def _page_review_counts() -> dict[str, dict] | None:
    """Contagens por captura via RPC (migração 050); None se a função ainda não existe."""
    try:
        rows = _client().rpc("page_review_counts", {}).execute().data or []
    except APIError as exc:
        if str(getattr(exc, "code", "")) in {"PGRST202", "42883"}:
            return None
        raise
    stats: dict[str, dict] = {}
    for row in rows:
        entry = {key: int(row.get(key) or 0) for key in ("lines_total", "lines_done", "words_total", "words_done")}
        if row.get("lines_confirmed"):
            entry["lines_confirmed"] = int(row["lines_confirmed"])
        stats[row["capture_id"]] = entry
    return stats


@router.get("/summary")
def pages_summary() -> list[dict]:
    """Resumo de revisão por página: contagens de linhas/palavras e quantas
    já estão corrigidas (verificadas ou com transcrição/palavra humana)."""
    client = _client()
    images = []
    while True:
        batch = client.table("images").select(
            "id,document_id,original_filename,digital_order").order("id").range(len(images),len(images)+499).execute().data or []
        images.extend(batch)
        if len(batch)<500: break
    if not images:
        return []
    image_ids = [row["id"] for row in images]
    captures = _select_in("face_captures", "image_id", image_ids,
                          "id,image_id,is_primary", paginate=True)
    primary: dict[str, dict] = {}
    fallback: dict[str, dict] = {}
    for capture in captures:
        fallback.setdefault(capture["image_id"], capture)
        if capture.get("is_primary"):
            primary[capture["image_id"]] = capture
    capture_by_image = {image_id: primary.get(image_id) or fallback.get(image_id)
                        for image_id in image_ids}
    capture_ids = [row["id"] for row in capture_by_image.values() if row]

    regions = _select_in("regions", "capture_id", capture_ids,
                         "id,capture_id,record_id", paginate=True)
    region_to_capture = {row["id"]: row["capture_id"] for row in regions}
    region_ids = list(region_to_capture)
    # Whole-collection scan: tens of thousands of words. Small id chunks keep
    # each request to one 500-row page so the pages run in parallel instead of
    # sequentially inside one big chunk; words and transcriptions are independent.
    def line_chain():
        lines = _select_in("lines", "region_id", region_ids, "id,region_id,is_verified",
                           paginate=True, chunk_size=10, workers=12)
        line_ids = [row["id"] for row in lines]
        words, transcriptions = _gather(
            lambda: _select_in("words", "line_id", line_ids, "id,line_id,origin,is_verified",
                               paginate=True, chunk_size=80, workers=16),
            lambda: _select_in("line_transcriptions", "line_id", line_ids,
                               "line_id,is_current,is_verified,source",
                               paginate=True, chunk_size=200, workers=8),
        )
        return lines, words, transcriptions

    def review_stats() -> dict[str, dict]:
        # Contagens agregadas no banco (migração 050); sem ela, o cálculo antigo.
        counts = _page_review_counts()
        if counts is not None:
            return counts
        lines, words, transcriptions = line_chain()
        human_lines = {row["line_id"] for row in transcriptions
                       if row.get("is_current") and row.get("source") == "human"}
        confirmed_lines = {row["line_id"] for row in transcriptions
                           if row.get("is_current") and row.get("is_verified") and row.get("source") == "human"}

        stats: dict[str, dict] = {}
        for line in lines:
            capture_id = region_to_capture.get(line.get("region_id") or "")
            entry = stats.setdefault(capture_id, {"lines_total": 0, "lines_done": 0,
                                                  "words_total": 0, "words_done": 0})
            entry["lines_total"] += 1
            if line.get("is_verified") and line["id"] in confirmed_lines:
                entry["lines_confirmed"] = entry.get("lines_confirmed", 0) + 1
            if line.get("is_verified") or line["id"] in human_lines:
                entry["lines_done"] += 1
        line_by_id = {row["id"]: row for row in lines}
        for word in words:
            line = line_by_id.get(word["line_id"])
            if not line:
                continue
            capture_id = region_to_capture.get(line.get("region_id") or "")
            entry = stats.setdefault(capture_id, {"lines_total": 0, "lines_done": 0,
                                                  "words_total": 0, "words_done": 0})
            entry["words_total"] += 1
            if word.get("origin") == "human" or word.get("is_verified"):
                entry["words_done"] += 1
        return stats

    # Registros que tocam cada página — a etapa de validação de dados
    # (/records/:id) parte daqui. A pertinência vem de regions.record_id:
    # cada área-componente carrega seu vínculo explícito, independentemente do pai físico.
    # Não depende das linhas, então carrega em paralelo com elas.
    record_regions = [row for row in regions if row.get("record_id")]
    record_ids = sorted({row["record_id"] for row in record_regions})
    document_ids = sorted({row["document_id"] for row in images})
    stats, documents, records, contents = _gather(
        review_stats,
        lambda: {row["id"]: row for row in _select_in("documents", "id", document_ids, "id,title")},
        lambda: {row["id"]: row for row in _select_in("records", "id", record_ids, "id,record_type,record_label")},
        lambda: _record_contents(record_ids),
    )
    page_records: dict[str, list[dict]] = {}
    image_by_capture = {capture["id"]: image_id
                        for image_id, capture in capture_by_image.items() if capture}
    for region in record_regions:
        record = records.get(region["record_id"])
        image_id = image_by_capture.get(region["capture_id"])
        if not record or not image_id:
            continue
        entries = page_records.setdefault(image_id, [])
        if not any(entry["id"] == record["id"] for entry in entries):
            entries.append({
                "id": record["id"],
                "record_type": record.get("record_type"),
                "record_label": record.get("record_label"),
                "display_label": _display_label(
                    record.get("record_type"), contents.get(record["id"])),
                "is_verified": bool((contents.get(record["id"]) or {}).get("is_verified")),
            })

    result = []
    for image in images:
        capture = capture_by_image.get(image["id"])
        entry = stats.get(capture["id"], {}) if capture else {}
        lines_total = entry.get("lines_total", 0)
        words_total = entry.get("words_total", 0)
        lines_done = entry.get("lines_done", 0)
        words_done = entry.get("words_done", 0)
        # Gate da validação: só as LINHAS precisam estar revistas — o dado
        # de treino é o polígono da linha + texto corrigido. Palavras são
        # detalhe de segmentação e não bloqueiam a entrada na validação.
        if lines_total and entry.get("lines_confirmed", 0) == lines_total:
            status = "complete"
        elif lines_done or words_done:
            status = "in_review"
        else:
            status = "pending"
        result.append({
            "page_id": image["id"],
            "document_id": image["document_id"],
            "document_title": (documents.get(image["document_id"]) or {}).get("title"),
            "filename": image.get("original_filename"),
            "page_number": image.get("digital_order"),
            "lines_total": lines_total, "lines_done": lines_done,
            "lines_confirmed": entry.get("lines_confirmed", 0),
            "words_total": words_total, "words_done": words_done,
            "status": status,
            "records": page_records.get(image["id"], []),
        })
    return result


@router.get("/{page_id}")
def get_page(page_id: str, user: User = Depends(current_user)) -> dict:
    from ..core.archive_access import visible_document_ids

    row = _image(page_id)
    if row["document_id"] not in visible_document_ids(user, [row["document_id"]]):
        raise HTTPException(404, "Página não encontrada.")
    return _page_from_image(row)


def _page_from_image(row: dict) -> dict:
    return {**_with_capture([row])[0], "image_url": _image_url(row),
            "byte_location": _byte_location(row)}


@router.post("/import")
async def import_page(
    document_id: str = Form(...),
    page_number: int = Form(...),
    file: UploadFile = File(...),
) -> dict:
    require_document_metadata(document_id)
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Imagem vazia.")
    suffix = Path(file.filename or "page.jpg").suffix.lower() or ".jpg"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as handle:
        handle.write(content)
        local_path = Path(handle.name)
    try:
        with Image.open(local_path) as image:
            width, height = image.size
        digest = hashlib.sha256(content).hexdigest()
        bucket = os.getenv("SUPABASE_IMAGE_BUCKET", "pages")
        storage_path = f"{document_id}/{digest}{suffix}"
        client = _client()
        duplicate = client.table("images").select("document_id,digital_order,original_filename").eq(
            "sha256", digest).limit(1).execute().data
        if duplicate and (duplicate[0]["document_id"], duplicate[0]["digital_order"]) != (
                document_id, page_number):
            raise HTTPException(status_code=409, detail=(
                f"A imagem {file.filename or ''} já foi importada "
                f"(imagem {duplicate[0]['digital_order']} de outro livro ou deste)."))
        same_name = client.table("images").select("digital_order").eq(
            "document_id", document_id).eq(
            "original_filename", file.filename or "").limit(1).execute().data
        if same_name:
            raise HTTPException(status_code=409, detail=(
                f"Já existe a imagem {same_name[0]['digital_order']} com o nome "
                f"{file.filename} neste livro."))
        client.storage.from_(bucket).upload(
            storage_path, content,
            {"content-type": file.content_type or "image/jpeg", "upsert": "true"},
        )
        result = client.table("images").upsert({
            "document_id": document_id, "digital_order": page_number,
            "original_filename": file.filename or storage_path,
            "storage_bucket": bucket, "storage_path": storage_path,
            "width_px": width, "height_px": height, "sha256": digest,
            "status": "imported",
        }, on_conflict="document_id,digital_order").execute()
        if not result.data:
            raise HTTPException(status_code=502, detail="Imagem não foi persistida.")
        row = result.data[0]
        _ensure_capture(row)
        _queue_segment(row["id"])
        return {**_with_capture([row])[0], "image_url": _image_url(row)}
    finally:
        local_path.unlink(missing_ok=True)


class LocalImportPage(BaseModel):
    page_number: int = Field(ge=1)
    filename: str = Field(min_length=1)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}")
    width_px: int = Field(gt=0)
    height_px: int = Field(gt=0)


class LocalImportIn(BaseModel):
    document_id: str
    pages: list[LocalImportPage] = Field(min_length=1, max_length=500)


@router.post("/import-local")
def import_local(payload: LocalImportIn, user: User = Depends(current_user)) -> list[dict]:
    """Regista imagens locais SEM receber bytes (IMP-03): o ficheiro fica na
    cache do navegador e os metadados + sha256 vão para `images` com
    storage_path/source_url NULL (byte_location='browser')."""
    client = _client()
    require_document_metadata(payload.document_id)
    numbers = [page.page_number for page in payload.pages]
    if len(set(numbers)) != len(numbers):
        raise HTTPException(status_code=422, detail="Ordem de página repetida.")
    digests = [page.sha256 for page in payload.pages]
    if len(set(digests)) != len(digests):
        raise HTTPException(status_code=422, detail="Imagem repetida na seleção.")
    # Pré-valida o lote inteiro. INSERT em lote é atômico; nunca substitui uma posição.
    existing = []
    offset = 0
    while True:
        batch = client.table("images").select("*").eq("document_id", payload.document_id).order("id").range(offset, offset + 999).execute().data or []
        existing.extend(batch)
        if len(batch) < 1000:
            break
        offset += len(batch)
    by_order = {row["digital_order"]: row for row in existing}
    by_hash = {row.get("sha256"): row for row in existing if row.get("sha256")}
    by_name = {row.get("original_filename"): row for row in existing}
    fresh = []
    if len({p.filename for p in payload.pages}) != len(payload.pages):
        raise HTTPException(422, "Nome de imagem repetido na seleção.")
    for page in payload.pages:
        same = by_hash.get(page.sha256)
        if same:
            if (same.get("width_px"), same.get("height_px")) != (page.width_px, page.height_px):
                raise HTTPException(409, "As dimensões não correspondem à imagem existente.")
            # Reenvio restaura a cache sem alterar cadastro/anotações.
            continue
        if page.page_number in by_order or page.filename in by_name:
            raise HTTPException(409, "A posição ou o nome já pertence a outra imagem. Atualize a lista do livro.")
        duplicate = client.table("images").select("id").eq("sha256", page.sha256).limit(1).execute().data
        if duplicate:
            raise HTTPException(409, "Esta imagem já pertence a outro livro.")
        fresh.append({"document_id": payload.document_id, "digital_order": page.page_number,
                      "original_filename": page.filename, "storage_bucket": os.getenv("SUPABASE_IMAGE_BUCKET", "pages"),
                      "storage_path": None, "source_url": None, "provider": "upload",
                      "width_px": page.width_px, "height_px": page.height_px,
                      "sha256": page.sha256, "status": "imported"})
    if fresh:
        try:
            client.table("images").insert(fresh).execute()
        except APIError as exc:
            if exc.code == "23505":
                raise HTTPException(409, "Outra importação ocupou esta posição ou imagem. Atualize e tente novamente.") from exc
            raise
    # Releitura também cobre respostas perdidas; capturas são recuperáveis na repetição.
    stored = client.table("images").select("*").eq("document_id", payload.document_id).in_("sha256", digests).execute().data or []
    for row in stored:
        _ensure_capture(row)
    return _with_capture(with_image_urls(stored))



def _poly_area(polygon: list[list[int]] | None) -> float:
    """Área do polígono (shoelace) — usada para achar a área mais interna."""
    if not polygon or len(polygon) < 3:
        return 0.0
    area = 0.0
    for index, (x1, y1) in enumerate(polygon):
        x2, y2 = polygon[(index + 1) % len(polygon)]
        area += x1 * y2 - x2 * y1
    return abs(area) / 2


DEDUP_IOU = 0.6
DEDUP_IOU_AMBIGUOUS = 0.45


def _bbox(points: list[list[int]] | None) -> tuple[float, float, float, float] | None:
    if not points:
        return None
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    return min(xs), min(ys), max(xs), max(ys)


def _bbox_iou(a: tuple[float, ...], b: tuple[float, ...]) -> float:
    ix0, iy0 = max(a[0], b[0]), max(a[1], b[1])
    ix1, iy1 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix1 - ix0) * max(0.0, iy1 - iy0)
    if inter <= 0:
        return 0.0
    area_a = (a[2] - a[0]) * (a[3] - a[1])
    area_b = (b[2] - b[0]) * (b[3] - b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


def _line_duplicate_score(new: dict, old: dict) -> float | None:
    """IoU de bbox entre duas linhas, com compatibilidade espacial.

    Retorna o IoU quando a correspondência é plausível (áreas e centros
    compatíveis) ou None quando os pares devem ser preservados como linhas
    distintas. IoU de bbox é suficiente para linhas de texto: o polígono é
    fino e a caixa o aproxima bem.
    """
    nb = _bbox(new.get("polygon"))
    ob = _bbox(old.get("polygon"))
    if not nb or not ob:
        return None
    iou = _bbox_iou(nb, ob)
    if iou < DEDUP_IOU_AMBIGUOUS:
        return None
    area_new = (nb[2] - nb[0]) * (nb[3] - nb[1])
    area_old = (ob[2] - ob[0]) * (ob[3] - ob[1])
    if area_new <= 0 or area_old <= 0:
        return None
    if min(area_new, area_old) / max(area_new, area_old) < 0.4:
        return None
    dist = ((nb[0] + nb[2] - ob[0] - ob[2]) ** 2
            + (nb[1] + nb[3] - ob[1] - ob[3]) ** 2) ** 0.5 / 2
    max_dim = max(nb[2] - nb[0], nb[3] - nb[1], ob[2] - ob[0], ob[3] - ob[1])
    if dist > 0.5 * max_dim:
        return None
    return iou


def proposed_regions(parsed: dict, existing: list[dict], capture_id: str) -> tuple[list[dict], list[dict]]:
    """Áreas propostas pela IA + linhas com a área certa.

    As TextRegion do Kraken entram como propostas («unclassified», origem
    auto_segmentation): a primeira etapa do editor é conferir e ajustar essas
    áreas, sem criar unidade documental. Linhas dentro de uma área
    desenhada por uma pessoa (ou ligada a um registro) ficam nela; as demais
    ficam na área que o Kraken detectou. Linha sem área fica com
    region_id vazio e vai para a área técnica de reserva."""
    anchors = [row for row in existing if row.get("origin") == "human" and row.get("source_xml_id") != ORPHAN_REGION_MARKER
               or row.get("record_id")]
    anchor_ids = {row["id"] for row in anchors}
    lines = parsed["lines"]
    if anchors:
        _assign_lines_to_regions(lines, anchors)
    kraken = {row["id"]: {**row, "capture_id": capture_id} for row in parsed.get("regions") or []}
    used: set[str] = set()
    for line in lines:
        if line.get("region_id") in anchor_ids:
            continue
        if line.get("region_id") in kraken:
            used.add(line["region_id"])
        else:
            line["region_id"] = None
    # Área do Kraken coberta por uma área humana já existente não volta a aparecer.
    return [row for region_id, row in kraken.items() if region_id in used], lines


def _anchor_regions(existing: list[dict]) -> list[dict]:
    """Áreas desenhadas por pessoas ou ligadas a um registro (mesma regra de proposed_regions)."""
    return [row for row in existing
            if row.get("source_xml_id") != ORPHAN_REGION_MARKER and row.get("polygon")
            and (row.get("origin") == "human" or row.get("record_id"))]


RECORD_PROPOSAL_PREFIX = "record-proposal-"
_CALIBRATION_TTL = 600.0
_calibration_cache: dict[str, tuple[float, record_proposals.Calibration]] = {}
_calibration_lock = threading.Lock()


def _record_proposals_enabled() -> bool:
    return (os.getenv("RECORD_PROPOSALS") or "1").strip().lower() not in ("0", "false", "off", "nao", "não")


def _record_calibration(document_id: str | None, *, max_pages: int = 40) -> record_proposals.Calibration:
    """Pesos da sugestão de registros medidos nos registros já associados do livro.

    Exemplos = pares de linhas seguidas em páginas com áreas ligadas a um
    registro (`record_id`, associação explícita). Sem exemplos suficientes,
    ficam os pesos iniciais. Falha de leitura não impede a segmentação.
    """
    if not document_id:
        return record_proposals.Calibration()
    now = time.monotonic()
    with _calibration_lock:
        cached = _calibration_cache.get(document_id)
        if cached and now - cached[0] < _CALIBRATION_TTL:
            return cached[1]
    try:
        images = _select_in("images", "document_id", [document_id], "id,digital_order", paginate=True)
        captures = _select_in("face_captures", "image_id", [row["id"] for row in images], "id,image_id", paginate=True)
        regions = _select_in("regions", "capture_id", [row["id"] for row in captures],
                             "id,capture_id,record_id,source_xml_id", paginate=True)
        order = {row["id"]: row.get("digital_order") or 0 for row in images}
        capture_page = {row["id"]: row["image_id"] for row in captures}
        labelled = sorted({row["capture_id"] for row in regions if row.get("record_id")},
                          key=lambda cid: order.get(capture_page.get(cid), 0))[-max_pages:]
        chosen = [row for row in regions if row["capture_id"] in set(labelled)
                  and row.get("source_xml_id") != ORPHAN_REGION_MARKER]
        lines = _select_in("lines", "region_id", [row["id"] for row in chosen],
                           "id,region_id,polygon,baseline", paginate=True)
        region_by_id = {row["id"]: row for row in chosen}
        examples: list = []
        by_capture: dict[str, list[dict]] = defaultdict(list)
        for line in lines:
            by_capture[region_by_id[line["region_id"]]["capture_id"]].append(line)
        for page_lines in by_capture.values():
            record_of = {line["id"]: region_by_id[line["region_id"]].get("record_id") for line in page_lines}
            examples += record_proposals.boundary_examples(page_lines, record_of)
        calibration = record_proposals.calibrate(examples)
    except Exception:
        logger.warning("Calibragem de registros indisponível para o livro %s", document_id, exc_info=True)
        calibration = record_proposals.Calibration()
    with _calibration_lock:
        _calibration_cache[document_id] = (now, calibration)
    return calibration


def _assemble_segmentation(page: dict, capture: dict, parts: list, anchors: list[dict],
                           content: bytes) -> dict:
    """Junta os recortes do Kraken, limita/apara as linhas e sugere áreas por registro.

    - Linhas de um recorte de área ficam nessa área e não passam do contorno.
    - Linhas do restante da página seguem a regra anterior (âncora que contém
      o centro; senão, sem área), e então são agrupadas em áreas sugeridas,
      uma por registro, sem função e sem `record_id`.
    """
    anchor_by_id = {row["id"]: row for row in anchors}
    lines: list[dict] = []
    words: list[dict] = []
    transcriptions: list[dict] = []
    skipped: list[str] = []
    kraken_regions: list[dict] = []
    line_area: dict[str, list] = {}
    for item, part in parts:
        skipped += part.get("skipped") or []
        words += part["words"]
        transcriptions += part["transcriptions"]
        if item.area_id:
            for line in part["lines"]:
                line["region_id"] = item.area_id
                line_area[line["id"]] = anchor_by_id[item.area_id]["polygon"]
            lines += part["lines"]
            continue
        kraken_regions += part["regions"]
        rest_lines = part["lines"]
        if anchors:
            _assign_lines_to_regions(rest_lines, anchors)
            for line in rest_lines:
                if line.get("region_id") in anchor_by_id:
                    line_area[line["id"]] = anchor_by_id[line["region_id"]]["polygon"]
        lines += rest_lines

    try:
        mask = ink_mask(decode_gray(content))
    except Exception:
        logger.warning("Máscara de tinta indisponível na página %s; linhas sem aparo.", page["id"], exc_info=True)
        mask = None
    refined = refine_lines({"lines": lines, "words": words, "transcriptions": transcriptions},
                           mask, areas=line_area, image_id=page["id"])
    lines, words, transcriptions = refined["lines"], refined["words"], refined["transcriptions"]

    free = [line for line in lines if line.get("region_id") not in anchor_by_id]
    regions: list[dict] = []
    calibration = None
    if free and _record_proposals_enabled():
        calibration = _record_calibration(page.get("document_id"))
        proposals = record_proposals.propose(free, int(page["width_px"]), int(page["height_px"]), calibration, mask=mask)
        line_by_id = {line["id"]: line for line in free}
        for index, proposal in enumerate(proposals, 1):
            source = f"{RECORD_PROPOSAL_PREFIX}{index}"
            region_id = element_id(page["id"], "region", source)
            # A sugestão não invade uma área desenhada por uma pessoa.
            polygon = subtract_areas(proposal.polygon, [row["polygon"] for row in anchors]) or proposal.polygon
            regions.append({
                "id": region_id, "capture_id": capture["id"], "region_type": "unclassified",
                "suggested_type": "MainZone", "polygon": polygon,
                "original_polygon": [p[:] for p in polygon],
                "reading_order": index, "source_xml_id": source, "origin": "auto_segmentation",
            })
            for order, line_id in enumerate(proposal.line_ids, 1):
                line_by_id[line_id]["region_id"] = region_id
                line_by_id[line_id]["reading_order"] = order
    else:
        kraken = {row["id"]: {**row, "capture_id": capture["id"]} for row in kraken_regions}
        used = {line.get("region_id") for line in free if line.get("region_id") in kraken}
        for line in free:
            if line.get("region_id") not in kraken:
                line["region_id"] = None
        regions = [row for region_id, row in kraken.items() if region_id in used]
    return {"regions": regions, "lines": lines, "words": words, "transcriptions": transcriptions,
            "skipped": skipped, "refine": refined.get("refine_stats"),
            "record_proposals": len(regions) if calibration is not None else 0,
            "calibration": calibration.as_dict() if calibration is not None else None}


def _assign_lines_to_regions(lines: list[dict], anchors: list[dict]) -> None:
    """Escolhe a área física que cobre a maior parte de cada linha nova."""
    from shapely.geometry import Polygon

    prepared = [
        (row, Polygon(row["polygon"]).buffer(0))
        for row in anchors if len(row.get("polygon") or []) >= 3
    ]
    for line in lines:
        if len(line.get("polygon") or []) < 3:
            continue
        shape = Polygon(line["polygon"]).buffer(0)
        candidates = []
        for row, anchor in prepared:
            overlap = anchor.intersection(shape).area
            if overlap > shape.area / 2:
                candidates.append((row.get("region_type") == "record", -overlap, anchor.area, row["id"]))
        if candidates:
            line["region_id"] = min(candidates)[-1]



@router.get("/{page_id}/segment-status")
def segment_status(page_id: str) -> dict:
    snapshot = _segment_progress_snapshot(page_id)
    if snapshot["status"] == "idle" and ai_queue.use_queue():
        # Na Vercel quem segmenta é o PC (worker): o andamento vem da fila.
        return ai_queue.segment_progress_from_queue(_client(), page_id) or snapshot
    return snapshot


@router.get("/documents/{document_id}/workflow")
def document_workflow(document_id: str) -> dict[str, str]:
    client = _client()
    images = []
    while True:
        offset = len(images)
        batch = client.table("images").select("id,pagexml_storage_path").eq(
            "document_id", document_id).order("digital_order").range(offset, offset + 499).execute().data
        images.extend(batch)
        if len(batch) < 500:
            break

    captures = _select_in("face_captures", "image_id", [row["id"] for row in images],
                          "id,image_id,is_primary")
    capture_by_image = {}
    for capture in captures:
        image_id = capture["image_id"]
        if capture.get("is_primary") or image_id not in capture_by_image:
            capture_by_image[image_id] = capture["id"]

    regions = _select_in("regions", "capture_id", list(capture_by_image.values()),
                         "id,capture_id,record_id", paginate=True)
    region_capture = {row["id"]: row["capture_id"] for row in regions}
    records_by_capture = defaultdict(set)
    for region in regions:
        if region.get("record_id"):
            records_by_capture[region["capture_id"]].add(region["record_id"])
    record_ids = sorted({record_id for ids in records_by_capture.values() for record_id in ids})

    # Small id chunks keep each parallel request to a single result page; the
    # record check is independent of the lines → transcriptions chain.
    def line_chain():
        lines = _select_in("lines", "region_id", list(region_capture),
                           "id,region_id", paginate=True, chunk_size=25)
        transcriptions = _select_in("line_transcriptions", "line_id", [row["id"] for row in lines],
                                    "line_id,is_current,is_verified,text", paginate=True,
                                    chunk_size=50, workers=12)
        return lines, transcriptions

    (lines, transcriptions), record_rows = _gather(
        line_chain,
        lambda: _select_in("record_content", "record_id", record_ids, "record_id,is_verified"))
    verified_lines = {row["line_id"] for row in transcriptions
                      if row.get("is_current") and row.get("is_verified") and (row.get("text") or "").strip()}
    verified_records = {row["record_id"] for row in record_rows if row.get("is_verified")}

    lines_by_capture = defaultdict(set)
    for line in lines:
        lines_by_capture[region_capture[line["region_id"]]].add(line["id"])

    workflow = {}
    for image in images:
        image_id = image["id"]
        progress = _segment_progress_snapshot(image_id)
        capture_id = capture_by_image.get(image_id)
        line_ids = lines_by_capture.get(capture_id, set())
        records = records_by_capture.get(capture_id, set())
        if progress["status"] == "running":
            stage = "segmenting"
        elif progress["status"] == "error":
            stage = "segmentation-error"
        elif not image.get("pagexml_storage_path") and not line_ids:
            stage = "segment"
        elif not line_ids or not line_ids <= verified_lines:
            stage = "transcribe"
        elif records and records <= verified_records:
            stage = "validated"
        else:
            stage = "validate"
        workflow[image_id] = stage
    return workflow


class PageWorkflowStatusUpdate(BaseModel):
    status: Literal["pending", "in_progress", "completed"]


@router.patch("/{page_id}/workflow-status")
def update_page_workflow_status(
    page_id: str, payload: PageWorkflowStatusUpdate,
    user: User = Depends(current_user),
) -> dict:
    """Atualiza o estado editorial e registra usuário/data via trigger ORG-03."""
    client = _client()
    rows = client.table("images").select("id,workflow_status,workflow_updated_by,workflow_updated_at").eq(
        "id", page_id).limit(1).execute().data or []
    if not rows:
        raise HTTPException(404, "Página não encontrada.")
    try:
        result = client.table("images").update({
            "workflow_status": payload.status,
            "workflow_updated_by": str(user.id),
        }).eq("id", page_id).execute().data or []
    except Exception as exc:
        raise HTTPException(502, f"Não foi possível atualizar o estado da página: {exc}") from exc
    if not result:
        raise HTTPException(409, "O estado da página foi alterado. Atualize e tente novamente.")
    row = result[0]
    return {"status": row.get("workflow_status"), "updated_by": row.get("workflow_updated_by"),
            "updated_at": row.get("workflow_updated_at")}


@router.get("/{page_id}/workflow-status/history")
def page_workflow_history(page_id: str) -> list[dict]:
    client = _client()
    exists = client.table("images").select("id").eq("id", page_id).limit(1).execute().data or []
    if not exists:
        raise HTTPException(404, "Página não encontrada.")
    return client.table("image_workflow_history").select(
        "previous_status,new_status,changed_by,changed_at").eq(
        "image_id", page_id).order("changed_at", desc=True).execute().data or []


@router.get("/{page_id}/review-segment-status")
def review_segment_status(page_id: str) -> dict:
    progress = segment_status(page_id)
    return {
        "status": progress["status"],
        "updated_at": progress.get("updated_at"),
        "detail": ("Na fila de segmentação" if progress.get("detail") == "Na fila de segmentação"
                   else "Segmentação em andamento" if progress["status"] == "running" else ""),
    }


def _reserve_segment(page_id: str) -> bool:
    with _segment_lock:
        if page_id in _segmenting or page_id in _saving_annotations:
            return False
        _segmenting.add(page_id)
        return True


def _queue_segment(page_id: str) -> bool:
    if not _reserve_segment(page_id):
        return False
    _set_segment_progress(page_id, status="running", stage="prepare",
                          percent=None, detail="Na fila de segmentação", error=None)
    _segment_worker.submit(_run_queued_segment, page_id)
    return True


def _run_queued_segment(page_id: str) -> None:
    try:
        _process_segment(page_id)
    except Exception:
        logger.exception("Falha na segmentação da página %s", page_id)


def _document_images(document_id: str) -> list[dict]:
    rows: list[dict] = []
    offset = 0
    while True:
        chunk = _client().table("images").select(
            "id,status,pagexml_storage_path,storage_bucket,storage_path,source_url").eq(
            "document_id", document_id).order("digital_order").range(offset, offset + 499).execute().data or []
        rows += chunk
        if len(chunk) < 500:
            return rows
        offset += len(chunk)


def _pending_segment(row: dict) -> bool:
    return row["status"] == "imported" and not row.get("pagexml_storage_path")


def _running_pages(document_id: str, page_ids: list[str], queue: bool) -> set[str]:
    """Páginas do livro em segmentação agora (fila do PC ou backend local)."""
    if queue:
        try:
            rows = _client().table("ai_jobs").select("page_id").eq("kind", "segment_page").eq(
                "document_id", document_id).in_("status", ["queued", "running"]).execute().data or []
        except APIError:
            return set()
        return {row["page_id"] for row in rows if row.get("page_id")}
    with _segment_lock:
        return {page_id for page_id in page_ids if page_id in _segmenting}


@router.post("/documents/{document_id}/segment", status_code=202)
def segment_document(document_id: str, user: User = Depends(current_user)) -> dict:
    """Segmenta as páginas ainda não segmentadas do livro.

    Páginas já segmentadas não são refeitas aqui (o trabalho humano fica);
    para refazer uma, use «Segmentar» na própria página.
    """
    queue = ai_queue.use_queue()
    rows = _document_images(document_id)
    running_before = _running_pages(document_id, [row["id"] for row in rows], queue)
    queued = 0
    skipped_browser = 0
    for row in rows:
        if not _pending_segment(row) or row["id"] in running_before:
            continue
        if _server_acquirable(row):
            queued += (ai_queue.enqueue_segment(_client(), row["id"], document_id, str(user.id))
                       if queue else _queue_segment(row["id"]))
        else:
            skipped_browser += 1
    return {"queued": queued, "already_running": len(running_before), "skipped_browser": skipped_browser,
            "already_segmented": sum(1 for row in rows if not _pending_segment(row)),
            "total": len(rows), "mode": "queue" if queue else "local"}


@router.get("/documents/{document_id}/segment-progress")
def document_segment_progress(document_id: str) -> dict:
    """Quantas páginas do livro faltam, estão em andamento e já foram segmentadas."""
    queue = ai_queue.use_queue()
    rows = _document_images(document_id)
    running = _running_pages(document_id, [row["id"] for row in rows], queue)
    pending = [row for row in rows if _pending_segment(row)]
    return {"total": len(rows), "segmented": len(rows) - len(pending),
            "running": len(running), "waiting": sum(1 for row in pending if row["id"] not in running),
            "mode": "queue" if queue else "local"}


@router.post("/{page_id}/segment")
def segment_page(page_id: str, user: User = Depends(current_user)) -> dict:
    if ai_queue.use_queue():
        page = _image(page_id)
        if not _server_acquirable(page):
            raise HTTPException(422, "Esta imagem só existe no navegador; segmente-a no PC com a IA.")
        added = ai_queue.enqueue_segment(_client(), page_id, page.get("document_id"), str(user.id))
        return {"queued": True, "already_queued": not added}
    if not _reserve_segment(page_id):
        raise HTTPException(status_code=409, detail="A página já está sendo segmentada ou salva.")
    return _process_segment(page_id)


@router.post("/{page_id}/segment-upload")
async def segment_page_upload(page_id: str, file: UploadFile = File(...)) -> dict:
    """Segmentação de página cujos bytes só existem no navegador (IMP-03):
    o front envia o ficheiro uma vez; o servidor valida o sha256, executa o
    Kraken numa cópia temporária e não guarda a imagem."""
    if not _reserve_segment(page_id):
        raise HTTPException(status_code=409, detail="A página já está sendo segmentada ou salva.")
    try:
        chunks, size = [], 0
        while chunk := await file.read(1024 * 1024):
            size += len(chunk)
            if size > REMOTE_IMAGE_MAX_BYTES:
                raise HTTPException(413, "Imagem excede o limite de 200 MB.")
            chunks.append(chunk)
        content = b"".join(chunks)
        page = await run_in_threadpool(_image, page_id)
        if _byte_location(page) != "browser" or not page.get("sha256"):
            raise HTTPException(409, "O envio exige uma imagem local cadastrada com SHA-256.")
        await run_in_threadpool(_validate_image_content, page, content)
        return await run_in_threadpool(_process_segment, page_id, content=content)

    finally:
        with _segment_lock:
            _segmenting.discard(page_id)


def _validate_image_content(page: dict, content: bytes) -> tuple[int, int, str]:
    if not content:
        raise HTTPException(400, "Imagem vazia.")
    if len(content) > REMOTE_IMAGE_MAX_BYTES:
        raise HTTPException(413, "Imagem excede o limite de 200 MB.")
    digest = hashlib.sha256(content).hexdigest()
    if page.get("sha256") and page["sha256"] != digest:
        raise HTTPException(409, "O ficheiro não corresponde à imagem registrada (SHA-256 diferente).")
    try:
        with Image.open(io.BytesIO(content)) as image:
            width, height = image.size
            image.verify()
    except Exception as exc:
        raise HTTPException(400, "O ficheiro não é uma imagem válida.") from exc
    if ((page.get("width_px") and page["width_px"] != width)
            or (page.get("height_px") and page["height_px"] != height)):
        raise HTTPException(409, "Dimensões diferentes da imagem registrada; geometria preservada, processamento interrompido.")
    return width, height, digest


def _process_segment(page_id: str, content: bytes | None = None) -> dict:
    _set_segment_progress(page_id, status="running", stage="prepare",
                          percent=None, lines_done=None, lines_total=None,
                          detail="", error=None)
    try:
        return _segment(_image(page_id), content=content)
    except Exception as exc:
        _set_segment_progress(page_id, status="error", error=str(exc.detail if isinstance(exc, HTTPException) else exc)[:300])
        raise
    finally:
        with _segment_lock:
            _segmenting.discard(page_id)


def _segment(page: dict, content: bytes | None = None) -> dict:
    client = _client()
    bucket = page.get("storage_bucket") or os.getenv("SUPABASE_IMAGE_BUCKET", "pages")
    if content is None:
        content = _acquire_image_bytes(page)
    width, height, digest = _validate_image_content(page, content)
    capture = _ensure_capture(page)
    if not page.get("sha256"):
        # Não atribuir uma nova identidade a geometria antiga sem referência verificável.
        existing = _select_in("regions", "capture_id", [capture["id"]])
        if existing:
            raise HTTPException(409, "Imagem sem hash de referência e com áreas existentes. Valide a imagem original antes de processar; anotações preservadas.")
        pinned = client.table("images").update({"sha256": digest, "width_px": width, "height_px": height}).eq("id", page["id"]).is_("sha256", "null").execute().data
        if not pinned:
            raise HTTPException(409, "A identidade da imagem mudou durante o processamento. Atualize a página.")
    elif not page.get("width_px") or not page.get("height_px"):
        client.table("images").update({"width_px": width, "height_px": height}).eq("id", page["id"]).eq("sha256", digest).execute()
    page = {**page, "width_px": width, "height_px": height, "sha256": digest}
    suffix = Path(page["original_filename"]).suffix or ".jpg"

    # Áreas desenhadas por pessoas (ou ligadas a um registro) são âncoras: o
    # Kraken segmenta cada uma no seu recorte e o restante da página com essas
    # áreas em branco, para nenhuma linha atravessar o contorno desenhado.
    existing_regions = _select_in("regions", "capture_id", [capture["id"]])
    anchors = _anchor_regions(existing_regions)
    with tempfile.TemporaryDirectory() as directory:
        try:
            inputs = segment_crops.plan_inputs(Path(directory), content, suffix, anchors)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        try:
            kraken = kraken_executable()
        except KrakenError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        command = [kraken]
        kraken_device = kraken_device_for_run()
        if kraken_device:
            command += ["-d", kraken_device]
        command += ["--pagexml", "--raise-on-error"]
        for item in inputs:
            command += ["-i", str(item.image), str(item.xml)]
        command += ["segment", "--baseline"]
        segmentation_model = os.getenv("KRAKEN_SEG_MODEL")
        if segmentation_model:
            command += ["-i", segmentation_model]
        ocr_model = _ocr_model()
        if ocr_model:
            command += ["ocr", "-m", ocr_model]
        try:
            returncode, kraken_output = _run_kraken(command, page["id"])
        except subprocess.TimeoutExpired as exc:
            raise HTTPException(status_code=504, detail="Segmentação excedeu o tempo limite.") from exc
        if returncode:
            detail = kraken_output.strip()
            if "WinError" in detail or "Error loading" in detail:
                detail = ("Falha ao carregar o Kraken (biblioteca Torch/DLL). "
                          "Verifique a memória livre e feche processos pesados. " + detail[-400:])
            raise HTTPException(status_code=502, detail=detail or "Kraken falhou.")
        parts = []
        for item in inputs:
            part = pagexml_to_rows(item.xml, page["id"], id_prefix=item.prefix)
            parts.append((item, translate_rows(part, item.dx, item.dy)))

    _set_segment_progress(page["id"], stage="refine", percent=None,
                          detail=_STAGE_LABELS["refine"])
    assembled = _assemble_segmentation(page, capture, parts, anchors, content)
    regions, lines = assembled["regions"], assembled["lines"]
    if any(not line.get("region_id") for line in lines):
        fallback_id = _ensure_fallback_region(client, capture, page)
        for line in lines:
            line["region_id"] = line.get("region_id") or fallback_id
    words = assembled["words"]
    transcriptions = assembled["transcriptions"]
    xml_bytes = rows_to_pagexml(
        regions, lines, words, {row["line_id"]: row for row in transcriptions},
        image_filename=page["original_filename"], width=width, height=height).encode("utf-8")

    # A gravação faz dezenas de chamadas REST sequenciais; a conexão keep-alive
    # com o Supabase cai de tempos em tempos ("Server disconnected"). Retry com
    # client novo — todas as escritas são upserts/deletes por id, idempotentes.
    last_exc: Exception | None = None
    for attempt in range(3):
        try:
            _persist_results(page, capture, regions, lines, words, transcriptions)
            last_exc = None
            break
        except (RemoteProtocolError, ConnectError) as exc:
            last_exc = exc
            get_supabase_client.cache_clear()
            time.sleep(1 + attempt)
    if last_exc is not None:
        raise last_exc
    xml_storage_path = f"{page['id']}/segment.xml"
    client.storage.from_(bucket).upload(
        xml_storage_path, xml_bytes,
        {"content-type": "application/xml", "upsert": "true"},
    )
    client.table("images").update({
        "pagexml_storage_path": xml_storage_path,
        "status": "annotated",
    }).eq("id", page["id"]).execute()
    _update_face_status(capture["face_id"])
    _set_segment_progress(page["id"], status="done", stage="done", percent=100,
                          detail="Segmentação concluída")
    return {"page_id": page["id"], "regions": len(regions), "lines": len(lines),
            "words": len(words), "transcriptions": len(transcriptions),
            "ocr": bool(ocr_model), "skipped": assembled["skipped"],
            "areas_segmented": len([item for item in inputs if item.area_id]),
            "refine": assembled["refine"], "record_proposals": assembled["record_proposals"],
            "calibration": assembled["calibration"]}



def _persist_results(page: dict, capture: dict, regions: list[dict],
                     lines: list[dict], words: list[dict],
                     transcriptions: list[dict]) -> None:
    """Grava somente detecção física e transcrições, sem inferir unidades documentais.

    Extraída de _segment para permitir retry com client novo quando a
    conexão REST com o Supabase cai no meio da gravação."""
    client = _client()
    if not (regions or lines or words):
        return
    region_ids = [row["id"] for row in regions]
    existing_regions = _select_in("regions", "id", region_ids)
    existing_region_ids = {row["id"] for row in existing_regions}
    # áreas já existentes neste capture que não estão no novo parse
    capture_regions = _select_in("regions", "capture_id", [capture["id"]])
    all_region_ids = [row["id"] for row in capture_regions]
    existing_lines = _select_in("lines", "region_id", all_region_ids)
    line_ids = [row["id"] for row in existing_lines] + [row["id"] for row in lines]
    existing_words = _select_in("words", "line_id", line_ids)
    word_ids = [row["id"] for row in existing_words] + [row["id"] for row in words]
    existing_by_id = {
        "regions": {row["id"]: row for row in existing_regions + [
            z for z in capture_regions if z["id"] not in existing_region_ids]},
        "lines": {row["id"]: row for row in existing_lines},
        "words": {row["id"]: row for row in existing_words},
    }

    def protected(rows: list[dict]) -> set[str]:
        return {row["id"] for row in rows
                if row.get("origin") == "human" or row.get("is_verified")}

    protected_regions = protected(list(existing_by_id["regions"].values()))
    protected_lines = protected(list(existing_by_id["lines"].values()))
    protected_words = protected(list(existing_by_id["words"].values()))
    line_region = {row["id"]: row["region_id"] for row in existing_by_id["lines"].values()}
    word_line = {row["id"]: row["line_id"] for row in existing_by_id["words"].values()}
    keep_regions = set(protected_regions)
    keep_lines = set(protected_lines)
    for lid in protected_lines:
        if line_region.get(lid):
            keep_regions.add(line_region[lid])
    for wid in protected_words:
        lid = word_line.get(wid)
        if lid:
            keep_lines.add(lid)
            if line_region.get(lid):
                keep_regions.add(line_region[lid])
    incoming_region_ids = {row["id"] for row in regions}
    doomed_region_ids = [
        zid for zid in existing_by_id["regions"]
        if zid not in incoming_region_ids and zid not in keep_regions]

    # Deduplicação geométrica: uma linha incoming que corresponde a uma
    # linha existente que vai sobreviver (verificada, humana, ou realocada
    # por estar em área removida) é descartada — a existente preserva id,
    # transcrição, palavras e histórico. Cobre o caso em que o Kraken
    # emite ids de fonte diferentes entre execuções para a mesma linha
    # física. Linhas antigas não-verificadas com o mesmo id da incoming
    # saem de incoming_line_ids e são eliminadas como doomed abaixo.
    prelim_incoming_line_ids = {row["id"] for row in lines}
    prelim_doomed_lines = {
        lid for lid in existing_by_id["lines"]
        if lid not in prelim_incoming_line_ids and lid not in keep_lines
        and line_region.get(lid) not in doomed_region_ids}
    survivors = [row for row in existing_by_id["lines"].values()
                 if row["id"] not in prelim_doomed_lines]
    kept_lines: list[dict] = []
    dropped_line_ids: dict[str, str] = {}
    ambiguous: list[tuple[str, str, float]] = []
    for line in lines:
        best: dict | None = None
        best_score = 0.0
        best_ambiguous: tuple[dict, float] | None = None
        for old in survivors:
            if old["id"] == line["id"]:
                continue
            score = _line_duplicate_score(line, old)
            if score is None:
                continue
            if score >= DEDUP_IOU:
                if score > best_score:
                    best, best_score = old, score
            elif best_ambiguous is None or score > best_ambiguous[1]:
                best_ambiguous = (old, score)
        if best is not None:
            dropped_line_ids[line["id"]] = best["id"]
        else:
            kept_lines.append(line)
            if best_ambiguous is not None:
                ambiguous.append((line["id"], best_ambiguous[0]["id"],
                                  best_ambiguous[1]))
    if dropped_line_ids:
        logger.info(
            "Segmentação %s: %d detecção(ões) descartada(s) por duplicar "
            "linhas existentes: %s",
            page["id"], len(dropped_line_ids),
            {new: old[:8] for new, old in list(dropped_line_ids.items())[:20]})
    if ambiguous:
        logger.warning(
            "Segmentação %s: %d linha(s) com sobreposição ambígua "
            "(0.45<=IoU<0.6) preservadas como distintas: %s",
            page["id"], len(ambiguous),
            [(new[:8], old[:8], round(score, 3))
             for new, old, score in ambiguous[:20]])
    if dropped_line_ids:
        lines = kept_lines
        # As palavras da detecção descartada não morrem com ela: a linha
        # física é a mesma, só o id do invólucro mudou. São reatribuídas à
        # linha sobrevivente (verificada/humana), preservando a detecção
        # de palavras do Kraken. A transcrição da linha descartada é
        # descartada — a sobrevivente já tem a sua (verificada ou HTR).
        survivor_ids = set(dropped_line_ids.values())
        words = [
            {**row, "line_id": dropped_line_ids.get(row.get("line_id"),
                                                    row.get("line_id"))}
            for row in words]
        transcriptions = [row for row in transcriptions
                          if row.get("line_id") not in dropped_line_ids]
        _pending_word_remap = survivor_ids
    else:
        _pending_word_remap = set()

    incoming_line_ids = {row["id"] for row in lines}
    incoming_word_ids = {row["id"] for row in words}
    doomed_line_ids = [
        lid for lid in existing_by_id["lines"]
        if lid not in incoming_line_ids and lid not in keep_lines
        and line_region.get(lid) not in doomed_region_ids]
    keep_words = set(protected_words)
    doomed_word_ids = [
        wid for wid in existing_by_id["words"]
        if wid not in incoming_word_ids and wid not in keep_words
        and word_line.get(wid) not in doomed_line_ids
        and word_line.get(wid) not in {lid for lid, z in line_region.items() if z in doomed_region_ids}]

    # Linhas dentro de áreas removidas não podem morrer no ON DELETE
    # CASCADE de lines.region_id: realoca-as na área de fallback
    # humana antes do delete; o upsert posterior grava o region_id
    # definitivo das que seguem no payload.
    orphan_line_ids = [lid for lid, row in existing_by_id["lines"].items()
                       if row.get("region_id") in doomed_region_ids]
    if orphan_line_ids:
        fallback_id = _ensure_fallback_region(client, capture, page)
        for start in range(0, len(orphan_line_ids), 100):
            client.table("lines").update({"region_id": fallback_id}).in_(
                "id", orphan_line_ids[start:start + 100]).execute()
    cascade_line_ids = doomed_line_ids

    _chunked_delete("words", "id", doomed_word_ids)
    _chunked_delete("regions", "id", doomed_region_ids)  # cascateia lines/words/transcrições
    _chunked_delete("lines", "id", doomed_line_ids)

    def merge(row: dict, previous: dict | None) -> dict:
        if previous:
            for key in ("original_polygon", "original_baseline", "source_xml_id"):
                if key in previous:
                    row[key] = previous.get(key)
        return row

    region_rows = [merge(row, existing_by_id["regions"].get(row["id"]))
                 for row in regions if row["id"] not in protected_regions]
    line_rows = [merge(row, existing_by_id["lines"].get(row["id"]))
                 for row in lines if row["id"] not in protected_lines]
    word_rows = [merge(row, existing_by_id["words"].get(row["id"]))
                 for row in words if row["id"] not in protected_words]
    if _pending_word_remap:
        # Palavras reatribuídas a linhas sobreviventes: seq é único por
        # linha (words_line_id_seq_key). Reenumera a partir do maior seq já
        # persistido na linha de destino para não colidir com palavras
        # existentes (inclusive protegidas, fora do upsert).
        seq_floor: dict[str, int] = {}
        for old in existing_by_id["words"].values():
            lid = old.get("line_id")
            if lid in _pending_word_remap:
                seq_floor[lid] = max(seq_floor.get(lid, 0), old.get("seq") or 0)
        by_line: dict[str, list[dict]] = defaultdict(list)
        for row in word_rows:
            if row["line_id"] in _pending_word_remap:
                by_line[row["line_id"]].append(row)
        for lid, items in by_line.items():
            items.sort(key=lambda row: (row.get("seq") or 0, row["id"]))
            for index, row in enumerate(items, start=seq_floor.get(lid, 0) + 1):
                row["seq"] = index
    for rows, table in ((region_rows, "regions"), (line_rows, "lines"), (word_rows, "words")):
        chunks = [rows[start:start + 100] for start in range(0, len(rows), 100)]
        _parallel(
            lambda chunk, t=table: client.table(t).upsert(
                chunk, on_conflict="id").execute(), chunks)

    # Transcrições HTR: substitui a corrente das linhas segmentadas de novo.
    transcribed_line_ids = {row["line_id"] for row in transcriptions}
    fresh_line_ids = [row["id"] for row in line_rows
                      if row["id"] in transcribed_line_ids]
    if fresh_line_ids:
        old_current = _select_in(
            "line_transcriptions", "line_id", fresh_line_ids, "id,line_id")
        current_ids = [row["id"] for row in old_current]
        for start in range(0, len(current_ids), 50):
            client.table("line_transcriptions").update(
                {"is_current": False}).in_(
                "id", current_ids[start:start + 50]).execute()
    now = datetime.now(timezone.utc).isoformat()
    transcription_rows = [{
        "id": str(uuid.uuid4()), "line_id": row["line_id"], "text": row["text"],
        "source": "htr", "model_name": row.get("model_name"),
        "confidence": row.get("confidence"), "is_current": True,
        "is_verified": False, "created_at": now,
    } for row in transcriptions if row["line_id"] in set(fresh_line_ids)]
    for start in range(0, len(transcription_rows), 100):
        client.table("line_transcriptions").insert(
            transcription_rows[start:start + 100]).execute()

    # Detecção física não cria registros sem evidência semântica.


def _face_status_values(regions, transcriptions):
    def stage(total,verified):
        return "pending" if not total else "reviewed" if total==verified else "in_review"
    current=[row for row in transcriptions if row.get("is_current")]
    return {
        "layout_status":stage(len(regions),sum(bool(r.get("is_verified")) for r in regions)),
        "transcription_status":stage(len(current),sum(bool(r.get("is_verified")) for r in current)),
        "semantic_status":"in_review" if any(r.get("record_id") for r in regions) else "pending",
    }


def _update_face_status(face_id: str) -> None:
    client = _client()
    capture = client.table("face_captures").select("id").eq(
        "face_id", face_id).eq("is_primary", True).limit(1).execute().data
    if not capture:
        return
    regions = client.table("regions").select("id,is_verified,record_id").eq(
        "capture_id", capture[0]["id"]).execute().data or []
    region_ids = [row["id"] for row in regions]
    lines = _select_in("lines", "region_id", region_ids)
    line_ids = [row["id"] for row in lines]
    current, has_records = _gather(
        lambda: [row for row in _select_in(
            "line_transcriptions", "line_id", line_ids,
            "id,is_current,is_verified") if row.get("is_current")],
        lambda: bool(any(row.get("record_id") for row in regions)),
    ) if line_ids else ([], False)

    def stage(total: int, verified: int) -> str:
        if not total:
            return "pending"
        return "reviewed" if verified == total else "in_review"

    client.table("faces").update({
        "layout_status": stage(len(regions), sum(1 for z in regions if z.get("is_verified"))),
        "transcription_status": stage(len(current), sum(1 for t in current if t.get("is_verified"))),
        "semantic_status": "in_review" if has_records else "pending",
    }).eq("id", face_id).execute()


@router.get("/{page_id}/pagexml")
def export_pagexml(page_id: str) -> Response:
    page = _image(page_id)
    capture = _ensure_capture(page)
    regions = _select_in("regions", "capture_id", [capture["id"]])
    region_ids = [row["id"] for row in regions]
    lines = _select_in("lines", "region_id", region_ids)
    words = _select_in("words", "line_id", [row["id"] for row in lines])
    transcriptions = _select_in(
        "line_transcriptions", "line_id", [row["id"] for row in lines])
    current = {row["line_id"]: row for row in transcriptions if row.get("is_current")}
    xml = rows_to_pagexml(
        regions, lines, words, current,
        image_filename=page["original_filename"],
        width=page["width_px"], height=page["height_px"],
    )
    return Response(
        content=xml,
        media_type="application/xml",
        headers={"content-disposition": f'attachment; filename="{page_id}.xml"'},
    )


def _page_and_capture(page_id: str) -> tuple[dict, dict]:
    """Imagem e captura primária lidas juntas (uma ida ao banco a menos).

    Só quando a captura ainda não existe é que `_ensure_capture` a cria.
    """
    page, existing = _gather(
        lambda: _image(page_id),
        lambda: _client().table("face_captures").select("*").eq(
            "image_id", page_id).order("created_at").execute().data or [],
    )
    if existing:
        return page, next((row for row in existing if row.get("is_primary")), existing[0])
    return page, _ensure_capture(page)


def _load_annotation_snapshot(page_id: str, page=None, capture=None) -> dict:
    if page is None and capture is None:
        page, capture = _page_and_capture(page_id)
    page = page if page is not None else _image(page_id)
    client = _client()
    capture = capture if capture is not None else _ensure_capture(page)
    regions = client.table("regions").select("*").eq(
        "capture_id", capture["id"]).order("reading_order").execute().data or []
    region_ids = [row["id"] for row in regions]

    def text_layers():
        lines = _select_in("lines", "region_id", region_ids)
        line_ids = [row["id"] for row in lines]
        words, transcriptions = _gather(
            lambda: _select_in("words", "line_id", line_ids),
            lambda: _select_in("line_transcriptions", "line_id", line_ids, "*"),
        )
        return lines, words, transcriptions

    # Os registros só dependem das áreas: são lidos junto com linhas e palavras.
    (lines, words, transcriptions), records = _gather(
        text_layers, lambda: _record_context(page_id, page, capture, regions))
    return dict(page=page, capture=capture, regions=regions, lines=lines, words=words,
                transcriptions=transcriptions, records=records)


@router.get("/{page_id}/annotations")
def list_annotations(page_id: str, response: Response = None) -> list[dict]:
    return _annotations_from_snapshot(page_id, _load_annotation_snapshot(page_id), response)


def _record_context(page_id: str, page: dict, capture: dict, regions: list[dict]) -> dict:
    """Registros paroquiais das áreas da página: dados, conteúdo, páginas que
    cada um abrange e quais continuam noutra página.

    Depende só das áreas, não das linhas: `_load_annotation_snapshot` o lê em
    paralelo com linhas e palavras. A cadeia áreas do registro → capturas →
    imagens corre junto com os registros e o seu conteúdo.
    """
    record_ids = sorted({row["record_id"] for row in regions if row.get("record_id")})

    def placement():
        all_record_regions = _select_in("regions", "record_id", record_ids,
                                        "id,record_id,capture_id,region_type,fragment_order,fragment_role")
        # Continuação: o registro tem áreas noutros captures/páginas.
        other_capture_ids = sorted({
            row["capture_id"] for row in all_record_regions
            if row.get("capture_id") and row["capture_id"] != capture["id"]})
        other_captures = {row["id"]: row for row in _select_in(
            "face_captures", "id", other_capture_ids, "id,image_id")} if other_capture_ids else {}
        other_pages = sorted({cap.get("image_id") for cap in other_captures.values()
                              if cap.get("image_id") and cap.get("image_id") != page_id})
        page_info = {page_id: page, **{row["id"]: row for row in _select_in(
            "images", "id", other_pages, "id,digital_order,original_filename")}}
        return all_record_regions, other_captures, page_info

    records, (all_record_regions, other_captures, page_info), contents = _gather(
        lambda: _select_in("records", "id", record_ids),
        placement,
        lambda: _record_contents(record_ids),
    ) if record_ids else ([], ([], {}, {page_id: page}), {})
    continued_records = {
        row["record_id"] for row in all_record_regions
        if row.get("capture_id") != capture["id"]
        and (other_captures.get(row["capture_id"]) or {}).get("image_id") not in (None, page_id)
    }
    # Páginas que cada assento abrange: áreas com o mesmo record_id podem
    # estar noutros captures do livro (assento continuado noutra folha).
    cap_to_image = {capture["id"]: page_id}
    cap_to_image.update({
        cid: (cap or {}).get("image_id") for cid, cap in other_captures.items()})
    record_pages: dict[str, list[dict]] = {}
    for row in all_record_regions:
        # Todo componente vinculado preserva sua localização própria.
        image_id = cap_to_image.get(row.get("capture_id"))
        info = page_info.get(image_id or "")
        if not info:
            continue
        entry = {"page_id": image_id,
                 "page_number": info.get("digital_order"),
                 "filename": info.get("original_filename"),
                 "region_id": row.get("id"),
                 "fragment_order": row.get("fragment_order"),
                 "fragment_role": row.get("fragment_role")}
        pages = record_pages.setdefault(row["record_id"], [])
        if entry["region_id"] not in {p["region_id"] for p in pages}:
            pages.append(entry)
    # Ordem documental: fragment_order explícito; sem ele, a posição física
    # (nº da página) faz as vezes de ordem implícita — assim um fragmento
    # marcado como "2" cai depois do da página anterior sem ordem própria.
    for pages in record_pages.values():
        pages.sort(key=lambda item: (
            item.get("fragment_order") or item.get("page_number") or 0,
            item.get("page_number") or 0))
    return dict(record_by_id={row["id"]: row for row in records}, contents=contents,
                record_pages=record_pages, continued_records=continued_records)


def _annotations_from_snapshot(page_id: str, snapshot: dict, response: Response = None) -> list[dict]:
    page, capture = snapshot["page"], snapshot["capture"]
    regions, lines, words, transcriptions = (snapshot[name] for name in ("regions", "lines", "words", "transcriptions"))
    current = {row["line_id"]: row for row in transcriptions if row.get("is_current")}

    # Componentes documentais são áreas físicas independentes (main_text,
    # assinatura, nota etc.). Sua associação vem exclusivamente de record_id;
    # parent_id e contenção geométrica não confirmam pertencimento.
    region_record = {row["id"]: row["record_id"] for row in regions
                     if row.get("record_id")}
    line_region = {row["id"]: row.get("region_id") for row in lines}
    line_record = {lid: region_record[rid] for lid, rid in line_region.items()
                   if rid in region_record}
    context = snapshot.get("records") or _record_context(page_id, page, capture, regions)
    record_by_id, contents = context["record_by_id"], context["contents"]
    record_pages, continued_records = context["record_pages"], context["continued_records"]

    result: list[dict] = []
    for region in regions:
        # Compatibilidade: molduras físicas legadas de tipo 'record' são
        # emitidas abaixo. Componentes vinculados continuam áreas individuais.
        if region.get("source_xml_id") == ORPHAN_REGION_MARKER:
            continue
        if region.get("record_id") and region.get("region_type") == "record":
            continue
        result.append({
            "id": region["id"], "page_id": page_id, "type": "region",
            "parent_id": region.get("parent_id"),
            "continues_region_id": region.get("continues_region_id"),
            "reading_order": region.get("reading_order") or 0,
            "polygon": region.get("polygon"), "baseline": None,
            "predicted_text": None, "corrected_text": None, "confidence": None,
            "is_verified": region.get("is_verified", False),
            "region_type": region.get("region_type"),
            "record_id": region.get("record_id"),
            "fragment_order": region.get("fragment_order"),
            "fragment_role": region.get("fragment_role"),
            "suggested_type": region.get("suggested_type"),
            "origin": region.get("origin"),
            "scribe_id": region.get("scribe_id"),
            "scribe_role": region.get("scribe_role"),
            "status": "verified" if region.get("is_verified") else "pending",
        })
    for line in sorted(lines, key=lambda row: (row.get("region_id") or "", row.get("reading_order") or 0)):
        transcription = current.get(line["id"])
        human = transcription and transcription.get("source") == "human"
        result.append({
            "id": line["id"], "page_id": page_id, "type": "line",
            "parent_id": line.get("region_id"),
            "reading_order": line.get("reading_order") or 0,
            "polygon": line.get("polygon"), "baseline": line.get("baseline"),
            "predicted_text": (
                (transcription or {}).get("ai_text") if human
                else (transcription or {}).get("text")
            ),
            "corrected_text": (transcription or {}).get("text") if human else None,
            "confidence": (transcription or {}).get("confidence"),
            "is_verified": line.get("is_verified", False),
            "is_ambiguous": line.get("is_ambiguous", False),
            "prediction_action": (transcription or {}).get("prediction_action"),
            "line_type": line.get("line_type"),
            "record_id": line_record.get(line["id"]),
            "origin": line.get("origin"),
            "status": ("verified" if line.get("is_verified")
                       else "in_review" if transcription else "pending"),
        })
    for word in sorted(words, key=lambda row: (row.get("line_id") or "", row.get("seq") or 0)):
        human = word.get("origin") == "human"
        result.append({
            "id": word["id"], "page_id": page_id, "type": "word",
            "parent_id": word.get("line_id"),
            "reading_order": word.get("seq") or 0,
            "polygon": word.get("polygon"), "baseline": None,
            "predicted_text": None if human else word.get("text"),
            "corrected_text": word.get("text") if human else None,
            "confidence": None,
            "is_verified": word.get("is_verified", False),
            "entity_type": word.get("entity_type"),
            "token_kind": word.get("token_kind"),
            "legibility": word.get("legibility"),
            "normalized_text": word.get("normalized_text"),
            "context_label": word.get("context_label"),
            "origin": word.get("origin"),
            "status": "verified" if word.get("is_verified") else (
                "in_review" if human else "pending"),
        })
    # Cada moldura legada é um fragmento físico, não a unidade completa.
    # Não sintetizar uma moldura envolvendo main_text e componentes adicionais.
    record_rows: list[tuple[float, dict]] = []
    for record_region in regions:
        if record_region.get("region_type") != "record" or not record_region.get("record_id"):
            continue
        record_id = record_region["record_id"]
        record = record_by_id.get(record_id)
        if not record:
            continue
        member_ids = sorted(lid for lid, rid in line_record.items() if rid == record_id)
        top = min((p[1] for p in record_region.get("polygon") or []), default=0)
        record_rows.append((top, {
            "id": record_region.get("id") or record["id"],
            "page_id": page_id, "type": "record",
            "record_id": record_id,
            "origin": record_region.get("origin"),
            "parent_id": None, "reading_order": 0,
            "polygon": record_region.get("polygon"),
            "baseline": None,
            "predicted_text": None, "corrected_text": None, "confidence": None,
            "record_type": record.get("record_type"),
            "record_label": record.get("record_label"),
            "display_label": _display_label(
                record.get("record_type"), contents.get(record_id)),
            "completeness": record.get("completeness"),
            "member_line_ids": member_ids,
            "continues_record_id": record_id if record_id in continued_records else None,
            "continues_region_id": record_region.get("continues_region_id"),
            "record_pages": record_pages.get(record_id),
            "fragment_order": record_region.get("fragment_order"),
            "fragment_role": record_region.get("fragment_role"),
            "scribe_id": record_region.get("scribe_id"),
            "scribe_role": record_region.get("scribe_role"),
            "is_verified": bool(record.get("is_verified")),
            "status": "verified" if record.get("is_verified") else "in_review",
        }))
    # Numera os registros de cima para baixo a partir de 1.
    for order, (_, row) in enumerate(sorted(record_rows, key=lambda item: item[0]), start=1):
        row["reading_order"] = order
        result.append(row)
    if response is not None:
        response.headers["ETag"] = annotation_version(result)
        response.headers["Cache-Control"] = "no-store"
    return result


def annotation_version(rows: list[dict]) -> str:
    stable = json.dumps(sorted(rows,key=lambda row:row["id"]),sort_keys=True,separators=(",",":"),default=str)
    return '"' + hashlib.sha256(stable.encode()).hexdigest() + '"'


def same_annotation_version(sent: str, current: str) -> bool:
    """Compara versões ignorando o que proxies/CDNs acrescentam ao ETag.

    Ao comprimir a resposta, a Vercel (e outros proxies) pode devolver o ETag
    como fraco (`W/"…"`) ou com sufixo (`"…-gzip"`); o navegador reenvia essa
    forma no If-Match. Só o hash SHA-256 identifica a versão."""
    def digest(value: str) -> str:
        found = re.search(r"[0-9a-f]{64}", value or "")
        return found.group(0) if found else (value or "").strip()
    return any(digest(part) == digest(current) for part in (sent or "").split(","))


@router.put("/{page_id}/annotations")
def save_annotations(
    page_id: str, annotations: list[AnnotationIn], user: User = Depends(current_user),
    response: Response = None, expected_revision: str | None = Header(default=None, alias="If-Match"),
    segmentation_stage: Literal["regions", "lines", "words"] | None = Header(default=None, alias="X-Segmentation-Stage"),
) -> list[dict]:
    with _segment_lock:
        if page_id in _segmenting or page_id in _saving_annotations:
            raise HTTPException(status_code=409, detail="A página já está sendo segmentada ou salva.")
        _saving_annotations.add(page_id)
    started = time.perf_counter()
    try:
        saved = _save_annotations(page_id, annotations, user, expected_revision, segmentation_stage if isinstance(segmentation_stage, str) else None)
        if response is not None:
            response.headers["ETag"] = annotation_version(saved)
            response.headers["Cache-Control"] = "no-store"
        return saved
    finally:
        logger.info("annotations_save page=%s items=%d elapsed_ms=%.0f",
                    page_id, len(annotations), (time.perf_counter() - started) * 1000)
        with _segment_lock:
            _saving_annotations.discard(page_id)


def _save_annotations(page_id: str, annotations: list[AnnotationIn], user: User, expected_revision: str | None = None, segmentation_stage: str | None = None) -> list[dict]:
    _, snapshot = _gather(
        lambda: _client().table("workspace_changes").select("id").limit(0).execute(),
        lambda: _load_annotation_snapshot(page_id),
    )
    before = {row["id"]: row for row in _annotations_from_snapshot(page_id, snapshot)}
    if expected_revision is not None and not same_annotation_version(expected_revision, annotation_version(list(before.values()))):
        raise HTTPException(412, "A página mudou no servidor desde sua leitura. Seu rascunho local foi preservado. Reabra a página para comparar antes de salvar.")
    if len(annotations)==len(before) and len({a.id for a in annotations})==len(annotations):
        # Compare only fields supplied by the caller using the same schema
        # defaults. A no-op neither mutates statuses nor revalidates legacy data.
        def unchanged(ann):
            if ann.id not in before:return False
            current=AnnotationIn.model_validate(before[ann.id]).model_dump()
            return all(current.get(k)==v for k,v in ann.model_dump(exclude_unset=True).items())
        if all(unchanged(ann) for ann in annotations):return list(before.values())
    saved = replace_annotations(page_id, annotations, user, geometry_only=bool(segmentation_stage), _snapshot=snapshot)
    after = {row["id"]: row for row in saved}
    changes = [
        {"id": key, "before": before.get(key), "after": after.get(key)}
        for key in sorted(before.keys() | after.keys())
        if before.get(key) != after.get(key)
    ]
    if changes:
        if segmentation_stage:
            from ..core.segmentation_review import geometry
            for change in changes:
                old, new = change["before"], change["after"]
                kind = (new or old)["type"]
                stage = "regions" if kind in ("region", "record") else "lines" if kind == "line" else "words"
                if not old or not new or geometry(old, stage) != geometry(new, stage):
                    change.update(kind="segmentation", event="geometry", stage=stage,
                                  action="add" if not old else "delete" if not new else "adjust",
                                  geometry_before=geometry(old, stage) if old else None,
                                  geometry_after=geometry(new, stage) if new else None)
        try:
            _client().table("workspace_changes").insert({
                "user_id": str(user.id), "page_id": page_id, "changes": changes,
            }).execute()
        except Exception as exc:
            logger.exception("Falha ao registrar alterações da página %s", page_id)
            raise HTTPException(
                502, "A página foi gravada, mas houve uma falha ao registrar o histórico.",
            ) from exc
    return saved


def _check_semantic_permissions(user: User, regions_in: list[AnnotationIn], records_in: list[AnnotationIn],
                                existing_regions: dict[str, dict]) -> None:
    """Classificar e associar: Cacho. Continuidade: Vinho (docs/human/product/etapas-e-niveis-de-contribuicao.md)."""
    for ann in regions_in + records_in:
        previous = existing_regions.get(ann.id) or {}
        if ann.region_type is not None and (ann.region_type or "") != (previous.get("region_type") or "") \
                and (previous or ann.region_type):
            rules.require(user, "segment.classify", "Classificar áreas exige o nível Cacho.")
        if ("record_id" in ann.model_fields_set and (ann.record_id or None) != (previous.get("record_id") or None)) \
                or ann.continues_record_id or (ann.type == "record" and not previous):
            rules.require(user, "segment.associate", "Associar áreas a um registro exige o nível Cacho.")
        if "continues_region_id" in ann.model_fields_set and \
                (ann.continues_region_id or None) != (previous.get("continues_region_id") or None):
            rules.require(user, "segment.composition", "Ligar continuações entre partes exige o nível Vinho.")


def replace_annotations(
    page_id: str, annotations: list[AnnotationIn], user: User | None = None, *, geometry_only: bool = False, _snapshot: dict | None = None,
) -> list[dict]:
    page = _snapshot["page"] if _snapshot else _image(page_id)
    client = _client()
    capture = _snapshot["capture"] if _snapshot else _ensure_capture(page)

    regions_in = [a for a in annotations if a.type == "region"]
    lines_in = [a for a in annotations if a.type == "line"]
    words_in = [a for a in annotations if a.type == "word"]
    records_in = [a for a in annotations if a.type == "record"]

    regions_existing = _snapshot["regions"] if _snapshot else client.table("regions").select("*").eq(
        "capture_id", capture["id"]).execute().data or []
    region_ids_existing = [row["id"] for row in regions_existing]
    lines_existing = _snapshot["lines"] if _snapshot else _select_in("lines", "region_id", region_ids_existing)
    line_ids_existing = [row["id"] for row in lines_existing]
    words_existing = _snapshot["words"] if _snapshot else _select_in("words", "line_id", line_ids_existing)
    existing_regions = {row["id"]: row for row in regions_existing}
    existing_lines = {row["id"]: row for row in lines_existing}
    existing_words = {row["id"]: row for row in words_existing}
    if geometry_only:
        # A geometry decision must not claim a new text/document validation.
        for ann in regions_in + lines_in + words_in:
            previous = (existing_regions if ann.type == "region" else existing_lines if ann.type == "line" else existing_words).get(ann.id, {})
            ann.is_verified = bool(previous.get("is_verified"))
        for ann in regions_in + records_in:
            previous = existing_regions.get(ann.id)
            if previous:
                # These are not editable fields of the geometry workflow.
                for name in ("region_type", "record_id", "continues_region_id", "fragment_order", "fragment_role", "scribe_id", "scribe_role"):
                    setattr(ann, name, previous.get(name))
            elif ann.type == "record":
                raise HTTPException(422, "Nesta etapa, adicione uma área sem criar um registro documental.")
            else:
                ann.region_type = ""
                ann.record_id = None
                ann.continues_region_id = None
    existing_transcriptions = _snapshot["transcriptions"] if _snapshot else (_select_in(
        "line_transcriptions", "line_id", list(existing_lines), "*") if existing_lines else [])
    current_transcriptions_before = {
        row["line_id"]: row for row in existing_transcriptions if row.get("is_current")
    }
    incoming_line_by_id = {ann.id: ann for ann in lines_in}
    # A page PUT includes untouched verified lines too. Their inclusion is not
    # a new human confirmation (in particular for legacy rows without events).
    validation_requested = {
        ann.id for ann in lines_in if ann.is_verified
        and not existing_lines.get(ann.id, {}).get("is_verified")
    }
    if geometry_only:
        validation_requested.clear()
    # PER-04: alterar o texto é do Cacho para cima, com justificativa; a nova
    # versão já leva o voto (o peso) de quem a escreveu.
    text_reasons: dict[str, str | None] = {}
    if user is not None and not geometry_only:
        for ann in lines_in:
            if ann.corrected_text is None:
                continue
            baseline = ((current_transcriptions_before.get(ann.id) or {}).get("text") or ann.predicted_text or "").strip()
            new_text = "" if ann.prediction_action == "rejected" else ann.corrected_text.strip()
            if new_text != baseline:
                text_reasons[ann.id] = ann.change_reason
        for ann in words_in:
            if ann.corrected_text is None or not ann.parent_id:
                continue
            previous_word = ((existing_words.get(ann.id) or {}).get("text") or ann.predicted_text or "").strip()
            if ann.corrected_text.strip() != previous_word:
                text_reasons.setdefault(ann.parent_id, ann.change_reason)
        if text_reasons:
            shared = next((reason for reason in text_reasons.values() if reason), None)
            text_reasons = {line_id: line_review.check_text_change(user, reason or shared)
                            for line_id, reason in text_reasons.items()}
            # Só um texto novo NÃO vazio vale como confirmação de quem o escreveu.
            # Rejeitar a predição (texto vazio) registra a decisão sem validar.
            validation_requested |= set(text_reasons) & {
                ann.id for ann in lines_in if ann.corrected_text is not None
                and ann.prediction_action != "rejected" and ann.corrected_text.strip()}
    if user is not None and not geometry_only and rules.level_of(user) != "admin":
        # Rotas gerais de edição respeitam as mesmas permissões das abas.
        if validation_requested and not line_review.can_confirm_line(user):
            raise HTTPException(403, "Na Videira, a leitura é confirmada palavra por palavra, na aba Lapidar.")
        _check_semantic_permissions(user, regions_in, records_in, existing_regions)
    author_level = line_review.level_of(user)
    changed_verified: set[str] = set()
    revision_targets: set[str] = set()
    for line_id, previous in existing_lines.items():
        ann = incoming_line_by_id.get(line_id)
        current = current_transcriptions_before.get(line_id) or {}
        changed = ann is None or (
            ann.polygon is not None and ann.polygon != previous.get("polygon")
        ) or (
            ann.baseline is not None and ann.baseline != previous.get("baseline")
        ) or (
            ann.corrected_text is not None
            and ann.corrected_text.strip() != (current.get("text") or "")
        ) or (
            ann is not None and ann.prediction_action is not None
            and ann.prediction_action != current.get("prediction_action")
        ) or (
            ann is not None and "is_ambiguous" in ann.model_fields_set
            and ann.is_ambiguous != bool(previous.get("is_ambiguous"))
        )
        if previous.get("is_verified") and changed:
            changed_verified.add(line_id)
            revision_targets.add(line_id)
            if ann is not None:
                ann.is_verified = False
                validation_requested.discard(line_id)

    incoming_region_ids = {a.id for a in regions_in} | {a.id for a in records_in}
    incoming_line_ids = {a.id for a in lines_in}
    incoming_word_ids = {a.id for a in words_in}

    for table, incoming, existing in (
        ("regions", incoming_region_ids, existing_regions),
        ("lines", incoming_line_ids, existing_lines),
        ("words", incoming_word_ids, existing_words),
    ):
        if _select_in(table, "id", list(incoming - existing.keys()), "id"):
            raise HTTPException(409, "Uma anotação pertence a outra página.")

    technical_ids = {rid for rid, row in existing_regions.items() if row.get("source_xml_id") == ORPHAN_REGION_MARKER}
    if any(ann.parent_id and ann.parent_id not in incoming_region_ids for ann in regions_in) or any(ann.parent_id and ann.parent_id not in incoming_region_ids | technical_ids for ann in lines_in):
        raise HTTPException(422, "A área-pai precisa pertencer à página.")
    if any(ann.parent_id not in incoming_line_ids for ann in words_in):
        raise HTTPException(422, "A linha-pai precisa pertencer à página.")

    entity_column_available = any("entity_type" in row for row in words_existing)
    if not entity_column_available and any(ann.entity_type is not None for ann in words_in):
        try:
            client.table("words").select("entity_type").limit(0).execute()
            entity_column_available = True
        except Exception as exc:
            raise HTTPException(503, "A interpretação de palavras ainda não está disponível. Verifique a migração 027 e a conexão com o banco.") from exc

    context_column_available = any("context_label" in row for row in words_existing)
    if not context_column_available and any(ann.context_label is not None for ann in words_in):
        try:
            client.table("words").select("context_label").limit(0).execute()
            context_column_available = True
        except Exception as exc:
            raise HTTPException(503, "O contexto das palavras ainda não está disponível. Aplique a migration 038.") from exc

    if any(a.region_type in LEGACY_PHYSICAL_REGION_TYPES for a in regions_in + records_in):
        raise HTTPException(422, "Danos, manchas, rasuras e margens são marcados na Perícia, não na segmentação de áreas.")

    if geometry_only:
        linked_ids = sorted({row["record_id"] for row in regions_existing if row.get("record_id")})
        existing_records = [row for row in _select_in("records", "id", linked_ids)
                            if row.get("document_id") == page["document_id"]]
    else:
        existing_records = _select_in("records", "document_id", [page["document_id"]])
    if geometry_only:
        by_record = {r["id"]: r for r in existing_records}
        for ann in records_in:
            ann.is_verified = bool(by_record.get(ann.record_id or ann.continues_record_id or ann.id, {}).get("is_verified"))
    book_record_ids = {row["id"] for row in existing_records}
    if any((ann.record_id or ann.continues_record_id) not in book_record_ids
           for ann in records_in if ann.record_id or ann.continues_record_id):
        raise HTTPException(422, "O assento precisa pertencer ao livro.")
    new_record_ids = {ann.id for ann in records_in if not (ann.record_id or ann.continues_record_id)}
    if _select_in("records", "id", list(new_record_ids - book_record_ids), "id"):
        raise HTTPException(409, "Um assento pertence a outro livro.")

    record_types = {row["id"]: row["record_type"] for row in existing_records}
    for ann in records_in:
        target = ann.record_id or ann.continues_record_id or ann.id
        record_types[target] = RECORD_TYPE_ALIASES.get(ann.record_type, ann.record_type) or record_types.get(target, "other")
    try:
        memberships = resolve_memberships(annotations, existing_regions, record_types)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    # Continuations are links between independent physical parts, including
    # two parts in one image. Both must belong to the same documentary unit.
    if not geometry_only and any(a.continues_region_id for a in regions_in + records_in):
        book_regions = _select_in("regions", "record_id", list(record_types))
        graph = {r["id"]: r for r in book_regions}
        for ann in regions_in + records_in:
            graph[ann.id] = {"id": ann.id, "record_id": memberships[ann.id],
                "region_type": ann.region_type or existing_regions.get(ann.id, {}).get("region_type") or ("record" if ann.type == "record" else ""),
                "continues_region_id": ann.continues_region_id}
        for ann in regions_in + records_in:
            target = ann.continues_region_id
            if not target:
                continue
            current = graph[ann.id]
            previous = graph.get(target)
            if not previous or not current["record_id"] or previous.get("record_id") != current["record_id"]:
                raise HTTPException(422, "A continuação precisa pertencer ao mesmo registro e livro.")
            if previous.get("region_type") != current["region_type"]:
                raise HTTPException(422, "Escolha uma parte do mesmo tipo: texto principal com texto principal, nota com nota.")
            seen = {ann.id}
            while target:
                if target in seen:
                    raise HTTPException(422, "As partes não podem formar um ciclo de continuação.")
                seen.add(target)
                target = graph.get(target, {}).get("continues_region_id")

    # Validate the full unit, including components on other pages, before mutations.
    verified_ids = {memberships[ann.id] for ann in records_in if ann.is_verified and not geometry_only}
    if user is not None and not rules.can(user, "segment.composition"):
        already = {row["id"] for row in existing_records if row.get("is_verified")}
        if verified_ids - already:
            raise HTTPException(403, "Conferir a composição do registro exige o nível Vinho.")
    other_components = _select_in("regions", "record_id", list(verified_ids))
    for target in verified_ids:
        components = [r for r in other_components if r.get("capture_id") != capture["id"] and r.get("record_id") == target]
        components += [{"region_type": ann.region_type if ann.region_type is not None else existing_regions.get(ann.id, {}).get("region_type")}
                       for ann in regions_in + records_in if memberships.get(ann.id) == target]
        issues = composition_issues(record_types[target], components)
        if issues:
            raise HTTPException(422, issues[0])

    # Arquiva o estado validado antes de qualquer edição ou remoção.
    if revision_targets:
        revision_rows = []
        for line_id in sorted(revision_targets):
            previous = existing_lines[line_id]
            versions = client.table("line_revision_history").select(
                "revision_no").eq("line_id", line_id).order(
                "revision_no", desc=True).limit(1).execute().data or []
            revision_rows.append({
                "page_id": page_id, "line_id": line_id,
                "revision_no": (int(versions[0]["revision_no"]) if versions else 0) + 1,
                "polygon": previous.get("polygon") or [],
                "baseline": previous.get("baseline") or [],
                "transcription_snapshot": current_transcriptions_before.get(line_id),
                "changed_by": str(user.id) if user else None,
            })
        client.table("line_revision_history").insert(revision_rows).execute()

    doomed_region_ids = [rid for rid in existing_regions if rid not in incoming_region_ids and rid not in technical_ids]
    # Omitir uma marcação significa excluir seu polígono, inclusive quando
    # vinculado a um registro. Desvincular é uma edição explícita de record_id.
    # regions.parent_id tem ON DELETE CASCADE: solta os filhos preservados
    # antes da exclusão, para não perder suas linhas, palavras e históricos.
    surviving_children = [rid for rid, row in existing_regions.items()
                          if rid in incoming_region_ids and row.get("parent_id") in doomed_region_ids]
    for start in range(0, len(surviving_children), 100):
        client.table("regions").update({"parent_id": None}).in_(
            "id", surviving_children[start:start + 100]).execute()
    for rid in surviving_children:
        existing_regions[rid] = {**existing_regions[rid], "parent_id": None}
    doomed_line_ids = [lid for lid in existing_lines
                       if lid not in incoming_line_ids
                       and existing_lines[lid].get("region_id") not in doomed_region_ids]
    # Linhas dentro de áreas removidas NÃO são apagadas: o delete da
    # área dispararia ON DELETE CASCADE em lines.region_id e levaria
    # linhas/palavras que devem sobreviver. Realoca-as na área de
    # fallback "unclassified"; o upsert posterior grava o region_id
    # definitivo das que seguem no payload.
    orphan_line_ids = [lid for lid, row in existing_lines.items()
                       if row.get("region_id") in doomed_region_ids]
    fallback_region_id: str | None = None
    if orphan_line_ids:
        fallback_region_id = _ensure_fallback_region(client, capture, page, exclude_ids=doomed_region_ids)
        for start in range(0, len(orphan_line_ids), 100):
            client.table("lines").update({"region_id": fallback_region_id}).in_(
                "id", orphan_line_ids[start:start + 100]).execute()
        # The relocation is already persisted; comparing with the old parent
        # below would send the identical UPDATE again for every surviving line.
        for lid in orphan_line_ids:
            existing_lines[lid] = {**existing_lines[lid], "region_id": fallback_region_id}
    cascade_line_ids = doomed_line_ids
    doomed_word_ids = [wid for wid in existing_words
                       if wid not in incoming_word_ids
                       and existing_words[wid].get("line_id") not in set(cascade_line_ids)]

    # Só remove registros que já não são referenciados por área nenhuma:
    # um registo continuado nouttra página (mesmo record_id) não pode ser
    # apagado só porque a área DESTE capture deixou de apontar para ele.
    page_record_ids = {row["record_id"] for row in regions_existing
                       if row.get("record_id")}
    keep_record_ids = {
        ann.record_id or ann.continues_record_id or ann.id for ann in records_in}
    surviving_region_record_ids = {
        (existing_regions[rid] or {}).get("record_id")
        for rid in existing_regions
        if rid not in doomed_region_ids
    } - {None}
    referenced_record_ids = keep_record_ids | surviving_region_record_ids | set(memberships.values())
    doomed_candidates = [rid for rid in page_record_ids
                         if rid not in referenced_record_ids]
    doomed_record_ids = []
    if doomed_candidates:
        other_capture_refs = _select_in(
            "regions", "record_id", doomed_candidates, "record_id,capture_id")
        still_referenced = {
            row["record_id"] for row in other_capture_refs
            if row.get("capture_id") != capture["id"]}
        doomed_record_ids = [
            rid for rid in doomed_candidates if rid not in still_referenced]
    _chunked_delete("records", "id", doomed_record_ids)
    _chunked_delete("words", "id", doomed_word_ids)
    _chunked_delete("regions", "id", doomed_region_ids)
    _chunked_delete("lines", "id", doomed_line_ids)

    now = datetime.now(timezone.utc).isoformat()

    region_rows = []
    for ann in regions_in:
        previous = existing_regions.get(ann.id)
        row = {
            "id": ann.id, "capture_id": capture["id"],
            # region_type vazio é um estado válido (área ainda sem rótulo);
            # só cai no anterior quando o campo não veio no payload.
            "region_type": (ann.region_type if ann.region_type is not None
                            else (previous or {}).get("region_type")) or "",
            "parent_id": ann.parent_id if "parent_id" in ann.model_fields_set else (previous or {}).get("parent_id"),
            "continues_region_id": ann.continues_region_id if "continues_region_id" in ann.model_fields_set else (previous or {}).get("continues_region_id"),
            "record_id": memberships[ann.id],
            "fragment_order": ann.fragment_order if ann.fragment_order is not None else (previous or {}).get("fragment_order"),
            "fragment_role": ann.fragment_role if ann.fragment_role is not None else (previous or {}).get("fragment_role"),
            "suggested_type": (previous or {}).get("suggested_type"),
            "polygon": ann.polygon or (previous or {}).get("polygon"),
            "original_polygon": (previous or {}).get("original_polygon")
                or (previous or {}).get("polygon") or ann.polygon,
            "reading_order": ann.reading_order or 0,
            "source_xml_id": (previous or {}).get("source_xml_id"),
            "origin": (previous or {}).get("origin") or "human",
            "scribe_id": ann.scribe_id or (previous or {}).get("scribe_id"),
            "scribe_role": (ann.scribe_role if ann.scribe_role is not None
                            else (previous or {}).get("scribe_role")),
            "is_verified": ann.is_verified,
            "verified_at": now if ann.is_verified and not (previous or {}).get("verified_at") else (previous or {}).get("verified_at"),
        }
        region_rows.append(row)
    # Compatibilidade com a ferramenta legada type='record': seu polígono é
    # uma área física; records guarda separadamente a unidade documental.
    # A moldura não substitui main_text nem agrega a geometria dos componentes.
    for ann in records_in:
        target_record = ann.record_id or ann.continues_record_id or ann.id
        previous = existing_regions.get(ann.id)
        region_rows.append({
            "id": ann.id, "capture_id": capture["id"],
            "region_type": ann.region_type or (previous or {}).get("region_type") or "record",
            "parent_id": None,
            "continues_region_id": ann.continues_region_id if "continues_region_id" in ann.model_fields_set else (previous or {}).get("continues_region_id"),
            "record_id": target_record,
            "fragment_order": ann.fragment_order if ann.fragment_order is not None else (previous or {}).get("fragment_order"),
            "fragment_role": ann.fragment_role if ann.fragment_role is not None else (previous or {}).get("fragment_role"),
            "suggested_type": (previous or {}).get("suggested_type"),
            "polygon": ann.polygon or (previous or {}).get("polygon"),
            "original_polygon": (previous or {}).get("original_polygon")
                or (previous or {}).get("polygon") or ann.polygon,
            "reading_order": ann.reading_order or 0,
            "source_xml_id": (previous or {}).get("source_xml_id"),
            "origin": (previous or {}).get("origin") or "human",
            "scribe_id": ann.scribe_id or (previous or {}).get("scribe_id"),
            "scribe_role": (ann.scribe_role if ann.scribe_role is not None
                            else (previous or {}).get("scribe_role")),
            "is_verified": ann.is_verified,
            "verified_at": now if ann.is_verified and not (previous or {}).get("verified_at") else (previous or {}).get("verified_at"),
        })
    # Registros precisam existir antes das áreas que os referenciam
    # (regions.record_id é FK).
    record_changed = False
    def _upsert_record(ann: AnnotationIn) -> None:
        nonlocal record_changed
        target = ann.record_id or ann.continues_record_id
        previous = next((row for row in existing_records if row["id"] == (target or ann.id)), None)
        if geometry_only and previous:
            return
        payload = {
            "record_type": record_types[target or ann.id],
            "record_label": ann.record_label if ann.record_label is not None else (previous or {}).get("record_label"),
            "completeness": ann.completeness or (previous or {}).get("completeness") or "complete",
            "extraction_status": (previous or {}).get("extraction_status") or "manual",
            "is_verified": ann.is_verified,
            "verified_at": now if ann.is_verified and not (previous or {}).get("verified_at") else (previous or {}).get("verified_at"),
        }
        if target:
            # Registro já existente (inclusive rascunho da IA): atualiza os
            # campos editáveis — tipo, etiqueta, verificação — sem recriar.
            changes = {key: value for key, value in payload.items()
                       if (previous or {}).get(key) != value}
            if changes:
                client.table("records").update(changes).eq("id", target).execute()
                record_changed = True
            return
        client.table("records").upsert({
            "id": ann.id, "document_id": page["document_id"], **payload,
        }, on_conflict="id").execute()
        record_changed = True

    _parallel(_upsert_record, records_in)

    # pais antes dos filhos: parent_id é FK para regions(id) e o upsert em
    # lote não garante ordem interna (uma sub-área pode apontar para a
    # área de um registro criada neste mesmo payload).
    by_id = {row["id"]: row for row in region_rows}
    ordered_regions: list[dict] = []
    visit_state: dict[str, int] = {}

    def _emit(row: dict) -> None:
        rid = row["id"]
        if visit_state.get(rid):
            return
        visit_state[rid] = 1
        parent = by_id.get(row.get("parent_id") or "")
        if parent is not None:
            _emit(parent)
        visit_state[rid] = 2
        ordered_regions.append(row)

    for row in region_rows:
        _emit(row)

    for row in ordered_regions:
        row["record_id"] = memberships[row["id"]]
        if geometry_only and row["id"] in existing_regions:
            previous = existing_regions[row["id"]]
            row["is_verified"] = bool(previous.get("is_verified"))
            row["verified_at"] = previous.get("verified_at")

    changed_regions = [row for row in ordered_regions
                       if row["id"] not in existing_regions or any(
                           existing_regions[row["id"]].get(key) != value
                           for key, value in row.items() if key != "id")]
    chunks = [changed_regions[start:start + 100]
              for start in range(0, len(changed_regions), 100)]
    _parallel(
        lambda chunk: client.table("regions").upsert(
            chunk, on_conflict="id").execute(), chunks)

    # Linhas sem área-mãe caem numa área "unclassified" de fallback do
    # capture — lines.region_id é NOT NULL e FK para regions (o fallback
    # antigo para capture_id violava a FK e derrubava o PUT inteiro).
    def _line_region_id(parent_id: str | None) -> str:
        nonlocal fallback_region_id
        if parent_id:
            return parent_id
        if fallback_region_id is None:
            fallback_region_id = _ensure_fallback_region(client, capture, page, exclude_ids=doomed_region_ids)
        return fallback_region_id

    line_rows = []
    for ann in lines_in:
        if not ann.polygon or not ann.baseline:
            continue
        previous = existing_lines.get(ann.id)
        line_rows.append({
            "id": ann.id, "region_id": _line_region_id(ann.parent_id),
            "line_type": ann.line_type or (previous or {}).get("line_type") or "DefaultLine",
            "polygon": ann.polygon, "baseline": ann.baseline,
            "original_polygon": (previous or {}).get("original_polygon") or (previous or {}).get("polygon") or ann.polygon,
            "original_baseline": (previous or {}).get("original_baseline") or (previous or {}).get("baseline") or ann.baseline,
            "reading_order": ann.reading_order or 0,
            "source_xml_id": (previous or {}).get("source_xml_id"),
            "origin": (previous or {}).get("origin") or "human",
            "is_verified": bool((previous or {}).get("is_verified"))
                and ann.id not in changed_verified,
            "is_ambiguous": (
                ann.is_ambiguous if "is_ambiguous" in ann.model_fields_set
                else bool((previous or {}).get("is_ambiguous"))
            ),
            "ambiguity_marked_by": (
                str(user.id) if user and ann.is_ambiguous and not (previous or {}).get("is_ambiguous")
                else (previous or {}).get("ambiguity_marked_by")
            ),
            "ambiguous_at": (
                now if ann.is_ambiguous and not (previous or {}).get("is_ambiguous")
                else (previous or {}).get("ambiguous_at")
            ),
            "verified_at": (previous or {}).get("verified_at")
                if (previous or {}).get("is_verified") and ann.id not in changed_verified else None,
        })
    # ON CONFLICT still runs BEFORE INSERT triggers. Sending an already
    # verified legacy line through upsert incorrectly asks Postgres to validate
    # it as a new line, which can fail *after* regions have been changed.
    # Only insert new, unverified lines; update existing rows by their delta.
    new_lines = [row for row in line_rows if row["id"] not in existing_lines]
    chunks = [new_lines[start:start + 100]
              for start in range(0, len(new_lines), 100)]
    _parallel(
        lambda chunk: client.table("lines").insert(chunk).execute(), chunks)

    def _update_line(row: dict) -> None:
        previous = existing_lines.get(row["id"])
        if previous is None:
            return
        changes = {key: value for key, value in row.items()
                   if key != "id" and previous.get(key) != value}
        if changes:
            client.table("lines").update(changes).eq("id", row["id"]).execute()

    updated_lines = [row for row in line_rows if row["id"] in existing_lines and any(key != "id" and existing_lines[row["id"]].get(key) != value for key,value in row.items())]
    _parallel(_update_line, updated_lines)

    word_rows = []
    for ann in words_in:
        if not ann.polygon:
            continue
        previous = existing_words.get(ann.id)
        text = ann.corrected_text if ann.corrected_text is not None else (
            ann.predicted_text if ann.predicted_text is not None else (previous or {}).get("text"))
        word_rows.append({
            "id": ann.id, "line_id": ann.parent_id,
            "seq": ann.reading_order or 0, "polygon": ann.polygon,
            **({"entity_type": ann.entity_type if "entity_type" in ann.model_fields_set else (previous or {}).get("entity_type")} if entity_column_available else {}),
            "token_kind": ann.token_kind or (previous or {}).get("token_kind") or "word",
            "text": text,
            "normalized_text": ann.normalized_text if ann.normalized_text is not None else (previous or {}).get("normalized_text"),
            "legibility": ann.legibility or (previous or {}).get("legibility"),
            **({"context_label": ann.context_label if "context_label" in ann.model_fields_set
                else (previous or {}).get("context_label")} if context_column_available else {}),
            "origin": ("human" if ann.corrected_text is not None
                       else (previous or {}).get("origin") or "auto_segmentation"),
            "is_verified": ann.is_verified,
            "verified_at": now if ann.is_verified and not (previous or {}).get("verified_at") else (previous or {}).get("verified_at"),
        })
        if geometry_only and previous:
            for name in ("text", "origin", "is_verified", "verified_at", "token_kind", "normalized_text", "legibility"):
                word_rows[-1][name] = previous.get(name)
            for name, available in (("entity_type", entity_column_available), ("context_label", context_column_available)):
                if available:
                    word_rows[-1][name] = previous.get(name)
    # seq é único por linha (words_line_id_seq_key): criações rápidas no
    # front podem gerar seq duplicado antes do re-render — reenumera por
    # linha preservando a ordem declarada em vez de derrubar o PUT inteiro.
    words_by_line: dict[str, list[dict]] = {}
    for row in word_rows:
        words_by_line.setdefault(row["line_id"], []).append(row)
    for items in words_by_line.values():
        items.sort(key=lambda row: (row.get("seq") or 0, row["id"]))
        for index, row in enumerate(items, start=1):
            row["seq"] = index
    changed_words = [row for row in word_rows
                     if row["id"] not in existing_words or any(
                         existing_words[row["id"]].get(key) != value
                         for key, value in row.items() if key != "id")]
    # A reenumeração pode trocar seqs entre palavras já gravadas. Upserts
    # paralelos colidiriam transientemente na unique (line_id, seq) —
    # fase 1 grava seq temporário deslocado, fase 2 grava o seq final,
    # que nunca colide com os temporários.
    seq_offset = 1_000_000
    sequence_changes = any(row["id"] in existing_words and (
        row["seq"] != existing_words[row["id"]].get("seq") or row["line_id"] != existing_words[row["id"]].get("line_id")) for row in changed_words)
    # A vertex/text edit does not change the unique (line_id, seq) key and
    # needs just the final write. Keep two passes for actual reordering.
    for temporary in ((True, False) if sequence_changes else (False,)):
        pass_rows = [
            {**row, "seq": row["seq"] + (seq_offset if temporary else 0)}
            for row in changed_words]
        chunks = [pass_rows[start:start + 100]
                  for start in range(0, len(pass_rows), 100)]
        _parallel(
            lambda chunk: client.table("words").upsert(
                chunk, on_conflict="id").execute(), chunks)

    # Transcrições correntes das linhas (versionadas; a atual é o rótulo de treino).
    # O texto da linha é derivado das palavras corrigidas; a linha em si é só o traçado.
    line_ids_in = [row["id"] for row in line_rows]
    transcription_changed = False
    if line_ids_in and not geometry_only:
        line_words_map: dict[str, list[dict]] = {}
        for word in word_rows:
            if word.get("line_id") and word.get("text"):
                line_words_map.setdefault(word["line_id"], []).append(word)
        derived: dict[str, tuple[str, str]] = {}
        for line_id, items in line_words_map.items():
            items.sort(key=lambda item: item.get("seq") or 0)
            # Pontuação com contorno próprio cola na palavra: «Maria» «,» → «Maria,».
            text = join_tokens([str(item["text"]) for item in items])
            if text:
                source = "human" if any(item.get("origin") == "human" for item in items) else "htr"
                derived[line_id] = (text, source)

        # Prioridade do texto da linha: correção humana explícita
        # (corrected_text) > texto derivado das palavras > nada. Linha com
        # palavras vazias fica sem texto; linha sem palavras preserva a
        # transcrição existente (HTR ainda não segmentado em palavras).
        word_line_ids = {row["line_id"] for row in word_rows}

        current_by_line = dict(current_transcriptions_before)

        def _sync_transcription(ann: AnnotationIn) -> None:
            nonlocal transcription_changed
            if ann.corrected_text is not None:
                # Correção explícita da linha (confirmação rápida / edição
                # manual) vence a derivação das palavras — é o texto que o
                # usuário leu e confirmou, base do treino.
                text = ann.corrected_text.strip()
                desired_text, source = text, "human"
            elif ann.id in derived:
                desired_text, source = derived[ann.id]
            elif ann.id in word_line_ids:
                return
            else:
                return
            previous = current_by_line.get(ann.id)
            action = ann.prediction_action
            same_content = previous and previous.get("text") == desired_text and previous.get("source") == source
            if action is None and same_content:
                # Merely including an existing prediction in a page PUT is
                # not the user's acceptance/edit decision. Preserve its label
                # and validated transcription version on unrelated edits.
                action = previous.get("prediction_action")
            elif action is None and ann.predicted_text is not None:
                action = "accepted" if desired_text == ann.predicted_text else "edited"
            if action == "rejected":
                desired_text = ""
                source = "human"
            ai_text = (previous or {}).get("ai_text") or (
                (previous or {}).get("text") if (previous or {}).get("source") in ("htr", "lexicon")
                else ann.predicted_text
            )
            unchanged = previous and (
                previous.get("text") == desired_text
                and previous.get("source") == source
                and previous.get("prediction_action") == action
            )
            if unchanged:
                return
            if previous:
                # A versão validada é imutável: mudanças gravam uma nova versão.
                client.table("line_transcriptions").update({"is_current": False}).eq(
                    "id", previous["id"]).execute()
            created = _insert_compat("line_transcriptions", [{
                "id": str(uuid.uuid4()), "line_id": ann.id, "text": desired_text,
                "source": source,
                "confidence": ann.confidence if ann.confidence is not None else (previous or {}).get("confidence"),
                "model_name": (previous or {}).get("model_name"),
                "created_by": str(user.id) if user else None,
                "is_current": True, "is_verified": False,
                "ai_text": ai_text, "prediction_action": action,
                "justification": text_reasons.get(ann.id), "author_level": author_level if user else None,
            }], ("justification", "author_level")).data or []
            if created:
                current_by_line[ann.id] = created[0]
            else:
                current_by_line.pop(ann.id,None)
            transcription_changed = True

        if not geometry_only:
            _parallel(_sync_transcription, lines_in)

        # Load review evidence once for the affected versions, not twice per
        # line. The second batched read after insert still sees concurrent votes.
        candidates = []
        for ann in lines_in:
            previous_line = existing_lines.get(ann.id) or {}
            new_ambiguity = ann.is_ambiguous and not previous_line.get("is_ambiguous")
            if ann.id not in validation_requested and not new_ambiguity:
                continue
            current_rows = [current_by_line[ann.id]] if ann.id in current_by_line else (client.table("line_transcriptions").select(
                "id,text,source").eq("line_id", ann.id).eq(
                "is_current", True).limit(1).execute().data or [])
            if not current_rows:
                continue
            transcription = current_rows[0]
            if ann.id in validation_requested and not user:
                raise HTTPException(401, "Entre na sua conta para confirmar uma linha.")
            if ann.id in validation_requested and (not (transcription.get("text") or "").strip() or transcription.get("source") != "human"):
                # Sem texto humano não há o que validar nesta linha. Antes isso
                # recusava a página inteira (422) e nenhuma correção era salva;
                # agora só esta linha deixa de ser validada.
                validation_requested.discard(ann.id)
                if not new_ambiguity:
                    continue
            candidates.append((ann,transcription,new_ambiguity))
        version_ids = [t["id"] for ann,t,_ in candidates if ann.id in validation_requested]
        candidate_lines = [ann.id for ann,_,_ in candidates]
        def line_events():
            try:
                return _select_in("line_validation_events","line_id",candidate_lines,"id,line_id,transcription_id,user_id,decision,weight,created_at",paginate=True)
            except APIError:  # antes da migration 057 não há peso gravado
                return _select_in("line_validation_events","line_id",candidate_lines,"id,line_id,transcription_id,user_id,decision,created_at",paginate=True)
        def votes_by_version():
            """versão → {pessoa: peso} pela última decisão de cada pessoa; linha → quem está em dúvida."""
            rows = line_events() if candidate_lines else []
            try:
                reading_events = rules.events_for_pages(client, [page_id], "reading")
            except Exception:
                reading_events = []
            return line_review.line_votes(rows, reading_events), line_review.doubters(rows, reading_events)
        votes, doubters = votes_by_version() if candidate_lines else ({}, {})
        weight = line_review.weight_of(user)
        new_events=[]
        for ann,transcription,new_ambiguity in candidates:
            base={"page_id":page_id,"line_id":ann.id,"transcription_id":transcription["id"],"user_id":str(user.id) if user else None,
                  "weight":weight,"user_level":author_level if user else None}
            if new_ambiguity:new_events.append({**base,"decision":"ambiguity_marked"})
            elif ann.id in validation_requested and str(user.id) not in votes.get(transcription["id"],{}):
                new_events.append({**base,"decision":"confirmed"})
        for start in range(0,len(new_events),500):
            _insert_compat("line_validation_events", new_events[start:start+500], ("weight","user_level"))
        if new_events:votes, doubters=votes_by_version()
        approved_lines=[]
        approved_versions=[]
        for ann,transcription,_ in candidates:
            if ann.id not in validation_requested:continue
            previous_line=existing_lines.get(ann.id) or {}
            ambiguous = ann.is_ambiguous or bool(previous_line.get("is_ambiguous"))
            excluded = doubters.get(ann.id, set()) if ambiguous else set()
            if line_review.is_validated(votes.get(transcription["id"],{}), excluded):  # dúvida vigente já retirou o voto
                approved_lines.append(ann.id);approved_versions.append(transcription["id"])
        for start in range(0,len(approved_lines),200):
            client.table("lines").update({"is_verified":True,"verified_by":str(user.id),"verified_at":now}).in_("id",approved_lines[start:start+200]).execute()
            client.table("line_transcriptions").update({"is_verified":True}).in_("id",approved_versions[start:start+200]).execute()
        approved=set(approved_lines)
        for row in line_rows:
            if row["id"] in approved:row["is_verified"]=True

    # A pertinência linha→registro vem do vínculo explícito da sua área
    # (regions.record_id), nunca de parent_id, distância ou propagação espacial.
    lines_payload = [row for row in line_rows]
    if lines_payload:
        verified = sum(1 for row in lines_payload if row["is_verified"])
        status = "reviewed" if verified == len(lines_payload) else "annotated"
        if page.get("status") != status:
            client.table("images").update({"status": status}).eq("id", page_id).execute()
    if _snapshot is not None:
        # Reuse page/capture identity, but reread persisted contours and text so
        # triggers/normalization and the returned ETag remain authoritative.
        persisted=_load_annotation_snapshot(page_id,page,capture)
        if capture.get("is_primary"):
            previous_status=_face_status_values(_snapshot["regions"],_snapshot["transcriptions"])
            current_status=_face_status_values(persisted["regions"],persisted["transcriptions"])
            if previous_status!=current_status:
                client.table("faces").update(current_status).eq("id",capture["face_id"]).execute()
        return _annotations_from_snapshot(page_id,persisted)
    mutated = bool(changed_regions or new_lines or updated_lines or changed_words or doomed_region_ids or doomed_line_ids or doomed_word_ids or doomed_record_ids or record_changed or transcription_changed or validation_requested)
    if (not geometry_only and mutated) or changed_verified or set(existing_lines) != {r["id"] for r in line_rows}:
        _update_face_status(capture["face_id"])
    return list_annotations(page_id)


class FragmentPatch(BaseModel):
    fragment_order: int | None = None
    fragment_role: str | None = None


@router.patch("/regions/{region_id}/fragment")
def patch_region_fragment(region_id: str, payload: FragmentPatch) -> dict:
    """Ordem/papel de um fragmento de assento — permite corrigir a sequência
    das partes sem reabrir a página onde o fragmento está desenhado."""
    client = _client()
    update: dict = {}
    if payload.fragment_order is not None:
        update["fragment_order"] = payload.fragment_order
    if "fragment_role" in payload.model_fields_set:
        update["fragment_role"] = payload.fragment_role or None
    if not update:
        return {"ok": True}
    client.table("regions").update(update).eq("id", region_id).execute()
    return {"ok": True}


def _page_line_ids(page_id: str) -> tuple[dict, list[str]]:
    """capture da página + ids das linhas — base do rescoring/sugestões."""
    page = _image(page_id)
    capture = _ensure_capture(page)
    regions = _select_in("regions", "capture_id", [capture["id"]], "id")
    region_ids = [row["id"] for row in regions]
    lines = _select_in("lines", "region_id", region_ids, "id") if region_ids else []
    return capture, [row["id"] for row in lines]


@router.post("/{page_id}/rescore")
def rescore_page(page_id: str) -> dict:
    """Confronta as transcrições HTR da página com o léxico do domínio.

    Gera transcription_suggestions (pending) e auto-aplica só quando
    TODOS os tokens alterados têm score ≥ 0.92 — o resto vai para revisão.
    """
    client = _client()
    _, line_ids = _page_line_ids(page_id)
    if not line_ids:
        return {"lines": 0, "suggestions": 0, "auto_applied": 0}
    transcriptions = _select_in("line_transcriptions", "line_id", line_ids, "*")
    current = {row["line_id"]: row for row in transcriptions if row.get("is_current")}
    # Só transcrições de máquina — texto humano nunca é reescrito.
    targets = [row for row in current.values()
               if row.get("source") == "htr" and row.get("text")]
    if not targets:
        return {"lines": 0, "suggestions": 0, "auto_applied": 0}

    terms = client.table("lexicon_terms").select(
        "term,display_form,kind").execute().data or []
    lexicon = build_lexicon(terms)
    if not lexicon:
        return {"lines": len(targets), "suggestions": 0, "auto_applied": 0,
                "detail": "Léxico vazio — corra POST /api/lexicon/rebuild."}

    target_ids = [row["line_id"] for row in targets]
    # Rescore regenera sugestões pendentes/auto; decisões humanas ficam.
    client.table("transcription_suggestions").delete().in_(
        "line_id", target_ids).in_("status", ["pending", "auto_applied"]).execute()

    suggestion_rows: list[dict] = []
    auto_updates: list[tuple[str, str]] = []
    for row in targets:
        result = rescore_text(row["text"], lexicon)
        if not result["changed"]:
            continue
        status = "auto_applied" if result["auto_apply"] else "pending"
        suggestion_rows.append({
            "line_id": row["line_id"],
            "original_text": row["text"],
            "suggested_text": result["suggested_text"],
            "tokens": result["tokens"],
            "status": status,
        })
        if result["auto_apply"]:
            auto_updates.append((row["line_id"], result["suggested_text"]))

    for line_id, text in auto_updates:
        client.table("line_transcriptions").update({
            "text": text, "source": "lexicon", "is_verified": False,
        }).eq("id", current[line_id]["id"]).execute()
    for start in range(0, len(suggestion_rows), 100):
        client.table("transcription_suggestions").insert(
            suggestion_rows[start:start + 100]).execute()

    return {
        "lines": len(targets),
        "suggestions": len(suggestion_rows),
        "auto_applied": len(auto_updates),
    }


@router.get("/{page_id}/suggestions")
def list_page_suggestions(page_id: str) -> list[dict]:
    """Sugestões do léxico das linhas desta página (pendentes primeiro)."""
    client = _client()
    _, line_ids = _page_line_ids(page_id)
    if not line_ids:
        return []
    rows = _select_in("transcription_suggestions", "line_id", line_ids, "*")
    order = {"pending": 0, "auto_applied": 1, "accepted": 2, "rejected": 3}
    return sorted(rows, key=lambda row: (
        order.get(row.get("status") or "", 9), row.get("created_at") or ""))


def _suggestion_or_404(suggestion_id: str) -> dict:
    rows = get_supabase_client().table("transcription_suggestions").select(
        "*").eq("id", suggestion_id).execute().data or []
    if not rows:
        raise HTTPException(status_code=404, detail="Sugestão não encontrada.")
    return rows[0]


@router.post("/suggestions/{suggestion_id}/accept")
def accept_suggestion(suggestion_id: str) -> dict:
    """Aceita a sugestão: grava o texto como transcrição humana da linha."""
    client = _client()
    suggestion = _suggestion_or_404(suggestion_id)
    if suggestion["status"] in ("accepted", "rejected"):
        return suggestion
    text = (suggestion.get("suggested_text") or "").strip()
    if not text:
        raise HTTPException(status_code=422, detail="Sugestão sem texto.")
    current = client.table("line_transcriptions").select("*").eq(
        "line_id", suggestion["line_id"]).eq("is_current", True).execute().data or []
    if current:
        client.table("line_transcriptions").update({
            "text": text, "source": "human", "is_verified": False,
        }).eq("id", current[0]["id"]).execute()
    else:
        client.table("line_transcriptions").insert({
            "id": str(uuid.uuid4()), "line_id": suggestion["line_id"],
            "text": text, "source": "human", "is_current": True,
            "is_verified": False,
        }).execute()
    client.table("transcription_suggestions").update(
        {"status": "accepted"}).eq("id", suggestion_id).execute()
    return {**suggestion, "status": "accepted"}


@router.post("/suggestions/{suggestion_id}/reject")
def reject_suggestion(suggestion_id: str) -> dict:
    client = _client()
    suggestion = _suggestion_or_404(suggestion_id)
    if suggestion["status"] == "rejected":
        return suggestion
    client.table("transcription_suggestions").update(
        {"status": "rejected"}).eq("id", suggestion_id).execute()
    return {**suggestion, "status": "rejected"}



@router.get("/{page_id}/line-review")
def line_review_state(page_id: str, user: User = Depends(current_user)) -> dict:
    """STV-05/06: peso já somado por linha e o que esta pessoa já fez nela.

    A fila de cada pessoa mostra só linhas que ela ainda não confirmou nem
    marcou com dúvida; assim a linha segue para outras pessoas até somar 10."""
    page = _image(page_id)
    capture = _ensure_capture(page)
    region_ids = [row["id"] for row in _select_in("regions", "capture_id", [capture["id"]], "id")]
    lines = _select_in("lines", "region_id", region_ids, "id,is_verified,is_ambiguous") if region_ids else []
    line_ids = [row["id"] for row in lines]
    current = {row["line_id"]: row["id"] for row in _select_in(
        "line_transcriptions", "line_id", line_ids, "id,line_id,is_current") if row.get("is_current")} if line_ids else {}
    try:
        events = _select_in("line_validation_events", "line_id", line_ids, "id,line_id,transcription_id,user_id,decision,weight,created_at", paginate=True) if line_ids else []
    except APIError:
        events = _select_in("line_validation_events", "line_id", line_ids, "id,line_id,transcription_id,user_id,decision,created_at", paginate=True) if line_ids else []
    try:
        reading_events = rules.events_for_pages(_client(), [page_id], "reading") if line_ids else []
    except Exception:
        reading_events = []
    all_votes = line_review.line_votes(events, reading_events)
    all_doubters = line_review.doubters(events, reading_events)
    me = str(user.id)
    admin = line_review.level_of(user) == "admin"
    result = {}
    for line in lines:
        votes = all_votes.get(current.get(line["id"]), {})
        doubters = all_doubters.get(line["id"], set())
        result[line["id"]] = {
            "mine": "confirmed" if me in votes else "doubt" if me in doubters else None,
            "doubt": bool(line.get("is_ambiguous")),
        }
        if admin:  # peso acumulado e validação: só a administração vê
            result[line["id"]].update(weight=line_review.weight_reached(votes),
                                      validated=bool(line.get("is_verified")))
    state = {"my_level": line_review.level_of(user), "can_edit_text": line_review.can_edit_text(user),
             "can_confirm_line": line_review.can_confirm_line(user),
             "needs_justification": line_review.needs_justification(user), "lines": result}
    if admin:
        state.update(threshold=line_review.THRESHOLD, my_weight=line_review.weight_of(user))
    return state
