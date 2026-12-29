"""Inventory write endpoints and persistence code, without importing the app or DB."""
import ast
import json
from collections import Counter
from pathlib import Path

root=Path(__file__).resolve().parents[1]
routes=[]
writes=[]
for directory in ('app/backend/app','src/database','api'):
    for path in (root/directory).rglob('*.py'):
        source=path.read_text(encoding='utf-8-sig')
        tree=ast.parse(source)
        for node in ast.walk(tree):
            if not isinstance(node,(ast.FunctionDef,ast.AsyncFunctionDef)):continue
            calls=sorted({ast.unparse(c.func) for c in ast.walk(node) if isinstance(c,ast.Call)})
            mutations=[c for c in calls if c.endswith(('.insert','.update','.upsert','.delete','.rpc','.upload','.remove'))]
            if mutations:writes.append({'file':str(path.relative_to(root)).replace('\\','/'),'function':node.name,'line':node.lineno,'mutations':mutations})
            for decorator in node.decorator_list:
                if isinstance(decorator,ast.Call) and isinstance(decorator.func,ast.Attribute) and decorator.func.attr in ('put','patch','post','delete'):
                    route=decorator.args[0].value if decorator.args and isinstance(decorator.args[0],ast.Constant) else '?'
                    routes.append({'file':str(path.relative_to(root)).replace('\\','/'),'function':node.name,'method':decorator.func.attr.upper(),'path':route,'line':node.lineno,'calls':calls})
result={'writeEndpoints':routes,'persistenceFunctions':writes,'note':'Heuristic static inventory: mutation names may also match in-memory changes; POST routes include processing/read actions. Not a count of database writes. Review and runtime measurements are documented in segmentacao-desempenho.md.'}
(root/'docs/human/backend/persistence-inventory.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps({'writeEndpoints':len(routes),'persistenceFunctions':len(writes),'endpointsByModule':Counter(r['file'].rsplit('/',1)[-1] for r in routes)},ensure_ascii=False))
