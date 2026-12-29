"""Persistence regressions: preserve evidence/IDs and avoid repeated writes."""
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4
import pytest
from app.backend.app.api import records,pages,lexicon,region_types
from app.backend.app.repositories.paleography_repository import PaleographyRepository


class Database:
    def __init__(self):
        self.rows={'records':[{'id':'record','record_type':'baptism'}]}
        self.writes=[]
        self.fail_insert=None
    def table(self,name):return Query(self,name)
    def rpc(self,name,args):
        assert name == "save_record_event"
        def save():
            if args["added_mentions"]:
                self.table("record_field_mentions").insert(args["added_mentions"]).execute()
            for key in args["removed_mentions"]:
                self.table("record_field_mentions").delete().eq("id",key).execute()
            for table, patch in [("record_content",args["common_fields"]),
                                 (args["kind"]+"_record_content",args["specific_fields"])]:
                if not patch: continue
                old=next((r for r in self.rows.get(table,[]) if r["record_id"]==args["rid"]),None)
                if old is None:
                    self.table(table).insert(dict(patch,record_id=args["rid"])).execute()
                elif any(old.get(k)!=v for k,v in patch.items()):
                    self.table(table).update(patch).eq("id",old["id"]).execute()
        return SimpleNamespace(execute=save)


class Query:
    def __init__(self,db,name):self.db,self.name,self.filters,self.operation,self.payload=db,name,[],'select',None
    def select(self,*args,**kwargs):return self
    def order(self,*args,**kwargs):return self
    def limit(self,*args):return self
    def range(self,*args):return self
    def eq(self,k,v):
        if '.' not in k:self.filters.append(lambda r:r.get(k)==v)
        return self
    def is_(self,k,v):self.filters.append(lambda r:r.get(k) is None);return self
    def in_(self,k,vs):self.filters.append(lambda r:r.get(k) in vs);return self
    def insert(self,p):self.operation,self.payload='insert',p;return self
    def upsert(self,p,**kwargs):self.operation,self.payload='upsert',p;return self
    def update(self,p):self.operation,self.payload='update',p;return self
    def delete(self):self.operation='delete';return self
    def execute(self):
        rows=self.db.rows.setdefault(self.name,[])
        found=[r for r in rows if all(f(r) for f in self.filters)]
        if self.operation!='select':self.db.writes.append((self.name,self.operation,deepcopy(self.payload)))
        if self.operation in ('insert','upsert'):
            if self.db.fail_insert==self.name:raise RuntimeError('simulated write failure')
            found=[]
            for value in self.payload if isinstance(self.payload,list) else [self.payload]:
                row=next((r for r in rows if self.name=='record_persons' and r.get('record_id')==value.get('record_id') and r.get('seq')==value.get('seq')),None) if self.operation=='upsert' else None
                if row is None:row={'id':str(uuid4())};rows.append(row)
                row.update(deepcopy(value));found.append(row)
        elif self.operation=='update':
            for row in found:row.update(deepcopy(self.payload))
        elif self.operation=='delete':self.db.rows[self.name]=[r for r in rows if r not in found]
        return SimpleNamespace(data=deepcopy(found))


@pytest.fixture
def db(monkeypatch):
    value=Database()
    monkeypatch.setattr(records,'_client',lambda:value)
    monkeypatch.setattr(pages,'_client',lambda:value)
    monkeypatch.setattr(records,'_record_transcription',lambda _:{'full_text':'Texto','sections':[]})
    return value


def test_content_repeated_save_does_not_update_tables(db):
    payload=records.ContentIn(fields={'birth_place':'Tinhela'})
    records.put_record_content('record',payload)
    ids={name:[r['id'] for r in rows] for name,rows in db.rows.items()}
    db.writes.clear()
    records.put_record_content('record',payload)
    assert db.writes==[]
    assert {name:[r['id'] for r in rows] for name,rows in db.rows.items()}==ids


def test_person_links_are_preserved_and_partial_clear_removes_only_requested_person(db):
    db.rows['record_persons']=[{'id':'original','record_id':'record','seq':1,'role':'referred','name':'Nome','person_id':'person'},{'id':'keep','record_id':'record','seq':2,'name':'Outra'}]
    records._sync_persons('record',{1:{'seq':1,'role':'referred','name':'Nome'}},False)
    assert db.writes==[]
    records._sync_persons('record',{1:{'seq':1,'role':'referred','name':''}},False)
    assert [r['id'] for r in db.rows['record_persons']]==['keep']


def test_mentions_repeated_save_keeps_ids_and_adding_one_preserves_existing_evidence(db):
    first=records.MentionIn(group_key='one',field_name='birth_place',text='Tinhela')
    records.put_record_mentions('record',records.MentionsIn(mentions=[first]))
    saved=deepcopy(db.rows['record_field_mentions'][0]);db.writes.clear()
    records.put_record_mentions('record',records.MentionsIn(mentions=[first]))
    assert db.writes==[] and db.rows['record_field_mentions'][0]==saved
    second=records.MentionIn(group_key='two',field_name='birth_place',text='Outro trecho',seq=1)
    records.put_record_mentions('record',records.MentionsIn(mentions=[first,second]))
    assert saved in db.rows['record_field_mentions']
    assert not any(t=='record_field_mentions' and op=='delete' for t,op,_ in db.writes)


