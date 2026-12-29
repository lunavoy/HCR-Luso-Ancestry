"""Navegação de uma pessoa por vez e comparação de identidades do acervo."""
from __future__ import annotations

from collections import defaultdict
from datetime import date
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import APIRouter, Depends, HTTPException, Query
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from supabase_auth.types import User

from . import persons
from .pages import _client, _gather, _select_in
from .records import _record_pages
from ..core.archive_access import ensure_visible_record, visible_document_ids
from ..core.auth import current_user, is_workspace_admin
from ..core.contribution_rules import MARRIAGE_PERSON_ROLES, CONTEXT_NAME_FIELDS
from ..core.genealogy import MODE_TYPES, PARENT_TYPES, Mode, calculate_relationship
from ..core.historical_birth import historical_birth_status
from ..core.historical_dates import HistoricalDate

router = APIRouter(prefix="/api/genealogy", tags=["genealogia"])

BAPTISM_FIELDS = {
    "referred": "baptized_given_name", "father": "father_name", "mother": "mother_name",
    "paternal_grandfather": "paternal_grandfather", "paternal_grandmother": "paternal_grandmother",
    "maternal_grandfather": "maternal_grandfather", "maternal_grandmother": "maternal_grandmother",
    "godfather": "godfather_name", "godmother": "godmother_name",
}
MARRIAGE_FIELDS = {
    role: tuple(field for field, (_, candidate) in MARRIAGE_PERSON_ROLES.items() if candidate == role)
    for _, role in MARRIAGE_PERSON_ROLES.values()
}
CLAIM_FIELDS = set(BAPTISM_FIELDS.values()) | set(MARRIAGE_PERSON_ROLES) | {
    "legitimacy_status", "birth_datetime", "family_residence", "place", "event_datetime", "person_kinship", "deceased_name", "person_name",
} | set(CONTEXT_NAME_FIELDS)
SOCIAL_LABELS = {
    "grandparent_of": ("Avô ou avó", "Neto ou neta"),
    "sibling_of": ("Irmão ou irmã", "Irmão ou irmã"),
    "uncle_of": ("Tio ou tia", "Sobrinho ou sobrinha"),
    "maternal_uncle_of": ("Tio ou tia materna", "Sobrinho ou sobrinha"),
    "paternal_uncle_of": ("Tio ou tia paterna", "Sobrinho ou sobrinha"),
    "cousin_of": ("Primo ou prima", "Primo ou prima"),
    "family_member_of": ("Familiar", "Familiar"),
    "godparent_of": ("Padrinho ou madrinha", "Afilhado ou afilhada"),
    "godfather": ("Padrinho", "Afilhado ou afilhada"), "godmother": ("Madrinha", "Afilhado ou afilhada"),
    "witness": ("Testemunha", "Pessoa testemunhada"), "guardian": ("Tutor ou tutora", "Pessoa sob tutela"),
    "employer": ("Empregador ou empregadora", "Empregado ou empregada"),
    "servant": ("Criado ou criada", "Senhor ou senhora"),
}
MISSING_SCHEMA = {"PGRST202", "PGRST205", "42P01", "42883"}


def _stable_id(*fields: str) -> str:
    return str(uuid5(NAMESPACE_URL, "luso/" + "/".join(fields)))


def _name_key(text: str | None) -> str:
    return persons._place_key((text or "").replace("_ ", "").replace("_", ""))


def _birth_kind(row: dict | None, legacy: str | None) -> str | None:
    if row and row.get("historical_birth_status"):
        return row["historical_birth_status"]
    return historical_birth_status((row or {}).get("text") or legacy)


def _source(row: dict | None, rid: str, text: str | None = None, *, meaning: str | None = None) -> dict:
    return {"record_id": rid, "mention_id": (row or {}).get("id"), "original_text": (row or {}).get("text") or text,
            "interpretation": meaning, "verification_status": "confirmed" if row else "documented"}


