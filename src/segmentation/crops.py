"""Recortes da página para o Kraken segmentar dentro das áreas desenhadas.

Cada pixel pertence à menor área desenhada que o contém (uma sub-área
dentro de um registro fica com a sub-área). O Kraken recebe um recorte por
área, com branco fora dela, e a página com todas as áreas em branco para
achar o texto que ainda não tem área. Assim nenhuma linha atravessa o
contorno desenhado por uma pessoa.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np

Point = list[int]
MIN_CROP = 32  # pixels; menos que isso não tem linha de texto para segmentar
PAD = 8


@dataclass(frozen=True)
class KrakenInput:
    image: Path
    xml: Path
    prefix: str = ""
    dx: int = 0
    dy: int = 0
    area_id: str | None = None


def decode(content: bytes, flags: int) -> np.ndarray:
    # Sem rotação EXIF: as coordenadas são as dos bytes, como no Kraken/PIL.
    image = cv2.imdecode(np.frombuffer(content, dtype=np.uint8), flags | cv2.IMREAD_IGNORE_ORIENTATION)
    if image is None:
        raise ValueError("Não foi possível decodificar a imagem.")
    return image


def _area(points: list[Point]) -> float:
    return float(abs(cv2.contourArea(np.asarray(points, dtype=np.float32)))) if len(points) >= 3 else 0.0


def plan_inputs(directory: Path, content: bytes, suffix: str, anchors: list[dict[str, Any]]) -> list[KrakenInput]:
    """Arquivos de entrada do Kraken: um por área desenhada e o restante da página."""
    if not anchors:
        image = directory / f"input{suffix}"
        image.write_bytes(content)
        return [KrakenInput(image, directory / "page.xml")]
    color = decode(content, cv2.IMREAD_COLOR)
    height, width = color.shape[:2]
    claimed = np.zeros((height, width), dtype=bool)
    inputs: list[KrakenInput] = []
    png = [cv2.IMWRITE_PNG_COMPRESSION, 1]
    for index, anchor in enumerate(sorted(anchors, key=lambda row: _area(row.get("polygon") or []))):
        polygon = anchor.get("polygon") or []
        if len(polygon) < 3:
            continue
        xs = [p[0] for p in polygon]
        ys = [p[1] for p in polygon]
        x0, y0 = max(0, int(min(xs)) - PAD), max(0, int(min(ys)) - PAD)
        x1, y1 = min(width, int(max(xs)) + PAD + 1), min(height, int(max(ys)) + PAD + 1)
        if x1 - x0 < MIN_CROP or y1 - y0 < MIN_CROP:
            continue
        own = np.zeros((y1 - y0, x1 - x0), dtype=np.uint8)
        cv2.fillPoly(own, [np.asarray(polygon, dtype=np.int32) - [x0, y0]], 1)
        mine = (own > 0) & ~claimed[y0:y1, x0:x1]
        if not mine.any():
            continue
        claimed[y0:y1, x0:x1] |= mine
        crop = np.full((y1 - y0, x1 - x0, 3), 255, dtype=np.uint8)
        crop[mine] = color[y0:y1, x0:x1][mine]
        path = directory / f"area-{index:03d}.png"
        cv2.imwrite(str(path), crop, png)
        inputs.append(KrakenInput(path, directory / f"area-{index:03d}.xml", f"a{index}:", x0, y0, anchor["id"]))
    rest = color.copy()
    rest[claimed] = 255
    path = directory / "rest.png"
    cv2.imwrite(str(path), rest, png)
    inputs.append(KrakenInput(path, directory / "page.xml"))
    return inputs
