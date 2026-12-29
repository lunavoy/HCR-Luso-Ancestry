"""Perícia: rotas exclusivas do nível Vinho, independentes da segmentação."""
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.backend.app.api import pericia
from app.backend.app.core import auth
from app.backend.app.main import app
from tests.test_persistence_optimization import Database

POLYGON = [[10, 10], [60, 10], [60, 50]]


@pytest.fixture
def client(monkeypatch):
    db = Database()
    db.rows['images'] = [{'id': 'page', 'document_id': 'book', 'digital_order': 1, 'original_filename': 'p1.jpg'}]
    monkeypatch.setattr(pericia, '_client', lambda: db)
    user = SimpleNamespace(id='vinho-user', app_metadata={'workspace_level': 'vinho'}, is_anonymous=False)
    app.dependency_overrides[auth.current_user] = lambda: user
    try:
        yield TestClient(app), db, user
    finally:
        app.dependency_overrides.clear()


def test_vinho_classifies_marks_and_validates(client):
    http, db, _ = client
    face = {'position': 'single', 'side': 'verso', 'leaf_kind': 'loose', 'content': 'written'}
    created = http.put('/api/pericia/pages/page', json={'layout': 'single_face', 'faces': [face], 'conservation': 'poor'})
    assert created.status_code == 200, created.text
    db.rows['page_examinations'][0].update(revision=1, status='draft')  # defaults do banco
    mark = http.post('/api/pericia/pages/page/marks', json={'kind': 'tear', 'severity': 'severe', 'affects_text': True, 'polygon': POLYGON})
    assert mark.status_code == 201 and mark.json()['origin'] == 'human'
    validated = http.post('/api/pericia/pages/page/validate', json={'expected_revision': 1})
    assert validated.status_code == 200 and validated.json()['status'] == 'validated'
    overview = http.get('/api/pericia/documents/book').json()
    assert overview[0]['marks'] == 1 and overview[0]['examination']['status'] == 'validated'
    assert http.delete(f"/api/pericia/marks/{mark.json()['id']}").status_code == 204
    assert http.get('/api/pericia/pages/page').json()['marks'] == []
    assert {row['operation'] for row in db.rows['page_examination_history']} == {'create', 'validate', 'delete'}


def test_validation_requires_classified_leaves(client):
    http, db, _ = client
    http.put('/api/pericia/pages/page', json={'layout': 'single_face'})
    db.rows['page_examinations'][0].update(revision=1, status='draft')
    assert http.post('/api/pericia/pages/page/validate', json={'expected_revision': 1}).status_code == 422


@pytest.mark.parametrize('level', ['videira', 'cacho'])
def test_lower_levels_cannot_reach_pericia(client, level):
    http, _, user = client
    user.app_metadata = {'workspace_level': level}
    assert http.get('/api/pericia/pages/page').status_code == 403
    assert http.post('/api/pericia/pages/page/marks', json={'kind': 'stain', 'polygon': POLYGON}).status_code == 403


def test_segmentation_no_longer_exposes_physical_metadata_route(client):
    http, _, _ = client
    assert http.put('/api/pages/page/physical-metadata', json={}).status_code in (403, 404, 405)


def test_annotation_version_accepts_etag_rewritten_by_cdn():
    from app.backend.app.api.pages import same_annotation_version
    current = '"' + 'a' * 64 + '"'
    assert same_annotation_version(current, current)
    assert same_annotation_version('W/"' + 'a' * 64 + '"', current)          # ETag fraco (compressão)
    assert same_annotation_version('"' + 'a' * 64 + '-gzip"', current)       # sufixo de proxy
    assert not same_annotation_version('"' + 'b' * 64 + '"', current)        # versão diferente continua recusada
