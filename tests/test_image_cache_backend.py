"""IMP-02/03: byte_location, aquisição de bytes para o Kraken e importação
local sem envio de ficheiros ao servidor."""
import asyncio
import hashlib
import io
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from PIL import Image as PILImage

from app.backend.app.api import pages


def test_byte_location_distinguishes_sources():
    assert pages._byte_location({"storage_path": "b/p.jpg"}) == "storage"
    assert pages._byte_location({"source_url": "https://x/i.jpg"}) == "remote"
    assert pages._byte_location({"storage_path": None, "source_url": None}) == "browser"


@pytest.mark.parametrize("url,allowed", [
    ("https://digitarq.arquivos.pt/rdigital/dissemination?fileId=1", True),
    ("http://digitarq.arquivos.pt/rdigital/dissemination?fileId=1", False),
    ("https://evil.test/image.jpg", False),
    ("https://digitarq.arquivos.pt.evil.test/x", False),
    (None, False),
    ("", False),
])
def test_remote_image_allowed(url, allowed):
    assert pages._remote_image_allowed(url) is allowed


def test_server_acquirable():
    assert pages._server_acquirable({"storage_path": "b/p.jpg"})
    assert pages._server_acquirable({"source_url": "https://digitarq.arquivos.pt/x"})
    assert not pages._server_acquirable({"source_url": "https://evil.test/x"})
    assert not pages._server_acquirable({})


def test_acquire_storage_bytes(monkeypatch):
    storage = Mock()
    storage.from_.return_value.download.return_value = b"img-bytes"
    client = Mock()
    client.storage = storage
    monkeypatch.setattr(pages, "_client", lambda: client)
    assert pages._acquire_image_bytes(
        {"storage_bucket": "pages", "storage_path": "d/p.jpg"}) == b"img-bytes"


class _FakeStream:
    def __init__(self, content, content_type="image/jpeg", status=200):
        self._content = content
        self.status_code = status
        self.headers = {"content-type": content_type}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def iter_bytes(self):
        yield self._content


def test_acquire_remote_bytes(monkeypatch):
    monkeypatch.setattr(pages.httpx, "stream",
                        lambda *a, **k: _FakeStream(b"remote-img"))
    content = pages._acquire_image_bytes(
        {"source_url": "https://digitarq.arquivos.pt/rdigital/dissemination?fileId=1"})
    assert content == b"remote-img"


def test_acquire_remote_rejects_non_image(monkeypatch):
    monkeypatch.setattr(pages.httpx, "stream",
                        lambda *a, **k: _FakeStream(b"<html>", "text/html"))
    with pytest.raises(HTTPException) as exc:
        pages._acquire_image_bytes(
            {"source_url": "https://digitarq.arquivos.pt/rdigital/dissemination?fileId=1"})
    assert exc.value.status_code == 502


def test_acquire_browser_page_needs_upload():
    with pytest.raises(HTTPException) as exc:
        pages._acquire_image_bytes({"storage_path": None, "source_url": None})
    assert exc.value.status_code == 422


def _local_payload(**overrides):
    data = dict(document_id="doc-1", pages=[dict(
        page_number=1, filename="m0001.jpg",
        sha256=hashlib.sha256(b"a").hexdigest(),
        width_px=100, height_px=200)])
    data.update(overrides)
    return pages.LocalImportIn(**data)


