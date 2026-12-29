"""Live batch-confirmation test using only an isolated disposable test book."""
import hashlib
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4
from fastapi import Response, HTTPException
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app.backend.app.api import pages,segmentation
from app.backend.app.core.segmentation_review import consensus_counts,events_for_pages

client=pages._client()
book_id,page_id,root,other,line=[str(uuid4()) for _ in range(5)]
actor=SimpleNamespace(id=str(uuid4()))
created=False
try:
    collection=client.table('collections').select('id,book_type').limit(1).execute().data[0]
    client.table('documents').insert({'id':book_id,'collection_id':collection['id'],'title':'[QA temporária] confirmação em massa','metadata':{'record_type':collection.get('book_type') or 'batismo'}}).execute()
    created=True
    client.table('images').insert({'id':page_id,'document_id':book_id,'digital_order':1,'original_filename':f'qa-{page_id}.png','storage_bucket':'pages','storage_path':None,'width_px':100,'height_px':100,'sha256':hashlib.sha256(page_id.encode()).hexdigest(),'status':'imported'}).execute()
    polygon=[[0,0],[100,0],[100,50],[0,50]]
    initial=[pages.AnnotationIn(id=root,type='region',polygon=polygon),pages.AnnotationIn(id=other,type='region',polygon=polygon),pages.AnnotationIn(id=line,type='line',parent_id=root,polygon=polygon,baseline=[[0,40],[100,40]],reading_order=1)]
    initial += [pages.AnnotationIn(id=str(uuid4()),type='word',parent_id=line,polygon=polygon,reading_order=i+1) for i in range(20)]
    pages.save_annotations(page_id,initial,actor,Response(),pages.annotation_version([]),'regions')
    for stage in ('regions','lines','words'):
        value=segmentation.page_state(page_id,Response(),actor,stage=stage)
        payload=segmentation.BatchConfirmationIn.model_validate({'stage':stage,'items':[{'id':i['id'],'geometry':i['geometry']} for i in value['items']]})
        before=client.table('workspace_changes').select('id').eq('page_id',page_id).execute().data
        accepted=segmentation.confirm_all(page_id,payload,actor)
        assert all(i['status']=='confirmed' for i in accepted['items'])
        assert not accepted['page']['checked'][stage]
        audit=client.table('workspace_changes').select('id,changes,user_id').eq('page_id',page_id).execute().data
        assert len(audit)==len(before)+1
        batch=next(r for r in audit if r['id'] not in {r['id'] for r in before})
        assert batch['user_id']==actor.id and len(batch['changes'])==len(value['items'])
        assert all(e['confirmation_mode']=='page' and e['stage']==stage for e in batch['changes'])
        segmentation.confirm_all(page_id,payload,actor)
        assert len(client.table('workspace_changes').select('id').eq('page_id',page_id).execute().data)==len(audit)
        print(f'PASS live: {stage}, {len(value["items"])} personal decisions in one history row; retry adds none',flush=True)
    all_items=segmentation.page_state(page_id,Response(),actor)['items']
    counts=consensus_counts(all_items,events_for_pages(client,[page_id]))
    assert all(counts[(i['stage'],i['id'])]==1 for i in all_items)
    assert not client.table('line_validation_events').select('id').eq('page_id',page_id).execute().data
    assert not client.table('lines').select('is_verified').eq('id',line).execute().data[0]['is_verified']
    stale=payload.model_copy(deep=True)
    stale.items[-1].geometry.polygon=[(0.,0.),(90.,0.),(90.,50.),(0.,50.)]
    try:
        segmentation.confirm_all(page_id,stale,actor)
        raise AssertionError('stale geometry was accepted')
    except HTTPException as error:
        assert error.status_code==409
    print('PASS live: one vote per person/item; no text validation; stale geometry rejected',flush=True)
finally:
    client.table('workspace_changes').delete().eq('page_id',page_id).execute()
    if created:client.table('documents').delete().eq('id',book_id).execute()
    assert not client.table('documents').select('id').eq('id',book_id).execute().data
    print('QA cleanup verified',flush=True)
