from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient
from supabase_auth.errors import AuthApiError

from app.backend.app.api import account, admin, stats
from app.backend.app.api import training
from app.backend.app.core import auth
from app.backend.app.main import app


@pytest.fixture
def auth_service(monkeypatch):
    get_user = Mock()
    supabase = SimpleNamespace(auth=SimpleNamespace(get_user=get_user))
    monkeypatch.setattr(auth, "get_supabase_client", lambda: supabase)
    return get_user


def test_workspace_rejects_missing_or_invalid_token(auth_service):
    with TestClient(app) as client:
        assert client.get("/api/workspace").status_code == 401
        auth_service.assert_not_called()
        auth_service.side_effect = AuthApiError("invalid", 401, None)
        result = client.get("/api/workspace", headers={"Authorization": "Bearer invalid"})
        assert result.status_code == 401
        assert result.headers["WWW-Authenticate"] == "Bearer"
        auth_service.assert_called_once_with("invalid")


def test_videira_cannot_query_segmentation_status(auth_service):
    auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
        app_metadata={}, is_anonymous=False,
    ))
    with TestClient(app) as client:
        response = client.get(
            "/api/pages/example/segment-status", headers={"Authorization": "Bearer token"},
        )
        assert response.status_code == 403


@pytest.mark.parametrize(('method','path'),[
    ('GET','/api/segmentation/documents/example'),
    ('GET','/api/segmentation/pages/example'),
    ('PUT','/api/segmentation/pages/example/items/example'),
    ('PUT','/api/segmentation/pages/example/confirm-all'),
    ('POST','/api/segmentation/documents/example/complete'),
])
def test_contributors_can_review_segmentation_including_batch_confirmation(auth_service,method,path):
    auth_service.return_value=SimpleNamespace(user=SimpleNamespace(app_metadata={},is_anonymous=False))
    with TestClient(app) as client:
        # Invalid UUIDs reach validation only after authorization has succeeded.
        assert client.request(method,path,headers={'Authorization':'Bearer token'},json={}).status_code==422


@pytest.mark.parametrize(("app_metadata", "is_anonymous", "expected"), [
    ({}, True, 401),
    ({}, False, 403),
    ({"workspace_editor": True}, False, 403),
    ({"workspace_admin": True}, False, 422),
])
def test_only_admins_can_create_documents(auth_service, app_metadata, is_anonymous, expected):
    auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
        app_metadata=app_metadata,
        is_anonymous=is_anonymous,
        user_metadata={"workspace_editor": True},
    ))
    with TestClient(app) as client:
        # An incomplete document body reaches validation only for administrators.
        result = client.post("/api/documents", json={}, headers={"Authorization": "Bearer token"})
        assert result.status_code == expected


def test_auth_config_does_not_expose_secret(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_secret_example")
    with TestClient(app) as client:
        assert client.get("/api/auth/config").status_code == 503
        monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_example")
        assert client.get("/api/auth/config").json() == {
            "url": "https://example.supabase.co",
            "publishableKey": "sb_publishable_example",
        }


def test_training_interest_is_public_to_submit_and_private_to_read(monkeypatch, auth_service):
    from app.backend.app.api import training_interest
    from tests.test_persistence_optimization import Database
    db = Database()
    monkeypatch.setattr(training_interest, "_client", lambda: db)
    entry = {"name": "Pessoa de teste", "email": "TESTE@example.com", "experience": "Genealogia", "consent": "true"}
    path = "/api/admin/training-interest"
    token = {"Authorization": "Bearer token"}
    with TestClient(app) as client:
        assert client.get("/site/").status_code == 200
        # WEB-05: sem consentimento explícito, a candidatura é recusada.
        assert client.post("/api/training-interest", json={k: v for k, v in entry.items() if k != "consent"}).status_code == 422
        assert client.post("/api/training-interest", json={**entry, "consent": "false"}).status_code == 422
        assert client.post("/api/training-interest", json={**entry, "email": "inválido"}).status_code == 422
        assert client.post("/api/training-interest", json=entry).status_code == 204
        assert client.post("/api/training-interest", json={**entry, "name": "Outra pessoa"}).status_code == 204
        assert client.get(path).status_code == 401
        for metadata in ({}, {"workspace_editor": True}):
            auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
                app_metadata=metadata, is_anonymous=False,
            ))
            assert client.get(path, headers=token).status_code == 403
        auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
            app_metadata={"workspace_admin": True}, is_anonymous=False,
        ))
        result = client.get(path, headers=token)
        assert result.status_code == 200
        assert result.headers["Cache-Control"] == "no-store"
        (saved,) = result.json()["entries"]
        assert saved["email"] == "teste@example.com"
        assert saved["name"] == entry["name"]
        assert saved["experience"] == entry["experience"]


