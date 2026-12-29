from types import SimpleNamespace
from uuid import UUID
from unittest.mock import Mock
import pytest
from fastapi import HTTPException
from app.backend.app.api import region_workflow as flow

PAGE = "11111111-1111-1111-1111-111111111111"
OTHER = "22222222-2222-2222-2222-222222222222"
RECORD = "33333333-3333-3333-3333-333333333333"
USER = "55555555-5555-5555-5555-555555555555"

@pytest.fixture(autouse=True)
def sequential_review_available(monkeypatch):
    from app.backend.app.api import region_reviews
    monkeypatch.setattr(region_reviews,"state",lambda *args,**kwargs:{"available":True,"areas":[],"next":None})

def region(id="area", **values):
    return {"id":id,"type":"region","polygon":[[0,0],[100,0],[100,100],[0,100]],"region_type":"main_text","record_id":RECORD,"record_type":"baptism",**values}

def test_geometry_checkpoint_survives_new_independent_component_but_not_resegmentation():
    rows=[region(region_type="MainZone")]
    checkpoint={"phase":1,"annotation_signature":flow.signature(rows,1)}
    assert flow.checkpoint_valid(checkpoint,rows+[region("seal",region_type="seal")])
    assert not flow.checkpoint_valid(checkpoint,[])
    assert not flow.checkpoint_valid(checkpoint,[region(region_type="MainZone",polygon=[[0,0],[80,0],[80,100],[0,100]])])

def test_composition_uses_explicit_record_link_across_pages_and_never_parent():
    frame=region("frame",type="record",region_type="record")
    assert flow.composition_valid([frame],[frame,region()])
    assert not flow.composition_valid([frame],[frame,region(record_id=None,parent_id="frame")])
    assert not flow.composition_valid([region(record_id=None)],[region(record_id=None)])
    assert not flow.composition_valid([region(region_type="unclassified")],[region()])

def test_composition_checkpoint_invalidated_by_component_or_link_changes_but_not_lines():
    rows=[region()]
    checkpoint={"phase":2,"annotation_signature":flow.signature(rows,2)}
    assert flow.checkpoint_valid(checkpoint,rows+[{"id":"line","type":"line","corrected_text":"new"}])
    assert not flow.checkpoint_valid(checkpoint,[region(record_id=OTHER)])
    assert not flow.checkpoint_valid(checkpoint,rows+[region("seal",region_type="seal")])

@pytest.fixture
def endpoint(monkeypatch):
    rows=[region()]
    state={"pages":[{"pageId":PAGE,"segmented":True,"regionsReviewed":True,"componentsReviewed":False,"signature":flow.digest(flow.signature(rows,2))}],"allRegionsReviewed":True}
    client=Mock()
    monkeypatch.setattr(flow.pages,"_client",lambda:client)
    monkeypatch.setattr(flow.pages,"_image",lambda pid:{"id":pid,"document_id":"book"})
    def snapshot(doc,context=None):
        if context is not None:
            from app.backend.app.api import region_reviews
            context['reviews']=region_reviews.state(doc)
        return state,{PAGE:rows}
    monkeypatch.setattr(flow,"_state",snapshot)
    return state,rows,client

def confirm(state,phase=2,**values):
    payload=flow.CheckpointIn(phase=phase,expected_signature=state["pages"][0]["signature"],**values)
    return flow.confirm_checkpoint(UUID(PAGE),payload,SimpleNamespace(id=USER,app_metadata={"workspace_level":"cacho"}))

def test_book_gate_and_three_facts_required_before_component_checkpoint(endpoint):
    state,rows,client=endpoint
    state["allRegionsReviewed"]=False
    with pytest.raises(HTTPException) as error: confirm(state)
    assert error.value.status_code==409
    state["allRegionsReviewed"]=True
    for facts in ({},{RECORD:{"person":True,"date":True,"place":False}}):
        with pytest.raises(HTTPException) as error: confirm(state,event_facts=facts)
        assert error.value.status_code==422
    client.table.assert_not_called()
    confirm(state,event_facts={RECORD:{"person":True,"date":True,"place":True}})
    payload=client.table.return_value.upsert.call_args.args[0]
    assert payload["confirmed_by"]==USER
    assert payload["phase"]==2
    assert PAGE not in flow.pages._saving_annotations

def test_stale_snapshot_cannot_confirm_and_lock_is_released(endpoint):
    state,rows,client=endpoint
    state["pages"][0]["signature"]="stale"
    with pytest.raises(HTTPException) as error: confirm(state)
    assert error.value.status_code==409
    client.table.assert_not_called()
    assert PAGE not in flow.pages._saving_annotations

def test_empty_page_requires_explicit_human_review(endpoint):
    state,rows,client=endpoint
    rows.clear()
    state["pages"][0]["signature"]=flow.digest(flow.signature(rows,2))
    with pytest.raises(HTTPException) as error: confirm(state,phase=1)
    assert error.value.status_code==422
    confirm(state,phase=1,empty_page=True)
    assert client.table.return_value.upsert.call_args.args[0]["annotation_signature"]=={}

