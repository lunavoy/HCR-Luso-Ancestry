"""Pessoas — entidades biográficas para a aba Timeline.

persons: identidade deduplicada (resolução de entidades).
record_persons: menção da pessoa num assento (role = papel no ato).
record_content/records: data do fato, tipo e local do evento.

Regras temporais (spec §3.1/§10):
- sem óbito documentado, presume-se morte aos PRESUMED_DEATH_AGE anos —
  sempre marcado como estimativa, nunca como fato.
- "vivo em Y" exige evidência: nascimento <= Y e (óbito > Y ou presunção).
"""

from __future__ import annotations

import re
import unicodedata
from calendar import monthrange
from collections import defaultdict
from datetime import date, timedelta
from typing import Any, Literal
from uuid import UUID, uuid5

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field
from supabase_auth.types import User

from ..core.occupations import DEFAULT_DESCRIPTIONS, occupation_key
from ..core.historical_birth import historical_birth_status
from .pages import _client, _display_label, _gather, _record_contents, _select_in
from .pt_dates import parse_pt_datetime
from .records import _record_pages
from ..core import contribution_rules as rules, line_review
from ..core.archive_access import visible_record_ids
from ..core.auth import current_user, is_workspace_admin
from ..core.historical_dates import HistoricalDate, day_detail, detail_from_parts, exact_iso_day, year_for_display
from ..core.person_names import CONNECTORS, NameCatalog, infer_family_surname, name_key, name_tokens, primary_names, spelling_key

router = APIRouter(prefix="/api/persons", tags=["persons"])

PRESUMED_DEATH_AGE = 80

_YEAR_RE = re.compile(r"(\d{3,4})")


def _year(value: Any) -> int | None:
    """Extrai o ano de date/datetime/string ('1903', '12 de janeiro de 1903')."""
    if value is None:
        return None
    if isinstance(value, date):
        return value.year
    text = str(value).strip()
    if not text:
        return None
    match = _YEAR_RE.search(text)
    return int(match.group(1)) if match else None


def _status(person: dict, year: int | None = None) -> str:
    """'falecido' | 'vivo' | 'presumido' | 'desconhecido' num dado ano.

    vivo: evento/nascimento comprova vida no ano.
    presumido: dentro da janela birth → birth+80 sem óbito documentado.
    """
    birth = _year(person.get("birth_date"))
    death = _year(person.get("death_date"))
    ref = year if year is not None else date.today().year
    if death is not None and death <= ref:
        return "falecido"
    if birth is None:
        return "desconhecido"
    if ref < birth:
        return "desconhecido"
    if death is not None:
        return "vivo"
    return "vivo" if ref <= birth + PRESUMED_DEATH_AGE else "presumido"


def _lifespan(person: dict) -> tuple[int | None, int | None, bool]:
    """(início, fim, estimado) da faixa visual.

    Fim = óbito documentado; sem óbito, birth+80 marcado como estimativa.
    Sem nascimento, faixa aberta a partir do evento mais antigo conhecido.
    """
    birth = year_for_display(person.get("birth_date_detail")) or _year(person.get("birth_date"))
    death = year_for_display(person.get("death_date_detail")) or _year(person.get("death_date"))
    if birth is None and death is None:
        return (None, None, False)
    start = birth
    if start is None:
        start = death  # só há óbito: ponto único
    if death is not None:
        inferred = (person.get("death_date_detail") or {}).get("qualifier", "on") != "on"
        return (start, death, inferred)
    return (start, (birth or 0) + PRESUMED_DEATH_AGE if birth else None,
            birth is not None)


_ROLE_LABELS = {
    "referred": "Referido",
    "spouse_a": "Noivo",
    "spouse_b": "Noiva",
    "late_wife": "Esposa falecida do noivo",
    "late_husband": "Marido falecido da noiva",
    "spouse_a_father": "Pai do noivo",
    "spouse_a_mother": "Mãe do noivo",
    "spouse_b_father": "Pai da noiva",
    "spouse_b_mother": "Mãe da noiva",
    "father": "Pai",
    "mother": "Mãe",
    "godfather": "Padrinho",
    "godmother": "Madrinha",
    "maternal_grandfather": "Avô materno",
    "maternal_grandmother": "Avó materna",
    "paternal_grandfather": "Avô paterno",
    "paternal_grandmother": "Avó paterna",
    "witness": "Testemunha",
    "celebrant": "Celebrante",
    "scribe": "Escriba",
    "informant": "Informante",
    "midwife": "Parteira",
    "mentioned": "Mencionado",
    "other": "Outra função",
}

_TYPE_LABELS = {
    "baptism": "Batismo", "marriage": "Casamento", "death": "Óbito",
    "term": "Termo", "index": "Índice", "other": "Registro",
}


def _appearances(person_ids: list[str], *, include_evidence: bool = False,
                 user: User | None = None, scope_dropped: set[str] | None = None) -> dict[str, list[dict]]:
    """person_id → menções em assentos (record_persons + records + conteúdo)."""
    if not person_ids:
        return {}
    mentions = _select_in(
        "record_persons", "person_id", person_ids,
        "*" if include_evidence else "id,record_id,person_id,seq,role,name")
    if not mentions:
        return {}
    record_ids = sorted({m["record_id"] for m in mentions if m.get("record_id")})
    if user is not None and not is_workspace_admin(user):
        visible = visible_record_ids(user, record_ids)
        if scope_dropped is not None:
            scope_dropped.update(m["person_id"] for m in mentions if m.get("record_id") not in visible)
        mentions = [m for m in mentions if m.get("record_id") in visible]
        record_ids = sorted(visible)
    columns = "id,record_type,is_verified"
    if include_evidence:
        columns += ",document_id,record_label"
    records = {row["id"]: row for row in _select_in("records", "id", record_ids, columns)}
    contents = _record_contents(record_ids)
    pages = _record_pages(record_ids)

    result: dict[str, list[dict]] = {}
    for mention in mentions:
        record = records.get(mention.get("record_id") or "") or {}
        content = contents.get(mention.get("record_id") or "") or {}
        event_text = content.get("event_datetime")
        event_value = content.get("event_date") or event_text
        detail = record_date_detail(content)
        entry = {
            "mention_id": mention["id"],
            "record_id": mention.get("record_id"),
            "name_as_written": mention.get("name"),
            "role": mention.get("role"),
            "role_label": _ROLE_LABELS.get(mention.get("role") or "",
                                          mention.get("role") or "—"),
            "record_type": record.get("record_type"),
            "record_type_label": _TYPE_LABELS.get(
                record.get("record_type") or "", record.get("record_type") or "—"),
            "is_verified": bool(record.get("is_verified")),
            # event_date: data normalizada por uma pessoa (missão da Videira).
            "event_date": exact_iso_day(detail) if content.get("event_date_detail") else event_value,
            "event_date_text": event_text,
            "event_year": year_for_display(detail) if detail else _year(event_value),
            "date_detail": detail,
            "birth_as_written": content.get("birth_datetime") if record.get("record_type") == "baptism" else None,
            "birth_date_detail": record_birth_detail(content, detail),
            "birth_place_as_written": content.get("birth_place"),
            "documented_sex": content.get("baptized_gender"),
            "burial_date": content.get("burial_datetime"),
            "burial_date_detail": content.get("burial_date_detail") or detail_from_parts(parse_pt_datetime(content.get("burial_datetime"))),
            "burial_place": content.get("burial_place"),
            "place": content.get("place"),
            "parish": content.get("parish"),
            "parish_id": content.get("parish_id"),
            "display_label": _display_label(record.get("record_type"), content),
            "pages": pages.get(mention.get("record_id") or "", []),
        }
        if include_evidence:
            entry.update(_content=content, _record=record, _context_mention_id=mention.get("context_mention_id"))
        result.setdefault(mention["person_id"], []).append(entry)
    for entries in result.values():
        entries.sort(key=lambda e: (e.get("event_year") or 9999, e.get("seq") or 0))
    return result


def record_date_detail(content: dict) -> dict | None:
    stored = content.get("event_date_detail")
    normalized = content.get("event_date")
    detail = stored or detail_from_parts(parse_pt_datetime(content.get("event_datetime") or normalized))
    return day_detail(normalized) if normalized and normalized != exact_iso_day(detail) else detail


def record_birth_detail(content: dict, event: dict | None) -> dict | None:
    if content.get("birth_date_detail"):
        return content["birth_date_detail"]
    text = content.get("birth_datetime")
    parsed = parse_pt_datetime(text)
    if not parsed or not text:
        return None
    event_day = exact_iso_day(event)
    normalized = "".join(ch for ch in unicodedata.normalize("NFKD", text.casefold()) if not unicodedata.combining(ch))
    if event_day and re.search(r"\b(?:(?:dito|ditto|mesmo) me[sz] e an{1,2}o|me[sz] e an{1,2}o supra)\b", normalized):
        parsed["year"] = parsed["year"] or int(event_day[:4])
        parsed["month"] = parsed["month"] or int(event_day[5:7])
    return detail_from_parts(parsed)


def marriage_birth_estimates(appearances: dict[str, list[dict]]) -> dict[str, dict]:
    """Conserva só a ocorrência principal, com peso suficiente e leitura vigente."""
    from .contextualizar import _primary_mentions, _review_mention, _span_key
    from .lapidar import _validation_rows

    spouses = {pid: [entry for entry in entries if entry.get("role") in {"spouse_a", "spouse_b"}
                     and entry.get("record_type") == "marriage"]
               for pid, entries in appearances.items()}
    ids = sorted(pid for pid, entries in spouses.items() if entries)
    if not ids:
        return {}
    client = _client()
    candidates = []
    try:
        for pos in range(0, len(ids), 100):
            offset = 0
            while True:
                batch = client.rpc("marriage_birth_candidates", {"person_ids": ids[pos:pos + 100]}).order(
                    "person_id").order("record_id").order("mention_id").range(offset, offset + 499).execute().data or []
                candidates.extend(batch)
                if len(batch) < 500:
                    break
                offset += len(batch)
    except APIError as exc:
        if exc.code in {"PGRST202", "42883"}:
            return {}
        raise
    sources = {(pid, entry["record_id"]) for pid, entries in spouses.items() for entry in entries}
    candidates = [row for row in candidates if (row["person_id"], row["record_id"]) in sources]
    if not candidates:
        return {}

    records = {row["record_id"] for row in candidates}
    pages = sorted({row["page_id"] for row in candidates} | {
        page["id"] for entries in spouses.values() for entry in entries
        if entry["record_id"] in records for page in entry.get("pages") or []
    })
    keys = {_span_key(row["field_name"], row["mention_id"]): row["mention_id"] for row in candidates}
    extra_lines = defaultdict(list)
    for row in _select_in("record_field_mentions", "group_key", sorted(keys), "line_id,group_key"):
        if row.get("line_id"):
            extra_lines[keys[row["group_key"]]].append(row["line_id"])
    line_ids = sorted({row["line_id"] for row in candidates} | {line for group in extra_lines.values() for line in group})
    versions = {row["line_id"]: row["id"] for row in _select_in(
        "line_transcriptions", "line_id", line_ids, "id,line_id,is_current", paginate=True) if row["is_current"]}
    line_rows = _select_in("lines", "id", line_ids, "id,region_id,is_verified")
    regions = {row["id"]: row for row in _select_in(
        "regions", "id", sorted({row["region_id"] for row in line_rows}), "id,record_id,region_type")}
    lines = {row["id"]: {"version": {"id": versions.get(row["id"])}, "validated": bool(row["is_verified"]),
                         **regions.get(row["region_id"], {})} for row in line_rows}
    unverified = [lid for lid, line in lines.items() if not line["validated"]]
    if unverified:
        votes = line_review.line_votes(_validation_rows(unverified), rules.events_for_pages(client, pages, "reading"))
        for lid in unverified:
            lines[lid]["validated"] = rules.validated(votes.get(versions.get(lid), {}))

    context = defaultdict(list)
    for event in rules.events_for_pages(client, pages, "context"):
        if event.get("mention_id"):
            context[event["mention_id"]].append(event)
    by_record = defaultdict(list)
    for row in sorted(candidates, key=lambda item: item["mention_seq"]):
        mid, lid, rid = row["mention_id"], row["line_id"], row["record_id"]
        relevant = {key: lines[key] for key in (lid, *extra_lines[mid])
                    if key in versions and key in lines and lines[key]["record_id"] == rid}
        mention = {**row, "id": mid, "text": row["source_text"],
                   "segments": [{"line_id": key} for key in (lid, *extra_lines[mid])]}
        _, _, status, _, editorial, _ = _review_mention(mention, context[mid], relevant)
        mention.update(status=status, occurrence=editorial.get("occurrence"), occurrence_at=editorial.get("at"))
        by_record[(row["person_id"], rid)].append(mention)

    accepted = defaultdict(list)
    for (pid, _), mentions in by_record.items():
        accepted[pid].extend(item for item in _primary_mentions(mentions, lines).values() if item["status"] == "validated")
    result = {}
    for pid, rows in accepted.items():
        if not rows:
            continue
        earliest = max(row["earliest"] for row in rows)
        latest = min(row["latest"] for row in rows)
        if earliest <= latest:
            result[pid] = {
                "detail": {"anchor": earliest, "precision": "day", "qualifier": "between", "end": latest},
                "sources": [{key: row[key] for key in ("record_id", "mention_id", "age_years")}
                            for row in sorted(rows, key=lambda row: row["record_id"])],
            }
    return result


