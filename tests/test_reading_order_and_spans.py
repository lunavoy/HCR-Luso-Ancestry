"""Ordem de leitura do registro e marcações que atravessam linhas (Contextualizar)."""
import pytest
from fastapi import HTTPException

from app.backend.app.api import contextualizar, lapidar


def line(id, y, order=0, region="r1"):
    return {"id": id, "region_id": region, "reading_order": order, "baseline": [[0, y], [100, y]]}


def test_lines_drawn_later_enter_by_position_not_at_the_top():
    rows = [line("a", 10, 1), line("b", 20, 2), line("c", 40, 3), line("new", 30, 0)]
    assert [r["id"] for r in lapidar.order_lines(rows, ["r1"])] == ["a", "b", "new", "c"]


def test_saved_line_order_wins_over_position():
    rows = [line("a", 30, 2), line("b", 10, 1), line("c", 20, 3)]
    assert [r["id"] for r in lapidar.order_lines(rows, ["r1"])] == ["b", "a", "c"]


def test_without_a_saved_order_areas_keep_the_page_order():
    regions = [{"id": "main", "region_type": "main_text", "reading_order": 8, "polygon": []},
               {"id": "num", "region_type": "record_number", "reading_order": 15, "polygon": []}]
    assert [r["id"] for r in lapidar.order_regions(regions, lambda r: 1)] == ["main", "num"]


def test_saved_area_order_of_the_record_wins():
    regions = [{"id": "num", "region_type": "record_number", "polygon": []},
               {"id": "main", "region_type": "main_text", "polygon": []},
               {"id": "seal", "region_type": "seal", "polygon": []}]
    assert [r["id"] for r in lapidar.order_regions(regions, lambda r: 1, ["main", "num"])] == ["main", "num", "seal"]


def state_with(lines):
    return {"lines": [{"id": i, "page_id": "p", "validated": True, "version": {"id": f"v{i}", "text": t}} for i, t in lines]}


def test_span_across_lines_joins_the_literal_text():
    state = state_with([("l1", "aos 22 dias"), ("l2", "nesta igreja paroquial")])
    payload = contextualizar.MentionIn(field_name="place", segments=[
        {"line_id": "l1", "transcription_id": "vl1", "token_start": 1, "token_end": 2},
        {"line_id": "l2", "transcription_id": "vl2", "token_start": 0, "token_end": 2}])
    segments = contextualizar._segments_of(payload, state)
    assert " ".join(s["text"] for s in segments) == "22 dias nesta igreja paroquial"


def test_span_must_be_continuous_between_lines():
    state = state_with([("l1", "aos 22 dias"), ("l2", "nesta igreja paroquial"), ("l3", "de Tinhela")])
    gap = contextualizar.MentionIn(field_name="place", segments=[
        {"line_id": "l1", "transcription_id": "vl1", "token_start": 0, "token_end": 1},
        {"line_id": "l2", "transcription_id": "vl2", "token_start": 0, "token_end": 0}])
    with pytest.raises(HTTPException):
        contextualizar._segments_of(gap, state)
    skipped = contextualizar.MentionIn(field_name="place", segments=[
        {"line_id": "l1", "transcription_id": "vl1", "token_start": 0, "token_end": 2},
        {"line_id": "l3", "transcription_id": "vl3", "token_start": 0, "token_end": 0}])
    with pytest.raises(HTTPException):
        contextualizar._segments_of(skipped, state)
