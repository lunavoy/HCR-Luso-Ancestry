"""Perfil do colaborador: privacidade, foto 500 × 500 e contribuintes por livro."""
import base64
import io
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from postgrest.exceptions import APIError

from app.backend.app.api import profiles, workspace
from app.backend.app.core import auth
from app.backend.app.main import app

ME = "7abfff56-534b-4800-b7e7-58f9245839b9"
OTHER = "8abfff56-534b-4800-b7e7-58f9245839b9"
BOOK = "9abfff56-534b-4800-b7e7-58f9245839b9"


class Query:
    def __init__(self, store, table, values=None, insert=None):
        self.store, self.table, self.values, self.insert_row, self.filters = store, table, values, insert, []

    def select(self, *_args, **_kw): return self
    def limit(self, *_): return self

    def eq(self, field, value):
        self.filters.append((field, value)); return self

    def update(self, values):
        return Query(self.store, self.table, values=values)

    def insert(self, row):
        return Query(self.store, self.table, insert=row)

    def execute(self):
        rows = self.store.setdefault(self.table, [])
        if self.insert_row is not None:
            if any(r["handle"] == self.insert_row["handle"] for r in rows):
                raise APIError({"code": "23505", "message": "duplicate"})
            row = {"bio": "", "location": "", "avatar_webp": None, "avatar_updated_at": None,
                   "notify_progress": True, **self.insert_row}
            rows.append(row)
            return SimpleNamespace(data=[dict(row)])
        hits = [r for r in rows if all(str(r.get(f)) == str(v) for f, v in self.filters)]
        if self.values is not None:
            if "handle" in self.values and any(r["handle"] == self.values["handle"] and r not in hits for r in rows):
                raise APIError({"code": "23505", "message": "duplicate"})
            for r in hits:
                r.update(self.values)
        return SimpleNamespace(data=[dict(r) for r in hits])


@pytest.fixture
def env(monkeypatch):
    store = {"images": [{"id": "p1", "document_id": BOOK}, {"id": "p2", "document_id": BOOK}]}
    accounts = {
        ME: SimpleNamespace(id=ME, email="eu@exemplo.pt", app_metadata={}, user_metadata={"display_name": "Ana Teste"},
                            is_anonymous=False, created_at="2026-12-01T10:00:00+00:00"),
        OTHER: SimpleNamespace(id=OTHER, email="segredo@exemplo.pt", app_metadata={"workspace_level": "vinho"},
                               user_metadata={"display_name": "Bruno"}, is_anonymous=False, created_at=None),
    }
    admin = SimpleNamespace(get_user_by_id=lambda uid: SimpleNamespace(user=accounts.get(uid)), update_user_by_id=Mock())
    client = SimpleNamespace(table=lambda name: Query(store, name.removesuffix("_expanded")), auth=SimpleNamespace(admin=admin))
    monkeypatch.setattr(profiles, "get_supabase_client", lambda: client)
    monkeypatch.setattr(workspace, "get_supabase_client", lambda: client)
    monkeypatch.setattr(profiles, "personal_stats", lambda uid: {"confirmedLines": 40})
    changes = [{"id": 1, "user_id": OTHER, "page_id": "p1"}, {"id": 2, "user_id": OTHER, "page_id": "p2"},
               {"id": 3, "user_id": ME, "page_id": "p1"}]

    def select_in(table, column, ids, *a, **k):
        if table == "workspace_changes":
            return [r for r in changes if r["page_id"] in ids]
        if table == "line_validation_events":
            return [{"id": 9, "user_id": OTHER, "page_id": "p2"}]
        return [r for r in store.get(table.removesuffix("_expanded"), []) if r.get(column) in ids]
    monkeypatch.setattr(profiles, "_select_in", select_in)
    profiles._ROLE_CACHE.clear()
    current = {"id": ME}
    monkeypatch.setattr(auth, "get_supabase_client", lambda: SimpleNamespace(auth=SimpleNamespace(
        get_user=lambda token: SimpleNamespace(user=accounts[current["id"]]))))
    return SimpleNamespace(store=store, accounts=accounts, admin=admin, current=current)


H = {"Authorization": "Bearer t"}


def image_bytes(size, fmt="JPEG", exif=False):
    image = Image.new("RGB", size, (200, 30, 30))
    out = io.BytesIO()
    kwargs = {}
    if exif:
        data = Image.Exif(); data[0x010F] = "Camera secreta"; kwargs["exif"] = data
    image.save(out, fmt, **kwargs)
    return out.getvalue()