def _client_for_import(document_exists=True, duplicate=(), same_name=(), row=None, existing=(),
                       document_row=None, collection_row=None):
    client = Mock()
    document_row = {
        "id": "doc-1", "title": "Livro de ensaio", "collection_id": "col-1",
        "metadata": {"record_type": "baptism", "start_year": 1900, "end_year": 1910,
                     "parish": "Freguesia", "municipality": "Concelho",
                     "district": "Distrito"},
    } if document_row is None else document_row
    collection_row = {
        "id": "col-1", "book_type": "batismo", "start_date": "1900-01-01",
        "end_date": "1910-12-31", "parish": "Freguesia",
        "municipality": "Concelho", "district": "Distrito", "place_id": None,
    } if collection_row is None else collection_row
    documents = Mock()
    documents.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = (
        [document_row] if document_exists else [])
    collections = Mock()
    collections.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = (
        [collection_row] if collection_row else [])
    images = Mock()
    select_chain = images.select.return_value
    eq1 = select_chain.eq.return_value
    eq1.order.return_value.range.return_value.execute.return_value.data = list(existing)
    eq1.limit.return_value.execute.return_value.data = list(duplicate)
    eq1.eq.return_value.limit.return_value.execute.return_value.data = list(same_name)
    eq1.in_.return_value.execute.return_value.data = [row or {
        "id": "img-1", "document_id": "doc-1", "digital_order": 1,
        "original_filename": "m0001.jpg", "storage_path": None,
        "source_url": None, "provider": "upload", "status": "imported",
        "width_px": 100, "height_px": 200, "sha256": "x" * 64,
    }]
    client.table.side_effect = lambda name: {
        "documents": documents, "collections": collections, "images": images}[name]
    return client


@pytest.fixture
def import_local_setup(monkeypatch):
    monkeypatch.setattr(pages, "_ensure_capture", lambda row: {"id": "cap-1"})
    monkeypatch.setattr(pages, "_with_capture", lambda rows: rows)
    monkeypatch.setattr(pages, "with_image_urls", lambda rows: rows)


def test_import_local_registers_without_bytes(import_local_setup, monkeypatch):
    client = _client_for_import()
    monkeypatch.setattr(pages, "_client", lambda: client)
    result = pages.import_local(_local_payload(), None)
    upserted = client.table("images").insert.call_args.args[0][0]
    assert upserted["storage_path"] is None
    assert upserted["source_url"] is None
    assert upserted["provider"] == "upload"
    assert upserted["sha256"] == hashlib.sha256(b"a").hexdigest()
    assert result[0]["storage_path"] is None


def test_import_local_missing_document(import_local_setup, monkeypatch):
    monkeypatch.setattr(pages, "_client", lambda: _client_for_import(document_exists=False))
    with pytest.raises(HTTPException) as exc:
        pages.import_local(_local_payload(), None)
    assert exc.value.status_code == 404


def test_import_local_rejects_missing_book_metadata(import_local_setup, monkeypatch):
    """IMP-03: livro sem metadados obrigatórios não recebe imagens."""
    client = _client_for_import(
        document_row={"id": "doc-1", "title": " ", "collection_id": "col-1",
                      "metadata": {}},
        collection_row={})
    monkeypatch.setattr(pages, "_client", lambda: client)
    with pytest.raises(HTTPException) as exc:
        pages.import_local(_local_payload(), None)
    assert exc.value.status_code == 422
    for label in ("título", "paróquia", "concelho", "distrito", "período", "tipo de livro"):
        assert label in exc.value.detail
    client.table("images").insert.assert_not_called()


def test_import_local_rejects_duplicate_order(import_local_setup, monkeypatch):
    payload = _local_payload(pages=[
        dict(page_number=1, filename="a.jpg", sha256="a" * 64, width_px=1, height_px=1),
        dict(page_number=1, filename="b.jpg", sha256="b" * 64, width_px=1, height_px=1),
    ])
    monkeypatch.setattr(pages, "_client", lambda: _client_for_import())
    with pytest.raises(HTTPException) as exc:
        pages.import_local(payload, None)
    assert exc.value.status_code == 422


def test_import_local_rejects_duplicate_sha(import_local_setup, monkeypatch):
    digest = hashlib.sha256(b"a").hexdigest()
    payload = _local_payload(pages=[
        dict(page_number=1, filename="a.jpg", sha256=digest, width_px=1, height_px=1),
        dict(page_number=2, filename="b.jpg", sha256=digest, width_px=1, height_px=1),
    ])
    monkeypatch.setattr(pages, "_client", lambda: _client_for_import())
    with pytest.raises(HTTPException) as exc:
        pages.import_local(payload, None)
    assert exc.value.status_code == 422


