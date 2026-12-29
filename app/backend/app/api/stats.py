"""Dashboard administrativo: volume de trabalho humano e acurácia da IA.

Métricas simples e auditáveis:
- contagens de linhas/palavras por origem e verificação;
- sugestões do léxico por status;
- CER/WER aproximados onde a transcrição guarda ai_text (texto original
  da máquina preservado na primeira correção humana — migration 021).
"""
from __future__ import annotations

import unicodedata
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from time import monotonic
from threading import Lock
from rapidfuzz.distance.Levenshtein import distance
from fastapi import Depends, Response
from supabase_auth.types import User

from ..core.auth import current_user, is_workspace_admin
import logging

from fastapi import APIRouter

from ..core.supabase_client import get_supabase_client
from ..core.segmentation_review import enrich_training_lines, THRESHOLD
from .pages import ORPHAN_REGION_MARKER

router = APIRouter(prefix="/api/stats", tags=["stats"])


def _select_all(table: str, select: str = "*", **filters) -> list[dict]:
    client = get_supabase_client()
    rows: list[dict] = []
    start = 0
    while True:
        key = "glyph_id" if table in ("paleographic_labels", "glyph_annotations") else "id"
        query = client.table(table).select(select).order(key).range(start, start + 499)
        for key, value in filters.items():
            query = query.eq(key, value)
        chunk = query.execute().data or []
        rows.extend(chunk)
        if len(chunk) < 500:
            return rows
        start += 500


def _fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text or "")
    return "".join(c for c in decomposed if not unicodedata.combining(c)).lower()


def _levenshtein(a: str, b: str) -> int:
    return int(distance(a, b))


def _cer(reference: str, hypothesis: str) -> float:
    """CER = edits / tamanho da referência. 0 = perfeito, 1 = tudo errado."""
    ref = unicodedata.normalize("NFC", reference or "").strip()
    hyp = unicodedata.normalize("NFC", hypothesis or "").strip()
    if not ref:
        return 0.0 if not hyp else 1.0
    return _levenshtein(ref, hyp) / len(ref)


def _wer(reference: str, hypothesis: str) -> float:
    ref_words = unicodedata.normalize("NFC", reference or "").split()
    hyp_words = unicodedata.normalize("NFC", hypothesis or "").split()
    if not ref_words:
        return 0.0 if not hyp_words else 1.0
    return _levenshtein(ref_words, hyp_words) / len(ref_words)




def _count(table, **filters):
    query = get_supabase_client().table(table).select("*", count="exact", head=True)
    for key,value in filters.items(): query = query.eq(key,value)
    result = query.execute()
    if result.count is None: raise RuntimeError("Contagem não retornada")
    return result.count


def _distribution(rows, key):
    return dict(Counter(str(row.get(key) or "unknown") for row in rows))


def _quality(pairs):
    # Human is the reference, original prediction is the hypothesis. Preserve
    # case, accents and punctuation. This is reviewed production data, not test.
    pairs = [r for r in pairs if r.get("is_verified") and r.get("source")=="human"
             and r.get("ai_text") is not None and (r.get("text") or "").strip()]
    refs = [unicodedata.normalize("NFC",r["text"]).strip() for r in pairs]
    hyps = [unicodedata.normalize("NFC",r["ai_text"]).strip() for r in pairs]
    chars=sum(len(r) for r in refs); words=sum(len(r.split()) for r in refs)
    cer=sum(distance(r,h) for r,h in zip(refs,hyps))/chars if chars else None
    wer=sum(distance(r.split(),h.split()) for r,h in zip(refs,hyps))/words if words else None
    return {"sample_lines":len(pairs),"reference_characters":chars,"reference_words":words,
            "exact_match_rate":sum(r==h for r,h in zip(refs,hyps))/len(pairs) if pairs else None,
            "mean_cer":sum(_cer(r,h) for r,h in zip(refs,hyps))/len(pairs) if pairs else None,
            "mean_wer":sum(_wer(r,h) for r,h in zip(refs,hyps))/len(pairs) if pairs else None,
            "corpus_cer":cer,"corpus_wer":wer,
            "char_accuracy":max(0,1-cer) if cer is not None else None,
            "word_accuracy":max(0,1-wer) if wer is not None else None,
            "scope":"produção revisada; não é teste independente"}


