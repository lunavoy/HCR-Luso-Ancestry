"""USR-01 (cadastro por convite) e USR-02 (desativar/reativar colaboradores)."""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from supabase_auth.errors import AuthApiError

from app.backend.app.api import admin, invites
from app.backend.app.core import auth
from app.backend.app.main import app

ADMIN = "7abfff56-534b-4800-b7e7-58f9245839b9"


class Table:
    """Fake mínimo do PostgREST: insert/select/update com filtros eq/is_/gt."""

    def __init__(self):
        self.rows: list[dict] = []

    def insert(self, row):
        saved = {"id": str(uuid4()), "created_at": datetime.now(timezone.utc).isoformat(),
                 "used_at": None, "used_by": None, "revoked_at": None, **row}
        self.rows.append(saved)
        return SimpleNamespace(execute=lambda: SimpleNamespace(data=[dict(saved)]))

    def update(self, values):
        return Query(self, values)

    def select(self, *_):
        return Query(self, None)


class Query:
    def __init__(self, table, values):
        self.table, self.values, self.checks = table, values, []

    def eq(self, field, value):
        self.checks.append(lambda r: r.get(field) == value); return self

    def is_(self, field, value):
        self.checks.append(lambda r: r.get(field) is None); return self

    def gt(self, field, value):
        self.checks.append(lambda r: r[field] > value); return self

    def order(self, *_, **__): return self
    def limit(self, *_): return self

    def execute(self):
        hits = [r for r in self.table.rows if all(c(r) for c in self.checks)]
        if self.values is not None:
            for r in hits:
                r.update(self.values)
        return SimpleNamespace(data=[dict(r) for r in hits])


@pytest.fixture
def env(monkeypatch):
    table = Table()
    created = Mock(side_effect=lambda data: SimpleNamespace(user=SimpleNamespace(id=str(uuid4()))))
    client = SimpleNamespace(table=lambda name: table, auth=SimpleNamespace(admin=SimpleNamespace(create_user=created)))
    monkeypatch.setattr(invites, "get_supabase_client", lambda: client)
    invites._ATTEMPTS.clear()
    get_user = Mock(return_value=SimpleNamespace(user=SimpleNamespace(
        id=ADMIN, app_metadata={"workspace_admin": True}, is_anonymous=False)))
    monkeypatch.setattr(auth, "get_supabase_client", lambda: SimpleNamespace(auth=SimpleNamespace(get_user=get_user)))
    return SimpleNamespace(table=table, create_user=created, get_user=get_user)


def issue(http, email="Pessoa@Exemplo.pt"):
    result = http.post("/api/admin/invites", headers={"Authorization": "Bearer a"}, json={"email": email, "days": 7})
    assert result.status_code == 201
    return result.json()


def register(http, code, email="pessoa@exemplo.pt", password="segredo-forte"):
    return http.post("/api/auth/register", json={"code": code, "email": email, "password": password, "displayName": " Ana  Maria "})


def test_invite_code_is_shown_once_and_only_its_hash_is_stored(env):
    with TestClient(app) as http:
        invite = issue(http)
    assert invite["email"] == "pessoa@exemplo.pt" and invite["status"] == "pending"
    assert invite["link"].endswith(f"/cadastro?convite={invite['code']}")
    stored = env.table.rows[0]
    assert invite["code"] not in str(stored) and stored["code_hash"] == invites._hash(invite["code"])
    assert stored["created_by"] == ADMIN


def test_registration_requires_matching_unused_invite(env):
    with TestClient(app) as http:
        invite = issue(http)
        assert register(http, "AAAA-BBBB-CCCC").status_code == 403
        assert register(http, invite["code"], email="outra@exemplo.pt").status_code == 403
        assert register(http, invite["code"].lower()).status_code == 201
        env.create_user.assert_called_once()
        data = env.create_user.call_args.args[0]
        assert data["email"] == "pessoa@exemplo.pt" and data["email_confirm"] is True
        assert data["user_metadata"] == {"display_name": "Ana Maria"}
        # Uso único.
        assert register(http, invite["code"]).status_code == 403
    assert env.table.rows[0]["used_at"] and env.table.rows[0]["used_by"]


def test_expired_or_revoked_invites_are_rejected(env):
    with TestClient(app) as http:
        expired, revoked = issue(http), issue(http, "b@exemplo.pt")
        env.table.rows[0]["expires_at"] = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
        assert http.post(f"/api/admin/invites/{revoked['id']}/revoke", headers={"Authorization": "Bearer a"}).status_code == 200
        assert register(http, expired["code"]).status_code == 403
        assert register(http, revoked["code"], email="b@exemplo.pt").status_code == 403
        statuses = {row["email"]: row["status"] for row in http.get("/api/admin/invites", headers={"Authorization": "Bearer a"}).json()}
    assert statuses == {"pessoa@exemplo.pt": "expired", "b@exemplo.pt": "revoked"}
    env.create_user.assert_not_called()


def test_failed_account_creation_releases_the_invite(env):
    env.create_user.side_effect = AuthApiError("User already registered", 422, None)
    with TestClient(app) as http:
        invite = issue(http)
        result = register(http, invite["code"])
    assert result.status_code == 409
    assert env.table.rows[0]["used_at"] is None


def test_only_admins_issue_invites_and_registration_is_throttled(env):
    env.get_user.return_value = SimpleNamespace(user=SimpleNamespace(id=ADMIN, app_metadata={}, is_anonymous=False))
    with TestClient(app) as http:
        assert http.post("/api/admin/invites", headers={"Authorization": "Bearer a"}, json={"email": "x@y.pt"}).status_code == 403
        codes = [register(http, f"WRONG-{i:04d}").status_code for i in range(invites.MAX_ATTEMPTS + 1)]
    assert codes[:-1] == [403] * invites.MAX_ATTEMPTS and codes[-1] == 429


def test_deactivation_bans_contributors_but_not_self_or_admins(env, monkeypatch):
    target = str(uuid4())
    accounts = {target: SimpleNamespace(id=target, email="c@x.pt", app_metadata={}, user_metadata={}, banned_until=None),
                ADMIN: SimpleNamespace(id=ADMIN, app_metadata={"workspace_admin": True}, user_metadata={}, banned_until=None)}

    def update(uid, data):
        until = None if data["ban_duration"] == "none" else datetime.now(timezone.utc) + timedelta(days=36500)
        accounts[uid].banned_until = until
        return SimpleNamespace(user=accounts[uid])

    auth_admin = SimpleNamespace(get_user_by_id=lambda uid: SimpleNamespace(user=accounts.get(uid)), update_user_by_id=Mock(side_effect=update))
    monkeypatch.setattr(admin, "get_supabase_client", lambda: SimpleNamespace(auth=SimpleNamespace(admin=auth_admin)))
    monkeypatch.setattr(admin, "change_counts", lambda ids: {})
    headers = {"Authorization": "Bearer a"}
    with TestClient(app) as http:
        off = http.patch(f"/api/admin/users/{target}/active", headers=headers, json={"active": False})
        assert off.status_code == 200 and off.json()["active"] is False
        auth_admin.update_user_by_id.assert_called_with(target, {"ban_duration": admin.DEACTIVATED})
        assert http.patch(f"/api/admin/users/{target}/active", headers=headers, json={"active": True}).json()["active"] is True
        assert http.patch(f"/api/admin/users/{ADMIN}/active", headers=headers, json={"active": False}).status_code == 409