ROLE_SEX = {
    **dict.fromkeys(("mother", "maternal_grandmother", "paternal_grandmother", "godmother",
                     "spouse_b", "late_wife", "spouse_a_mother", "spouse_b_mother"), "feminino"),
    **dict.fromkeys(("father", "maternal_grandfather", "paternal_grandfather", "godfather", "scribe",
                     "spouse_a", "late_husband", "spouse_a_father", "spouse_b_father"), "masculino"),
}


def sex_from_roles(entries: list[dict]) -> str | None:
    values = {ROLE_SEX[entry["role"]] for entry in entries if entry.get("role") in ROLE_SEX}
    return next(iter(values)) if len(values) == 1 else None


def family_birth_estimate(entries: list[dict], death_claims: dict | None = None) -> dict | None:
    candidates = []
    death_records = [entry for entry in entries if entry.get("record_type") == "death" and entry.get("role") in {"father", "mother"}]
    if death_records and death_claims is None:
        page_groups = _record_pages(sorted({entry["record_id"] for entry in death_records}))
        death_claims, _ = _profile_context_claims([
            {"record_id": rid, "pages": page_groups.get(rid, [])}
            for rid in page_groups], fields={"deceased_name", "event_datetime", "person_age"})
    for entry in death_records:
        claims = (death_claims or {}).get(entry["record_id"], {})
        year = year_for_display((claims.get("event_datetime") or {}).get("date_detail"))
        subject = (claims.get("deceased_name") or {}).get("id")
        ages = {claim.get("age_years") for claim in claims.get("_events", [])
                if claim.get("field_name") == "person_age" and claim.get("subjects") == [subject]}
        if year and len(ages) == 1 and None not in ages and int(year) > next(iter(ages)) + 18:
            age_claim = next(claim for claim in claims["_events"] if claim.get("field_name") == "person_age" and claim.get("age_years") in ages)
            candidates.append((int(year) - next(iter(ages)) - 18, entry["record_id"], age_claim["id"], 18))
    for entry in entries:
        role = entry.get("role") or ""
        kind = entry.get("record_type")
        if role in {"late_wife", "late_husband"} or (role == "referred" and kind in {"baptism", "birth", "death"}):
            continue
        generations = 2 if role.endswith(("grandfather", "grandmother")) else 1 if role else 0
        birth = entry.get("birth_date_detail") or {}
        year = (year_for_display(birth) if kind == "baptism" and birth.get("qualifier") == "on"
                and role in {"father", "mother", "maternal_grandmother", "paternal_grandmother",
                             "maternal_grandfather", "paternal_grandfather"} else None) or entry.get("event_year")
        gap = 18 * generations
        if generations and year and year > gap:
            candidates.append((year - gap, entry["record_id"], entry["mention_id"], gap))
    if not candidates:
        return None
    year, rid, source_mention, gap = min(candidates, key=lambda row: row[:2])
    role = next((entry.get("role") or "" for entry in entries if entry.get("mention_id") == source_mention), "")
    basis = "minimum_age" if role and role not in {"father", "mother"} and not role.endswith(("grandfather", "grandmother")) else "childbirth"
    return {"basis": basis, "detail": {"anchor": f"{year:04d}-01-01", "precision": "year",
                                             "qualifier": "calculated"},
            "sources": [{"record_id": rid, "mention_id": source_mention, "age_years": gap}]}


def consistent_birth_estimate(entries, *estimates, death_claims=None):
    limit = family_birth_estimate(entries, death_claims)
    ceiling = year_for_display(limit["detail"]) if limit else None
    for estimate in estimates:
        year = year_for_display(estimate["detail"]) if estimate else None
        if year is not None and (ceiling is None or year <= ceiling):
            return estimate
    return limit


def death_before(appearances: list[dict]) -> str | None:
    """Limite exclusivo do óbito, documentado pela viuvez no assento."""
    dates = []
    for item in appearances:
        if item["record_type"] == "marriage" and item["role"] in {"late_wife", "late_husband"}:
            try:
                dates.append(date.fromisoformat(item.get("event_date") or ""))
            except ValueError:
                continue
    return min(dates).isoformat() if dates else None


def _last_day_of_period(anchor: date, precision: str) -> date:
    if precision == "year":
        return anchor.replace(month=12, day=31)
    if precision == "month":
        return anchor.replace(day=monthrange(anchor.year, anchor.month)[1])
    return anchor


def _historical_bounds(detail: HistoricalDate) -> tuple[date | None, date | None]:
    """Extremos inclusivos para comparar as datas sem alargar a evidência."""
    anchor = detail.anchor
    if not anchor or detail.qualifier == "broad":
        return None, None
    if detail.qualifier == "before":
        return None, anchor - timedelta(days=1)
    if detail.qualifier == "after":
        last = _last_day_of_period(anchor, detail.precision)
        return last + timedelta(days=1), None
    if detail.qualifier == "between" and detail.end:
        return anchor, _last_day_of_period(detail.end, detail.end_precision or detail.precision)
    return anchor, _last_day_of_period(anchor, detail.precision)


def _project_death(birth: HistoricalDate) -> HistoricalDate | None:
    def shift(anchor: date) -> date:
        year = anchor.year + PRESUMED_DEATH_AGE
        return anchor.replace(year=year, day=min(anchor.day, monthrange(year, anchor.month)[1]))

    if not birth.anchor or birth.qualifier == "broad":
        return None
    anchor = shift(birth.anchor)
    if birth.qualifier in {"before", "after", "between"}:
        return HistoricalDate(anchor=anchor, precision=birth.precision, qualifier=birth.qualifier,
                              end=shift(birth.end) if birth.end else None, end_precision=birth.end_precision)
    if birth.precision == "month":
        return HistoricalDate(anchor=anchor, precision="month", qualifier="calculated")
    return HistoricalDate(anchor=date(anchor.year, 1, 1), precision="year", qualifier="calculated")


def presumed_death(birth_detail: dict | None, birth_estimate: dict | None, limit: str | None,
                   timeline: list[dict]) -> dict | None:
    """Projeção por idade, sujeita ao que se sabe que a pessoa viveu."""
    basis = "birth_date" if birth_detail else "birth_estimate"
    origin = birth_detail or (birth_estimate or {}).get("detail")
    if not origin:
        return None
    try:
        projection = _project_death(HistoricalDate.model_validate(origin))
        if projection is None:
            return None
        lower, upper = _historical_bounds(projection)
        last_living = None
        # A pessoa é participante do seu batismo ou de seu casamento no dia do ato.
        for event in timeline:
            if event["kind"] in {"baptism", "marriage"} and event.get("date_detail"):
                detail = HistoricalDate.model_validate(event["date_detail"])
                if detail.qualifier in {"on", "after", "between"}:
                    earliest, _ = _historical_bounds(detail)
                    if earliest and (not last_living or earliest > last_living):
                        last_living = earliest
        deadline = date.fromisoformat(limit) if limit else None
    except (ValueError, OverflowError):
        return None

    # Óbito por viuvez é estritamente anterior ao casamento. A presença em um ato
    # permite óbito no mesmo dia, mas torna incompatível uma estimativa anterior.
    earliest = max(filter(None, (lower, last_living)), default=None)
    latest = min(filter(None, (upper, deadline - timedelta(days=1) if deadline and deadline > date.min else None)),
                 default=None)
    if deadline == date.min or (earliest and latest and earliest > latest):
        return None
    if (earliest, latest) != (lower, upper):
        # No recorte por fontes, preserva-se a precisão do período original nos
        # extremos que não mudaram. Um dia isolado não é uma estimativa útil.
        if earliest and earliest == latest:
            return None
        if earliest and latest:
            start_precision = projection.precision if earliest == lower else "day"
            end_precision = (projection.end_precision or projection.precision) if latest == upper else "day"
            end = latest
            if end_precision == "year":
                end = end.replace(month=1, day=1)
            elif end_precision == "month":
                end = end.replace(day=1)
            projection = HistoricalDate(anchor=earliest, precision=start_precision, qualifier="between",
                                        end=end, end_precision=end_precision)
        elif deadline:
            projection = HistoricalDate(anchor=deadline, qualifier="before")
        elif last_living:
            # A pessoa pode falecer no mesmo dia em que foi vista viva. O campo
            # "depois de" é estrito e excluiria indevidamente essa possibilidade.
            return None
    return {"detail": projection.model_dump(mode="json", exclude_none=True), "assumed_age": PRESUMED_DEATH_AGE,
            "basis": basis}


def documented_dates(person: dict, appearances: list[dict]) -> list[str]:
    """Completa os dados vitais com as ocorrências em que a pessoa é a referida."""
    sources = []
    for entry in appearances:
        if entry["role"] != "referred" or entry["record_type"] not in {"baptism", "death"}:
            continue
        dates = [("birth", entry.get("birth_date_detail") or detail_from_parts(parse_pt_datetime(entry.get("birth_as_written"))),
                  entry.get("birth_place_as_written"))]
        if entry["record_type"] == "death":
            dates.append(("death", entry.get("date_detail"), entry.get("place")))
        if entry["record_type"] == "baptism" and not person.get("sex") and entry.get("documented_sex") in {"masculino", "feminino"}:
            person["sex"] = entry["documented_sex"]
        for key, detail, place in dates:
            if not detail or person.get(f"{key}_date_detail"):
                continue
            existing = person.get(f"{key}_date")
            exact = exact_iso_day(detail)
            if existing and existing != exact:
                continue
            person[f"{key}_date_detail"] = detail
            person[f"{key}_date"] = exact
            if not person.get(f"{key}_place"):
                person[f"{key}_place"] = place
            sources.append(entry["mention_id"])
    return sources


def _place_names(place_ids: list[str]) -> dict[str, str]:
    rows = _select_in("places", "id", place_ids, "id,name") if place_ids else []
    return {row["id"]: row.get("name") for row in rows}


def _serialize_person(person: dict, appearances: list[dict],
                      place_names: dict[str, str]) -> dict:
    start, end, estimated = _lifespan(person)
    return {
        "id": person["id"],
        "name": person.get("name"),
        "birth_date": person.get("birth_date"),
        "death_date": person.get("death_date"),
        "birth_year": year_for_display(person.get("birth_date_detail")) or _year(person.get("birth_date")),
        "death_year": year_for_display(person.get("death_date_detail")) or _year(person.get("death_date")),
        "birth_date_detail": person.get("birth_date_detail") or day_detail(person.get("birth_date")),
        "death_date_detail": person.get("death_date_detail") or day_detail(person.get("death_date")),
        "birth_place": person.get("birth_place"),
        "birth_place_id": person.get("birth_place_id"),
        "birth_place_name": place_names.get(person.get("birth_place_id") or ""),
        "notes": person.get("notes"),
        "lifespan_start": start,
        "lifespan_end": end,
        "lifespan_estimated": estimated,
        "appearances_count": len(appearances),
        "status": _status(person),
    }


