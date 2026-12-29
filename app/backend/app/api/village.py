"""Vila 3D — pessoas documentadas reunidas por local, servidas por chunks.

A residência explícita determina a ocupação das casas. Os participantes
documentados de um evento podem aparecer como visitantes no ano do assento.

A vila não reproduz a geografia real: as casas são distribuídas em
espiral a partir do chunk central (igreja e largo). O índice da casa na
espiral define o chunk (cx, cz) e o lote dentro dele — a mesma regra é
usada no frontend (app/frontend/src/village/layout.ts). O frontend só pede
os chunks que estão na área visível.

Personagens são desbloqueados por linhas confirmadas pelo próprio usuário
(LINES_PER_CHARACTER). A ordem de desbloqueio segue a espiral, por isso a
vila cresce do largo da igreja para fora. Administradores veem tudo.

Pessoas de assentos em páginas onde o usuário gravou trabalho (validação de
linha ou alteração salva — visitas não contam) recebem `helped` e ficam
sempre desbloqueadas: é a ligação entre a contribuição e a figura 3D.
"""

from __future__ import annotations

from collections import defaultdict

import hashlib
import threading
import time
import unicodedata
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from postgrest.exceptions import APIError
from supabase_auth.types import User

from ..core.auth import current_user, is_workspace_admin
from ..core.archive_access import visible_document_ids, visible_record_ids
from ..core.historical_dates import day_detail, detail_from_parts, exact_iso_day, year_for_display
from ..core.village_households import household_at, verified_residence_periods
from ..core.contribution_rules import CONTEXT_NAME_FIELDS
from .contributions import personal_stats
from .pages import _client, _select_in
from .pt_dates import parse_pt_datetime
from .persons import (_appearances, _lifespan, _year, death_before, documented_dates, family_birth_estimate, marriage_birth_estimates, sex_from_roles,
                      record_birth_detail, record_date_detail, _place_key, _profile_context_claims, resolve_birthplace_mention)

router = APIRouter(prefix="/api/village", tags=["village"])

# Valores provisórios: o número exato de linhas por personagem ainda não
# foi definido. O frontend lê estes valores do manifesto.
LINES_PER_CHARACTER = 5
CHUNK_SIZE = 48
# O chunk central é da igreja, do largo e do cemitério: nenhuma casa.
SLOTS_CENTER = 0
SLOTS_PER_CHUNK = 6
INTERACTION_TIERS = [
    {"lines": 0, "key": "home", "label": "Viver em casa com a família"},
    {"lines": 10, "key": "walk", "label": "Passear pelas ruas da vila"},
    {"lines": 40, "key": "work", "label": "Trabalhar nos campos e nas lojas"},
    {"lines": 120, "key": "talk", "label": "Conversar com família e vizinhos"},
    {"lines": 300, "key": "mass", "label": "Missa de domingo na igreja"},
]
CACHE_TTL_SECONDS = 60

_MALE_ROLES = {"father", "godfather", "late_husband", "spouse_a_father", "spouse_b_father"}
_FEMALE_ROLES = {"mother", "godmother", "midwife", "late_wife", "spouse_a_mother", "spouse_b_mother"}
# Nomes próprios masculinos terminados em "a" (exceções à heurística).
_MALE_A_NAMES = {"luca", "elias", "jonas", "matias", "tobias", "nicolau"}
_FEMALE_NON_A = {"isabel", "raquel", "conceicao", "assuncao", "carmen", "ines",
                 "beatriz", "lurdes", "mercedes", "graca", "luz", "rosario"}

_cache_lock = threading.Lock()
_cache: dict[str, Any] = {}


def _fold(text: str) -> str:
    normalized = unicodedata.normalize("NFKD", text or "")
    return "".join(c for c in normalized if not unicodedata.combining(c)).lower()


def _seed(value: str) -> int:
    return int(hashlib.sha1(value.encode()).hexdigest()[:8], 16)


def spiral_chunk(index: int) -> tuple[int, int]:
    """Índice na espiral → (cx, cz). Igual a spiralChunk() no frontend."""
    if index <= 0:
        return (0, 0)
    ring = 1
    while index > 8 * ring * (ring + 1) // 2:
        ring += 1
    k = index - 1 - 4 * ring * (ring - 1)  # posição dentro do anel (0..8r-1)
    side, step = divmod(k, 2 * ring)
    if side == 0:
        return (ring, -ring + 1 + step)
    if side == 1:
        return (ring - 1 - step, ring)
    if side == 2:
        return (-ring, ring - 1 - step)
    return (-ring + 1 + step, -ring)


def _slot_of(house_index: int) -> tuple[int, int, int]:
    """Índice da casa → (cx, cz, lote)."""
    if house_index < SLOTS_CENTER:
        return (0, 0, house_index)
    rest = house_index - SLOTS_CENTER
    chunk_index = 1 + rest // SLOTS_PER_CHUNK
    cx, cz = spiral_chunk(chunk_index)
    return (cx, cz, rest % SLOTS_PER_CHUNK)


def _infer_sex(name: str, roles: set[str]) -> tuple[str, bool]:
    """('M'|'F', estimado). Papel no assento vale mais que o nome."""
    if roles & _MALE_ROLES:
        return ("M", False)
    if roles & _FEMALE_ROLES:
        return ("F", False)
    first = _fold((name or "").strip().split(" ")[0]) if name else ""
    if first in _FEMALE_NON_A:
        return ("F", True)
    if first.endswith("a") and first not in _MALE_A_NAMES:
        return ("F", True)
    return ("M", True)


def _book_places(page_ids: set[str]) -> dict[str, str]:
    """página → lugar da coleção do livro (collections.place_id)."""
    if not page_ids:
        return {}
    images = _select_in("images", "id", sorted(page_ids), "id,document_id")
    documents = _select_in("documents", "id", sorted({i["document_id"] for i in images if i.get("document_id")}),
                           "id,collection_id")
    collections = _select_in("collections", "id", sorted({d["collection_id"] for d in documents if d.get("collection_id")}),
                             "id,place_id")
    place_of_collection = {c["id"]: c.get("place_id") for c in collections}
    place_of_document = {d["id"]: place_of_collection.get(d.get("collection_id")) for d in documents}
    return {i["id"]: place_of_document[i["document_id"]] for i in images
            if place_of_document.get(i.get("document_id"))}


def _visible_appearances(appearances: dict, user: User | None) -> dict:
    if user is None or is_workspace_admin(user):
        return appearances
    ids = visible_record_ids(user, {entry["record_id"] for entries in appearances.values()
                                    for entry in entries if entry.get("record_id")})
    return {pid: [entry for entry in entries if entry.get("record_id") in ids] for pid, entries in appearances.items()}


