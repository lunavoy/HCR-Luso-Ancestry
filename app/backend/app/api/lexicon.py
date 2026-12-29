from __future__ import annotations

from fastapi import APIRouter

from ..core.supabase_client import get_supabase_client

router = APIRouter(prefix="/api/lexicon", tags=["lexicon"])


def _select_all(table: str, select: str = "*") -> list[dict]:
    client = get_supabase_client()
    rows: list[dict] = []
    start = 0
    while True:
        chunk = client.table(table).select(select).range(start, start + 999).execute().data or []
        rows.extend(chunk)
        if len(chunk) < 1000:
            return rows
        start += 1000


@router.post("/rebuild")
def rebuild_lexicon() -> dict:
    """Reconstrói lexicon_terms a partir das fontes verificadas:
    palavras corrigidas por humanos, lugares e nomes de escribas."""
    client = get_supabase_client()

    sources: list[tuple[str, str, str | None]] = []  # (term, kind, source)

    for word in _select_all("words", "text,origin,is_verified"):
        text = (word.get("text") or "").strip()
        if not text or len(text) > 60:
            continue
        if word.get("origin") == "human" or word.get("is_verified"):
            sources.append((text, "verified_word", "words"))

    for place in _select_all("places", "name,kind"):
        name = (place.get("name") or "").strip()
        if name:
            sources.append((name, "place", "places"))

    for scribe in _select_all("scribes", "name"):
        name = (scribe.get("name") or "").strip()
        if name:
            sources.append((name, "scribe", "scribes"))

    # Dedup por (termo minúsculo, kind) — a constraint lógica do léxico.
    seen: set[tuple[str, str]] = set()
    rows: list[dict] = []
    for term, kind, source in sources:
        key = (term.lower(), kind)
        if key in seen:
            continue
        seen.add(key)
        rows.append({"term": term, "display_form": term, "kind": kind, "source": source})

    existing=_select_all("lexicon_terms","id,term,display_form,kind,source")
    by_key={}
    for row in existing:
        by_key.setdefault((row["term"].lower(),row["kind"]),[]).append(row)
    added=[]
    kept=set()
    for row in rows:
        matches=by_key.get((row["term"].lower(),row["kind"]),[])
        if matches:
            old=matches.pop();kept.add(old["id"])
            changes={k:v for k,v in row.items() if old.get(k)!=v}
            if changes:client.table("lexicon_terms").update(changes).eq("id",old["id"]).execute()
        else:added.append(row)
    for start in range(0,len(added),500):
        client.table("lexicon_terms").insert(added[start:start+500]).execute()
    removed=[r["id"] for r in existing if r["id"] not in kept]
    for start in range(0,len(removed),200):
        client.table("lexicon_terms").delete().in_("id",removed[start:start+200]).execute()

    return {"terms": len(rows), "sources": len(sources)}


@router.get("/stats")
def lexicon_stats() -> dict:
    rows = _select_all("lexicon_terms", "kind,source")
    by_kind: dict[str, int] = {}
    by_source: dict[str, int] = {}
    for row in rows:
        by_kind[row.get("kind") or "?"] = by_kind.get(row.get("kind") or "?", 0) + 1
        by_source[row.get("source") or "?"] = by_source.get(row.get("source") or "?", 0) + 1
    return {"total": len(rows), "by_kind": by_kind, "by_source": by_source}
