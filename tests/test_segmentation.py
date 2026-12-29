from copy import deepcopy
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4
import json
import pytest
from fastapi.testclient import TestClient
from app.backend.app.api import segmentation
from app.backend.app.core.auth import current_user, require_workspace_access
from app.backend.app.core.segmentation_review import consensus_counts, consensus_weights, events_for_pages, record_checks, signature, enrich_training_lines
from app.backend.app.main import app

BOOK, PAGE, CAPTURE, REGION, LINE, WORD = (str(uuid4()) for _ in range(6))
POLY = [[0,0],[100,0],[100,50],[0,50]]


class Query:
    def __init__(self,db,table):self.db,self.table,self.filters,self.payload,self.bounds,self.orders,self.maximum=db,table,[],None,None,[],None
    def select(self,*args):return self
    def eq(self,k,v):self.filters.append(lambda r:r.get(k)==v);return self
    def in_(self,k,v):self.filters.append(lambda r:r.get(k) in v);return self
    def contains(self,k,v):
        if isinstance(v,str):v=json.loads(v)
        self.filters.append(lambda r:any(all(item.get(key)==value for key,value in needle.items()) for item in r.get(k,[]) for needle in v));return self
    def order(self,key,desc=False):self.orders.append((key,desc));return self
    def range(self,a,b):self.bounds=(a,b);return self
    def limit(self,n):self.maximum=n;return self
    def insert(self,p):self.payload=p;return self
    def execute(self):
        rows=self.db.setdefault(self.table,[])
        if self.payload is not None:
            value={"id":len(rows)+1,"created_at":datetime.now(timezone.utc).isoformat(),**deepcopy(self.payload)}
            rows.append(value);return SimpleNamespace(data=[deepcopy(value)])
        result=[r for r in rows if all(test(r) for test in self.filters)]
        for key,desc in reversed(self.orders):result.sort(key=lambda r:r.get(key,0),reverse=desc)
        if self.maximum is not None:result=result[:self.maximum]
        if self.bounds:result=result[self.bounds[0]:self.bounds[1]+1]
        return SimpleNamespace(data=deepcopy(result))


@pytest.fixture
def fixture(monkeypatch):
    db={"regions":[{"id":REGION,"capture_id":CAPTURE,"polygon":POLY,"region_type":"unclassified","is_verified":False}],
        "lines":[{"id":LINE,"region_id":REGION,"polygon":POLY,"baseline":[[0,40],[100,40]],"is_verified":False}],
        "words":[{"id":WORD,"line_id":LINE,"polygon":POLY,"is_verified":False}],
        "face_captures":[{"id":CAPTURE,"image_id":PAGE}]}
    client=SimpleNamespace(table=lambda table:Query(db,table))
    actor=SimpleNamespace(id=str(uuid4()),app_metadata={},is_anonymous=False)
    monkeypatch.setattr(segmentation.pages,"_client",lambda:client)
    monkeypatch.setattr(segmentation.pages,"_image",lambda _: {"id":PAGE,"document_id":BOOK,"digital_order":1})
    monkeypatch.setattr(segmentation.pages,"_ensure_capture",lambda _: {"id":CAPTURE})
    monkeypatch.setattr(segmentation.pages,"_select_in",lambda table,column,ids,*args,**kwargs:deepcopy([r for r in db.get(table,[]) if r.get(column) in ids]))
    images=[{"id":PAGE,"digital_order":1,"pagexml_storage_path":"done.xml"}]
    def book_items(_,stages=segmentation.STAGES,_images=None,_record_areas=False):return (deepcopy(images),
                              [segmentation.item_wire(r,stage,PAGE) for stage,table in (("regions","regions"),("lines","lines"),("words","words")) if stage in stages for r in db[table]])
    monkeypatch.setattr(segmentation,"book_items",book_items)
    monkeypatch.setattr(segmentation,"book_images",lambda _:deepcopy(images))
    app.dependency_overrides[current_user]=lambda:actor
    app.dependency_overrides[require_workspace_access]=lambda:actor
    try:
        with TestClient(app) as session:yield db,client,actor,session
    finally:
        app.dependency_overrides.pop(current_user,None);app.dependency_overrides.pop(require_workspace_access,None)


