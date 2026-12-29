from types import SimpleNamespace
from uuid import UUID
from unittest.mock import Mock
import pytest
from fastapi import HTTPException
from app.backend.app.api import region_reviews as review

A="11111111-1111-1111-1111-111111111111"
B="22222222-2222-2222-2222-222222222222"
P="33333333-3333-3333-3333-333333333333"
Q="44444444-4444-4444-4444-444444444444"
USER="55555555-5555-5555-5555-555555555555"

def region(id,order):return dict(id=id,capture_id="capture",type="region",reading_order=order,polygon=[[0,0],[100,0],[100,50],[0,50]],region_type="MainZone",record_id=None,parent_id=None)

@pytest.fixture
def graph(monkeypatch):
    a,b=region(A,1),region(B,2)
    tables={"region_review_steps":[],"region_continuations":[]}
    monkeypatch.setattr(review.flow,"_book",lambda doc:([{"id":P,"digital_order":1},{"id":Q,"digital_order":3}],{P:[a],Q:[b]}))
    monkeypatch.setattr(review.pages,"_select_in",lambda table,*args,**kw:tables[table])
    return a,b,tables

def test_order_and_linked_parts_are_resolved_on_both_sides(graph):
    a,b,tables=graph
    tables["region_continuations"]=[{"source_id":A,"target_id":B}]
    state=review.state("book")
    assert state["next"]["id"]==A
    assert state["areas"][0]["next"]==dict(regionId=B,pageId=Q,pageNumber=3)
    assert state["areas"][1]["previous"]==dict(regionId=A,pageId=P,pageNumber=1)

def test_legacy_predecessor_resolves_both_sides_across_pages(graph):
    a,b,_=graph
    a.update(region_type="record",record_id=USER)
    b.update(region_type="record",record_id=USER,continues_region_id=A)
    first,last=review.state("book")["areas"]
    assert first["next"]==dict(regionId=B,pageId=Q,pageNumber=3)
    assert last["previous"]==dict(regionId=A,pageId=P,pageNumber=1)


def test_shared_record_resolves_an_existing_cross_page_continuation(graph):
    a, b, tables = graph
    for row in (a, b):
        row.update(region_type="record", record_id=USER)
    first, last = review.state("book")["areas"]
    assert first["next"]["regionId"] == B
    assert last["previous"]["regionId"] == A
    assert tables["region_continuations"] == []

    # Tirar a continuação deve continuar valendo após reler a associação legada.
    tables["region_review_steps"] = [dict(region_id=B, previous_status="start", next_status="end")]
    first, last = review.state("book")["areas"]
    assert first["next"] is None and last["previous"] is None


def test_explicit_edge_overrides_the_order_of_an_existing_record(graph):
    a, b, tables = graph
    for row in (a, b):
        row.update(region_type="record", record_id=USER)
    tables["region_continuations"] = [dict(source_id=B, target_id=A)]
    first, last = review.state("book")["areas"]
    assert first["previous"]["regionId"] == B and first["next"] is None
    assert last["next"]["regionId"] == A and last["previous"] is None


def test_same_page_areas_require_explicit_fragment_order(graph, monkeypatch):
    a, b, _ = graph
    for row in (a, b):
        row.update(region_type="record", record_id=USER)
    monkeypatch.setattr(review.flow, "_book", lambda doc: ([{"id": P, "digital_order": 1}], {P: [a, b]}))
    first, last = review.state("book")["areas"]
    assert first["next"] is None and last["previous"] is None

    a["fragment_order"], b["fragment_order"] = 2, 1
    first, last = review.state("book")["areas"]
    assert first["previous"]["regionId"] == B and last["next"]["regionId"] == A


def test_legacy_fragment_role_preserves_an_explicit_but_unlocated_origin(graph):
    _, b, tables = graph
    b.update(region_type="record", record_id=USER, fragment_role="continuation")
    last = review.state("book")["areas"][1]
    assert last["previousDeclared"] and last["previousStatus"] == "pending" and last["previous"] is None

    tables["region_review_steps"] = [dict(region_id=B, previous_status="start", next_status="end")]
    last = review.state("book")["areas"][1]
    assert not last["previousDeclared"] and last["previousStatus"] == "start"

def test_geometry_or_classification_edit_invalidates_confirmation(graph):
    a,b,tables=graph
    tables["region_review_steps"]=[dict(region_id=A,snapshot=review.snapshot(a),reviewed_at="now",previous_status="start",next_status="end")]
    assert review.state("book")["next"]["id"]==B
    a["region_type"]="GraphicZone"
    result=review.state("book")
    assert result["next"]["id"]==A and result["areas"][0]["stale"]

