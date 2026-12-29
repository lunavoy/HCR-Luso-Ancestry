"""Leitura por ocorrência (Lapidar): palavras da versão corrente de uma linha.

A ocorrência é identificada pela posição na versão da linha (`t<índice>`), de
modo que duas palavras iguais na mesma linha são alvos distintos. O voto vale
para a leitura (alvo + texto): se a palavra naquela posição muda, o voto antigo
deixa de contar. O texto preserva exatamente espaços, sinais e grafia da fonte.
"""
from __future__ import annotations

import re

from . import contribution_rules as rules

TOKEN_RE = re.compile(r"\S+")


def tokens(text: str | None) -> list[dict]:
    return [{"index": i, "text": m.group(0), "start": m.start(), "end": m.end()}
            for i, m in enumerate(TOKEN_RE.finditer(text or ""))]


def context_tokens(text: str | None) -> list[dict]:
    """Unidades selecionáveis em Contextualizar, com posições na leitura literal."""
    return tokens(text)


def replace_token(text: str, index: int, new: str) -> str:
    found = tokens(text)
    if not 0 <= index < len(found):
        raise IndexError(index)
    token = found[index]
    return text[:token["start"]] + new + text[token["end"]:]


def target(index: int) -> str:
    return f"t{int(index)}"


def word_votes(events: list[dict], line_id: str) -> dict[str, dict[str, dict]]:
    """alvo → {conta: última decisão (decision, text, weight)} numa linha."""
    latest = rules.latest_by((e for e in events if e.get("event") == "word" and e.get("line_id") == line_id),
                             lambda e: (e["actor"], e.get("target")))
    result: dict[str, dict[str, dict]] = {}
    for (actor, key), event in latest.items():
        result.setdefault(key, {})[actor] = {"decision": event.get("decision"), "text": event.get("text"),
                                             "weight": rules.event_weight(event)}
    return result


def word_weight(votes: dict[str, dict], text: str) -> int:
    """Peso das confirmações vigentes desta leitura exata (mesmo texto)."""
    return sum(v["weight"] for v in votes.values() if v["decision"] == "confirmed" and v["text"] == text)


def diff_segments(a: str, b: str) -> list[dict]:
    """Diferença por caractere (letras, maiúsculas, espaços, acentos e pontuação)."""
    from difflib import SequenceMatcher

    result = []
    for op, i1, i2, j1, j2 in SequenceMatcher(a=a, b=b, autojunk=False).get_opcodes():
        if op == "equal":
            result.append({"op": "equal", "a": a[i1:i2], "b": b[j1:j2]})
        else:
            result.append({"op": op, "a": a[i1:i2], "b": b[j1:j2]})
    return result
