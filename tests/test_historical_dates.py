from datetime import date
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.backend.app.api import persons
from app.backend.app.core.historical_dates import HistoricalDate, exact_iso_day, year_for_display


def test_precision_and_recorded_local_clock_are_independent():
    detail = HistoricalDate(anchor="1889-05-01", precision="month")
    assert detail.exact_day is None
    assert year_for_display(detail.model_dump(mode="json")) == 1889
    assert HistoricalDate(qualifier="broad", description="Década de 1850").anchor is None
    assert HistoricalDate(anchor="1889-05-30", day_part="morning").exact_day == date(1889, 5, 30)
    approximate = HistoricalDate(anchor="1889-05-30", time="07:00", time_precision="hour")
    assert approximate.time_approximate
    assert exact_iso_day(approximate.model_dump(mode="json")) == "1889-05-30"
    assert HistoricalDate(anchor="1889-05-30", time="07:00", time_end="08:30",
                          time_precision="minute", time_approximate=False).time_end.hour == 8
    with pytest.raises(ValidationError):
        HistoricalDate(anchor="1889-05-01", precision="month", day_part="morning")
    with pytest.raises(ValidationError):
        HistoricalDate(anchor="1889-05-30", time="07:00+01:00", time_end="08:30", time_precision="minute")


def test_relative_birth_date_uses_only_referenced_event_fields():
    content = {"event_date": "1889-04-28", "birth_datetime": "às sete horas do dia 11 do dito mez e anno"}
    event = persons.record_date_detail(content)
    detail = persons.record_birth_detail(content, event)
    assert exact_iso_day(detail) == "1889-04-11"
    assert detail["time"] == "07:00:00"
    assert detail["time_precision"] == "hour"
    assert persons.record_birth_detail(content, None) is None


def test_birth_interval_uses_validated_primary_evidence(monkeypatch):
    candidates = []
    for seq, mid in enumerate(("primary", "repeat", "stale")):
        candidates.append({"person_id": "person", "record_id": "record", "page_id": "page",
                           "field_name": "spouse_b_age", "mention_id": mid, "line_id": f"line-{mid}",
                           "source_text": "trinta annos", "mention_seq": seq, "age_years": 30,
                           "earliest": "1858-05-31", "latest": "1859-05-30"})

    class RPC:
        def order(self, _):
            return self

        def range(self, _start, _end):
            return self

        def execute(self):
            return SimpleNamespace(data=candidates)

    client = SimpleNamespace(rpc=lambda name, payload: RPC())
    monkeypatch.setattr(persons, "_client", lambda: client)
    rows = {
        "record_field_mentions": [],
        "line_transcriptions": [{"id": "new-version" if mid == "stale" else "version", "line_id": f"line-{mid}",
                                 "is_current": True} for mid in ("primary", "repeat", "stale")],
        "lines": [{"id": row["line_id"], "region_id": "area", "is_verified": True} for row in candidates],
        "regions": [{"id": "area", "record_id": "record", "region_type": "main_text"}],
    }
    monkeypatch.setattr(persons, "_select_in", lambda table, *_args, **_kwargs: rows[table])
    events = [{"event": "mention", "actor": "admin", "weight": 10,
               "mention_id": mid, "transcription_id": "version",
               "occurrence": "repeat" if mid == "repeat" else "primary", "at": str(seq)}
              for seq, mid in enumerate(("primary", "repeat", "stale"))]
    monkeypatch.setattr(persons.rules, "events_for_pages", lambda *_: events)
    appearances = {"person": [{"role": "spouse_b", "record_type": "marriage", "record_id": "record", "pages": []}]}

    assert persons.marriage_birth_estimates(appearances) == {"person": {
        "detail": {"anchor": "1858-05-31", "end": "1859-05-30", "qualifier": "between", "precision": "day"},
        "sources": [{"record_id": "record", "mention_id": "primary", "age_years": 30}],
    }}
    events.append({"event": "mention_vote", "actor": "admin", "decision": "doubt", "mention_id": "primary"})
    assert persons.marriage_birth_estimates(appearances) == {}