def test_failed_new_mention_never_erases_existing_evidence(db):
    old=records.MentionIn(group_key='one',field_name='birth_place',text='Original')
    records.put_record_mentions('record',records.MentionsIn(mentions=[old]))
    saved=deepcopy(db.rows['record_field_mentions'])
    db.fail_insert='record_field_mentions'
    changed=old.model_copy(update={'text':'Novo'})
    with pytest.raises(RuntimeError):records.put_record_mentions('record',records.MentionsIn(mentions=[changed]))
    assert db.rows['record_field_mentions']==saved


def test_pericia_repeated_save_does_not_write_and_change_requires_new_validation(db,monkeypatch):
    from app.backend.app.api import pericia
    from app.backend.app.core.pericia import ExaminationIn, Face
    monkeypatch.setattr(pericia,'_client',lambda:db)
    db.rows['images']=[{'id':'page','document_id':'book','digital_order':1}]
    db.rows['page_examinations']=[{'image_id':'page','revision':3,'status':'validated','validated_by':'v',
        **ExaminationIn(layout='single_face',faces=[Face(side='recto',leaf_kind='cover')]).model_dump(exclude={'expected_revision'})}]
    actor=SimpleNamespace(id='actor')
    same=ExaminationIn(expected_revision=3,layout='single_face',faces=[Face(side='recto',leaf_kind='cover')])
    assert pericia.save_examination('page',same,actor)['status']=='validated' and db.writes==[]
    changed=same.model_copy(update={'conservation':'poor'})
    saved=pericia.save_examination('page',changed,actor)
    assert saved['revision']==4 and saved['status']=='draft' and saved['validated_by'] is None
    with pytest.raises(pages.HTTPException) as stale:pericia.save_examination('page',changed,actor)
    assert stale.value.status_code==409


def test_pericia_faces_must_match_layout_and_segmentation_rejects_physical_types():
    from pydantic import ValidationError
    from app.backend.app.core.pericia import ExaminationIn, Face, LEGACY_PHYSICAL_REGION_TYPES
    with pytest.raises(ValidationError):ExaminationIn(layout='spread',faces=[Face()])
    ExaminationIn(layout='spread',faces=[Face(position='left'),Face(position='right')])
    assert 'stain' in LEGACY_PHYSICAL_REGION_TYPES and 'main_text' not in LEGACY_PHYSICAL_REGION_TYPES


def test_paleography_list_signs_all_crops_once_and_write_lookup_does_not_sign(db):
    glyph=lambda iid:{'id':iid,'page_id':'page','geometry':{'kind':'rectangle','points':[],'strokes':[]},'label':{},'images':[{'storage_path':iid+'.png','is_current':True}]}
    db.rows['glyphs']=[glyph('one'),glyph('two')]
    sign=Mock(side_effect=lambda paths,_:[{'path':p,'signedURL':'url:'+p} for p in paths])
    db.storage=SimpleNamespace(from_=lambda _:SimpleNamespace(create_signed_urls=sign))
    repo=PaleographyRepository.__new__(PaleographyRepository);repo.client=db
    rows=repo.list('page_id','page')
    sign.assert_called_once()
    assert rows[1]['images'][0]['url']=='url:two.png'
    sign.reset_mock();repo.get('one',sign_images=False);sign.assert_not_called()


def test_lexicon_rebuild_keeps_unchanged_ids_and_removes_only_outdated_terms(db,monkeypatch):
    db.rows.update(words=[{'text':'Texto','origin':'human'}],places=[],scribes=[],lexicon_terms=[{'id':'kept','term':'Texto','display_form':'Texto','kind':'verified_word','source':'words'},{'id':'removed','term':'Old','kind':'place','source':'places'}])
    monkeypatch.setattr(lexicon,'get_supabase_client',lambda:db)
    lexicon.rebuild_lexicon()
    assert [r['id'] for r in db.rows['lexicon_terms']]==['kept']
    db.writes.clear();lexicon.rebuild_lexicon();assert db.writes==[]


def test_region_type_collision_search_loads_candidates_in_one_query(db,monkeypatch):
    db.rows['region_types']=[{'code':'nome','label_pt':'Different'},{'code':'nome_2','label_pt':'Nome'}]
    monkeypatch.setattr(region_types,'_client',lambda:db)
    result=region_types.create_region_type(region_types.RegionTypeIn(label='Nome'))
    assert result['code']=='nome_2' and db.writes==[]


def test_page_review_counts_maps_rpc_rows_and_falls_back_when_function_is_missing(monkeypatch):
    from types import SimpleNamespace
    from postgrest.exceptions import APIError
    from app.backend.app.api import pages as pages_api

    rows = [{"capture_id": "c1", "lines_total": 4, "lines_done": 3, "lines_confirmed": 2, "words_total": 9, "words_done": 1},
            {"capture_id": "c2", "lines_total": 1, "lines_done": 0, "lines_confirmed": 0, "words_total": 0, "words_done": 0}]
    rpc = SimpleNamespace(execute=lambda: SimpleNamespace(data=rows))
    monkeypatch.setattr(pages_api, "_client", lambda: SimpleNamespace(rpc=lambda name, params: rpc))
    stats = pages_api._page_review_counts()
    assert stats["c1"] == {"lines_total": 4, "lines_done": 3, "words_total": 9, "words_done": 1, "lines_confirmed": 2}
    # Sem linhas confirmadas, a chave fica ausente — igual ao cálculo em Python.
    assert "lines_confirmed" not in stats["c2"]

    def missing(*_):
        raise APIError({"code": "PGRST202", "message": "function not found"})
    monkeypatch.setattr(pages_api, "_client", lambda: SimpleNamespace(rpc=missing))
    assert pages_api._page_review_counts() is None
