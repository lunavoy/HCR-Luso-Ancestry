from app.backend.app.api import stats

def dataset():
    return {"lines":[],"human":[],"confidence":[],"transcription_total":0,"words_total":0,"words_verified":0,"words_human":0,"regions":[],"glyphs":[],"labels":[],"glyph_images":[],"votes":[],"eligible":[],"runs":[],"suggestions":[]}

def test_corpus_metrics_use_human_reference_and_preserve_case_accents_and_punctuation():
    measured=stats._quality([{"id":"a","line_id":"l","source":"human","is_verified":True,"text":"á!","ai_text":"A"}])
    assert measured["corpus_cer"]==1
    assert measured["exact_match_rate"]==0
    # Wrong denominator (AI reference) would return 2 here.
    assert stats._cer("abcd","a")==0.75
    assert stats._quality([{"source":"human","is_verified":False,"text":"a","ai_text":"a"}])["sample_lines"]==0
    assert stats._quality([{"source":"lexicon","is_verified":True,"text":"a","ai_text":"a"}])["sample_lines"]==0

def test_corpus_weighting_and_insertions_can_exceed_one_hundred_percent():
    result=stats._quality([{"source":"human","is_verified":True,"text":"a","ai_text":"aaaa"}])
    assert result["corpus_cer"]==3
    assert result["char_accuracy"]==0
    assert stats._quality([])["corpus_cer"] is None

def test_current_versions_distinct_users_and_no_fabricated_user_accuracy():
    data=dataset()
    data["lines"]=[{"id":"l","is_verified":True,"is_ambiguous":True}]
    data["human"]=[{"id":"v","line_id":"l","source":"human","is_verified":True,"text":"A","ai_text":"A"}]
    data["votes"]=[{"transcription_id":v,"line_id":"l","user_id":u,"decision":"confirmed"} for v,u in [("v","u"),("v","u"),("old","other")]]
    result=stats.build_dashboard(data,[])
    assert result["consensus"]["verified_below_quorum"]==1
    assert result["consensus"]["current_versions_with_two_reviewers"]==0
    assert result["consensus"]["users"][1]["accuracy"] is None

def test_glyph_validation_revision_does_not_invalidate_current_crop_and_unknown_not_train_class():
    data=dataset()
    data["glyphs"]=[{"id":"g","status":"validated","revision":4,"created_by":"u","validated_by":"u","line_id":"l"}]
    data["labels"]=[{"glyph_id":"g","character":"a","reading":"identified","category":"letter"}]
    data["glyph_images"]=[{"glyph_id":"g","annotation_revision":2,"kind":"original","is_current":True}]
    result=stats.build_dashboard(data,[])
    assert result["glyphs"]["identified_with_current_crop"]==1
    assert result["glyphs"]["self_validated"]==1
    data["labels"][0]["reading"]="unknown"
    assert stats.build_dashboard(data,[])["glyphs"]["identified_with_current_crop"]==0

def test_failed_sections_are_unknown_not_zero_and_bad_export_candidates_excluded():
    data=dataset();data["words_total"]=None;data["glyphs"]=None;data["suggestions"]=None
    data["eligible"]=[{"id":"l","page_id":"p","corrected_text":"A","polygon":[[0,0],[5,0],[5,5]],"storage_bucket":None}]
    result=stats.build_dashboard(data,["glyphs","words_total","suggestions"])
    assert result["words"]["total"] is None and result["words"]["pending"] is None
    assert result["glyphs"] is None and result["suggestions"] is None
    assert result["training"]["eligible_lines"]==1
    assert result["training"]["exportable_lines"]==0
