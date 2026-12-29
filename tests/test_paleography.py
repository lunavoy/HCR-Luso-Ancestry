"""Integridade da evidência visual e do fluxo humano; sem acesso ao banco remoto."""
import hashlib
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import cv2
import numpy as np
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from postgrest.exceptions import APIError

from app.backend.app.core import auth
from app.backend.app.main import app
from app.backend.app.schemas.paleography import AnnotationCreate, AnnotationUpdate, Geometry, PaleographicLabel
from app.backend.app.services.paleography.annotation_service import AnnotationService
from app.backend.app.services.paleography.crop_service import extract_crops
from app.backend.app.services.paleography.geometry_service import check_line_overlap, pixel_bounds
from app.backend.app.repositories.paleography_repository import PaleographyRepository


def rectangle():
    return Geometry.model_validate({"kind": "rectangle", "points": [
        {"x": .2, "y": .25}, {"x": .5, "y": .25}, {"x": .5, "y": .75}, {"x": .2, "y": .75}],
        "strokes": [[{"x": .25, "y": .3}, {"x": .4, "y": .6}]]})


@pytest.fixture
def source():
    rgb = np.arange(20*40*3, dtype=np.uint8).reshape(20, 40, 3)
    content = cv2.imencode('.png', cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))[1].tobytes()
    return rgb, content, hashlib.sha256(content).hexdigest()


def test_exact_crop_preserves_source_pixels_and_excludes_vector_strokes(source):
    rgb, content, digest = source
    before = bytes(content)
    crops = {crop['kind']: crop for crop in extract_crops(content, rectangle(), 40, 20, digest)}
    assert set(crops) == {'original', 'grayscale', 'contrast', 'binarized', 'mask'}
    original = cv2.cvtColor(cv2.imdecode(np.frombuffer(crops['original']['content'], np.uint8), 1), cv2.COLOR_BGR2RGB)
    np.testing.assert_array_equal(original, rgb[5:15, 8:20])
    assert crops['original']['pixel_bounds'] == [8, 5, 20, 15]
    assert (crops['original']['width'], crops['original']['height']) == (12, 10)
    assert content == before and hashlib.sha256(content).hexdigest() == digest
    no_strokes = rectangle().model_copy(update={'strokes': []})
    assert extract_crops(content, no_strokes, 40, 20, digest)[0]['content'] == crops['original']['content']


def test_polygon_has_independent_mask_and_unmodified_original_crop(source):
    rgb, content, digest = source
    shape = Geometry.model_validate({'kind': 'polygon', 'points': [
        {'x': .2, 'y': .25}, {'x': .5, 'y': .25}, {'x': .2, 'y': .75}]})
    crops = {crop['kind']: crop for crop in extract_crops(content, shape, 40, 20, digest)}
    mask = cv2.imdecode(np.frombuffer(crops['mask']['content'], np.uint8), 0)
    assert set(np.unique(mask)) == {0, 255}
    original = cv2.cvtColor(cv2.imdecode(np.frombuffer(crops['original']['content'], np.uint8), 1), cv2.COLOR_BGR2RGB)
    np.testing.assert_array_equal(original, rgb[5:15, 8:20])


def test_fractional_bounds_enclose_every_selected_pixel():
    shape = rectangle()
    assert pixel_bounds(shape, 43, 23) == (8, 5, 22, 18)


@pytest.mark.parametrize('points', [
    [{'x': 0, 'y': 0}, {'x': 1, 'y': 1}, {'x': 0, 'y': 1}, {'x': 1, 'y': 0}],
    [{'x': 0, 'y': 0}, {'x': .5, 'y': .5}, {'x': 1, 'y': 1}],
    [{'x': -.1, 'y': 0}, {'x': 1, 'y': 0}, {'x': 1, 'y': 1}],
    [{'x': float('nan'), 'y': 0}, {'x': 1, 'y': 0}, {'x': 1, 'y': 1}],
])
def test_invalid_geometries_are_rejected(points):
    with pytest.raises(ValidationError):
        Geometry(kind='polygon', points=points)


def test_line_association_checks_visual_intersection_without_requiring_containment():
    check_line_overlap(rectangle(), [[0, 0], [40, 0], [40, 8], [0, 8]], 40, 20)
    with pytest.raises(ValueError, match='intersectar'):
        check_line_overlap(rectangle(), [[0, 0], [2, 0], [2, 2], [0, 2]], 40, 20)


