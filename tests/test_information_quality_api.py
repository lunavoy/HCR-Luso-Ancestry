from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.backend.app.api import information_quality as quality
from app.backend.app.core.auth import current_user


@pytest.fixture
def register(monkeypatch):
    record_id, source_id, document_id, page_id, line_id, user_id = (str(uuid4()) for _ in range(6))
    user = SimpleNamespace(id=user_id, app_metadata={"workspace_admin": True})

    def mention(mention_id, field, text, **details):
        return {"id": mention_id, "field_name": field, "label": text, "text": text,
                "status": "validated", "place_source": "text", "line_id": line_id,
                "transcription_id": "reading-1", "primary": True, **details}

    date = mention("date", "event_datetime", "Aos trinta dias do mês de maio", date_detail={
        "anchor": "1889-05-30", "time": "09:00", "time_precision": "hour",
    })
    name = mention("person", "spouse_a_name", "Félix José")
    name_repeat = {**mention("person-repeat", "spouse_a_name", "Félix"), "primary": False,
                   "occurrence": "repeat", "related_mention_id": name["id"]}
    records = [{"id": source_id, "document_id": document_id, "record_type": "baptism"}]
    documents = [{"id": document_id, "title": "Livro paroquial"}]
    tables = {"records": records, "documents": documents}
    context = {"record": {"id": record_id, "record_type": "marriage", "label": "Casamento"},
               "document": documents[0], "ready": True,
               "pages": [{"id": page_id, "number": 4}],
               "lines": [{"id": line_id, "page_id": page_id, "page_number": 4}],
               "mentions": [date, name, name_repeat]}
    events = []

    def append_events(_client, page, actor, new_events):
        assert page == page_id
        events.extend({**event, "actor": actor, "at": "2026-12-11T00:00:00Z"} for event in new_events)

    monkeypatch.setattr(quality.contextualizar, "record_context", lambda rid, _user: context if rid == record_id else None)
    monkeypatch.setattr(quality, "ensure_visible_record", lambda *_: None)
    monkeypatch.setattr(quality.pages, "_client", object)
    monkeypatch.setattr(quality.pages, "_select_in", lambda table, column, ids, *args:
                        [row for row in tables[table] if row[column] in ids])
    monkeypatch.setattr(quality.rules, "events_for_pages", lambda _client, _pages, kind: [e for e in events if e["kind"] == kind])
    monkeypatch.setattr(quality.rules, "append_events", append_events)

    app = FastAPI()
    app.include_router(quality.router)
    app.dependency_overrides[current_user] = lambda: user
    with TestClient(app) as session:
        yield SimpleNamespace(session=session, url=f"/api/qualidade/registros/{record_id}", context=context,
                              source_id=source_id, user=user, events=events, date=date, name=name, mention=mention)


def read_targets(register):
    response = register.session.get(register.url)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return {target["id"]: target for target in response.json()["targets"]}


def assess(register, target, level, basis, **details):
    return register.session.put(f"{register.url}/avaliacoes/{target['id']}", json={
        "evidence_version": target["evidence_version"], "level": level, "basis": basis, **details,
    })


def test_targets_group_primary_mention_and_repetition_without_preassigning_a_grade(register):
    targets = read_targets(register)
    assert set(targets) == {"record-source", "record-event", "mention-date", "mention-person"}
    assert targets["mention-date"]["suggested_level"] == 8
    assert targets["mention-person"]["category"] == "name"
    assert [ref["text"] for ref in targets["mention-person"]["evidence"]] == ["Félix José", "Félix"]
    assert all(target["assessment"] is None for target in targets.values())


def test_date_save_rejects_excess_precision_and_preserves_an_inconclusive_review_without_a_grade(register):
    target = read_targets(register)["mention-date"]
    assert assess(register, target, 9, "documented").status_code == 422
    assert assess(register, target, 0, "inconclusive").status_code == 422
    assert assess(register, target, 8, "documented").status_code == 200
    assert read_targets(register)["mention-date"]["assessment"]["level"] == 8

    response = assess(register, target, None, "inconclusive", note="A hora está ilegível.")
    assert response.status_code == 200, response.text
    assessment = read_targets(register)["mention-date"]["assessment"]
    assert assessment["level"] is None
    assert assessment["basis"] == "inconclusive"


def test_saved_review_and_draft_become_stale_when_the_evidence_changes(register):
    target = read_targets(register)["mention-person"]
    assert assess(register, target, 2, "documented").status_code == 200
    register.name.update(text="Félix Manuel", transcription_id="reading-2")
    changed = read_targets(register)["mention-person"]
    assert changed["evidence_version"] != target["evidence_version"]
    assert changed["assessment"]["stale"] is True
    assert assess(register, target, 2, "documented").status_code == 409
    assert len(register.events) == 1


def test_assessment_links_existing_sources_once_and_disallows_missing_or_current_record(register):
    target = read_targets(register)["mention-person"]
    assert assess(register, target, 4, "documented", source_record_ids=[str(uuid4())]).status_code == 422
    assert assess(register, target, 4, "documented", source_record_ids=[register.context["record"]["id"]]).status_code == 422
    response = assess(register, target, 4, "documented", note="Nome consistente nos dois registros.", source_record_ids=[register.source_id, register.source_id])
    assert response.status_code == 200, response.text
    assessment = read_targets(register)["mention-person"]["assessment"]
    assert [(source["id"], source["title"]) for source in assessment["sources"]] == [(register.source_id, "Livro paroquial")]
    assert register.events[0]["source_record_ids"] == [register.source_id]


def test_top_date_level_requires_a_documented_exact_interval_and_complementary_source(register):
    options = {"note": "O horário de início e de fim aparece nos dois assentos.",
               "source_record_ids": [register.source_id]}
    date = read_targets(register)["mention-date"]
    assert assess(register, date, 10, "documented", **options).status_code == 422
    register.date["date_detail"].update(time_precision="minute", time_end="10:00", time_approximate=False)
    date = read_targets(register)["mention-date"]
    assert assess(register, date, 10, "documented").status_code == 422
    assert assess(register, date, 10, "inferred", **options).status_code == 422
    response = assess(register, date, 10, "documented", **options)
    assert response.status_code == 200, response.text
    assert read_targets(register)["mention-date"]["assessment"]["level"] == 10


def test_read_only_level_cannot_save_an_assessment(register):
    target = read_targets(register)["mention-person"]
    register.user.app_metadata = {"workspace_level": "vinho"}
    assert register.session.get(register.url).json()["can_assess"] is False
    assert assess(register, target, 4, "documented").status_code == 403
    assert register.events == []


def test_name_scale_requires_consistency_and_documents_own_signature(register):
    target = read_targets(register)["mention-person"]
    assert assess(register, target, 6, "documented").status_code == 422
    assert assess(register, target, 4, "documented", note="Consta no assento.").status_code == 422
    assert assess(register, target, 5, "inferred", note="Possível assinatura.").status_code == 422
    assert assess(register, target, 5, "documented", note="Assinou na última linha do assento.").status_code == 200


def test_stale_book_metadata_is_not_offered_as_evidence(register):
    register.context["mentions"].append(register.mention("place", "place", "Freguesia antiga"))
    register.context["mentions"][-1].update(status="recheck", place_source="book_metadata")
    targets = read_targets(register)
    assert "mention-place" not in targets
    assert "place" not in [ref["id"] for ref in targets["record-event"]["evidence"]]
