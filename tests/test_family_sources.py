from app.backend.app.api.personal_links import family_events


def source(n, event="birth", batch="a"):
    return {"event": event, "image_id": str(n), "imported_at": batch, "unsegmented": False,
            "images": {"document_id": "book", "digital_order": n, "documents": {"title": "Livro"}}}


def test_pending_until_documentary_link():
    rows = [source(19), source(18)]
    rows[0]["unsegmented"] = True
    event, = family_events({"birth_date":"1815-10-19"}, rows, [], {})
    assert event["pending"] == "segmentation"
    assert event["source"]["record_id"] is None
    assert [p["page_number"] for p in event["source"]["pages"]] == [18, 19]
    rows[0]["unsegmented"] = False
    assert family_events({}, rows, [], {})[0]["pending"] == "link"
    confirmed = {"kind":"birth", "source":{**event["source"], "record_id":"record"}}
    assert family_events({}, rows, [confirmed], {}) == [confirmed]
    indirect = {**confirmed, "evidence":"indirect"}
    assert len(family_events({}, rows, [indirect], {})) == 2


def test_marriages_keep_separate_sources():
    events = family_events({}, [source(2,"marriage"), source(6,"marriage","b")], [], {})
    assert len(events) == 2
    assert all(e["date"] is None and e["place"] is None for e in events)
