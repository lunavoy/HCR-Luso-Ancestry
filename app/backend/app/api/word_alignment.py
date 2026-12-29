"""Refazer palavras e sinais de uma página a partir do texto corrigido.

O site enfileira (`ai_jobs.kind = 'align_words'`, migração 064); o PC com a IA
executa `run_alignment`, que usa o modelo de leitura do Kraken só para
localizar o texto já corrigido (src/segmentation/align_words.py).

Só entram linhas cuja transcrição atual é humana e cujas palavras ainda são
todas propostas da IA: uma palavra editada, verificada, anotada (pessoa,
data, leitura normalizada...) ou citada em outro lugar protege a linha
inteira, que fica como está.
"""
from __future__ import annotations

import io
import logging
import os
import threading
import unicodedata
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from postgrest.exceptions import APIError
from supabase_auth.types import User

from segmentation.kraken import device as kraken_device
from segmentation.tokens import join_tokens, tokenize

from ..core import ai_queue
from ..core.auth import current_user
from . import pages

router = APIRouter(prefix="/api/pages", tags=["words"])
logger = logging.getLogger(__name__)

# Campos que significam trabalho humano numa palavra, mesmo de origem automática.
_ANNOTATED = ("entity_type", "context_label", "normalized_text", "expansion", "legibility")
# Tabelas que apontam para palavras: apagar a palavra perderia esse vínculo.
_REFERENCES = ("mention_words", "word_conditions", "word_irregularities", "glyphs")

_local_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="align-words")
_local_state: dict[str, dict] = {}
_local_lock = threading.Lock()
_aligner = None
_aligner_model: str | None = None


def _missing_table(exc: APIError) -> bool:
    return getattr(exc, "code", None) in ("PGRST205", "42P01") or "does not exist" in str(exc)


def _referenced_words(word_ids: list[str]) -> set[str]:
    found: set[str] = set()
    for table in _REFERENCES:
        try:
            rows = pages._select_in(table, "word_id", word_ids, "word_id")
        except APIError as exc:
            if _missing_table(exc):
                continue
            raise
        found |= {row["word_id"] for row in rows if row.get("word_id")}
    return found


def alignable_lines(page_id: str, line_ids: list[str] | None = None) -> tuple[list[dict], dict[str, int]]:
    """Linhas da página prontas para alinhar e o motivo de cada exclusão."""
    captures = pages._select_in("face_captures", "image_id", [page_id], "id")
    regions = pages._select_in("regions", "capture_id", [row["id"] for row in captures], "id,source_xml_id")
    lines = pages._select_in("lines", "region_id", [row["id"] for row in regions],
                             "id,region_id,polygon,baseline,reading_order")
    if line_ids is not None:
        wanted = set(line_ids)
        lines = [line for line in lines if line["id"] in wanted]
    ids = [line["id"] for line in lines]
    current = {row["line_id"]: row for row in pages._select_in(
        "line_transcriptions", "line_id", ids, "line_id,text,source,is_current") if row.get("is_current")}
    words = pages._select_in("words", "line_id", ids)
    by_line: dict[str, list[dict]] = {}
    for word in words:
        by_line.setdefault(word["line_id"], []).append(word)
    referenced = _referenced_words([word["id"] for word in words]) if words else set()
    reasons: dict[str, int] = {}
    ready = []
    for line in lines:
        transcription = current.get(line["id"]) or {}
        text = unicodedata.normalize("NFC", transcription.get("text") or "").strip()
        own = by_line.get(line["id"], [])
        if not text or transcription.get("source") != "human":
            reason = "sem texto corrigido"
        elif len(line.get("baseline") or []) < 2:
            reason = "linha sem linha de base"
        elif any(w.get("origin") == "human" or w.get("is_verified") or any(w.get(k) for k in _ANNOTATED)
                 or w["id"] in referenced for w in own):
            reason = "palavras já trabalhadas por pessoas"
        elif own and len(own) == len(tokenize(text)) and unicodedata.normalize("NFC", join_tokens(
                [w.get("text") or "" for w in sorted(own, key=lambda w: w.get("seq") or 0)])) == text:
            reason = "palavras já conferem com o texto"
        else:
            ready.append({**line, "text": text, "word_ids": [w["id"] for w in own]})
            continue
        reasons[reason] = reasons.get(reason, 0) + 1
    return ready, reasons


