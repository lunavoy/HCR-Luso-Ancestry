"""Interpretação de palavras, independente de estrutura e geometria.

O exame do documento físico (folha, conservação, danos) pertence à Perícia:
ver core/pericia.py.
"""
from typing import Literal

ENTITY_TYPES = Literal["person_name", "place_name", "address", "date", "occupation", "relationship", "organization", "other"]
