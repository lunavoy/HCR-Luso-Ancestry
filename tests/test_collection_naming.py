"""Coleção = tipo + local (sem datas); livro = tipo + período."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.backend.app.api import workspace
from app.backend.app.core.collection_naming import book_title, collection_title


@pytest.mark.parametrize('kind,expected', [('baptism', 'Batismos'), ('batismo', 'Batismos'),
                                           ('marriage', 'Casamentos'), ('óbito', 'Óbitos')])
def test_collection_title_is_type_and_place_without_dates(kind, expected):
    assert collection_title(kind, 'Tinhela', 'Valpaços', 'Vila Real') == f'Coleção de {expected} - Tinhela, Valpaços, Vila Real'


def test_collection_title_with_partial_location():
    assert collection_title('batismo', 'Tinhela', '', '') == 'Coleção de Batismos - Tinhela'
    assert collection_title('batismo') == 'Coleção de Batismos'


@pytest.mark.parametrize('start,end,expected', [(1903, 1903, 'Batismos de 1903'), (1903, None, 'Batismos de 1903'),
                                                (None, 1903, 'Batismos de 1903'), (1899, 1910, 'Batismos de 1899–1910')])
def test_book_title_is_type_and_period(start, end, expected):
    assert book_title('baptism', start, end) == expected


def test_book_without_period_has_no_title():
    assert book_title('batismo', None, None) is None


def test_private_collections_are_hidden_from_non_admins(monkeypatch):
    data = {'collections': [{'id': 'pub', 'title': 'A'}, {'id': 'priv', 'title': 'B', 'is_private': True}],
            'documents': [{'id': 'd1', 'collection_id': 'pub'}, {'id': 'd2', 'collection_id': 'priv'}],
            'images': [{'id': 'p1', 'document_id': 'd1'}, {'id': 'p2', 'document_id': 'd2'}]}
    monkeypatch.setattr(workspace, '_select_all', lambda table, order: list(data[table]))
    monkeypatch.setattr(workspace, '_scribe_tables', lambda: ([], []))
    monkeypatch.setattr(workspace, 'with_image_urls', lambda rows: rows)
    member = SimpleNamespace(id='u', app_metadata={})
    admin = SimpleNamespace(id='a', app_metadata={'workspace_admin': True})
    seen = workspace.workspace(member)
    assert [c['id'] for c in seen['collections']] == ['pub']
    assert [d['id'] for d in seen['documents']] == ['d1'] and [p['id'] for p in seen['pages']] == ['p1']
    assert len(workspace.workspace(admin)['collections']) == 2


def test_admin_rename_locks_title_and_reset_recalculates(monkeypatch):
    current = {'id': 'c', 'title': 'Coleção de Batismos - Tinhela', 'book_type': 'batismo', 'parish': 'Tinhela',
               'municipality': 'Valpaços', 'district': 'Vila Real', 'title_locked': False}
    client = Mock()
    client.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = [current]
    client.table.return_value.update.return_value.eq.return_value.execute.return_value.data = [{'id': 'c'}]
    monkeypatch.setattr(workspace, 'get_supabase_client', lambda: client)
    workspace.update_collection('c', workspace.CollectionUpdate(title='Batismos de N. Sra. da Assunção'))
    assert client.table.return_value.update.call_args.args[0] == {'title': 'Batismos de N. Sra. da Assunção', 'title_locked': True}
    workspace.update_collection('c', workspace.CollectionUpdate(reset_title=True, is_private=True))
    data = client.table.return_value.update.call_args.args[0]
    assert data == {'is_private': True, 'title': 'Coleção de Batismos - Tinhela, Valpaços, Vila Real', 'title_locked': False}


def test_collection_must_belong_to_a_parish():
    with pytest.raises(workspace.HTTPException) as exc:
        workspace.create_collection(workspace.CollectionCreate(book_type='batismo'))
    assert exc.value.status_code == 422