def _derived_edges(record: dict, content: dict, rows: list[dict], claims: dict, known: set) -> tuple[list[dict], dict | None]:
    """Usa os papéis das ocorrências que correspondem a uma marcação validada."""
    kind, rid = record["record_type"], record["id"]
    if kind not in {"baptism", "marriage", "death"}:
        return [], None
    accepted: dict[str, list[tuple[dict, dict | None]]] = defaultdict(list)
    for row in rows:
        role = row.get("role")
        if not row.get("person_id") or not role:
            continue
        if kind == "death":
            fields = ({"referred": "deceased_name", "father": "father_name", "mother": "mother_name"}.get(role),)
            if role in {"late_wife", "late_husband"}:
                fields = ("person_name",)
        else:
            fields = (BAPTISM_FIELDS.get(role),) if kind == "baptism" else MARRIAGE_FIELDS.get(role, ())
        fields = tuple(field for field in fields if field)
        if kind == "marriage" and role in {"late_wife", "late_husband"}:
            # Marcações antigas podem registrar o nome como «Outra pessoa».
            # Só use essa marcação quando ela identificar a mesma ocorrência.
            fields += ("person_name",)
        matching = next((claims[f] for f in fields if f in claims and (
            claims[f]["id"] == row.get("context_mention_id") or _name_key(claims[f].get("text")) == _name_key(row.get("name"))
        )), None)
        if matching or content.get("is_verified") and fields and not known.intersection(fields):
            accepted[role].append((row, matching))

    edges = []

    def pair(left_role: str, right_role: str, category: str, relation: str, parent_role: str | None = None) -> None:
        for left, left_claim in accepted[left_role]:
            for right, right_claim in accepted[right_role]:
                a, b = left["person_id"], right["person_id"]
                if a == b:
                    continue
                declared = persons._place_key((right_claim or {}).get("text"))
                natural_mother = kind == "baptism" and left_role == "referred" and right_role == "mother" and any(
                    title in declared for title in ("mae biologica", "genitora biologica"))
                relationship = "biological" if natural_mother else relation
                reciprocal = category == "couple"
                if reciprocal and a > b:
                    a, b = b, a
                parent_set = _stable_id("parent-set", a, rid) if category == "parent_child" else None
                evidence = _source(right_claim or left_claim, rid, f'{left["name"]} · {right["name"]}')
                edges.append({
                    "id": _stable_id("relationship", a, b, category, relationship, rid),
                    "person_id": a, "related_person_id": b, "category": category, "type": relationship,
                    "direction": "reciprocal" if reciprocal else "directed", "parent_role": parent_role,
                    "parent_set_id": parent_set, "status": evidence["verification_status"], "sources": [evidence],
                    "start_date": content.get("event_date") if relation == "marriage" and kind == "marriage" else None,
                    "end_date": content.get("event_date") if relation == "former_spouse" else None,
                })

    birth_status = None
    if kind == "baptism":
        legitimacy = claims.get("legitimacy_status")
        legacy_term = content.get("legitimacy_status") if content.get("is_verified") and "legitimacy_status" not in known else None
        code = _birth_kind(legitimacy, legacy_term)
        if code != "exposed":
            pair("referred", "mother", "parent_child", "unknown", "mother")
            if code != "natural":
                pair("referred", "father", "parent_child", "unknown", "father")
        for side, parent in (("maternal", "mother"), ("paternal", "father")):
            for elder in ("mother", "father"):
                if code != "exposed" and (code != "natural" or side == "maternal"):
                    pair(parent, f"{side}_grand{elder}", "parent_child", "unknown", elder)
        for sponsor in ("godfather", "godmother"):
            pair(sponsor, "referred", "social", sponsor)
        if code and accepted["referred"]:
            birth_evidence = claims.get("birth_datetime")
            birth_detail = birth_evidence.get("date_detail") if birth_evidence else None
            if not birth_detail and (birth_evidence or content.get("is_verified")):
                birth_detail = persons.record_birth_detail(content, persons.record_date_detail(content))
            relatives = {role: [row["person_id"] for row, _ in accepted[role]] for role in ("mother", "father")}
            birth_status = {
                **_source(legitimacy, rid, legacy_term), "kind": code, "status": "confirmed" if legitimacy else "documented",
                "people": [row["person_id"] for row, _ in accepted["referred"]], "parents": relatives,
                "birth_detail": birth_detail,
                "parish": (claims.get("parents_marriage_place") or {}).get("text") or content.get("parents_marriage_place")
                or (claims.get("family_residence") or {}).get("text") or content.get("place") or content.get("parish"),
            }
    elif kind == "death":
        for parent in ("mother", "father"):
            pair("referred", parent, "parent_child", "unknown", parent)
        for spouse in ("late_wife", "late_husband"):
            pair("referred", spouse, "couple", "marriage")
    else:
        pair("spouse_a", "spouse_b", "couple", "marriage")
        pair("spouse_a", "late_wife", "couple", "former_spouse")
        pair("spouse_b", "late_husband", "couple", "former_spouse")
        for spouse in ("spouse_a", "spouse_b"):
            for parent in ("mother", "father"):
                pair(spouse, f"{spouse}_{parent}", "parent_child", "unknown", parent)
    return list({edge["id"]: edge for edge in edges}.values()), birth_status


