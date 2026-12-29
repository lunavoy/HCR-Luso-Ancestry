import pytest

from app.backend.app.core.information_quality import RUBRICS, date_level


def test_categories_have_ten_explicit_levels():
    assert RUBRICS.keys() == {"date", "name", "location", "event", "source", "attribute"}
    for category, rubric in RUBRICS.items():
        assert [row["level"] for row in rubric["levels"]] == list(range(1, 6 if category == "name" else 11))
        assert all(row["title"] and row["description"] and row["example"] for row in rubric["levels"])


@pytest.mark.parametrize(("detail", "expected"), [
    (None, None),
    ({}, None),
    ({"qualifier": "broad", "description": " "}, None),
    ({"anchor": "1859-01-20", "precision": "year"}, None),
    ({"qualifier": "broad", "description": "Década de 1850"}, 1),
    ({"qualifier": "before", "anchor": "1889-05-30"}, 2),
    ({"qualifier": "between", "anchor": "1858-05-31", "end": "1859-05-30"}, 3),
    ({"anchor": "1859-01-01", "precision": "year"}, 4),
    ({"anchor": "1859-05-01", "precision": "month"}, 5),
    ({"anchor": "1859-05-01"}, 6),
    ({"anchor": "1859-05-01", "day_part": "morning"}, 7),
    ({"anchor": "1859-05-01", "time": "08:00", "time_precision": "hour"}, 8),
    ({"anchor": "1859-05-01", "time": "08:45", "time_precision": "minute"}, 9),
])
def test_date_level_uses_declared_precision(detail, expected):
    assert date_level(detail) == expected


def test_top_date_level_requires_exact_corroborated_start_and_end():
    detail = {
        "anchor": "1913-01-30",
        "time": "08:45",
        "time_end": "10:00",
        "time_precision": "minute",
        "time_approximate": False,
    }
    assert date_level(detail) == 9
    assert date_level(detail, corroborated=True) == 10
    assert date_level({**detail, "time_approximate": True}, corroborated=True) == 9
    assert date_level({**detail, "time_end": None}, corroborated=True) == 9
