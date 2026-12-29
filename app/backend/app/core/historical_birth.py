"""Classificação editorial de filiação tal como declarada no assento."""
import re
import unicodedata
from typing import Literal

HistoricalBirthStatus = Literal["legitimate", "natural", "illegitimate", "exposed", "unknown", "not_stated"]
BIRTH_STATUS_LABELS = {
    "legitimate": "Legítimo(a)", "natural": "Natural", "illegitimate": "Ilegítimo(a)",
    "exposed": "Exposto(a)", "unknown": "Incógnito(a)", "not_stated": "Não declarado",
}


def historical_birth_status(value: str | None) -> str | None:
    if not value or not isinstance(value, str):
        return None
    if value in BIRTH_STATUS_LABELS:
        return value
    text = "".join(ch for ch in unicodedata.normalize("NFKD", value.casefold()) if not unicodedata.combining(ch))
    for pattern, status in (
        (r"\bnao declarad[oa]\b", "not_stated"), (r"\bilegitim[oa]\b", "illegitimate"),
        (r"\blegitim[oa]\b", "legitimate"), (r"\bexpost[oa]\b", "exposed"),
        (r"\b(?:incognit[oa]|desconhecid[oa])\b", "unknown"), (r"\bnatural\b", "natural"),
    ):
        if re.fullmatch(rf"\s*(?:(?:filh[oa]|crianca)\s+)?{pattern}\s*[.!]?\s*", text):
            return status
    return None
