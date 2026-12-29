from __future__ import annotations

from fastapi import APIRouter

from .pages import _client, _record_contents, _select_in, pages_summary

router = APIRouter(prefix="/api", tags=["map"])


@router.get("/map/stats")
def map_stats() -> dict:
    """Progresso de livros concluídos por unidade administrativa (CAOP).

    Devolve três mapas `{codigo: {documents, done}}` — freguesias, concelhos
    e distritos — já agregados por código. Um livro conta como concluído
    quando todas as suas páginas têm status 'complete' na revisão.
    """
    client = _client()
    collections = client.table("collections").select(
        "id,place_id,freguesia_code,concelho_code,distrito_code").execute().data or []
    empty = {"freguesias": {}, "concelhos": {}, "distritos": {}}
    if not collections:
        return empty

    collection_ids = [row["id"] for row in collections]
    documents = _select_in(
        "documents", "collection_id", collection_ids, "id,collection_id")

    # Lugares históricos: quando a coleção aponta para um `place`, os códigos
    # CAOP do lugar (freguesia atual que o contém) têm precedência.
    place_ids = [row["place_id"] for row in collections if row.get("place_id")]
    places = {row["id"]: row for row in _select_in(
        "places", "id", place_ids,
        "id,freguesia_code,concelho_code,distrito_code")} if place_ids else {}

    # Status de cada página → livros com todas as páginas 'complete'.
    pages_by_doc: dict[str, list[str]] = {}
    for row in pages_summary():
        pages_by_doc.setdefault(row["document_id"], []).append(row.get("status"))

    docs_by_collection: dict[str, list[str]] = {}
    for doc in documents:
        docs_by_collection.setdefault(doc["collection_id"], []).append(doc["id"])

    buckets: dict[str, dict[str, dict[str, int]]] = {
        "freguesias": {}, "concelhos": {}, "distritos": {}}

    def add(level: str, code: str | None, done: int, total: int) -> None:
        if not code:
            return
        entry = buckets[level].setdefault(code, {"documents": 0, "done": 0})
        entry["documents"] += total
        entry["done"] += done

    for col in collections:
        docs = [doc_id for doc_id in docs_by_collection.get(col["id"], [])
                if pages_by_doc.get(doc_id)]
        if not docs:
            continue  # coleção sem livros importados não pinta o mapa
        done_docs = sum(
            1 for doc_id in docs
            if all(status == "complete" for status in pages_by_doc[doc_id]))

        # Códigos CAOP são hierárquicos: freguesia 010103 → concelho 0101 →
        # distrito 01. O lugar histórico resolve primeiro; derivam-se os
        # níveis que não foram preenchidos.
        place = places.get(col.get("place_id") or "") or {}
        fcode = place.get("freguesia_code") or col.get("freguesia_code")
        ccode = (place.get("concelho_code") or col.get("concelho_code")
                 or (fcode[:4] if fcode else None))
        dcode = (place.get("distrito_code") or col.get("distrito_code")
                 or (ccode[:2] if ccode else None))

        add("freguesias", fcode, done_docs, len(docs))
        add("concelhos", ccode, done_docs, len(docs))
        add("distritos", dcode, done_docs, len(docs))

    return buckets


@router.get("/map/person-stats")
def person_stats() -> dict:
    """Camada Pessoas/Eventos do mapa: contagens por código CAOP.

    Duas métricas por área: `persons` (pessoas distintas associadas ao
    lugar — nascimento ou paróquia de um registro) e `events` (menções
    documentais). place → códigos CAOP com fallback para os ancestrais.
    """
    client = _client()
    persons = client.table("persons").select(
        "id,birth_place_id").execute().data or []
    mentions = client.table("record_persons").select(
        "person_id,record_id").execute().data or []
    if not persons and not mentions:
        return {"freguesias": {}, "concelhos": {}, "distritos": {}}

    record_ids = sorted({m["record_id"] for m in mentions if m.get("record_id")})
    contents = _record_contents(record_ids)
    parish_of_record = {
        rid: (contents.get(rid) or {}).get("parish_id") for rid in record_ids}

    place_ids = {p.get("birth_place_id") for p in persons if p.get("birth_place_id")}
    place_ids |= {pid for pid in parish_of_record.values() if pid}
    places = {row["id"]: row for row in _select_in(
        "places", "id", sorted(place_ids),
        "id,parent_id,freguesia_code,concelho_code,distrito_code")} if place_ids else {}

    # Sobe a hierarquia até achar códigos CAOP (lugar histórico pode não
    # ter código próprio — herda do atual que o contém).
    def codes_for(place_id: str | None) -> tuple[str | None, str | None, str | None]:
        seen = set()
        current = place_id
        while current and current not in seen:
            seen.add(current)
            place = places.get(current)
            if not place:
                break
            f, c, d = (place.get("freguesia_code"), place.get("concelho_code"),
                       place.get("distrito_code"))
            if f or c or d:
                return f, c or (f[:4] if f else None), d or ((c or f)[:2] if (c or f) else None)
            current = place.get("parent_id")
        return None, None, None

    buckets: dict[str, dict[str, dict[str, int]]] = {
        "freguesias": {}, "concelhos": {}, "distritos": {}}

    def add(level: str, code: str | None, persons_n: int, events_n: int) -> None:
        if not code:
            return
        entry = buckets[level].setdefault(code, {"persons": 0, "events": 0})
        entry["persons"] += persons_n
        entry["events"] += events_n

    # Agrega por código CAOP: persons = pessoas distintas associadas ao
    # lugar (nascimento ou paróquia de registro); events = menções
    # documentais naquele lugar.
    LEVELS = (("freguesias", 0), ("concelhos", 1), ("distritos", 2))
    per_code_persons: dict[tuple[str, str], set[str]] = {}
    per_code_events: dict[tuple[str, str], int] = {}

    def credit(place_id: str | None, pid: str, is_event: bool) -> None:
        if not place_id:
            return
        codes = codes_for(place_id)
        for level, idx in LEVELS:
            code = codes[idx]
            if not code:
                continue
            key = (level, code)
            per_code_persons.setdefault(key, set()).add(pid)
            if is_event:
                per_code_events[key] = per_code_events.get(key, 0) + 1

    mentions_by_person: dict[str, list[dict]] = {}
    for mention in mentions:
        mentions_by_person.setdefault(mention.get("person_id") or "", []).append(mention)

    for person in persons:
        pid = person["id"]
        credit(person.get("birth_place_id"), pid, False)
        for mention in mentions_by_person.get(pid, []):
            credit(parish_of_record.get(mention.get("record_id") or ""),
                   pid, True)

    for (level, code), pids in per_code_persons.items():
        add(level, code, len(pids), per_code_events.get((level, code), 0))
    return buckets