def test_own_profile_shows_private_fields_and_handle_never_comes_from_email(env):
    with TestClient(app) as http:
        assert http.get("/api/profile").status_code == 401
        me = http.get("/api/profile", headers=H).json()
    assert me["email"] == "eu@exemplo.pt" and me["displayName"] == "Ana Teste"
    assert me["handle"] == "ana.teste" and "eu" not in me["handle"].split(".")
    assert me["progress"] == {"current": {"id": "videira", "name": "Videira"}, "next": None,
                              "confirmedLines": 40, "target": None, "remaining": 0}
    assert me["role"] == "Colaborador(a) · Videira"


def test_update_validates_handle_and_rejects_duplicates(env):
    with TestClient(app) as http:
        http.get("/api/profile", headers=H)
        env.current["id"] = OTHER
        http.get("/api/profile", headers=H)  # Bruno ocupa «bruno»
        env.current["id"] = ME
        assert http.patch("/api/profile", headers=H, json={"handle": "Ab"}).status_code == 422
        assert http.patch("/api/profile", headers=H, json={"handle": "bruno"}).status_code == 409
        saved = http.patch("/api/profile", headers=H, json={"handle": "@Ana_T", "bio": " Genealogista ", "location": "Porto", "displayName": " Ana  T "}).json()
    assert saved["handle"] == "ana_t" and saved["bio"] == "Genealogista" and saved["location"] == "Porto"
    assert saved["displayName"] == "Ana T"
    env.admin.update_user_by_id.assert_called_with(ME, {"user_metadata": {"display_name": "Ana T"}})


def test_avatar_is_center_cropped_to_500_webp_without_metadata(env):
    with TestClient(app) as http:
        assert http.put("/api/profile/avatar", headers=H, content=b"not an image").status_code == 415
        result = http.put("/api/profile/avatar", headers=H, content=image_bytes((1200, 800), exif=True))
        assert result.status_code == 200 and result.json()["avatarUrl"].startswith(f"/api/profiles/{ME}/avatar?v=")
        assert http.get(f"/api/profiles/{ME}/avatar").status_code == 401
        served = http.get(f"/api/profiles/{ME}/avatar", headers=H)
    assert served.headers["content-type"] == "image/webp"
    with Image.open(io.BytesIO(served.content)) as image:
        assert image.size == (500, 500) and image.format == "WEBP"
        assert not image.getexif()
    stored = base64.b64decode(env.store["workspace_profiles"][0]["avatar_webp"])
    assert b"Camera secreta" not in stored


def test_book_contributors_expose_only_the_public_card(env):
    with TestClient(app) as http:
        env.current["id"] = OTHER
        http.patch("/api/profile", headers=H, json={"location": "Lisboa", "bio": "Paleógrafo"})
        env.current["id"] = ME
        cards = http.get(f"/api/profiles/books/{BOOK}/contributors", headers=H).json()
    assert [c["userId"] for c in cards] == [OTHER, ME]
    bruno = cards[0]
    assert bruno == {"userId": OTHER, "displayName": "Bruno", "handle": "bruno", "avatarUrl": None,
                     "role": "Colaborador(a) · Vinho", "contributions": 3, "isYou": False, "profileVisible": True}
    # Nenhum dado privado de outra conta atravessa a API.
    payload = str(cards)
    assert "segredo@exemplo.pt" not in payload and "Lisboa" not in payload and "notify" not in payload
    assert cards[1]["isYou"] is True and cards[1]["contributions"] == 1


def test_private_profile_hides_avatar_and_work_totals_without_losing_attribution(env):
    with TestClient(app) as http:
        env.current["id"] = OTHER
        assert http.put("/api/profile/avatar", headers=H, content=image_bytes((20, 20))).status_code == 200
        env.store["workspace_profiles"][0]["researcher_visibility"] = "private"
        assert http.get(f"/api/profiles/{OTHER}/avatar", headers=H).status_code == 200
        env.current["id"] = ME
        assert http.get(f"/api/profiles/{OTHER}/avatar", headers=H).status_code == 404
        cards = http.get(f"/api/profiles/books/{BOOK}/contributors", headers=H).json()
    author = next(card for card in cards if card["userId"] == OTHER)
    assert author["displayName"] == "Bruno"
    assert author["handle"] is author["avatarUrl"] is author["contributions"] is None
    assert author["profileVisible"] is False