def test_import_local_rejects_foreign_sha256(import_local_setup, monkeypatch):
    monkeypatch.setattr(pages, "_client", lambda: _client_for_import(
        duplicate=[{"document_id": "other", "digital_order": 3, "original_filename": "x.jpg"}]))
    with pytest.raises(HTTPException) as exc:
        pages.import_local(_local_payload(), None)
    assert exc.value.status_code == 409


def _png_bytes() -> bytes:
    buffer = io.BytesIO()
    PILImage.new("RGB", (4, 4), "white").save(buffer, "PNG")
    return buffer.getvalue()


class _Upload:
    def __init__(self, content, filename="page.png"):
        self._content = content
        self.filename = filename

    async def read(self, size=-1):
        chunk = self._content if size < 0 else self._content[:size]
        self._content = self._content[len(chunk):]
        return chunk


def test_segment_upload_runs_with_verified_bytes(monkeypatch):
    content = _png_bytes()
    digest = hashlib.sha256(content).hexdigest()
    monkeypatch.setattr(pages, "_image", lambda pid: {
        "id": pid, "sha256": digest, "original_filename": "p.png"})
    seen = {}
    monkeypatch.setattr(pages, "_process_segment",
                        lambda pid, content=None: seen.update(content=content) or {"ok": True})
    result = asyncio.run(pages.segment_page_upload("p1", _Upload(content)))
    assert result == {"ok": True}
    assert seen["content"] == content


def test_segment_upload_rejects_sha_mismatch(monkeypatch):
    monkeypatch.setattr(pages, "_image", lambda pid: {
        "id": pid, "sha256": "0" * 64, "original_filename": "p.png"})
    monkeypatch.setattr(pages, "_process_segment", Mock(side_effect=AssertionError("não devia processar")))
    with pytest.raises(HTTPException) as exc:
        asyncio.run(pages.segment_page_upload("p1", _Upload(_png_bytes())))
    assert exc.value.status_code == 409


def test_segment_upload_rejects_non_image(monkeypatch):
    monkeypatch.setattr(pages, "_image", lambda pid: {
        "id": pid, "sha256": hashlib.sha256(b"not an image").hexdigest(), "original_filename": "p.png"})
    with pytest.raises(HTTPException) as exc:
        asyncio.run(pages.segment_page_upload("p1", _Upload(b"not an image")))
    assert exc.value.status_code == 400


def test_import_local_never_overwrites_occupied_position(import_local_setup, monkeypatch):
    client = _client_for_import(existing=[{'id':'existing','digital_order':1,'sha256':'b'*64,'original_filename':'other.jpg'}])
    monkeypatch.setattr(pages,'_client',lambda:client)
    with pytest.raises(HTTPException) as exc:
        pages.import_local(_local_payload(),None)
    assert exc.value.status_code == 409
    client.table('images').insert.assert_not_called()
    client.table('images').upsert.assert_not_called()


def test_import_local_recovers_same_hash_without_modifying_metadata(import_local_setup, monkeypatch):
    existing={'id':'original','digital_order':1,'sha256':hashlib.sha256(b'a').hexdigest(),
              'original_filename':'old.jpg','width_px':100,'height_px':200}
    client=_client_for_import(existing=[existing],row=existing)
    monkeypatch.setattr(pages,'_client',lambda:client)
    assert pages.import_local(_local_payload(),None)[0]['id']=='original'
    client.table('images').insert.assert_not_called()
    client.table('images').upsert.assert_not_called()