def vote(session,stage,item,status="confirmed",shape=None):
    shape=shape or {"polygon":POLY,"baseline":[[0,40],[100,40]] if stage=="lines" else [],"parent_id":REGION if stage=="lines" else LINE if stage=="words" else None}
    return session.put(f"/api/segmentation/pages/{PAGE}/items/{item}",json={"stage":stage,"status":status,"geometry":shape})


def test_geometry_only_confirmation_uncertainty_and_sequential_completion(fixture):
    db,_,actor,session=fixture
    route=f"/api/segmentation/documents/{BOOK}"
    assert session.post(route+"/complete",json={"stage":"regions"}).status_code==409
    assert vote(session,"regions",REGION).status_code==200  # no type or event facts required
    assert session.post(route+"/complete",json={"stage":"regions"}).status_code==200
    assert vote(session,"lines",LINE,"uncertain").status_code==200
    assert session.post(route+"/complete",json={"stage":"lines"}).status_code==200
    assert vote(session,"words",WORD).status_code==200
    completed=session.post(route+"/complete",json={"stage":"words"})
    assert completed.status_code==200 and all(s["completed"] for s in completed.json()["stages"])
    assert not db["lines"][0]["is_verified"] and not db["regions"][0]["is_verified"]
    assert all(row["user_id"]==actor.id for row in db["workspace_changes"])
    assert not db.get("line_validation_events")


def test_decisions_are_per_user_and_geometry_edits_invalidate_them(fixture):
    db,_,actor,session=fixture
    assert vote(session,"regions",REGION).status_code==200
    other=SimpleNamespace(id=str(uuid4()))
    app.dependency_overrides[current_user]=lambda:other
    value=session.get(f"/api/segmentation/documents/{BOOK}").json()
    assert value["items"][0]["status"]=="pending"
    app.dependency_overrides[current_user]=lambda:actor
    db["regions"][0]["polygon"]=[[0,0],[90,0],[90,50],[0,50]]
    value=session.get(f"/api/segmentation/documents/{BOOK}").json()
    assert value["items"][0]["status"]=="pending"
    assert vote(session,"regions",REGION).status_code==409
    assert len(db["workspace_changes"])==1


def test_wrong_page_and_actor_override_are_rejected(fixture):
    _,_,_,session=fixture
    response=session.put(f"/api/segmentation/pages/{uuid4()}/items/{REGION}",json={"stage":"regions","status":"confirmed","geometry":{"polygon":POLY}})
    assert response.status_code==404
    response=session.put(f"/api/segmentation/pages/{PAGE}/items/{REGION}",json={"stage":"regions","status":"confirmed","user_id":str(uuid4()),"geometry":{"polygon":POLY}})
    assert response.status_code==422


def test_page_refresh_keeps_user_status_and_returns_only_geometry(fixture):
    _,_,_,session=fixture
    assert vote(session,"regions",REGION,"uncertain").status_code==200
    response=session.get(f"/api/segmentation/pages/{PAGE}")
    assert response.status_code==200
    assert response.headers['cache-control']=='no-store'
    value=response.json()
    assert len(value['items'])==3
    assert next(i for i in value['items'] if i['id']==REGION)['status']=='uncertain'
    assert all('corrected_text' not in i and 'record_type' not in i for i in value['items'])


def test_adjusted_word_mark_survives_reload_without_an_original_polygon_column(fixture):
    _,_,actor,session=fixture
    segmentation.append_event(PAGE,actor.id,{'event':'geometry','action':'adjust','id':WORD,'stage':'words','geometry_before':{'polygon':[]},'geometry_after':{'polygon':POLY,'baseline':[],'parent_id':LINE}})
    page=session.get(f'/api/segmentation/pages/{PAGE}').json()
    assert next(i for i in page['items'] if i['id']==WORD)['adjusted'] is True