def _collect():
    jobs={
      "lines":lambda:_select_all("lines","id,is_verified,origin,is_ambiguous,polygon,baseline,original_polygon"),
      "human":lambda:_select_all("line_transcriptions","id,line_id,text,source,is_verified,ai_text,model_name",is_current=True,source="human"),
      "confidence":lambda:_select_all("line_transcriptions","id,confidence,model_name",is_current=True,source="htr"),
      "transcription_total":lambda:_count("line_transcriptions",is_current=True),
      "words_total":lambda:_count("words"),"words_verified":lambda:_count("words",is_verified=True),
      "words_human":lambda:_count("words",origin="human"),
      "regions":lambda:[r for r in _select_all("regions","id,region_type,record_id,is_verified,polygon,original_polygon,source_xml_id") if r.get("source_xml_id") != ORPHAN_REGION_MARKER],
      "glyphs":lambda:_select_all("glyphs","id,status,deleted_at,line_id,created_by,validated_by,revision"),
      "labels":lambda:_select_all("paleographic_labels","glyph_id,character,reading,category,legibility"),
      "glyph_images":lambda:_select_all("glyph_images","id,glyph_id,kind,is_current,annotation_revision"),
      "votes":lambda:_select_all("line_validation_events","id,line_id,transcription_id,user_id,decision"),
      "eligible":lambda:[r for r in enrich_training_lines(get_supabase_client(), _select_all("v_training_lines","id,page_id,document_id,polygon,corrected_text,storage_bucket,storage_path")) if r.get("geometry_weight", 0) >= THRESHOLD],
      "runs":lambda:_select_all("training_runs","id,status,model_version,train_lines,validation_lines,test_lines,page_count,test_metrics,started_at,completed_at"),
      "suggestions":lambda:_select_all("transcription_suggestions","id,status"),
    }
    data={}; errors=[]
    with ThreadPoolExecutor(max_workers=6) as pool:
        pending={pool.submit(fn):name for name,fn in jobs.items()}
        for future in as_completed(pending):
            name=pending[future]
            try: data[name]=future.result()
            except Exception:
                logging.getLogger(__name__).exception("Estatística indisponível: %s",name)
                data[name]=None; errors.append(name)
    return build_dashboard(data,sorted(errors))