def test_wrong_source_or_dimensions_cannot_generate_training_evidence(source):
    _rgb, content, digest = source
    with pytest.raises(ValueError, match='SHA-256'):
        extract_crops(content + b'changed', rectangle(), 40, 20, digest)
    with pytest.raises(ValueError, match='Dimensões'):
        extract_crops(content, rectangle(), 80, 40, digest)


def test_unicode_sequences_non_latin_unknown_and_uncertain_are_supported():
    for text in ('a', 'α', 'ſ', 'a\u0303', 'ﬀ', '𐌰'):
        label = PaleographicLabel(character=text, reading='identified')
        assert label.with_unicode()['unicode'] == [f'U+{ord(char):04X}' for char in text]
    assert PaleographicLabel().with_unicode()['unicode'] == []
    assert PaleographicLabel(character='ij', reading='uncertain').character == 'ij'
    with pytest.raises(ValidationError):
        PaleographicLabel(reading='identified')
    with pytest.raises(ValidationError):
        PaleographicLabel(character='a', reading='unknown')


@pytest.fixture
def service(source):
    _rgb, _content, digest = source
    user = SimpleNamespace(id=str(uuid4()), app_metadata={})
    repo = Mock()
    line = {'id': str(uuid4()), 'polygon': [[0, 0], [40, 0], [40, 20], [0, 20]]}
    region = {'id': str(uuid4()), 'record_id': None}
    page = {'id': str(uuid4()), 'document_id': str(uuid4()), 'width_px': 40, 'height_px': 20, 'sha256': digest}
    texts = [{'text': 'hipótese Kraken', 'source': 'htr'}]
    repo.context.return_value = line, region, page, texts
    glyph = {'id': str(uuid4()), 'created_by': user.id, 'revision': 3, 'line_id': line['id'],
             'page_id': page['id'], 'geometry': rectangle().model_dump(), 'source_sha256': digest,
             'image_width': 40, 'image_height': 20, 'images': [],
             'source_snapshot': {'line_polygon': line['polygon']}}
    repo.get.return_value = glyph
    return AnnotationService(repo), repo, user, glyph, page, line, texts


def test_create_uses_existing_page_line_and_preserves_machine_hypothesis(service):
    svc, repo, user, _glyph, page, line, texts = service
    payload = AnnotationCreate(line_id=line['id'], source_sha256=page['sha256'],
                               geometry=rectangle(), label=PaleographicLabel(character='a', reading='identified'))
    svc.create(payload, user)
    operation, saved, actor = repo.save.call_args.args
    assert operation == 'create' and actor == user.id
    assert saved['page_id'] == page['id'] and saved['line_id'] == line['id']
    assert saved['source_snapshot']['transcriptions'] == texts
    assert saved['label']['character'] == 'a'
    assert saved['source_snapshot']['record_id'] is None  # Never inferred from proximity.


def test_word_must_belong_to_selected_line(service):
    svc, repo, _user, _glyph, _page, line, _texts = service
    repo.one.return_value = {'line_id': str(uuid4())}
    with pytest.raises(HTTPException) as error:
        svc.check_word(uuid4(), line['id'])
    assert error.value.status_code == 422


def test_only_author_or_admin_can_mutate_and_revision_is_mandatory(service):
    svc, _repo, user, glyph, *_ = service
    with pytest.raises(HTTPException) as conflict:
        svc.writable(glyph['id'], user, 2)
    assert conflict.value.status_code == 409
    other = SimpleNamespace(id=str(uuid4()), app_metadata={})
    with pytest.raises(HTTPException) as forbidden:
        svc.writable(glyph['id'], other, 3)
    assert forbidden.value.status_code == 403
    other.app_metadata = {'workspace_admin': True}
    assert svc.writable(glyph['id'], other, 3) == glyph


def test_crop_upload_failure_cleans_partial_files_without_confirming_revision(service, source):
    svc, repo, user, glyph, *_ = service
    repo.upload.side_effect = [None, RuntimeError('storage unavailable')]
    with pytest.raises(RuntimeError):
        svc.process(glyph['id'], 3, user, source[1])
    repo.save.assert_not_called()
    assert len(repo.cleanup.call_args.args[0]) == 1


def test_crop_commit_failure_checks_unreferenced_files(service, source):
    svc, repo, user, glyph, *_ = service
    repo.save.side_effect = HTTPException(409, 'conflict')
    with pytest.raises(HTTPException):
        svc.process(glyph['id'], 3, user, source[1])
    assert len(repo.cleanup.call_args.args[0]) == 5