@pytest.mark.parametrize(("metadata", "status"), [({}, 403), ({"workspace_editor": True}, 403), ({"workspace_admin": True}, 200)])
def test_only_admin_can_list_accounts(monkeypatch, auth_service, metadata, status):
    user = SimpleNamespace(
        id="7abfff56-534b-4800-b7e7-58f9245839b9", email="user@example.com",
        app_metadata=metadata, user_metadata={"workspace_admin": True}, is_anonymous=False,
    )
    auth_service.return_value = SimpleNamespace(user=user)
    list_users = Mock(return_value=[user])
    monkeypatch.setattr(admin, "change_counts", lambda user_ids: {user_id: 3 for user_id in user_ids})
    monkeypatch.setattr(admin, "get_supabase_client", lambda: SimpleNamespace(
        auth=SimpleNamespace(admin=SimpleNamespace(list_users=list_users)),
    ))
    with TestClient(app) as client:
        response = client.get("/api/admin/users", headers={"Authorization": "Bearer token"})
        assert response.status_code == status
        if status == 200:
            assert response.json()["users"][0]["role"] == "admin"
            assert response.json()["users"][0]["level"] == "videira"
            assert response.json()["users"][0]["changeCount"] == 3
            list_users.assert_called_once_with(page=1, per_page=50)
        else:
            list_users.assert_not_called()


@pytest.mark.parametrize(("target_metadata", "status"), [({}, 200), ({"workspace_admin": True}, 200)])
def test_admin_sets_level(monkeypatch, auth_service, target_metadata, status):
    auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
        app_metadata={"workspace_admin": True}, is_anonymous=False,
    ))
    target = SimpleNamespace(
        id="7abfff56-534b-4800-b7e7-58f9245839b9", email="user@example.com",
        app_metadata=target_metadata,
    )
    monkeypatch.setattr(admin, "change_counts", lambda user_ids: {user_id: 3 for user_id in user_ids})
    auth_admin = SimpleNamespace(
        get_user_by_id=Mock(return_value=SimpleNamespace(user=target)),
        update_user_by_id=Mock(return_value=SimpleNamespace(user=SimpleNamespace(
            id=target.id, email=target.email, app_metadata={**target_metadata, "workspace_level": "cacho"},
        ))),
    )
    monkeypatch.setattr(admin, "get_supabase_client", lambda: SimpleNamespace(
        auth=SimpleNamespace(admin=auth_admin),
    ))
    with TestClient(app) as client:
        path = f"/api/admin/users/{target.id}/level"
        headers = {"Authorization": "Bearer token"}
        assert client.patch(path, headers=headers, json={"level": "cacho", "workspace_admin": True}).status_code == 422
        response = client.patch(path, headers=headers, json={"level": "cacho"})
        assert response.status_code == status
        if status == 200:
            assert response.json()["level"] == "cacho"
            auth_admin.update_user_by_id.assert_called_once_with(target.id, {
                "app_metadata": {"workspace_level": "cacho"},
            })
        else:
            auth_admin.update_user_by_id.assert_not_called()