def _context_relationship_edges(rid: str, rows: list[dict], claims: dict) -> list[dict]:
    """Relações declaradas no trecho validado, sem inventar datas ou ancestrais."""
    identities = {row["context_mention_id"]: row for row in rows
                  if row.get("context_mention_id") and row.get("person_id")}
    edges = []
    for claim in claims.get("_relationships", []):
        subjects = claim.get("subjects") or []
        if len(subjects) < 2 or subjects[0] not in identities:
            continue
        for subject in subjects[1:]:
            if subject not in identities:
                continue
            left, right = identities[subjects[0]], identities[subject]
            a, b = left["person_id"], right["person_id"]
            if a == b:
                continue
            kind = claim["kinship"]
            category, direction, parent_role, parent_set = "other", "directed", None, None
            if kind == "spouse_of":
                category, kind, direction = "couple", "marriage", "reciprocal"
            elif kind in {"parent_of", "child_of"}:
                if kind == "parent_of":
                    a, b = b, a
                category, kind = "parent_child", "unknown"
                parent_set = _stable_id("parent-set", a, rid)
            elif kind == "grandchild_of":
                a, b, kind = b, a, "grandparent_of"
            elif kind == "godparent_of":
                category = "social"
            elif kind in {"sibling_of", "cousin_of", "family_member_of"}:
                direction = "reciprocal"
            if direction == "reciprocal":
                a, b = sorted((a, b))
            edges.append({"id": _stable_id("relationship", a, b, category, kind, rid),
                "person_id": a, "related_person_id": b, "category": category, "type": kind,
                "direction": direction, "parent_role": parent_role, "parent_set_id": parent_set,
                "status": "confirmed", "sources": [_source(claim, rid)],
                "start_date": None, "end_date": None})
    return edges


