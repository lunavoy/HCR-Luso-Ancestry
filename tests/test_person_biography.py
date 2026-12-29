import pytest
from app.backend.app.api import persons, village


@pytest.fixture(autouse=True)
def offline_civil_places(monkeypatch):
    monkeypatch.setattr(village, "_freguesia_of", lambda place_id: None)



def test_mentioned_birth_has_indirect_evidence_and_person_specific_age(monkeypatch):
    monkeypatch.setattr(persons, "_select_in", lambda *args: [])
    monkeypatch.setattr(persons, "_life_locations", lambda *_: ({"town": {"label": "Borbella", "kind": "lugar"}}, {}))
    birth = {"id": "birth", "field_name": "mentioned_birth", "subjects": ["groom"],
             "text": "natural de Borbella", "place_id": "town"}
    claims = {"spouse_a_name": {"id": "groom", "text": "Abel"},
              "event_datetime": {"id": "day", "date_detail": {"anchor": "1889-04-06"}},
              "_events": [birth, {"id": "age", "field_name": "person_age", "subjects": ["groom"], "age_years": 31},
                          {"field_name": "person_age", "subjects": ["bride"], "age_years": 17}]}
    monkeypatch.setattr(persons, "_profile_context_claims", lambda _: ({"r": claims}, {"r": set(claims)}))
    entry = {"record_id": "r", "record_type": "marriage", "role": "spouse_a", "_context_mention_id": "groom"}
    timeline = persons._biography({}, [entry])["timeline"]
    indirect, = [e for e in timeline if e.get("evidence") == "indirect"]
    assert indirect["mentioned_kind"] == "birth" and indirect["place"] == "Borbella"
    assert indirect["year"] == 1858 and indirect["date"] is None
    assert indirect["source"]["record_id"] == "r" and indirect["source"]["mention_id"] == "birth"
    assert not any(e["kind"] == "birth" for e in timeline)
    birth["date_detail"] = {"anchor": "1857-10-03", "precision": "day", "qualifier": "on"}
    assert list(persons._mentioned_events(claims, "groom", {"anchor": "1889-04-06"}))[0][1] == birth["date_detail"]
    assert not list(persons._mentioned_events(claims, "bride", None))


def test_family_birth_calculation_uses_documented_birth_and_role():
    entry = {"record_id": "baptism", "mention_id": "mention", "record_type": "baptism",
             "birth_date_detail": {"anchor": "1889-04-11", "precision": "day", "qualifier": "on"}}
    for role, year in (("mother", "1871"), ("father", "1871"), ("maternal_grandfather", "1853")):
        estimate = persons.family_birth_estimate([{**entry, "role": role}])
        assert estimate["detail"] == {"anchor": f"{year}-01-01", "precision": "year", "qualifier": "calculated"}
    assert not persons.family_birth_estimate([{**entry, "role": "godmother"}])
    assert persons.sex_from_roles([{"role": "mother"}]) == "feminino"
    assert persons.sex_from_roles([{"role": "scribe"}]) == "masculino"
    assert persons.sex_from_roles([{"role": "referred"}]) is None
    assert persons.sex_from_roles([{"role": "father"}, {"role": "mother"}]) is None


def test_earlier_marriage_limits_birth_estimate_from_grandchild():
    entries = [
        {"record_id": "marriage", "mention_id": "groom", "record_type": "marriage", "role": "spouse_a", "event_year": 1845},
        {"record_id": "baptism", "mention_id": "grandfather", "record_type": "baptism", "role": "maternal_grandfather", "event_year": 1893},
    ]
    conflicting = {"detail": {"anchor": "1857-01-01", "precision": "year", "qualifier": "calculated"}}
    result = persons.consistent_birth_estimate(entries, conflicting)
    assert result["detail"]["anchor"] == "1827-01-01"
    assert result["sources"][0]["record_id"] == "marriage"


