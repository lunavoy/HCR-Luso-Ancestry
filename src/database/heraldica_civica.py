"""Leitura das fichas de autarquia do Heráldica Cívica (heraldicacivica.com).

Extrai a ordenação heráldica (texto oficial publicado em Diário da República),
o orago, a área e os endereços das imagens do brasão e da bandeira. As imagens
não são copiadas: a aplicação referencia a origem e dá o crédito.
"""
from __future__ import annotations

import html
import re
from dataclasses import dataclass, field
from datetime import date
from urllib.parse import urljoin, urlparse

import httpx

HOSTS = {"www.heraldicacivica.com", "heraldicacivica.com"}
BASE_URL = "https://www.heraldicacivica.com/"
_PAGE_RE = re.compile(r"/([a-z0-9_-]+\.html)$", re.I)
_HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; HeraldryImport/1.0)"}
# Placeholder usado pelo site quando a freguesia não tem símbolos legalizados.
_UNKNOWN_IMAGES = {"pt-unk.gif", "unk.gif"}


class HeraldicaError(RuntimeError):
    """Endereço inválido, página indisponível ou sem a estrutura esperada."""


@dataclass(frozen=True)
class Heraldry:
    source_url: str
    source_name: str
    kind: str = "freguesia"
    orago: str = ""
    seat: str = ""
    area_km2: float | None = None
    arms_image_url: str | None = None
    arms_blazon: str = ""
    flag_image_url: str | None = None
    flag_blazon: str = ""
    opinion_date: date | None = None
    assembly_date: date | None = None
    publication: str = ""
    publication_date: date | None = None
    dgal_registry: str = ""
    creation_act: str = ""
    merged_from: list[str] = field(default_factory=list)

    @property
    def has_official_arms(self) -> bool:
        return bool(self.arms_image_url and self.arms_blazon)


def page_url(url: str) -> str:
    """Normaliza o link de uma ficha (aceita #gsc.tab=0 e http)."""
    parsed = urlparse(url.strip())
    if parsed.scheme not in {"http", "https"} or (parsed.hostname or "").lower() not in HOSTS:
        raise HeraldicaError("Use um link do Heráldica Cívica, ex.: https://www.heraldicacivica.com/vlp-svalha.html")
    match = _PAGE_RE.search(parsed.path)
    if not match:
        raise HeraldicaError("O link deve apontar para a página de uma autarquia (…/xxx-nome.html).")
    return urljoin(BASE_URL, match.group(1).lower())


def _text(fragment: str) -> str:
    fragment = re.sub(r"<br\s*/?>", "\n", fragment, flags=re.I)
    fragment = re.sub(r"<[^>]+>", " ", fragment)
    return re.sub(r"[ \t\r\f\v]+", " ", html.unescape(fragment)).replace(" ", " ").strip()


def _date(value: str | None) -> date | None:
    if not value:
        return None
    day, month, year = (int(part) for part in value.split("/"))
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _clean(value: str) -> str:
    return re.sub(r"\s+", " ", value).strip(" .-–•")


def parse(page: str, source_url: str) -> Heraldry:
    name_match = re.search(r'class="sitename"[^>]*>([^<]+)<', page)
    start = page.find('id="content"')
    end = page.find("bnr-back", start)
    if not name_match or start < 0:
        raise HeraldicaError("A página não tem a estrutura de uma ficha de autarquia.")
    body = page[start:end if end > 0 else len(page)]
    text = _text(body)
    flat = re.sub(r"\s+", " ", text)
    # Fichas de município listam as freguesias do concelho; as de freguesia têm orago.
    municipio = bool(re.search(r"Freguesias\s*-\s*Civil parishes", flat, re.I))
    source_name = _clean(html.unescape(name_match.group(1)))
    if municipio:
        source_name = source_name.split(" - ")[0]
        source_name = re.sub(r"^Munic[íi]pio d[aeo]\s+", "", source_name, flags=re.I)

    def find(pattern: str) -> str:
        match = re.search(pattern, flat, re.I)
        return _clean(match.group(1)) if match else ""

    area = find(r"Área\s*-\s*([\d.,]+)\s*Km")
    arms = find(r"Armas\s*-\s*(.+?)(?=\s+Bandeira\s*-|\s+Bandeira \(|$)")
    flag = find(r"Bandeira\s*-\s*(.+?)(?=\s+Bandeira \(|\s+Estandarte|$)")
    unknown = "desconhecidos ou ainda não se encontram legalizados" in flat
    images = re.findall(r'src="(images/(armas|bandeiras)/([^"]+))"', body, re.I)
    arms_image = next((urljoin(BASE_URL, path) for path, kind, name in images
                       if kind.lower() == "armas" and name.lower() not in _UNKNOWN_IMAGES), None)
    flag_image = next((urljoin(BASE_URL, path) for path, kind, name in images
                       if kind.lower() == "bandeiras" and name.lower() not in _UNKNOWN_IMAGES), None)
    publication = find(r"(publicad[ao] no Di[áa]rio (?:da Rep[úu]blica|do Governo).*?\d{2}/\d{2}/\d{4})")
    merged = None if municipio else re.search(r"agregou as antigas freguesias de\s*(.+?)(?=\s+Ordenação|$)", flat, re.I)
    return Heraldry(
        source_url=source_url,
        source_name=source_name,
        kind="concelho" if municipio else "freguesia",
        orago=find(r"Orago\s*-\s*(.+?)(?=\s+Área\s*-|\s+Sede\s*-|\s+Ordenação|$)"),
        seat=find(r"Sede\s*-\s*(.+?)(?=\s+Área\s*-|\s+Orago\s*-|\s+Freguesia criada|$)"),
        area_km2=float(area.replace(",", ".")) if area else None,
        arms_image_url=None if unknown else arms_image,
        arms_blazon="" if unknown else arms[:4000],
        flag_image_url=None if unknown else flag_image,
        flag_blazon="" if unknown else flag[:2000],
        opinion_date=_date(find(r"parecer da Comissão de Heráldica[^/]*?(\d{2}/\d{2}/\d{4})")),
        assembly_date=_date(find(r"Assembleia (?:de Freguesia|Municipal), em (\d{2}/\d{2}/\d{4})")),
        publication=publication,
        publication_date=_date(find(r"publicad[ao] no Di[áa]rio (?:da Rep[úu]blica|do Governo)[^/]*?(\d{2}/\d{2}/\d{4})")),
        dgal_registry=find(r"Autarquias Locais, com o n\.º\s*([\w/.-]+)"),
        creation_act=find(r"(?:Freguesia criada|Cria[çc][ãa]o d[oa] (?:concelho|munic[íi]pio))[^.;]*?pela\s*(.+?\d{2}/\d{2}/\d{4})"),
        merged_from=[_clean(item) for item in re.split(r"\s*•\s*", merged.group(1)) if _clean(item)] if merged else [],
    )


def fetch(url: str) -> Heraldry:
    normalized = page_url(url)
    try:
        response = httpx.get(normalized, headers=_HEADERS, timeout=20.0, follow_redirects=False)
    except httpx.HTTPError as exc:
        raise HeraldicaError(f"Não foi possível contactar o Heráldica Cívica: {exc}") from exc
    if response.status_code != 200:
        raise HeraldicaError(f"O Heráldica Cívica respondeu {response.status_code} para esta página.")
    response.encoding = response.encoding or "utf-8"
    return parse(response.text, normalized)