_RESIDENCE_ROLES = {"father": "father_residence", "mother": "mother_residence",
                    "spouse_a": "spouse_a_residence", "spouse_b": "spouse_b_residence"}
_VISITOR_ROLES = {"referred", "spouse_a", "spouse_b", "godfather", "godmother", "witness", "witness_a", "witness_b", "scribe"}


def _alive_at(person: dict, year: int | None) -> bool:
    if year is None:
        return True
    birth = person.get("birth_year")
    end = person.get("death_year") or person.get("end_year")
    if person.get("death_year") is not None and year >= person["death_year"]:
        return False
    return (birth is None or year >= birth) and (end is None or year <= end)


def _context_residences(appearances: dict, record_places: dict, records: dict, scribes=None) -> list[dict]:
    entries = [entry for values in appearances.values() for entry in values if entry.get("event_year")]
    if not entries:
        return []
    fields = {"person_residence", "family_residence"} | set(_RESIDENCE_ROLES.values()) | set(CONTEXT_NAME_FIELDS)
    claims, _ = _profile_context_claims(entries, fields=fields)
    if scribes is not None:
        for rid, values in claims.items():
            if rid in records and values.get("scribe_name") and not records[rid].get("scribe"):
                scribes[rid] = values["scribe_name"]
    resolved = {}
    result = []
    for pid, values in appearances.items():
        for entry in values:
            rid, year, role = entry.get("record_id"), entry.get("event_year"), entry.get("role")
            if not year or rid not in claims:
                continue
            by_field = claims[rid]
            personal = [c for c in by_field.get("_person_attributes", []) if c["field_name"] == "person_residence"
                        and entry.get("_context_mention_id") in c["subjects"]]
            role_claim = by_field.get(_RESIDENCE_ROLES.get(role))
            family_claim = by_field.get("family_residence") if entry.get("record_type") == "baptism" and role in {
                "referred", "father", "mother"} else None
            # A marcação específica prevalece sobre uma marcação da família.
            relevant = personal or ([role_claim] if role_claim else [family_claim] if family_claim else [])
            for claim in relevant:
                text = claim.get("text") or ""
                place = claim.get("place_id")
                words = _place_key(text).split()
                if not place and len(words) >= 2 and words[-2] in {"nesta", "desta"} and words[-1] in {"freguesia", "freguezia"}:
                    place = record_places.get(rid)
                if not place:
                    if text not in resolved:
                        resolved[text] = (resolve_birthplace_mention(text) or {}).get("id")
                    place = resolved[text]
                if place:
                    parents = sorted({p for role in ("father", "mother") for p in records[rid].get(role, [])})
                    household = f"c:{'+'.join(parents)}:{place}" if claim is family_claim and parents else None
                    result.append({"person_id": pid, "place_id": place, "start_year": year, "end_year": year,
                                   "household": household})
    return result


