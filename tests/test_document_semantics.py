from copy import deepcopy

import pytest

from app.backend.app.api.pages import AnnotationIn
from app.backend.app.core.document_semantics import composition_issues, resolve_memberships


def test_containment_and_parent_are_not_semantic_evidence():
    annotations = [AnnotationIn(id="root", type="record"),
                   AnnotationIn(type="region", id="note", parent_id="root", polygon=[[0, 0], [1, 0], [1, 1]])]
    before = deepcopy(annotations)
    assert resolve_memberships(annotations, {}, {"root": "baptism"}) == {"root": "root", "note": None}
    assert annotations == before


def test_explicit_membership_preserves_geometry_and_allows_disjoint_regions():
    annotations = [AnnotationIn(type="region", id="a", record_id="r", region_type="main_text"),
                   AnnotationIn(type="region", id="b", record_id="r", region_type="marginal_note", polygon=[[100, 100]])]
    before = deepcopy(annotations)
    assert resolve_memberships(annotations, {}, {"r": "baptism"}) == {"a": "r", "b": "r"}
    assert annotations == before


def test_missing_link_preserved_but_null_unlinks():
    previous = {"a": {"record_id": "r"}, "b": {"record_id": "r"}}
    annotations = [AnnotationIn(type="region", id="a"), AnnotationIn(type="region", id="b", record_id=None)]
    assert resolve_memberships(annotations, previous, {"r": "death"}) == {"a": "r", "b": None}


@pytest.mark.parametrize("kind", ["page_number", "folio_number", "page_heading", "page_annotation", "cover_title", "book_metadata"])
def test_context_components_cannot_be_assigned_to_records(kind):
    with pytest.raises(ValueError):
        resolve_memberships([AnnotationIn(type="region", id="a", record_id="r", region_type=kind)], {}, {"r": "baptism"})


def test_book_unit_requires_its_own_type():
    ann = AnnotationIn(type="region", id="a", region_type="opening_term", record_id="r")
    with pytest.raises(ValueError):
        resolve_memberships([ann], {}, {"r": "marriage"})
    assert resolve_memberships([ann], {}, {"r": "opening_term"}) == {"a": "r"}


def test_cross_book_and_conflicting_continuation_rejected():
    with pytest.raises(ValueError):
        resolve_memberships([AnnotationIn(type="region", id="a", record_id="foreign")], {}, {})
    with pytest.raises(ValueError):
        resolve_memberships([AnnotationIn(type="region", id="a", record_id="r", continues_record_id="other")], {}, {"r": "death"})


def test_composition_accepts_main_text_on_another_page():
    assert composition_issues("baptism", [{"region_type": "signature"}])
    assert not composition_issues("baptism", [{"region_type": "main_text", "capture_id": "other-page"}])
    assert not composition_issues("opening_term", [])


def test_read_preserves_multiple_fragments_and_does_not_synthesize_geometry(monkeypatch):
    from types import SimpleNamespace
    from app.backend.app.api import pages

    regions = [
        {"id": "first", "record_id": "r", "capture_id": "c", "region_type": "record", "polygon": [[1, 2], [3, 4]]},
        {"id": "second", "record_id": "r", "capture_id": "c", "region_type": "record", "polygon": [[50, 60], [70, 80]]},
        {"id": "note", "record_id": "other", "capture_id": "c", "region_type": "marginal_note", "polygon": [[90, 90]]},
    ]
    class Query:
        def table(self, *args): return self
        def select(self, *args): return self
        def eq(self, *args): return self
        def order(self, *args): return self
        def execute(self): return SimpleNamespace(data=regions)

    data = {"regions": regions, "records": [{"id": "r", "record_type": "baptism"}, {"id": "other", "record_type": "death"}],
            "images": [{"id": "p", "digital_order": 1}],
            "lines": [{"id": "line", "region_id": "note", "polygon": [[90, 90]], "reading_order": 1}]}
    monkeypatch.setattr(pages, "_image", lambda _: {"id": "p"})
    monkeypatch.setattr(pages, "_client", Query)
    monkeypatch.setattr(pages, "_ensure_capture", lambda _: {"id": "c"})
    monkeypatch.setattr(pages, "_select_in", lambda table, *args: data.get(table, []))
    monkeypatch.setattr(pages, "_record_contents", lambda _: {})
    result = pages.list_annotations("p")
    fragments = [r for r in result if r["type"] == "record"]
    assert {r["id"] for r in fragments} == {"first", "second"}
    for fragment in fragments:
        original = next(r for r in regions if r["id"] == fragment["id"])
        assert fragment["polygon"] == original["polygon"]
    assert next(r for r in result if r["id"] == "note")["record_id"] == "other"


def test_invalid_membership_is_rejected_before_any_mutation(monkeypatch):
    from types import SimpleNamespace
    from fastapi import HTTPException
    from app.backend.app.api import pages

    class ReadOnlyQuery:
        def table(self, *args): return self
        def select(self, *args): return self
        def eq(self, *args): return self
        def execute(self): return SimpleNamespace(data=[])

    monkeypatch.setattr(pages, "_image", lambda _: {"id": "p", "document_id": "book"})
    monkeypatch.setattr(pages, "_client", ReadOnlyQuery)
    monkeypatch.setattr(pages, "_ensure_capture", lambda _: {"id": "c"})
    monkeypatch.setattr(pages, "_select_in", lambda *args: [])
    with pytest.raises(HTTPException) as exc:
        pages.replace_annotations("p", [AnnotationIn(id="note", type="region", record_id="foreign")])
    assert exc.value.status_code == 422