class ArchiveGraph:
    def __init__(self, user: User):
        self.user = user
        self.migration_pending = False
        self.checked_records: set[str] = set()
        self.records: dict[str, dict] = {}
        self.legacy_loaded: set[str] = set()
        self.people_loaded: set[str] = set()
        self.edges: dict[str, dict] = {}
        self.incident: dict[str, set[str]] = defaultdict(set)
        self.birth_status: dict[str, dict] = {}

    def load_records(self, ids: set[str]) -> None:
        missing = ids - self.checked_records
        rows = _select_in("records", "id", sorted(missing), "id,document_id,record_type")
        visible = visible_document_ids(self.user, [row["document_id"] for row in rows])
        self.records.update((row["id"], row) for row in rows if row["document_id"] in visible)
        self.checked_records.update(missing)

    def add_edges(self, rows: list[dict]) -> None:
        for edge in rows:
            eid = edge["id"]
            self.edges[eid] = edge
            self.incident[edge["person_id"]].add(eid)
            self.incident[edge["related_person_id"]].add(eid)

    def load_legacy(self, ids: set[str]) -> None:
        self.load_records(ids)
        missing = {rid for rid in ids - self.legacy_loaded if self.records.get(rid, {}).get("record_type") in {"baptism", "marriage", "death"}}
        if not missing:
            return
        ids = sorted(missing)
        actual = [rid for rid in ids if self.records[rid]["record_type"] == "baptism"]
        common, baptism, pages_by_record, mentions = _gather(
            lambda: _select_in("record_content", "record_id", ids, paginate=True),
            lambda: _select_in("baptism_record_content_expanded", "record_id", actual, paginate=True), lambda: _record_pages(ids),
            lambda: _select_in("record_persons", "record_id", ids, paginate=True),
        )
        contents = {row["record_id"]: row for row in common}
        for row in baptism:
            contents.setdefault(row["record_id"], {}).update(row)
        claims, known = persons._profile_context_claims([
            {"record_id": rid, "pages": pages_by_record.get(rid, [])} for rid in ids
        ], fields=CLAIM_FIELDS)
        by_record = defaultdict(list)
        for row in mentions:
            by_record[row["record_id"]].append(row)
        for rid in ids:
            edges, birth = _derived_edges(self.records[rid], contents.get(rid, {}), by_record[rid],
                                          claims.get(rid, {}), known.get(rid, set()))
            self.add_edges(edges)
            explicit = _context_relationship_edges(rid, by_record[rid], claims.get(rid, {}))
            for edge in explicit:
                if edge["id"] in self.edges:
                    prior = self.edges[edge["id"]]
                    edge = {**prior, "sources": prior["sources"] + edge["sources"]}
                self.add_edges([edge])
            if birth:
                self.birth_status[rid] = birth
        self.legacy_loaded.update(missing)

    def load_stored(self, ids: list[str]) -> None:
        if self.migration_pending:
            return
        try:
            out, incoming = _gather(
                lambda: _select_in("person_relationships", "person_id", ids, paginate=True),
                lambda: _select_in("person_relationships", "related_person_id", ids, paginate=True),
            )
        except APIError as exc:
            if exc.code not in MISSING_SCHEMA:
                raise
            self.migration_pending = True
            return
        rows = {edge["id"]: edge for edge in out + incoming}
        evidence = _select_in("relationship_assertions", "relationship_id", sorted(rows), paginate=True)
        self.load_records({source["record_id"] for source in evidence})
        grouped = defaultdict(list)
        for source in evidence:
            if source["record_id"] in self.records:
                grouped[source["relationship_id"]].append(source)
        edges = []
        for eid, sources in grouped.items():
            edge = rows[eid]
            if is_workspace_admin(self.user):
                status = edge["status"]
            else:
                statuses = {row["verification_status"] for row in sources}
                status = next(kind for kind in ("confirmed", "documented", "inferred", "disputed") if kind in statuses)
            edges.append({**edge, "status": status, "sources": sources})
        self.add_edges(edges)

    def load_people(self, ids: set[str]) -> None:
        unseen = ids - self.people_loaded
        if not unseen:
            return
        rows = _select_in("record_persons", "person_id", sorted(unseen), "record_id,person_id", paginate=True)
        self.load_legacy({row["record_id"] for row in rows})
        self.load_stored(sorted(unseen))
        self.people_loaded.update(unseen)

    def for_person(self, pid: str) -> list[dict]:
        return [self.edges[eid] for eid in sorted(self.incident[pid])]

    def ancestors(self, roots: set[str], types: set | frozenset) -> None:
        pending, visited = roots, set()
        while pending:
            self.load_people(pending)
            visited.update(pending)
            pending = {edge["related_person_id"] for pid in pending for edge in self.for_person(pid)
                       if edge["person_id"] == pid and edge["category"] == "parent_child" and edge["type"] in types
                       and edge["status"] in {"documented", "confirmed"}} - visited


