"""Nomes de coleções e livros, calculados a partir dos metadados.

Coleção = tipo de registro + local (sem datas):
    "Coleção de Batismos - Tinhela, Valpaços, Vila Real"
Livro = período dentro da coleção, sem repetir "registos de":
    "Batismos de 1903" · "Batismos de 1899–1910"
Ver docs/human/product/plano-colecoes-e-livros.md.
"""
from __future__ import annotations

BOOK_TYPE_ALIASES = {
    "batismo": "batismo", "baptism": "batismo", "batismos": "batismo",
    "casamento": "casamento", "marriage": "casamento", "casamentos": "casamento",
    "obito": "obito", "óbito": "obito", "death": "obito", "óbitos": "obito", "obitos": "obito",
}
TYPE_PLURAL = {"batismo": "Batismos", "casamento": "Casamentos", "obito": "Óbitos"}


def canonical_book_type(value: str | None) -> str | None:
    return BOOK_TYPE_ALIASES.get((value or "").strip().lower())


def _plural(book_type: str | None) -> str:
    return TYPE_PLURAL.get(canonical_book_type(book_type) or "", "Registos")


def location_label(parish: str | None, municipality: str | None, district: str | None) -> str:
    return ", ".join(part.strip() for part in (parish, municipality, district) if part and part.strip())


def collection_title(book_type: str | None, parish: str | None = "",
                     municipality: str | None = "", district: str | None = "") -> str:
    place = location_label(parish, municipality, district)
    return f"Coleção de {_plural(book_type)}" + (f" - {place}" if place else "")


def book_title(book_type: str | None, start_year: int | None, end_year: int | None) -> str | None:
    """Título do livro; None quando não há nenhum ano (o período é obrigatório)."""
    if start_year is None and end_year is None:
        return None
    start, end = start_year if start_year is not None else end_year, end_year if end_year is not None else start_year
    period = str(start) if start == end else f"{start}–{end}"
    return f"{_plural(book_type)} de {period}"