@router.get("")
def list_persons(q: str | None = Query(None),
                 place_id: str | None = Query(None),
                 year: int | None = Query(None)) -> list[dict]:
    """Lista pessoas com faixa vital e contagem de aparições.

    year: filtra pessoas potencialmente vivas naquele ano (nascimento <= ano
    <= óbito/presunção). place_id: filtra por local de nascimento OU por
    paróquia de algum registro onde aparece.
    """
    client = _client()
    rows = client.table("persons").select("*").order("name").execute().data or []
    if not rows:
        return []

    appearances = _appearances([row["id"] for row in rows])
    place_ids = {row.get("birth_place_id") for row in rows if row.get("birth_place_id")}
    for entries in appearances.values():
        for entry in entries:
            if entry.get("parish_id"):
                place_ids.add(entry["parish_id"])
    place_names = _place_names(sorted(place_ids))

    result = []
    for person in rows:
        entries = appearances.get(person["id"], [])
        if not entries:
            continue
        if place_id:
            linked = person.get("birth_place_id") == place_id or any(
                e.get("parish_id") == place_id for e in entries)
            if not linked:
                continue
        if year is not None:
            start, end, _ = _lifespan(person)
            # sem datas: inclui só se tiver aparência no ano
            alive = (start is not None and end is not None
                     and start <= year <= end)
            has_event = any(e.get("event_year") == year for e in entries)
            if not (alive or has_event):
                continue
        result.append(_serialize_person(person, entries, place_names))
    return result


_MISSING_NAME_SCHEMA = {"PGRST205", "42P01", "42703", "PGRST204"}


def _variant_rows(column: str, keys: list[str]) -> list[dict]:
    if not keys:
        return []
    try:
        return _select_in("person_name_variant_catalog", column, keys)
    except APIError as exc:
        if exc.code not in _MISSING_NAME_SCHEMA:
            raise
        try:
            return _select_in("person_name_variants", column, keys)
        except APIError as fallback:
            if fallback.code not in _MISSING_NAME_SCHEMA:
                raise
            return []


def _catalog(names: list[str]) -> NameCatalog:
    words = {word for name in names for word in name_tokens(name)}
    keys = sorted({key(form) for word in words for form in (word, word.rstrip(".")) for key in (spelling_key, name_key)})
    rows = [*_variant_rows("variant_key", keys), *_variant_rows("standard_key", keys)]
    return NameCatalog(list({(row["name_kind"], row["variant_key"]): row for row in rows}.values()))


def _name_parts(person_ids: list[str]) -> dict[str, list[dict]]:
    try:
        rows = _select_in("person_name_parts", "person_id", person_ids, "person_id,position,written,name_kind,variant_key",
                          paginate=True, order_columns=("person_id", "position"))
    except APIError as exc:
        if exc.code in _MISSING_NAME_SCHEMA:
            return {}
        raise
    grouped = defaultdict(list)
    for part in sorted(rows, key=lambda part: part["position"]):
        grouped[part["person_id"]].append(part)
    return grouped


def _directory_pattern(query: str) -> str | None:
    words = name_tokens(query)
    if not words:
        return None
    words = [word for word in words if name_key(word) not in CONNECTORS] or words
    keys = {key(word) for word in words for key in (spelling_key, name_key)}
    matched = _variant_rows("variant_key", sorted(keys))
    groups: dict[str, set[tuple[str, str]]] = {}
    for row in matched:
        groups.setdefault(row["variant_key"], set()).add((row["name_kind"], row["standard_key"]))
    standard_keys = {key for matches in groups.values() for _, key in matches}
    variants = _variant_rows("standard_key", sorted(keys | standard_keys))
    by_standard: dict[tuple[str, str], set[str]] = {}
    for row in variants:
        by_standard.setdefault((row.get("name_kind", "given"), row["standard_key"]), set()).update(
            (row["variant"], row["standard_name"], row["variant_key"], row["standard_key"]))
    segments = []
    for word in words:
        key = name_key(word)
        word_groups = groups.get(key, set()) | groups.get(spelling_key(word), set())
        alternatives = {variant for group, names in by_standard.items()
                        if group[1] == key or group in word_groups for variant in names}
        if alternatives:
            segments.append(r"\m(" + "|".join(map(re.escape, sorted(alternatives | {word}))) + r")\M")
        else:
            segments.append(re.escape(word))
    optional_connector = r"[^[:alnum:]]+(?:(?:de|da|do|das|dos|e)[^[:alnum:]]+)?"
    return optional_connector.join(segments)


def _directory_birthplace(person: dict, entries: list[dict], claims_by_record: dict,
                          contextual_fields: dict, contents: dict) -> tuple[str | None, str | None]:
    if person.get("birth_place_id") or person.get("birth_place"):
        return person.get("birth_place_id"), person.get("birth_place")
    candidates = []
    for entry in entries:
        rid, kind, role = entry["record_id"], entry["record_type"], entry["role"]
        claims = claims_by_record.get(rid, {})
        content = contents.get(rid, {})
        identity = claims.get(_VITAL_ROLES.get((kind, role))) or {}
        subject = entry.get("context_mention_id")
        if not subject and _place_key(identity.get("text")) == _place_key(entry["name_as_written"]):
            subject = identity.get("id")
        for claim in claims.get("_person_attributes", []):
            if claim["field_name"] == "person_birth_place" and subject in claim["subjects"]:
                candidates.append((0, claim.get("place_id"), claim.get("text")))
        detail_role = _DETAIL_ROLES.get((kind, role))
        field = ("birth_place" if role == "referred" and kind in {"baptism", "death"}
                 else f"{detail_role}_origin" if detail_role else None)
        if not field:
            continue
        claim = claims.get(field, {})
        if claim and identity.get("id") == subject:
            candidates.append((1, claim.get("place_id"), claim.get("text")))
        elif entry.get("is_verified") and field not in contextual_fields.get(rid, set()):
            literal = content.get(field) or (
                content.get("deceased_birth_place") if kind == "death" and role == "referred" else None)
            if re.search(r"\b(?:[nd]['’]?esta) fregue[sz]ia\b", _place_key(literal)):
                candidates.append((2, content.get("parish_id"), content.get("parish") or literal))
            else:
                candidates.append((2, None, literal))
    return next(((pid, label) for _, pid, label in sorted(candidates, key=lambda item: (item[0], not item[1]))
                 if pid or label), (None, None))


def _directory_fathers(grouped: dict, contents: dict) -> dict:
    parent_roles = {
        ("baptism", "referred"): "father", ("death", "referred"): "father",
        ("marriage", "spouse_a"): "spouse_a_father", ("marriage", "spouse_b"): "spouse_b_father",
        ("baptism", "father"): "paternal_grandfather", ("baptism", "mother"): "maternal_grandfather",
    }
    by_record = defaultdict(list)
    records = {entry["record_id"] for entries in grouped.values() for entry in entries
               if (entry["record_type"], entry["role"]) in parent_roles}
    roles = set(parent_roles.values())
    for row in _select_in("record_persons", "record_id", sorted(records), "record_id,person_id,role,name", paginate=True):
        if row.get("person_id") and row.get("name") and row.get("role") in roles:
            by_record[row["record_id"]].append(row)
    result = {}
    for pid, entries in grouped.items():
        matches = defaultdict(list)
        for entry in entries:
            rid, kind, role = entry["record_id"], entry["record_type"], entry["role"]
            parent_role = parent_roles.get((kind, role))
            if kind == "baptism":
                condition = historical_birth_status(contents.get(rid, {}).get("legitimacy_status"))
                if condition == "exposed" or (condition == "natural" and role in {"referred", "father"}):
                    continue
            for row in by_record.get(rid, []):
                if row["role"] == parent_role and row["person_id"] != pid:
                    matches[row["person_id"]].append(row["name"])
        if len(matches) == 1:
            father_id, names = next(iter(matches.items()))
            result[pid] = (father_id, max(names, key=lambda name: (len(name), name)))
    return result


def person_name_summaries(person_ids: list[str], user: User, *, vital_dates: bool = False,
                          directory_cards: bool = False) -> list[dict]:
    """Nomes e dados compactos para a busca e para os cartões de parentesco."""
    if not person_ids:
        return []
    columns = "id,person_id,record_id,role,name"
    if directory_cards:
        columns += ",context_mention_id"
    mentions = _select_in("record_persons", "person_id", person_ids, columns, paginate=True)
    record_ids = sorted({row["record_id"] for row in mentions if row.get("record_id")})
    visible = visible_record_ids(user, record_ids)
    available = {row["id"]: row for row in _select_in("records", "id", sorted(visible), "id,record_type,is_verified")}
    grouped = defaultdict(list)
    limited = set()
    for row in mentions:
        source = available.get(row["record_id"])
        if not source:
            limited.add(row["person_id"])
            continue
        if not (row.get("name") or "").strip():
            continue
        grouped[row["person_id"]].append({**source, "record_id": row["record_id"], "mention_id": row["id"],
                                          "name_as_written": row["name"], "role": row["role"],
                                          "context_mention_id": row.get("context_mention_id")})
    people = _select_in("person_profiles", "id", sorted(grouped))
    # Os cartões de família precisam das datas do próprio assento, não só
    # dos campos materializados em persons. A consulta permanece em lote e
    # restrita às fontes visíveis (inclusive para perfis com acesso parcial).
    vital_contents = _record_contents(sorted({entry["record_id"]
        for entries in grouped.values() for entry in entries})) if vital_dates else {}
    vital_entries = {}
    death_claims = {}
    card_claims, card_fields = {}, {}
    if vital_dates:
        death_ids = sorted({entry["record_id"] for entries in grouped.values() for entry in entries
                            if entry["record_type"] == "death"})
        if directory_cards:
            ids = sorted(visible)
            page_groups = _record_pages(ids)
            card_claims, card_fields = _profile_context_claims(
                [{"record_id": rid, "pages": page_groups.get(rid, [])} for rid in ids],
                fields=set(rules.CONTEXT_NAME_FIELDS) | {"birth_datetime", "birth_place", "person_birth_place",
                    "event_datetime", "person_age", "deceased_gender", "baptized_gender"} |
                    {f"{role}_origin" for role in _DETAIL_ROLES.values()})
            death_claims = card_claims
        elif death_ids:
            page_groups = _record_pages(death_ids)
            death_claims, _ = _profile_context_claims(
                [{"record_id": rid, "pages": page_groups.get(rid, [])} for rid in death_ids],
                fields={"deceased_name", "deceased_gender", "event_datetime", "person_age"})
        for pid, rows in grouped.items():
            vital_entries[pid] = []
            for entry in rows:
                content = vital_contents.get(entry["record_id"])
                if not content:
                    continue
                detail = record_date_detail(content)
                claims = card_claims.get(entry["record_id"], {})
                detail = (claims.get("event_datetime") or {}).get("date_detail") or detail
                vital_entries[pid].append({**entry, "date_detail": detail,
                    "event_year": year_for_display(detail),
                    "event_date": exact_iso_day(detail),
                    "birth_date_detail": (claims.get("birth_datetime") or {}).get("date_detail") or record_birth_detail(content, detail),
                    "documented_sex": (claims.get("baptized_gender") or {}).get("documented_sex") or content.get("baptized_gender")})
    # Só consultar as idades de casamento quando ainda falta um nascimento.
    # A árvore carrega vários parentes por ramo; manter essa etapa em lote.
    marriage_candidates = {p["id"]: grouped[p["id"]] for p in people if vital_dates
        and (p["id"] in limited or not (p.get("birth_date") or p.get("birth_date_detail")))
        and not any(entry["role"] == "referred" and entry["record_type"] in {"baptism", "death"}
                    and entry.get("birth_date_detail") for entry in vital_entries[p["id"]])}
    marriage_estimates = marriage_birth_estimates(marriage_candidates) if marriage_candidates else {}
    baptism_sources = {
        person["id"]: [entry["record_id"] for entry in grouped[person["id"]]
                       if entry["record_type"] == "baptism" and entry["role"] == "referred"]
        for person in people if not person.get("sex") or person["id"] in limited
    }
    baptism_sexes = {row["record_id"]: row["baptized_gender"] for row in _select_in(
        "baptism_record_content", "record_id", sorted({rid for ids in baptism_sources.values() for rid in ids}),
        "record_id,baptized_gender", order_columns=("record_id",))
        if row.get("baptized_gender") in {"feminino", "masculino"}}
    selected = []
    for person in people:
        source = {"id": person["id"]} if person["id"] in limited else dict(person)
        historical, alternatives = primary_names(source, grouped[person["id"]])
        if historical:
            if directory_cards:
                place_id, place = _directory_birthplace(source, grouped[person["id"]], card_claims, card_fields, vital_contents)
                source.update(birth_place_id=place_id, birth_place=place)
            source["public_id"] = person.get("public_id")
            if vital_dates:
                entries = vital_entries[person["id"]]
                documented_dates(source, entries)
                birth_detail = source.get("birth_date_detail") or day_detail(source.get("birth_date"))
                age_estimate = None
                for entry in entries:
                    if entry["record_type"] != "death" or entry["role"] != "referred":
                        continue
                    claims = death_claims.get(entry["record_id"], {})
                    subject = (claims.get("deceased_name") or {}).get("id")
                    event_year = year_for_display((claims.get("event_datetime") or {}).get("date_detail"))
                    ages = [claim for claim in claims.get("_events", []) if claim["field_name"] == "person_age"
                            and claim.get("subjects") == [subject] and claim.get("age_years") is not None]
                    if event_year and len(ages) == 1 and int(event_year) > ages[0]["age_years"]:
                        year = int(event_year) - ages[0]["age_years"]
                        age_estimate = {"basis": "death_age", "detail": {"anchor": f"{year:04d}-01-01",
                            "precision": "year", "qualifier": "about"}, "sources": [{"record_id": entry["record_id"],
                            "mention_id": ages[0]["id"], "age_years": ages[0]["age_years"]}]}
                estimate = None if birth_detail else consistent_birth_estimate(
                    entries, age_estimate, marriage_estimates.get(person["id"]), death_claims=death_claims)
                limit = death_before(entries)
                # Não transformar uma morte mencionada, mas ainda sem data legível,
                # em uma estimativa de idade. Os valores documentados ficam separados.
                death_record = any(entry["record_type"] == "death" and entry["role"] == "referred"
                                   for entry in grouped[person["id"]])
                living_events = [{"kind": entry["record_type"], "date_detail": entry["date_detail"]}
                                 for entry in entries if (entry["record_type"], entry["role"]) in {
                                     ("baptism", "referred"), ("marriage", "spouse_a"), ("marriage", "spouse_b")}]
                source.update(birth_estimate=estimate, death_before=limit,
                              death_estimate=None if source.get("death_date_detail") or source.get("death_date") or death_record
                              else presumed_death(birth_detail, estimate, limit, living_events))
            declared = {baptism_sexes[rid] for rid in baptism_sources.get(person["id"], []) if rid in baptism_sexes}
            death_sexes = {(death_claims.get(entry["record_id"], {}).get("deceased_gender") or {}).get("documented_sex")
                           for entry in grouped[person["id"]] if entry["record_type"] == "death" and entry["role"] == "referred"}
            death_sexes.discard(None)
            sex = source.get("sex") or (next(iter(death_sexes)) if len(death_sexes) == 1 else None) or (next(iter(declared)) if len(declared) == 1 else None)
            selected.append(({**source, "sex": sex or sex_from_roles(grouped[person["id"]])},
                             historical, alternatives))
    fathers = _directory_fathers(grouped, vital_contents) if directory_cards else {}
    catalog = _catalog([historical for _, historical, _ in selected] + [name for _, name in fathers.values()])
    parts = _name_parts(sorted(set(grouped) | {pid for pid, _ in fathers.values()}))
    surnames = {person["id"]: infer_family_surname(
        catalog.parts(historical, parts.get(person["id"], [])), catalog.parts(father_name, parts.get(father_id, [])))
        for person, historical, _ in selected if person["id"] in fathers
        for father_id, father_name in [fathers[person["id"]]]}
    place_names = _place_names(sorted({person["birth_place_id"] for person, _, _ in selected
                                      if directory_cards and person.get("birth_place_id")}))
    return [{**{key: person.get(key) for key in ("id", "public_id", "birth_date", "death_date", "sex", "birth_date_detail", "death_date_detail")},
             **({key: person.get(key) for key in ("birth_estimate", "death_before", "death_estimate")} if vital_dates else {}),
             **({"paternal_surname": surnames.get(person["id"]),
                 "birth_place": place_names.get(person["birth_place_id"]) or person["birth_place"]} if directory_cards else {}),
             "name": historical, "historical_name": historical, "name_variations": alternatives,
             "standard_name": catalog.compose(historical, catalog.parts(historical, parts.get(person["id"], [])))}
            for person, historical, alternatives in selected]


