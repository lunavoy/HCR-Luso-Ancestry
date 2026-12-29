"""Read-only audit and timing of segmentation reads; never prints credentials/text."""
import json
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path
from time import perf_counter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi import Response
from types import SimpleNamespace
from app.backend.app.api import pages, segmentation

client = pages._client()
rows = client.table('workspace_changes').select('id,page_id,user_id,created_at,changes').order('id', desc=True).limit(300).execute().data or []
events = [{**e, 'page': r['page_id'], 'actor': r['user_id'], 'at': r['created_at']}
          for r in rows for e in r.get('changes') or [] if e.get('kind') == 'segmentation']
counts = Counter(e.get('event') for e in events)
last = {}
rapid_duplicates = Counter()
for e in sorted(events, key=lambda e: e['at']):
    stamp = e.get('signature') or segmentation.digest({k:e.get(k) for k in ('action','geometry_before','geometry_after')})
    key = (e['page'], e['actor'], e.get('event'), e.get('stage'), e.get('id'), stamp, e.get('status'))
    at = datetime.fromisoformat(e['at'].replace('Z', '+00:00'))
    if key in last and (at-last[key]).total_seconds() < 2:
        rapid_duplicates[e.get('event')] += 1
    last[key] = at
print(json.dumps({'auditRows': len(rows), 'events': counts, 'identicalEventsWithin2s': rapid_duplicates}), flush=True)
if not events:
    raise SystemExit('No segmentation events available to profile')
target = events[0]
image = client.table('images').select('id,document_id').eq('id', target['page']).single().execute().data
trace = []
def start(request):
    if request.method != 'GET':
        raise RuntimeError('Read-only profiling refuses database writes')
    request.extensions['qa_start'] = perf_counter()
def stop(response):
    response.read()
    trace.append({'table': response.request.url.path.rsplit('/', 1)[-1], 'method': response.request.method,
                  'ms': round((perf_counter()-response.request.extensions['qa_start'])*1000), 'bytes': len(response.content)})
http = client.postgrest.session
http.event_hooks['request'].append(start)
http.event_hooks['response'].append(stop)
for name, run in [('book', lambda: segmentation.state(image['document_id'], target['actor'])),
                  ('page', lambda: segmentation.page_state(image['id'], Response(), SimpleNamespace(id=target['actor']))),
                  ('page-regions', lambda: segmentation.page_state(image['id'], Response(), SimpleNamespace(id=target['actor']), stage='regions'))]:
    trace.clear()
    before = perf_counter()
    value = run()
    print(json.dumps({'profile': name, 'seconds': round(perf_counter()-before, 3), 'items': len(value['items']),
                      'requests': len(trace), 'bytes': sum(r['bytes'] for r in trace), 'trace': trace}), flush=True)
