"""Measure save paths with disposable data only; --verify enforces no duplicate writes."""
import hashlib
import json
import sys
from pathlib import Path
from time import perf_counter
from types import SimpleNamespace
from uuid import uuid4
from fastapi import Response, HTTPException
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app.backend.app.api import pages,records
from app.backend.app.core.page_description import PhysicalMetadata
client=pages._client()
book,pid,region,line,unit=[str(uuid4()) for _ in range(5)]
actor=SimpleNamespace(id=str(uuid4()))
trace=[]
def start(request):request.extensions['qa_start']=perf_counter()
def stop(response):
    response.read()
    trace.append({'table':response.request.url.path.rsplit('/',1)[-1],'method':response.request.method,'ms':round((perf_counter()-response.request.extensions['qa_start'])*1000)})
client.postgrest.session.event_hooks['request'].append(start)
client.postgrest.session.event_hooks['response'].append(stop)
results=[]
def measure(name,run):
    trace.clear();t=perf_counter();value=run()
    result={'operation':name,'seconds':round(perf_counter()-t,3),'requests':len(trace),'writes':[r for r in trace if r['method']!='GET']}
    results.append(result);print(json.dumps(result),flush=True)
    if '--verify' in sys.argv and name.endswith('-unchanged'):assert not result['writes'],result
    return value
created=False
qa_user_id=None
try:
    collection=client.table('collections').select('id,book_type').limit(1).execute().data[0]
    client.table('documents').insert({'id':book,'collection_id':collection['id'],'title':'[QA temporária] auditoria de persistência','metadata':{'record_type':collection.get('book_type') or 'batismo'}}).execute();created=True
    client.table('images').insert({'id':pid,'document_id':book,'digital_order':1,'original_filename':f'qa-{pid}.png','storage_bucket':'pages','storage_path':None,'width_px':100,'height_px':100,'sha256':hashlib.sha256(pid.encode()).hexdigest(),'status':'imported'}).execute()
    client.table('records').insert({'id':unit,'document_id':book,'record_type':'baptism','completeness':'complete','extraction_status':'manual'}).execute()
    poly=[[0,0],[100,0],[100,50],[0,50]]
    initial=[pages.AnnotationIn(id=region,type='region',polygon=poly,record_id=unit,region_type='main_text'),pages.AnnotationIn(id=line,type='line',parent_id=region,polygon=poly,baseline=[[0,40],[100,40]],reading_order=1,corrected_text='Texto de teste')]
    saved=pages.save_annotations(pid,initial,actor,Response(),pages.annotation_version([]))
    modified=[pages.AnnotationIn.model_validate({**a,'polygon':[[0,0],[99,0],[99,50],[0,50]] if a['id']==region else a['polygon']}) for a in saved]
    if '--only-records' not in sys.argv:
        saved=measure('annotation-edit',lambda:pages.save_annotations(pid,modified,actor,Response(),pages.annotation_version(saved)))
        saved=measure('annotation-unchanged',lambda:pages.save_annotations(pid,[pages.AnnotationIn.model_validate(a) for a in saved],actor,Response(),pages.annotation_version(saved)))
    physical=PhysicalMetadata(layout='single_face',support_notes='QA')
    if '--only-records' not in sys.argv:
        try:
            measure('physical-edit',lambda:pages.save_physical_metadata(pid,physical,actor))
            measure('physical-unchanged',lambda:pages.save_physical_metadata(pid,physical,actor))
        except HTTPException as error:
            if error.status_code!=503:raise
            print('SKIP physical metadata: required migration is not installed; no schema changed',flush=True)
    content=records.ContentIn(fields={'birth_place':'Local de teste'})
    measure('record-content-edit',lambda:records.put_record_content(unit,content))
    measure('record-content-unchanged',lambda:records.put_record_content(unit,content))
    mentions=records.MentionsIn(mentions=[records.MentionIn(group_key='qa-place',field_name='birth_place',line_id=line,text='Local de teste',seq=0)])
    measure('record-mentions-edit',lambda:records.put_record_mentions(unit,mentions))
    measure('record-mentions-unchanged',lambda:records.put_record_mentions(unit,mentions))
    fresh=pages.list_annotations(pid)
    assert next(r for r in fresh if r['id']==line)['corrected_text']=='Texto de teste'
    assert not client.table('line_validation_events').select('id').eq('page_id',pid).execute().data
    if '--verify-lines' in sys.argv:
        # Text evidence has an auth.users FK. Use a disposable account rather
        # than attributing synthetic confirmations to any real contributor.
        account=client.auth.admin.create_user({'email':f'qa-persistence-{uuid4()}@example.invalid','password':str(uuid4())+str(uuid4()),'email_confirm':True,'user_metadata':{'qa_disposable':True}})
        qa_user_id=account.user.id
        actor=SimpleNamespace(id=qa_user_id)
        extra=[pages.AnnotationIn(id=str(uuid4()),type='line',parent_id=region,polygon=poly,baseline=[[0,40],[100,40]],reading_order=i+2,corrected_text='Texto sintético') for i in range(29)]
        fresh=pages.save_annotations(pid,[pages.AnnotationIn.model_validate(a) for a in fresh]+extra,actor,Response(),pages.annotation_version(fresh))
        confirmed=[pages.AnnotationIn.model_validate({**a,'is_verified':True} if a['type']=='line' else a) for a in fresh]
        fresh=measure('confirm-30-lines',lambda:pages.save_annotations(pid,confirmed,actor,Response(),pages.annotation_version(fresh)))
        assert sum(r['table']=='line_validation_events' and r['method']=='POST' for r in trace)==1
        votes=client.table('line_validation_events').select('line_id,user_id,decision').eq('page_id',pid).execute().data
        assert len(votes)==30 and all(v['user_id']==actor.id and v['decision']=='confirmed' for v in votes)
        assert all(a['is_verified'] for a in fresh if a['type']=='line')
        measure('confirm-30-lines-unchanged',lambda:pages.save_annotations(pid,[pages.AnnotationIn.model_validate(a) for a in fresh],actor,Response(),pages.annotation_version(fresh)))
        assert len(client.table('line_validation_events').select('id').eq('page_id',pid).execute().data)==30
        print('PASS live: 30 text confirmations in one vote insert; one evidence per line; retry adds none',flush=True)
    if '--output' in sys.argv:
        output=Path(sys.argv[sys.argv.index('--output')+1]);output.parent.mkdir(parents=True,exist_ok=True);output.write_text(json.dumps(results,indent=2)+'\n',encoding='utf-8')
finally:
    client.table('workspace_changes').delete().eq('page_id',pid).execute()
    client.table('line_validation_events').delete().eq('page_id',pid).execute()
    client.table('line_revision_history').delete().eq('page_id',pid).execute()
    if created:client.table('documents').delete().eq('id',book).execute()
    if qa_user_id:client.auth.admin.delete_user(qa_user_id)
    assert not client.table('documents').select('id').eq('id',book).execute().data
    print('QA cleanup verified',flush=True)
