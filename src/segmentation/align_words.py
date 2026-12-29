"""Contornos de palavras e sinais a partir do texto corrigido por uma pessoa.

O Kraken só desenha caixas para o que ele próprio leu: se não leu o «e» ou a
vírgula, a palavra não existe. Depois que uma pessoa corrige o texto da
linha, o alinhamento forçado (`kraken.tasks.ForcedAlignmentTaskModel`) usa o
modelo de leitura para localizar cada caractere desse texto na imagem. Cada
palavra, número ou sinal recebe então o trecho da linha que lhe corresponde.

Não há treino aqui: o modelo só é usado para localizar um texto já conhecido.
"""
from __future__ import annotations

import logging
import unicodedata
from dataclasses import dataclass
from typing import Any, Sequence

from segmentation.tokens import tokenize

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class EncodedText:
    """Texto aceito pelo modelo e a posição de cada código no texto original."""
    text: str
    origin: list[int]  # índice no texto NFC de cada código de `text`


def encode_for_model(text: str, alphabet: set[str]) -> EncodedText:
    """Mantém só o que o modelo sabe localizar, lembrando de onde veio.

    Modelos treinados em NFD (como o McCATMuS «nfd») conhecem «c» + cedilha,
    não «ç»: o caractere é decomposto quando necessário. O que o modelo não
    conhece é omitido do alinhamento; a palavra ainda recebe o trecho dos
    caracteres conhecidos.
    """
    chars: list[str] = []
    origin: list[int] = []
    for index, char in enumerate(text):
        if char in alphabet:
            parts = [char]
        else:
            parts = [part for part in unicodedata.normalize("NFD", char) if part in alphabet]
        for part in parts:
            chars.append(part)
            origin.append(index)
    return EncodedText("".join(chars), origin)


def units_from_cuts(text: str, encoded: EncodedText, section) -> list[dict[str, Any]]:
    """Uma unidade por palavra/número/sinal, com o trecho correspondente da linha.

    `section(i, j)` devolve o polígono dos códigos `i..j-1` do texto alinhado.
    """
    units = []
    for token in tokenize(text):
        positions = [k for k, source in enumerate(encoded.origin) if token.start <= source < token.end]
        if not positions:
            continue
        polygon = section(positions[0], positions[-1] + 1)
        if not polygon or len(polygon) < 3:
            continue
        units.append({"text": token.text, "token_kind": token.kind, "polygon": polygon,
                      "char_start": token.start, "char_end": token.end})
    return units


MIN_SPAN = 2.0  # pixels ao longo da linha de base


def ctc_align(log_probs, labels: Sequence[int], blank: int = 0) -> list[tuple[float, float]] | None:
    """Alinhamento forçado CTC (Viterbi) que percorre a linha inteira.

    `log_probs`: matriz (quadros × classes) em log. Devolve, para cada rótulo,
    o intervalo de quadros que ele ocupa; os vãos de branco entre dois
    caracteres são divididos ao meio, para cada caractere receber o seu trecho
    da escrita e não só o pico da rede. None quando o texto não cabe na linha.

    O `backtrack` do Kraken 7.1 começa no primeiro quadro em que o texto
    poderia terminar e ignora o resto da linha; aqui o caminho termina
    obrigatoriamente no último quadro, como manda o CTC.
    """
    import numpy as np

    emissions = np.asarray(log_probs, dtype=np.float64)
    frames, count = emissions.shape[0], len(labels)
    if count == 0:
        return []
    states = np.full(2 * count + 1, blank, dtype=np.int64)
    states[1::2] = labels
    size = len(states)
    if frames < count:
        return None
    # Pode pular um branco quando o rótulo seguinte é diferente do anterior.
    skip = np.zeros(size, dtype=bool)
    skip[3::2] = states[3::2] != states[1:-2:2]
    score = np.full(size, -np.inf)
    score[0] = emissions[0, states[0]]
    score[1] = emissions[0, states[1]]
    back = np.zeros((frames, size), dtype=np.int8)
    for t in range(1, frames):
        stay = score
        step = np.concatenate(([-np.inf], score[:-1]))
        jump = np.where(skip, np.concatenate(([-np.inf, -np.inf], score[:-2])), -np.inf)
        options = np.stack([stay, step, jump])
        choice = options.argmax(axis=0)
        score = options[choice, np.arange(size)] + emissions[t, states]
        back[t] = choice
    end = size - 1 if score[size - 1] >= score[size - 2] else size - 2
    if not np.isfinite(score[end]):
        return None
    path = np.empty(frames, dtype=np.int64)
    state = end
    for t in range(frames - 1, -1, -1):
        path[t] = state
        state = int(state) - int(back[t, state])
    spans: list[list[int]] = []
    for index in range(count):
        hit = np.flatnonzero(path == 2 * index + 1)
        if hit.size == 0:
            return None
        spans.append([int(hit[0]), int(hit[-1]) + 1])
    result = []
    for index, (start, stop) in enumerate(spans):
        left = (spans[index - 1][1] + start) / 2 if index else max(0.0, start - 1.0)
        right = (stop + spans[index + 1][0]) / 2 if index + 1 < count else min(float(frames), stop + 1.0)
        result.append((left, right))
    return result


