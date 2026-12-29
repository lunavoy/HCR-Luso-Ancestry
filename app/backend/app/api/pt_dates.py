"""Leitura de datas escritas por extenso nos assentos paroquiais.

Ex.: "Aos dezenove dias do mez de janeiro do anno de mil novecentos e tres"
     → {"year": 1903, "month": 1, "day": 19, "hour": None, "minute": None}
     "às seis horas da tarde do dia onze" → day 11, hour 18.

Aceita grafias antigas (mez, anno, tres, dezaseis, sette, cincoenta) e
datas numéricas (19/01/1903, 1903-01-19). Campos não encontrados ficam None:
nada é inventado.
"""

from __future__ import annotations

import re
import unicodedata

_NUMBERS = {
    "um": 1, "uma": 1, "primeiro": 1, "dois": 2, "duas": 2, "tres": 3, "quatro": 4,
    "cinco": 5, "seis": 6, "sete": 7, "sette": 7, "oito": 8, "nove": 9, "dez": 10,
    "onze": 11, "doze": 12, "treze": 13, "catorze": 14, "quatorze": 14, "quinze": 15,
    "dezaseis": 16, "dezasseis": 16, "dezesseis": 16, "dezeseis": 16,
    "dezasete": 17, "dezassete": 17, "dezessete": 17, "dezesete": 17, "dezoito": 18,
    "dezanove": 19, "dezenove": 19, "vinte": 20, "trinta": 30, "quarenta": 40,
    "cincoenta": 50, "cinquenta": 50, "sessenta": 60, "setenta": 70, "settenta": 70,
    "oitenta": 80, "noventa": 90, "cem": 100, "cento": 100, "duzentos": 200,
    "trezentos": 300, "quatrocentos": 400, "quinhentos": 500, "seiscentos": 600,
    "setecentos": 700, "settecentos": 700, "oitocentos": 800, "novecentos": 900,
}
_MONTHS = {
    "janeiro": 1, "fevereiro": 2, "fevreiro": 2, "marco": 3, "abril": 4, "maio": 5,
    "junho": 6, "julho": 7, "agosto": 8, "setembro": 9, "septembro": 9, "outubro": 10,
    "novembro": 11, "dezembro": 12,
}
_NUMERIC = re.compile(r"\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b")
_ISO = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?")


def _fold(text: str) -> str:
    normalized = unicodedata.normalize("NFKD", text or "")
    return "".join(c for c in normalized if not unicodedata.combining(c)).lower()


def _value(tokens: list[str]) -> int | None:
    total = current = 0
    seen = False
    for token in tokens:
        if token == "mil":
            current = (current or 1) * 1000
            total += current
            current = 0
            seen = True
        elif token in _NUMBERS:
            current += _NUMBERS[token]
            seen = True
        elif token.isdigit():
            current += int(token)
            seen = True
    return total + current if seen else None


def _is_number(token: str) -> bool:
    return token in _NUMBERS or token == "mil" or token.isdigit()


def _run_before(tokens: list[str], index: int) -> list[str]:
    run: list[str] = []
    i = index - 1
    while i >= 0 and (_is_number(tokens[i]) or (tokens[i] == "e" and run)):
        run.insert(0, tokens[i])
        i -= 1
    while run and run[0] == "e":
        run.pop(0)
    return run


def _run_after(tokens: list[str], index: int) -> list[str]:
    run: list[str] = []
    i = index + 1
    while i < len(tokens) and (_is_number(tokens[i]) or (tokens[i] == "e" and i + 1 < len(tokens) and _is_number(tokens[i + 1]))):
        run.append(tokens[i])
        i += 1
    return run


def parse_pt_datetime(text: str | None) -> dict | None:
    """{year, month, day, hour, minute} ou None se nada foi reconhecido."""
    if not text or not str(text).strip():
        return None
    raw = str(text)
    iso = _ISO.search(raw)
    if iso:
        return {"year": int(iso.group(1)), "month": int(iso.group(2)), "day": int(iso.group(3)),
                "hour": int(iso.group(4)) if iso.group(4) else None,
                "minute": int(iso.group(5)) if iso.group(5) else None}
    numeric = _NUMERIC.search(raw)
    result: dict = {"year": None, "month": None, "day": None, "hour": None, "minute": None}
    if numeric:
        result.update(day=int(numeric.group(1)), month=int(numeric.group(2)), year=int(numeric.group(3)))
    folded = _fold(raw)
    # Assentos antigos escrevem centenas compostas como «oito centos».
    folded = re.sub(r"\b(seis|sette|sete|oito|nove)\s+centos\b", r"\1centos", folded)
    tokens = re.findall(r"[a-z]+|\d+", folded)

    if result["year"] is None:
        digits = [int(t) for t in tokens if t.isdigit() and 1000 <= int(t) <= 2100]
        if digits:
            result["year"] = digits[0]
        elif "mil" in tokens:
            i = tokens.index("mil")
            start = i - 1 if i > 0 and tokens[i - 1] in _NUMBERS else i
            run = tokens[start:i + 1] + _run_after(tokens, i)
            year = _value(run)
            if year and 1000 <= year <= 2100:
                result["year"] = year
    if result["month"] is None:
        result["month"] = next((_MONTHS[t] for t in tokens if t in _MONTHS), None)
    if result["day"] is None:
        for i, token in enumerate(tokens):
            if token in ("dia", "dias"):
                day = _value(_run_before(tokens, i)) or _value(_run_after(tokens, i))
                if day and 1 <= day <= 31:
                    result["day"] = day
                    break
    for i, token in enumerate(tokens):
        if token in ("hora", "horas"):
            hour = _value(_run_before(tokens, i))
            if hour is None or not 0 <= hour <= 12 + 12:
                continue
            tail = tokens[i + 1:i + 6]
            if any(t in ("tarde", "noite") for t in tail) and hour < 12:
                hour += 12
            result["hour"] = hour % 24
            if "meia" in tail[:2]:
                result["minute"] = 30
            elif "quarto" in tail[:3]:
                result["minute"] = 15
            break
    if result["hour"] is None:
        for i in range(len(tokens) - 1):
            if tokens[i] == "meio" and tokens[i + 1] == "dia":
                result["hour"] = 12
            elif tokens[i] == "meia" and tokens[i + 1] == "noite":
                result["hour"] = 0
    if all(value is None for value in result.values()):
        return None
    return result