def _build_world(user: User | None = None) -> dict:
    """Agrupa pessoas por vila, deriva famílias e posiciona casas."""
    client = _client()
    columns = "id,name,birth_date,death_date,birth_place_id,sex"
    try:
        persons = client.table("persons").select(
            columns + ",birth_date_detail,death_date_detail").execute().data or []
    except APIError as exc:
        if exc.code not in {"42703", "PGRST204"}:
            raise
        persons = client.table("persons").select(columns).execute().data or []
    by_id = {p["id"]: p for p in persons}
    raw_appearances = _appearances(list(by_id), include_evidence=True)
    appearances = _visible_appearances(raw_appearances, user)
    # Só entra na vila quem aparece em pelo menos um assento real: pessoas
    # criadas à mão sem assento (ex.: dados de teste) ficam de fora.
    persons = [p for p in persons if appearances.get(p["id"])]
    by_id = {p["id"]: p for p in persons}
    for person in persons:
        visible = appearances[person["id"]]
        if len(visible) < len(raw_appearances[person["id"]]):
            person.update(name=next((entry.get("name_as_written") for entry in visible if entry.get("name_as_written")), None),
                          birth_date=None, birth_date_detail=None, birth_place_id=None, sex=None, death_date=None, death_date_detail=None)
        documented_dates(person, appearances[person["id"]])
    age_estimates = marriage_birth_estimates({
        pid: appearances[pid] for pid, person in by_id.items()
        if not (person.get("birth_date") or person.get("birth_date_detail"))
    })
    book_place = _book_places({page["id"] for entries in appearances.values()
                               for entry in entries for page in entry.get("pages") or []})

    # Papéis por assento → relações familiares.
    roles_by_person: dict[str, set[str]] = {}
    records: dict[str, dict[str, list[str]]] = {}
    record_types: dict[str, str] = {}
    record_places: dict[str, str] = {}
    verified: set[str] = set()
    # Batizados são registrados só com o nome dado (ex.: "José Maria"): a última
    # palavra não é sobrenome. Quem só aparece assim nunca dá nome à família.
    given_name_only: set[str] = set()
    for person_id, entries in appearances.items():
        if entries and all(e.get("role") == "referred" and e.get("record_type") == "baptism" for e in entries):
            given_name_only.add(person_id)
        for entry in entries:
            role = entry.get("role") or "other"
            roles_by_person.setdefault(person_id, set()).add(role)
            record_id = entry.get("record_id")
            if not record_id:
                continue
            records.setdefault(record_id, {}).setdefault(role, []).append(person_id)
            record_types[record_id] = entry.get("record_type") or ""
            place = entry.get("parish_id") or next((book_place[page["id"]] for page in entry.get("pages") or []
                                                   if book_place.get(page["id"])), None)
            if place:
                record_places[record_id] = place
            if entry.get("is_verified"):
                verified.add(person_id)

    relations: dict[str, dict[str, str]] = {}

    def relate(a: str, b: str, kind_ab: str, kind_ba: str) -> None:
        if a == b:
            return
        relations.setdefault(a, {}).setdefault(b, kind_ab)
        relations.setdefault(b, {}).setdefault(a, kind_ba)

    couple_of_child: dict[str, tuple[str | None, str | None]] = {}
    for record_id, by_role in records.items():
        rtype = record_types.get(record_id)
        fathers = by_role.get("father", [])
        mothers = by_role.get("mother", [])
        if rtype == "baptism":
            for child in by_role.get("referred", []):
                for parent in fathers + mothers:
                    relate(parent, child, "child", "parent")
                for godparent in by_role.get("godfather", []) + by_role.get("godmother", []):
                    relate(godparent, child, "godchild", "godparent")
                for side, parents in (("paternal", fathers), ("maternal", mothers)):
                    for role in ("grandfather", "grandmother"):
                        for grandparent in by_role.get(f"{side}_{role}", []):
                            relate(grandparent, child, "grandchild", "grandparent")
                            for parent in parents:
                                relate(grandparent, parent, "child", "parent")
                if fathers or mothers:
                    couple = (fathers[0] if fathers else None, mothers[0] if mothers else None)
                    couple_of_child.setdefault(child, couple)
        if rtype == "marriage":
            spouses = by_role.get("spouse_a", []) + by_role.get("spouse_b", [])
            if len(spouses) == 2:
                relate(spouses[0], spouses[1], "spouse", "spouse")

    # Irmãos: mesmo casal de pais.
    siblings: dict[tuple, list[str]] = {}
    for child, couple in couple_of_child.items():
        siblings.setdefault(couple, []).append(child)
    for group in siblings.values():
        for i, a in enumerate(group):
            for b in group[i + 1:]:
                relate(a, b, "sibling", "sibling")

    def baptism_year(person_id: str) -> int | None:
        """Ano do batismo de quem é o referido, lido da data escrita no assento."""
        for entry in appearances.get(person_id, []):
            if entry.get("role") == "referred" and entry.get("record_type") == "baptism":
                year = entry.get("event_year") or (parse_pt_datetime(entry.get("event_date")) or {}).get("year")
                if year:
                    return int(year)
        return None

    evidence = []
    if user is not None and by_id:
        from .historical import village_evidence

        evidence = village_evidence(user, list(by_id))
    scribes = {}
    residences = _context_residences(appearances, record_places, records, scribes)
    for rid, claim in scribes.items():
        pid = claim.get("person_id") or claim["id"]
        source = next((entry for member in records[rid].values() for other in member
                       for entry in appearances[other] if entry["record_id"] == rid and entry.get("event_year")), None)
        if not source:
            continue
        if pid not in by_id:
            person = {"id": pid, "name": claim["text"]}
            persons.append(person)
            by_id[pid] = person
            appearances[pid] = []
        roles_by_person.setdefault(pid, set()).add("scribe")
        appearances[pid].append({"record_id": rid, "role": "scribe", "record_type": record_types[rid],
                                 "event_year": source["event_year"], "mention_id": claim["id"]})
        records[rid]["scribe"] = [pid]
    bounded = [item for item in evidence if item["kind"] == "residence"]
    # A última residência citada continua na simulação até uma nova evidência.
    starts = defaultdict(set)
    for item in residences + bounded:
        if item.get("start_year") is not None:
            starts[item["person_id"]].add(item["start_year"])
    for item in residences:
        year = item["start_year"]
        item["end_year"] = min((y for y in starts[item["person_id"]] if y > year), default=10000) - 1
    homes, home_places = verified_residence_periods(by_id, residences + bounded)
    baptism_ids = [rid for rid, kind in record_types.items() if kind == "baptism"]
    estimates: dict[str, int] = {}
    for rid in baptism_ids:
        by_role = records[rid]
        for child in by_role.get("referred", []):
            child_person = by_id[child]
            child_date = child_person.get("birth_date_detail")
            born = _year(child_person.get("birth_date"))
            if born is None and child_date and child_date.get("qualifier") == "on":
                born = year_for_display(child_date)
            if born is None:
                continue
            for role, ids in by_role.items():
                gap = 36 if role in {"paternal_grandfather", "paternal_grandmother",
                                    "maternal_grandfather", "maternal_grandmother"} else 18
                if role not in {"father", "mother", "godfather", "godmother", "scribe",
                                "paternal_grandfather", "paternal_grandmother",
                                "maternal_grandfather", "maternal_grandmother"}:
                    continue
                for pid in ids:
                    year = born - (19 if role == "scribe" else gap)
                    if year > 0:
                        estimates[pid] = min(estimates.get(pid, year), year)

    villages: dict[str, dict] = {}
    index: dict[str, dict] = {}
    unplaced = 0

    def village_for(place_id):
        return villages.setdefault(place_id, {"households": {}, "persons": {}, "visits": {}})

    for person in persons:
        pid = person["id"]
        periods = homes[pid]
        birth_detail = person.get("birth_date_detail") or day_detail(person.get("birth_date"))
        death_detail = person.get("death_date_detail") or day_detail(person.get("death_date"))
        age_estimate = None if birth_detail else (age_estimates.get(pid) or family_birth_estimate(appearances[pid]))
        birth_year = year_for_display(birth_detail or (age_estimate or {}).get("detail"))
        birth_estimated = birth_year is not None and (bool(age_estimate) or birth_detail.get("qualifier") != "on")
        if birth_year is None and not birth_detail and not death_detail:
            # O batismo costuma ocorrer dias após o nascimento: estimativa explícita.
            birth_year = estimates.get(person["id"]) or baptism_year(person["id"])
            birth_estimated = birth_year is not None
        _, end, estimated = _lifespan({**person, "birth_date": birth_year})
        death_limit = death_before(appearances.get(person["id"], []))
        cutoff = year_for_display({"anchor": death_limit, "qualifier": "before"}) if death_limit else None
        if cutoff and not death_detail:
            end = min(end, cutoff) if end is not None else cutoff
            estimated = True
        role_sex = sex_from_roles(appearances[pid]) if not person.get("sex") else None
        sex = {"feminino": "F", "masculino": "M"}.get(person.get("sex") or role_sex, "U")
        info = {
            "id": person["id"],
            "name": person.get("name") or "Sem nome",
            "sex": sex,
            "sex_estimated": False,
            "sex_from_role": bool(role_sex),
            "birth_year": birth_year,
            "birth_estimated": birth_estimated,
            "birth_date_detail": birth_detail,
            "birth_estimate": age_estimate,
            "death_year": year_for_display(death_detail),
            "death_date_detail": death_detail,
            "death_before": death_limit,
            "end_year": end,
            "end_estimated": estimated,
            "verified": person["id"] in verified,
            "appearances": len(appearances.get(person["id"], [])),
            "seed": _seed(person["id"]),
            "given_only": person["id"] in given_name_only,
            "mother_id": couple_of_child.get(pid, (None, None))[1],
            "priest": "scribe" in roles_by_person.get(pid, set()),
            "household_periods": periods,
        }
        occupied = {}
        for i, (start, home) in enumerate(periods):
            if home is None:
                continue
            first = max(start, birth_year or start)
            next_start = periods[i + 1][0] if i + 1 < len(periods) else None
            if (next_start is None or first < next_start) and _alive_at(info, first):
                occupied.setdefault(home, first)
        located_homes = {home: home_places[home] for home in occupied}
        latest_home = next((home for _, home in reversed(periods) if home in located_homes), None)
        index[pid] = {**info, "village": located_homes.get(latest_home)}
        for home, place_id in located_homes.items():
            village = village_for(place_id)
            village["persons"][pid] = {**info, "household": home}
            village["households"].setdefault(home, []).append(pid)
            first_years = village.setdefault("house_first_years", {})
            first_years[home] = min(occupied[home], first_years.get(home, occupied[home]))
        visited = False
        for entry in appearances[pid]:
            year = entry.get("event_year")
            place = record_places.get(entry.get("record_id"))
            residence = home_places.get(household_at(periods, year))
            if not year or not place or not _alive_at(info, year) or residence == place:
                continue
            if not residence and entry.get("role") != "scribe":
                continue
            # Só papéis de participantes podem gerar uma visita.
            if entry.get("role") not in _VISITOR_ROLES | {"father", "mother"}:
                continue
            village_for(place)["visits"].setdefault(year, set()).add(pid)
            visited = True
        if not located_homes and not visited:
            unplaced += 1

    names = {p["id"]: p.get("name") or "Sem nome" for p in persons}
    def family_name(members: list[str], people: dict) -> str | None:
        """Sobrenome da casa: do pai, depois da mãe/cônjuges; nunca de um batizado."""
        def rank(pid: str) -> int:
            roles = roles_by_person.get(pid, set())
            return 0 if "father" in roles else 1 if roles & {"mother", "spouse_a", "spouse_b"} else 2
        for pid in sorted(members, key=rank):
            parts = (people[pid].get("name") or "").split()
            if pid not in given_name_only and len(parts) > 1:
                return parts[-1]
        return None

    for village in villages.values():
        people = village["persons"]
        houses = []
        for key, members in village["households"].items():
            members.sort(key=lambda pid: (people[pid]["birth_year"] or 9999, pid))
            first_year = village["house_first_years"][key]
            houses.append({"id": key, "members": members, "first_year": first_year,
                           "family": family_name(members, people)})
        # Famílias mais antigas perto da igreja; ordem estável.
        houses.sort(key=lambda h: (h["first_year"], h["id"]))
        rank = 0
        for position, house in enumerate(houses):
            house["index"] = position
            house["cx"], house["cz"], house["slot"] = _slot_of(position)
            for member in house["members"]:
                if "unlock_rank" not in people[member]:
                    people[member]["unlock_rank"] = rank
                    rank += 1
        village["houses"] = houses
        visitors = sorted({pid for group in village["visits"].values() for pid in group}, key=lambda pid: (index[pid]["name"], pid))
        village["visitors"] = {pid: {**index[pid], "unlock_rank": rank + pos, "household": None, "visitor": True}
                               for pos, pid in enumerate(visitors)}
        years = ([y for p in people.values() for y in (p["birth_year"], p["end_year"]) if y]
                 + [h["first_year"] for h in houses] + list(village["visits"]))
        village["year_min"] = min(years) if years else None
        village["year_max"] = max(years) if years else None
        village["documented_year"] = max([*village["visits"], *(h["first_year"] for h in houses)], default=None)
    persons_by_record = {record_id: sorted({pid for pids in by_role.values() for pid in pids})
                         for record_id, by_role in records.items()}
    return {"villages": villages, "relations": relations, "names": names,
            "unplaced": unplaced, "index": index, "home_places": home_places, "persons_by_record": persons_by_record,
            "historical_evidence": evidence}