def test_new_link_invalidates_old_end_marker_and_removed_target_becomes_pending(graph):
    a,b,tables=graph
    tables["region_review_steps"]=[dict(region_id=A,snapshot=review.snapshot(a),reviewed_at="now",previous_status="start",next_status="end")]
    tables["region_continuations"]=[{"source_id":A,"target_id":B}]
    assert not review.state("book")["areas"][0]["reviewed"]
    tables["region_review_steps"][0]["next_status"]="linked"
    tables["region_continuations"]=[]
    area=review.state("book")["areas"][0]
    assert area["nextStatus"]=="pending" and not area["reviewed"]

def test_endpoint_rejects_stale_and_out_of_sequence_requests(graph,monkeypatch):
    a,b,tables=graph
    def table(name):
        return SimpleNamespace(select=lambda *args:SimpleNamespace(eq=lambda *args:SimpleNamespace(limit=lambda *args:SimpleNamespace(execute=lambda:SimpleNamespace(data=[b] if name=="regions" else [{"image_id":Q}])))))
    client=Mock();client.table=table
    monkeypatch.setattr(review.pages,"_client",lambda:client)
    monkeypatch.setattr(review.pages,"_image",lambda id:{"document_id":"book"})
    payload=review.ReviewIn(expected_signature=review.flow.digest(review.snapshot(b)),previous_status="start",next_status="end",confirm=True)
    with pytest.raises(HTTPException) as error:review.save_review(UUID(B),payload,SimpleNamespace(id=USER))
    assert error.value.status_code==409
    client.rpc.assert_not_called()
    payload.confirm=False;payload.expected_signature="old"
    with pytest.raises(HTTPException):review.save_review(UUID(B),payload,SimpleNamespace(id=USER))
    client.rpc.assert_not_called()

def test_draft_keeps_actor_from_session_and_uses_transactional_rpc(graph,monkeypatch):
    a,b,tables=graph
    def table(name):
        return SimpleNamespace(select=lambda *args:SimpleNamespace(eq=lambda *args:SimpleNamespace(limit=lambda *args:SimpleNamespace(execute=lambda:SimpleNamespace(data=[a] if name=="regions" else [{"image_id":P}])))))
    client=Mock();client.table=table
    monkeypatch.setattr(review.pages,"_client",lambda:client)
    monkeypatch.setattr(review.pages,"_image",lambda id:{"document_id":"book"})
    payload=review.ReviewIn(expected_signature=review.flow.digest(review.snapshot(a)),previous_status="start",next_status="pending",confirm=False)
    review.save_review(UUID(A),payload,SimpleNamespace(id=USER))
    args=client.rpc.call_args.args
    assert args[0]=="save_region_decision"
    assert args[1]["p_actor"]==USER and args[1]["p_confirm"] is False


def test_target_reclassification_invalidates_previously_confirmed_source(graph):
    a,b,tables=graph
    tables["region_continuations"]=[{"source_id":A,"target_id":B}]
    tables["region_review_steps"]=[dict(region_id=A,snapshot=review.snapshot(a),reviewed_at="now",previous_status="start",next_status="linked")]
    assert review.state("book")["areas"][0]["reviewed"]
    b["region_type"]="GraphicZone"
    source=review.state("book")["areas"][0]
    assert source["stale"] and not source["reviewed"]


def test_three_parts_include_middle_with_both_links_and_same_image_destination(graph,monkeypatch):
    a,b,tables=graph
    third=region("66666666-6666-6666-6666-666666666666",3)
    monkeypatch.setattr(review.flow,"_book",lambda doc:([{"id":P,"digital_order":1},{"id":Q,"digital_order":3}],{P:[a],Q:[b,third]}))
    tables["region_continuations"]=[{"source_id":A,"target_id":B},{"source_id":B,"target_id":third["id"]}]
    areas=review.state("book")["areas"]
    assert areas[1]["previous"]["regionId"]==A
    assert areas[1]["next"]["regionId"]==third["id"]
    assert areas[1]["next"]["pageId"]==Q
    assert areas[2]["previous"]["regionId"]==B


def test_uncertain_area_is_skipped_without_becoming_verified(graph):
    a,b,tables=graph
    tables["region_review_steps"]=[dict(region_id=A,snapshot=review.snapshot(a),uncertain=True,reviewed_at=None,previous_status="pending",next_status="pending")]
    current=review.state("book")
    assert current["areas"][0]["uncertain"] and not current["areas"][0]["reviewed"]
    assert current["next"]["id"]==B
    a["polygon"]=[[0,0],[110,0],[110,50],[0,50]]
    assert review.state("book")["next"]["id"]==A

def test_primary_text_only_is_a_first_pass_region_without_duplicate_frame(graph):
    a,b,tables=graph
    a["region_type"]="main_text";a["record_id"]="unit"
    assert review.state("book")["areas"][0]["firstPass"]
