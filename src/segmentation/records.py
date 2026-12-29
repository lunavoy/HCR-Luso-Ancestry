"""Sugestão de uma área por registro paroquial, calibrada pelo próprio livro.

O segmentador do Kraken acha bem o contorno de cada bloco de texto (em geral
uma folha inteira), mas não separa os registros dentro dele. Aqui as linhas
são agrupadas como uma pessoa lê a página:

1. **Folhas e colunas.** Numa imagem com duas folhas abertas, cada folha é
   tratada à parte: as linhas são agrupadas pelos vãos verticais sem texto
   (a dobra do livro). Uma área sugerida nunca atravessa esse vão.
2. **Margem.** Em cada coluna, a margem esquerda do texto principal é a
   posição em que começa a maioria das linhas longas. O que fica à esquerda
   dela (número do registro, nome) é nota de margem: pertence ao registro que
   começa na mesma altura e marca o início de um registro.
3. **Início de registro.** Entre duas linhas seguidas do texto principal, os
   sinais de que começa outro registro são:
   - `margin_start`: há uma nota de margem nessa altura, ou a própria linha
     começa na margem (nota e texto lidos juntos pelo Kraken);
   - `initial_rise`: a primeira letra é bem mais alta que as seguintes
     (a maiúscula grande de «Aos»);
   - `gap`: espaço vertical maior que o normal;
   - `indent`: recuo no início da linha;
   - `short_previous`: a linha anterior termina antes da margem direita;
   - `previous_indent`: a linha anterior começa recuada (assinatura do pároco).
4. **Contorno.** Cada área segue o contorno das suas linhas (como o bloco do
   Kraken), sem invadir as áreas vizinhas.

O peso de cada sinal vem dos registros já confirmados no mesmo livro
(regressão logística pequena, puxada para os pesos iniciais quando há poucos
exemplos). Isso não altera o modelo do Kraken nem cria unidades documentais:
cada grupo vira uma **área sem função**, sem `record_id`, que uma pessoa
confirma, ajusta, classifica e associa (docs/human/algorithms/segmentacao-semantica.md).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from statistics import median
from typing import Any, Iterable

from shapely.geometry import MultiPolygon, Polygon, box
from shapely.ops import unary_union
from shapely.validation import make_valid

Point = list[int]

FEATURES = ("gap", "indent", "short_previous", "margin_start", "initial_rise", "previous_indent")
# Viés + um peso por sinal. Ponto de partida antes de haver exemplos no livro:
# nota na margem ou inicial grande bastam; espaço, recuo e linha curta reforçam.
DEFAULT_WEIGHTS = (-4.0, 2.5, 0.25, 1.5, 4.5, 1.5, 1.0)
MIN_POSITIVES = 2
MIN_NEGATIVES = 5


@dataclass
class Calibration:
    weights: tuple[float, ...] = DEFAULT_WEIGHTS
    positives: int = 0
    negatives: int = 0
    source: str = "padrão"
    extra: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {"weights": dict(zip(("bias",) + FEATURES, (round(w, 3) for w in self.weights))),
                "positives": self.positives, "negatives": self.negatives, "source": self.source}


# --- medidas de cada linha -------------------------------------------------

@dataclass(eq=False)
class _Line:
    row: dict[str, Any]
    shape: Polygon
    x0: float
    y0: float
    x1: float
    y1: float
    base_y: float

    @property
    def height(self) -> float:
        return max(1.0, self.y1 - self.y0)

    @property
    def width(self) -> float:
        return max(1.0, self.x1 - self.x0)

    @property
    def center_x(self) -> float:
        return (self.x0 + self.x1) / 2


def _shape(points: list[Point]) -> Polygon | None:
    try:
        shape = Polygon(points)
        if not shape.is_valid:
            shape = make_valid(shape)
        if isinstance(shape, Polygon):
            return shape if not shape.is_empty else None
        parts = [part for part in getattr(shape, "geoms", []) if isinstance(part, Polygon) and not part.is_empty]
        return max(parts, key=lambda part: part.area) if parts else None
    except Exception:
        return None


def _measure(lines: Iterable[dict[str, Any]]) -> list[_Line]:
    measured = []
    for row in lines:
        polygon = row.get("polygon") or []
        if len(polygon) < 3:
            continue
        shape = _shape(polygon)
        if shape is None:
            continue
        x0, y0, x1, y1 = shape.bounds
        baseline = row.get("baseline") or []
        base_y = sum(p[1] for p in baseline) / len(baseline) if baseline else y1
        measured.append(_Line(row, shape, x0, y0, x1, y1, base_y))
    return sorted(measured, key=lambda item: (item.base_y, item.x0))


def _typical_height(lines: list[_Line]) -> float:
    return median(line.height for line in lines) if lines else 1.0


# --- 1. folhas e colunas ----------------------------------------------------

def _columns(lines: list[_Line]) -> list[list[_Line]]:
    """Agrupa as linhas pelos vãos verticais sem texto, da esquerda para a direita.

    Blocos estreitos (só notas de margem) entram na coluna mais próxima."""
    if not lines:
        return []
    h = _typical_height(lines)
    spans = sorted((line.x0, line.x1) for line in lines if line.width >= 0.6 * h)
    if not spans:
        return [lines]
    blocks: list[list[float]] = []
    for x0, x1 in spans:
        if blocks and x0 <= blocks[-1][1] + 0.4 * h:
            blocks[-1][1] = max(blocks[-1][1], x1)
        else:
            blocks.append([x0, x1])
    members: list[list[_Line]] = [[] for _ in blocks]
    for line in lines:
        index = min(range(len(blocks)), key=lambda i: _x_distance(line.center_x, blocks[i]))
        members[index].append(line)
    widest = max(b[1] - b[0] for b in blocks)
    main = [i for i, block in enumerate(blocks)
            if block[1] - block[0] >= 0.35 * widest and len(members[i]) >= 2]
    if not main:
        return [lines]
    columns = {i: list(members[i]) for i in main}
    for i, block in enumerate(blocks):
        if i in columns:
            continue
        # Nota de margem solta: vai para a coluna mais próxima na horizontal.
        target = min(main, key=lambda j: _block_gap(block, blocks[j]))
        columns[target] += members[i]
    return [sorted(columns[i], key=lambda line: (line.base_y, line.x0)) for i in sorted(columns)]


def _x_distance(x: float, block: list[float]) -> float:
    return 0.0 if block[0] <= x <= block[1] else min(abs(x - block[0]), abs(x - block[1]))


def _block_gap(a: list[float], b: list[float]) -> float:
    return max(0.0, max(a[0], b[0]) - min(a[1], b[1]))


# --- 2. margem e texto principal ---------------------------------------------

@dataclass
class _Layout:
    left: float
    right: float
    height: float
    spacing: float


def _layout(lines: list[_Line]) -> _Layout | None:
    if len(lines) < 2:
        return None
    widest = max(line.width for line in lines)
    long_lines = [line for line in lines if line.width >= 0.5 * widest] or lines
    height = _typical_height(lines)
    # Margem esquerda: onde começa a maioria das linhas longas. Linhas que
    # começam na margem (nota + texto juntos) não puxam a margem para fora.
    starts = sorted(line.x0 for line in long_lines)
    left = median(starts)
    inside = [x for x in starts if x >= left - 1.5 * height] or starts
    left = median(inside)
    right = median(line.x1 for line in long_lines)
    main = sorted((line for line in lines if _in_main(line, left, right, height)), key=lambda line: line.base_y)
    steps = [b.base_y - a.base_y for a, b in zip(main, main[1:]) if b.base_y - a.base_y > 0.3 * height]
    spacing = median(steps) if steps else height
    return _Layout(left, right, height, max(spacing, 1.0))


def _in_main(line: _Line, left: float, right: float, height: float) -> bool:
    """Linha do texto principal: passa da margem para dentro da coluna."""
    overlap = min(line.x1, right) - max(line.x0, left)
    return overlap >= max(2.0 * height, 0.15 * (right - left)) and overlap >= 0.4 * line.width


def _in_margin(line: _Line, layout: _Layout) -> bool:
    return line.x0 < layout.left - 1.5 * layout.height


def _side_blocks(side: list[_Line], main: list[_Line], layout: _Layout) -> list[tuple[float, float]]:
    """Notas de margem agrupadas em blocos (topo, base).

    Número e nome de um mesmo registro ficam num bloco só, mesmo com uma
    linha em branco entre eles. Conta também o pedaço na margem de linhas
    que o Kraken leu junto com o texto principal."""
    notes = list(side) + [line for line in main if _in_margin(line, layout)]
    blocks: list[list[float]] = []
    for line in sorted(notes, key=lambda item: item.y0):
        if blocks and line.y0 - blocks[-1][1] <= 0.6 * layout.spacing:
            blocks[-1][1] = max(blocks[-1][1], line.y1)
        else:
            blocks.append([line.y0, line.y1])
    return [(a, b) for a, b in blocks]


def _top(shape: Polygon, xa: float, xb: float) -> float | None:
    """Topo do contorno da linha entre xa e xb (y menor = mais alto)."""
    if xb <= xa:
        return None
    try:
        piece = shape.intersection(box(xa, shape.bounds[1] - 1, xb, shape.bounds[3] + 1))
    except Exception:
        return None
    return None if piece.is_empty else piece.bounds[1]


def _ink_top(mask, xa: float, xb: float, ceiling: float, floor: float) -> float | None:
    """Ponto mais alto com tinta entre xa e xb, entre o teto e a linha de base."""
    rows, cols = mask.shape[:2]
    x0, x1 = max(0, int(xa)), min(cols, int(xb))
    y0, y1 = max(0, int(ceiling)), min(rows, int(floor))
    if x1 <= x0 or y1 <= y0:
        return None
    filled = mask[y0:y1, x0:x1].sum(axis=1) >= 2
    if not filled.any():
        return None
    return float(y0 + int(filled.argmax()))


def initial_rise(line: _Line, layout: _Layout, mask=None, previous: _Line | None = None) -> float:
    """Quanto a primeira letra do texto principal sobe acima das seguintes.

    A maiúscula grande do início de um registro («Aos», «Nº») sobe quase até a
    linha de cima; as letras seguintes, não. Com a máscara de tinta mede a
    tinta no espaço entre a linha de base anterior e a atual (resultado em
    frações desse espaço); sem máscara, o topo do contorno da linha."""
    h = layout.height
    start = max(line.x0, layout.left - 0.3 * h)
    step = 0.9 * h
    if mask is not None:
        ceiling = (previous.base_y if previous is not None else line.base_y - layout.spacing) + 0.1 * layout.spacing
        floor = line.base_y - 0.15 * layout.spacing
        unit = max(1.0, floor - ceiling)

        def top_of(xa: float, xb: float) -> float | None:
            return _ink_top(mask, xa, xb, ceiling, floor)
    else:
        unit = max(1.0, layout.spacing)

        def top_of(xa: float, xb: float) -> float | None:
            return _top(line.shape, xa, xb)
    first = top_of(start, start + 1.2 * step)
    following = [top_of(start + k * step, start + (k + 1) * step) for k in range(2, 9)]
    following = [value for value in following if value is not None]
    if first is None or len(following) < 3:
        return 0.0
    return max(-1.0, min(1.5, (median(following) - first) / unit))


def _features(previous: _Line, current: _Line, layout: _Layout, starts: set[int], mask=None) -> list[float]:
    h = layout.height
    gap = (current.base_y - previous.base_y) / layout.spacing - 1.0
    in_margin = _in_margin(current, layout)
    indent = 0.0 if in_margin else (current.x0 - layout.left) / h
    short = (layout.right - previous.x1) / max(1.0, layout.right - layout.left)
    margin = 1.0 if id(current) in starts else 0.0
    previous_indent = 0.0 if _in_margin(previous, layout) else (previous.x0 - layout.left) / h
    return [max(-1.0, min(3.0, gap)), max(-2.0, min(6.0, indent)),
            max(0.0, min(1.0, short)), margin, initial_rise(current, layout, mask, previous),
            1.0 if previous_indent >= 2.5 else 0.0]


def _note_starts(main: list[_Line], blocks: list[tuple[float, float]], layout: _Layout, mask=None) -> set[int]:
    """Para cada nota de margem, a linha do texto principal em que o registro começa.

    O número e o nome à margem nem sempre ficam na primeira linha do registro
    (às vezes na segunda). Entre as linhas perto do topo da nota, escolhe a que
    tem mais cara de início: espaço maior antes, linha anterior curta ou de
    assinatura, inicial alta, recuo."""
    starts: set[int] = set()
    weights = DEFAULT_WEIGHTS
    for top, _bottom in blocks:
        near = [index for index, line in enumerate(main)
                if top - 1.6 * layout.spacing <= line.y0 <= top + 0.6 * layout.spacing]
        if not near:
            continue

        def evidence(index: int) -> float:
            if index == 0:
                return 99.0  # o topo da coluna já começa um grupo
            values = _features(main[index - 1], main[index], layout, set(), mask)
            return sum(w * v for w, v in zip(weights[1:], values))
        best = max(near, key=lambda index: (evidence(index), -abs(main[index].y0 - top)))
        starts.add(id(main[best]))
    return starts


def _score(weights: tuple[float, ...], values: list[float]) -> float:
    z = weights[0] + sum(w * v for w, v in zip(weights[1:], values))
    return 1.0 / (1.0 + math.exp(-max(-30.0, min(30.0, z))))


def _split_column(column: list[_Line], mask=None) -> tuple[_Layout | None, list[_Line], list[_Line], set[int]]:
    layout = _layout(column)
    if layout is None:
        return None, column, [], set()
    main = [line for line in column if _in_main(line, layout.left, layout.right, layout.height)]
    side = [line for line in column if line not in main]
    return layout, main, side, _note_starts(main, _side_blocks(side, main, layout), layout, mask)


def boundary_examples(lines: list[dict[str, Any]], record_of: dict[str, str | None]) -> list[tuple[list[float], int]]:
    """Pares de linhas seguidas de uma página confirmada: (sinais, 1 se muda de registro)."""
    examples = []
    for column in _columns(_measure(lines)):
        layout, main, _side, starts = _split_column(column)
        if layout is None:
            continue
        for previous, current in zip(main, main[1:]):
            a, b = record_of.get(previous.row["id"]), record_of.get(current.row["id"])
            if a and b:
                examples.append((_features(previous, current, layout, starts), int(a != b)))
    return examples


def calibrate(examples: list[tuple[list[float], int]], *, strength: float = 2.0,
              iterations: int = 600, rate: float = 0.05) -> Calibration:
    """Ajusta os pesos aos registros confirmados do livro.

    Regressão logística com penalidade que puxa para DEFAULT_WEIGHTS: com
    poucos exemplos, o ponto de partida domina; com muitos, os dados do livro.
    """
    positives = sum(label for _, label in examples)
    negatives = len(examples) - positives
    if positives < MIN_POSITIVES or negatives < MIN_NEGATIVES:
        return Calibration(positives=positives, negatives=negatives)
    prior = list(DEFAULT_WEIGHTS)
    weights = list(DEFAULT_WEIGHTS)
    count = len(examples)
    # Classes desbalanceadas: cada fronteira pesa tanto quanto várias continuações.
    pos_weight = negatives / max(1, positives)
    for _ in range(iterations):
        gradient = [0.0] * len(weights)
        for values, label in examples:
            error = _score(tuple(weights), values) - label
            scale = pos_weight if label else 1.0
            gradient[0] += scale * error
            for index, value in enumerate(values, 1):
                gradient[index] += scale * error * value
        for index in range(len(weights)):
            penalty = strength * (weights[index] - prior[index])
            weights[index] -= rate * (gradient[index] / count + penalty / count)
    return Calibration(tuple(weights), positives, negatives, "livro")


# --- 4. agrupamento e contorno ------------------------------------------------

@dataclass
class Proposal:
    polygon: list[Point]
    line_ids: list[str]
    scores: list[float]


def propose(lines: list[dict[str, Any]], width: int, height: int,
            calibration: Calibration | None = None, mask=None) -> list[Proposal]:
    """Agrupa as linhas em áreas candidatas a registro.

    Ordem de leitura: colunas (folhas) da esquerda para a direita; em cada
    uma, de cima para baixo. Notas de margem entram no registro que começa
    na mesma altura.
    """
    calibration = calibration or Calibration()
    groups: list[tuple[list[_Line], list[float]]] = []
    for column in _columns(_measure(lines)):
        layout, main, side, starts = _split_column(column, mask)
        if layout is None or len(main) < 2:
            groups.append((column, []))
            continue
        column_groups: list[list[_Line]] = [[main[0]]]
        scores: list[list[float]] = [[]]
        for previous, current in zip(main, main[1:]):
            score = _score(calibration.weights, _features(previous, current, layout, starts, mask))
            if score >= 0.5:
                column_groups.append([])
                scores.append([])
            column_groups[-1].append(current)
            scores[-1].append(round(score, 3))
        tops = [min(line.y0 for line in group) for group in column_groups]
        for line in side:
            # A nota pertence ao registro que começa na altura dela (ou ao
            # registro em curso, quando ela está no meio de um).
            center = (line.y0 + line.y1) / 2
            candidates = [i for i, top in enumerate(tops) if top - 1.0 * layout.height <= center]
            index = candidates[-1] if candidates else 0
            column_groups[index].append(line)
        groups += list(zip(column_groups, scores))
    if not groups:
        return []
    h = _typical_height(_measure(lines))
    page = box(0, 0, width, height)
    taken = None
    proposals = []
    for members, scores in groups:
        shape = _outline(members, h).intersection(page)
        if taken is not None:
            shape = shape.difference(taken)
        shape = _largest(shape)
        if shape is None:
            continue
        taken = shape if taken is None else taken.union(shape)
        ordered = sorted(members, key=lambda line: (line.base_y, line.x0))
        proposals.append(Proposal(_points(shape), [line.row["id"] for line in ordered], scores))
    return proposals


def _outline(members: list[_Line], h: float) -> Polygon:
    """Contorno que abraça as linhas do grupo, fechando o espaço entre elas."""
    union = unary_union([line.shape.buffer(0) for line in members])
    closed = union.buffer(0.7 * h, join_style=2).buffer(-0.45 * h, join_style=2)
    shape = _largest(closed) or _largest(union.convex_hull)
    return shape.simplify(0.15 * h, preserve_topology=True) if shape is not None else union.envelope


def _largest(shape) -> Polygon | None:
    if shape is None or shape.is_empty:
        return None
    if isinstance(shape, Polygon):
        return Polygon(shape.exterior)
    parts = [part for part in getattr(shape, "geoms", []) if isinstance(part, Polygon) and not part.is_empty]
    if isinstance(shape, MultiPolygon) or parts:
        return Polygon(max(parts, key=lambda part: part.area).exterior) if parts else None
    return None


def _points(shape: Polygon) -> list[Point]:
    coords = list(shape.exterior.coords)[:-1]
    return [[int(round(x)), int(round(y))] for x, y in coords]