def test_three_distinct_matching_geometry_votes_no_duplicate_credit_and_uncertain_excluded(fixture):
    db,client,actor,session=fixture
    people=[str(uuid4()) for _ in range(3)]
    for person in [*people,people[0]]:
        app.dependency_overrides[current_user]=lambda person=person:SimpleNamespace(id=person)
        assert vote(session,"lines",LINE).status_code==200
    rows=[{"id":LINE,"page_id":PAGE}]
    assert enrich_training_lines(client,rows)[0]["geometry_confirmations"]==3
    assert vote(session,"lines",LINE,"uncertain").status_code==200
    assert enrich_training_lines(client,rows)[0]["geometry_confirmations"]==2
    db["lines"][0]["polygon"]=[[0,0],[99,0],[99,50],[0,50]]
    assert enrich_training_lines(client,rows)[0]["geometry_confirmations"]==0


def test_empty_page_requires_explicit_check_and_later_stage_requires_previous(fixture):
    db,_,_,session=fixture
    db["regions"].clear();db["lines"].clear();db["words"].clear()
    route=f"/api/segmentation/documents/{BOOK}/complete"
    assert session.post(route,json={"stage":"regions"}).status_code==409
    assert session.post(route,json={"stage":"lines","page_id":PAGE}).status_code==409
    assert session.post(route,json={"stage":"regions","page_id":PAGE}).status_code==200
    assert session.post(route,json={"stage":"regions"}).status_code==200


def test_retries_are_idempotent_but_changed_decisions_are_preserved(fixture):
    db,_,_,session=fixture
    for _ in range(2):assert vote(session,'regions',REGION).status_code==200
    assert len(db['workspace_changes'])==1
    assert vote(session,'regions',REGION,'uncertain').status_code==200
    assert vote(session,'regions',REGION).status_code==200
    assert len(db['workspace_changes'])==3
    route=f'/api/segmentation/documents/{BOOK}/complete'
    for _ in range(2):assert session.post(route,json={'stage':'regions','page_id':PAGE,'compact':True}).status_code==200
    assert len(db['workspace_changes'])==4
    for _ in range(2):assert session.post(route,json={'stage':'regions'}).status_code==200
    assert len(db['workspace_changes'])==5


def test_compact_region_page_never_loads_the_book_or_other_layers(fixture,monkeypatch):
    db,_,_,session=fixture
    assert vote(session,'regions',REGION).status_code==200
    monkeypatch.setattr(segmentation,'book_items',lambda *args:pytest.fail('page completion loaded the entire book'))
    select=segmentation.pages._select_in
    def only_regions(table,*args,**kwargs):
        assert table not in ('lines','words')
        return select(table,*args,**kwargs)
    monkeypatch.setattr(segmentation.pages,'_select_in',only_regions)
    route=f'/api/segmentation/documents/{BOOK}/complete'
    response=session.post(route,json={'stage':'regions','page_id':PAGE,'compact':True})
    assert response.status_code==200
    value=response.json()
    assert value['stage']=='regions' and value['page']['checked']['regions']
    assert [a['id'] for a in value['items']]==[REGION]
    assert not db['lines'][0]['is_verified']
    assert session.post(f'/api/segmentation/documents/{uuid4()}/complete',json={'stage':'regions','page_id':PAGE,'compact':True}).status_code==404


def test_compact_later_pass_requires_previous_and_failed_completion_writes_nothing(fixture):
    db,_,_,session=fixture
    route=f'/api/segmentation/documents/{BOOK}/complete'
    assert session.post(route,json={'stage':'lines','page_id':PAGE,'compact':True}).status_code==409
    assert not db.get('workspace_changes')
    assert session.post(route,json={'stage':'regions','page_id':PAGE,'compact':True}).status_code==409
    assert not db.get('workspace_changes')
    assert vote(session,'regions',REGION).status_code==200
    assert session.post(route,json={'stage':'regions'}).status_code==200
    assert vote(session,'lines',LINE).status_code==200
    assert session.post(route,json={'stage':'lines','page_id':PAGE,'compact':True}).status_code==200


def batch_payload(db,stage):
    table=segmentation.TABLES[stage]
    return {'stage':stage,'items':[{'id':r['id'],'geometry':segmentation.geometry(r,stage)} for r in db[table]]}


