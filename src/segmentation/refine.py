"""Ajustes de linhas sem treino: limite da área, aparo pela tinta e divisão.

O segmentador do Kraken (`blla`) estende linhas até a margem e une, numa só
linha, o texto principal e uma anotação lateral alinhada com ele. Aqui a
geometria proposta é corrigida com regras explícitas sobre a própria imagem:

1. uma linha detectada dentro de uma área desenhada por uma pessoa não passa
   do contorno dessa área;
2. as pontas sem tinta são aparadas;
3. um vão sem tinta muito maior que a altura da linha divide a linha em duas.

Nada disso altera pesos do modelo: o resultado continua sendo uma proposta
da IA (`origin = auto_segmentation`), conferida na etapa Linhas.
"""
from __future__ import annotations

import uuid
from typing import Any

import cv2
import numpy as np
from shapely.geometry import LineString, MultiLineString, Polygon, box
from shapely.validation import make_valid

from segmentation.tokens import join_tokens

Point = list[int]

# Vão (em alturas de linha) que separa duas linhas na mesma faixa.
SPLIT_GAP = 2.2
# Tinta isolada numa ponta, mais estreita que isto (em alturas), é ruído:
# traço de régua, mancha ou tinta do verso.
EDGE_NOISE = 0.35
# Folga deixada além da tinta, em alturas de linha.
PAD = 0.2


# --- imagem ---------------------------------------------------------------

def decode_gray(content: bytes) -> np.ndarray:
    # Sem rotação EXIF: as coordenadas são as dos bytes, como no Kraken/PIL.
    image = cv2.imdecode(np.frombuffer(content, dtype=np.uint8),
                         cv2.IMREAD_GRAYSCALE | cv2.IMREAD_IGNORE_ORIENTATION)
    if image is None:
        raise ValueError("Não foi possível decodificar a imagem.")
    return image


