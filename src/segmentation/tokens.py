"""Unidades de texto de uma linha: palavras, números e sinais.

A transcrição é diplomática: o texto da fonte não é normalizado aqui. Este
módulo só decide onde uma unidade começa e termina, e como juntar as
unidades de volta no texto da linha sem inventar espaços antes da pontuação.

`token_kind` segue a tabela `words` (migração 002): `word`, `numeral` ou
`symbol`. Pontuação e sinais (vírgula, ponto, hífen de quebra, parênteses)
são `symbol` e têm contorno próprio.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

# Letras podem trazer acentos combinantes (texto NFD). Abreviaturas com letra
# sobrescrita ficam inteiras: «1.º», «2ª», «D.ª».
_TOKEN_RE = re.compile(
    r"\d+(?:\.?[ºª°])?"
    r"|(?:[^\W\d_]|[̀-ͯ])+(?:\.[ªº])?"
    r"|\S", re.UNICODE)

# Sinais que se colam à unidade anterior (sem espaço antes).
CLOSING = frozenset(".,;:!?)]}»”’…-=¬")
# Sinais que se colam à unidade seguinte (sem espaço depois).
OPENING = frozenset("([{«“‘")
# Apóstrofo de elisão cola dos dois lados: «d'abril».
JOINING = frozenset("'’")


@dataclass(frozen=True)
class Token:
    text: str
    start: int  # índice no texto (inclusive)
    end: int    # índice no texto (exclusive)
    kind: str   # word | numeral | symbol


def kind_of(text: str) -> str:
    value = (text or "").strip()
    if not value:
        return "word"
    if any(ch.isdigit() for ch in value):
        return "numeral"
    if any(unicodedata.category(ch)[0] == "L" for ch in value):
        return "word"
    return "symbol"


def tokenize(text: str) -> list[Token]:
    """Divide o texto em palavras, números e sinais isolados.

    «Maria,» vira «Maria» + «,»; «e» e «o» continuam unidades próprias.
    """
    tokens = []
    for match in _TOKEN_RE.finditer(text or ""):
        value = match.group(0)
        tokens.append(Token(value, match.start(), match.end(), kind_of(value)))
    return tokens


def join_tokens(texts: list[str]) -> str:
    """Junta unidades no texto da linha: «Maria» «,» «filha» → «Maria, filha»."""
    out = ""
    previous = ""
    for raw in texts:
        text = (raw or "").strip()
        if not text:
            continue
        single = len(text) == 1
        glue = (not out) or (single and (text in CLOSING or text in JOINING)) or (
            len(previous) == 1 and (previous in OPENING or previous in JOINING))
        out += text if glue else " " + text
        previous = text
    return out