def corrected_lines(page_id: str) -> list[dict]:
    """Linhas da página com texto corrigido por pessoas (para conferir letra por letra)."""
    captures = pages._select_in("face_captures", "image_id", [page_id], "id")
    regions = pages._select_in("regions", "capture_id", [row["id"] for row in captures], "id")
    lines = pages._select_in("lines", "region_id", [row["id"] for row in regions],
                             "id,region_id,polygon,baseline,reading_order")
    current = {row["line_id"]: row for row in pages._select_in(
        "line_transcriptions", "line_id", [line["id"] for line in lines], "line_id,text,source,is_current")
        if row.get("is_current") and row.get("source") == "human"}
    out = []
    for line in lines:
        text = unicodedata.normalize("NFC", (current.get(line["id"]) or {}).get("text") or "").strip()
        if text and len(line.get("baseline") or []) >= 2 and len(line.get("polygon") or []) >= 3:
            out.append({**line, "text": text})
    return out


_glyph_reader = None


def _get_glyph_reader():
    """Leitor de letras treinado pelas correções (scripts/glyph_reader.py), se existir."""
    global _glyph_reader
    from pathlib import Path

    from recognition.glyphs import reader as glyphs

    folder = Path(os.getenv("GLYPH_READER_DIR") or glyphs.default_dir(Path(__file__).resolve().parents[4]))
    if not (folder / "reader.pt").exists():
        return None
    if _glyph_reader is None:
        _glyph_reader = glyphs.Reader(folder)
    return _glyph_reader


def _get_aligner():
    global _aligner, _aligner_model
    from segmentation.align_words import Aligner

    model = pages._ocr_model()
    if not model:
        raise RuntimeError("Nenhum modelo de leitura do Kraken disponível (KRAKEN_OCR_MODEL).")
    if _aligner is None or _aligner_model != model:
        _aligner = Aligner(model, device=kraken_device())
        _aligner_model = model
    return _aligner


def run_alignment(page_id: str, line_ids: list[str] | None = None, progress=None) -> dict:
    """Executa no PC com o Kraken: alinha e regrava as palavras das linhas aptas."""
    from PIL import Image

    def report(detail: str, percent: int | None = None) -> None:
        if progress:
            progress(detail, percent)

    page = pages._image(page_id)
    ready, reasons = alignable_lines(page_id, line_ids)
    reader = _get_glyph_reader()
    checkable = corrected_lines(page_id) if reader is not None else []
    if line_ids is not None:
        checkable = [line for line in checkable if line["id"] in set(line_ids)]
    if not ready and not checkable:
        return {"lines": 0, "aligned": 0, "words": 0, "skipped": reasons}
    report("Baixando a imagem", 10)
    content = pages._acquire_image_bytes(page)
    pages._validate_image_content(page, content)
    report("Carregando o modelo de leitura", 25)
    aligner = _get_aligner()
    report(f"Localizando o texto de {len(ready)} linha(s)", 45)
    letters: list[dict] = []
    with Image.open(io.BytesIO(content)) as image:
        image.load()
        units_by_line = aligner.align(image, ready) if ready else {}
        if checkable:
            report(f"Conferindo as letras de {len(checkable)} linha(s)", 70)
            letters = _check_letters(reader, aligner, image, content, checkable)
    report("Gravando palavras", 85)
    client = pages._client()
    now = datetime.now(timezone.utc).isoformat()
    written = 0
    for line in ready:
        units = units_by_line.get(line["id"])
        if not units:
            reasons["não alinhada pelo modelo"] = reasons.get("não alinhada pelo modelo", 0) + 1
            continue
        if line["word_ids"]:
            pages._chunked_delete("words", "id", line["word_ids"])
        rows = [{
            "id": str(uuid.uuid4()), "line_id": line["id"], "seq": seq,
            "polygon": unit["polygon"], "token_kind": unit["token_kind"], "text": unit["text"],
            "char_start": unit["char_start"], "char_end": unit["char_end"],
            "origin": "auto_word_split", "updated_at": now,
        } for seq, unit in enumerate(units, 1)]
        client.table("words").insert(rows).execute()
        written += len(rows)
    aligned = sum(1 for line in ready if units_by_line.get(line["id"]))
    return {"lines": len(ready), "aligned": aligned, "words": written, "skipped": reasons,
            "letters_checked": len(checkable), "letters": letters[:60]}


