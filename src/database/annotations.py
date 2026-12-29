"""Conversão entre PAGE XML e o modelo de ontologia
(regions → lines → words + line_transcriptions; records/record_parts).

Os ids são determinísticos (uuid5 de image_id + id do elemento no XML),
então reimportar o mesmo PAGE XML não duplica nada (regra I8).
"""
from __future__ import annotations

import unicodedata
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path, PureWindowsPath
from typing import Any, Iterable

import cv2
import numpy as np

from segmentation.tokens import kind_of, tokenize

Point = list[int]
PAGE_NS = "http://schema.primaresearch.org/PAGE/gts/pagecontent/2019-07-15"

LINE_TYPES = {"DefaultLine", "HeadingLine", "InterlinearLine",
              "SignatureLine", "DropCapitalLine"}
_LINE_TYPE_ALIASES = {"default": "DefaultLine", "text": "DefaultLine"}


def _line_type(custom: str | None) -> str:
    value = _custom_type(custom) or "DefaultLine"
    value = _LINE_TYPE_ALIASES.get(value.lower(), value)
    return value if value in LINE_TYPES else "DefaultLine"

ORIGINS = ("auto_segmentation", "auto_word_split", "auto_htr",
           "auto_suggestion", "human")


def element_id(image_id: str, kind: str, source_id: str) -> str:
    return str(uuid.uuid5(uuid.UUID(str(image_id)), f"{kind}:{source_id}"))


def _points(element: ET.Element | None) -> list[Point]:
    value = element.get("points") if element is not None else None
    if not value:
        return []
    return [[int(round(float(x))), int(round(float(y)))]
            for pair in value.split() for x, y in [pair.split(",", 1)]]


def clean_polygon(points: Iterable[Point], eps: float = 1.5) -> list[Point]:
    values = [list(point) for point in points]
    result = [point for index, point in enumerate(values)
              if index == 0 or point != values[index - 1]]
    if len(result) > 1 and result[0] == result[-1]:
        result.pop()
    if len(result) >= 4:
        approximation = cv2.approxPolyDP(
            np.asarray(result, dtype=np.int32).reshape(-1, 1, 2), eps, True)
        if len(approximation) >= 3 and cv2.contourArea(approximation) > 0:
            result = [[int(value) for value in point[0]] for point in approximation]
    return result


def _has_polygon_area(points: list[Point]) -> bool:
    return len(points) >= 3 and cv2.contourArea(np.asarray(points, dtype=np.int32)) > 0


def nfc(text: str | None) -> str | None:
    """Forma composta («ç», não «c» + cedilha), como o texto digitado pelas pessoas.

    Alguns modelos (McCATMuS «nfd», PP-OCRv6) devolvem texto decomposto; sem
    normalizar, sugestão e correção diferem mesmo quando se leem iguais."""
    return unicodedata.normalize("NFC", text) if text else text


def _equiv(element: ET.Element) -> tuple[str | None, float | None]:
    """Texto e confiança do TextEquiv direto do elemento (linha ou palavra)."""
    for child in element:
        if child.tag.endswith("TextEquiv"):
            unicode_ = next((item for item in child
                             if item.tag.endswith("Unicode")), None)
            if unicode_ is not None:
                try:
                    confidence = (float(child.get("conf"))
                                  if child.get("conf") is not None else None)
                except ValueError:
                    confidence = None
                return unicode_.text or "", confidence
    return None, None


def _custom_type(custom: str | None) -> str | None:
    if custom and "{type:" in custom:
        return custom.split("{type:", 1)[1].split(";", 1)[0].strip() or None
    return None


def _bbox(polygon: list[Point]) -> tuple[int, int, int, int]:
    xs = [x for x, _ in polygon]
    ys = [y for _, y in polygon]
    return min(xs), min(ys), max(xs), max(ys)