def _world(user: User | None = None) -> dict:
    scope = "public" if user is not None and not is_workspace_admin(user) else "world"
    with _cache_lock:
        value, built = _cache.get(scope) or (None, 0.0)
        if value is None or time.monotonic() - built > CACHE_TTL_SECONDS:
            value = _build_world(user)
            _cache[scope] = value, time.monotonic()
        return value


def _progress(user: User) -> dict:
    admin = is_workspace_admin(user)
    try:
        lines = int(personal_stats(str(user.id)).get("confirmedLines") or 0)
    except Exception:
        lines = 0
    budget = None if admin else lines // LINES_PER_CHARACTER
    remainder = lines % LINES_PER_CHARACTER
    return {
        "confirmed_lines": lines,
        "lines_per_character": LINES_PER_CHARACTER,
        "character_budget": budget,
        "lines_to_next": LINES_PER_CHARACTER - remainder,
        "admin": admin,
        "tiers": [{**tier, "unlocked": admin or lines >= tier["lines"]}
                  for tier in INTERACTION_TIERS],
    }


def _unlocked(person: dict, budget: int | None, helped: set[str] | frozenset = frozenset()) -> bool:
    return budget is None or person.get("id") in helped or person.get("unlock_rank", 0) < budget


HELPED_TTL_SECONDS = 60


def invalidate_cache(user_id: str | None = None) -> None:
    """Uma missão concluída põe alguém novo na vila: relê o acervo."""
    with _cache_lock:
        _cache.clear()
        _parish_cache.clear()
    if user_id:
        _helped_cache.pop(user_id, None)


_helped_cache: dict[str, tuple[float, frozenset[str]]] = {}


def _page_ids_for_user(table: str, user_id: str) -> set[str]:
    pages: set[str] = set()
    offset = 0
    while True:
        rows = _client().table(table).select("id,page_id").eq("user_id", user_id).order("id").range(
            offset, offset + 999).execute().data or []
        pages.update(row["page_id"] for row in rows if row.get("page_id"))
        if len(rows) < 1000:
            return pages
        offset += len(rows)


def _helped_persons(user_id: str) -> frozenset[str]:
    """Pessoas dos assentos que tocam páginas onde o usuário gravou trabalho."""
    cached = _helped_cache.get(user_id)
    if cached and time.monotonic() - cached[0] < HELPED_TTL_SECONDS:
        return cached[1]
    try:
        pages = _page_ids_for_user("line_validation_events", user_id) | _page_ids_for_user("workspace_changes", user_id)
    except Exception:
        pages = set()
    persons: set[str] = set()
    if pages:
        captures = _select_in("face_captures", "image_id", sorted(pages), "id,image_id")
        regions = _select_in("regions", "capture_id", [c["id"] for c in captures], "id,record_id",
                             paginate=True, chunk_size=50)
        by_record = _world()["persons_by_record"]
        for record_id in {r["record_id"] for r in regions if r.get("record_id")}:
            persons.update(by_record.get(record_id, ()))
    result = frozenset(persons)
    _helped_cache[user_id] = (time.monotonic(), result)
    return result