def _person_names(ids: set[str], user: User, *, vital_dates: bool = False) -> dict[str, dict]:
    return {row["id"]: row for row in persons.person_name_summaries(sorted(ids), user, vital_dates=vital_dates)}


def _other(edge: dict, person: str) -> str:
    return edge["related_person_id"] if edge["person_id"] == person else edge["person_id"]


def _parent_sets(parent_edges: list[dict], people: dict[str, dict], stored: dict[str, dict]) -> list[dict]:
    grouped = defaultdict(list)
    for edge in parent_edges:
        grouped[edge["parent_set_id"]].append(edge)
    results, seen = [], set()
    order = {"mother": 0, "father": 1, None: 2}
    sort = lambda entry: (not stored.get(entry[0], {}).get("is_primary"), entry[0] not in stored, entry[0])
    for set_id, edges in sorted(grouped.items(), key=sort):
        meta = stored.get(set_id, {})
        parents = [{"person": people[edge["related_person_id"]], "role": edge.get("parent_role"), "type": edge["type"],
                    "relationship_id": edge["id"], "status": edge["status"], "sources": edge["sources"]} for edge in edges]
        parents.sort(key=lambda parent: (order[parent["role"]], parent["person"]["name"], parent["person"]["id"]))
        signature = tuple((row["person"]["id"], row["role"], row["type"]) for row in parents)
        if signature in seen:
            continue
        seen.add(signature)
        results.append({"id": set_id, "label": meta.get("label") or "Filiação documentada", "primary": not results, "parents": parents})
    return results


def _inferred_marriages(statuses: list[dict], graph: ArchiveGraph) -> list[dict]:
    proposed = {}
    for status in statuses:
        if status["kind"] != "legitimate":
            continue
        relatives = status["parents"]
        if len(relatives["mother"]) != 1 or len(relatives["father"]) != 1:
            continue
        parents = tuple(sorted({relatives["mother"][0], relatives["father"][0]}))
        if len(parents) != 2:
            continue
        try:
            detail = HistoricalDate.model_validate(status["birth_detail"]) if status["birth_detail"] else None
        except ValidationError:
            detail = None
        before = detail.anchor.isoformat() if detail and detail.anchor and detail.qualifier == "on" else None
        current = proposed.get(parents)
        if not current or (before and (not current["before"] or before < current["before"])):
            proposed[parents] = {"before": before, "before_precision": detail.precision if before else None,
                                 "parish": status["parish"], "source_record_id": status["record_id"],
                                 "parent_ids": list(parents), "status": "inferred"}
    if proposed:
        graph.load_people({person_id for couple in proposed for person_id in couple})
    documented = {tuple(sorted((edge["person_id"], edge["related_person_id"]))) for edge in graph.edges.values()
                  if edge["type"] == "marriage" and edge["status"] in {"confirmed", "documented"}}
    return [value for couple, value in proposed.items() if couple not in documented]