def test_videira_can_save_annotations_but_cannot_import_or_open_other_areas(auth_service):
    auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
        app_metadata={}, is_anonymous=False,
    ))
    headers = {"Authorization": "Bearer token"}
    with TestClient(app) as client:
        assert client.put("/api/pages/example/annotations", json={}, headers=headers).status_code == 422
        assert client.post("/api/pages/import", headers=headers).status_code == 403
        assert client.get("/api/records/example", headers=headers).status_code == 422
        for path in ("/api/persons", "/api/collections"):
            assert client.get(path, headers=headers).status_code == 403


@pytest.mark.parametrize(("level", "import_status", "validation_status"), [
    ("videira", 403, 403),
    ("cacho", 422, 403),
    ("vinho", 422, 422),
])
def test_levels_enforce_import_and_validation_on_the_api(auth_service, level, import_status, validation_status):
    auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
        app_metadata={"workspace_level": level}, is_anonymous=False,
        user_metadata={"workspace_level": "vinho", "workspace_admin": True},
    ))
    headers = {"Authorization": "Bearer token"}
    with TestClient(app) as client:
        assert client.post("/api/imports/confirm", json={}, headers=headers).status_code == import_status
        assert client.put("/api/records/example/mentions", json={"mentions": None}, headers=headers).status_code == validation_status
        assert client.get("/api/admin/users", headers=headers).status_code == 403


def test_tutorial_completion_is_per_account_and_idempotent(auth_service, monkeypatch):
    first = "7abfff56-534b-4800-b7e7-58f9245839b9"
    second = "8abfff56-534b-4800-b7e7-58f9245839b9"
    auth_service.side_effect = lambda token: SimpleNamespace(user=SimpleNamespace(
        id=token, app_metadata={}, is_anonymous=False,
    ))
    saved = set()
    table = Mock()
    table.select.return_value = table
    table.eq.side_effect = lambda field, uid: SimpleNamespace(
        execute=lambda: SimpleNamespace(data=[{"user_id": uid}] if uid in saved else []),
    )
    table.upsert.side_effect = lambda data, **options: SimpleNamespace(
        execute=lambda: saved.add(data["user_id"]),
    )
    from postgrest.exceptions import APIError

    def profiles_missing(*_args, **_kw):
        raise APIError({"code": "PGRST205", "message": "missing"})
    profiles = SimpleNamespace(select=lambda *a: SimpleNamespace(eq=lambda *a: SimpleNamespace(limit=lambda n: SimpleNamespace(execute=profiles_missing))))
    monkeypatch.setattr(account, "get_supabase_client", lambda: SimpleNamespace(
        table=lambda name: profiles if name == "workspace_profiles" else table))
    first_headers = {"Authorization": f"Bearer {first}"}
    second_headers = {"Authorization": f"Bearer {second}"}
    with TestClient(app) as client:
        assert client.get("/api/account").status_code == 401
        assert client.get("/api/account", headers=first_headers).json() == {
            "level": "videira", "admin": False, "tutorialCompleted": False,
            "contributionsPaused": False, "bookId": None,
            "nameDisplay": "historical",
            # Sem a migração 051, o cabeçalho usa o nome do cadastro.
            "displayName": "Colaborador(a)", "avatarUrl": None,
        }
        assert client.put("/api/account/tutorial", headers=first_headers).status_code == 204
        assert client.put("/api/account/tutorial", headers=first_headers).status_code == 204
        assert client.get("/api/account", headers=first_headers).json()["tutorialCompleted"] is True
        assert client.get("/api/account", headers=second_headers).json()["tutorialCompleted"] is False
        assert saved == {first}


@pytest.mark.parametrize(("metadata", "expected"), [
    ({"workspace_level": "vinho"}, 403),
    ({"workspace_admin": True}, 403),
    ({"workspace_admin": True, "workspace_level": "vinho"}, 204),
])
def test_only_vinho_admin_can_review_and_actor_comes_from_session(auth_service, monkeypatch, metadata, expected):
    reviewer = "7abfff56-534b-4800-b7e7-58f9245839b9"
    contributor = "8abfff56-534b-4800-b7e7-58f9245839b9"
    line = "9abfff56-534b-4800-b7e7-58f9245839b9"
    auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
        id=reviewer, app_metadata=metadata, is_anonymous=False,
    ))
    rpc = Mock()
    monkeypatch.setattr(admin, "get_supabase_client", lambda: SimpleNamespace(rpc=rpc))
    with TestClient(app) as client:
        response = client.put(
            f"/api/admin/users/{contributor}/changes/12/lines/{line}/review",
            json={"text": " José "}, headers={"Authorization": "Bearer token"},
        )
    assert response.status_code == expected
    if expected == 204:
        rpc.assert_called_once_with("review_workspace_line", {
            "p_contributor": contributor, "p_reviewer": reviewer, "p_change": 12, "p_line": line, "p_text": "José",
        })
    else:
        rpc.assert_not_called()