def _glyphs(word: ET.Element) -> list[tuple[str, list[Point]]]:
    """Caracteres do Kraken (`Glyph`) com o contorno de cada um."""
    glyphs = []
    for glyph in word.findall("{*}Glyph"):
        text, _conf = _equiv(glyph)
        glyphs.append((text or "", _points(glyph.find("{*}Coords"))))
    return glyphs


def _hull(points: list[Point]) -> list[Point]:
    hull = cv2.convexHull(np.asarray(points, dtype=np.int32).reshape(-1, 1, 2))
    return [[int(x), int(y)] for x, y in hull.reshape(-1, 2)]


def word_units(word: ET.Element, polygon: list[Point]) -> list[dict[str, Any]]:
    """Separa a palavra do Kraken em palavras, números e sinais.

    O Kraken corta o texto lido só nos espaços: «Maria,» vem numa caixa.
    Quando há um contorno por caractere (`Glyph`), cada unidade recebe a
    união dos seus caracteres; sem isso, a palavra fica inteira e só recebe
    o tipo (`token_kind`).
    """
    text, _conf = _equiv(word)
    if text is None:
        return [{"text": None, "polygon": polygon, "token_kind": "word"}]
    units = tokenize(text)
    glyphs = _glyphs(word)
    aligned = len(glyphs) == len(text) and all(len(points) >= 3 for _, points in glyphs)
    if len(units) <= 1 or not aligned:
        return [{"text": nfc(text), "polygon": polygon, "token_kind": kind_of(text)}]
    result = []
    for unit in units:
        points = [p for _, pts in glyphs[unit.start:unit.end] for p in pts]
        outline = clean_polygon(_hull(points)) if len(points) >= 3 else []
        if not _has_polygon_area(outline):
            # Sem contorno próprio para uma das partes, preserva a unidade
            # original do Kraken, inclusive o texto e o polígono.
            return [{"text": nfc(text), "polygon": polygon, "token_kind": kind_of(text)}]
        result.append({"text": nfc(unit.text), "polygon": outline, "token_kind": unit.kind})
    return result


