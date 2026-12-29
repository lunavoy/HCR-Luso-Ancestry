"""Cliente mínimo do portal DIGITARQ (DGLAB) — metadados e referências de imagem.

Não transfere bytes de imagem: devolve apenas URLs de disseminação/thumb que o
browser pode carregar diretamente (CORS '*' confirmado em 17/11/2026).

Endpoints usados (públicos, sem auth):
  GET /api/docs/details/<id>                     metadados do documento
  GET /api/docs/details/<id>?down=-1&childrens=<id>&fromIndex=&max=  filhos
  GET /rdigital/<docId>?fromIndex=&max=           lista de imagens do livro
  GET /rdigital/thumb?fileId=                    miniatura
  GET /rdigital/dissemination?fileId=             imagem completa
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlparse

import httpx

BASE_URL = "https://digitarq.arquivos.pt"
_DOC_ID_RE = re.compile(r"[0-9a-fA-F]{32}")
# O portal é Next.js com rotas localizadas: /pt|/en + documentDetails,
# documentMigrated, hierarchyTree ou fileViewer. Links copiados do browser
# trazem frequentemente o prefixo de idioma. fileViewer recebe o docId na
# rota; selectedFile na query identifica apenas a imagem atualmente aberta.
_DOC_PATH_RE = re.compile(
    r"/(?:(?:pt|en)/)?(?:documentDetails|documentMigrated|hierarchyTree|fileViewer)/"
    r"([0-9a-fA-F]{32})/?")
_TIMEOUT = httpx.Timeout(30.0)
_HEADERS = {"User-Agent": "htr-genealogia/1.0 (importacao documental)"}


class DigitArqError(ValueError):
    pass


def doc_id_from_url(url: str) -> str:
    """Aceita id interno ou link DIGITARQ que contenha o docId."""
    value = url.strip()
    if _DOC_ID_RE.fullmatch(value):
        return value.lower()
    parsed = urlparse(value)
    host = (parsed.hostname or "").lower()
    match = (_DOC_PATH_RE.fullmatch(parsed.path)
             if parsed.scheme in {"http", "https"}
             and host in {"digitarq.arquivos.pt", "www.digitarq.arquivos.pt"}
             else None)
    if not match:
        raise DigitArqError(
            "URL DIGITARQ não reconhecida. Use um link do tipo "
            "https://digitarq.arquivos.pt/documentDetails/<id> ou "
            "https://digitarq.arquivos.pt/fileViewer/<docId>")
    return match.group(1).lower()


def _get(path: str, params: dict | None = None) -> Any:
    try:
        response = httpx.get(f"{BASE_URL}{path}", params=params,
                             headers=_HEADERS, timeout=_TIMEOUT,
                             follow_redirects=True)
    except httpx.HTTPError as exc:
        raise DigitArqError(f"Falha ao contactar o DIGITARQ: {exc}") from exc
    if response.status_code == 404:
        raise DigitArqError("Documento não encontrado no DIGITARQ.")
    if response.status_code != 200:
        raise DigitArqError(f"DIGITARQ respondeu HTTP {response.status_code}.")
    try:
        return response.json()
    except ValueError as exc:
        raise DigitArqError("DIGITARQ devolveu uma resposta inválida.") from exc


def _text(value: Any) -> str:
    """Normaliza campos DIGITARQ ({value: ...} ou texto simples)."""
    if isinstance(value, dict):
        return str(value.get("value") or "")
    if isinstance(value, list):
        return " / ".join(filter(None, (_text(v) for v in value)))
    return str(value or "")


def _date(value: Any) -> str | None:
    raw = _text(value)
    match = re.match(r"(\d{4})-(\d{2})-(\d{2})", raw)
    return match.group(0) if match else None


@dataclass(frozen=True)
class DigitArqPage:
    file_id: str
    filename: str
    frame_label: str          # 'm0001'
    page_number: int
    source_url: str           # dissemination (imagem completa)
    thumbnail_url: str


@dataclass(frozen=True)
class DigitArqDocument:
    doc_id: str
    reference_code: str       # 'PT/ADVRL/PRQ/PVLP25/001/045'
    title: str
    description_level: str    # 'F','SR','D'…
    date_initial: str | None
    date_final: str | None
    holder: str               # entidade detentora
    parent_id: str | None
    parent_title: str
    parent_reference: str
    has_images: bool
    conservation_state: str
    url: str
    pages: tuple[DigitArqPage, ...] = field(default=())
    metadata: dict = field(default_factory=dict)


def _frame_order(filename: str) -> tuple[str, int]:
    match = re.search(r"_m(\d+)\.", filename)
    if not match:
        return "", 0
    digits = match.group(1)
    return f"m{digits}", int(digits)


def fetch_document(doc_id: str, with_pages: bool = True) -> DigitArqDocument:
    """Metadados de um documento + lista de imagens (sem baixar imagens)."""
    data = _get(f"/api/docs/details/{doc_id}")
    if not isinstance(data, dict) or "value" not in data:
        raise DigitArqError("Resposta do DIGITARQ sem dados do documento.")

    parent = data.get("parent") or {}
    pages: list[DigitArqPage] = []
    if with_pages and data.get("hasImages"):
        offset = 0
        while True:
            batch = _get(f"/rdigital/{doc_id}",
                         {"fromIndex": offset, "max": 100, "type": "IMAGE"})
            results = batch.get("results") or []
            for item in results:
                file_id = str(item.get("id") or "")
                filename = str(item.get("name") or "")
                label, number = _frame_order(filename)
                pages.append(DigitArqPage(
                    file_id=file_id, filename=filename,
                    frame_label=label, page_number=number or len(pages) + 1,
                    source_url=f"{BASE_URL}/rdigital/dissemination?fileId={file_id}",
                    # /rdigital/thumb exige APENAS fileId — com docId devolve
                    # sempre o mesmo placeholder de ~3 KB para qualquer página.
                    thumbnail_url=(f"{BASE_URL}/rdigital/thumb?fileId={file_id}"
                                   if file_id else ""),
                ))
            total = int(batch.get("total") or 0)
            offset += len(results)
            if not results or offset >= total:
                break
        pages.sort(key=lambda p: p.page_number)

    return DigitArqDocument(
        doc_id=doc_id,
        reference_code=_text(data.get("referenceCode")) or _text(data.get("value")),
        title=_text(data.get("titles")) or _text(data.get("value")),
        description_level=_text(data.get("descriptionLevel")),
        date_initial=_date(data.get("dateInitial")),
        date_final=_date(data.get("dateFinal")),
        holder=_text(data.get("holder")),
        parent_id=str((parent or {}).get("id") or "") or None,
        parent_title=_text((parent or {}).get("titles")) or _text(parent.get("value")),
        parent_reference=_text((parent or {}).get("referenceCode")),
        has_images=bool(data.get("hasImages")),
        conservation_state=_text(data.get("conservationState")),
        url=f"{BASE_URL}/documentDetails/{doc_id}",
        pages=tuple(pages),
        metadata={k: data.get(k) for k in
                  ("description", "history", "fundsGroup", "languages",
                   "reproductionRestrictions", "legalStatusDoc")},
    )


def resolve(url_or_id: str, with_pages: bool = True) -> DigitArqDocument:
    """Ponto de entrada: URL do portal ou id interno → documento normalizado."""
    doc_id = doc_id_from_url(url_or_id)
    return fetch_document(doc_id, with_pages=with_pages)


def series_record_type(series_code: str) -> str | None:
    """Mapeia o código da série paroquial para o record_type interno.

    Tabela observada (PVLP20/PVLP25): 001 batismos, 002 casamentos,
    003 óbitos. Demais séries ficam None até curadoria.
    """
    return {"001": "baptism", "002": "marriage", "003": "death"}.get(series_code)


def parse_reference_code(code: str) -> dict[str, str]:
    """'PT/ADVRL/PRQ/PVLP25/001/045' → segmentos do código arquivístico."""
    parts = [p for p in re.split(r"[/\-]", code.strip()) if p]
    out = {"country": "", "archive": "", "group": "", "fund": "",
           "series": "", "unit": "", "frame": ""}
    if parts:
        out["country"] = parts[0].upper()
    if len(parts) > 1:
        out["archive"] = parts[1].upper()
    if len(parts) > 2:
        out["group"] = parts[2].upper()
    if len(parts) > 3:
        out["fund"] = parts[3].upper()
    if len(parts) > 4:
        out["series"] = parts[4]
    if len(parts) > 5:
        unit = re.fullmatch(r"([^_]+)(?:_(m\d+)\.[A-Za-z0-9]+)?", parts[5])
        out["unit"] = unit.group(1) if unit else parts[5]
        out["frame"] = (unit.group(2) or "") if unit else ""
    return out