@router.get("/directory")
def directory(q: str = Query("", max_length=120), user: User = Depends(current_user), cards: bool = False) -> list[dict]:
    if re.fullmatch(r"[A-Z0-9]{8}", q.strip().upper()):
        matches = _client().table("persons").select("id").eq("public_id", q.strip().upper()).limit(1).execute().data or []
        if matches:
            summaries = person_name_summaries([matches[0]["id"]], user, vital_dates=cards, directory_cards=cards)
            if summaries:
                return summaries
    pattern = _directory_pattern(q) if q.strip() else None
    ids = set()
    start = 0
    while len(ids) < 50:
        query = _client().table("record_persons").select("id,name,person_id,record_id").not_.is_("person_id", "null")
        if pattern:
            query = query.filter("name", "imatch", pattern)
        elif q.strip():
            return []
        rows = query.order("name").order("id").range(start, start + 99).execute().data or []
        visible = visible_record_ids(user, sorted({row["record_id"] for row in rows}))
        ids.update(row["person_id"] for row in rows if row["record_id"] in visible)
        if len(rows) < 100:
            break
        start += len(rows)
    if pattern and len(ids) < 50:
        # A versão composta também encontra nomes repartidos entre linhas.
        start = 0
        while len(ids) < 50:
            rows = (_client().table("documentary_name_search").select("id,record_id,person_id")
                    .not_.is_("person_id", "null").filter("search_name", "imatch", pattern)
                    .order("id").range(start, start + 99).execute().data or [])
            visible = visible_record_ids(user, sorted({row["record_id"] for row in rows}))
            ids.update(row["person_id"] for row in rows if row["record_id"] in visible)
            if len(rows) < 100:
                break
            start += len(rows)
    if pattern and is_workspace_admin(user):
        # A grafia histórica escolhida pela administração pode não aparecer literalmente num assento.
        rows = (_client().table("persons").select("id").filter("name", "imatch", pattern)
                .order("name").order("id").limit(50).execute().data or [])
        ids.update(row["id"] for row in rows)
    summaries = person_name_summaries(sorted(ids), user, vital_dates=cards, directory_cards=cards)
    return sorted(summaries, key=lambda row: (row["name"].casefold(), row["id"]))[:50]


class NameVariantIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    variant: str = Field(min_length=1, max_length=80, pattern=r"^[^\W\d_]+(?:[-’'][^\W\d_]+)*[’'°.]*$")
    standard_name: str = Field(min_length=1, max_length=80, pattern=r"^[^\W\d_]+(?:[-’'][^\W\d_]+)*[’'°.]*$")
    name_kind: Literal["given", "surname", "connector", "title"] = "given"


@router.get("/name-variants")
def name_variants(offset: int = Query(0, ge=0)) -> list[dict]:
    for table in ("person_name_variant_catalog", "person_name_variants"):
        try:
            return (_client().table(table).select("name_kind,variant_key,variant,standard_key,standard_name")
                    .order("standard_name").order("variant_key").order("name_kind")
                    .range(offset, offset + 49).execute().data or [])
        except APIError as exc:
            if exc.code not in _MISSING_NAME_SCHEMA:
                raise
    raise HTTPException(503, "O cadastro de variantes requer as migrações 066 e 067.")


def _variant_payload(payload: NameVariantIn) -> dict:
    row = payload.model_dump()
    key = spelling_key(payload.variant)
    old = next((item for item in _variant_rows("variant_key", sorted({key, name_key(payload.variant)}))
                if item["name_kind"] == payload.name_kind and spelling_key(item["variant"]) == key), None)
    row.update(variant_key=old["variant_key"] if old else key, standard_key=name_key(payload.standard_name))
    return row


def _store_spelling(payload: NameVariantIn, replace: bool) -> dict:
    row = _variant_payload(payload)
    try:
        return _client().rpc("save_name_spelling", {
            "p_kind": row["name_kind"], "p_variant": row["variant"], "p_key": row["variant_key"],
            "p_standard": row["standard_name"], "p_replace": replace,
        }).execute().data[0]
    except APIError as exc:
        if exc.code == "23505":
            raise HTTPException(409, "Já existe uma variante cadastrada para essa grafia.") from exc
        if exc.code == "23514":
            raise HTTPException(422, "Confira a grafia e a forma padrão já cadastrada.") from exc
        raise


@router.post("/name-variants", status_code=201)
def add_name_variant(payload: NameVariantIn, user: User = Depends(current_user)) -> dict:
    _require_identity_editor(user)
    return _store_spelling(payload, False)


@router.put("/name-variants")
def save_name_variant(payload: NameVariantIn, user: User = Depends(current_user)) -> dict:
    _require_identity_editor(user)
    return _store_spelling(payload, True)


class OtherEventIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    label: str = Field(min_length=1, max_length=120)
    date: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    date_detail: HistoricalDate | None = None
    place: str | None = Field(None, max_length=300)


class ProfileIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=250)
    sex: Literal["masculino", "feminino"] | None = None
    married_name: str | None = Field(None, max_length=250)
    alternative_names: list[str] = Field(default_factory=list, max_length=30)
    familysearch_id: str | None = Field(None, pattern=r"^[A-Z0-9]{4}-[A-Z0-9]{3}$")
    birth_date: date | None = None
    death_date: date | None = None
    birth_date_detail: HistoricalDate | None = None
    death_date_detail: HistoricalDate | None = None
    birth_place: str | None = Field(None, max_length=300)
    death_place: str | None = Field(None, max_length=300)
    vital_source_ids: list[UUID] = Field(default_factory=list, max_length=50)
    other_events: list[OtherEventIn] = Field(default_factory=list, max_length=30)


class IdentityLinkIn(BaseModel):
    person_id: UUID | None


class NamePartIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    written: str = Field(min_length=1, max_length=80, pattern=r"^[^\W\d_]+(?:[-’'][^\W\d_]+)*[’'°.]*$")
    name_kind: Literal["given", "surname", "connector", "title"]


@router.put("/{person_id}/name-parts")
def save_name_parts(person_id: UUID, parts: list[NamePartIn] = Body(max_length=40),
                    user: User = Depends(current_user)) -> dict:
    _require_identity_editor(user)
    pid = str(person_id)
    person = person_name_summaries([pid], user)
    if not person:
        raise HTTPException(404, "Pessoa não encontrada.")
    tokens = name_tokens(person[0]["historical_name"])
    if parts and [part.written for part in parts] != tokens:
        raise HTTPException(422, "Classifique os termos do nome do perfil na ordem em que aparecem.")
    try:
        catalog = _catalog([person[0]["historical_name"]])
        _client().rpc("replace_person_name_parts", {"person": pid, "parts": [
            {**part.model_dump(), "variant_key": (catalog.lookup(part.written, part.name_kind) or {}).get("variant_key")}
            for part in parts
        ]}).execute()
    except APIError as exc:
        if exc.code in {"PGRST202", "42883"}:
            raise HTTPException(503, "A composição do nome requer a migração 067.") from exc
        if exc.code == "23514" and any(part.name_kind == "title" for part in parts):
            raise HTTPException(503, "A classificação de títulos requer a migração 075.") from exc
        raise
    return get_person(pid, user)


def _require_identity_editor(user: User) -> None:
    if not is_workspace_admin(user):
        raise HTTPException(403, "A edição de perfis e grafias exige administração.")


