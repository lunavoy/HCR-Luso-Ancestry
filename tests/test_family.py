from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException, Response
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.backend.app.api import family


def test_gedcom_profile_creation_requires_admin_and_retries_without_duplicates(monkeypatch):
    stored = {}

    class Table:
        def upsert(self, rows, **kwargs):
            for row in rows:
                stored.setdefault(row["code"], row)
            return SimpleNamespace(execute=lambda: None)

        def select(self, columns):
            return self

        def eq(self, key, actor):
            self.actor = actor
            return self

        def in_(self, key, codes):
            self.codes = codes
            return self

        def execute(self):
            return SimpleNamespace(data=[
                stored[code] for code in self.codes if stored[code]["owner_id"] == self.actor
            ])

    app = FastAPI()
    app.include_router(family.router)
    user = SimpleNamespace(id="actor", app_metadata={})
    app.dependency_overrides[family.current_user] = lambda: user
    monkeypatch.setattr(family, "get_supabase_client", lambda: SimpleNamespace(table=lambda _: Table()))
    client = TestClient(app)
    payload = {
        "batch": "a9ca6e97-7ed1-4f91-89be-12a51fa73812",
        "people": [
            {"key": "@I1@", "name_title": "D.", "given_names": "Maria",
             "surnames": "Silva, Carreiro", "name_suffix": None},
            {"key": "@I2@", "name_title": None, "given_names": None,
             "surnames": None, "name_suffix": None, "born": None, "birthplace": None},
            {"key": "@I3@", "name_title": None, "given_names": "",
             "surnames": None, "name_suffix": None},
        ],
    }
    path = "/api/family/gedcom/people"
    assert client.post(path, json=payload).status_code == 403
    assert not stored
    user.app_metadata["workspace_admin"] = True
    first = client.post(path, json=payload)
    second = client.post(path, json=payload)
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert first.json()["rejected"][0]["index"] == 2
    assert set(first.json()["saved"]) == {"@I1@", "@I2@"}
    assert {row["name"] for row in stored.values()} == {"D. Maria Silva, Carreiro", None}
    unnamed = stored[first.json()["saved"]["@I2@"]]
    assert unnamed["given_names"] is unnamed["born"] is unnamed["birthplace"] is None
    assert all(row["owner_id"] == user.id for row in stored.values())


@pytest.mark.parametrize("fields", [
    {"born": "2001-02-29"}, {"born": "2009", "died": "2008", "deceased": True},
    {"died": "2008"}, {"birthplace": "Lisboa"}, {"born": "0000"},
])
def test_invalid_person(fields):
    with pytest.raises(ValidationError):
        family.Person(name="José", **fields)


def test_relationship_privacy(monkeypatch):
    def node(code, mother=None, father=None, root=False, sex="", consent=None):
        return dict(code=code, mother=mother, father=father, root=root, sex=sex,
                    consent=consent, deceased=code=="JOSE0001")
    jose = node("JOSE0001", sex="masculino")
    a = [node("ROOT0001", father="JOSE0001", root=True), jose]
    b = [node("ROOT0002", mother="LUCIANA1", root=True, sex="feminino", consent=[]),
         node("LUCIANA1", father="JOSE0001"), jose]
    monkeypatch.setattr(family, "graph", lambda actor: a if actor=="a" else b)

    class Query:
        def __getattr__(self, key):
            return lambda *args: self

        def execute(self):
            return SimpleNamespace(data=[{"owner_id":"b"}])

    monkeypatch.setattr(family, "get_supabase_client", Query)
    user = SimpleNamespace(id="a")
    assert family.relationship("JOSE0001", user, Response()) == "Pai"
    with pytest.raises(HTTPException):
        family.relationship("ROOT0002", user, Response())
    b[0]["consent"] = ["ROOT0001"]
    assert family.relationship("ROOT0002", user, Response()) == "Sobrinha"
    with pytest.raises(HTTPException):
        family.relationship("LUCIANA1", user, Response())

def test_private_profile_lifecycle(monkeypatch):
    rows = []

    class Table:
        def __init__(self):
            self.filters = {}
            self.values = {}

        def table(self, name):
            assert name == "family_people"
            return self

        def select(self, columns):
            return self

        def eq(self, key, value):
            self.filters[key] = value
            return self

        def update(self, values):
            self.values = values
            return self

        def execute(self):
            found = [r for r in rows if all(r[k] == v for k, v in self.filters.items())]
            for r in found:
                r.update(self.values)
            return SimpleNamespace(data=found)

    def reserve(actor, person, links):
        assert person == {"root": True, "name": ""}
        rows.append(dict(person, owner_id=actor, code="TEST0001", deceased=False))
        return "TEST0001"

    monkeypatch.setattr(family, "get_supabase_client", Table)
    monkeypatch.setattr(family, "save", reserve)
    user = SimpleNamespace(id="a")
    assert family.identity(user) == family.identity(user) == {"code": "TEST0001"}
    assert len(rows) == 1
    profile = family.Person(name="Ana Silva", born="1990")
    with pytest.raises(HTTPException):
        family.update_self(profile, SimpleNamespace(id="b"))
    with pytest.raises(HTTPException):
        family.update_self(family.Person(name="Ana Silva", deceased=True), user)
    assert rows[0]["name"] == ""
    assert family.update_self(profile, user) == family.identity(user)
    assert rows[0]["name"] == "Ana Silva" and not rows[0]["deceased"]


def test_private_edges_and_marriages():
    from app.backend.app.api.personal_links import validate_links, PersonalLink
    validate_links({("a","b","mother"),("b","c","father"),("c","d","marriage")})
    assert PersonalLink(subject="BBBBBBBB",relative="AAAAAAAA",role="marriage").normalized()==("AAAAAAAA","BBBBBBBB","marriage")
    for edges in [
        {("a","b","mother"),("b","a","father")},
        {("a","b","father"),("a","c","father")},
        {("a","b","mother"),("a","b","father")},
        {("a","b","identity"),("b","a","father")},
    ]:
        with pytest.raises(HTTPException):
            validate_links(edges)


def test_trace_is_private_and_omits_query():
    from app.backend.app.core.table_trace import TableTrace, trace, observe_rest
    import httpx
    current = TableTrace()
    token=trace.set(current)
    try:
        req=httpx.Request("GET","https://example.org/rest/v1/persons?name=private")
        observe_rest(httpx.Response(200,request=req))
        assert not current.names
        current.admin=True
        observe_rest(httpx.Response(404,request=req))
        assert not current.names
        observe_rest(httpx.Response(200,request=req))
        assert current.names=={"persons"}
    finally:
        trace.reset(token)