@router.get("/people/{person_id}")
def person_branch(person_id: UUID, user: User = Depends(current_user), laterais: bool = False) -> dict:
    pid = str(person_id)
    graph = ArchiveGraph(user)
    graph.load_people({pid})
    edges = graph.for_person(pid)
    parent_ids = {edge["related_person_id"] for edge in edges
                  if edge["category"] == "parent_child" and edge["person_id"] == pid}
    previews = {parent_id: [edge for edge in graph.for_person(parent_id)
                           if edge["category"] == "parent_child" and edge["person_id"] == parent_id]
                for parent_id in parent_ids}
    preview_edges = [edge for links in previews.values() for edge in links]
    people = _person_names({pid, *(_other(edge, pid) for edge in edges),
                            *(edge["related_person_id"] for edge in preview_edges)}, user, vital_dates=True)
    if pid not in people:
        raise HTTPException(404, "Pessoa sem fonte acessível.")
    edges = [edge for edge in edges if _other(edge, pid) in people]
    parent_edges = [edge for edge in edges if edge["category"] == "parent_child" and edge["person_id"] == pid]
    set_ids = sorted({edge["parent_set_id"] for edge in parent_edges + preview_edges if edge["parent_set_id"]})
    stored_sets = {} if graph.migration_pending else {row["id"]: row for row in _select_in("genealogy_parent_sets", "id", set_ids)}
    parent_sets = _parent_sets(parent_edges, people, stored_sets)
    ancestor_preview = {parent_id: _parent_sets([edge for edge in links if edge["related_person_id"] in people], people, stored_sets)
                        for parent_id, links in previews.items() if parent_id in people and links}
    groups = defaultdict(list)
    for edge in edges:
        other = _other(edge, pid)
        category, kind = edge["category"], edge["type"]
        if category == "parent_child" and edge["person_id"] == pid:
            continue
        key = "children" if category == "parent_child" else "partners" if category == "couple" else "social"
        labels = SOCIAL_LABELS.get(kind)
        groups[key].append({"person": people[other], "type": kind, "category": category, "role": edge.get("parent_role"),
                            "label": labels[int(edge["person_id"] == pid)] if labels else None,
                            "focus_label": labels[int(edge["person_id"] != pid)] if labels else None,
                            "relationship_id": edge["id"], "sources": edge["sources"], "status": edge["status"],
                            "start_date": edge.get("start_date"), "end_date": edge.get("end_date")})
    statuses = [row for row in graph.birth_status.values() if pid in row["people"]]
    evidence = [row for row in graph.birth_status.values() if pid in {p for group in row["parents"].values() for p in group}]
    inferred, own_marriages = _inferred_marriages(statuses, graph), _inferred_marriages(evidence, graph)
    co_parents = {}
    children_by_partner = defaultdict(set)
    for edge in edges:
        if edge["category"] != "parent_child" or edge["related_person_id"] != pid or edge["status"] not in {"confirmed", "documented"}:
            continue
        for other_edge in graph.for_person(edge["person_id"]):
            other = other_edge["related_person_id"]
            if (other != pid and other_edge["category"] == "parent_child" and other_edge["person_id"] == edge["person_id"]
                    and other_edge["parent_set_id"] == edge["parent_set_id"] and other_edge["status"] in {"confirmed", "documented"}):
                co_parents[other] = other_edge["sources"]
                children_by_partner[other].add(edge["person_id"])
    spouse_ids = {other for item in own_marriages for other in item["parent_ids"] if other != pid}
    sibling_ids = set()
    if laterais and parent_ids:
        graph.load_people(parent_ids & people.keys())
        sibling_ids = {edge["person_id"] for parent in parent_ids & people.keys() for edge in graph.for_person(parent)
                       if edge["category"] == "parent_child" and edge["related_person_id"] == parent
                       and edge["person_id"] != pid and edge["status"] in {"confirmed", "documented"}}
    missing = (spouse_ids | co_parents.keys() | sibling_ids) - people.keys()
    if missing:
        people.update(_person_names(missing, user, vital_dates=True))
    for item in own_marriages:
        item["partner"] = people.get(next(other for other in item["parent_ids"] if other != pid))
    return {"person": people[pid], "parent_sets": parent_sets, "ancestor_preview": ancestor_preview, "children": groups["children"],
            "partners": groups["partners"], "social": [link for link in groups["social"] if link["type"] != "witness"],
            "relationships": edges, "children_by_partner": {key: sorted(ids) for key, ids in children_by_partner.items()},
            "co_parents": [{"person": people[other], "type": "co_parent", "label": "Filhos em comum",
                            "relationship_id": _stable_id("co-parent", *sorted((pid, other))), "sources": sources}
                           for other, sources in sorted(co_parents.items()) if other in people],
            "siblings": [{"person": people[other], "type": "sibling", "relationship_id": _stable_id("sibling", pid, other)}
                         for other in sorted(sibling_ids) if other in people] if laterais else None,
            "birth_status": [{key: value for key, value in status.items() if key not in ("people", "parents", "birth_detail")}
                             for status in statuses], "inferred_parent_marriage": inferred[0] if inferred else None,
            "inferred_marriages": own_marriages,
            "migration_pending": graph.migration_pending}


