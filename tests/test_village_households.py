from types import SimpleNamespace

from app.backend.app.api import village
from app.backend.app.core.village_households import household_at, verified_residence_periods


def test_residence_is_limited_to_explicit_intervals_and_places():
    homes, places = verified_residence_periods({"person", "relative"}, [
        {"person_id": "person", "place_id": "A", "start_year": 1838, "end_year": 1848},
        {"person_id": "person", "place_id": "B", "start_year": 1849, "end_year": 1860},
    ])

    assert household_at(homes["person"], 1837) is None
    assert places[household_at(homes["person"], 1848)] == "A"
    assert places[household_at(homes["person"], 1849)] == "B"
    assert household_at(homes["person"], 1861) is None
    assert household_at(homes["relative"], 1844) is None


def test_conflicting_documented_places_leave_residence_unassigned_for_the_overlap():
    homes, places = verified_residence_periods({"person"}, [
        {"person_id": "person", "place_id": "A", "start_year": 1846, "end_year": 1850},
        {"person_id": "person", "place_id": "B", "start_year": 1847, "end_year": 1849},
    ])

    assert places[household_at(homes["person"], 1846)] == "A"
    assert household_at(homes["person"], 1847) is None
    assert places[household_at(homes["person"], 1850)] == "A"


def test_only_the_named_subject_gets_a_residence_from_contextualizar(monkeypatch):
    monkeypatch.setattr(village, "_profile_context_claims", lambda *a, **kw: ({
        "baptism": {"_person_attributes": [{"id": "res", "field_name": "person_residence",
                                            "subjects": ["subject"], "text": "Santa Valha", "place_id": "A"}]}
    }, {}))
    common = {"record_id": "baptism", "record_type": "baptism", "event_year": 1847}
    people = {"resident": [{**common, "role": "godmother", "_context_mention_id": "subject"}],
              "other": [{**common, "role": "godfather", "_context_mention_id": "other"}]}

    rows = village._context_residences(people, {"baptism": "B"}, {"baptism": {}})

    assert rows == [{"person_id": "resident", "place_id": "A", "start_year": 1847,
                     "end_year": 1847, "household": None}]


def test_world_and_chunks_keep_visitors_out_of_homes_and_skip_future_houses(monkeypatch):
    people = [
        {"id": "visitor", "name": "Visitante", "birth_date": "1825-01-01", "birth_place_id": "A"},
        {"id": "resident", "name": "Morador", "birth_date": "1850-01-01", "birth_place_id": "A"},
    ]
    client = SimpleNamespace(table=lambda _: SimpleNamespace(select=lambda _: SimpleNamespace(
        execute=lambda: SimpleNamespace(data=people))))
    monkeypatch.setattr(village, "_client", lambda: client)
    monkeypatch.setattr(village, "_appearances", lambda ids, **kw: {
        "visitor": [{"record_id": "ceremony", "record_type": "marriage", "role": "spouse_a",
                     "event_year": 1847, "parish_id": "A", "is_verified": True}],
        "resident": [{"record_id": "later", "record_type": "baptism", "role": "referred",
                      "event_year": 1860, "parish_id": "A", "is_verified": True}],
    })
    monkeypatch.setattr(village, "_book_places", lambda _: {})
    monkeypatch.setattr(village, "_context_residences", lambda *args: [
        {"person_id": "resident", "place_id": "A", "start_year": 1860, "end_year": 1862},
    ])
    world = village._build_world()
    monkeypatch.setattr(village, "_world", lambda _: world)
    monkeypatch.setattr(village, "_progress", lambda _: {"character_budget": None})
    monkeypatch.setattr(village, "_helped_persons", lambda _: set())
    user = SimpleNamespace(id="user")
    house = world["villages"]["A"]["houses"][0]

    assert set(world["villages"]["A"]["persons"]) == {"resident"}
    assert house["first_year"] == 1860
    earlier = village.village_chunk("A", 0, 0, user, 1847)
    assert not earlier["houses"]
    assert [(person["id"], person["household"], person["visitor"]) for person in earlier["visitors"]] == [
        ("visitor", None, True),
    ]
    assert not village.village_chunk("A", 0, 0, user, 1848)["visitors"]
    assert not village.village_chunk("A", house["cx"], house["cz"], user, 1859)["houses"]
    assert village.village_chunk("A", house["cx"], house["cz"], user, 1860)["houses"][0]["members"][0]["id"] == "resident"
    assert not village.village_chunk("A", house["cx"], house["cz"], user, 1863)["houses"]
