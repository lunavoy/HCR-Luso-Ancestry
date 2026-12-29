"""Contrato documental (docs/human/algorithms/segmentacao-semantica.md).

Área é um polígono com limite próprio (no banco, `regions`). O registro
paroquial é a área inteira de um batismo, casamento ou óbito (função `record`);
o tipo vem dos metadados do livro. Parágrafo principal (`main_text`, exigido:
nele estão o nome, a data e o local), número, título, assinatura, selo e notas
são sub-áreas, com linhas e palavras próprias. A associação
explícita não altera geometria nem depende de parent_id ou proximidade. Unidades
podem atravessar páginas, e elementos de contexto permanecem sem vínculo a assentos.
Detecção, classificação, associação e validação são operações distintas.
"""


PAGE_COMPONENTS = frozenset({"page_number", "folio_number", "page_heading", "page_annotation"})
BOOK_COMPONENTS = frozenset({"cover_title", "book_metadata", "prefatory_note"})
BOOK_UNITS = frozenset({"opening_term", "closing_term", "book_index"})
GENEALOGICAL_TYPES = frozenset({"baptism", "marriage", "death", "baptism_record", "marriage_record", "death_record"})
RECORD_TYPE_ALIASES = {"baptism_record": "baptism", "marriage_record": "marriage", "death_record": "death"}


def resolve_memberships(annotations, previous_regions, record_types):
    """Validate before writes. Omitted IDs retain old links; explicit null unlinks.

    Neither parent_id nor polygons constitute evidence of documentary membership.
    Returns only membership; geometry is left untouched.
    """
    result = {}
    for ann in annotations:
        if ann.type not in {"region", "record"}:
            continue
        previous = previous_regions.get(ann.id, {})
        kind = ann.region_type if ann.region_type is not None else previous.get("region_type")
        if ann.type == "record":
            target = ann.record_id or ann.continues_record_id or ann.id
        else:
            target = ann.record_id if "record_id" in ann.model_fields_set else previous.get("record_id")
        if target and target not in record_types:
            raise ValueError("A unidade documental precisa pertencer ao livro.")
        if target and kind in PAGE_COMPONENTS | BOOK_COMPONENTS:
            raise ValueError("Componentes de página ou livro devem permanecer sem vínculo a um registro.")
        if target and kind in BOOK_UNITS and record_types[target] != kind:
            raise ValueError("O componente deve pertencer à unidade documental do mesmo tipo.")
        if ann.record_id and ann.continues_record_id and ann.record_id != ann.continues_record_id:
            raise ValueError("Os vínculos de registro e continuação são conflitantes.")
        result[ann.id] = target
    return result


def composition_issues(record_type, regions):
    """Drafts may be incomplete; verified genealogical units need main text."""
    if record_type in GENEALOGICAL_TYPES and not any(r.get("region_type") == "main_text" for r in regions):
        return ["O registro paroquial precisa de um parágrafo principal (main_text) associado antes da validação: é nele que estão o nome, a data e o local. Assinaturas, selos e notas continuam sub-áreas próprias e não o substituem."]
    return []