def _check_letters(reader, aligner, image, content: bytes, lines: list[dict]) -> list[dict]:
    """Letras do texto corrigido que o leitor de letras leu diferente, com muita certeza.

    É uma conferência: nada é alterado. A pessoa olha a letra apontada e,
    se for o caso, corrige a linha — e essa correção entra no próximo treino.
    """
    import cv2
    import numpy as np

    gray = cv2.imdecode(np.frombuffer(content, np.uint8), cv2.IMREAD_GRAYSCALE | cv2.IMREAD_IGNORE_ORIENTATION)
    chars = aligner.align(image, lines, level="chars")
    order = {line["id"]: index for index, line in enumerate(
        sorted(lines, key=lambda line: (line.get("reading_order") or 0)), 1)}
    found = []
    for line in lines:
        if line["id"] in chars:
            for item in reader.check(gray, line["text"], chars[line["id"]]):
                found.append({"line_id": line["id"], "line": order[line["id"]], **item})
    return sorted(found, key=lambda item: -item["confidence"])


def _run_local(page_id: str) -> None:
    def progress(detail: str, percent: int | None) -> None:
        with _local_lock:
            _local_state[page_id] = {"status": "running", "detail": detail, "percent": percent}
    try:
        result = run_alignment(page_id, progress=progress)
        state = {"status": "done", "detail": "Concluída", "percent": 100, "result": result}
    except Exception as exc:
        logger.exception("Falha ao alinhar palavras da página %s", page_id)
        state = {"status": "failed", "detail": "Falhou", "error": str(getattr(exc, "detail", exc))[:500]}
    with _local_lock:
        _local_state[page_id] = state


@router.post("/{page_id}/align-words")
def request_alignment(page_id: str, user: User = Depends(current_user)) -> dict:
    """Pede para refazer as palavras pelo texto corrigido (fila do PC com a IA)."""
    page = pages._image(page_id)
    ready, reasons = alignable_lines(page_id)
    if not ready and not corrected_lines(page_id):
        return {"queued": False, "lines": 0, "skipped": reasons,
                "detail": "Nenhuma linha com texto corrigido nesta página."}
    if pages._byte_location(page) == "browser":
        raise HTTPException(422, "A imagem desta página só está no navegador; o PC com a IA não consegue lê-la.")
    if ai_queue.use_queue():
        try:
            added = ai_queue.enqueue_align_words(pages._client(), page_id, page.get("document_id"), str(user.id))
        except ValueError as exc:
            raise HTTPException(503, str(exc)) from exc
        return {"queued": True, "already_queued": not added, "lines": len(ready), "skipped": reasons}
    with _local_lock:
        if (_local_state.get(page_id) or {}).get("status") == "running":
            return {"queued": True, "already_queued": True, "lines": len(ready), "skipped": reasons}
        _local_state[page_id] = {"status": "running", "detail": "Na fila", "percent": 0}
    _local_executor.submit(_run_local, page_id)
    return {"queued": True, "already_queued": False, "lines": len(ready), "skipped": reasons, "local": True}


@router.get("/{page_id}/align-words")
def alignment_status(page_id: str) -> dict:
    with _local_lock:
        local = dict(_local_state.get(page_id) or {})
    if local:
        return local
    return ai_queue.align_progress_from_queue(pages._client(), page_id) or {"status": "idle"}