def pagexml_to_rows(xml_path: Path, image_id: str,
                    *, model_name: str = "kraken", id_prefix: str = "") -> dict[str, Any]:
    """PAGE XML do Kraken → regions/lines/words/line_transcriptions.

    Áreas do Kraken entram como regions `unclassified` com
    `suggested_type = 'MainZone'`. Uma sugestão física não confirma main_text
    nem cria unidade documental. Classificação, associação explícita e
    validação de composição são etapas distintas (docs/human/algorithms/segmentacao-semantica.md).

    `id_prefix` distingue os ids de fonte quando várias imagens (recortes de
    uma mesma página) são segmentadas na mesma execução do Kraken.
    """
    root = ET.parse(xml_path).getroot()
    page = root.find(".//{*}Page")
    if page is None:
        raise ValueError(f"PAGE XML sem elemento Page: {xml_path}")
    try:
        width, height = int(page.get("imageWidth")), int(page.get("imageHeight"))
    except (TypeError, ValueError) as exc:
        raise ValueError("PAGE XML sem imageWidth/imageHeight válidos.") from exc

    regions: list[dict[str, Any]] = []
    lines: list[dict[str, Any]] = []
    words: list[dict[str, Any]] = []
    transcriptions: list[dict[str, Any]] = []
    skipped: list[str] = []

    def region_row(source_id: str, polygon: list[Point], order: int) -> str:
        region_id = element_id(image_id, "region", source_id)
        regions.append({
            "id": region_id, "region_type": "unclassified",
            "suggested_type": "MainZone", "polygon": polygon,
            "original_polygon": [p[:] for p in polygon],
            "reading_order": order, "source_xml_id": source_id,
            "origin": "auto_segmentation",
        })
        return region_id

    def line_row(element: ET.Element, region_id: str, order: int,
                 fallback: str) -> str | None:
        source_id = id_prefix + element.get("id") if element.get("id") else fallback
        polygon = clean_polygon(_points(element.find("{*}Coords")))
        if len(polygon) < 3:
            skipped.append(source_id)
            return None
        baseline = clean_polygon(_points(element.find("{*}Baseline")))
        if not baseline:
            skipped.append(source_id)
            return None
        text, confidence = _equiv(element)
        text = nfc(text)
        line_id = element_id(image_id, "line", source_id)
        lines.append({
            "id": line_id, "region_id": region_id,
            "line_type": _line_type(element.get("custom")),
            "polygon": polygon, "baseline": baseline,
            "original_polygon": [p[:] for p in polygon],
            "original_baseline": [p[:] for p in baseline],
            "reading_order": order, "source_xml_id": source_id,
            "origin": "auto_segmentation",
        })
        if text is not None:
            transcriptions.append({
                "line_id": line_id, "text": text, "source": "htr",
                "model_name": model_name, "confidence": confidence,
                "is_current": True, "is_verified": False,
            })
        return line_id

    def add_words(line: ET.Element, line_id: str) -> None:
        seq = 0
        for word_index, word in enumerate(line.findall("{*}Word")):
            word_source = id_prefix + (word.get("id") or f"{line.get('id')}-word-{word_index}")
            wpoly = clean_polygon(_points(word.find("{*}Coords")))
            if not _has_polygon_area(wpoly):
                skipped.append(word_source)
                continue
            units = word_units(word, wpoly)
            for unit_index, unit in enumerate(units):
                # Espaços entre palavras não são unidades de texto.
                if unit["text"] is not None and not unit["text"].strip():
                    continue
                seq += 1
                source = word_source if len(units) == 1 else f"{word_source}:{unit_index}"
                words.append({
                    "id": element_id(image_id, "word", source),
                    "line_id": line_id, "seq": seq,
                    "polygon": unit["polygon"], "token_kind": unit["token_kind"],
                    "text": unit["text"],
                    "origin": "auto_segmentation",
                })

    orphan_zone = element_id(image_id, "region", "__orphans__")
    orphan_used = False

    for region_index, region in enumerate(page.findall("{*}TextRegion")):
        region_source = id_prefix + (region.get("id") or f"region-{region_index}")
        region_polygon = clean_polygon(_points(region.find("{*}Coords")))
        region_id = region_row(region_source, region_polygon or [[0, 0], [width, 0], [width, height], [0, height]], region_index + 1)
        for line_index, line in enumerate(region.findall("{*}TextLine")):
            line_id = line_row(line, region_id, line_index + 1,
                               f"{region_source}-line-{line_index}")
            if line_id:
                add_words(line, line_id)

    for line_index, line in enumerate(page.findall("{*}TextLine")):
        if orphan_used is False:
            orphan_zone = region_row("__orphans__",
                                   [[0, 0], [width, 0], [width, height], [0, height]],
                                   10_000)
            orphan_used = True
        line_id = line_row(line, orphan_zone, line_index + 1, f"{id_prefix}orphan-line-{line_index}")
        if line_id:
            add_words(line, line_id)

    filename = page.get("imageFilename")
    return {
        "image_filename": PureWindowsPath(filename).name if filename else None,
        "image_width": width, "image_height": height,
        "regions": regions, "lines": lines, "words": words,
        "transcriptions": transcriptions, "skipped": skipped,
    }


def translate_rows(parsed: dict[str, Any], dx: int, dy: int) -> dict[str, Any]:
    """Desloca todas as geometrias quando a segmentação rodou num recorte."""
    if not dx and not dy:
        return parsed

    def shift(points: list[Point] | None) -> list[Point] | None:
        return [[x + dx, y + dy] for x, y in points] if points else points

    for collection in ("regions", "lines", "words"):
        for row in parsed[collection]:
            row["polygon"] = shift(row.get("polygon"))
            if "baseline" in row:
                row["baseline"] = shift(row.get("baseline"))
            for key in ("original_polygon", "original_baseline"):
                if row.get(key):
                    row[key] = shift(row[key])
    return parsed


