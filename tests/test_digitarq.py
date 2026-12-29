import pytest
from database.digitarq import (
    DigitArqError, doc_id_from_url, parse_reference_code, series_record_type,
)


@pytest.mark.parametrize("url,expected", [
    ("https://digitarq.arquivos.pt/documentDetails/c1ba02689fab407eb3500552465b2ef8",
     "c1ba02689fab407eb3500552465b2ef8"),
    ("https://digitarq.arquivos.pt/documentMigrated/a78533631d3d449594e9845a4b16cb1c",
     "a78533631d3d449594e9845a4b16cb1c"),
    ("c1ba02689fab407eb3500552465b2ef8",
     "c1ba02689fab407eb3500552465b2ef8"),
    # O portal usa rotas localizadas; links copiados do browser trazem /pt|/en.
    ("https://digitarq.arquivos.pt/pt/documentDetails/c1ba02689fab407eb3500552465b2ef8",
     "c1ba02689fab407eb3500552465b2ef8"),
    ("https://digitarq.arquivos.pt/en/documentDetails/c1ba02689fab407eb3500552465b2ef8",
     "c1ba02689fab407eb3500552465b2ef8"),
    ("https://digitarq.arquivos.pt/pt/hierarchyTree/c1ba02689fab407eb3500552465b2ef8",
     "c1ba02689fab407eb3500552465b2ef8"),
    ("http://digitarq.arquivos.pt/documentDetails/c1ba02689fab407eb3500552465b2ef8",
     "c1ba02689fab407eb3500552465b2ef8"),
    ("https://www.digitarq.arquivos.pt/documentDetails/c1ba02689fab407eb3500552465b2ef8",
     "c1ba02689fab407eb3500552465b2ef8"),
    ("https://digitarq.arquivos.pt/documentDetails/C1BA02689FAB407EB3500552465B2EF8",
     "c1ba02689fab407eb3500552465b2ef8"),
])
def test_doc_id_from_url(url, expected):
    assert doc_id_from_url(url) == expected


def test_doc_id_from_url_rejects_foreign():
    with pytest.raises(DigitArqError):
        doc_id_from_url("https://example.com/not-a-doc")
    # fileViewer expõe fileId numérico, não docId — não resolve documento.
    with pytest.raises(DigitArqError):
        doc_id_from_url("https://digitarq.arquivos.pt/fileViewer/53487048")


def test_parse_reference_code_full():
    parts = parse_reference_code("PT/ADVRL/PRQ/PVLP25/001/045")
    assert parts == {"country": "PT", "archive": "ADVRL", "group": "PRQ",
                     "fund": "PVLP25", "series": "001", "unit": "045", "frame": ""}


def test_parse_reference_code_hyphenated_filename():
    parts = parse_reference_code("PT-ADVRL-PRQ-PVLP20-001-080_m0002.jpg")
    assert parts["archive"] == "ADVRL" and parts["fund"] == "PVLP20"
    assert parts["series"] == "001"
    assert parts["unit"] == "080"
    assert parts["frame"] == "m0002"


@pytest.mark.parametrize("url", [
    "https://example.com/documentDetails/c1ba02689fab407eb3500552465b2ef8",
    "https://digitarq.arquivos.pt.evil.test/documentDetails/c1ba02689fab407eb3500552465b2ef8",
    "https://digitarq.arquivos.pt.evil.test/pt/documentDetails/c1ba02689fab407eb3500552465b2ef8",
    "prefix-c1ba02689fab407eb3500552465b2ef8-suffix",
])
def test_rejects_unrelated_url_with_valid_hash(url):
    with pytest.raises(DigitArqError):
        doc_id_from_url(url)


@pytest.mark.parametrize("code,expected", [
    ("001", "baptism"), ("002", "marriage"), ("003", "death"), ("014", None),
])
def test_series_record_type(code, expected):
    assert series_record_type(code) == expected


def test_discovery_paginates_metadata_without_requesting_images(monkeypatch):
    from database import digitarq
    calls = []

    def get(path, params=None):
        calls.append((path, params))
        if path.startswith('/api/docs/details/'):
            return {'value': 'book', 'hasImages': True}
        assert path == '/rdigital/' + 'a' * 32
        offset = params['fromIndex']
        return {'total': 2, 'results': [{
            'id': 100 + offset,
            'name': f'PT-ADVRL-PRQ-PVLP25-001-045_m{2-offset:04}.jpg',
        }]}

    monkeypatch.setattr(digitarq, '_get', get)
    doc = digitarq.fetch_document('a' * 32)
    assert len(calls) == 3
    assert [p.page_number for p in doc.pages] == [1, 2]
    assert [p.file_id for p in doc.pages] == ['101', '100']
    assert doc.pages[0].thumbnail_url.endswith('/rdigital/thumb?fileId=101')
    assert doc.pages[0].source_url.endswith('/rdigital/dissemination?fileId=101')


def test_remote_image_url_does_not_download_or_sign_storage(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import Mock
    from app.backend.app.api import pages
    storage = Mock()
    monkeypatch.setattr(pages, '_client', lambda: SimpleNamespace(storage=storage))
    row = {'storage_path': None, 'source_url': 'https://digitarq.arquivos.pt/rdigital/dissemination?fileId=101'}
    assert pages.with_image_urls([row])[0]['image_url'] == row['source_url']
    assert storage.mock_calls == []