@router.get("/places")
def village_places(user: Annotated[User, Depends(current_user)]) -> dict:
    """Locais com pessoas documentadas (uma vila por local)."""
    world = _world(user)
    ids = list(world["villages"])
    places = {row["id"]: row for row in _select_in(
        "places", "id", ids, "id,name,kind,parent_id")} if ids else {}
    parent_ids = sorted({p["parent_id"] for p in places.values() if p.get("parent_id")})
    parents = {row["id"]: row.get("name") for row in _select_in(
        "places", "id", parent_ids, "id,name")} if parent_ids else {}
    result = []
    for place_id, village in world["villages"].items():
        place = places.get(place_id, {})
        result.append({
            "id": place_id,
            "name": place.get("name") or "Local sem nome",
            "kind": place.get("kind"),
            "parent_name": parents.get(place.get("parent_id") or ""),
            "freguesia": _freguesia_of(place_id).get("name"),
            "persons": len(village["persons"]),
            "houses": len(village["houses"]),
        })
    result.sort(key=lambda v: (-v["persons"], v["name"]))
    return {"villages": result, "unplaced_persons": world["unplaced"],
            "progress": _progress(user)}


def _village(place_id: str, user: User | None = None) -> dict:
    village = _world(user)["villages"].get(place_id)
    if not village:
        raise HTTPException(404, "Ainda não há pessoas documentadas neste local.")
    return village


@router.get("/{place_id}/manifest")
def village_manifest(place_id: str, user: Annotated[User, Depends(current_user)]) -> dict:
    """Dados globais da vila: extensão em chunks, população e progresso."""
    village = _village(place_id, user)
    progress = _progress(user)
    budget = progress["character_budget"]
    helped = _helped_persons(str(user.id))
    place = (_select_in("places", "id", [place_id], "id,name,kind,parent_id") or [{}])[0]
    chain = []
    parent_id = place.get("parent_id")
    for _ in range(4):
        if not parent_id:
            break
        row = (_select_in("places", "id", [parent_id], "id,name,parent_id") or [None])[0]
        if not row:
            break
        chain.append(row.get("name"))
        parent_id = row.get("parent_id")
    chunks: dict[tuple[int, int], dict] = {}
    people = village["persons"]
    for house in village["houses"]:
        entry = chunks.setdefault((house["cx"], house["cz"]),
                                  {"cx": house["cx"], "cz": house["cz"], "houses": 0, "persons": 0, "unlocked": 0})
        entry["houses"] += 1
        for member in house["members"]:
            if people[member]["household"] != house["id"]:
                continue
            entry["persons"] += 1
            entry["unlocked"] += _unlocked(people[member], budget, helped)
    chunks.setdefault((0, 0), {"cx": 0, "cz": 0, "houses": 0, "persons": 0, "unlocked": 0})
    total = len(village["persons"])
    unlocked = sum(entry["unlocked"] for entry in chunks.values())
    house_of = {member: house for house in village["houses"] for member in house["members"]
                if people[member]["household"] == house["id"]}
    helped_here = sorted((pid for pid in helped if pid in house_of),
                         key=lambda pid: village["persons"][pid]["name"])
    transitions = {year for person in people.values() for year, _ in person["household_periods"] if year is not None}
    for person in people.values():
        if person["birth_year"] is not None:
            transitions.add(person["birth_year"])
        if (end := person["death_year"] or person["end_year"]) is not None:
            transitions.add(end if person["death_year"] else end + 1)
    transitions.update(boundary for year in village.get("visits", {}) for boundary in (year, year + 1))
    return {
        "place": {"id": place_id, "name": place.get("name") or "Local sem nome",
                  "kind": place.get("kind"), "parents": chain},
        "chunk_size": CHUNK_SIZE,
        "slots_center": SLOTS_CENTER,
        "slots_per_chunk": SLOTS_PER_CHUNK,
        "household_change_years": sorted(year for year in transitions if year <= 9999),
        "documented_year": village.get("documented_year"),
        "chunks": sorted(chunks.values(), key=lambda c: (c["cz"], c["cx"])),
        "population": {"total": total, "unlocked": unlocked,
                       "houses": len(village["houses"])},
        "helped": {"count": len(helped_here), "persons": [
            {"id": pid, "name": village["persons"][pid]["name"],
             "cx": house_of[pid]["cx"], "cz": house_of[pid]["cz"]} for pid in helped_here[:60]]},
        "year_min": village["year_min"],
        "year_max": village["year_max"],
        "progress": progress,
    }


@router.get("/{place_id}/chunk/{cx}/{cz}")
def village_chunk(place_id: str, cx: int, cz: int,
                  user: Annotated[User, Depends(current_user)], year: Annotated[int | None, Query(ge=1, le=9999)] = None) -> dict:
    """Casas e moradores desbloqueados de um chunk."""
    village = _village(place_id, user)
    world = _world(user)
    budget = _progress(user)["character_budget"]
    helped = _helped_persons(str(user.id))
    year = year if year is not None else village.get("documented_year")
    houses = []

    def character(person, household):
        person_id = person["id"]
        return {
            **{k: v for k, v in person.items() if k not in ("unlock_rank", "household_periods")},
            "household": household, "helped": person_id in helped,
            "relations": [{"id": rid, "name": world["names"].get(rid, "—"), "kind": kind}
                          for rid, kind in world["relations"].get(person_id, {}).items()],
        }

    for house in village["houses"]:
        if house["cx"] != cx or house["cz"] != cz:
            continue
        members = []
        locked = 0
        for member_id in house["members"]:
            person = village["persons"][member_id]
            if household_at(person["household_periods"], year) != house["id"] or not _alive_at(person, year):
                continue
            if not _unlocked(person, budget, helped):
                locked += 1
                continue
            members.append(character(person, house["id"]))
        if members or locked:
            houses.append({"id": house["id"], "slot": house["slot"], "family": house.get("family"),
                           "members": members, "locked_members": locked})
    visitors = []
    if (cx, cz) == (0, 0):
        for pid in sorted(village.get("visits", {}).get(year, ())):
            person = village["visitors"][pid]
            if _unlocked(person, budget, helped) and _alive_at(person, year):
                residence = world["home_places"].get(household_at(person["household_periods"], year))
                visitors.append({**character(person, None), "visitor": bool(residence), "residence_id": residence})
        residence_ids = sorted({p["residence_id"] for p in visitors if p["residence_id"]})
        if residence_ids:
            names = {row["id"]: row["name"] for row in _select_in("places", "id", residence_ids, "id,name")}
            for visitor in visitors:
                visitor["residence_name"] = names.get(visitor["residence_id"])
    return {"cx": cx, "cz": cz, "houses": houses, "visitors": visitors}


