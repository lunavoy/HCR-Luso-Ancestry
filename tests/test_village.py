"""Vila 3D: espiral de chunks, lotes, sexo inferido e desbloqueio."""

import re
from pathlib import Path
from types import SimpleNamespace

from app.backend.app.api import village

LAYOUT_TS = Path(__file__).resolve().parents[1] / "app/frontend/src/village/layout.ts"


def test_documented_death_excludes_character_from_that_year():
    person = {"birth_year": 1833, "death_year": 1889, "end_year": 1900}
    assert not village._alive_at(person, 1832)
    assert village._alive_at(person, 1833)
    assert village._alive_at(person, 1888)
    assert not village._alive_at(person, 1889)
    assert not village._alive_at(person, 1890)


def test_spiral_covers_each_ring_once():
    seen = [village.spiral_chunk(i) for i in range(0, 1 + 4 * 3 * 4)]
    assert len(set(seen)) == len(seen)
    assert seen[0] == (0, 0)
    assert {max(abs(x), abs(z)) for x, z in seen[1:9]} == {1}
    assert max(max(abs(x), abs(z)) for x, z in seen) == 3


def test_frontend_spiral_uses_same_walk_as_backend():
    # O frontend (layout.ts) reimplementa a espiral; os lados precisam bater.
    source = LAYOUT_TS.read_text(encoding="utf-8")
    sides = re.findall(r"return \[([^\]]+)\]", source.split("export function spiralChunk")[1].split("\n}\n")[0])
    assert sides == ["0, 0", "ring, -ring + 1 + step", "ring - 1 - step, ring", "-ring, ring - 1 - step", "-ring + 1 + step, -ring"]


def test_slots_fill_center_then_spiral():
    assert [village._slot_of(i) for i in range(village.SLOTS_CENTER)] == [(0, 0, s) for s in range(village.SLOTS_CENTER)]
    assert village._slot_of(village.SLOTS_CENTER) == (1, 0, 0)
    assert village._slot_of(village.SLOTS_CENTER + village.SLOTS_PER_CHUNK) == (1, 1, 0)


def test_sex_prefers_role_over_name():
    assert village._infer_sex("Maria José", {"father"}) == ("M", False)
    assert village._infer_sex("José Maria", set()) == ("M", True)
    assert village._infer_sex("Isabel Teixeira", set()) == ("F", True)
    assert village._infer_sex("Adriana Augusta", {"mother"}) == ("F", False)


def test_progress_budget_and_admin(monkeypatch):
    monkeypatch.setattr(village, "personal_stats", lambda _uid: {"confirmedLines": 12})
    member = village._progress(SimpleNamespace(id="u", app_metadata={}))
    assert member["character_budget"] == 12 // village.LINES_PER_CHARACTER
    assert member["lines_to_next"] == village.LINES_PER_CHARACTER - 12 % village.LINES_PER_CHARACTER
    assert [t["unlocked"] for t in member["tiers"]] == [True, True, False, False, False]
    admin = village._progress(SimpleNamespace(id="a", app_metadata={"workspace_admin": True}))
    assert admin["character_budget"] is None
    assert village._unlocked({"unlock_rank": 10**6}, None)
    assert not village._unlocked({"unlock_rank": 2}, 2)


def test_center_chunk_has_no_houses():
    assert village.SLOTS_CENTER == 0
    assert village._slot_of(0)[:2] != (0, 0)


def test_parse_written_dates():
    from app.backend.app.api.pt_dates import parse_pt_datetime as parse
    assert parse("dezenove dias do mez de janeiro do anno de mil novecentos e tres,") == \
        {"year": 1903, "month": 1, "day": 19, "hour": None, "minute": None}
    assert parse("às seis horas da tarde do dia onze do mez e anno supra")["hour"] == 18
    assert parse("primeiro dia de Março de mil e oitocentos e cincoenta e dois")["year"] == 1852
    assert parse("Aos vinte e sete dias do mes de Setembro, pelas dez horas e meia")["minute"] == 30
    assert parse("1903-01-19")["day"] == 19
    assert parse("sem data") is None and parse(None) is None


def test_helped_persons_come_from_records_on_pages_with_saved_work(monkeypatch):
    village._helped_cache.clear()
    pages = {"line_validation_events": {"page-a"}, "workspace_changes": {"page-b"}}
    monkeypatch.setattr(village, "_page_ids_for_user", lambda table, uid: pages[table])
    rows = {
        "face_captures": [{"id": "cap-a", "image_id": "page-a"}, {"id": "cap-b", "image_id": "page-b"}],
        "regions": [{"id": "r1", "record_id": "rec-1"}, {"id": "r2", "record_id": None}, {"id": "r3", "record_id": "rec-2"}],
    }
    monkeypatch.setattr(village, "_select_in", lambda table, *a, **k: rows[table])
    monkeypatch.setattr(village, "_world", lambda: {"persons_by_record": {
        "rec-1": ["ana", "joao"], "rec-2": ["maria"], "rec-other": ["nobody"]}})
    helped = village._helped_persons("u")
    assert helped == {"ana", "joao", "maria"}
    # Ajudar desbloqueia a pessoa mesmo sem orçamento de linhas.
    assert village._unlocked({"id": "ana", "unlock_rank": 99}, 0, helped)
    assert not village._unlocked({"id": "nobody", "unlock_rank": 99}, 0, helped)


def test_book_places_map_pages_to_the_collection_place(monkeypatch):
    rows = {
        "images": [{"id": "p1", "document_id": "d1"}, {"id": "p2", "document_id": "d2"}],
        "documents": [{"id": "d1", "collection_id": "c1"}, {"id": "d2", "collection_id": "c2"}],
        "collections": [{"id": "c1", "place_id": "tinhela"}, {"id": "c2", "place_id": None}],
    }
    monkeypatch.setattr(village, "_select_in", lambda table, *a, **k: rows[table])
    # Página de livro sem lugar cadastrado não inventa vila.
    assert village._book_places({"p1", "p2"}) == {"p1": "tinhela"}
    assert village._book_places(set()) == {}


def test_surname_falls_back_to_family_for_given_name_only():
    assert village._surname("Maria de Oliveira", False, "Teixeira") == ("Oliveira", False)
    assert village._surname("José Maria", True, "Oliveira") == ("Oliveira", True)
    assert village._surname("José", False, None) == (None, False)