def test_missing_main_text_in_other_pages_or_extraneous_facts_rejected(endpoint):
    state,rows,client=endpoint
    rows[0]["region_type"]="record"
    state["pages"][0]["signature"]=flow.digest(flow.signature(rows,2))
    with pytest.raises(HTTPException) as error: confirm(state,event_facts={RECORD:{"person":True,"date":True,"place":True}})
    assert error.value.status_code==422
    rows[0]["region_type"]="main_text"
    state["pages"][0]["signature"]=flow.digest(flow.signature(rows,2))
    with pytest.raises(HTTPException): confirm(state,event_facts={RECORD:{"person":True,"date":True,"place":True},OTHER:{"person":True,"date":True,"place":True}})
    client.table.assert_not_called()


def test_document_progress_requires_every_page_and_reopens_missing_cross_page_main_text(monkeypatch):
    frame=region("frame",type="record",region_type="record")
    text=region("text")
    annotations={PAGE:[frame],OTHER:[text]}
    images=[{"id":PAGE,"pagexml_storage_path":"one.xml"},{"id":OTHER,"pagexml_storage_path":"two.xml"}]
    checkpoints=[{"page_id":PAGE,"phase":1,"annotation_signature":flow.signature([frame],1)},
                 {"page_id":PAGE,"phase":2,"annotation_signature":flow.signature([frame],2)}]
    monkeypatch.setattr(flow,"_book",lambda doc:(images,annotations))
    monkeypatch.setattr(flow,"_checkpoints",lambda ids:checkpoints)
    state,_=flow._state("book")
    assert not state["allRegionsReviewed"]
    assert not state["pages"][0]["componentsReviewed"]
    checkpoints.append({"page_id":OTHER,"phase":1,"annotation_signature":flow.signature([text],1)})
    state,_=flow._state("book")
    assert state["allRegionsReviewed"] and state["pages"][0]["componentsReviewed"]
    annotations[OTHER]=[]
    state,_=flow._state("book")
    assert not state["allRegionsReviewed"]
    assert not state["pages"][0]["componentsReviewed"]


def test_checkpoint_query_uses_composite_key_order_not_nonexistent_id(monkeypatch):
    calls=[]
    class Query:
        def __init__(self): self.keys=[]; self.ids=[]
        def select(self,*args): return self
        def in_(self,column,ids): self.ids=ids; return self
        def order(self,key):
            assert key in ("page_id","phase"), "checkpoint table has no id column"
            self.keys.append(key); return self
        def range(self,start,end): return self
        def execute(self):
            calls.append(self.keys)
            return SimpleNamespace(data=[{"page_id":pid,"phase":phase} for pid in self.ids for phase in (1,2)])
    monkeypatch.setattr(flow.pages,"_client",lambda:SimpleNamespace(table=lambda name:Query()))
    rows=flow._checkpoints([f"page-{i}" for i in range(201)])
    assert len(rows)==402
    assert calls==[["page_id","phase"],["page_id","phase"]]


def test_place_from_book_metadata_records_provenance_and_rejects_wrong_parish(endpoint):
    state,rows,client=endpoint
    client.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data=[{"id":"book","metadata":{"parish":"Tinhela","municipality":"Valpaços","district":"Vila Real"}}]
    facts={RECORD:{"person":True,"date":True,"place":True,"place_source":"book_metadata","place_value":"Outra paróquia"}}
    with pytest.raises(HTTPException) as error: confirm(state,event_facts=facts)
    assert error.value.status_code==409
    facts[RECORD]["place_value"]="Tinhela"
    confirm(state,event_facts=facts)
    saved=client.table.return_value.upsert.call_args.args[0]["event_facts"][RECORD]
    assert saved["place_source"]=="book_metadata"
    assert saved["place_context"]=={"document_id":"book","parish":"Tinhela","municipality":"Valpaços","district":"Vila Real"}

def test_book_metadata_place_cannot_be_confirmed_without_parish_or_explicit_check(endpoint):
    state,rows,client=endpoint
    client.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data=[{"id":"book","metadata":{}}]
    facts={RECORD:{"person":True,"date":True,"place":True,"place_source":"book_metadata","place_value":"Tinhela"}}
    with pytest.raises(HTTPException) as error: confirm(state,event_facts=facts)
    assert error.value.status_code==422
    facts[RECORD]["place"]=False
    with pytest.raises(HTTPException): confirm(state,event_facts=facts)
    client.table.return_value.upsert.assert_not_called()


def test_changing_book_metadata_reopens_context_confirmation_without_rewriting_history():
    checkpoint={"event_facts":{"event":{"place_source":"book_metadata","place_context":{"parish":"Tinhela","municipality":"Valpaços","district":"Vila Real"}}}}
    assert flow.metadata_context_valid(checkpoint,{"parish":"Tinhela","municipality":"Valpaços","district":"Vila Real"})
    assert not flow.metadata_context_valid(checkpoint,{"parish":"Outra","municipality":"Valpaços","district":"Vila Real"})
    assert checkpoint["event_facts"]["event"]["place_context"]["parish"]=="Tinhela"
    assert flow.metadata_context_valid({"event_facts":{"event":{"place_source":"text"}}},{})


def test_main_text_only_requires_no_extra_frame_and_becomes_component_when_frame_exists():
    text=region("text")
    assert flow.overview_regions([text])==[text]
    frame=region("frame",type="record",region_type="record")
    assert flow.overview_regions([frame,text])==[frame]