@router.get("/{place_id}/person/{person_id}")
def village_person(place_id: str, person_id: str,
                   user: Annotated[User, Depends(current_user)]) -> dict:
    """Ficha do personagem: aparições documentais em ordem cronológica."""
    village = _village(place_id, user)
    person = village["persons"].get(person_id) or village.get("visitors", {}).get(person_id)
    budget = _progress(user)["character_budget"]
    if not person or not _unlocked(person, budget, _helped_persons(str(user.id))):
        raise HTTPException(404, "Personagem não encontrado ou ainda bloqueado.")
    events = [{
        "year": a.get("event_year"),
        "date_detail": a.get("date_detail"),
        "label": f"{a.get('record_type_label')} — {a.get('role_label')}",
        "place": a.get("parish") or a.get("place"),
        "record_id": a.get("record_id"),
        "verified": a.get("is_verified"),
    } for a in _visible_appearances(_appearances([person_id]), user).get(person_id, [])]
    world = _world(user)
    documented = [item for item in world.get("historical_evidence", [])
                  if person_id in (item["person_id"], item["related_person_id"])]
    places = {row["id"]: row["name"] for row in _select_in("places", "id", sorted({item["place_id"] for item in documented
              if item.get("place_id")}), "id,name")}
    links = [{**item, "place_name": places.get(item["place_id"]), "subject_name": world["names"].get(item["person_id"]),
              "related_person_name": world["names"].get(item["related_person_id"])} for item in documented]
    return {"id": person_id, "events": events, "historical_evidence": links, **{key: person.get(key) for key in (
        "birth_date_detail", "birth_estimate", "death_date_detail",
    )}}


# ---------------------------------------------------------------------------
# Freguesia, igreja (orago e eventos), cemitério, casas e resumo da vila.
# ---------------------------------------------------------------------------

_TYPE_LABEL = {"baptism": "Batismo", "marriage": "Casamento", "death": "Óbito"}
_parish_cache: dict[str, tuple[float, dict]] = {}


def _place_rows(ids: list[str]) -> dict[str, dict]:
    return {row["id"]: row for row in _select_in("places", "id", ids, "id,name,kind,parent_id")} if ids else {}


def _freguesia_of(place_id: str) -> dict:
    """O próprio local se for freguesia, senão o ascendente mais próximo que seja."""
    current = _place_rows([place_id]).get(place_id) or {"id": place_id, "name": "Local sem nome", "kind": None}
    first = current
    for _ in range(5):
        if str(current.get("kind") or "").startswith("freguesia"):
            return current
        parent_id = current.get("parent_id")
        if not parent_id:
            break
        current = _place_rows([parent_id]).get(parent_id)
        if not current:
            break
    return first


def _orago(freguesia: dict, contents: list[dict]) -> tuple[str | None, str | None]:
    """(orago, fonte). Cadastro de lugares primeiro; senão, o nome escrito nos assentos."""
    rows = _client().table("place_name_variants").select("name,valid_from,valid_to").eq(
        "place_id", freguesia["id"]).eq("name_type", "orago").execute().data or []
    if rows:
        rows.sort(key=lambda r: r.get("valid_from") or "")
        return rows[-1]["name"], "cadastro"
    counts: dict[str, int] = {}
    own = _fold(freguesia.get("name") or "")
    for content in contents:
        parish = (content.get("parish") or "").strip()
        if parish and _fold(parish) != own:
            counts[parish] = counts.get(parish, 0) + 1
    if counts:
        return max(counts.items(), key=lambda kv: kv[1])[0], "assento"
    return None, None


def _book_year(document: dict | None, collection: dict | None) -> int | None:
    """Ano do livro quando ele cobre um único ano (para datas ainda não transcritas)."""
    meta = (document or {}).get("metadata") or {}
    if meta.get("start_year") and meta.get("start_year") == meta.get("end_year"):
        return int(meta["start_year"])
    start, end = _year((collection or {}).get("start_date")), _year((collection or {}).get("end_date"))
    return start if start and start == end else None


def _cast_sex(name: str | None, gender: str | None) -> str:
    text = (gender or "").lower()
    if "fem" in text:
        return "F"
    if "masc" in text:
        return "M"
    return _infer_sex(name or "", set())[0]


def event_cast(rtype: str, people: list[dict], content: dict, baptism: dict, wedding: dict, burial: dict) -> dict:
    """Elenco da cena 3D do evento, só com o que foi confirmado no registro.

    Batismo: padre, batizado (bebê), pai, mãe, padrinho e madrinha.
    Casamento: padre e os dois nubentes (+ testemunhas nomeadas).
    Óbito: padre, falecido (caixão) e quem declarou o óbito.
    Faltando alguém, a cena usa figurantes sem nome."""
    def clean(value) -> str | None:
        text = " ".join(str(value or "").split()).strip(" ,.;")
        return text or None

    by_role = {m.get("role"): m for m in people}
    person = lambda role: (by_role.get(role) or {}).get("person_id")  # noqa: E731
    cast = {"priest": clean(content.get("scribe_name"))}
    if rtype == "baptism":
        child = by_role.get("referred") or {}
        cast.update(child={"name": clean(child.get("name")), "person_id": child.get("person_id"),
                           "sex": _cast_sex(child.get("name"), baptism.get("baptized_gender"))},
                    father=clean(baptism.get("father_name")), mother=clean(baptism.get("mother_name")),
                    godfather=clean(baptism.get("godfather_name")), godmother=clean(baptism.get("godmother_name")))
    elif rtype == "marriage":
        cast.update(spouses=[{"name": clean((by_role.get(role) or {}).get("name")), "person_id": person(role)}
                             for role in ("spouse_a", "spouse_b")],
                    witnesses=[w for w in (clean(wedding.get("witness_a")), clean(wedding.get("witness_b"))) if w])
    elif rtype == "death":
        deceased = by_role.get("referred") or {}
        cast.update(deceased={"name": clean(deceased.get("name")), "person_id": deceased.get("person_id")},
                    informant=clean(burial.get("informant_name")))
    return cast