@router.patch("/{person_id}")
def update_person(person_id: UUID, payload: ProfileIn, user: User = Depends(current_user)) -> dict:
    _require_identity_editor(user)
    pid = str(person_id)
    values = payload.model_dump(mode="json", exclude_unset=True)
    current = person_name_summaries([pid], user)
    if not current:
        raise HTTPException(404, "Pessoa sem uma ocorrência localizada.")
    if payload.name == current[0]["historical_name"]:
        values.pop("name", None)
    else:
        values["historical_name_override"] = payload.name
    for key in ("birth", "death"):
        column, legacy = f"{key}_date_detail", f"{key}_date"
        if column in values:
            detail = getattr(payload, column)
            values[column] = detail.model_dump(mode="json", exclude_none=True) if detail else None
            values[legacy] = exact_iso_day(values[column])
        elif legacy in values:
            values[column] = day_detail(values[legacy])
    if values.get("birth_date") and values.get("death_date") and values["birth_date"] > values["death_date"]:
        raise HTTPException(422, "O nascimento deve ser anterior ou igual ao óbito.")
    try:
        for event in values.get("other_events") or []:
            if event.get("date_detail"):
                event["date"] = exact_iso_day(event["date_detail"])
            elif event.get("date"):
                date.fromisoformat(event["date"])
    except ValueError as exc:
        raise HTTPException(422, "Informe uma data válida para o evento.") from exc
    source_ids = {str(source) for source in payload.vital_source_ids}
    if source_ids:
        linked = _select_in("record_persons", "id", sorted(source_ids), "id,person_id")
        if {row["id"] for row in linked if row["person_id"] == pid} != source_ids:
            raise HTTPException(422, "Escolha fontes vinculadas a esta pessoa.")
    try:
        if not values:
            return get_person(pid, user)
        rows = _client().rpc("save_person_profile", {"pid": pid, "patch": values}).execute().data
    except APIError as exc:
        if exc.code == "23505":
            raise HTTPException(409, "Verifique se há nomes, fontes ou ID do FamilySearch repetidos.") from exc
        if str(exc.code).startswith(("22", "23")):
            raise HTTPException(422, "Confira a cronologia, as grafias e as fontes do perfil.") from exc
        raise
    if not rows:
        raise HTTPException(404, "Pessoa não encontrada.")
    from .village import invalidate_cache
    invalidate_cache(str(user.id))
    return get_person(pid, user)


@router.put("/{person_id}/appearances/{mention_id}")
def link_appearance(person_id: UUID, mention_id: UUID, payload: IdentityLinkIn,
                    user: User = Depends(current_user)) -> dict:
    _require_identity_editor(user)
    client = _client()
    if payload.person_id:
        target = str(payload.person_id)
        if not person_name_summaries([target], user):
            raise HTTPException(404, "Perfil de destino não encontrado.")
    else:
        current = client.table("record_persons").select("name").eq(
            "id", str(mention_id)).eq("person_id", str(person_id)).limit(1).execute().data
        if not current:
            raise HTTPException(409, "A ocorrência mudou. Atualize o perfil antes de vincular.")
        target = str(uuid5(mention_id, "separate-person"))
        client.table("persons").upsert({"id": target, "name": current[0]["name"]},
                                       on_conflict="id", ignore_duplicates=True).execute()
    rows = client.table("record_persons").update({"person_id": target}).eq(
        "id", str(mention_id)).eq("person_id", str(person_id)).execute().data
    if not rows:
        raise HTTPException(409, "A ocorrência mudou. Atualize o perfil antes de vincular.")
    from .village import invalidate_cache
    invalidate_cache(str(user.id))
    return {"person_id": target}


def _family(person_id: str, appearances: list[dict], user: User | None = None) -> dict:
    record_ids = sorted({item["record_id"] for item in appearances if item.get("record_id")
                         and item["record_type"] in {"baptism", "marriage", "death"}})
    rows = _select_in("record_persons", "record_id", record_ids, "record_id,person_id,role,name")
    by_record: dict[str, list[dict]] = {}
    for row in rows:
        by_record.setdefault(row["record_id"], []).append(row)
    groups: dict[str, dict[str, dict]] = {key: {} for key in ("parents", "grandparents", "partners", "children", "siblings")}
    parent_roles: dict[str, set[str]] = defaultdict(set)
    for entry in appearances:
        role, kind = entry["role"], entry["record_type"]
        condition = historical_birth_status((entry.get("_content") or {}).get("legitimacy_status"))
        if kind == "baptism" and (condition == "exposed" or condition == "natural" and role == "father"):
            continue
        for row in by_record.get(entry["record_id"], []):
            related, other = row["person_id"], row["role"]
            if not related or related == person_id:
                continue
            group = None
            parent_role = None
            if kind == "death" and role == "referred" and other in {"father", "mother", "late_wife", "late_husband"}:
                group = "parents" if other in {"father", "mother"} else "partners"
                parent_role = other if group == "parents" else None
            elif kind == "baptism" and role == "referred":
                if condition == "natural" and other in {"father", "paternal_grandfather", "paternal_grandmother"}:
                    continue
                if other in {"father", "mother", "parent"}:
                    group = "parents"
                    parent_role = other
                elif (other or "").endswith(("grandfather", "grandmother")):
                    group = "grandparents"
            elif kind == "baptism" and role in {"father", "mother"} and other == "referred":
                group = "children"
            elif kind == "baptism" and role in {"father", "mother"} and other in {
                f"{'paternal' if role == 'father' else 'maternal'}_grandfather",
                f"{'paternal' if role == 'father' else 'maternal'}_grandmother",
            }:
                group = "parents"
                parent_role = other.split("_grand", 1)[1]
            elif kind == "marriage" and role in {"spouse_a", "spouse_b"} and other in {"spouse_a", "spouse_b"}:
                group = "partners"
            elif kind == "marriage" and role in {"spouse_a", "spouse_b"} and other in {f"{role}_father", f"{role}_mother", f"{role}_parent"}:
                group = "parents"
                parent_role = other.removeprefix(f"{role}_")
            elif kind == "marriage" and other in {"spouse_a", "spouse_b"} and role in {f"{other}_father", f"{other}_mother"}:
                group = "children"
            elif kind == "marriage" and (role, other) in {
                ("spouse_a", "late_wife"), ("late_wife", "spouse_a"),
                ("spouse_b", "late_husband"), ("late_husband", "spouse_b"),
            }:
                group = "partners"
            if group:
                relative = groups[group].setdefault(related, {"id": related, "name": row["name"],
                                                              "role": other, "record_ids": []})
                if entry["record_id"] not in relative["record_ids"]:
                    relative["record_ids"].append(entry["record_id"])
                if group == "partners" and kind == "marriage" and entry.get("event_date"):
                    if other in {"late_wife", "late_husband"}:
                        relative["death_before"] = min(relative.get("death_before") or entry["event_date"], entry["event_date"])
                    elif other in {"spouse_a", "spouse_b"}:
                        relative["marriage_date"] = min(relative.get("marriage_date") or entry["event_date"], entry["event_date"])
                if group == "parents" and parent_role in {"mother", "father"}:
                    parent_roles[related].add(parent_role)
    parent_ids = list(groups["parents"])
    parent_appearances = _appearances(parent_ids, user=user) if user is not None else _appearances(parent_ids)
    for parent_id, entries in parent_appearances.items():
        births = [entry["record_id"] for entry in entries if entry["record_type"] == "baptism"
                  and entry["role"] in {"father", "mother"}]
        for row in _select_in("record_persons", "record_id", births, "record_id,person_id,role,name"):
            related = row["person_id"]
            if row["role"] == "referred" and related and related != person_id and related != parent_id:
                relative = groups["siblings"].setdefault(related, {"id": related, "name": row["name"], "record_ids": []})
                if row["record_id"] not in relative["record_ids"]:
                    relative["record_ids"].append(row["record_id"])
    family = {key: list(value.values()) for key, value in groups.items()}
    for relative in family["parents"]:
        roles = parent_roles[relative["id"]]
        relative["relationship_role"] = next(iter(roles)) if len(roles) == 1 else None
    role_order = {"mother": 0, "father": 1, None: 2}
    family["parents"].sort(key=lambda relative: role_order[relative["relationship_role"]])
    return family


_VITAL_ROLES = {
    ("baptism", "referred"): "baptized_given_name",
    ("marriage", "spouse_a"): "spouse_a_name",
    ("marriage", "spouse_b"): "spouse_b_name",
    ("death", "referred"): "deceased_name",
}
_DETAIL_ROLES = {("death", "father"): "father", ("death", "mother"): "mother",
                 ("baptism", "father"): "father", ("baptism", "mother"): "mother",
                 ("marriage", "spouse_a"): "spouse_a", ("marriage", "spouse_b"): "spouse_b"}
_LIFE_LABELS = {"birth": "Nascimento", "baptism": "Batismo", "marriage": "Casamento", "death": "Óbito",
                "burial": "Sepultamento", "occupation": "Ocupação", "residence": "Residência", "mention": "Menção"}
_EVENT_FIELDS = {*rules.MENTIONED_EVENTS, "person_age"}
_TIMELINE_FIELDS = _EVENT_FIELDS | {"event_datetime", "place", "birth_datetime", "birth_place", "burial_datetime", "legitimacy_status",
                    "father_name", "mother_name", "family_residence", "person_birth_place", "person_residence", "person_occupation",
                    "person_civil_status", "person_burial_place", "person_will", "person_left_children", "person_last_sacraments",
                    "deceased_gender", "baptized_gender", "person_kinship", "person_name"} | set(rules.CONTEXT_NAME_FIELDS) | set(_VITAL_ROLES.values()) | {
    f"{role}_{field}" for role in _DETAIL_ROLES.values() for field in ("origin", "occupation", "residence")
}


def _profile_context_claims(appearances: list[dict], *, fields: set[str] | None = None) -> tuple[dict, dict]:
    """Estado atual das marcações, com a mesma regra de validação de Contextualizar."""
    from .contextualizar import SPAN, _primary_mentions, _review_mention
    from .lapidar import _validation_rows

    record_ids = sorted({item["record_id"] for item in appearances if item.get("record_id")})
    active_fields = _TIMELINE_FIELDS if fields is None else fields
    rows = [row for row in _select_in("record_field_mentions", "record_id", record_ids, paginate=True)
            if row.get("field_name") in active_fields and (row.get("group_key") or "").startswith("ctx:")]
    if not rows:
        return {}, {}
    parts = defaultdict(list)
    mentions = []
    for row in rows:
        if SPAN in row["group_key"]:
            parts[row["group_key"].split(SPAN, 1)[1]].append(row)
        else:
            mentions.append(row)
    ids = sorted({row["line_id"] for row in rows if row.get("line_id")})
    pages = sorted({page["id"] for item in appearances for page in item.get("pages") or []})
    client = _client()
    version_rows, line_rows, context_events = _gather(
        lambda: _select_in("line_transcriptions", "line_id", ids, "id,line_id,is_current", paginate=True),
        lambda: _select_in("lines", "id", ids, "id,region_id,is_verified"),
        lambda: rules.events_for_pages(client, pages, "context"),
    )
    versions = {row["line_id"]: row["id"] for row in version_rows if row["is_current"]}
    regions = {row["id"]: row for row in _select_in("regions", "id", sorted({row["region_id"] for row in line_rows}),
                                                   "id,record_id,region_type")}
    unverified = [row["id"] for row in line_rows if not row["is_verified"]]
    votes = line_review.line_votes(_validation_rows(unverified), rules.events_for_pages(client, pages, "reading")) if unverified else {}
    lines = {row["id"]: {"version": {"id": versions[row["id"]]},
                         "validated": bool(row["is_verified"]) or rules.validated(votes.get(versions[row["id"]], {})),
                         **regions.get(row["region_id"], {})} for row in line_rows if row["id"] in versions}
    by_mention = defaultdict(list)
    for event in context_events:
        if event.get("mention_id"):
            by_mention[event["mention_id"]].append(event)
    known = defaultdict(set)
    candidates = defaultdict(list)
    for row in sorted(mentions, key=lambda item: item.get("seq") or 0):
        mid, rid = row["id"], row["record_id"]
        known[rid].add(row["field_name"])
        segments = [{"line_id": part["line_id"]} for part in [row, *parts[mid]] if part.get("line_id")]
        record_lines = {segment["line_id"]: lines[segment["line_id"]] for segment in segments
                        if lines.get(segment["line_id"], {}).get("record_id") == rid}
        created, _, status, _, editorial, _ = _review_mention({**row, "segments": segments}, by_mention[mid], record_lines)
        if created:
            candidates[rid].append({**row, "status": status,
                                    "occurrence": editorial.get("occurrence"), "occurrence_at": editorial.get("at"),
                                    "related_mention_id": editorial.get("related_mention_id"),
                                    "historical_birth_status": editorial.get("historical_birth_status"),
                                    "documented_sex": editorial.get("documented_sex"),
                                    "subjects": created.get("subjects") or [], "kinship": created.get("kinship"),
                                    "transcription_id": created.get("transcription_id"),
                                    "date_detail": editorial.get("date_detail") or
                                    day_detail(editorial.get("normalized_date"), editorial.get("approximate_time"))})
    validated = {}
    for rid, claims in candidates.items():
        accepted = {claim["id"]: claim for claim in claims if claim["status"] == "validated"}
        fields = {}
        for field, claim in _primary_mentions(claims, lines).items():
            if claim["id"] in accepted:
                related = accepted.get(claim.get("related_mention_id"))
                fields[field] = {**claim, "text": (related or claim)["text"]}
        if active_fields.intersection({"person_birth_place", "person_residence", "person_occupation"}):
            fields["_person_attributes"] = [claim for claim in accepted.values()
                if claim["field_name"] in {"person_birth_place", "person_residence", "person_occupation"} and claim.get("subjects")
                and all(subject in accepted for subject in claim["subjects"])]
        death_attributes = {"person_civil_status", "person_burial_place", "person_will", "person_left_children", "person_last_sacraments"}
        if active_fields & death_attributes:
            fields["_death_attributes"] = [claim for claim in accepted.values()
                if claim["field_name"] in death_attributes and len(claim.get("subjects") or []) == 1
                and claim["subjects"][0] in accepted]
        if "person_kinship" in active_fields:
            fields["_relationships"] = [claim for claim in accepted.values()
                if claim["field_name"] == "person_kinship" and claim.get("kinship")
                and all(subject in accepted for subject in claim.get("subjects", []))]
        if active_fields & _EVENT_FIELDS:
            fields["_events"] = [claim for claim in accepted.values()
                                 if claim["field_name"] in _EVENT_FIELDS and len(claim.get("subjects") or []) == 1
                                 and claim["subjects"][0] in accepted]
        validated[rid] = fields
    return validated, known


