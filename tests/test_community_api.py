from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.backend.app.api import community, profiles
from app.backend.app.core.auth import current_user


@pytest.fixture
def forum(monkeypatch):
    user = SimpleNamespace(id=uuid4(), app_metadata={}, user_metadata={})
    discussion_id = uuid4()
    calls = []

    def save(name, **args):
        calls.append((name, args))
        return str(discussion_id)

    monkeypatch.setattr(community, "_rpc", save)
    monkeypatch.setattr(profiles, "ensure_profile", lambda account: {"user_id": str(account.id)})
    app = FastAPI()
    app.include_router(community.router)
    app.dependency_overrides[current_user] = lambda: user
    with TestClient(app) as client:
        yield SimpleNamespace(user=user, discussion=discussion_id, calls=calls, client=client, app=app)


def test_discussion_requires_authentication(forum):
    forum.app.dependency_overrides.clear()
    result = forum.client.get("/api/community/discussions")
    assert result.status_code == 401
    assert not forum.calls


def test_post_author_comes_from_the_session(forum):
    request = {"title": "Como ler este batismo?", "body": "Peço ajuda com o sobrenome do batizado.",
               "category_key": "paleografia", "request_id": str(uuid4()), "tags": ["Paleografia", "paleografia"]}
    url = "/api/community/discussions"
    assert forum.client.post(url, json={**request, "author_id": str(uuid4())}).status_code == 422
    assert not forum.calls

    posted = forum.client.post(url, json=request)

    assert posted.status_code == 201
    assert posted.headers["cache-control"] == "no-store"
    assert posted.json()["id"] == str(forum.discussion)
    name, arguments = forum.calls[0]
    assert name == "create_discussion"
    assert arguments["p_user"] == str(forum.user.id)
    assert arguments["p_payload"]["tags"] == ["paleografia"]


def test_paused_collaborator_cannot_reply_or_mark_a_solution(forum):
    forum.user.app_metadata["workspace_contributions_paused"] = True
    route = f"/api/community/discussions/{forum.discussion}"
    assert forum.client.post(f"{route}/replies", json={"body": "Posso ajudar.", "request_id": str(uuid4())}).status_code == 403
    assert forum.client.put(f"{route}/solution", json={"reply_id": str(uuid4())}).status_code == 403
    assert not forum.calls


def test_moderation_checks_trusted_account_metadata(forum):
    forum.user.user_metadata["workspace_community_moderator"] = True
    route = f"/api/community/discussions/{forum.discussion}/moderation"
    payload = {"action": "close", "reason": "Conteúdo repetido"}
    assert forum.client.post(route, json=payload).status_code == 403
    assert not forum.calls

    forum.user.app_metadata["workspace_community_moderator"] = True
    assert forum.client.post(route, json=payload).status_code == 200
    name, arguments = forum.calls[0]
    assert name == "moderate"
    assert arguments["p_actor"] == str(forum.user.id)


def test_solution_passes_actor_and_permission_to_transaction(forum):
    reply = uuid4()
    route = f"/api/community/discussions/{forum.discussion}/solution"
    assert forum.client.put(route, json={"reply_id": str(reply)}).status_code == 200
    assert forum.calls == [("set_solution", {
        "p_discussion": forum.discussion, "p_reply": reply, "p_actor": str(forum.user.id), "p_moderator": False,
    })]
