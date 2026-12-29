from app.backend.app.api import persons
from app.backend.app.core.person_names import NameCatalog, infer_family_surname, primary_names


def _variant(name_kind, variant_key, standard_key, standard_name):
    return {"name_kind": name_kind, "variant_key": variant_key, "standard_key": standard_key,
            "variant": variant_key, "standard_name": standard_name}


def test_baptism_name_is_default_and_keeps_other_documentary_forms():
    person = {"name": "Herminia", "alternative_names": ["Hermínia dos Anjos"]}
    sources = [
        {"record_type": "marriage", "role": "spouse_b", "name_as_written": "Herminia de Castro"},
        {"record_type": "baptism", "role": "referred", "name_as_written": "Herminia dos An_\njos"},
    ]
    assert primary_names(person, sources) == ("Herminia dos Anjos", ["Herminia de Castro", "Hermínia dos Anjos"])
    assert primary_names({**person, "historical_name_override": "Herminia de Castro"}, sources)[0] == "Herminia de Castro"


def test_canonical_names_compose_without_mixing_surnames_and_given_names():
    catalog = NameCatalog([
        _variant("given", "maria", "maria", "Maria"),
        _variant("given", "roza", "rosa", "Rosa"),
        _variant("surname", "roza", "roza", "Roza"),
        _variant("surname", "silva", "silva", "Silva"),
        _variant("surname", "corrêa", "correia", "Correia"),
    ])
    name = "Maria Roza da Silva Corrêa"
    explicit = [{"written": word, "name_kind": kind} for word, kind in [
        ("Maria", "given"), ("Roza", "given"), ("da", "connector"), ("Silva", "surname"), ("Corrêa", "surname"),
    ]]
    assert catalog.compose(name, catalog.parts(name, explicit)) == "Maria Rosa da Silva Correia"
    assert catalog.compose(name, catalog.parts(name, [])) == "Maria Roza da Silva Correia"


def test_title_keeps_the_historical_spelling_and_expands_the_standard_form():
    catalog = NameCatalog([_variant("title", "d", "dona", "Dona")])
    historical = "D. Maria"
    parts = catalog.parts(historical, [])
    assert parts[0]["name_kind"] == "title"
    assert parts[0]["written"] == "D."
    assert catalog.compose(historical, parts) == "Dona Maria"
    assert catalog.parts("Maria D.", [])[1]["name_kind"] is None


def test_inferred_family_name_keeps_connectors_and_stops_if_child_has_surname():
    catalog = NameCatalog([_variant("given", "maria", "maria", "Maria"), _variant("surname", "silva", "silva", "Silva"),
                           _variant("surname", "correa", "correia", "Correia")])
    father = catalog.parts("Manuel da Silva Correa", [])
    assert infer_family_surname(catalog.parts("Maria", []), father) == "da Silva Correa"
    assert infer_family_surname(catalog.parts("Maria Silva", []), father) is None
    assert infer_family_surname(catalog.parts("Maria Oliveira", []), father) is None


def test_name_cards_require_visible_documentary_evidence(monkeypatch):
    mentions = [{"id": "a", "record_id": "public", "person_id": "split", "role": "referred", "name": "Maria"},
                {"id": "b", "record_id": "private", "person_id": "split", "role": "referred", "name": "Nome privado"},
                {"id": "c", "record_id": "private", "person_id": "hidden", "role": "referred", "name": "Oculto"}]
    records = [{"id": "public", "record_type": "baptism", "is_verified": True}]
    stored = [{"id": "split", "name": "Nome privado", "historical_name_override": "Nome privado", "birth_date": "1900-01-01"}]
    tables = {"record_persons": mentions, "records": records, "person_profiles": stored}
    monkeypatch.setattr(persons, "visible_record_ids", lambda _user, _ids: {"public"})
    monkeypatch.setattr(persons, "_select_in", lambda table, *_args, **_kwargs: tables.get(table, []))
    results = persons.person_name_summaries(["hidden", "split"], object())
    assert [row["id"] for row in results] == ["split"]
    assert results[0]["historical_name"] == "Maria"
    assert results[0]["birth_date"] is None
    assert results[0]["name_variations"] == []


def test_family_cards_use_vital_dates_from_visible_assentos(monkeypatch):
    mentions = [
        {"id": "a", "record_id": "birth", "person_id": "person", "role": "referred", "name": "António"},
        {"id": "b", "record_id": "death", "person_id": "person", "role": "referred", "name": "António"},
        {"id": "c", "record_id": "private", "person_id": "person", "role": "referred", "name": "António"},
        {"id": "d", "record_id": "birth", "person_id": "parent", "role": "father", "name": "José"},
    ]
    tables = {"record_persons": mentions,
              "records": [{"id": "birth", "record_type": "baptism", "is_verified": True},
                          {"id": "death", "record_type": "death", "is_verified": True}],
              "baptism_record_content": [{"record_id":"birth","baptized_gender":"masculino"}],
              "person_profiles": [{"id": "person", "birth_date": "1900-01-01"}, {"id": "parent"}]}
    monkeypatch.setattr(persons, "visible_record_ids", lambda _user, _ids: {"birth", "death"})
    monkeypatch.setattr(persons, "_select_in", lambda table, *_args, **_kwargs: tables.get(table, []))

    monkeypatch.setattr(persons, "_record_pages", lambda ids: {})
    monkeypatch.setattr(persons, "_profile_context_claims", lambda *args, **kwargs: ({}, {}))

    def contents(ids):
        assert set(ids) == {"birth", "death"}
        return {"birth": {"birth_date_detail": {"anchor": "1889-04-11", "precision": "day", "qualifier": "on"},
                          "baptized_gender": "masculino"},
                "death": {"event_date": "1962-06-03"}}

    monkeypatch.setattr(persons, "_record_contents", contents)
    cards = {row["id"]: row for row in persons.person_name_summaries(["person", "parent"], object(), vital_dates=True)}
    assert cards["person"]["birth_date"] == "1889-04-11"
    assert cards["person"]["death_date"] == "1962-06-03"
    assert cards["person"]["sex"] == "masculino"
    assert cards["parent"]["birth_date"] is None
    assert cards["parent"]["sex"] == "masculino"
    assert cards["parent"]["birth_estimate"]["detail"] == {
        "anchor": "1871-01-01", "precision": "year", "qualifier": "calculated"}
    assert cards["parent"]["death_date"] is None
    assert cards["parent"]["death_estimate"]["detail"]["anchor"] == "1951-01-01"
    assert cards["person"]["birth_estimate"] is None
    assert cards["person"]["death_estimate"] is None