def build_dashboard(data, errors):
    lines=data.get("lines") or []; human=data.get("human") or []
    regions=data.get("regions") or []; glyphs=[g for g in data.get("glyphs") or [] if not g.get("deleted_at")]
    labels={r["glyph_id"]:r for r in data.get("labels") or []}
    images=data.get("glyph_images") or []
    current_versions={r["id"]:r for r in human}
    voters=defaultdict(set); users=defaultdict(lambda:{"confirmed":set(),"ambiguity_marked":set(),"current_confirmations":set()})
    for event in data.get("votes") or []:
        uid=event.get("user_id"); version=event.get("transcription_id")
        if not uid: continue
        decision=event["decision"]
        if decision in ("confirmed","ambiguity_marked"): users[uid][decision].add((event.get("line_id"),version))
        if decision=="confirmed" and version in current_versions:
            voters[version].add(uid); users[uid]["current_confirmations"].add(version)
    current_by_line={r["line_id"]:r for r in human}
    confirmed=[l for l in lines if l.get("is_verified") and current_by_line.get(l["id"],{}).get("is_verified")]
    waiting=sum(1 for l in lines if (t:=current_by_line.get(l["id"])) and not (l.get("is_verified") and t.get("is_verified")))
    quorum_failures=sum(1 for l in confirmed if len(voters[current_by_line[l["id"]]["id"]]) < (2 if l.get("is_ambiguous") else 1))
    active_ids={g["id"] for g in glyphs}
    eligible=data.get("eligible") or []
    exportable=[r for r in eligible if r.get("storage_bucket") and r.get("storage_path") and len(r.get("polygon") or [])>=3 and (r.get("corrected_text") or "").strip()]
    verified_glyphs=[g for g in glyphs if g.get("status")=="validated"]
    original_crops={r["glyph_id"] for r in images if r.get("is_current") and r.get("kind")=="original"}
    qualified_glyphs=[g for g in verified_glyphs if labels.get(g["id"],{}).get("reading")=="identified" and (labels.get(g["id"],{}).get("character") or "").strip() and g["id"] in original_crops and g.get("line_id")]
    confidences=[r["confidence"] for r in data.get("confidence") or [] if isinstance(r.get("confidence"),(int,float))]
    known=lambda key,value: None if data.get(key) is None else value
    runs=data.get("runs") or []
    return {
      "generated_at":datetime.now(timezone.utc).isoformat(),"cache_seconds":60,"unavailable_sections":errors,
      "lines":{"total":known("lines",len(lines)),"verified":known("lines",sum(bool(l.get("is_verified")) for l in lines)),"human_origin":known("lines",sum(l.get("origin")=="human" for l in lines)),"pending":known("lines",sum(not l.get("is_verified") for l in lines)),"confirmed_human":None if any(data.get(k) is None for k in ("lines","human")) else len(confirmed),"awaiting_consensus":None if any(data.get(k) is None for k in ("lines","human")) else waiting,"ambiguous":known("lines",sum(bool(l.get("is_ambiguous")) for l in lines)),"missing_baseline":known("lines",sum(len(l.get("baseline") or [])<2 for l in lines)),"geometry_changed":known("lines",sum(l.get("original_polygon") is not None and l.get("polygon")!=l["original_polygon"] for l in lines))},
      "words":{"total":data.get("words_total"),"verified":data.get("words_verified"),"human_origin":data.get("words_human"),"pending":data["words_total"]-data["words_verified"] if data.get("words_total") is not None and data.get("words_verified") is not None else None},
      "transcriptions":{"total":data.get("transcription_total"),"human":known("human",len(human)),"htr":known("confidence",len(data.get("confidence") or [])),"avg_confidence":sum(confidences)/len(confidences) if confidences else None,"models":None if data.get("confidence") is None else _distribution(data["confidence"],"model_name")},
      "accuracy":_quality(human) if data.get("human") is not None else None,
      "regions":None if data.get("regions") is None else {"total":len(regions),"verified":sum(bool(r.get("is_verified")) for r in regions),"unclassified":sum(r.get("region_type") in (None,"","unclassified","other") for r in regions),"linked":sum(bool(r.get("record_id")) for r in regions),"complex_polygons":sum(len(r.get("polygon") or [])>4 for r in regions),"invalid_polygons":sum(len(r.get("polygon") or [])<3 for r in regions),"geometry_changed":sum(r.get("original_polygon") is not None and r.get("polygon")!=r["original_polygon"] for r in regions),"by_type":_distribution(regions,"region_type")},
      "glyphs":None if any(data.get(k) is None for k in ("glyphs","labels","glyph_images")) else {"total":len(glyphs),"validated":len(verified_glyphs),"identified_with_current_crop":len(qualified_glyphs),"self_validated":sum(g.get("created_by")==g.get("validated_by") for g in verified_glyphs),"by_reading":_distribution([l for gid,l in labels.items() if gid in active_ids],"reading"),"by_character":_distribution([labels[g["id"]] for g in qualified_glyphs],"character"),"by_category":_distribution([l for gid,l in labels.items() if gid in active_ids],"category")},
      "consensus":None if any(data.get(k) is None for k in ("votes","human","lines")) else {"ordinary_quorum":1,"ambiguous_quorum":2,"current_versions_with_two_reviewers":sum(len(v)>=2 for v in voters.values()),"verified_below_quorum":quorum_failures,"users":[{"user_id":uid,**{k:len(v) for k,v in counts.items()},"accuracy":None} for uid,counts in sorted(users.items())]},
      "training": {"eligible_lines":known("eligible",len(eligible)),"exportable_lines":known("eligible",len(exportable)),"missing_storage_or_geometry":known("eligible",len(eligible)-len(exportable)),"pages":known("eligible",len({r["page_id"] for r in exportable})),"runs":None if data.get("runs") is None else sorted(runs,key=lambda r:r.get("started_at") or "",reverse=True)[:30],"run_statuses":None if data.get("runs") is None else _distribution(runs,"status"),"automatic_training":False,"kraken_glyph_training":False,"kraken_region_training":False},
      "suggestions":None if data.get("suggestions") is None else _distribution(data["suggestions"],"status"),
    }

_cache=None
_cache_at=0.0
_cache_lock=Lock()

@router.get("/dashboard")
def dashboard(response: Response, user: User = Depends(current_user)):
    global _cache, _cache_at
    response.headers["Cache-Control"]="no-store"
    with _cache_lock:
        if _cache is None or monotonic()-_cache_at>=60:
            _cache=_collect(); _cache_at=monotonic()
        result = _cache
    if is_workspace_admin(user) or result["consensus"] is None:
        return result
    consensus = result["consensus"]
    return {
        **result,
        "consensus": {**consensus, "users": [
            row for row in consensus["users"] if row["user_id"] == str(user.id)
        ]},
    }
