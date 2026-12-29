"""Regression for region deletion with legacy verified lines and FK cascades."""
from copy import deepcopy
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.backend.app.api import pages
LIST_ANNOTATIONS = pages.list_annotations


POLYGON = [[0, 0], [100, 0], [100, 50], [0, 50]]
BASELINE = [[0, 40], [100, 40]]


class Database:
    def __init__(self):
        self.rows = {
            "regions": [dict(id="root", capture_id="capture", region_type="unclassified",
                             polygon=POLYGON, origin="human", parent_id=None)],
            "lines": [dict(id="line", region_id="root", polygon=POLYGON, baseline=BASELINE,
                           original_polygon=POLYGON, original_baseline=BASELINE,
                           line_type="DefaultLine", reading_order=1, origin="human",
                           is_verified=True, is_ambiguous=False, verified_at="old")],
            "words": [dict(id="word", line_id="line", polygon=POLYGON, seq=1,
                           text="Texto", origin="human", token_kind="word", is_verified=False)],
            "line_transcriptions": [dict(id="version", line_id="line", text="Texto",
                                         source="human", is_current=True, is_verified=True)],
        }
        self.writes = []

    def table(self, name):
        return Query(self, name)

    def remove(self, name, ids):
        # Model the production cascades: deleting a parent region would erase
        # its subregions and their transcription data unless detached first.
        if name == "regions":
            self.remove("regions", {r["id"] for r in self.rows[name] if r.get("parent_id") in ids}) if ids else None
            self.remove("lines", {r["id"] for r in self.rows["lines"] if r.get("region_id") in ids})
        if name == "lines":
            for child, key in (("words", "line_id"), ("line_transcriptions", "line_id")):
                self.remove(child, {r["id"] for r in self.rows.get(child, []) if r.get(key) in ids})
        self.rows[name] = [r for r in self.rows.get(name, []) if r["id"] not in ids]


class Query:
    def __init__(self, db, name):
        self.db, self.name, self.filters = db, name, []
        self.operation, self.payload = "select", None

    def select(self, *args, **kwargs):
        if self.name == "words" and args and args[0] in ("entity_type", "context_label"):
            if not any(args[0] in row for row in self.db.rows.get("words", [])):
                raise RuntimeError(f"column words.{args[0]} does not exist")
        return self
    def order(self, *args, **kwargs): return self
    def limit(self, *args): return self
    def eq(self, key, value): self.filters.append(lambda row: row.get(key) == value); return self
    def in_(self, key, values): self.filters.append(lambda row: row.get(key) in values); return self
    def insert(self, payload): self.operation, self.payload = "insert", payload; return self
    def upsert(self, payload, **kwargs): self.operation, self.payload = "upsert", payload; return self
    def update(self, payload): self.operation, self.payload = "update", payload; return self
    def delete(self): self.operation = "delete"; return self

    def execute(self):
        rows = self.db.rows.setdefault(self.name, [])
        matches = [r for r in rows if all(test(r) for test in self.filters)]
        if self.operation != "select":
            self.db.writes.append((self.name, self.operation, deepcopy(self.payload)))
        if self.operation in ("insert", "upsert"):
            matches = []
            for payload in self.payload if isinstance(self.payload, list) else [self.payload]:
                # PostgreSQL executes this BEFORE INSERT check even on conflict.
                if self.name == "lines" and payload.get("is_verified"):
                    raise RuntimeError("A linha precisa de confirmação de um usuário autenticado.")
                row = next((r for r in rows if r["id"] == payload.get("id")), None)
                if row is None:
                    row = {"id": str(uuid4())}
                    rows.append(row)
                row.update(deepcopy(payload))
                matches.append(row)
        elif self.operation == "update":
            for row in matches:
                row.update(deepcopy(self.payload))
        elif self.operation == "delete":
            self.db.remove(self.name, {r["id"] for r in matches})
        return SimpleNamespace(data=deepcopy(matches))


@pytest.fixture
def database(monkeypatch):
    db = Database()
    monkeypatch.setattr(pages, "_client", lambda: db)
    monkeypatch.setattr(pages, "_image", lambda _: {"id": "page", "document_id": "book", "width_px": 100, "height_px": 50})
    monkeypatch.setattr(pages, "_ensure_capture", lambda _: {"id": "capture", "face_id": "face"})
    monkeypatch.setattr(pages, "_select_in", lambda table, column, ids, *args, **kwargs:
                        deepcopy([r for r in db.rows.get(table, []) if r.get(column) in ids]))
    monkeypatch.setattr(pages, "_update_face_status", lambda _: None)
    monkeypatch.setattr(pages, "list_annotations", lambda _: [])
    return db


