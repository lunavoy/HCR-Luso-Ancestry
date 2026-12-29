"""Calibragem silenciosa: acerto por caractere contra o gabarito da administração.

A pessoa recebe linhas que a administração já corrigiu (peso 10, prontas para
o fine-tuning) e corrige por cima da leitura da IA, sem ver o gabarito. Cada
caractere digitado é comparado com o da administração pelo código do
caractere (Unicode, que estende o ASCII: «a» = 97, «ã» = 227). Assim, escrever
«Joao» no lugar de «João» conta um caractere errado.

Cálculo por linha (alinhamento de Levenshtein, caractere a caractere):
    posições comparadas = certos + trocados + a mais + faltando
    acerto da linha     = certos / posições comparadas
Taxa da pessoa = soma dos certos / soma das posições comparadas de todas as
linhas. Linhas longas pesam mais, porque têm mais caracteres.

Faixas (decisão da administração, 02/12/2026):
    < 50%     risco: pode prejudicar o treino
    50%–80%   em formação
    80%–95%   bom
    >= 95%    pronto para subir (Videira → Cacho, Cacho → Vinho)
A recomendação de subir só aparece depois de pelo menos uma unidade inteira
(um registro ou área completa) e de MIN_CHARS caracteres comparados.
"""
from __future__ import annotations

import unicodedata

RISK, GOOD, PROMOTE = 0.50, 0.80, 0.95
MIN_CHARS = 300
MIN_UNITS = 1
NEXT_LEVEL = {"videira": "cacho", "cacho": "vinho"}


def normalize(text: str | None) -> str:
    """NFC (o «ã» composto e o decomposto são o mesmo caractere) e espaços simples."""
    return " ".join(unicodedata.normalize("NFC", text or "").split())


def _base(char: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", char) if not unicodedata.combining(c))


def _kind(gold: str, typed: str) -> str:
    """Tipo do erro de troca: acento, maiúscula/minúscula ou outra letra."""
    if gold.casefold() == typed.casefold():
        return "case"
    if _base(gold).casefold() == _base(typed).casefold():
        return "accent"
    return "other"


def compare(gold_text: str | None, typed_text: str | None) -> dict:
    """Alinha o texto digitado com o gabarito e conta acertos e erros por caractere."""
    gold, typed = normalize(gold_text), normalize(typed_text)
    rows, cols = len(gold), len(typed)

    def sub(a: str, b: str) -> tuple[int, int]:
        # Custo (edições, desempate): trocar «a» por «ã» ou «A» é um erro como
        # qualquer outro, mas no empate o alinhamento prefere juntar letras irmãs.
        return (0, 0) if a == b else (1, 0 if _kind(a, b) != "other" else 1)

    def add(cost: tuple[int, int], extra: tuple[int, int]) -> tuple[int, int]:
        return (cost[0] + extra[0], cost[1] + extra[1])

    gap = (1, 1)
    # dist[i][j]: menor número de edições entre gold[:i] e typed[:j].
    dist = [[(0, 0)] * (cols + 1) for _ in range(rows + 1)]
    for i in range(rows + 1):
        dist[i][0] = (i, i)
    for j in range(cols + 1):
        dist[0][j] = (j, j)
    for i in range(1, rows + 1):
        for j in range(1, cols + 1):
            dist[i][j] = min(add(dist[i - 1][j], gap), add(dist[i][j - 1], gap),
                             add(dist[i - 1][j - 1], sub(gold[i - 1], typed[j - 1])))
    ops: list[dict] = []
    i, j = rows, cols
    while i or j:
        if i and j and dist[i][j] == add(dist[i - 1][j - 1], sub(gold[i - 1], typed[j - 1])):
            g, t = gold[i - 1], typed[j - 1]
            ops.append({"op": "equal", "gold": g, "typed": t} if g == t else
                       {"op": "replace", "gold": g, "typed": t, "gold_code": ord(g), "typed_code": ord(t), "kind": _kind(g, t)})
            i, j = i - 1, j - 1
        elif i and dist[i][j] == add(dist[i - 1][j], gap):
            ops.append({"op": "missing", "gold": gold[i - 1], "gold_code": ord(gold[i - 1])})
            i -= 1
        else:
            ops.append({"op": "extra", "typed": typed[j - 1], "typed_code": ord(typed[j - 1])})
            j -= 1
    ops.reverse()
    correct = sum(op["op"] == "equal" for op in ops)
    compared = len(ops)
    kinds = {"accent": 0, "case": 0, "other": 0, "missing": 0, "extra": 0}
    for op in ops:
        if op["op"] == "replace":
            kinds[op["kind"]] += 1
        elif op["op"] in ("missing", "extra"):
            kinds[op["op"]] += 1
    return {
        "gold": gold, "typed": typed,
        "correct": correct, "errors": compared - correct, "compared": compared,
        "accuracy": 1.0 if not compared else correct / compared,
        "error_kinds": kinds, "ops": ops,
    }


def band(rate: float | None) -> str:
    if rate is None:
        return "building"
    if rate < RISK:
        return "risk"
    if rate < GOOD:
        return "learning"
    if rate < PROMOTE:
        return "good"
    return "promote"


def summarize(attempts: list[dict], level: str, units_done: int) -> dict:
    """Taxa ponderada por caractere de todas as linhas calibradas de uma pessoa."""
    correct = sum(a.get("correct_chars") or 0 for a in attempts)
    compared = sum(a.get("compared_chars") or 0 for a in attempts)
    kinds = {"accent": 0, "case": 0, "other": 0, "missing": 0, "extra": 0}
    for attempt in attempts:
        for key, value in (attempt.get("error_kinds") or {}).items():
            if key in kinds:
                kinds[key] += value or 0
    rate = correct / compared if compared else None
    enough = units_done >= MIN_UNITS and compared >= MIN_CHARS
    status = band(rate) if enough else "building"
    return {
        "rate": round(rate, 4) if rate is not None else None,
        "lines": len(attempts), "units_done": units_done,
        "correct_chars": correct, "error_chars": compared - correct, "compared_chars": compared,
        "error_kinds": kinds, "status": status, "level": level,
        "recommended_level": NEXT_LEVEL.get(level) if status == "promote" else None,
    }
