"""Cliente público do Archeevo (AUC): descrições e objetos digitais.

O cliente devolve identificadores e URLs públicos, nunca descarrega os bytes
das imagens. A validação de host/path é intencional para não transformar o
resolver numa ponte para URLs arbitrárias.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, urlparse

import httpx

BASE_URL = "https://pesquisa.auc.uc.pt"
_ID_RE = re.compile(r"[1-9][0-9]{0,11}")
_TIMEOUT = httpx.Timeout(30.0)
_HEADERS = {"User-Agent": "htr-genealogia/1.0 (importacao documental)"}


class ArcheevoError(ValueError):
    pass


def description_id_from_url(url: str) -> int:
    value = url.strip()
    if _ID_RE.fullmatch(value):
        return int(value)
    parsed = urlparse(value)
    match = re.fullmatch(r"/viewer/descriptions/([1-9][0-9]{0,11})/?", parsed.path)
    if (parsed.scheme != "https" or parsed.hostname != "pesquisa.auc.uc.pt"
            or parsed.port not in (None, 443) or not match):
        raise ArcheevoError(
            "URL Archeevo não reconhecida. Use https://pesquisa.auc.uc.pt/"
            "viewer/descriptions/<id>."
        )
    return int(match.group(1))


def _get_json(path: str) -> Any:
    try:
        response = httpx.get(f"{BASE_URL}/api{path}", headers=_HEADERS,
                             timeout=_TIMEOUT, follow_redirects=False)
    except httpx.HTTPError as exc:
        raise ArcheevoError(f"Falha ao contactar o Archeevo: {exc}") from exc
    if response.status_code == 404:
        raise ArcheevoError("Descrição não encontrada no Archeevo.")
    if response.status_code != 200:
        raise ArcheevoError(f"Archeevo respondeu HTTP {response.status_code}.")
    try:
        return response.json()
    except ValueError as exc:
        raise ArcheevoError("Archeevo devolveu uma resposta inválida.") from exc


def _date(value: Any) -> str | None:
    if not value:
        return None
    match = re.match(r"^(\d{4})(?:-(\d{2})-(\d{2}))?", str(value))
    if not match:
        return None
    year, month, day = match.groups()
    # AUC publica frequentemente datas parciais como 1911-00-00.
    return year if month == "00" or day == "00" else f"{year}-{month}-{day}"


def _reference(description: dict) -> str:
    value = str(description.get("CompleteUnitId") or "").strip().replace("-", "/")
    parts = [part for part in value.split("/") if part]
    if len(parts) < 3 or parts[0] != "PT":
        raise ArcheevoError("A descrição não possui um código de referência PT/AUC completo.")
    return "/".join(parts)


def _frame_order(filename: str, fallback: int) -> tuple[str, int]:
    match = re.search(r"_(\d+)(?:\.[^.]+)?$", filename)
    number = int(match.group(1)) if match else fallback
    return f"m{number:04d}", number


@dataclass(frozen=True)
class ArcheevoPage:
    file_id: str
    filename: str
    frame_label: str
    page_number: int
    source_url: str
    thumbnail_url: str


@dataclass(frozen=True)
class ArcheevoDocument:
    doc_id: str
    reference_code: str
    title: str
    description_level: str
    date_initial: str | None
    date_final: str | None
    holder: str
    parent_id: str | None
    parent_title: str
    parent_reference: str
    has_images: bool
    conservation_state: str
    url: str
    pages: tuple[ArcheevoPage, ...]
    metadata: dict
    ancestors: tuple[dict, ...]


def fetch_document(doc_id: int | str, with_pages: bool = True) -> ArcheevoDocument:
    identifier = str(doc_id)
    if not _ID_RE.fullmatch(identifier):
        raise ArcheevoError("Identificador inválido para uma descrição Archeevo.")
    record = _get_json(f"/descriptions/{identifier}")
    reference = _reference(record)
    ancestors: list[dict] = []
    parent_id = record.get("Parent")
    seen = {identifier}
    for _ in range(8):
        if not parent_id or str(parent_id) in seen:
            break
        seen.add(str(parent_id))
        parent = _get_json(f"/descriptions/{int(parent_id)}")
        ancestors.append(parent)
        parent_id = parent.get("Parent")

    pages: list[ArcheevoPage] = []
    if with_pages and record.get("HasPublishedFiles"):
        digital = _get_json(f"/descriptions/{identifier}/digitalobjects")
        for representation in digital if isinstance(digital, list) else []:
            for file in representation.get("Files", []):
                if not file.get("Published", True) or not file.get("ID"):
                    continue
                file_id = str(file["ID"])
                name = str(file.get("Name") or f"{identifier}_{len(pages)+1:05d}")
                dissemination = str(file.get("DisseminationURL") or "")
                thumbnail = str(file.get("ThumbnailURL") or "")
                if not dissemination.startswith("vault://DISSEMINATION/"):
                    continue
                if not thumbnail.startswith("vault://THUMB/"):
                    thumbnail = ""
                label, number = _frame_order(name, len(pages) + 1)
                pages.append(ArcheevoPage(
                    file_id=file_id,
                    filename=name,
                    frame_label=label,
                    page_number=number,
                    source_url=(f"{BASE_URL}/api/storage/storageobject?objectId="
                                f"{quote(dissemination, safe='')}"),
                    thumbnail_url=(f"{BASE_URL}/api/storage/storageobject?objectId="
                                   f"{quote(thumbnail, safe='')}") if thumbnail else "",
                ))
        pages.sort(key=lambda page: (page.page_number, page.file_id))
        # Nomes repetidos/ordem duplicada não podem originar páginas ambíguas.
        if len({page.page_number for page in pages}) != len(pages):
            raise ArcheevoError("Archeevo devolveu uma ordem de imagens ambígua.")

    parent = ancestors[0] if ancestors else {}
    return ArcheevoDocument(
        doc_id=identifier,
        reference_code=reference,
        title=str(record.get("UnitTitle") or ""),
        description_level=str(record.get("DescriptionLevel") or ""),
        date_initial=_date(record.get("UnitDateInitial")),
        date_final=_date(record.get("UnitDateFinal")),
        holder=str(record.get("Repository") or ""),
        parent_id=str(record.get("Parent")) if record.get("Parent") else None,
        parent_title=str(parent.get("UnitTitle") or ""),
        parent_reference=str(parent.get("CompleteUnitId") or ""),
        has_images=bool(record.get("HasPublishedFiles")),
        conservation_state="",
        url=f"{BASE_URL}/viewer/descriptions/{identifier}",
        pages=tuple(pages),
        metadata=record,
        ancestors=tuple(ancestors),
    )