def _mentioned_events(claims, subject, event_date):
    if not subject:
        return
    linked = [c for c in claims.get("_events", []) if c["subjects"] == [subject]]
    ages = {c["age_years"] for c in linked if c["field_name"] == "person_age" and c.get("age_years") is not None}
    year = year_for_display(event_date) if event_date and event_date.get("qualifier", "on") == "on" else None
    for claim in linked:
        field = claim["field_name"]
        if field not in rules.MENTIONED_EVENTS:
            continue
        detail = claim.get("date_detail")
        if field == "mentioned_birth" and not detail and year and len(ages) == 1:
            birth = int(year) - next(iter(ages))
            if birth > 0:
                detail = {"anchor": f"{birth:04d}-01-01", "precision": "year", "qualifier": "about"}
        yield claim, detail


def _place_key(value: str | None) -> str:
    return " ".join("".join(ch for ch in unicodedata.normalize("NFKD", value or "") if not unicodedata.combining(ch))
                    .casefold().strip(" .,;").split())


def _life_locations(ids: set[str], labels: set[str]) -> tuple[dict, dict]:
    from .places import _with_parent_names, list_places, place_hierarchy_label

    columns = "id,name,kind,parent_id,freguesia_code,concelho_code,distrito_code"
    rows = _with_parent_names(_select_in("places", "id", sorted(ids), columns))
    by_text = {}
    for label in sorted(labels):
        key = _place_key(label)
        if not key or re.search(r"\b(?:nesta|desta) fregue[sz]ia\b", key):
            continue
        matched = [row for row in rows if _place_key(row.get("name")) == key]
        if not matched:
            # Só candidatos com nome/variante exatos, descartando buscas vagas ou homônimos.
            name = label.split(",")[0].strip()
            exact = _place_key(name)
            if not exact or len(name) > 100:
                continue
            found = list_places(q=name, limit=25)
            matched = [row for row in found if exact in {_place_key(row.get("name")),
                       *(_place_key(alias) for alias in row.get("aliases") or [])}]
            components = [_place_key(part) for part in label.split(",")[1:] if part.strip()]
            if components:
                matched = [row for row in matched if all(part in {
                    _place_key(row.get(key)) for key in ("aldeia_name", "freguesia_name", "concelho_name", "distrito_name")
                } for part in components)]
        identities = {((row.get("kind") or "").removesuffix("_atual"), row.get("freguesia_code") or row["id"])
                      for row in matched}
        if len(identities) == 1:
            place = min(matched, key=lambda row: (str(row.get("kind") or "").endswith("_atual"), row["id"]))
            rows.append(place)
            by_text[key] = place["id"]
    locations = {}
    parish_ids = {row["id"] for row in rows if row.get("kind") == "paroquia"}
    parish_details = {}
    if parish_ids:
        try:
            parish_details = {row["id"]: row.get("parish_details") or {} for row in
                              _select_in("places", "id", sorted(parish_ids), "id,parish_details")}
        except APIError as exc:
            if exc.code not in {"PGRST204", "42703"}:
                raise
    for row in rows:
        locations[row["id"]] = {key: row.get(key) for key in
                                 ("id", "name", "kind", "freguesia_name", "freguesia_code", "concelho_code", "distrito_code")}
        locations[row["id"]]["label"] = place_hierarchy_label(row)
        details = parish_details.get(row["id"], {})
        if details.get("latitude") is not None and details.get("longitude") is not None:
            locations[row["id"]].update(latitude=details["latitude"], longitude=details["longitude"])
    return locations, by_text


def resolve_birthplace_mention(text: str | None) -> dict | None:
    """Resolve uma naturalidade já documentada sem inventar a freguesia.
    O texto original continua sendo a evidência; só se aceita identidade única.
    """
    if not text:
        return None
    name = re.sub(r"^(?:natural\s+(?:de|da|do)\s+|d[aeo]\s+)?(?:fregue[sz]ia\s+(?:de|da|do)\s+)?",
                  "", text.strip(), flags=re.I)
    # A residência é escrita frequentemente como “moradores na freguesia de ...”.
    name = re.sub(r"^(?:morador(?:a|es|as)?|residente(?:s)?)\s+(?:em|na|no)\s+(?:fregue[sz]ia\s+(?:de|da|do)\s+)?",
                  "", name, flags=re.I)
    parts = re.split(r"\s*[,;]?\s+(?:do\s+)?concelho\s+(?:de|da|do)\s+", name, maxsplit=1, flags=re.I)
    if len(parts) == 2:
        municipality = parts[1].strip(" .,;")
        if _place_key(municipality) == "moncorvo":
            municipality = "Torre de Moncorvo"
        label = f"{parts[0].strip(' .,;')}, {municipality}"
    else:
        label = name.strip(" .,;")
    # Variante de grafia confirmada no assento; manter a transcrição intacta.
    if _place_key(label.split(",")[0]) == "lama de arcas":
        remainder = label.partition(",")[2]
        label = "Lama de Arcos" + (f",{remainder}" if remainder else ", Chaves")
    if not label or len(label) > 160:
        return None
    locations, by_text = _life_locations(set(), {label})
    place = locations.get(by_text.get(_place_key(label)))
    return place if place and (place.get("kind") or "").startswith("freguesia") else None


