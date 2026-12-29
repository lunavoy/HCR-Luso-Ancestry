"""Montagem da segmentação (áreas desenhadas + sugestões por registro) e escolha das linhas a realinhar."""
from __future__ import annotations

import uuid
from pathlib import Path

import cv2
import numpy as np
import pytest
from shapely.geometry import Polygon

from app.backend.app.api import pages, word_alignment
from segmentation.crops import KrakenInput

PAGE = str(uuid.uuid4())
WIDTH, HEIGHT = 1600, 1000
ANCHOR = {"id": "area-humana", "polygon": [[100, 0], [800, 0], [800, 90], [100, 90]], "origin": "human"}


def _write(image: np.ndarray, x0: int, x1: int, y: int) -> None:
    """Traços inclinados, como letra manuscrita, de x0 a x1."""
    for x in range(x0 + 2, x1 - 8, 12):
        cv2.line(image, (x, y + 30), (x + 6, y + 8), 0, 2)


def _line(line_id: str, x0: int, x1: int, y: int, region_id: str = "kraken-1") -> dict:
    return {"id": line_id, "region_id": region_id, "polygon": [[x0, y], [x1, y], [x1, y + 40], [x0, y + 40]],
            "baseline": [[x0 + 1, y + 32], [x1 - 1, y + 32]], "source_xml_id": line_id, "reading_order": 1}


def _page():
    image = np.full((HEIGHT, WIDTH), 255, dtype=np.uint8)
    crop_lines = [_line("cab", 200, 1000, 20, region_id="ignorado")]
    _write(image, 200, 1000, 20)
    rest_lines = []
    y = 120
    for record in range(2):
        for index in range(5):
            x0 = 260 if index == 0 else 200
            x1 = 1500 if index < 4 else 900
            rest_lines.append(_line(f"r{record}-l{index}", x0, x1, y))
            _write(image, x0, x1, y)
            y += 50
        y += 30
    for line_id, top in (("m0", 120), ("m1", 400)):
        rest_lines.append(_line(line_id, 20, 150, top))
        _write(image, 20, 150, top)
    ok, encoded = cv2.imencode(".png", image)
    assert ok
    parts = [
        (KrakenInput(Path("a.png"), Path("a.xml"), "a1:", 100, 0, ANCHOR["id"]),
         {"regions": [], "lines": crop_lines, "words": [], "transcriptions": []}),
        (KrakenInput(Path("rest.png"), Path("page.xml")),
         {"regions": [{"id": "kraken-1", "polygon": [[0, 0], [WIDTH, 0], [WIDTH, HEIGHT], [0, HEIGHT]]}],
          "lines": rest_lines, "words": [], "transcriptions": []}),
    ]
    return parts, encoded.tobytes()


def test_drawn_area_keeps_its_lines_and_the_rest_becomes_one_suggestion_per_record(monkeypatch):
    monkeypatch.delenv("RECORD_PROPOSALS", raising=False)
    parts, content = _page()
    page = {"id": PAGE, "width_px": WIDTH, "height_px": HEIGHT, "document_id": None}
    out = pages._assemble_segmentation(page, {"id": "cap"}, parts, [ANCHOR], content)

    lines = {line["id"]: line for line in out["lines"]}
    assert lines["cab"]["region_id"] == ANCHOR["id"]
    assert max(p[0] for p in lines["cab"]["polygon"]) <= 800  # não atravessa a área desenhada

    regions = out["regions"]
    assert out["record_proposals"] == 2 and len(regions) == 2
    for region in regions:
        # sugestão = área sem função, sem associação documental
        assert region["region_type"] == "unclassified"
        assert region["origin"] == "auto_segmentation"
        assert "record_id" not in region
        assert region["source_xml_id"].startswith(pages.RECORD_PROPOSAL_PREFIX)
        assert Polygon(region["polygon"]).intersection(Polygon(ANCHOR["polygon"])).area < 1
    first, second = (region["id"] for region in regions)
    assert {line_id for line_id, line in lines.items() if line["region_id"] == first} == {"m0", *(f"r0-l{i}" for i in range(5))}
    assert {line_id for line_id, line in lines.items() if line["region_id"] == second} == {"m1", *(f"r1-l{i}" for i in range(5))}


def test_without_suggestions_the_kraken_block_is_kept(monkeypatch):
    monkeypatch.setenv("RECORD_PROPOSALS", "0")
    parts, content = _page()
    page = {"id": PAGE, "width_px": WIDTH, "height_px": HEIGHT, "document_id": None}
    out = pages._assemble_segmentation(page, {"id": "cap"}, parts, [ANCHOR], content)
    assert [region["id"] for region in out["regions"]] == ["kraken-1"]
    assert out["record_proposals"] == 0