def test_biography_keeps_documented_events_and_resolves_baptism_and_birth_separately(monkeypatch):
    parish = {"id": "parish", "name": "Santa Valha", "kind": "freguesia", "label": "Santa Valha, Valpaços, Vila Real"}
    monkeypatch.setattr(persons, "_life_locations", lambda ids, labels: ({"parish": parish}, {}))
    entities = {"documents": [{"id": "book", "title": "Batismos de 1889"}],
                "place_heraldry": [{"arms_image_url": "https://example.com/parish.png", "source_url": "https://example.com"}]}
    monkeypatch.setattr(persons, "_select_in", lambda table, *_args: entities.get(table, []))
    claims = {
        "accepted": {
            "baptized_given_name": {"id": "name", "text": "Hermínia dos Anjos"},
            "event_datetime": {"id": "baptism-date", "date_detail": {"anchor": "1889-04-28"}},
            "birth_datetime": {"id": "birth-date", "text": "às sete horas do dia 11 do dito mez e anno"},
            "birth_place": {"id": "birth-place", "text": "nesta freguesia"},
            "place": {"id": "baptism-place", "text": "Santa Eulália, Santa Valha, Valpaços, Vila Real"},
        },
    }
    known = {key: set(value) for key, value in claims.items()} | {"pending": {"event_datetime"}}
    monkeypatch.setattr(persons, "_profile_context_claims", lambda _: (claims, known))
    baptism = {"record_id": "accepted", "record_type": "baptism", "role": "referred", "parish_id": "parish",
               "name_as_written": "Hermínia dos Anjos", "_record": {"document_id": "book"}, "_content": {},
               "pages": [{"id": "page", "page_number": 10, "filename": "matricula.jpg"}]}
    duplicate_pending = {**baptism, "record_id": "pending", "is_verified": True, "event_date": "1889-01-01"}
    witness = {**baptism, "record_id": "as-witness", "record_type": "marriage", "role": "witness",
               "_content": {"is_verified": True, "event_date": "1889-09-14"}}
    person = {"name": "Hermínia dos Anjos", "birth_place": "nesta freguesia", "other_events": [{"label": "Hipótese"}]}

    result = persons._biography(person, [baptism, duplicate_pending, witness])
    assert [(event["kind"], event["date"]) for event in result["timeline"]] == [
        ("birth", "1889-04-11"), ("baptism", "1889-04-28"),
    ]
    birth, baptism_event = result["timeline"]
    assert birth["place"] == "Santa Valha, Valpaços, Vila Real"
    assert baptism_event["place"] == "Santa Eulália, Santa Valha, Valpaços, Vila Real"
    assert birth["source"]["mention_id"] == "birth-date"
    assert birth["source"]["book_title"] == "Batismos de 1889"
    assert birth["source"]["pages"][0]["page_number"] == 10
    assert result["birth_location"]["arms_image_url"] == "https://example.com/parish.png"

    del claims["accepted"]["birth_datetime"]
    undated = persons._biography(person, [baptism])
    assert undated["birth_location"]["id"] == "parish"
    birth = next(event for event in undated["timeline"] if event["kind"] == "birth")
    assert birth["date"] is None
    assert birth["source"]["mention_id"] == "birth-place"


def test_occupation_and_residence_use_confirmed_claims_for_the_right_person(monkeypatch):
    marriage = {"record_id": "marriage", "record_type": "marriage", "role": "spouse_a",
                "name_as_written": "Félix José", "_context_mention_id": "groom", "_record": {}, "_content": {},
                "parish_id": "church"}
    claims = {"spouse_a_name": {"id": "groom", "text": "Félix José"},
              "spouse_a_occupation": {"id": "work", "text": "lavrador", "occupation_id": "work-category"},
              "spouse_a_residence": {"id": "home", "text": "morador nesta freguesia", "place_id": "home-place"},
              "spouse_b_occupation": {"id": "other-work", "text": "costureira"},
              "event_datetime": {"id": "date", "date_detail": {"anchor": "1889-05-30"}}}
    monkeypatch.setattr(persons, "_profile_context_claims", lambda _: ({"marriage": claims}, {"marriage": set(claims)}))
    home = {"id": "home-place", "name": "Tinhela", "label": "Tinhela, Valpaços, Vila Real", "kind": "freguesia"}
    monkeypatch.setattr(persons, "_life_locations", lambda *_: ({"home-place": home}, {}))
    monkeypatch.setattr(persons, "_select_in", lambda table, *_args: (
        [{"id": "work-category", "name": "Lavrador"}] if table == "occupations" else []
    ))
    result = persons._biography({}, [marriage])
    assert result["occupation"] == "Lavrador"
    assert result["residence"] == "Tinhela, Valpaços, Vila Real"
    assert [event["kind"] for event in result["timeline"]] == ["marriage", "occupation", "residence"]
    assert result["timeline"][1]["location"] is None
    assert result["timeline"][2]["location"]["id"] == "home-place"


