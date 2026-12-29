"""Cálculo de parentesco sobre filiações orientadas de filho para progenitor."""
from __future__ import annotations

from collections import defaultdict, deque
from collections.abc import Iterable, Iterator
from itertools import islice
from typing import Literal

Mode = Literal["genealogical", "biological", "adoptive"]
PARENT_TYPES = frozenset({"biological", "adopted", "unknown"})
MODE_TYPES = {"genealogical": PARENT_TYPES, "biological": {"biological"}, "adoptive": {"biological", "adopted"}}
ANCESTOR_TERMS = ("Pai", "Avô", "Bisavô", "Trisavô", "Tetravô", "Pentavô", "Hexavô", "Heptavô")
FEMALE_ANCESTORS = ("Mãe", "Avó", "Bisavó", "Trisavó", "Tetravó", "Pentavó", "Hexavó", "Heptavó")
DESCENDANT_TERMS = ("Filho", "Neto", "Bisneto", "Trisneto", "Tetraneto", "Pentaneto", "Hexaneto", "Heptaneto")


def _reachable(start: str, adjacency: dict[str, set[tuple[str, str]]]) -> set[str]:
    visited = {start}
    pending = [start]
    while pending:
        for person, _ in adjacency.get(pending.pop(), ()):
            if person not in visited:
                visited.add(person)
                pending.append(person)
    return visited


def _paths(reference: str, target: str, edges: Iterable[dict], mode: Mode) -> Iterator[tuple]:
    """Percorre caminhos simples pelo número de elos, subindo e depois descendo.

    Um caminho termina no primeiro ponto em que os dois ramos se encontram. A
    travessia evita repetir a mesma subida e descida para ancestrais acima dele.
    O consumidor pode interromper a busca no fim da página solicitada.
    """
    if reference == target:
        if mode != "adoptive":
            yield (reference,), (), 0, 0, 0
        return
    parents = defaultdict(set)
    children = defaultdict(set)
    for edge in edges:
        category, kind = edge["category"], edge["type"]
        a, b = edge["person_id"], edge["related_person_id"]
        if category == "parent_child" and kind in MODE_TYPES[mode] and a != b:
            parents[a].add((b, kind))
            children[b].add((a, kind))

    mine, theirs = _reachable(reference, parents), _reachable(target, parents)
    common = mine & theirs
    if not common:
        return
    # Elimina ramos ascendentes que não alcançam nenhum ancestral comum.
    useful = set(common)
    pending = list(common)
    while pending:
        for child, _ in children.get(pending.pop(), ()):
            if child in mine and child not in useful:
                useful.add(child)
                pending.append(child)
    up = {node: sorted(pair for pair in parents[node] if pair[0] in useful) for node in useful}
    down = {node: sorted(pair for pair in children[node] if pair[0] in theirs) for node in theirs}
    shared_parents = {person for person, _ in parents[reference]} & {person for person, _ in parents[target]}
    complete_parents = len({person for person, _ in parents[reference]}) >= 2 and len({person for person, _ in parents[target]}) >= 2
    queue = deque([((reference,), (), None)])
    while queue:
        path, types, peak = queue.popleft()
        node = path[-1]
        if node == target:
            if mode == "adoptive" and "adopted" not in types:
                continue
            m = len(types) if peak is None else peak
            n = len(types) - m
            yield path, types, m, n, len(shared_parents) if complete_parents else 0
            continue
        if peak is None:
            queue.extend(((*path, person), (*types, kind), None) for person, kind in up.get(node, ()) if person not in path)
        if node in common or peak is not None:
            meeting = len(types) if peak is None else peak
            queue.extend(((*path, person), (*types, kind), meeting) for person, kind in down.get(node, ()) if person not in path)


def _gendered(male: str, female: str, sex: str | None) -> str:
    return male if sex == "masculino" else female if sex == "feminino" else f"{male} / {female.lower()}"


def classify(m: int, n: int, sex: str | None, shared_parents: int) -> tuple[str, str, int | None]:
    """Classifica a segunda pessoa em relação à primeira."""
    if m == n == 0:
        return "same_person", "Mesma pessoa", None
    if m == 0 or n == 0:
        depth = max(m, n)
        if n == 0:
            label = _gendered(ANCESTOR_TERMS[depth - 1], FEMALE_ANCESTORS[depth - 1], sex) if depth <= len(ANCESTOR_TERMS) else f"Ascendente de {depth} gerações"
            return "ancestor", label, None
        if depth <= len(DESCENDANT_TERMS):
            male = DESCENDANT_TERMS[depth - 1]
            label = _gendered(male, f"{male[:-1]}a", sex)
        else:
            label = f"Descendente de {depth} gerações"
        return "descendant", label, None
    if m == n == 1:
        if shared_parents == 1:
            return "half_sibling", _gendered("Meio-irmão", "Meia-irmã", sex), None
        return "sibling", _gendered("Irmão", "Irmã", sex), None
    if min(m, n) == 1:
        depth = abs(m - n)
        if n == 1:
            labels = {1: ("Tio", "Tia"), 2: ("Tio-avô", "Tia-avó"), 3: ("Tio-bisavô", "Tia-bisavó")}
            kind = "aunt_uncle"
        else:
            labels = {1: ("Sobrinho", "Sobrinha"), 2: ("Sobrinho-neto", "Sobrinha-neta"), 3: ("Sobrinho-bisneto", "Sobrinha-bisneta")}
            kind = "niece_nephew"
        label = _gendered(*labels.get(depth, labels[1]), sex)
        return kind, label if depth in labels else f"{label} com {depth} gerações de diferença", None
    degree, difference = min(m, n) - 1, abs(m - n)
    label = f"{_gendered('Primo', 'Prima', sex)} de {degree}º grau"
    if difference:
        label += f", com {difference} {'geração' if difference == 1 else 'gerações'} de diferença"
    return "cousin", label, degree


def calculate_relationship(reference: str, target: str, edges: Iterable[dict], *, mode: Mode = "genealogical",
                           sex: str | None = None, offset: int = 0, limit: int = 20) -> dict:
    def format_path(item: tuple) -> dict:
        path, types, m, n, shared = item
        kind, label, degree = classify(m, n, sex, shared)
        return {"kind": kind, "label": label, "degree": degree, "distance_a": m, "distance_b": n,
                "generational_difference": abs(m - n), "common_ancestor_id": path[m],
                "path": list(path), "link_types": list(types), "mode": mode, "adoptive": "adopted" in types}

    paths = _paths(reference, target, edges, mode)
    primary = next(paths, None)
    if primary is None:
        return {"primary": None, "alternatives": [], "total": 0, "has_more": False}
    skipped = sum(1 for _ in islice(paths, offset))
    page = list(islice(paths, limit + 1))
    return {"primary": format_path(primary), "alternatives": [format_path(row) for row in page[:limit]],
            "total": 1 + skipped + len(page), "has_more": len(page) > limit}
