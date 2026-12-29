"""Measure and verify real writes only in an isolated, disposable test book."""
import hashlib
import json
import sys
from pathlib import Path
from time import perf_counter
from types import SimpleNamespace
from uuid import uuid4
from fastapi import Response
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.backend.app.api import pages, segmentation
from app.backend.app.core.segmentation_review import geometry

client = pages._client()
book_id, page_id, root, line, word = [str(uuid4()) for _ in range(5)]
actor = SimpleNamespace(id=str(uuid4()))
trace = []
def start(request):
    request.extensions['qa_start'] = perf_counter()
def stop(response):
    response.read()
    trace.append({'table': response.request.url.path.rsplit('/', 1)[-1], 'method': response.request.method,
                  'ms': round((perf_counter()-response.request.extensions['qa_start'])*1000)})
http = client.postgrest.session
http.event_hooks['request'].append(start)
http.event_hooks['response'].append(stop)
def measure(name, run):
    trace.clear()
    before = perf_counter()
    result = run()
    print(json.dumps({'operation': name, 'seconds': round(perf_counter()-before, 3), 'requests': len(trace),
                      'writes': [r for r in trace if r['method'] != 'GET'], 'trace': trace}), flush=True)
    return result
created = False
try:
    collection = client.table('collections').select('id,book_type').limit(1).execute().data[0]
    client.table('documents').insert({'id': book_id, 'collection_id': collection['id'], 'title': '[QA temporária] desempenho de salvar', 'metadata': {'record_type': collection.get('book_type') or 'batismo'}}).execute()
    created = True
    client.table('images').insert({'id': page_id, 'document_id': book_id, 'digital_order': 1, 'original_filename': f'qa-{page_id}.png', 'storage_bucket': 'pages', 'storage_path': None, 'width_px': 100, 'height_px': 100, 'sha256': hashlib.sha256(page_id.encode()).hexdigest(), 'status': 'imported'}).execute()
    shape = [[0,0],[100,0],[100,50],[0,50]]
    initial = [pages.AnnotationIn(id=root, type='region', polygon=shape), pages.AnnotationIn(id=line, type='line', parent_id=root, polygon=shape, baseline=[[0,40],[100,40]]), pages.AnnotationIn(id=word, type='word', parent_id=line, polygon=shape)]
    saved = pages.save_annotations(page_id, initial, actor, Response(), pages.annotation_version([]), 'regions')
    edited = [pages.AnnotationIn.model_validate({**r, 'polygon': [[0,0],[99,0],[99,50],[0,50]] if r['id'] == root else r['polygon']}) for r in saved]
    saved = measure('geometry-save', lambda: pages.save_annotations(page_id, edited, actor, Response(), pages.annotation_version(saved), 'regions'))
    payload = segmentation.DecisionIn(stage='regions', status='confirmed', geometry=segmentation.GeometryIn.model_validate(geometry(next(r for r in saved if r['id'] == root), 'regions')))
    measure('confirm', lambda: segmentation.decide(page_id, root, payload, actor))
    measure('repeat-confirm', lambda: segmentation.decide(page_id, root, payload, actor))
    compact = {'compact': True} if 'compact' in segmentation.CompleteIn.model_fields else {}
    completed = measure('complete-page', lambda: segmentation.complete(book_id, segmentation.CompleteIn(stage='regions', page_id=page_id, **compact), actor))
    measure('repeat-complete-page', lambda: segmentation.complete(book_id, segmentation.CompleteIn(stage='regions', page_id=page_id, **compact), actor))
    audit = client.table('workspace_changes').select('changes').eq('page_id', page_id).execute().data
    events = [e for row in audit for e in row['changes'] if e.get('kind') == 'segmentation']
    counts = {kind: sum(e.get('event') == kind for e in events) for kind in ('geometry', 'decision', 'page')}
    print(json.dumps({'audit': counts}), flush=True)
    if '--verify' in sys.argv:
        assert counts == {'geometry': 4, 'decision': 1, 'page': 1}, counts
        assert completed['page']['checked']['regions'] is True
        assert len(completed['items']) == 1
        assert not client.table('lines').select('is_verified').eq('id', line).execute().data[0]['is_verified']
        print('PASS real DB: one geometry edit, one decision and one page marker; retries create no duplicate events', flush=True)
        # Exercise the optimized snapshot path when the last visible region
        # disappears but its lines/words must survive in the technical holder.
        remaining = [pages.AnnotationIn.model_validate({**r, 'parent_id': None if r.get('parent_id') == root else r.get('parent_id')}) for r in saved if r['id'] != root]
        deleted = measure('delete-last-region', lambda: pages.save_annotations(page_id, remaining, actor, Response(), pages.annotation_version(saved), 'regions'))
        assert sum(r['table']=='lines' and r['method']=='PATCH' for r in trace)==1
        reread = pages.list_annotations(page_id)
        assert pages.annotation_version(deleted) == pages.annotation_version(reread)
        assert {r['id'] for r in reread} == {line, word}
        assert not client.table('regions').select('id').eq('id', root).execute().data
        completed = segmentation.complete(book_id, segmentation.CompleteIn(stage='regions', page_id=page_id, compact=True), actor)
        assert completed['items'] == [] and completed['page']['checked']['regions']
        print('PASS real DB: optimized deletion preserves children and authoritative ETag; empty page completes', flush=True)
finally:
    client.table('workspace_changes').delete().eq('page_id', page_id).execute()
    if created:
        client.table('documents').delete().eq('id', book_id).execute()
    assert not client.table('documents').select('id').eq('id', book_id).execute().data
    print('QA cleanup verified', flush=True)
