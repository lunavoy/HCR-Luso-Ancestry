import pytest

from app.backend.app.core.supabase_client import validate_server_key


def test_rejects_publishable_key():
    with pytest.raises(RuntimeError):
        validate_server_key("sb_publishable_abc")


def test_accepts_secret_key():
    validate_server_key("sb_secret_abc")


def test_physical_lines_do_not_create_documentary_records():
    from database.annotations import draft_records
    # Mesmo sem divisórias, linhas próximas não constituem evidência documental.
    assert draft_records([{'id':'l1','polygon':[[0,0],[10,0],[10,10]],'region_id':'r'}, {'id':'l2','polygon':[[0,11],[10,11],[10,21]],'region_id':'r'}], 'page') == []


def test_human_geometry_survives_resegmentation(monkeypatch):
    from unittest.mock import Mock
    from app.backend.app.api import pages
    region={'id':'r','origin':'human','polygon':[[0,0],[100,0],[100,100]]}
    line={'id':'l','region_id':'r','origin':'human','is_verified':True,'polygon':[[0,0],[10,0],[10,10]],'baseline':[[0,8],[10,8]]}
    word={'id':'w','line_id':'l','origin':'human','seq':1,'polygon':[[0,0],[5,0],[5,10]]}
    client,deleted=Mock(),Mock()
    monkeypatch.setattr(pages,'_client',lambda:client)
    monkeypatch.setattr(pages,'_select_in',lambda table,*a:{'regions':[region],'lines':[line],'words':[word]}.get(table,[]))
    monkeypatch.setattr(pages,'_chunked_delete',deleted)
    pages._persist_results({'id':'p'},{'id':'c'},[],[dict(line)],[dict(word)],[{'line_id':'l','text':'automatic'}])
    assert all(not call.args[2] for call in deleted.call_args_list)
    client.table.assert_not_called()