def _section(positions: list[tuple[float, float]], line: dict[str, Any], start: int, end: int) -> list[list[int]]:
    """Trecho da linha ocupado pelos caracteres `start..end-1`.

    `positions` são distâncias ao longo da linha de base. O alinhamento às
    vezes encosta caracteres com largura zero; nesse caso o trecho vai do fim
    do caractere anterior (ou do início da linha) ao começo do seguinte (ou ao
    fim da linha).
    """
    from kraken.lib.segmentation import compute_polygon_section
    from shapely.geometry import LineString

    length = LineString(line["baseline"]).length
    d0, d1 = positions[start][0], positions[end - 1][1]
    if d1 - d0 < MIN_SPAN:
        d0 = positions[start - 1][1] if start > 0 else 0
        d1 = positions[end][0] if end < len(positions) else length
    d0 = max(0.0, min(float(d0), length - 1e-3))
    d1 = max(d0 + 1e-3, min(float(d1), length))
    polygon = compute_polygon_section([tuple(p) for p in line["baseline"]], [tuple(p) for p in line["polygon"]], d0, d1)
    points = [[int(round(x)), int(round(y))] for x, y in polygon]
    if len({tuple(p) for p in points}) >= 3:
        return points
    return _strip_section(line, d0, d1)


def _strip_section(line: dict[str, Any], d0: float, d1: float) -> list[list[int]]:
    """Plano B: faixa vertical do contorno da linha entre dois pontos da linha de base."""
    from shapely.geometry import LineString, Polygon, box

    baseline = LineString(line["baseline"])
    xa, xb = baseline.interpolate(d0).x, baseline.interpolate(d1).x
    shape = Polygon(line["polygon"]).buffer(0)
    _, y0, _, y1 = shape.bounds
    # Sinais estreitos podem arredondar os dois extremos para o mesmo pixel.
    # Garanta uma faixa visível para que o polígono continue editável e confirmável.
    center = (xa + xb) / 2
    left, right = min(xa, xb), max(xa, xb)
    if right - left < 4:
        left, right = center - 2, center + 2
    piece = shape.intersection(box(left, y0 - 1, right, y1 + 1))
    parts = [piece] if piece.geom_type == "Polygon" else [g for g in getattr(piece, "geoms", []) if g.geom_type == "Polygon"]
    if not parts:
        return []
    largest = max(parts, key=lambda g: g.area)
    coords = [[int(round(x)), int(round(y))] for x, y in largest.exterior.coords][:-1]
    if len({tuple(point) for point in coords}) >= 3:
        return coords
    return [[int(round(left)), int(round(y0))], [int(round(right)), int(round(y0))],
            [int(round(right)), int(round(y1))], [int(round(left)), int(round(y1))]]


