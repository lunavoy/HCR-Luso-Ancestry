from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from app.backend.app.api import imports
from database.digitarq import DigitArqDocument, DigitArqPage

USER = SimpleNamespace(id='importer', app_metadata={'workspace_admin': True})


def doc(ident, ref, parent=None, pages=()):
    return DigitArqDocument(ident, ref, ref, 'D', '1901-01-01', '1902-12-31',
                           'ADVRL', parent, '', '', bool(pages), '',
                           'https://digitarq.arquivos.pt/documentDetails/' + ident, pages)


@pytest.fixture
def setup_import(monkeypatch):
    page = DigitArqPage('123', 'book_m0001.jpg', 'm0001', 1,
                       'https://digitarq.arquivos.pt/rdigital/dissemination?fileId=123',
                       'https://digitarq.arquivos.pt/rdigital/thumb?fileId=123')
    book = doc('a'*32, 'PT/ADVRL/PRQ/PVLP20/001/079', 'b'*32, (page,))
    series = doc('b'*32, 'PT/ADVRL/PRQ/PVLP20/001', 'c'*32)
    fund = doc('c'*32, 'PT/ADVRL/PRQ/PVLP20')
    docs = {d.doc_id:d for d in (book,series,fund)}
    fetch = Mock(side_effect=lambda ident, **kw: docs[ident])
    monkeypatch.setattr(imports, 'fetch_document', fetch)
    place = {'id':'place', 'name':'Santa Valha', 'kind':'freguesia',
             'concelho_name':'Valpaços','distrito_name':'Vila Real'}
    monkeypatch.setattr(imports, '_place_row', lambda ident: place)
    client = Mock()
    client.rpc.return_value.execute.return_value.data = {'document':{'id':'book'},'pages':[]}
    monkeypatch.setattr(imports, '_client', lambda: client)
    monkeypatch.setattr(imports, 'with_image_urls', lambda rows: rows)
    ensure = Mock(return_value={'id': 'resolved-collection'})
    monkeypatch.setattr(imports, 'ensure_collection', ensure)
    client.ensure = ensure
    payload = dict(doc_id='a'*32, collection_id='collection', title='Livro',place_id='place',
                   pages=[dict(file_id='123',filename='forged',page_number=99,
                               source_url='https://evil.test/image')])
    return payload, client, docs, place


def test_canonical_sources_hierarchy_and_fallback_years(setup_import):
    payload, client, docs, place = setup_import
    imports.confirm_import(imports.ConfirmIn(**payload), USER)
    name, args = client.rpc.call_args.args
    assert name == 'confirm_digitarq_import'
    assert args['p_pages'][0]['source_url'].endswith('fileId=123')
    assert args['p_pages'][0]['digital_order'] == 1
    assert args['p_provenance']['fund']['external_id'] == 'c'*32
    assert args['p_provenance']['series']['external_id'] == 'b'*32
    assert args['p_document']['metadata']['start_year'] == 1901
    assert args['p_document']['metadata']['end_year'] == 1902
    client.table.assert_not_called()


@pytest.mark.parametrize('change', ['empty','missing','foreign','duplicate','no_place','wrong_kind','no_district','inverted','no_period','no_type','cycle'])
def test_invalid_import_never_writes(setup_import, change):
    payload, client, docs, place = setup_import
    if change=='empty': payload['pages']=[]
    elif change=='missing': payload.pop('pages')
    elif change=='foreign': payload['pages'][0]['file_id']='999'
    elif change=='duplicate': payload['pages'] *= 2
    elif change=='no_place': payload.pop('place_id')
    elif change=='wrong_kind': place['kind']='concelho'
    elif change=='no_district': place['distrito_name']=''
    elif change=='inverted': payload.update(start_year=1910,end_year=1900)
    elif change=='no_period': docs['a'*32]=replace(docs['a'*32],date_initial=None,date_final=None)
    elif change=='no_type':
        payload['record_type']=' '
    elif change=='cycle': docs['b'*32]=replace(docs['b'*32],parent_id='a'*32)
    with pytest.raises((HTTPException, ValidationError)):
        imports.confirm_import(imports.ConfirmIn(**payload), USER)
    client.rpc.assert_not_called()
    client.table.assert_not_called()
    client.ensure.assert_not_called()


def test_backend_names_collection_and_book_ignoring_client(setup_import):
    payload, client, _, _ = setup_import
    payload.update(collection_id='forged', title='Livro de registo de baptismos', record_type='baptism')
    imports.confirm_import(imports.ConfirmIn(**payload), USER)
    book_type, location = client.ensure.call_args.args[:2]
    assert book_type == 'batismo' and location['parish'] == 'Santa Valha'
    body = client.rpc.call_args.args[1]['p_document']
    assert body['collection_id'] == 'resolved-collection'
    assert body['title'] == 'Batismos de 1901–1902'


def test_optional_metadata_is_stored(setup_import):
    """IMP-03: campos opcionais guardados sem serem obrigatórios."""
    payload, client, _, _ = setup_import
    payload.update(book_number='12', conservation_state='Bom', unit_code='079A')
    imports.confirm_import(imports.ConfirmIn(**payload), USER)
    body = client.rpc.call_args.args[1]['p_document']
    assert body['unit_code'] == '079A'
    assert body['metadata']['book_number'] == '12'
    assert body['metadata']['conservation_state'] == 'Bom'


def test_conservation_state_falls_back_to_provider(setup_import):
    payload, client, docs, _ = setup_import
    docs['a'*32] = replace(docs['a'*32], conservation_state='Frágil')
    imports.confirm_import(imports.ConfirmIn(**payload), USER)
    body = client.rpc.call_args.args[1]['p_document']
    assert body['metadata']['conservation_state'] == 'Frágil'


def test_missing_migration_fails_closed(setup_import):
    from postgrest.exceptions import APIError
    payload, client, _, _ = setup_import
    client.rpc.return_value.execute.side_effect=APIError({'code':'PGRST202','message':'missing','details':'','hint':''})
    with pytest.raises(HTTPException) as exc:
        imports.confirm_import(imports.ConfirmIn(**payload), USER)
    assert exc.value.status_code == 503
    client.table.assert_not_called()


def test_partial_source_keeps_original_order_and_book_size(setup_import):
    payload, client, docs, _ = setup_import
    book = docs[payload['doc_id']]
    pages = tuple(replace(book.pages[0], page_number=n, file_id=str(100+n)) for n in range(1, 50))
    docs[book.doc_id] = replace(book, pages=pages)
    payload.update(person_code='RB2RPWJO', event='birth',
                   pages=[dict(payload['pages'][0], file_id=x) for x in ('119', '118')])
    imports.confirm_import(imports.ConfirmIn(**payload), USER)
    args = client.rpc.call_args.args[1]
    assert args['p_document']['metadata']['total_pages'] == 49
    assert args['p_document']['person_code'] == 'RB2RPWJO'
    assert [p['digital_order'] for p in args['p_pages']] == [18, 19]


def test_birth_source_rejects_death_book(setup_import):
    payload, client, _, _ = setup_import
    payload.update(person_code='RB2RPWJO', event='birth', record_type='death')
    with pytest.raises(HTTPException) as err:
        imports.confirm_import(imports.ConfirmIn(**payload), USER)
    assert err.value.status_code == 422
    client.rpc.assert_not_called()