def _biography(person: dict, appearances: list[dict], context=None) -> dict:
    validated, known = context if context is not None else _profile_context_claims(appearances)
    books = {row["id"]: row.get("title") for row in _select_in(
        "documents", "id", sorted({item["_record"]["document_id"] for item in appearances
                                   if item.get("_record", {}).get("document_id")}), "id,title")}
    timeline = []
    personal_facts = []
    age_estimates = []
    sexes = set()
    birthplace = {"id": person.get("birth_place_id"), "text": person.get("birth_place"), "parish_id": None}
    deathplace = {"id": None, "text": person.get("death_place"), "parish_id": None}
    for entry in appearances:
        rid, kind, role = entry.get("record_id"), entry.get("record_type"), entry.get("role")
        if not rid or kind not in {"baptism", "marriage", "death"}:
            continue
        claims, contextual_fields = validated.get(rid, {}), known.get(rid, set())
        record, content = entry.get("_record", {}), entry.get("_content", {})
        manually_verified = bool(content.get("is_verified"))

        def field(name: str) -> dict:
            if name in claims:
                return claims[name]
            if manually_verified and name not in contextual_fields:
                return {"text": content.get(name)}
            return {}

        name_field = _VITAL_ROLES.get((kind, role))
        detail_role = _DETAIL_ROLES.get((kind, role))
        identity = name_field or (f"{detail_role}_name" if detail_role else None)
        identity_claim = claims.get(identity) or {}
        if identity in contextual_fields:
            identity_verified = bool(identity_claim and (
                identity_claim["id"] == entry.get("_context_mention_id") or
                _place_key(identity_claim.get("text")) == _place_key(entry.get("name_as_written"))))
        else:
            identity_verified = manually_verified

        parish_id = entry.get("parish_id")
        place_claim = field("place")
        event_location = {
            "id": place_claim.get("place_id") if kind == "death" else
                  (place_claim.get("place_id") or parish_id) if place_claim or manually_verified else None,
            "text": place_claim.get("text") if kind == "death" else
                    (entry.get("place") or entry.get("parish") or place_claim.get("text")) if place_claim or manually_verified else None,
            "parish_id": None if kind == "death" else parish_id,
            "named_venue": place_claim.get("text") if kind in {"baptism", "marriage"} else None,
        }
        event_claim = field("event_datetime")
        event_date = event_claim.get("date_detail")
        if not event_date and event_claim:
            event_date = record_date_detail(content) if "event_datetime" not in contextual_fields else (
                detail_from_parts(parse_pt_datetime(event_claim.get("text"))))
        if event_date is None and event_claim and event_claim.get("text"):
            # Uma data verificada pode estar escrita por extenso sem data normalizável.
            event_written = event_claim["text"]
        else:
            event_written = None
        source = {"record_id": rid, "document_id": record.get("document_id"),
                  "book_title": books.get(record.get("document_id")), "record_label": record.get("record_label"),
                  "pages": entry.get("pages") or []}

        def add_event(event_kind: str, date_detail: dict | None, description: str, claim: dict, *,
                      location: dict | None = None, value: str | None = None, written: str | None = None) -> None:
            timeline.append({
                "id": f"{rid}:{event_kind}" + (f":{claim['id']}" if event_kind in {"occupation", "residence"} and claim.get("id") else ""), "kind": event_kind, "label": _LIFE_LABELS[event_kind],
                "date": exact_iso_day(date_detail), "date_detail": date_detail,
                "year": year_for_display(date_detail), "date_as_written": written,
                "description": description, "value": value, "_location": location or {},
                "source": {**source, "mention_id": claim.get("id")},
            })

        own_event = bool(name_field and identity_verified and (event_claim or place_claim or manually_verified))
        if not own_event and entry.get("mention_id") and entry.get("name_as_written"):
            mention_date = event_date or (entry.get("date_detail") if "event_datetime" not in contextual_fields else None)
            mention_role = {"baptism": "Pessoa batizada", "death": "Pessoa falecida"}.get(kind) if role == "referred" else None
            timeline.append({
                "id": f'{rid}:mention:{entry["mention_id"]}', "kind": "mention",
                "label": f"Menção no {_TYPE_LABELS[kind].lower()}",
                "date": exact_iso_day(mention_date), "date_detail": mention_date,
                "year": year_for_display(mention_date), "date_as_written": event_written,
                "description": mention_role or _ROLE_LABELS.get(role, "Pessoa mencionada"), "_location": event_location,
                "source": {**source, "mention_id": entry.get("_context_mention_id")},
            })
        # Atributos pessoais têm sujeitos explícitos, não dependem do papel
        # no registro (por exemplo, uma residência pode ser de um padrinho).
        subject = entry.get("_context_mention_id") or (identity_claim.get("id") if identity_verified else None)
        if own_event and kind in {"death", "baptism"}:
            gender = field("deceased_gender" if kind == "death" else "baptized_gender")
            sex = gender.get("documented_sex") or gender.get("text")
            if sex in {"masculino", "feminino"}:
                sexes.add(sex)
        event_year = year_for_display(event_date) if (event_date or {}).get("qualifier", "on") == "on" else None
        if event_year and subject:
            for claim in claims.get("_events", []):
                age = claim.get("age_years")
                if claim["field_name"] == "person_age" and claim["subjects"] == [subject] and age is not None and int(event_year) > age:
                    age_estimates.append((int(event_year) - age, kind, {"record_id": rid, "mention_id": claim["id"], "age_years": age}))
        burial_place = {}
        if subject:
            from .contextualizar import CIVIL_STATUS
            labels = {"person_civil_status": "Estado civil", "person_burial_place": "Local do sepultamento",
                      "person_will": "Testamento", "person_left_children": "Filhos deixados",
                      "person_last_sacraments": "Sacramentos antes do óbito"}
            for claim in claims.get("_death_attributes", []):
                if claim["subjects"] != [subject]:
                    continue
                field_name = claim["field_name"]
                if field_name == "person_burial_place":
                    if kind == "death" and role == "referred":
                        burial_place = claim
                    continue
                value = (CIVIL_STATUS.get(claim.get("civil_status")) if field_name == "person_civil_status"
                         else {"yes": "Sim", "no": "Não"}.get(claim.get("assertion_value"))
                         if field_name != "person_burial_place" else claim.get("text"))
                if not value:
                    continue
                personal_facts.append({"field": field_name, "label": labels[field_name], "value": value,
                                       "record_id": rid, "mention_id": claim["id"]})
        for claim, detail in _mentioned_events(claims, subject, event_date):
            field_name = claim["field_name"]
            label = rules.MENTIONED_EVENTS[field_name]
            description = f"Menção em fonte · {_LIFE_LABELS[kind]} · “{claim['text']}”"
            if detail and not claim.get("date_detail"):
                description += " · Ano estimado pela idade declarada"
            add_event("mention", detail, description, claim, location={"id": claim.get("place_id")})
            timeline[-1].update(id=f"{rid}:{field_name}:{claim['id']}", label=label,
                                mentioned_kind=field_name.removeprefix("mentioned_"), evidence="indirect")
        explicit_attributes = set()
        for claim in claims.get("_person_attributes", []):
            if not subject or subject not in claim["subjects"]:
                continue
            if claim["field_name"] == "person_birth_place":
                if claim.get("text") and not birthplace["id"]:
                    birthplace = {"text": claim["text"], "id": claim.get("place_id"), "parish_id": parish_id}
                continue
            attribute = "residence" if claim["field_name"] == "person_residence" else "occupation"
            value = claim.get("text")
            if not value:
                continue
            explicit_attributes.add(attribute)
            location = {"text": value, "id": claim.get("place_id") or
                            (resolve_birthplace_mention(value) or {}).get("id"), "parish_id": parish_id} if attribute == "residence" else None
            add_event(attribute, event_date, value, claim, location=location, value=value, written=event_written)

        if not identity or not identity_verified:
            continue

        if own_event:
            descriptions = {"baptism": "Batismo registrado no assento paroquial.",
                            "marriage": "Casamento registrado no assento paroquial.",
                            "death": "Falecimento registrado no assento de óbito."}
            add_event(kind, event_date, descriptions[kind], event_claim or place_claim or identity_claim,
                      location=event_location, written=event_written)
            if kind == "death" and not deathplace["text"]:
                deathplace = event_location

        birth_claim = field("birth_datetime") if role == "referred" else {}
        birth_location_claim = field("birth_place") if role == "referred" else {}
        if birth_claim or birth_location_claim:
            birth_text = birth_location_claim.get("text")
            if not birth_text and manually_verified and "birth_place" not in contextual_fields and kind == "death":
                birth_text = content.get("deceased_birth_place")
            place = {"text": birth_text, "id": birth_location_claim.get("place_id"), "parish_id": parish_id}
            if birth_text and not birthplace["id"] and (place["id"] or not birthplace["text"] or _place_key(birthplace["text"]) == _place_key(birth_text)):
                birthplace = place
            birth_detail = birth_claim.get("date_detail")
            if not birth_detail and birth_claim:
                if "birth_datetime" not in contextual_fields:
                    birth_detail = record_birth_detail(content, event_date)
                else:
                    birth_detail = record_birth_detail({"birth_datetime": birth_claim.get("text")}, event_date)
            if birth_detail or birth_claim.get("text") or birth_text:
                add_event("birth", birth_detail, "Nascimento declarado no assento.", birth_claim or birth_location_claim, location=place,
                          written=None if birth_detail else birth_claim.get("text"))

        if kind == "death" and role == "referred":
            burial = field("burial_datetime")
            if burial or burial_place or (manually_verified and content.get("burial_place")):
                detail = burial.get("date_detail")
                if not detail and "burial_datetime" not in contextual_fields:
                    detail = entry.get("burial_date_detail")
                detail = detail or detail_from_parts(parse_pt_datetime(burial.get("text")))
                exact_death = exact_iso_day(event_date)
                estimated = bool(not detail and not burial.get("text") and exact_death and exact_death != "9999-12-31")
                if estimated:
                    detail = day_detail((date.fromisoformat(exact_death) + timedelta(days=1)).isoformat())
                add_event("burial", detail, "Data estimada: um dia após o óbito." if estimated else "Sepultamento declarado no assento.", burial or burial_place,
                          location={"id": burial_place.get("place_id"), "text": burial_place.get("text") or (content.get("burial_place") if manually_verified else None)},
                          written=None if detail else burial.get("text"))
                timeline[-1]["estimated"] = estimated

        if kind == "baptism" and role in {"referred", "father", "mother"} and "residence" not in explicit_attributes:
            family_home = field("family_residence")
            if family_home.get("text") and not (detail_role and field(f"{detail_role}_residence").get("text")):
                value = family_home["text"]
                add_event("residence", event_date, value, family_home,
                          location={"text": value, "id": family_home.get("place_id") or
                                    (resolve_birthplace_mention(value) or {}).get("id"), "parish_id": parish_id},
                          value=value, written=event_written)

        if detail_role:
            origin = field(f"{detail_role}_origin")
            if origin.get("text") and not birthplace["id"] and not birthplace["text"]:
                resolved_origin = resolve_birthplace_mention(origin["text"]) if not origin.get("place_id") else None
                birthplace = {"text": origin["text"], "id": origin.get("place_id") or (resolved_origin or {}).get("id"), "parish_id": parish_id}
            for attribute in ("occupation", "residence"):
                if attribute in explicit_attributes:
                    continue
                claim = field(f"{detail_role}_{attribute}")
                value = claim.get("text")
                if not value:
                    continue
                location = {"text": value, "id": claim.get("place_id") or
                            (resolve_birthplace_mention(value) or {}).get("id"), "parish_id": parish_id} if attribute == "residence" else None
                add_event(attribute, event_date, value, claim, location=location, value=value, written=event_written)

    hints = [birthplace, deathplace, *(event["_location"] for event in timeline)]
    location_ids = {hint[key] for hint in hints for key in ("id", "parish_id") if hint.get(key)}
    labels = {hint["text"] for hint in hints if hint.get("text") and not hint.get("id")}
    labels.update(hint["named_venue"] for hint in hints if hint.get("named_venue"))
    locations, locality_ids = _life_locations(location_ids, labels)

    def lookup(hint: dict) -> dict | None:
        locality = _place_key(hint.get("text"))
        if hint.get("id"):
            return locations.get(hint["id"])
        if re.search(r"\b(?:nesta|desta) fregue[sz]ia\b", locality):
            return locations.get(hint.get("parish_id"))
        return locations.get(locality_ids.get(locality))

    for event in timeline:
        hint = event.pop("_location")
        location = lookup(hint)
        if event["kind"] in {"baptism", "marriage"} and (not location or location["kind"].startswith("freguesia")):
            venue = locations.get(locality_ids.get(_place_key(hint.get("named_venue"))))
            if venue and venue["kind"] == "paroquia" and (
                    not location or (venue.get("freguesia_code") and location.get("freguesia_code") == venue["freguesia_code"])):
                location = venue
        event["location"] = location
        text = hint.get("text") or ""
        relative = re.search(r"\b(?:nesta|desta) fregue[sz]ia\b", _place_key(text))
        if location and (event["kind"] in {"birth", "residence", "death", "burial"} or relative or not text or location["kind"] == "paroquia"):
            event["place"] = location["label"]
        else:
            event["place"] = text or None
    timeline = list({event["id"]: event for event in timeline}.values())
    timeline.sort(key=lambda item: ((item["date_detail"] or {}).get("anchor") or "9999-12-31",
                                    tuple(_LIFE_LABELS).index(item["kind"]), item["id"]))
    birth_location = lookup(birthplace)
    if birth_location:
        from .village import _freguesia_of
        civil = _freguesia_of(birth_location["id"])
        try:
            arms = _select_in("place_heraldry", "place_id", [civil["id"]] if civil else [],
                               "arms_image_url")
        except APIError as exc:
            if exc.code not in {"PGRST205", "42P01"}:
                raise
            arms = []
        if arms and arms[0].get("arms_image_url"):
            birth_location = {**birth_location, "arms_image_url": arms[0]["arms_image_url"]}
    death_location = lookup(deathplace)
    recorded = {}
    occupations = sorted({event["source"].get("mention_id") for event in timeline
                          if event["kind"] == "occupation" and event["source"].get("mention_id")})
    occupation_ids = {claim["id"]: claim.get("occupation_id") for claims in validated.values()
                      for claim in [*(value for value in claims.values() if isinstance(value, dict)), *claims.get("_person_attributes", [])]
                      if claim["id"] in occupations and claim.get("occupation_id")}
    legacy_keys = {}
    for event in timeline:
        if event["kind"] != "occupation":
            continue
        legacy_keys[event["id"]] = occupation_key(event["value"] or "")

    def catalog_rows(column, values):
        try:
            return _select_in("occupations", column, values, "id,name,name_key,description")
        except APIError as exc:
            if exc.code not in {"42703", "PGRST204", "PGRST205", "42P01"}:
                raise
            if exc.code in {"PGRST205", "42P01"}:
                return []
            return _select_in("occupations", column, values, "id,name,name_key")

    by_id = {row["id"]: row for row in catalog_rows("id", sorted(set(occupation_ids.values())))}
    by_key = {row.get("name_key") or occupation_key(row["name"]): row
              for row in catalog_rows("name_key", sorted(set(legacy_keys.values())))}
    occupation_description = None
    displayed = []
    for event in timeline:
        if event["kind"] == "occupation":
            entry = by_id.get(occupation_ids.get(event["source"].get("mention_id"))) or by_key.get(legacy_keys[event["id"]])
            if not entry:
                continue
            description = entry.get("description") or DEFAULT_DESCRIPTIONS.get(entry.get("name_key") or occupation_key(entry["name"]))
            event.update(value=entry["name"], description=entry["name"], occupation_description=description)
            if event["year"] or "occupation" not in recorded:
                recorded["occupation"] = entry["name"]
                occupation_description = description
        elif event["kind"] == "residence":
            event["value"] = event["place"] or event["value"]
            event["description"] = event["value"]
            if event["year"] or "residence" not in recorded:
                recorded["residence"] = event["value"]
        displayed.append(event)
    estimate = None
    if age_estimates and len({entry[0] for entry in age_estimates}) == 1:
        year, kind, _ = age_estimates[0]
        estimate = {"detail": {"anchor": f"{year:04d}-01-01", "precision": "year", "qualifier": "about"},
                    "basis": "death_age" if kind == "death" else "record_age", "sources": [entry[2] for entry in age_estimates]}
    return {"timeline": displayed, "birth_location": birth_location, "death_location": death_location,
            "personal_facts": personal_facts, "documented_sex": next(iter(sexes)) if len(sexes) == 1 else None,
            "context_birth_estimate": estimate,
            "occupation": recorded.get("occupation"), "occupation_description": occupation_description,
            "residence": recorded.get("residence")}


@router.get("/{person_id}/parish-timeline")
def parish_timeline(person_id: UUID, user: User = Depends(current_user)) -> dict:
    from .village import _book_places, _freguesia_of

    pid = str(person_id)
    appearances = _appearances([pid], user=user).get(pid, [])
    if not appearances:
        raise HTTPException(404, "Pessoa sem registros acessíveis.")
    pages = {page["id"] for entry in appearances for page in entry.get("pages", [])}
    book_places = _book_places(pages)
    ordered = sorted(appearances, key=lambda entry: not (entry["record_type"] == "baptism" and entry["role"] == "referred"))
    place = next((place for entry in ordered for place in (
        next((book_places[page["id"]] for page in entry.get("pages", []) if page["id"] in book_places), None),
        entry.get("parish_id"),
    ) if place), None)
    if not place:
        return {"parish": None, "people": []}

    parish = _freguesia_of(place)
    client = _client()
    people = []
    offset = 0
    while True:
        batch = client.table("persons").select("id,name,sex,birth_date,death_date,birth_date_detail,death_date_detail").order("id").range(offset, offset + 499).execute().data or []
        restricted: set[str] = set()
        indexed = _appearances([row["id"] for row in batch], user=user, scope_dropped=restricted)
        book_places = _book_places({page["id"] for entries in indexed.values() for entry in entries for page in entry.get("pages", [])})
        matched = {place, parish["id"]}
        for row in batch:
            entries = indexed.get(row["id"], [])
            if not any(entry.get("parish_id") in matched or
                       any(book_places.get(page["id"]) in matched for page in entry.get("pages", [])) for entry in entries):
                continue
            if row["id"] in restricted:
                row = {"id": row["id"], "name": next((e["name_as_written"] for e in entries if e.get("name_as_written")), None)}
            documented_dates(row, entries)
            person = _serialize_person(row, entries, {})
            life = {key: person[key] for key in ("id", "name", "birth_date_detail", "death_date_detail",
                                               "birth_year", "death_year", "lifespan_end", "lifespan_estimated")}
            people.append({**life, "sex": row.get("sex") or sex_from_roles(entries)})
        if len(batch) < 500:
            break
        offset += len(batch)
    return {"parish": {"id": parish["id"], "name": parish.get("name")}, "people": sorted(people, key=lambda p: ((p["name"] or "").casefold(), p["id"]))}