def test_cleanup_preserves_referenced_objects_after_lost_commit_response():
    repo = PaleographyRepository.__new__(PaleographyRepository)
    repo.client = Mock()
    repo.client.table.return_value.select.return_value.in_.return_value.execute.return_value.data = [
        {'storage_path': 'committed.png'}]
    repo.cleanup(['committed.png', 'unused.png'])
    repo.client.storage.from_.return_value.remove.assert_called_once_with(['unused.png'])


def test_cleanup_never_deletes_when_database_cannot_confirm_references():
    repo = PaleographyRepository.__new__(PaleographyRepository)
    repo.client = Mock()
    repo.client.table.return_value.select.return_value.in_.return_value.execute.side_effect = RuntimeError('offline')
    with pytest.raises(RuntimeError):
        repo.cleanup(['possibly_committed.png'])
    repo.client.storage.from_.assert_not_called()


def test_validate_requires_original_crop_and_unchanged_source(service):
    svc, repo, user, glyph, page, line, texts = service
    with pytest.raises(HTTPException) as missing:
        svc.validate(glyph['id'], 3, user)
    assert missing.value.status_code == 422
    glyph['images'] = [{'kind': 'original'}]
    svc.validate(glyph['id'], 3, user)
    assert repo.save.call_args.args[0] == 'validate'
    repo.context.return_value = {**line, 'polygon': [[1, 1], [39, 1], [39, 19], [1, 19]]}, {}, page, texts
    with pytest.raises(HTTPException) as changed:
        svc.validate(glyph['id'], 3, user)
    assert changed.value.status_code == 409


def test_detached_line_cannot_be_silently_reassigned(service):
    svc, _repo, user, glyph, *_ = service
    glyph['line_id'] = None
    payload = AnnotationUpdate(expected_revision=3, geometry=rectangle(), label=PaleographicLabel())
    with pytest.raises(HTTPException) as detached:
        svc.update(glyph['id'], payload, user)
    assert detached.value.status_code == 409


def test_all_new_endpoints_require_authentication():
    glyph_id = str(uuid4())
    with TestClient(app) as client:
        for method, path in [('GET', f'/annotations/{glyph_id}'), ('POST', '/annotations'),
                             ('PATCH', f'/annotations/{glyph_id}'), ('DELETE', f'/annotations/{glyph_id}'),
                             ('GET', f'/annotations/{glyph_id}/history'), ('GET', f'/lines/{glyph_id}/glyphs'),
                             ('GET', f'/pages/{glyph_id}/glyphs'), ('POST', f'/glyphs/{glyph_id}/process'),
                             ('POST', f'/glyphs/{glyph_id}/validate')]:
            assert client.request(method, '/api/paleography' + path).status_code == 401


def test_contributor_reaches_validation_without_receiving_admin_privileges(monkeypatch):
    user = SimpleNamespace(id=str(uuid4()), app_metadata={}, is_anonymous=False)
    monkeypatch.setattr(auth, 'get_supabase_client', lambda: SimpleNamespace(auth=SimpleNamespace(
        get_user=lambda token: SimpleNamespace(user=user))))
    with TestClient(app) as client:
        headers = {'Authorization': 'Bearer test'}
        assert client.post('/api/paleography/annotations', json={}, headers=headers).status_code == 422
        assert client.post('/api/documents', json={}, headers=headers).status_code == 403


def test_missing_migration_returns_actionable_503_without_exposing_database_details(monkeypatch):
    from app.backend.app.api import paleography
    user = SimpleNamespace(id=str(uuid4()), app_metadata={}, is_anonymous=False)
    monkeypatch.setattr(auth, 'get_supabase_client', lambda: SimpleNamespace(auth=SimpleNamespace(
        get_user=lambda token: SimpleNamespace(user=user))))
    fake = SimpleNamespace(get=Mock(side_effect=APIError({
        'code': 'PGRST205', 'message': 'internal database information', 'details': None, 'hint': None})))
    monkeypatch.setattr(paleography, 'PaleographyRepository', lambda: fake)
    with TestClient(app) as client:
        response = client.get(f'/api/paleography/annotations/{uuid4()}', headers={'Authorization': 'Bearer test'})
    assert response.status_code == 503
    assert '040_paleography.sql' in response.json()['detail']
    assert 'internal database information' not in response.text