def ink_mask(gray: np.ndarray) -> np.ndarray:
    """Máscara booleana da tinta, tolerante a iluminação desigual.

    Limiar adaptativo (o papel antigo escurece nas bordas), mais um limiar
    global para não marcar o papel limpo, e remoção de pontos minúsculos.
    Pontos finais e vírgulas sobrevivem: o corte é de poucos pixels.
    """
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    block = max(31, (min(gray.shape[:2]) // 40) | 1)
    adaptive = cv2.adaptiveThreshold(blur, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                     cv2.THRESH_BINARY_INV, block, 15)
    otsu, _ = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
    mask = (adaptive > 0) & (blur < min(255, otsu + 25))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=8)
    small = np.where(stats[:, cv2.CC_STAT_AREA] < 4)[0]
    if count > 1 and small.size:
        mask[np.isin(labels, small[small > 0])] = False
    return mask


# --- geometria ------------------------------------------------------------

def _polygon(points: list[Point] | None) -> Polygon | None:
    if not points or len(points) < 3:
        return None
    shape = Polygon(points)
    if not shape.is_valid:
        shape = _largest(make_valid(shape))
    return shape if shape is not None and not shape.is_empty else None


def _largest(shape) -> Polygon | None:
    if shape is None or shape.is_empty:
        return None
    if isinstance(shape, Polygon):
        return shape
    parts = [part for part in getattr(shape, "geoms", []) if isinstance(part, Polygon) and not part.is_empty]
    if not parts:
        nested = [_largest(part) for part in getattr(shape, "geoms", [])]
        parts = [part for part in nested if part is not None]
    return max(parts, key=lambda part: part.area) if parts else None


def _points(shape: Polygon) -> list[Point]:
    coords = [[int(round(x)), int(round(y))] for x, y in shape.exterior.coords]
    if len(coords) > 1 and coords[0] == coords[-1]:
        coords.pop()
    result = [point for index, point in enumerate(coords) if index == 0 or point != coords[index - 1]]
    return result


def _longest_line(shape) -> list[Point]:
    if shape is None or shape.is_empty:
        return []
    if isinstance(shape, LineString):
        lines = [shape]
    elif isinstance(shape, MultiLineString):
        lines = list(shape.geoms)
    else:
        lines = [part for part in getattr(shape, "geoms", []) if isinstance(part, LineString)]
    if not lines:
        return []
    longest = max(lines, key=lambda line: line.length)
    return [[int(round(x)), int(round(y))] for x, y in longest.coords]


def line_height(polygon: list[Point]) -> float:
    """Altura típica da faixa da linha: área / largura (robusta a inclinação)."""
    shape = _polygon(polygon)
    if shape is None:
        return 0.0
    x0, y0, x1, y1 = shape.bounds
    width = max(1.0, x1 - x0)
    return max(1.0, min(y1 - y0, shape.area / width))


def _center(points: list[Point]) -> tuple[float, float]:
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    return (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2


def clip_to_area(line: dict[str, Any], area: list[Point], *, min_share: float = 0.2) -> dict[str, Any] | None:
    """A linha limitada ao contorno da área; None se quase nada fica dentro."""
    line_shape, area_shape = _polygon(line.get("polygon")), _polygon(area)
    if line_shape is None or area_shape is None:
        return line
    inside = _largest(line_shape.intersection(area_shape))
    if inside is None or inside.area < min_share * line_shape.area:
        return None
    baseline = line.get("baseline") or []
    inner = area_shape.buffer(-1) if area_shape.area > 100 else area_shape  # ver _clip_x
    clipped_baseline = _longest_line(LineString(baseline).intersection(inner)) if len(baseline) >= 2 else baseline
    if len(clipped_baseline) < 2:
        return None
    if inside.area >= 0.995 * line_shape.area and clipped_baseline == baseline:
        return line
    return {**line, "polygon": _points(inside), "baseline": clipped_baseline}


def subtract_areas(polygon: list[Point], areas: list[list[Point]]) -> list[Point] | None:
    """O polígono sem as partes que caem dentro de `areas` (maior pedaço)."""
    shape = _polygon(polygon)
    if shape is None:
        return None
    for area in areas:
        other = _polygon(area)
        if other is not None and shape.intersects(other):
            shape = _largest(shape.difference(other))
            if shape is None:
                return None
    return _points(shape)


def _clip_x(line: dict[str, Any], x0: float, x1: float) -> dict[str, Any] | None:
    shape = _polygon(line.get("polygon"))
    if shape is None:
        return None
    _, y0, _, y1 = shape.bounds
    window = box(x0, y0 - 1, x1, y1 + 1)
    piece = _largest(shape.intersection(window))
    baseline = line.get("baseline") or []
    # A linha de base fica 1 px para dentro: com a ponta sobre a borda do
    # contorno, o Kraken não consegue cortar o trecho de cada caractere.
    inner = box(x0 + 1, y0 - 1, x1 - 1, y1 + 1) if x1 - x0 > 4 else window
    clipped = _longest_line(LineString(baseline).intersection(inner)) if len(baseline) >= 2 else []
    if piece is None or len(clipped) < 2:
        return None
    return {**line, "polygon": _points(piece), "baseline": clipped}


# --- tinta ao longo da linha ---------------------------------------------

def ink_runs(line: dict[str, Any], mask: np.ndarray) -> tuple[list[tuple[int, int, int]], float]:
    """Trechos com tinta dentro da faixa da linha: (x0, x1, largura de tinta)."""
    polygon = line.get("polygon") or []
    shape = _polygon(polygon)
    height = line_height(polygon)
    if shape is None:
        return [], height
    bx0, by0, bx1, by1 = (int(v) for v in shape.bounds)
    bx0, by0 = max(0, bx0), max(0, by0)
    bx1, by1 = min(mask.shape[1] - 1, bx1), min(mask.shape[0] - 1, by1)
    if bx1 <= bx0 or by1 <= by0:
        return [], height
    band = np.zeros((by1 - by0 + 1, bx1 - bx0 + 1), dtype=np.uint8)
    cv2.fillPoly(band, [np.asarray(polygon, dtype=np.int32) - [bx0, by0]], 1)
    profile = (mask[by0:by1 + 1, bx0:bx1 + 1] & (band > 0)).sum(axis=0) > 0
    # Vãos internos de uma letra/traço (poucos pixels) não separam trechos.
    bridge = max(2, int(round(0.08 * height)))
    runs: list[list[int]] = []
    for x in np.flatnonzero(profile):
        if runs and x - runs[-1][1] <= bridge:
            runs[-1][1] = int(x)
            runs[-1][2] += 1
        else:
            runs.append([int(x), int(x), 1])
    return [(bx0 + a, bx0 + b, w) for a, b, w in runs], height


def ink_spans(line: dict[str, Any], mask: np.ndarray, *, split_gap: float = SPLIT_GAP,
              edge_noise: float = EDGE_NOISE) -> list[tuple[int, int]] | None:
    """Trechos da linha separados por vãos grandes; None = deixar como está."""
    runs, height = ink_runs(line, mask)
    if not runs:
        return None
    groups: list[list[int]] = []
    for x0, x1, width in runs:
        if groups and x0 - groups[-1][1] <= split_gap * height:
            groups[-1][1] = x1
            groups[-1][2] += width
        else:
            groups.append([x0, x1, width])
    # Mancha isolada no meio não vira linha: junta-se ao vizinho mais próximo.
    index = 1
    while index < len(groups) - 1:
        if groups[index][2] < edge_noise * height:
            left_gap = groups[index][0] - groups[index - 1][1]
            right_gap = groups[index + 1][0] - groups[index][1]
            target = index - 1 if left_gap <= right_gap else index + 1
            a, b = sorted((index, target))
            groups[a] = [groups[a][0], groups[b][1], groups[a][2] + groups[b][2]]
            del groups[b]
            continue
        index += 1
    # Nas pontas, tinta mínima separada por um vão grande é ruído.
    while len(groups) > 1 and groups[0][2] < edge_noise * height:
        groups.pop(0)
    while len(groups) > 1 and groups[-1][2] < edge_noise * height:
        groups.pop()
    pad = PAD * height
    return [(int(g[0] - pad), int(g[1] + pad)) for g in groups]


# --- aplicação ao resultado do Kraken -------------------------------------

def _piece_source(line: dict[str, Any], index: int) -> str:
    return f"{line.get('source_xml_id') or line['id']}#{index}"


def _piece_id(line: dict[str, Any], index: int, image_id: str | None) -> str:
    """Trecho 0 conserva o id; os demais seguem a regra de ids do PAGE XML."""
    if index == 0:
        return line["id"]
    namespace = uuid.UUID(image_id) if image_id else uuid.UUID(line["id"])
    return str(uuid.uuid5(namespace, f"line:{_piece_source(line, index)}"))


def refine_lines(parsed: dict[str, Any], mask: np.ndarray | None, *,
                 areas: dict[str, list[Point]] | None = None,
                 image_id: str | None = None) -> dict[str, Any]:
    """Aplica limite de área, aparo e divisão às linhas de `parsed`.

    `areas` mapeia linha → contorno da área desenhada que a contém. As
    palavras acompanham o trecho que contém o seu centro; a transcrição de uma
    linha dividida é refeita a partir das palavras de cada trecho.
    """
    areas = areas or {}
    words_by_line: dict[str, list[dict]] = {}
    for word in parsed.get("words") or []:
        words_by_line.setdefault(word["line_id"], []).append(word)
    text_by_line = {row["line_id"]: row for row in parsed.get("transcriptions") or []}

    lines_out: list[dict] = []
    words_out: list[dict] = []
    texts_out: list[dict] = []
    stats = {"clipped": 0, "trimmed": 0, "split": 0, "dropped": 0}
    for line in parsed.get("lines") or []:
        current: dict[str, Any] | None = line
        if line["id"] in areas:
            current = clip_to_area(line, areas[line["id"]])
            if current is None:
                stats["dropped"] += 1
                continue
            if current is not line:
                stats["clipped"] += 1
        pieces = [current]
        spans = ink_spans(current, mask) if mask is not None else None
        if spans:
            shape = _polygon(current.get("polygon"))
            bx0, _, bx1, _ = shape.bounds if shape is not None else (0, 0, 0, 0)
            if len(spans) == 1 and spans[0][0] <= bx0 + 1 and spans[0][1] >= bx1 - 1:
                pieces = [current]
            else:
                cut = [_clip_x(current, max(x0, bx0), min(x1, bx1)) for x0, x1 in spans]
                cut = [piece for piece in cut if piece is not None]
                if cut:
                    pieces = cut
                    stats["split" if len(cut) > 1 else "trimmed"] += 1
        line_words = sorted(words_by_line.get(line["id"], []), key=lambda w: w.get("seq") or 0)
        changed = len(pieces) > 1 or pieces[0] is not line
        for index, piece in enumerate(pieces):
            piece_id = _piece_id(line, index, image_id)
            row = {**piece, "id": piece_id}
            if changed:
                row["original_polygon"] = [p[:] for p in row["polygon"]]
                row["original_baseline"] = [p[:] for p in row["baseline"]]
            if index:
                row["source_xml_id"] = _piece_source(line, index)
            lines_out.append(row)
            shape = _polygon(piece["polygon"])
            if shape is not None:
                x0, _, x1, _ = shape.bounds
            mine = [w for w in line_words if w.get("polygon") and shape is not None
                    and x0 <= _center(w["polygon"])[0] <= x1]
            for seq, word in enumerate(mine, 1):
                words_out.append({**word, "line_id": piece_id, "seq": seq})
            original = text_by_line.get(line["id"])
            if original is None:
                continue
            if not changed or (len(mine) == len(line_words) and len(pieces) == 1):
                texts_out.append({**original, "line_id": piece_id})
            elif mine and all(w.get("text") for w in mine):
                texts_out.append({**original, "line_id": piece_id,
                                  "text": join_tokens([w["text"] for w in mine])})
    return {**parsed, "lines": lines_out, "words": words_out,
            "transcriptions": texts_out, "refine_stats": stats}