@router.get("/relationship")
def compare_relationship(reference: UUID, target: UUID, mode: Mode = "genealogical",
                         offset: int = Query(0, ge=0), limit: int = Query(15, ge=1, le=50),
                         user: User = Depends(current_user)) -> dict:
    a, b = str(reference), str(target)
    people = _person_names({a, b}, user)
    if a not in people or b not in people:
        raise HTTPException(404, "Pessoa sem fonte acessível.")
    graph = ArchiveGraph(user)
    graph.ancestors({a, b}, MODE_TYPES[mode])
    return _comparison(graph, people, a, b, mode, offset, limit, user)


def _comparison(graph, people, a, b, mode, offset, limit, user):
    edges = [edge for edge in graph.edges.values() if edge["status"] in {"documented", "confirmed"}]
    target_sex = people[b].get("sex")
    if not target_sex:
        roles = {edge.get("parent_role") for edge in edges if edge["category"] == "parent_child" and edge["related_person_id"] == b} - {None}
        target_sex = "feminino" if roles == {"mother"} else "masculino" if roles == {"father"} else None
    result = calculate_relationship(a, b, edges, mode=mode, sex=target_sex, offset=offset, limit=limit)
    if mode == "genealogical" and a != b:
        direct = next((edge for edge in edges if edge["category"] == "couple"
                       and {edge["person_id"], edge["related_person_id"]} == {a, b}), None)
        inferred = None if direct else next((status for status in graph.birth_status.values()
                    if status["kind"] == "legitimate" and all(len(status["parents"][role]) == 1 for role in ("mother", "father"))
                    and {person for group in status["parents"].values() for person in group} == {a, b}), None)
        parents_by_child = defaultdict(dict)
        for edge in edges:
            if edge["category"] == "parent_child" and edge["related_person_id"] in {a, b}:
                parents_by_child[(edge["person_id"], edge["parent_set_id"])][edge["related_person_id"]] = edge["sources"]
        shared = next((sources for sources in parents_by_child.values() if {a, b} == sources.keys()), None)
        if direct or inferred or shared:
            label = "Ex-cônjuge" if direct and direct["type"] == "former_spouse" else "Cônjuge"
            if inferred:
                label += " · Casamento inferido"
            if not (direct or inferred):
                label = "Filhos em comum"
            evidence = direct["sources"] if direct else (shared or {}).get(a, [])
            path = {"kind": "couple" if direct or inferred else "co_parent", "label": label, "distance_a": 0, "distance_b": 0,
                    "common_ancestor_id": None, "path": [a, b], "mode": mode,
                    "source_record_id": inferred["record_id"] if inferred else (evidence[0]["record_id"] if evidence else None)}
            previous = result["primary"]
            result = {**result, "primary": path, "total": result["total"] + 1,
                      "alternatives": ([previous] if previous and not offset else []) + result["alternatives"]}
    ids = {pid for path in [result["primary"], *result["alternatives"]] if path for pid in path["path"]} - people.keys()
    people.update(_person_names(ids, user))
    return {**result, "people": people}


class RelationshipIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    person_id: UUID
    related_person_id: UUID
    category: Literal["parent_child", "couple", "social", "legal", "other"]
    type: str = Field(min_length=1, max_length=80)
    direction: Literal["directed", "reciprocal"] = "directed"
    parent_role: Literal["mother", "father"] | None = None
    parent_set_id: UUID | None = None
    parent_set_label: str | None = Field(None, min_length=1, max_length=120)
    record_id: UUID
    mention_id: UUID | None = None
    original_text: str | None = Field(None, min_length=1, max_length=4000)
    start_date: date | None = None
    end_date: date | None = None
    status: Literal["documented", "confirmed", "inferred", "disputed"] = "confirmed"
    interpretation: str | None = Field(None, max_length=4000)
    historical_term: str | None = Field(None, max_length=160)
    notes: str | None = Field(None, max_length=4000)


@router.post("/relationships", status_code=201)
def save_relationship(payload: RelationshipIn, user: User = Depends(current_user)) -> dict:
    if not is_workspace_admin(user):
        raise HTTPException(403, "A administração é responsável por editar os vínculos.")
    a, b, rid = str(payload.person_id), str(payload.related_person_id), str(payload.record_id)
    if a == b:
        raise HTTPException(422, "Selecione duas pessoas diferentes.")
    if payload.start_date and payload.end_date and payload.start_date > payload.end_date:
        raise HTTPException(422, "O vínculo precisa terminar depois de começar.")
    if payload.category == "parent_child":
        if payload.type not in PARENT_TYPES | {"step", "guardianship", "foster"} or payload.direction != "directed":
            raise HTTPException(422, "Escolha uma natureza de filiação e a orientação filho–progenitor.")
        if payload.type in PARENT_TYPES and payload.status in {"documented", "confirmed"}:
            graph = ArchiveGraph(user)
            graph.ancestors({b}, PARENT_TYPES)
            if a in graph.people_loaded:
                raise HTTPException(422, "O vínculo fecharia um ciclo de filiação.")
    elif payload.parent_role or payload.parent_set_id or payload.parent_set_label:
        raise HTTPException(422, "Selecione um conjunto de pais somente para vínculos de filiação.")
    ensure_visible_record(user, rid)
    occurrences = {row["person_id"]: row["name"] for row in _select_in("record_persons", "record_id", [rid], "person_id,name", paginate=True)}
    if a not in occurrences or b not in occurrences:
        raise HTTPException(422, "Associe um assento que identifique as duas pessoas.")
    mention = _select_in("record_field_mentions", "id", [str(payload.mention_id)], "record_id,text") if payload.mention_id else []
    if payload.mention_id and (not mention or mention[0]["record_id"] != rid):
        raise HTTPException(422, "O trecho precisa pertencer ao assento selecionado.")
    link = payload.model_dump(mode="json", include={"person_id", "related_person_id", "category", "type", "parent_role",
                              "parent_set_id", "parent_set_label", "direction", "start_date", "end_date", "status"})
    if payload.category == "couple" or payload.direction == "reciprocal":
        link["person_id"], link["related_person_id"] = sorted((a, b))
        link["direction"] = "reciprocal"
    if payload.parent_set_label and not payload.parent_set_id:
        link["parent_set_id"] = _stable_id("parent-set", a, payload.parent_set_label.casefold())
    source = payload.model_dump(mode="json", include={"record_id", "mention_id", "interpretation", "historical_term", "notes"})
    source["original_text"] = mention[0]["text"] if mention else payload.original_text or f"{occurrences[a]} · {occurrences[b]}"
    try:
        result = _client().rpc("save_genealogy_relationship", {"p_link": link, "p_source": source, "p_actor": str(user.id)}).execute()
    except APIError as exc:
        if exc.code in MISSING_SCHEMA:
            raise HTTPException(503, "Aplique a migração 072 para cadastrar vínculos genealógicos.") from exc
        if exc.code in {"23514", "23503", "23505"}:
            raise HTTPException(422, exc.message) from exc
        raise
    return {"id": result.data}