@pytest.mark.parametrize('stage',['regions','lines','words'])
def test_batch_confirms_only_current_layer_in_one_insert_and_retries_are_idempotent(fixture,stage):
    db,_,actor,session=fixture
    table=segmentation.TABLES[stage]
    original=db[table][0]
    db[table]+=[{**original,'id':str(uuid4())},{**original,'id':str(uuid4())}]
    assert vote(session,stage,original['id']).status_code==200
    assert vote(session,stage,db[table][1]['id'],'uncertain').status_code==200
    before=len(db['workspace_changes'])
    route=f'/api/segmentation/pages/{PAGE}/confirm-all'
    payload=batch_payload(db,stage)
    response=session.put(route,json=payload)
    assert response.status_code==200
    result=response.json()
    assert result['stage']==stage and len(result['items'])==3
    assert all(i['status']=='confirmed' for i in result['items'])
    assert result['page']['checked'][stage] is False
    assert len(db['workspace_changes'])==before+1
    saved=db['workspace_changes'][-1]
    assert saved['user_id']==actor.id and len(saved['changes'])==2
    assert all(e['stage']==stage and e['confirmation_mode']=='page' for e in saved['changes'])
    assert session.put(route,json=payload).status_code==200
    assert len(db['workspace_changes'])==before+1
    assert not db.get('line_validation_events')
    assert not any(r['is_verified'] for kind in ('regions','lines','words') for r in db[kind])
    state=session.get(f'/api/segmentation/documents/{BOOK}').json()
    assert all(i['status']=='pending' for i in state['items'] if i['stage']!=stage)


@pytest.mark.parametrize('stage',['regions','lines','words'])
def test_batch_confirms_selected_items_only(fixture, stage):
    db, _, _, session = fixture
    rows = db[segmentation.TABLES[stage]]
    rows.append({**rows[0], 'id': str(uuid4())})
    payload = batch_payload(db, stage)
    selected = payload['items'][0]
    payload.update(items=[selected], selection_only=True)
    response = session.put(f'/api/segmentation/pages/{PAGE}/confirm-all', json=payload)
    assert response.status_code == 200
    items = {item['id']: item['status'] for item in response.json()['items']}
    assert items == {selected['id']: 'confirmed', rows[-1]['id']: 'pending'}
    changes = db['workspace_changes'][-1]['changes']
    assert len(changes) == 1 and changes[0]['confirmation_mode'] == 'selection'


@pytest.mark.parametrize('problem',['stale','missing','extra','duplicate'])
def test_batch_rejects_entire_changed_or_mismatched_image_without_partial_votes(fixture,problem):
    db,_,_,session=fixture
    db['regions'].append({**db['regions'][0],'id':str(uuid4())})
    payload=batch_payload(db,'regions')
    if problem=='stale':payload['items'][-1]['geometry']['polygon']=[[0,0],[90,0],[90,50],[0,50]]
    elif problem=='missing':payload['items'].pop()
    elif problem=='extra':payload['items'].append({**payload['items'][0],'id':str(uuid4())})
    else:payload['items'].append(payload['items'][0])
    response=session.put(f'/api/segmentation/pages/{PAGE}/confirm-all',json=payload)
    assert response.status_code==(422 if problem=='duplicate' else 409)
    assert not db.get('workspace_changes')
    assert PAGE not in segmentation.pages._saving_annotations


def test_selection_confirms_word_markers_with_two_points(fixture):
    db, _, _, session = fixture
    original = db['words'][0]
    segment = [[1491, 740], [1487, 685]]
    db['words'].extend({**original, 'id': str(uuid4()), 'polygon': segment} for _ in range(101))
    payload = {**batch_payload(db, 'words'), 'selection_only': True}
    response = session.put(f'/api/segmentation/pages/{PAGE}/confirm-all', json=payload)
    assert response.status_code == 200
    assert response.json()['confirmedCount'] == 102
    assert db['words'][-1]['polygon'] == segment


def test_batch_requires_contours_and_a_nonempty_image(fixture):
    db,_,_,session=fixture
    db['regions'][0]['polygon']=[]
    route=f'/api/segmentation/pages/{PAGE}/confirm-all'
    assert session.put(route,json=batch_payload(db,'regions')).status_code==422
    assert session.put(route,json={'stage':'regions','items':[]}).status_code==422
    assert not db.get('workspace_changes')


