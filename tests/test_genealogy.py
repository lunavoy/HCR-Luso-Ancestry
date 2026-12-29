import pytest

from app.backend.app.api.genealogy import _derived_edges, _inferred_marriages, _parent_sets
from app.backend.app.core.genealogy import calculate_relationship


def edge(child, parent, kind="biological", category="parent_child"):
    return {"person_id": child, "related_person_id": parent, "type": kind, "category": category}


def chain(child, ancestor, generations):
    ids = [child, *(f"{child}-ancestor-{i}" for i in range(1, generations)), ancestor]
    return [edge(a, b) for a, b in zip(ids, ids[1:])]


@pytest.mark.parametrize(("distance", "label"), [(1, "Pai"), (2, "Avô"), (3, "Bisavô"), (8, "Heptavô"), (34, "Ascendente de 34 gerações")])
def test_direct_relation_without_generation_limit(distance, label):
    edges = chain("child", "ancestor", distance)
    result = calculate_relationship("child", "ancestor", edges, sex="masculino")["primary"]
    assert (result["kind"], result["label"], result["distance_a"], result["distance_b"]) == ("ancestor", label, distance, 0)
    reverse = calculate_relationship("ancestor", "child", edges)["primary"]
    assert reverse["kind"] == "descendant"
    assert reverse["path"] == result["path"][::-1]


@pytest.mark.parametrize(("shared", "kind"), [(True, "sibling"), (False, "half_sibling")])
def test_siblings_and_pagination(shared, kind):
    edges = [edge("A", "father"), edge("A", "mother-a"), edge("B", "father"), edge("B", "mother-a" if shared else "mother-b")]
    result = calculate_relationship("A", "B", edges, limit=1)
    assert result["primary"]["kind"] == kind
    assert result["total"] == (2 if shared else 1)
    assert calculate_relationship("A", "B", edges, offset=100)["total"] == result["total"]


def test_avuncular_relation_is_directional():
    edges = chain("aunt", "ancestor", 1) + chain("nephew", "ancestor", 3)
    aunt = calculate_relationship("nephew", "aunt", edges, sex="feminino")["primary"]
    nephew = calculate_relationship("aunt", "nephew", edges, sex="masculino")["primary"]
    assert aunt["kind"] == "aunt_uncle" and aunt["label"] == "Tia-avó"
    assert nephew["kind"] == "niece_nephew" and nephew["label"] == "Sobrinho-neto"
    assert aunt["generational_difference"] == nephew["generational_difference"] == 2


@pytest.mark.parametrize(("a", "b", "degree", "difference"), [(2, 2, 1, 0), (2, 3, 1, 1), (16, 16, 15, 0)])
def test_cousins_have_computed_degree(a, b, degree, difference):
    paths = chain("A", "ancestor", a) + chain("B", "ancestor", b)
    result = calculate_relationship("A", "B", paths)["primary"]
    assert (result["degree"], result["generational_difference"]) == (degree, difference)


def test_multiple_common_ancestors_and_paths_alternative():
    edges = [edge("A", "first"), edge("A", "second"), edge("B", "third"), edge("B", "fourth")]
    edges += [edge(child, elder) for child in ("first", "second", "third", "fourth") for elder in ("older-one", "older-two")]
    first = calculate_relationship("A", "B", edges, limit=2)
    assert first["has_more"]
    rest = calculate_relationship("A", "B", edges, limit=20, offset=2)
    paths = [first["primary"], *first["alternatives"], *rest["alternatives"]]
    assert len({tuple(path["path"]) for path in paths}) == rest["total"] == 8
    assert {path["common_ancestor_id"] for path in paths} == {"older-one", "older-two"}


def test_adoption_social_and_disconnected_links():
    edges = [edge("A", "B", "adopted"), edge("B", "C", "godmother", "social"), edge("C", "D", "unknown")]
    assert calculate_relationship("A", "B", edges, mode="adoptive")["primary"]["adoptive"]
    assert calculate_relationship("A", "B", edges, mode="biological")["primary"] is None
    assert calculate_relationship("B", "C", edges)["primary"] is None
    assert calculate_relationship("A", "D", edges)["primary"] is None
    assert calculate_relationship("C", "D", edges)["primary"]["kind"] == "ancestor"


