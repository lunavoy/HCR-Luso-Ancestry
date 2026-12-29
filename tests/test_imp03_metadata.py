"""IMP-03: metadados (obrigatórios, opcionais e de origem)."""
from unittest.mock import Mock

import pytest
from fastapi import HTTPException

from app.backend.app.api import pages, places, workspace


def test_missing_metadata_lists_every_field_in_spec_order():
    missing = pages.document_missing_metadata({"title": " "}, {})
    assert missing == ["título", "paróquia", "concelho", "distrito",
                       "período", "tipo de livro"]


def test_complete_document_metadata_passes():
    document = {"title": "Livro", "metadata": {
        "record_type": "baptism", "start_year": 1900, "end_year": 1910,
        "parish": "Sonim", "municipality": "Valpaços", "district": "Vila Real"}}
    assert pages.document_missing_metadata(document) == []


def test_manual_document_inherits_collection_metadata():
    document = {"title": "Livro", "metadata": {"start_year": 1900}}
    collection = {"book_type": "batismo", "parish": "Sonim",
                  "municipality": "Valpaços", "district": "Vila Real",
                  "end_date": "1910-12-31"}
    assert pages.document_missing_metadata(document, collection) == []


def test_document_metadata_beats_collection_and_allows_single_bound():
    document = {"title": "Livro", "metadata": {
        "record_type": "death", "start_year": 1900, "parish": "Outra",
        "municipality": "Outro concelho", "district": "Outro distrito"}}
    collection = {"book_type": "batismo", "parish": "Sonim",
                  "municipality": "Valpaços", "district": "Vila Real"}
    # Período com um só limite chega; tipo/paróquia do livro prevalecem.
    assert pages.document_missing_metadata(document, collection) == []


def _place_client(row):
    client = Mock()
    chain = client.table.return_value.select.return_value.eq.return_value.limit.return_value
    chain.execute.return_value.data = [row]
    return client


def test_place_location_derives_names_from_ancestors(monkeypatch):
    row = {"id": "place", "name": "Sonim", "kind": "freguesia_atual",
           "parent_id": "concelho"}
    monkeypatch.setattr(places, "_client", lambda: _place_client(row))
    monkeypatch.setattr(places, "_with_parent_names", lambda rows: [{
        **rows[0], "concelho_name": "Valpaços", "distrito_name": "Vila Real"}])
    assert places.place_location("place") == {
        "place_id": "place", "parish": "Sonim",
        "municipality": "Valpaços", "district": "Vila Real"}


def test_place_location_non_freguesia_has_no_parish(monkeypatch):
    row = {"id": "place", "name": "Valpaços", "kind": "concelho",
           "parent_id": "distrito"}
    monkeypatch.setattr(places, "_client", lambda: _place_client(row))
    monkeypatch.setattr(places, "_with_parent_names", lambda rows: [{
        **rows[0], "concelho_name": "Valpaços", "distrito_name": "Vila Real"}])
    assert places.place_location("place")["parish"] == ""


def test_require_document_metadata_raises_422_with_labels(monkeypatch):
    monkeypatch.setattr(pages, "document_metadata_context",
                        lambda doc_id: ({"id": doc_id, "title": "", "metadata": {}},
                                        None, None))
    with pytest.raises(HTTPException) as exc:
        pages.require_document_metadata("doc")
    assert exc.value.status_code == 422
    assert "título" in exc.value.detail and "tipo de livro" in exc.value.detail


def test_missing_required_endpoint_reports_fields(monkeypatch):
    monkeypatch.setattr(workspace, "document_metadata_context",
                        lambda doc_id: ({"id": doc_id, "title": "", "metadata": {}},
                                        {"book_type": "batismo", "parish": "Sonim",
                                         "municipality": "Valpaços",
                                         "district": "Vila Real",
                                         "start_date": "1900-01-01",
                                         "end_date": "1910-12-31"}, None))
    result = workspace.document_missing_required("doc")
    assert result == {"document_id": "doc", "missing": ["título"]}


@pytest.mark.parametrize('start,end', [('abc',None),(-1,None),(1901,1900),(None,'1900-02-30'),(True,None)])
def test_invalid_period_is_not_accepted(start,end):
    document={'title':'Livro','metadata':{'start_year':start,'end_year':end}}
    assert 'período' in pages.document_missing_metadata(document)


def test_book_geography_does_not_mix_with_collection():
    assert pages.document_missing_metadata({'title':'Livro','metadata':{'parish':'Outra'}},
        {'parish':'Sonim','municipality':'Valpaços','district':'Vila Real'})[:2] == ['concelho','distrito']


def _edit_payload(**changes):
    values=dict(title='Livro corrigido',record_type='baptism',parish='Sonim',municipality='Valpaços',district='Vila Real',start_year=1900,
                book_number='42',conservation_state='Bom',notes='Nota',holder='Arquivo',unit_code='045')
    values.update(changes)
    return workspace.DocumentMetadataUpdate(**values)


def test_metadata_edit_preserves_unknown_fields_and_identity(monkeypatch):
    client=Mock()
    # O mesmo Mock responde ao livro e à coleção (book_type define o tipo).
    before={'id':'book','title':'Livro','updated_at':'version','book_type':'batismo','metadata':{'custom':'preservar','place_id':'old','parish':'Outra'}}
    client.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data=[before]
    client.table.return_value.update.return_value.eq.return_value.eq.return_value.execute.return_value.data=[{'id':'book'}]
    monkeypatch.setattr(workspace,'get_supabase_client',lambda:client)
    assert workspace.update_document_metadata('book',_edit_payload())['id']=='book'
    data=client.table.return_value.update.call_args.args[0]
    assert data['metadata']['custom']=='preservar'
    assert data['metadata']['book_number']=='42'
    assert 'place_id' not in data['metadata']
    assert 'id' not in data and 'collection_id' not in data
    assert data['title']=='Batismos de 1900'  # calculado; o título enviado é ignorado


def test_invalid_edit_does_not_write(monkeypatch):
    client=Mock()
    client.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data=[{'id':'book','metadata':{}}]
    monkeypatch.setattr(workspace,'get_supabase_client',lambda:client)
    with pytest.raises(HTTPException):
        workspace.update_document_metadata('book',_edit_payload(start_year=1910,end_year=1900))
    client.table.return_value.update.assert_not_called()


def test_manual_optional_metadata_persist(monkeypatch):
    insert=Mock(return_value={'id':'book'})
    monkeypatch.setattr(workspace,'_insert',insert)
    client=Mock()
    client.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data=[{'id':'c','book_type':'batismo'}]
    monkeypatch.setattr(workspace,'get_supabase_client',lambda:client)
    workspace.create_document(workspace.DocumentCreate(collection_id='c',title='Livro',start_year=1899,end_year=1910,book_number='7',conservation_state='Bom',notes='Nota',holder='Arquivo',unit_code='045'))
    row=insert.call_args.args[1]
    assert row['title']=='Batismos de 1899–1910'
    assert row['metadata']['book_number']=='7'
    assert row['metadata']['holder']=='Arquivo'
    assert row['unit_code']=='045'


def test_explicit_single_bound_does_not_inherit_conflicting_source_date():
    document={'title':'Livro','metadata':{'start_year':None,'end_year':1900,'date_initial':'1905-01-01'}}
    assert 'período' not in pages.document_missing_metadata(document)


def test_metadata_endpoint_rejects_unauthenticated_access():
    from fastapi.testclient import TestClient
    from app.backend.app.main import app
    with TestClient(app) as client:
        assert client.put('/api/documents/book/metadata',json=_edit_payload().model_dump()).status_code==401
