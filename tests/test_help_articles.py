from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.backend.app.api import help_articles
from app.backend.app.core.auth import current_user


@pytest.fixture
def help_api(monkeypatch):
    user = SimpleNamespace(app_metadata={})
    db = MagicMock()
    monkeypatch.setattr(help_articles, "get_supabase_client", lambda: db)
    app = FastAPI()
    app.include_router(help_articles.router)
    app.dependency_overrides[current_user] = lambda: user
    with TestClient(app) as client:
        yield client, user, db


def test_reader_only_sees_published_articles(help_api):
    client, _, db = help_api
    query = db.table.return_value.select.return_value
    query.eq.return_value.order.return_value.order.return_value.execute.return_value.data = []
    assert client.get("/api/help-articles").json() == []
    query.eq.assert_called_once_with("published", True)
    assert client.post("/api/help-articles", json={}).status_code == 403
    db.rpc.assert_not_called()


def test_admin_can_draft_but_needs_a_source_to_publish(help_api):
    client, user, db = help_api
    user.app_metadata["workspace_admin"] = True
    db.rpc.return_value.execute.return_value.data = "saved"
    article = dict(title="Pergunta", category="História", body="Resposta", published=False, resources=[])
    assert client.post("/api/help-articles", json=article).json() == {"id": "saved"}
    article["published"] = True
    assert client.post("/api/help-articles", json=article).status_code == 422
    article["resources"] = [dict(kind="image", title="Foto", url="https://example.org/foto.jpg")]
    assert client.post("/api/help-articles", json=article).status_code == 422
    article["resources"].append(dict(kind="source", title="Livro", url="javascript:alert(1)"))
    assert client.post("/api/help-articles", json=article).status_code == 422
    article["resources"][1]["url"] = "https://example.org/livro"
    assert client.post("/api/help-articles", json=article).status_code == 200
    assert db.rpc.call_count == 2