def region_decision(session,status,**extra):
    shape={"polygon":POLY,"baseline":[],"parent_id":None}
    return session.put(f"/api/segmentation/pages/{PAGE}/items/{REGION}",json={"stage":"regions","status":status,"geometry":shape,**extra})


def test_videira_says_whether_a_region_is_a_parish_record(fixture):
    db,client,actor,session=fixture
    # «Não é registro paroquial»: resolve o item para quem decidiu, sem votar na geometria.
    response=region_decision(session,"not_record")
    assert response.status_code==200 and response.json()["status"]=="not_record"
    assert db["workspace_changes"][-1]["changes"][0]["record_check"]=="not_record"
    region=next(i for i in session.get(f"/api/segmentation/documents/{BOOK}").json()["items"] if i["id"]==REGION)
    assert region["status"]=="not_record"
    events=events_for_pages(client,[PAGE])
    items=[{"id":REGION,"stage":"regions","signature":signature(db["regions"][0],"regions")}]
    assert not consensus_weights(items,events) and record_checks(events)[REGION]=={"record":0,"not_record":2}
    # Repetir não soma; mudar para «é registro» troca a indicação desta conta.
    assert region_decision(session,"not_record").status_code==200 and len(db["workspace_changes"])==1
    assert region_decision(session,"confirmed",is_record=True).status_code==200
    events=events_for_pages(client,[PAGE])
    assert record_checks(events)[REGION]=={"record":2,"not_record":0}
    assert consensus_weights(items,events)[("regions",REGION)]==2
    # Confirmar só o contorno (sem o julgamento) retira a indicação anterior.
    assert region_decision(session,"confirmed").status_code==200
    assert REGION not in record_checks(events_for_pages(client,[PAGE]))


def test_not_record_is_only_for_regions_and_survives_confirm_all(fixture):
    db,_,_,session=fixture
    assert vote(session,"lines",LINE,"not_record").status_code==422
    shape={"polygon":POLY,"baseline":[[0,40],[100,40]],"parent_id":REGION}
    assert session.put(f"/api/segmentation/pages/{PAGE}/items/{LINE}",json={"stage":"lines","status":"confirmed","is_record":True,"geometry":shape}).status_code==422
    other={**db["regions"][0],"id":str(uuid4())}
    db["regions"].append(other)
    assert region_decision(session,"not_record").status_code==200
    before=len(db["workspace_changes"])
    result=session.put(f"/api/segmentation/pages/{PAGE}/confirm-all",json=batch_payload(db,"regions")).json()
    status={i["id"]:i["status"] for i in result["items"]}
    assert status=={REGION:"not_record",other["id"]:"confirmed"}
    assert len(db["workspace_changes"])==before+1 and [e["id"] for e in db["workspace_changes"][-1]["changes"]]==[other["id"]]


@pytest.mark.parametrize('stage',['regions','lines','words'])
def test_undo_confirmation_restores_only_batch_and_prior_doubt(fixture, stage):
    db, _, actor, session = fixture
    table = segmentation.TABLES[stage]
    original = db[table][0]
    db[table] += [{**original,'id':str(uuid4())} for _ in range(2)]
    assert vote(session,stage,original['id']).status_code == 200
    assert vote(session,stage,db[table][1]['id'],'uncertain').status_code == 200
    payload = batch_payload(db,stage)
    route = f'/api/segmentation/pages/{PAGE}'
    result = session.put(route+'/confirm-all',json=payload).json()
    assert result['confirmedCount'] == 2
    undo = dict(stage=stage,batch_id=result['batchId'])
    restored = session.put(route+'/undo-confirmation',json=undo)
    assert restored.status_code == 200, restored.text
    statuses = {item['id']:item['status'] for item in restored.json()['items']}
    assert [statuses[row['id']] for row in db[table]] == ['confirmed','uncertain','pending']
    assert session.put(route+'/undo-confirmation',json=undo).status_code == 409