def payload(db):
    # The editor detaches a deleted region's children; it preserves its lines.
    return [pages.AnnotationIn(id="line", type="line", polygon=POLYGON, baseline=BASELINE,
                               reading_order=1, corrected_text="Texto", is_verified=True),
            pages.AnnotationIn(id="word", type="word", parent_id="line", polygon=POLYGON,
                               reading_order=1, corrected_text="Texto")]


def test_delete_region_preserves_verified_lines_without_creating_confirmation(database):
    pages.replace_annotations("page", payload(database), SimpleNamespace(id="user"))
    assert not any(r["id"] == "root" for r in database.rows["regions"])
    line = database.rows["lines"][0]
    assert line["is_verified"] is True
    assert line["region_id"] != "root"  # never choose the deleted human region as fallback
    assert any(r["id"] == line["region_id"] for r in database.rows["regions"])
    assert [r["id"] for r in database.rows["words"]] == ["word"]
    assert [r["id"] for r in database.rows["line_transcriptions"]] == ["version"]
    assert database.rows.get("line_validation_events", []) == []
    assert database.rows.get("line_revision_history", []) == []
    assert not any(table == "lines" and operation == "upsert" for table, operation, _ in database.writes)
    assert not any(table == "words" and operation == "upsert" for table, operation, _ in database.writes)


def test_delete_accepts_null_optional_metadata_without_requiring_new_columns(database):
    incoming = payload(database)
    incoming[1] = pages.AnnotationIn.model_validate({**incoming[1].model_dump(), "entity_type": None, "context_label": None})
    pages.replace_annotations("page", incoming, SimpleNamespace(id="user"))
    assert not any(r["id"] == "root" for r in database.rows["regions"])
    assert database.rows["words"][0]["id"] == "word"


def test_orphan_line_container_is_stable_and_never_becomes_a_visible_page_polygon(database):
    pages.replace_annotations('page',payload(database),SimpleNamespace(id='user'))
    container=database.rows['lines'][0]['region_id']
    assert next(r for r in database.rows['regions'] if r['id']==container)['source_xml_id']==pages.ORPHAN_REGION_MARKER
    rows=LIST_ANNOTATIONS('page')
    assert {r['type'] for r in rows}=={'line','word'}
    incoming=[pages.AnnotationIn.model_validate(r) for r in rows]
    pages.replace_annotations('page',incoming,SimpleNamespace(id='user'))
    assert database.rows['lines'][0]['region_id']==container
    assert len(database.rows['regions'])==1


def test_region_deletion_does_not_invent_prediction_decision_or_transcription_version(database):
    database.rows["line_transcriptions"][0]["ai_text"] = "Previsão antiga"
    incoming = payload(database)
    incoming[0].predicted_text = "Previsão antiga"
    pages.replace_annotations("page", incoming, SimpleNamespace(id="user"))
    assert [r["id"] for r in database.rows["line_transcriptions"]] == ["version"]
    assert database.rows["line_transcriptions"][0].get("prediction_action") is None
    assert database.rows.get("line_validation_events", []) == []


def test_delete_linked_parent_keeps_subregions_lines_and_documentary_membership(database):
    database.rows["records"] = [dict(id="record", document_id="book", record_type="baptism")]
    database.rows["regions"][0]["record_id"] = "record"
    database.rows["regions"].append(dict(id="note", capture_id="capture", parent_id="root",
                                          region_type="marginal_note", record_id="record", polygon=POLYGON))
    database.rows["lines"][0]["region_id"] = "note"
    incoming = payload(database)
    incoming[0].parent_id = "note"
    incoming.append(pages.AnnotationIn(id="note", type="region", polygon=POLYGON,
                                       parent_id=None, record_id="record", region_type="marginal_note"))
    pages.replace_annotations("page", incoming, SimpleNamespace(id="user"))
    assert {r["id"] for r in database.rows["regions"]} == {"note"}
    assert database.rows["regions"][0]["parent_id"] is None
    assert database.rows["regions"][0]["record_id"] == "record"
    assert database.rows["lines"][0]["region_id"] == "note"
    assert database.rows["words"][0]["id"] == "word"
    assert database.rows["line_transcriptions"][0]["id"] == "version"
    assert database.rows["records"][0]["id"] == "record"


def test_edit_verified_geometry_archives_and_invalidates_instead_of_reconfirming(database):
    incoming = payload(database)
    incoming[0].polygon = [[0, 0], [90, 0], [90, 50], [0, 50]]
    pages.replace_annotations("page", incoming, SimpleNamespace(id="user"))
    assert database.rows["lines"][0]["is_verified"] is False
    assert database.rows["line_revision_history"][0]["polygon"] == POLYGON
    assert database.rows.get("line_validation_events", []) == []