def test_family_normally_orders_documented_mother_then_father_and_preserves_ambiguity(monkeypatch):
    relations = [
        {"record_id": "birth", "person_id": "a", "role": "father", "name": "Nome qualquer"},
        {"record_id": "birth", "person_id": "b", "role": "mother", "name": "Nome qualquer"},
        {"record_id": "birth", "person_id": "c", "role": "parent", "name": "Nome qualquer"},
        {"record_id": "birth", "person_id": "d", "role": "mother", "name": "Nome qualquer"},
        {"record_id": "marriage", "person_id": "d", "role": "spouse_b_father", "name": "Nome qualquer"},
        {"record_id": "marriage", "person_id": "a", "role": "spouse_b_father", "name": "Nome qualquer"},
        {"record_id": "marriage", "person_id": "unrelated", "role": "spouse_a_mother", "name": "Nome qualquer"},
    ]
    monkeypatch.setattr(persons, "_appearances", lambda _ids: {})
    monkeypatch.setattr(persons, "_select_in", lambda *args: relations)

    family = persons._family("person", [
        {"record_id": "marriage", "record_type": "marriage", "role": "spouse_b"},
        {"record_id": "birth", "record_type": "baptism", "role": "referred"},
    ])

    parents = {parent["id"]: parent for parent in family["parents"]}
    assert list(parents)[:2] == ["b", "a"]
    assert parents["a"]["relationship_role"] == "father"
    assert parents["a"]["record_ids"] == ["marriage", "birth"]
    assert parents["b"]["relationship_role"] == "mother"
    assert parents["c"]["relationship_role"] is None
    assert parents["d"]["relationship_role"] is None
    assert "unrelated" not in parents


def test_presumed_death_from_birth_is_calculated_and_never_an_exact_anniversary():
    exact = {"anchor": "1889-04-11", "precision": "day", "qualifier": "on"}
    result = persons.presumed_death(exact, None, None, [])
    assert result["assumed_age"] == 80
    assert result["basis"] == "birth_date"
    assert result["detail"]["qualifier"] == "calculated"
    assert result["detail"]["precision"] == "year"
    assert result["detail"]["anchor"] == "1969-01-01"
    assert persons.exact_iso_day(result["detail"]) is None

    month = {"anchor": "1889-04-01", "precision": "month", "qualifier": "on"}
    result = persons.presumed_death(month, None, None, [])
    assert result["detail"]["precision"] == "month"
    assert result["detail"]["anchor"] == "1969-04-01"
    assert persons.presumed_death(None, None, "1889-05-30", []) is None
    assert persons.presumed_death({"qualifier": "broad", "description": "Século XIX"}, None, None, []) is None
    assert persons.presumed_death({"anchor": "9980-01-01"}, None, None, []) is None


def test_presumed_death_intersects_birth_range_with_verified_living_and_widowhood_dates():
    estimate = {"detail": {"anchor": "1858-05-31", "end": "1859-05-30", "qualifier": "between"}}
    married = {"kind": "marriage", "date_detail": {"anchor": "1938-08-30"}}
    result = persons.presumed_death(None, estimate, "1939-04-06", [married])
    assert result["basis"] == "birth_estimate"
    assert result["detail"]["qualifier"] == "between"
    assert result["detail"]["anchor"] == "1938-08-30"
    assert result["detail"]["end"] == "1939-04-05"
    assert persons.presumed_death(None, estimate, "1889-05-30", []) is None
    assert persons.presumed_death(None, estimate, None, [
        {"kind": "baptism", "date_detail": {"anchor": "1939-05-31"}},
    ]) is None
    assert persons.presumed_death(None, estimate, None, [
        {"kind": "occupation", "date_detail": {"anchor": "1939-05-31"}},
    ]) is not None


def test_presumed_death_caps_open_ended_dates_without_including_the_excluded_year():
    birth = {"anchor": "1890-01-01", "precision": "year", "qualifier": "before"}
    living = {"kind": "marriage", "date_detail": {"anchor": "1960-05-30"}}
    result = persons.presumed_death(birth, None, None, [living])
    assert result["detail"]["anchor"] == "1960-05-30"
    assert result["detail"]["end"] == "1969-01-01"
    assert result["detail"]["end_precision"] == "year"

    birth = {"anchor": "1890-01-01", "precision": "year", "qualifier": "after"}
    result = persons.presumed_death(birth, None, "1980-05-07", [])
    assert result["detail"]["anchor"] == "1971-01-01"
    assert result["detail"]["end"] == "1980-05-06"


def test_general_residence_attaches_only_to_selected_people(monkeypatch):
    home = {"id": "home", "name": "Santa Valha", "label": "Santa Valha", "kind": "freguesia"}
    monkeypatch.setattr(persons, "_life_locations", lambda ids, labels: ({"home": home}, {}))
    monkeypatch.setattr(persons, "_select_in", lambda *args, **kwargs: [])
    claim = {"id": "residence", "field_name": "person_residence", "text": "Santa Valha",
             "place_id": "home", "subjects": ["child", "mother", "father"]}
    claims = {"_person_attributes": [claim], "event_datetime": {"id": "date", "date_detail": {"anchor": "1889-02-17"}}}
    monkeypatch.setattr(persons, "_profile_context_claims", lambda _: ({"baptism": claims}, {}))
    appearance = {"record_id": "baptism", "record_type": "baptism", "role": "godmother",
                  "name_as_written": "Maria", "_record": {}, "_content": {}}
    for subject in ("child", "mother", "father", "godmother"):
        result = persons._biography({"name": "Pessoa"}, [{**appearance, "_context_mention_id": subject}])
        events = [event for event in result["timeline"] if event["kind"] == "residence"]
        assert bool(events) == (subject != "godmother")
        if events:
            assert events[0]["source"]["mention_id"] == "residence"

