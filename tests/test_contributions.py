from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.backend.app.api import contributions, pages
from app.backend.app.core.auth import current_user
from app.backend.app.main import app

USER = "55555555-5555-5555-5555-555555555555"
OTHER = "66666666-6666-6666-6666-666666666666"
PAGE = "11111111-1111-1111-1111-111111111111"
BOOK = "77777777-7777-7777-7777-777777777777"


class Query:
    def __init__(self,client,table):
        self.client,self.name=client,table
        self.filters=[]
        self.bounds=None
        self.payload=None
    def select(self,*args,**kwargs): return self
    def eq(self,key,value): self.filters.append((key,value));return self
    def order(self,*args,**kwargs): return self
    def range(self,start,end): self.bounds=(start,end);return self
    def limit(self,count): return self
    def upsert(self,payload,**kwargs): self.payload=payload;return self
    def execute(self):
        self.client.calls.append(self)
        if self.name=="contribution_visits" and self.client.missing:
            error=RuntimeError("missing")
            error.code="42P01"
            raise error
        if self.payload:
            return SimpleNamespace(data=[self.payload])
        rows=self.client.rows.get(self.name,[])
        for key,value in self.filters: rows=[r for r in rows if r.get(key)==value]
        if self.bounds: rows=rows[self.bounds[0]:self.bounds[1]+1]
        return SimpleNamespace(data=rows)


@pytest.fixture
def database(monkeypatch):
    client=SimpleNamespace(rows={},calls=[],missing=False)
    client.table=lambda name:Query(client,name)
    monkeypatch.setattr(contributions,"get_supabase_client",lambda:client)
    return client


@pytest.fixture
def session(database,monkeypatch):
    app.dependency_overrides[current_user]=lambda:SimpleNamespace(id=USER,app_metadata={})
    monkeypatch.setattr(contributions,"pages_summary",lambda:[])
    try:
        with TestClient(app) as client: yield client
    finally: app.dependency_overrides.pop(current_user,None)


def test_counts_only_current_verified_human_versions_once(database,monkeypatch):
    database.rows["line_validation_events"]=[
        {"id":i,"user_id":USER,"line_id":line,"page_id":PAGE,"transcription_id":version,"decision":decision}
        for i,(line,version,decision) in enumerate([
            ("one","current","confirmed"),("one","current","confirmed"),
            ("old","old","confirmed"),("pending","waiting","confirmed"),
            ("pending","waiting","ambiguity_marked"),("ai","ai","confirmed"),
        ])
    ]+[dict(id=99,user_id=OTHER,line_id="foreign",page_id=PAGE,transcription_id="current",decision="confirmed")]
    versions=[
        {"id":"current","is_current":True,"is_verified":True,"source":"human"},
        {"id":"old","is_current":False,"is_verified":True,"source":"human"},
        {"id":"waiting","is_current":True,"is_verified":False,"source":"human"},
        {"id":"ai","is_current":True,"is_verified":True,"source":"htr"},
    ]
    monkeypatch.setattr(contributions,"_select_in",lambda *args:versions)
    assert contributions.personal_stats(USER)==dict(confirmedLines=1,awaitingSecondReading=1,doubtsMarked=1,pagesContributed=1,geometriesAdjusted=0,wordsWorked=0)


def test_event_pagination_does_not_inflate_credit(database,monkeypatch):
    database.rows["line_validation_events"]=[dict(id=i,user_id=USER,line_id="line",page_id=PAGE,transcription_id="current",decision="confirmed") for i in range(1001)]
    monkeypatch.setattr(contributions,"_select_in",lambda *args:[dict(id="current",is_current=True,is_verified=True,source="human")])
    assert contributions.personal_stats(USER)["confirmedLines"]==1
    assert len([c for c in database.calls if c.name=='line_validation_events'])==2


def test_personal_history_is_scoped_to_authenticated_account(database,session):
    row=dict(page_id=PAGE,document_id=BOOK,stage="lines",editor_tab="transcription",annotation_id=None,opened_at="2026-11-24T10:00:00Z")
    database.rows["contribution_visits"]=[dict(row,user_id=USER),dict(row,user_id=OTHER)]
    response=session.get("/api/contributions")
    assert response.status_code==200
    assert len(response.json()["visits"])==1
    assert response.headers["cache-control"]=="no-store"
    assert ("user_id",USER) in database.calls[0].filters


def test_visit_rejects_user_override_and_wrong_document(database,session):
    database.rows["images"]=[dict(id=PAGE,document_id=BOOK)]
    payload=dict(pageId=PAGE,documentId=BOOK,stage="lines",tab="transcription",openedAt="2026-11-24T10:00:00Z")
    assert session.put("/api/contributions/visits",json=dict(payload,userId=OTHER)).status_code==422
    assert session.put("/api/contributions/visits",json=dict(payload,documentId=OTHER)).status_code==422
    assert session.put("/api/contributions/visits",json=payload).status_code==200
    assert database.calls[-1].payload["user_id"]==USER


def test_missing_migration_keeps_summary_available_but_never_claims_sync(database,session):
    database.missing=True
    result=session.get("/api/contributions")
    assert result.status_code==200
    assert result.json()["historyAvailable"] is False
    database.rows["images"]=[dict(id=PAGE,document_id=BOOK)]
    assert session.put("/api/contributions/visits",json=dict(pageId=PAGE,documentId=BOOK,stage="lines",tab="transcription",openedAt="2026-11-24T10:00:00Z")).status_code==503


def test_failed_aggregate_is_not_presented_as_zero(database,session,monkeypatch):
    monkeypatch.setattr(contributions,"personal_stats",Mock(side_effect=RuntimeError("database down")))
    assert session.get("/api/contributions").status_code==503


def test_annotation_version_is_stable_and_stale_save_never_writes(monkeypatch):
    rows=[{"id":"b","text":"dois"},{"id":"a","text":"um"}]
    assert pages.annotation_version(rows)==pages.annotation_version(list(reversed(rows)))
    monkeypatch.setattr(pages,"_client",lambda:Mock())
    monkeypatch.setattr(pages,"_load_annotation_snapshot",lambda *args:{'loaded':True})
    monkeypatch.setattr(pages,"_annotations_from_snapshot",lambda *args:rows)
    replace=Mock()
    monkeypatch.setattr(pages,"replace_annotations",replace)
    with pytest.raises(HTTPException) as error:
        pages._save_annotations(PAGE,[],SimpleNamespace(id=USER),'"outdated"')
    assert error.value.status_code==412
    replace.assert_not_called()