def test_new_line_is_inserted_unverified_then_confirmed_with_evidence(database):
    database.rows["lines"] = []
    database.rows["words"] = []
    database.rows["line_transcriptions"] = []
    pages.replace_annotations("page", payload(database), SimpleNamespace(id="user", app_metadata={"workspace_admin": True}))
    inserts = [value for table, operation, value in database.writes if table == "lines" and operation == "insert"]
    assert len(inserts) == 1
    assert inserts[0][0]["is_verified"] is False
    assert database.rows["lines"][0]["is_verified"] is True
    assert database.rows["line_transcriptions"][0]["is_verified"] is True
    assert database.rows["line_validation_events"][0]["user_id"] == "user"
    assert database.rows["line_validation_events"][0]["decision"] == "confirmed"


def test_geometry_only_does_not_require_legacy_documentary_classification_or_confirm_text(database):
    database.rows['records']=[{'id':'unit','document_id':'book','record_type':'baptism','record_label':'Original','is_verified':True}]
    database.rows['regions'][0].update(region_type='record',record_id='unit')
    incoming=payload(database)
    incoming[0].parent_id='root'
    incoming.append(pages.AnnotationIn(id='root',type='record',record_id='unit',polygon=[[0,0],[99,0],[99,50],[0,50]],region_type='record',record_type='baptism',is_verified=True))
    pages.replace_annotations('page',incoming,SimpleNamespace(id='user'),geometry_only=True)
    assert database.rows['records'][0]['record_label']=='Original'
    assert database.rows['records'][0]['is_verified'] is True
    assert database.rows.get('line_validation_events',[])==[]
    assert [r['id'] for r in database.rows['line_transcriptions']]==['version']


def test_deleted_region_relocates_surviving_line_only_once(database):
    pages.replace_annotations('page',payload(database),SimpleNamespace(id='user'),geometry_only=True)
    relocations=[value for table,operation,value in database.writes if table=='lines' and operation=='update' and 'region_id' in value]
    assert len(relocations)==1
    assert database.rows['words'][0]['id']=='word'


def test_word_geometry_edit_uses_one_write_without_sequence_changes(database):
    incoming=payload(database)
    incoming[0].parent_id='root'
    incoming[1].polygon=[[0,0],[90,0],[90,50],[0,50]]
    incoming.append(pages.AnnotationIn(id='root',type='region',region_type='unclassified',polygon=POLYGON))
    pages.replace_annotations('page',incoming,SimpleNamespace(id='user'),geometry_only=True)
    writes=[value for table,operation,value in database.writes if table=='words' and operation=='upsert']
    assert len(writes)==1 and writes[0][0]['seq']==1
    assert database.rows['words'][0]['text']=='Texto'


def test_word_reordering_retains_temporary_sequence_write(database):
    database.rows['words'].append({**database.rows['words'][0],'id':'second','seq':2})
    incoming=payload(database)
    incoming[0].parent_id='root'
    incoming[1].reading_order=2
    incoming.append(pages.AnnotationIn(id='second',type='word',parent_id='line',reading_order=1,polygon=POLYGON))
    incoming.append(pages.AnnotationIn(id='root',type='region',region_type='unclassified',polygon=POLYGON))
    pages.replace_annotations('page',incoming,SimpleNamespace(id='user'),geometry_only=True)
    writes=[value for table,operation,value in database.writes if table=='words' and operation=='upsert']
    assert len(writes)==2 and all(row['seq']>=1_000_000 for row in writes[0])
    assert {r['id']:r['seq'] for r in database.rows['words']}=={'word':2,'second':1}