def test_cycles_yield_only_simple_paths():
    edges = [edge("A", "B"), edge("B", "A"), edge("B", "C")]
    result = calculate_relationship("A", "C", edges)
    assert result["primary"]["path"] == ["A", "B", "C"]
    assert result["total"] == 1


def test_birth_status_and_named_roles_keep_literal_and_evidence():
    record = {"id": "source", "record_type": "baptism"}
    people = [{"person_id": person, "role": role, "name": name} for person, role, name in (
        ("child", "referred", "Herminia dos Anjos"), ("woman", "mother", "Maria"),
        ("man", "father", "José"), ("sponsor", "godmother", "Ana"), ("fragment", "father", "fragment"),
    )]
    pairs = {"baptized_given_name": "Herminia dos An_ jos", "mother_name": "Maria", "father_name": "José",
             "godmother_name": "Ana", "legitimacy_status": "filha legítima", "birth_datetime": "dia primeiro"}
    claims = {field: {"id": field, "text": value} for field, value in pairs.items()}
    claims["legitimacy_status"]["historical_birth_status"] = "legitimate"
    claims["birth_datetime"]["date_detail"] = {"anchor": "1900-01-01", "precision": "day"}
    edges, status = _derived_edges(record, {}, people, claims, set(claims))
    assert {link["category"] for link in edges} == {"parent_child", "social"}
    assert len(edges) == 3 and all(link["related_person_id"] != "fragment" for link in edges)
    assert status["kind"] == "legitimate" and status["original_text"] == "filha legítima"
    assert status["record_id"] == "source" and status["birth_detail"]["anchor"] == "1900-01-01"
    sets = _parent_sets([link for link in edges if link["category"] == "parent_child"],
                        {"woman": {"id": "woman", "name": "Maria"}, "man": {"id": "man", "name": "José"}}, {})
    assert [parent["role"] for parent in sets[0]["parents"]] == ["mother", "father"]
    for condition, expected_parents in (("natural", {"woman"}), ("exposed", set()), ("illegitimate", {"woman", "man"})):
        claims["legitimacy_status"]["historical_birth_status"] = condition
        edges, status = _derived_edges(record, {}, people, claims, set(claims))
        assert status["kind"] == condition
        assert {link["related_person_id"] for link in edges if link["category"] == "parent_child"} == expected_parents
        assert len([link for link in edges if link["category"] == "social"]) == 1


def test_oldest_legitimate_birth_bounds_parents_marriage_by_source():
    class Graph:
        edges = {}

        def load_people(self, ids):
            assert ids == {"mother", "father"}

    statuses = [{"kind": kind, "birth_detail": {"anchor": start, "precision": "day"},
                 "parents": {"mother": ["mother"], "father": ["father"]},
                 "record_id": record, "parish": "Santa Eulália, Santa Valha"} for kind, start, record in (
                     ("natural", "1880-01-01", "natural"), ("legitimate", "1890-05-10", "first-baptism"),
                     ("legitimate", "1893-02-03", "second-baptism"),
                 )]
    graph = Graph()
    inferred = _inferred_marriages(statuses, graph)
    assert [(row["before"], row["source_record_id"], row["status"]) for row in inferred] == [("1890-05-10", "first-baptism", "inferred")]
    undated = {**statuses[1], "birth_detail": None}
    assert _inferred_marriages([undated], graph)[0]["before"] is None
    graph.edges = {"union": {**edge("mother", "father", "marriage", "couple"), "status": "confirmed"}}
    assert not _inferred_marriages(statuses, graph)


def test_context_declared_godparents_marriage_has_source_but_no_wedding_date():
    from app.backend.app.api.genealogy import _context_relationship_edges
    rows = [{"context_mention_id": "m1", "person_id": "padrinho"},
            {"context_mention_id": "m2", "person_id": "madrinha"}]
    claim = {"id": "rel", "subjects": ["m1", "m2"], "kinship": "spouse_of", "text": "sua mulher"}
    edges = _context_relationship_edges("baptism", rows, {"_relationships": [claim]})
    assert len(edges) == 1
    assert edges[0]["category"] == "couple" and edges[0]["type"] == "marriage"
    assert edges[0]["direction"] == "reciprocal" and edges[0]["start_date"] is None
    assert edges[0]["sources"][0]["mention_id"] == "rel"
    assert not _context_relationship_edges("baptism", rows[:1], {"_relationships": [claim]})