def chars_from_cuts(text: str, encoded: EncodedText, section) -> list[dict[str, Any]]:
    """Uma unidade por letra/sinal do texto (NFC), com o trecho da linha.

    «ã» num modelo NFD vira «a» + til: os dois códigos voltam a ser uma letra.
    Espaços e caracteres que o modelo não conhece ficam de fora.
    """
    by_origin: dict[int, list[int]] = {}
    for position, origin in enumerate(encoded.origin):
        by_origin.setdefault(origin, []).append(position)
    units = []
    for index, char in enumerate(text):
        positions = by_origin.get(index)
        if char.isspace() or not positions:
            continue
        polygon = section(min(positions), max(positions) + 1)
        if len(polygon) >= 3:
            units.append({"index": index, "char": char, "polygon": polygon})
    return units


class Aligner:
    """Modelo de leitura carregado uma vez para alinhar várias linhas."""

    def __init__(self, model_path: str, *, device: str | None = None):
        from kraken.configs import RecognitionInferenceConfig
        from kraken.ketos.util import to_ptl_device
        from kraken.tasks import ForcedAlignmentTaskModel

        self.model = ForcedAlignmentTaskModel.load_model(model_path)
        accelerator, devices = to_ptl_device(device or "auto")  # mesmo formato do `kraken -d`
        self.config_factory = lambda: RecognitionInferenceConfig(
            accelerator=accelerator, device=devices,
            # Sem processos auxiliares: no Windows eles reexecutam o programa chamador.
            num_line_workers=0)
        codec = self.model.net.codec
        self.alphabet = {key for key in codec.c2l if isinstance(key, str) and len(key) == 1}

    def align(self, image, lines: Sequence[dict[str, Any]], *, level: str = "words") -> dict[str, list[dict[str, Any]]]:
        """Linhas com `id`, `baseline`, `polygon` e `text` → unidades por linha.

        Usa as saídas do modelo de leitura do Kraken com um alinhamento CTC
        próprio (`ctc_align`). O eixo de tempo da rede, sem a margem, é
        mapeado para o comprimento da linha de base, como no reconhecimento
        comum do Kraken. Linha que não se alinha fica fora do resultado.
        """
        from kraken.containers import BaselineLine, Segmentation
        from shapely.geometry import LineString

        prepared = []
        for line in lines:
            text = unicodedata.normalize("NFC", line.get("text") or "").strip()
            encoded = encode_for_model(text, self.alphabet)
            if not encoded.text.strip() or len(line.get("baseline") or []) < 2 or len(line.get("polygon") or []) < 3:
                continue
            prepared.append((line, text, encoded))
        if not prepared:
            return {}
        segmentation = Segmentation(
            type="baselines", imagename="", text_direction="horizontal-lr", script_detection=False,
            lines=[BaselineLine(id=line["id"], baseline=[tuple(p) for p in line["baseline"]],
                                boundary=[tuple(p) for p in line["polygon"]], text=encoded.text)
                   for line, _, encoded in prepared])
        config = self.config_factory()
        config.return_logits = True
        net = self.model.net
        net.prepare_for_inference(config)
        aligned: dict[str, list[dict[str, Any]]] = {}
        for (line, text, encoded), record in zip(prepared, net.predict(im=image, segmentation=segmentation)):
            labels = net.codec.encode(encoded.text).long()
            frames = record.logits.shape[-1]
            if len(labels) != len(encoded.text) or frames < 2 * len(labels):
                logger.info("Linha %s não alinhada (%d rótulos, %d quadros).", line["id"], len(labels), frames)
                continue
            emission = record.logits.squeeze().log_softmax(0).T.detach().cpu().numpy()
            spans = ctc_align(emission, labels.tolist())
            if spans is None:
                logger.info("Linha %s não alinhada (texto não cabe na linha).", line["id"])
                continue
            length = LineString(line["baseline"]).length
            pad, scale = config.padding, net.net_scale
            ratio = length / max(1.0, frames * scale - 2 * pad)

            def to_baseline(frame: float) -> float:
                return min(max((frame * scale - pad) * ratio, 0.0), length)

            positions = [(to_baseline(start), to_baseline(stop)) for start, stop in spans]

            def section(start: int, end: int, positions=positions, line=line) -> list[list[int]]:
                return _section(positions, line, start, end)

            try:
                cut = chars_from_cuts if level == "chars" else units_from_cuts
                aligned[line["id"]] = cut(text, encoded, section)
            except Exception:
                logger.warning("Falha ao recortar as palavras da linha %s.", line["id"], exc_info=True)
        return aligned