def test_paused_contributor_cannot_save_document_changes(auth_service):
    auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
        app_metadata={"workspace_contributions_paused": True}, is_anonymous=False,
    ))
    with TestClient(app) as client:
        result = client.put("/api/pages/example/annotations", json=[], headers={"Authorization": "Bearer token"})
        assert result.status_code == 403
        assert result.json()["detail"] == "Suas contribuições estão pausadas pela administração."


def test_videira_stats_show_only_own_user_breakdown(auth_service, monkeypatch):
    auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
        id="own", app_metadata={}, is_anonymous=False,
    ))
    aggregate = {"consensus": {"users": [{"user_id": "own"}, {"user_id": "other"}]}}
    monkeypatch.setattr(stats, "_cache", None)
    monkeypatch.setattr(stats, "_cache_at", 0.0)
    monkeypatch.setattr(stats, "_collect", lambda: aggregate)
    with TestClient(app) as client:
        result = client.get("/api/stats/dashboard", headers={"Authorization": "Bearer token"})
        assert result.status_code == 200
        assert result.json()["consensus"]["users"] == [{"user_id": "own"}]
        assert len(aggregate["consensus"]["users"]) == 2


@pytest.mark.parametrize("level", ["videira", "cacho", "vinho"])
def test_every_authenticated_level_can_access_training_flow(auth_service, monkeypatch, level):
    auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
        id="7abfff56-534b-4800-b7e7-58f9245839b9",
        app_metadata={"workspace_level": level},
        is_anonymous=False,
    ))
    monkeypatch.setattr(training, "_active_reservation", lambda _client: None)
    monkeypatch.setattr(training, "get_supabase_client", lambda: object())
    with TestClient(app) as client:
        response = client.get("/api/training/reservation", headers={"Authorization": "Bearer token"})
        assert response.status_code == 200
        assert response.json() is None


def test_participating_book_is_validated_and_stored_in_server_metadata(auth_service, monkeypatch):
    user = "7abfff56-534b-4800-b7e7-58f9245839b9"
    book = "9abfff56-534b-4800-b7e7-58f9245839b9"
    auth_service.return_value = SimpleNamespace(user=SimpleNamespace(
        id=user, app_metadata={"workspace_book_id": book}, is_anonymous=False,
    ))
    pages = {book: [{"id": "p"}]}
    query = Mock()
    query.select.return_value = query
    query.eq.side_effect = lambda field, value: SimpleNamespace(
        limit=lambda n: SimpleNamespace(execute=lambda: SimpleNamespace(data=pages.get(value, []))))
    admin = Mock()
    client = SimpleNamespace(table=lambda name: query, auth=SimpleNamespace(admin=admin))
    monkeypatch.setattr(account, "get_supabase_client", lambda: client)
    headers = {"Authorization": f"Bearer {user}"}
    with TestClient(app) as http:
        assert http.put("/api/account/book", headers=headers, json={"documentId": book}).json() == {"bookId": book}
        admin.update_user_by_id.assert_called_with(user, {"app_metadata": {"workspace_book_id": book}})
        missing = "1abfff56-534b-4800-b7e7-58f9245839b9"
        assert http.put("/api/account/book", headers=headers, json={"documentId": missing}).status_code == 404
        assert http.put("/api/account/book", headers=headers, json={"documentId": None}).json() == {"bookId": None}
        assert http.put("/api/account/book", headers=headers, json={"documentId": book, "x": 1}).status_code == 422