def _parish_data(freguesia: dict, user: User | None = None) -> dict:
    scope = "public" if user is not None and not is_workspace_admin(user) else "all"
    cache_key = f'{scope}:{freguesia["id"]}'
    cached = _parish_cache.get(cache_key)
    if cached and time.monotonic() - cached[0] < CACHE_TTL_SECONDS:
        return cached[1]
    client = _client()
    collections = {row["id"]: row for row in client.table("collections").select(
        "id,title,start_date,end_date,book_type").eq("place_id", freguesia["id"]).execute().data or []}
    documents = {row["id"]: row for row in _select_in(
        "documents", "collection_id", list(collections), "id,collection_id,title,metadata")}
    if scope == "public":
        visible = visible_document_ids(user, documents)
        documents = {did: row for did, row in documents.items() if did in visible}
    records = _select_in("records", "document_id", list(documents),
                         "id,document_id,record_type,is_verified", paginate=True)
    known = {r["id"] for r in records}
    linked = client.table("record_content").select("record_id").eq("parish_id", freguesia["id"]).execute().data or []
    extra = [r["record_id"] for r in linked if r["record_id"] not in known]
    records += _select_in("records", "id", extra, "id,document_id,record_type,is_verified")
    if scope == "public" and extra:
        visible = visible_document_ids(user, (row["document_id"] for row in records))
        records = [row for row in records if row["document_id"] in visible]
    records = [r for r in records if r.get("record_type") in _TYPE_LABEL]
    ids = [r["id"] for r in records]
    contents = {row["record_id"]: row for row in _select_in(
        "record_content", "record_id", ids)}
    births = {row["record_id"]: row for row in _select_in(
        "baptism_record_content_expanded", "record_id", ids)}
    weddings = {row["record_id"]: row for row in _select_in(
        "marriage_record_content_expanded", "record_id", ids, "record_id,witness_a,witness_b")}
    burials = {row["record_id"]: row for row in _select_in(
        "death_record_content", "record_id", ids)}
    mentions: dict[str, list[dict]] = {}
    for row in _select_in("record_persons", "record_id", ids, "record_id,seq,role,name,person_id"):
        mentions.setdefault(row["record_id"], []).append(row)

    events = []
    for record in records:
        rid = record["id"]
        rtype = record["record_type"]
        document = documents.get(record.get("document_id") or "")
        collection = collections.get((document or {}).get("collection_id") or "")
        content = contents.get(rid) or {}
        detail = record_date_detail(content)
        if content.get("event_date_detail") or content.get("event_date"):
            date = parse_pt_datetime(exact_iso_day(detail))
        else:
            date = parse_pt_datetime(content.get("event_datetime"))
        if detail and date and detail.get("time"):
            date.update(hour=int(detail["time"][:2]),
                        minute=int(detail["time"][3:5]) if detail.get("time_precision") != "hour" else None)
        year = year_for_display(detail) or _book_year(document, collection)
        people = sorted(mentions.get(rid, []), key=lambda m: m.get("seq") or 0)
        principal = [m for m in people if m.get("role") in ("referred", "spouse_a", "spouse_b")]
        names = [m.get("name") for m in principal if m.get("name")]
        label = _TYPE_LABEL[rtype] + (" de " + " e ".join(names) if names else "")
        extra_dates = []
        if births.get(rid, {}).get("birth_datetime"):
            text = births[rid]["birth_datetime"]
            birth_detail = record_birth_detail(births[rid], detail)
            birth = parse_pt_datetime(exact_iso_day(birth_detail) if birth_detail else text)
            extra_dates.append({"label": "Nascimento", "date": birth, "date_detail": birth_detail, "text": text})
        if burials.get(rid, {}).get("burial_datetime"):
            text = burials[rid]["burial_datetime"]
            burial_detail = burials[rid].get("burial_date_detail")
            burial = parse_pt_datetime(exact_iso_day(burial_detail) if burial_detail else text)
            extra_dates.append({"label": "Sepultura", "date": burial, "date_detail": burial_detail or detail_from_parts(burial),
                                "text": text})
        events.append({
            "record_id": rid, "type": rtype, "type_label": _TYPE_LABEL[rtype], "label": label,
            "year": year, "date": date, "date_detail": detail, "date_text": content.get("event_datetime"),
            "extra_dates": extra_dates, "verified": bool(record.get("is_verified")),
            "scribe": (contents.get(rid) or {}).get("scribe_name") or None,
            "book": (document or {}).get("title"),
            "people": [{"name": m.get("name"), "role": m.get("role"), "person_id": m.get("person_id")}
                       for m in people if m.get("name")],
            "burial_place": (burials.get(rid) or {}).get("burial_place"),
            "cast": event_cast(rtype, people, contents.get(rid) or {}, births.get(rid) or {},
                               weddings.get(rid) or {}, burials.get(rid) or {}),
        })
    events.sort(key=lambda e: (e["year"] or 9999, (e["date"] or {}).get("month") or 0,
                               (e["date"] or {}).get("day") or 0))

    images = _select_in("images", "document_id", list(documents), "id,document_id,workflow_status", paginate=True)
    pages_by_doc: dict[str, list[str]] = {}
    for image in images:
        pages_by_doc.setdefault(image["document_id"], []).append(image.get("workflow_status") or "pending")
    pages_total = len(images)
    pages_done = sum(1 for i in images if i.get("workflow_status") == "completed")
    books_done = sum(1 for statuses in pages_by_doc.values() if statuses and all(s == "completed" for s in statuses))
    orago, orago_source = _orago(freguesia, list(contents.values()))
    data = {
        "events": events,
        "orago": orago, "orago_source": orago_source,
        "books": {"total": len(documents), "completed": books_done, "pages_total": pages_total,
                  "pages_completed": pages_done,
                  "percent": round(100 * pages_done / pages_total) if pages_total else 0},
        "counts": {key: sum(1 for e in events if e["type"] == key) for key in _TYPE_LABEL},
    }
    _parish_cache[cache_key] = (time.monotonic(), data)
    return data


def _parish_title(freguesia: dict, orago: str | None) -> str:
    name = freguesia.get("name") or "—"
    return f"Paróquia de {orago} — Freguesia de {name}" if orago else f"Freguesia de {name}"


@router.get("/{place_id}/summary")
def village_summary(place_id: str, user: Annotated[User, Depends(current_user)]) -> dict:
    """Números do menu lateral: pessoas, idades, eventos e progresso dos livros."""
    village = _village(place_id, user)
    freguesia = _freguesia_of(place_id)
    parish = _parish_data(freguesia, user)
    budget = _progress(user)["character_budget"]
    helped = _helped_persons(str(user.id))
    lifespans = [[p["birth_year"], p["death_year"] or p["end_year"]]
                 for p in village["persons"].values() if _unlocked(p, budget, helped) and p["birth_year"]]
    return {
        "persons": len(village["persons"]),
        "lifespans": lifespans,
        "events": len(parish["events"]),
        "event_counts": parish["counts"],
        "books": parish["books"],
        "freguesia": {"id": freguesia["id"], "name": freguesia.get("name")},
    }


def _surname(name: str | None, given_only: bool, family: str | None) -> tuple[str | None, bool]:
    """Sobrenome da pessoa; quem só tem o nome de batismo herda o da família (inferido)."""
    parts = (name or "").split()
    if not given_only and len(parts) > 1:
        return parts[-1], False
    return (family, True) if family else (None, False)


