"""Executa Kraken real sem escrever no banco/Storage. Uso: python scripts/check-temporary-kraken.py imagem output.xml"""
import asyncio
import hashlib
import json
import sys
import uuid
from pathlib import Path
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'src')]
from PIL import Image
from app.backend.app.api import pages

content = Path(sys.argv[1]).read_bytes()
with Image.open(sys.argv[1]) as image:
    width, height = image.size
page = {'id': str(uuid.uuid4()), 'original_filename': Path(sys.argv[1]).name,
        'sha256': hashlib.sha256(content).hexdigest(), 'width_px': width, 'height_px': height}
capture = {'id': str(uuid.uuid4()), 'face_id': str(uuid.uuid4())}
polygon = [[0,0],[width,0],[width,height],[0,height]]
region = {'id': str(uuid.uuid4()), 'origin':'human', 'region_type':'main_text','polygon':polygon}
client, persisted, paths = Mock(), Mock(), []
original_run = pages._run_kraken

def run(command, page_id):
    path = Path(command[command.index('-i')+1])
    paths.append(path)
    assert path.read_bytes() == content
    return original_run(command,page_id)

class Upload:
    filename = page['original_filename']
    offset = 0
    async def read(self,size):
        chunk = content[self.offset:self.offset+size]
        self.offset += len(chunk)
        return chunk

with patch.object(pages,'_client',return_value=client), patch.object(pages,'_image',return_value=page), patch.object(pages,'_ensure_capture',return_value=capture), patch.object(pages,'_select_in',return_value=[region]), patch.object(pages,'_ensure_fallback_region',return_value=region['id']), patch.object(pages,'_persist_results',persisted), patch.object(pages,'_update_face_status'), patch.object(pages,'_run_kraken',side_effect=run):
    result = asyncio.run(pages.segment_page_upload(page['id'],Upload()))
lines = persisted.call_args.args[3]
assert lines and all(line.get('polygon') and line.get('baseline') and line['region_id']==region['id'] for line in lines)
assert region['polygon'] == polygon
assert all(not path.exists() for path in paths)
Path(sys.argv[2]).write_bytes(client.storage.from_.return_value.upload.call_args.args[1])
print(json.dumps({'kraken':result,'dimensions':[width,height],'geometry_validated':len(lines),'temporary_image_removed':True,'database_writes':False}))
