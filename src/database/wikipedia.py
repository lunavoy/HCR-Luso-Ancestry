"""Resumo de um artigo da Wikipédia (API REST pública), com revisão e licença."""
from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import quote, unquote, urlparse

import httpx

_LANGS = {"pt", "en"}
# A Wikimedia exige User-Agent identificável com um endereço de contacto/projeto.
_HEADERS = {"User-Agent": "LusoAncestry/1.0 (https://lusoancestry.vercel.app; reference import)",
            "Accept": "application/json"}
LICENSE = "CC BY-SA 4.0"


class WikipediaError(RuntimeError):
    """Link inválido ou artigo indisponível."""


@dataclass(frozen=True)
class WikipediaSummary:
    url: str
    title: str
    extract: str
    revision_id: int | None
    language: str
    license: str = LICENSE


def article(url: str) -> tuple[str, str]:
    """Devolve (idioma, título) de um link https://pt.wikipedia.org/wiki/<Título>."""
    parsed = urlparse(url.strip())
    host = (parsed.hostname or "").lower()
    match = re.fullmatch(r"(pt|en)(?:\.m)?\.wikipedia\.org", host)
    if parsed.scheme not in {"http", "https"} or not match or not parsed.path.startswith("/wiki/"):
        raise WikipediaError("Use um link de artigo, ex.: https://pt.wikipedia.org/wiki/Santa_Valha")
    title = unquote(parsed.path[len("/wiki/"):]).strip()
    if not title or ":" in title.split("/")[0] and title.split(":")[0] in {"Ficheiro", "File", "Categoria", "Category", "Especial", "Special"}:
        raise WikipediaError("O link deve apontar para um artigo, não para ficheiros ou categorias.")
    return match.group(1), title


def fetch(url: str) -> WikipediaSummary:
    language, title = article(url)
    endpoint = f"https://{language}.wikipedia.org/api/rest_v1/page/summary/{quote(title.replace(' ', '_'), safe='')}"
    try:
        response = httpx.get(endpoint, headers=_HEADERS, timeout=20.0, follow_redirects=True)
    except httpx.HTTPError as exc:
        raise WikipediaError(f"Não foi possível contactar a Wikipédia: {exc}") from exc
    if response.status_code == 404:
        raise WikipediaError("Artigo não encontrado na Wikipédia.")
    if response.status_code != 200:
        raise WikipediaError(f"A Wikipédia respondeu {response.status_code}.")
    data = response.json()
    if data.get("type") == "disambiguation":
        raise WikipediaError("Este link é uma página de desambiguação. Escolha o artigo da freguesia.")
    page = ((data.get("content_urls") or {}).get("desktop") or {}).get("page") or url
    revision = data.get("revision")
    return WikipediaSummary(
        url=page, title=str(data.get("title") or title), extract=str(data.get("extract") or "")[:6000],
        revision_id=int(revision) if str(revision or "").isdigit() else None, language=language,
    )
