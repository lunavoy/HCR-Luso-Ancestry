"""Live check on isolated disposable rows; original books and files are untouched."""
import hashlib
import sys
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4
from fastapi import Response
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app.backend.app.api import pages, segmentation
from app.backend.app.core.segmentation_review import geometry, enrich_training_lines

client=pages._client()
book_id,page_id,root,line,word=[str(uuid4()) for _ in range(5)]
actors=[SimpleNamespace(id=str(uuid4())) for _ in range(3)]
created=False
try:
    collection=client.table('collections').select('id,book_type').limit(1).execute().data[0]
    client.table('documents').insert({'id':book_id,'collection_id':collection['id'],'title':'[QA temporária] três etapas de geometria','metadata':{'record_type':collection.get('book_type') or 'batismo'}}).execute()
    created=True
    client.table('images').insert({'id':page_id,'document_id':book_id,'digital_order':1,'original_filename':f'qa-{page_id}.png','storage_bucket':'pages','storage_path':None,'width_px':100,'height_px':100,'sha256':hashlib.sha256(page_id.encode()).hexdigest(),'status':'imported'}).execute()
    shape=[[0,0],[100,0],[100,50],[0,50]]
    initial=[pages.AnnotationIn(id=root,type='region',region_type='unclassified',polygon=shape),pages.AnnotationIn(id=line,type='line',parent_id=root,polygon=shape,baseline=[[0,40],[100,40]]),pages.AnnotationIn(id=word,type='word',parent_id=line,polygon=shape)]
    saved=pages.save_annotations(page_id,initial,actors[0],Response(),pages.annotation_version([]),'regions')
    by_id={r['id']:r for r in saved}
    for actor in actors:
        for stage,item_id in [('regions',root),('lines',line),('words',word)]:
            result=segmentation.decide(page_id,item_id,segmentation.DecisionIn(stage=stage,status='confirmed',geometry=segmentation.GeometryIn.model_validate(geometry(by_id[item_id],stage))),actor)
            assert result['status']=='confirmed'
    assert enrich_training_lines(client,[{'id':line,'page_id':page_id}])[0]['geometry_confirmations']==3
    print('PASS live: three distinct matching geometry decisions persist',flush=True)
    segmentation.decide(page_id,line,segmentation.DecisionIn(stage='lines',status='uncertain',geometry=segmentation.GeometryIn.model_validate(geometry(by_id[line],'lines'))),actors[0])
    assert enrich_training_lines(client,[{'id':line,'page_id':page_id}])[0]['geometry_confirmations']==2
    segmentation.decide(page_id,line,segmentation.DecisionIn(stage='lines',status='confirmed',geometry=segmentation.GeometryIn.model_validate(geometry(by_id[line],'lines'))),actors[0])
    for stage in ('regions','lines','words'):
        value=segmentation.complete(book_id,segmentation.CompleteIn(stage=stage),actors[0])
    assert all(s['completed'] for s in value['stages'])
    assert not client.table('lines').select('is_verified').eq('id',line).execute().data[0]['is_verified']
    print('PASS live: uncertainty excluded; all three stages complete without text or classification validation',flush=True)
    modified=[pages.AnnotationIn.model_validate({**r,'polygon':[[0,0],[99,0],[99,50],[0,50]] if r['id']==line else r['polygon']}) for r in saved]
    pages.save_annotations(page_id,modified,actors[0],Response(),pages.annotation_version(saved),'lines')
    assert enrich_training_lines(client,[{'id':line,'page_id':page_id}])[0]['geometry_confirmations']==0
    value=segmentation.state(book_id,actors[0].id)
    assert next(a for a in value['items'] if a['id']==line)['status']=='pending'
    assert not value['stages'][1]['completed'] and not value['stages'][2]['completed']
    print('PASS live: geometry edit invalidates old votes and later completion; audit remains intact',flush=True)
finally:
    client.table('workspace_changes').delete().eq('page_id',page_id).execute()
    if created:client.table('documents').delete().eq('id',book_id).execute()
    assert not client.table('documents').select('id').eq('id',book_id).execute().data
    print('QA cleanup verified',flush=True)