def draft_records(lines: list[dict[str, Any]], image_id: str, *,
                  record_type: str = "other", gap_factor: float = 1.8,
                  pad: int = 8) -> list[dict[str, Any]]:
    """Compatibilidade: geometria isolada não produz unidades documentais.

    Use detecção física para segmentar e associação explícita para criar
    registros. Espaços verticais não comprovam limites entre assentos.
    """
    return []


def rows_to_pagexml(regions: list[dict[str, Any]], lines: list[dict[str, Any]],
                    words: list[dict[str, Any]],
                    transcriptions: dict[str, dict[str, Any]], *,
                    image_filename: str, width: int, height: int,
                    include_words: bool = True) -> str:
    """Exporta regions/lines/words/transcrições atuais para PAGE XML."""
    ET.register_namespace("", PAGE_NS)
    q = lambda tag: f"{{{PAGE_NS}}}{tag}"
    root = ET.Element(q("PcGts"))
    page = ET.SubElement(root, q("Page"), {
        "imageFilename": image_filename, "imageWidth": str(width),
        "imageHeight": str(height),
    })

    def points(values: list[Point]) -> str:
        return " ".join(f"{x},{y}" for x, y in values)

    def put_line(parent: ET.Element, row: dict[str, Any]) -> None:
        attrs = {"id": row.get("source_xml_id") or row["id"]}
        if row.get("line_type") and row["line_type"] != "DefaultLine":
            attrs["custom"] = f"type {{type:{row['line_type']};}}"
        line = ET.SubElement(parent, q("TextLine"), attrs)
        ET.SubElement(line, q("Coords"), {"points": points(row["polygon"])})
        ET.SubElement(line, q("Baseline"), {"points": points(row["baseline"])})
        transcription = transcriptions.get(row["id"])
        if transcription and transcription.get("text"):
            equiv = ET.SubElement(line, q("TextEquiv"))
            if transcription.get("confidence") is not None:
                equiv.set("conf", f"{float(transcription['confidence']):.4f}")
            unicode_ = ET.SubElement(equiv, q("Unicode"))
            unicode_.text = transcription["text"]
        if include_words:
            for word in words_by_line.get(row["id"], []):
                if word.get("text"):
                    w = ET.SubElement(line, q("Word"), {"id": word["id"]})
                    ET.SubElement(w, q("Coords"), {"points": points(word["polygon"])})
                    wequiv = ET.SubElement(w, q("TextEquiv"))
                    wunicode = ET.SubElement(wequiv, q("Unicode"))
                    wunicode.text = word["text"]

    words_by_line: dict[str, list[dict[str, Any]]] = {}
    for word in words:
        words_by_line.setdefault(word.get("line_id"), []).append(word)

    lines_by_zone: dict[str, list[dict[str, Any]]] = {}
    for line in lines:
        lines_by_zone.setdefault(line.get("region_id"), []).append(line)

    for line in lines:
        if not line.get("baseline"):
            raise ValueError(f"Linha sem baseline não pode ser exportada: {line.get('id')}")

    for region in sorted(regions, key=lambda z: z.get("reading_order") or 0):
        attrs = {"id": region.get("source_xml_id") or region["id"]}
        if region.get("region_type") and region["region_type"] != "unclassified":
            attrs["custom"] = f"type {{type:{region['region_type']};}}"
        element = ET.SubElement(page, q("TextRegion"), attrs)
        ET.SubElement(element, q("Coords"), {"points": points(region["polygon"])})
        for line in sorted(lines_by_zone.get(region["id"], []),
                           key=lambda row: row.get("reading_order") or 0):
            put_line(element, line)
    region_ids = {region["id"] for region in regions}
    for line in lines:
        if line.get("region_id") not in region_ids:
            put_line(page, line)
    ET.indent(root)
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(
        root, encoding="unicode")