def test_general_birthplace_attaches_to_named_person(monkeypatch):
    location = {"id": "felgar", "name": "Felgar", "label": "Felgar, Torre de Moncorvo", "kind": "freguesia"}
    monkeypatch.setattr(persons, "_life_locations", lambda ids, labels: ({"felgar": location}, {}))
    monkeypatch.setattr(persons, "_select_in", lambda *args, **kwargs: [])
    claim = {"id": "birthplace", "field_name": "person_birth_place", "text": "Felgar",
             "place_id": "felgar", "subjects": ["father"]}
    monkeypatch.setattr(persons, "_profile_context_claims", lambda _: ({"baptism": {"_person_attributes": [claim]}}, {}))
    source = {"record_id": "baptism", "record_type": "baptism", "role": "father",
              "name_as_written": "Pai", "_record": {}, "_content": {}}
    result = persons._biography({"name": "Pai"}, [{**source, "_context_mention_id": "father"}])
    assert result["birth_location"]["id"] == "felgar"
    result = persons._biography({"name": "Outra"}, [{**source, "_context_mention_id": "other"}])
    assert result["birth_location"] is None


def test_legacy_birthplaces_use_exact_municipality_and_preserve_source(monkeypatch):
    expected = {
        "felgar, torre de moncorvo": {"id": "felgar", "kind": "freguesia", "label": "Felgar, Torre de Moncorvo"},
        "santa maria de emeres, valpacos": {"id": "emeres", "kind": "freguesia", "label": "Santa Maria de Emeres, Valpaços"},
    }
    def resolve(ids, labels):
        key = persons._place_key(next(iter(labels)))
        match = expected.get(key)
        return ({match["id"]: match}, {key: match["id"]}) if match else ({}, {})
    monkeypatch.setattr(persons, "_life_locations", resolve)
    assert persons.resolve_birthplace_mention("Felgar, concelho de Moncorvo")["id"] == "felgar"
    assert persons.resolve_birthplace_mention("Santa Maria de Emeres, concelho de Valpaços")["id"] == "emeres"
    assert persons.resolve_birthplace_mention("Felgar, concelho de Valpaços") is None


def test_residence_text_resolves_lama_de_arcos_without_changing_excerpt(monkeypatch):
    location = {"id": "lama", "kind": "freguesia", "label": "Lama de Arcos, Chaves, Vila Real"}
    def resolve(ids, labels):
        key = persons._place_key(next(iter(labels)))
        return ({"lama": location}, {key: "lama"}) if key == "lama de arcos, chaves" else ({}, {})
    monkeypatch.setattr(persons, "_life_locations", resolve)
    assert persons.resolve_birthplace_mention("moradores na freguesia de Lama de Arcas") == location
def test_life_location_formats_address_and_all_ancestors(monkeypatch):
    from types import SimpleNamespace
    from app.backend.app.api import places

    address = {"id": "address", "name": "Rua do Outeiro", "kind": "lugar", "parent_id": "village"}
    village = {"id": "village", "name": "Monte de Arcas", "kind": "aldeia", "parent_id": "parish"}
    parents = {
        "parish": {"id": "parish", "name": "Tinhela", "kind": "freguesia", "parent_id": "county"},
        "county": {"id": "county", "name": "Valpaços", "kind": "concelho_atual", "parent_id": "district"},
        "district": {"id": "district", "name": "Vila Real", "kind": "distrito_atual", "parent_id": None},
    }
    query = SimpleNamespace(select=lambda _: query, in_=lambda _, ids: SimpleNamespace(
        execute=lambda: SimpleNamespace(data=[parents[id] for id in ids])))
    monkeypatch.setattr(places, "_client", lambda: SimpleNamespace(table=lambda _: query))
    monkeypatch.setattr(persons, "_select_in", lambda *args: [address, village])

    locations, _ = persons._life_locations({"address", "village"}, set())

    assert locations["address"]["label"] == "Rua do Outeiro, Monte de Arcas, Tinhela, Valpaços, Vila Real"
    assert locations["village"]["label"] == "Monte de Arcas, Tinhela, Valpaços, Vila Real"
    assert locations["village"]["freguesia_name"] == "Tinhela"