def test_many_line_confirmations_batch_votes_and_keep_per_line_evidence(database,monkeypatch):
    base=database.rows['lines'][0]
    database.rows['lines']=[{**base,'id':f'line-{i}','reading_order':i+1,'is_verified':False,'verified_at':None} for i in range(30)]
    database.rows['words']=[]
    database.rows['line_transcriptions']=[{'id':f'version-{i}','line_id':f'line-{i}','text':'Texto','source':'human','is_current':True,'is_verified':False} for i in range(30)]
    incoming=[pages.AnnotationIn(id='root',type='region',region_type='unclassified',polygon=POLYGON)]+[pages.AnnotationIn(id=f'line-{i}',type='line',parent_id='root',reading_order=i+1,polygon=POLYGON,baseline=BASELINE,corrected_text='Texto',is_verified=True) for i in range(30)]
    select=pages._select_in;vote_reads=[]
    def tracked(table,*args,**kwargs):
        if table=='line_validation_events':vote_reads.append(args)
        return select(table,*args,**kwargs)
    monkeypatch.setattr(pages,'_select_in',tracked)
    pages.replace_annotations('page',incoming,SimpleNamespace(id='actor',app_metadata={'workspace_level':'vinho'}))
    assert len(vote_reads)==2
    inserts=[p for t,op,p in database.writes if t=='line_validation_events' and op=='insert']
    assert len(inserts)==1 and len(inserts[0])==30
    assert {e['line_id'] for e in database.rows['line_validation_events']}=={f'line-{i}' for i in range(30)}
    assert all(r['is_verified'] for r in database.rows['lines'])
    assert all(r['is_verified'] for r in database.rows['line_transcriptions'])


def test_empty_or_rejected_line_does_not_block_saving_the_other_corrections(database):
    """Uma linha sem texto (predição rejeitada) não recusa mais a página inteira (antes: 422)."""
    database.rows["lines"] = [
        dict(id=lid, region_id="root", polygon=POLYGON, baseline=BASELINE, original_polygon=POLYGON,
             original_baseline=BASELINE, line_type="DefaultLine", reading_order=n, origin="htr",
             is_verified=False, is_ambiguous=False) for n, lid in enumerate(("fixed", "rejected"), 1)]
    database.rows["words"] = []
    database.rows["line_transcriptions"] = [
        dict(id="ai-fixed", line_id="fixed", text="Aos seis dias", source="htr", is_current=True, is_verified=False),
        dict(id="ai-rejected", line_id="rejected", text="xyz", source="htr", is_current=True, is_verified=False)]
    # Substituir a linha inteira é do Cacho para cima, com justificativa
    # (docs/human/product/etapas-e-niveis-de-contribuicao.md); a Videira corrige por palavra.
    cacho = SimpleNamespace(id="cacho", app_metadata={"workspace_level": "cacho"})
    incoming = [
        pages.AnnotationIn(id="fixed", type="line", polygon=POLYGON, baseline=BASELINE, reading_order=1,
                           predicted_text="Aos seis dias", corrected_text="Aos seis dias do mez", is_verified=True,
                           change_reason="Corrigi a leitura da IA"),
        pages.AnnotationIn(id="rejected", type="line", polygon=POLYGON, baseline=BASELINE, reading_order=2,
                           predicted_text="xyz", corrected_text="", prediction_action="rejected",
                           change_reason="Predição da IA rejeitada"),
    ]
    pages.replace_annotations("page", incoming, cacho)
    current = {r["line_id"]: r for r in database.rows["line_transcriptions"] if r.get("is_current")}
    assert current["fixed"]["text"] == "Aos seis dias do mez" and current["fixed"]["source"] == "human"
    assert current["rejected"]["text"] == ""
    events = database.rows.get("line_validation_events", [])
    assert [(e["line_id"], e["decision"], e["weight"]) for e in events] == [("fixed", "confirmed", 5)]


def test_videira_cannot_replace_or_confirm_a_whole_line_through_the_general_route(database):
    database.rows["lines"] = [dict(id="fixed", region_id="root", polygon=POLYGON, baseline=BASELINE, original_polygon=POLYGON,
                                   original_baseline=BASELINE, line_type="DefaultLine", reading_order=1, origin="htr",
                                   is_verified=False, is_ambiguous=False)]
    database.rows["words"] = []
    database.rows["line_transcriptions"] = [dict(id="ai-fixed", line_id="fixed", text="Aos seis dias", source="htr",
                                                 is_current=True, is_verified=False)]
    videira = SimpleNamespace(id="videira", app_metadata={"workspace_level": "videira"})
    from fastapi import HTTPException
    for annotation in (
        pages.AnnotationIn(id="fixed", type="line", polygon=POLYGON, baseline=BASELINE, reading_order=1,
                           predicted_text="Aos seis dias", corrected_text="Aos seis dias do mez"),
        pages.AnnotationIn(id="fixed", type="line", polygon=POLYGON, baseline=BASELINE, reading_order=1,
                           predicted_text="Aos seis dias", corrected_text="Aos seis dias", is_verified=True),
    ):
        with pytest.raises(HTTPException) as refused:
            pages.replace_annotations("page", [annotation], videira)
        assert refused.value.status_code == 403
    assert [r["text"] for r in database.rows["line_transcriptions"] if r.get("is_current")] == ["Aos seis dias"]