def test_import_prevalidates_entire_batch(import_local_setup, monkeypatch):
    client=_client_for_import(existing=[{'id':'occupied','digital_order':2,'sha256':'c'*64,'original_filename':'other.jpg'}])
    monkeypatch.setattr(pages,'_client',lambda:client)
    payload=_local_payload(pages=[dict(page_number=n,filename=f'{n}.jpg',sha256=str(n)*64,width_px=1,height_px=1) for n in (1,2)])
    with pytest.raises(HTTPException): pages.import_local(payload,None)
    client.table('images').insert.assert_not_called()


def test_upload_size_limit(monkeypatch):
    monkeypatch.setattr(pages,'REMOTE_IMAGE_MAX_BYTES',2)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(pages.segment_page_upload('size',_Upload(b'abc')))
    assert exc.value.status_code==413


def test_upload_requires_hash(monkeypatch):
    monkeypatch.setattr(pages,'_image',lambda pid:{'id':pid})
    with pytest.raises(HTTPException) as exc:
        asyncio.run(pages.segment_page_upload('hash',_Upload(_png_bytes())))
    assert exc.value.status_code==409


def test_validate_dimensions_before_processing():
    with pytest.raises(HTTPException) as exc:
        pages._validate_image_content({'width_px':100,'height_px':200},_png_bytes())
    assert exc.value.status_code==409


def test_kraken_runs_off_event_loop(monkeypatch):
    import threading
    content=_png_bytes()
    monkeypatch.setattr(pages,'_image',lambda pid:{'id':pid,'sha256':hashlib.sha256(content).hexdigest()})
    caller=threading.get_ident()
    def process(*a,**kw):
        assert threading.get_ident()!=caller
        return {'ok':True}
    monkeypatch.setattr(pages,'_process_segment',process)
    assert asyncio.run(pages.segment_page_upload('thread',_Upload(content)))=={'ok':True}


def test_remote_changed_bytes_rejected_before_kraken(monkeypatch):
    monkeypatch.setattr(pages,'_client',Mock())
    monkeypatch.setattr(pages,'_acquire_image_bytes',lambda row:_png_bytes())
    kraken=Mock(side_effect=AssertionError('must not run'))
    monkeypatch.setattr(pages,'_run_kraken',kraken)
    with pytest.raises(HTTPException) as exc:
        pages._segment({'id':'remote','sha256':'0'*64,'original_filename':'p.png'})
    assert exc.value.status_code==409
    kraken.assert_not_called()


def test_unversioned_image_with_annotations_fails_closed(monkeypatch):
    monkeypatch.setattr(pages,'_client',Mock())
    monkeypatch.setattr(pages,'_ensure_capture',lambda row:{'id':'capture'})
    monkeypatch.setattr(pages,'_select_in',lambda *a:[{'id':'human-region'}])
    with pytest.raises(HTTPException) as exc:
        pages._segment({'id':'remote','original_filename':'p.png'},content=_png_bytes())
    assert exc.value.status_code==409


def test_capture_recovers_partial_setup_without_overwriting(monkeypatch):
    client=Mock()
    tables={name:Mock() for name in ('documents','leaves','faces','face_captures')}
    client.table.side_effect=lambda name:tables[name]
    tables['face_captures'].select.return_value.eq.return_value.order.return_value.execute.return_value.data=[]
    tables['documents'].select.return_value.eq.return_value.limit.return_value.execute.return_value.data=[{'sides_default':'unknown'}]
    tables['leaves'].select.return_value.eq.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data=[{'id':'leaf'}]
    tables['faces'].select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data=[{'id':'face','content_state':'written'}]
    tables['face_captures'].select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data=[]
    tables['face_captures'].insert.return_value.execute.return_value.data=[{'id':'capture'}]
    monkeypatch.setattr(pages,'_client',lambda:client)
    assert pages._ensure_capture({'id':'image','document_id':'doc','digital_order':1})['id']=='capture'
    tables['leaves'].insert.assert_not_called()
    tables['faces'].insert.assert_not_called()
    tables['faces'].update.assert_not_called()