_STATS_FIELDS = ("id", "name", "sex", "sex_estimated", "birth_year", "birth_estimated", "death_year",
                 "end_year", "end_estimated", "verified", "household")


@router.get("/{place_id}/stats")
def village_stats(place_id: str, user: Annotated[User, Depends(current_user)]) -> dict:
    """Estatísticas do local (secção abaixo do mapa). Só leitura e iguais para todos os
    níveis: usam todas as pessoas documentadas, não só as desbloqueadas no jogo."""
    village = _village(place_id, user)
    freguesia = _freguesia_of(place_id)
    parish = _parish_data(freguesia, user)
    families = {house["id"]: house.get("family") for house in village["houses"]}
    home_places = _world(user)["home_places"]
    persons = []
    for person in village["persons"].values():
        surname, inferred = _surname(person["name"], person.get("given_only", False),
                                     families.get(person.get("household") or ""))
        persons.append({**{key: person.get(key) for key in _STATS_FIELDS},
                        "residence_periods": [(year, home if home_places.get(home) == place_id else None)
                                              for year, home in person["household_periods"]],
                        "surname": surname, "surname_inferred": inferred})
    events = [{"type": e["type"], "year": e["year"], "month": (e["date"] or {}).get("month"),
               "verified": e["verified"], "scribe": e.get("scribe"), "transcribed": bool(e["people"])}
              for e in parish["events"]]
    return {
        "freguesia": {"id": freguesia["id"], "name": freguesia.get("name")},
        "persons": persons,
        "families": families,
        "events": events,
        "books": parish["books"],
    }


@router.get("/{place_id}/parish")
def village_parish(place_id: str, user: Annotated[User, Depends(current_user)]) -> dict:
    """Igreja: freguesia, orago e assentos registados nos livros da paróquia."""
    _village(place_id, user)
    freguesia = _freguesia_of(place_id)
    parish = _parish_data(freguesia, user)
    return {
        "freguesia": {"id": freguesia["id"], "name": freguesia.get("name")},
        "orago": parish["orago"], "orago_source": parish["orago_source"],
        "title": _parish_title(freguesia, parish["orago"]),
        "events": parish["events"], "counts": parish["counts"], "books": parish["books"],
    }


@router.get("/{place_id}/cemetery")
def village_cemetery(place_id: str, user: Annotated[User, Depends(current_user)]) -> dict:
    """Sepultados: óbitos assentados na paróquia + moradores com óbito documentado."""
    village = _village(place_id, user)
    freguesia = _freguesia_of(place_id)
    parish = _parish_data(freguesia, user)
    index = _world(user)["index"]
    buried: dict[str, dict] = {}
    for event in parish["events"]:
        if event["type"] != "death":
            continue
        deceased = next((p for p in event["people"] if p["role"] == "referred"), None)
        if not deceased:
            continue
        person = index.get(deceased.get("person_id") or "") or {}
        key = deceased.get("person_id") or f"r:{event['record_id']}"
        buried[key] = {
            "person_id": deceased.get("person_id"), "name": deceased["name"],
            "birth_year": person.get("birth_year"), "death_year": event["year"],
            "date": event["date"], "burial_place": event.get("burial_place"),
            "record_id": event["record_id"], "source": "assento de óbito",
        }
    home_places = _world(user)["home_places"]
    for person in village["persons"].values():
        if (person["death_year"] and person["id"] not in buried
                and home_places.get(household_at(person["household_periods"], person["death_year"])) == place_id):
            buried[person["id"]] = {
                "person_id": person["id"], "name": person["name"], "birth_year": person["birth_year"],
                "death_year": person["death_year"], "date": None, "burial_place": None,
                "record_id": None, "source": "data de óbito no cadastro de pessoas",
            }
    people = sorted(buried.values(), key=lambda b: (b["death_year"] or 9999, b["name"]))
    return {"freguesia": {"id": freguesia["id"], "name": freguesia.get("name")},
            "title": f"Cemitério da freguesia de {freguesia.get('name') or '—'}", "buried": people}


_KIN = {"parent": "Pai/mãe", "child": "Filho(a)", "spouse": "Cônjuge", "sibling": "Irmão(ã)",
        "godparent": "Padrinho/madrinha", "godchild": "Afilhado(a)"}


@router.get("/{place_id}/house")
def village_house(place_id: str, user: Annotated[User, Depends(current_user)],
                  id: str = Query(..., min_length=3), year: Annotated[int | None, Query(ge=1, le=9999)] = None) -> dict:
    """Casa: moradores desbloqueados e todos os familiares, com nascimento e óbito."""
    village = _village(place_id, user)
    world = _world(user)
    house = next((h for h in village["houses"] if h["id"] == id), None)
    if not house:
        raise HTTPException(404, "Casa não encontrada nesta vila.")
    year = year if year is not None else village.get("documented_year")
    budget = _progress(user)["character_budget"]
    helped = _helped_persons(str(user.id))
    dates = ("birth_year", "death_year", "end_year", "end_estimated")
    members, locked = [], 0
    for member_id in house["members"]:
        person = village["persons"][member_id]
        if household_at(person["household_periods"], year) != house["id"] or not _alive_at(person, year):
            continue
        if not _unlocked(person, budget, helped):
            locked += 1
            continue
        members.append({"id": member_id, "name": person["name"], "sex": person["sex"],
                        **{k: person[k] for k in dates}})
    if not members and not locked:
        raise HTTPException(404, "Casa sem residência documentada neste ano.")
    member_ids = {m["id"] for m in members}
    relatives: dict[str, dict] = {}
    for member in members:
        for rid, kind in world["relations"].get(member["id"], {}).items():
            if rid in member_ids:
                continue
            info = world["index"].get(rid, {"name": world["names"].get(rid, "—")})
            periods = info.get("household_periods")
            residence = world["home_places"].get(household_at(periods, year)) if periods else info.get("village")
            entry = relatives.setdefault(rid, {"id": rid, "name": info.get("name"),
                                               **{k: info.get(k) for k in dates},
                                               "lives_here": residence == place_id, "residence_known": bool(residence),
                                               "links": []})
            entry["links"].append(f"{_KIN.get(kind, kind)} de {member['name']}")
    surname = house.get("family")
    alone = members[0]["name"] if len(members) == 1 else None
    return {"id": house["id"], "family": f"Família {surname}" if surname else f"Casa de {alone}" if alone else "Família",
            "members": members, "locked_members": locked,
            "relatives": sorted(relatives.values(), key=lambda r: (r.get("birth_year") or 9999, r["name"] or ""))}