# --- quais linhas podem ter as palavras refeitas ------------------------------------

def _store(words: list[dict], references: dict[str, list[dict]] | None = None):
    tables = {
        "face_captures": [{"id": "cap", "image_id": PAGE}],
        "regions": [{"id": "reg", "capture_id": "cap", "source_xml_id": "r"}],
        "lines": [
            {"id": f"l{i}", "region_id": "reg", "polygon": [[0, 0], [10, 0], [10, 5], [0, 5]],
             "baseline": [[0, 4], [10, 4]], "reading_order": i} for i in range(1, 6)],
        "line_transcriptions": [
            {"line_id": "l1", "text": "Aos vinte e dois dias,", "source": "human", "is_current": True},
            {"line_id": "l2", "text": "Maria, filha", "source": "human", "is_current": True},
            {"line_id": "l3", "text": "de Manoel", "source": "htr", "is_current": True},
            {"line_id": "l4", "text": "Maria, filha", "source": "human", "is_current": True},
            {"line_id": "l5", "text": "e de Rosa", "source": "human", "is_current": True},
        ],
        "words": words,
        **(references or {}),
    }

    def select_in(table, column, values, columns="*", **_):
        wanted = set(values)
        return [row for row in tables.get(table, []) if row.get(column) in wanted]
    return select_in


def _word(word_id, line_id, seq, text, **extra):
    return {"id": word_id, "line_id": line_id, "seq": seq, "text": text, "origin": "auto_segmentation", **extra}


def test_only_lines_with_corrected_text_and_untouched_words_are_realigned(monkeypatch):
    words = [
        _word("a", "l1", 1, "Aosvinte"), _word("b", "l1", 2, "e"),            # IA errou: pode refazer
        _word("c", "l2", 1, "Maria"), _word("d", "l2", 2, ","), _word("e", "l2", 3, "filha"),  # já confere
        _word("f", "l4", 1, "Maria,", origin="human"),                         # pessoa ajustou
        _word("g", "l5", 1, "ede"),                                            # citada numa menção
    ]
    monkeypatch.setattr(pages, "_select_in", _store(words, {"mention_words": [{"word_id": "g"}]}))
    ready, reasons = word_alignment.alignable_lines(PAGE)
    assert [line["id"] for line in ready] == ["l1"]
    assert ready[0]["text"] == "Aos vinte e dois dias," and ready[0]["word_ids"] == ["a", "b"]
    assert reasons == {"palavras já conferem com o texto": 1, "sem texto corrigido": 1,
                       "palavras já trabalhadas por pessoas": 2}


@pytest.mark.parametrize("field", ["entity_type", "normalized_text", "is_verified"])
def test_annotated_words_protect_the_line(monkeypatch, field):
    words = [_word("a", "l1", 1, "Aosvinte", **{field: True if field == "is_verified" else "x"})]
    monkeypatch.setattr(pages, "_select_in", _store(words))
    ready, _ = word_alignment.alignable_lines(PAGE, ["l1"])
    assert ready == []


# --- segmentar o livro inteiro ----------------------------------------------------

def test_book_button_reports_pages_already_running_and_already_segmented(monkeypatch):
    from types import SimpleNamespace
    rows = [{"id": "p1", "status": "annotated", "pagexml_storage_path": "x.xml"},
            {"id": "p2", "status": "imported", "pagexml_storage_path": None},
            {"id": "p3", "status": "imported", "pagexml_storage_path": None}]
    sent: list[str] = []
    monkeypatch.setattr(pages.ai_queue, "use_queue", lambda: False)
    monkeypatch.setattr(pages, "_document_images", lambda document_id: rows)
    monkeypatch.setattr(pages, "_server_acquirable", lambda row: True)
    monkeypatch.setattr(pages, "_queue_segment", lambda page_id: sent.append(page_id) or True)
    monkeypatch.setattr(pages, "_segmenting", {"p2"})
    out = pages.segment_document("livro", SimpleNamespace(id="u"))
    assert sent == ["p3"]
    assert (out["queued"], out["already_running"], out["already_segmented"]) == (1, 1, 1)
    progress = pages.document_segment_progress("livro")
    assert (progress["segmented"], progress["running"], progress["waiting"]) == (1, 1, 1)