@router.get("/identity/{code}")
def person_identity(code: str, user: User = Depends(current_user)) -> dict:
    rows = _client().table("persons").select("id").eq("public_id", code).limit(1).execute().data
    return {"documentary": bool(rows)}


class PersonMergePreviewIn(BaseModel):
    first: str = Field(min_length=1, max_length=64)
    second: str = Field(min_length=1, max_length=64)


class PersonMergeIn(BaseModel):
    first: UUID
    second: UUID
    public_id: str | None = None
    name_from: int = 0
    birth_from: int = 0
    death_from: int = 0


def _merge_profiles(first: str, second: str, user: User) -> list[dict]:
    if first == second:
        raise HTTPException(422, "Informe dois IDs de pessoas diferentes.")
    profiles = [get_person(pid, user) for pid in (first, second)]
    if profiles[0]["id"] == profiles[1]["id"]:
        raise HTTPException(422, "Os dois IDs já levam à mesma pessoa.")
    return profiles


@router.post("/merge-preview")
def merge_preview(payload: PersonMergePreviewIn, user: User = Depends(current_user)) -> dict:
    from secrets import token_hex

    _require_identity_editor(user)
    identifiers = []
    for position, raw_id in enumerate((payload.first, payload.second), start=1):
        identifier = raw_id.strip().upper()
        if not re.fullmatch(r"[A-Z0-9]{8}", identifier):
            try:
                identifier = str(UUID(identifier))
            except ValueError as exc:
                raise HTTPException(422, f"Informe um ID válido para a pessoa {position}.") from exc
        identifiers.append(identifier)
    family_codes = [identifier for identifier in identifiers if len(identifier) == 8
                    and not person_identity(identifier, user)["documentary"]]
    if family_codes:
        from .family import graph
        from .personal_links import family_profile_snapshot, linked_archive_id

        available = {person["code"]: person for person in graph(user.id) if person["name"]}
        for code in family_codes:
            if code not in available:
                raise HTTPException(404, f"Perfil {code} indisponível.")
        if len(family_codes) != 1:
            raise HTTPException(422, "Para vincular uma pessoa da árvore, informe também um ID do acervo.")
        code = family_codes[0]
        person = available[code]
        if not person["mine"] or not person["deceased"]:
            raise HTTPException(409, "Só é possível vincular ao acervo uma pessoa falecida da sua árvore.")
        documentary_id = next(identifier for identifier in identifiers if identifier != code)
        documentary = get_person(documentary_id, user)
        if linked_id := linked_archive_id(code, user):
            if linked_id == documentary["id"]:
                raise HTTPException(409, f"Os dois IDs já levam ao perfil {documentary['public_id']}.")
            raise HTTPException(409, "Esta pessoa da árvore já está vinculada a outro perfil do acervo.")
        family = family_profile_snapshot(code, user)
        profiles = [family, documentary] if identifiers[0] == code else [documentary, family]
        return {"profiles": profiles, "public_id": documentary["public_id"] or documentary["id"],
                "identity_link": {"subject": code, "relative": documentary["id"], "role": "identity"}}
    profiles = _merge_profiles(*identifiers, user)
    return {"profiles": profiles, "public_id": token_hex(4).upper()}


@router.post("/merge")
def merge_people(payload: PersonMergeIn, user: User = Depends(current_user)) -> dict:
    _require_identity_editor(user)
    if not re.fullmatch(r"[A-Z0-9]{8}", payload.public_id or ""):
        raise HTTPException(422, "Reabra a comparação para gerar um ID válido.")
    indexes = (payload.name_from, payload.birth_from, payload.death_from)
    if any(index not in (0, 1) for index in indexes):
        raise HTTPException(422, "Confira os valores selecionados.")
    profiles = _merge_profiles(str(payload.first), str(payload.second), user)
    name, birth, death = (profiles[index] for index in indexes)
    values = {"name": name["name"], "historical_name_override": name["name"], "name_source": name["id"]}
    for prefix, selected in (("birth", birth), ("death", death)):
        for suffix in ("date", "date_detail", "place"):
            values[f"{prefix}_{suffix}"] = selected.get(f"{prefix}_{suffix}")
    try:
        result = _client().rpc("merge_people", {"sources": [profile["id"] for profile in profiles],
            "replacement_code": payload.public_id, "choices": values}).execute().data
    except APIError as error:
        if error.code in {"23505", "23514", "23503", "P0001"}:
            raise HTTPException(409, "A união encontrou vínculos incompatíveis. Os perfis e seus dados foram preservados.") from error
        raise
    from .village import invalidate_cache
    invalidate_cache(str(user.id))
    return {"id": result, "public_id": payload.public_id}


@router.get("/{person_id}")
def get_person(person_id: str, user: User = Depends(current_user)) -> dict:
    """Perfil completo: dados vitais + todas as aparições documentais."""
    person_id = str(person_id)
    client = _client()
    rows = client.table("person_profiles").select("*").eq(
        "public_id" if len(person_id) == 8 else "id", person_id).limit(1).execute().data
    if not rows:
        raise HTTPException(status_code=404, detail="Pessoa não encontrada.")
    if rows[0].get("merged_into"):
        return get_person(rows[0]["merged_into"], user)
    person_id = rows[0]["id"]
    excluded = set()
    appearances = _appearances([person_id], include_evidence=True, user=user, scope_dropped=excluded).get(person_id, [])
    if not any((item.get("name_as_written") or "").strip() for item in appearances):
        raise HTTPException(status_code=404, detail="Pessoa sem ocorrência em um assento acessível.")
    person = {"id": person_id} if excluded else rows[0]
    historical, alternatives = primary_names(person, appearances)
    if not historical:
        raise HTTPException(status_code=404, detail="Pessoa sem nome registrado em um assento acessível.")
    person["name"] = historical
    inferred_sources = documented_dates(person, appearances)
    biography = _biography(person, appearances)
    context_estimate = biography.pop("context_birth_estimate")
    context_sex = biography.pop("documented_sex")
    birth_event = next((event for event in biography["timeline"] if event["kind"] == "birth" and event["date_detail"]), None)
    if birth_event and not (person.get("birth_date_detail") or person.get("birth_date")):
        person["birth_date_detail"] = birth_event["date_detail"]
    death_event = next((event for event in biography["timeline"] if event["kind"] == "death" and event["date_detail"]), None)
    if death_event and not (person.get("death_date_detail") or person.get("death_date")):
        person["death_date_detail"] = death_event["date_detail"]
    birth_detail = person.get("birth_date_detail") or day_detail(person.get("birth_date"))
    death_detail = person.get("death_date_detail") or day_detail(person.get("death_date"))
    birth_estimate = None if birth_detail else consistent_birth_estimate(
        appearances, context_estimate, marriage_birth_estimates({person_id: appearances}).get(person_id))
    place_ids = {a.get("parish_id") for a in appearances if a.get("parish_id")}
    if person.get("birth_place_id"):
        place_ids.add(person["birth_place_id"])
    place_names = _place_names(sorted(place_ids))

    # Eventos vitais sintéticos + aparições documentais, em ordem cronológica.
    events = []
    if birth_detail or birth_estimate:
        detail = birth_detail or birth_estimate["detail"]
        events.append({
            "kind": "birth", "label": "Nascimento",
            "date": exact_iso_day(detail), "date_detail": detail,
            "year": year_for_display(detail), "estimated": bool(birth_estimate),
            "place": person.get("birth_place") or place_names.get(
                person.get("birth_place_id") or ""),
        })
    for a in appearances:
        events.append({
            "kind": "appearance",
            "label": f"{a['record_type_label']} — {a['role_label']}",
            "date": a.get("event_date"), "date_detail": a.get("date_detail"), "year": a.get("event_year"),
            "place": a.get("parish") or a.get("place"),
            "record_id": a.get("record_id"),
            "display_label": a.get("display_label"),
            "pages": a.get("pages"),
            "name_as_written": a.get("name_as_written"),
            "is_verified": a.get("is_verified"),
        })
    if death_detail:
        events.append({
            "kind": "death", "label": "Óbito",
            "date": exact_iso_day(death_detail), "date_detail": death_detail, "year": year_for_display(death_detail),
        })
    events.sort(key=lambda e: (e.get("year") or 9999))

    data = _serialize_person(person, appearances, place_names)
    data["public_id"] = rows[0].get("public_id")
    data["events"] = events
    data["appearances"] = [{key: value for key, value in entry.items() if not key.startswith("_")} for entry in appearances]
    data.update(biography)
    from .personal_links import attach_archive_imports
    attach_archive_imports(data, person_id, user)
    data["birth_estimate"] = birth_estimate
    for field in ("sex", "married_name", "alternative_names", "familysearch_id", "death_place"):
        data[field] = person.get(field)
    data["death_before"] = death_before(appearances)
    dated_death = death_detail or any(
        event["kind"] == "death" and (event.get("date_detail") or event.get("date_as_written") or event.get("date"))
        for event in data["timeline"]
    )
    data["death_estimate"] = None if dated_death else presumed_death(
        birth_detail, birth_estimate, data["death_before"], data["timeline"])
    if context_sex:
        data["sex"] = context_sex
    if not data["sex"]:
        data["sex"] = sex_from_roles(appearances)
        data["sex_from_role"] = bool(data["sex"])
    estimated_records = {source["record_id"] for source in (birth_estimate or {}).get("sources", [])}
    source_ids = (set(person.get("vital_source_ids") or []) | set(inferred_sources)
                  | {item["mention_id"] for item in appearances if item["record_id"] in estimated_records})
    data["vital_source_ids"] = [item["mention_id"] for item in appearances if item["mention_id"] in source_ids]
    data["other_events"] = person.get("other_events") or []
    data["family"] = _family(person_id, appearances, user)
    fathers = [parent for parent in data["family"]["parents"] if parent["relationship_role"] == "father"]
    father = fathers[0] if len(fathers) == 1 else None
    parts = _name_parts([person_id, *([father["id"]] if father else [])])
    catalog = _catalog([historical, *([father["name"]] if father else [])])
    composed_parts = catalog.parts(historical, parts.get(person_id, []))
    standard = catalog.compose(historical, composed_parts)
    data.update(historical_name=historical, standard_name=standard, name_variations=alternatives, search_name=standard)
    data["name_parts"] = [{"written": part["written"], "name_kind": part["name_kind"],
                            "person_name_variants": {"standard_name": part["variant"]["standard_name"]} if part["variant"] else None}
                           for part in composed_parts]
    surname = infer_family_surname(composed_parts, catalog.parts(father["name"], parts.get(father["id"], []))) if father else None
    data["paternal_surname"] = surname
    data["family_surname_inference"] = ({"value": surname, "status": "inferred", "father_id": father["id"],
                                        "source_record_ids": father["record_ids"]} if father and surname else None)
    relatives = {relative["id"] for group in data["family"].values() for relative in group}
    summaries = {row["id"]: row for row in person_name_summaries(sorted(relatives), user, vital_dates=True)}
    for group in data["family"].values():
        for relative in group:
            summary = summaries.get(relative["id"], {})
            relative.update({key: summary.get(key) for key in ("historical_name", "standard_name", "sex",
                             "birth_date", "birth_date_detail", "death_date", "death_date_detail",
                             "birth_estimate", "death_before", "death_estimate")})
    return data
