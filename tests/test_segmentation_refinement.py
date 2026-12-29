"""Melhorias da IA sem fine-tuning: áreas, linhas, palavras e registros."""
from __future__ import annotations

import uuid
from pathlib import Path

import cv2
import numpy as np
import pytest

from database.annotations import pagexml_to_rows
from segmentation import crops, records
from segmentation.align_words import ctc_align, encode_for_model, units_from_cuts
from segmentation.refine import clip_to_area, ink_spans, refine_lines, subtract_areas
from segmentation.tokens import join_tokens, tokenize

PAGE = str(uuid.uuid4())


# --- palavras e sinais ------------------------------------------------------

def test_tokens_separate_punctuation_and_keep_connectors():
    tokens = tokenize("Aos vinte e dois dias, do mez de Março de 1903.")
    assert [t.text for t in tokens] == ["Aos", "vinte", "e", "dois", "dias", ",", "do", "mez", "de", "Março", "de", "1903", "."]
    assert {t.text: t.kind for t in tokens}[","] == "symbol"
    assert {t.text: t.kind for t in tokens}["1903"] == "numeral"
    assert [t.text for t in tokenize("D.ª Maria, 1.º filho")] == ["D.ª", "Maria", ",", "1.º", "filho"]


@pytest.mark.parametrize("text", [
    "Aos vinte e dois dias, do mez de Março de 1903.",
    "de 2 d'abril de 1862- Vai no",
    "filho (legitimo) de «Manuel»; e Ma-",
])
def test_join_tokens_restores_line_text(text):
    assert join_tokens([t.text for t in tokenize(text)]) == text


def test_kraken_word_with_comma_is_split_using_glyph_boxes(tmp_path: Path):
    glyphs = "".join(
        f'<Glyph id="c{i}"><Coords points="{10 + 10 * i},10 {20 + 10 * i},10 {20 + 10 * i},40 {10 + 10 * i},40"/>'
        f'<TextEquiv><Unicode>{ch}</Unicode></TextEquiv></Glyph>' for i, ch in enumerate("dias,"))
    (tmp_path / "p.xml").write_text(f"""<PcGts xmlns="http://schema.primaresearch.org/PAGE/gts/pagecontent/2019-07-15">
  <Page imageFilename="p.jpg" imageWidth="300" imageHeight="200">
    <TextRegion id="r1"><Coords points="0,0 290,0 290,190 0,190"/>
      <TextLine id="l1"><Coords points="10,10 280,10 280,40 10,40"/><Baseline points="10,35 280,35"/>
        <Word id="w1"><Coords points="10,10 60,10 60,40 10,40"/>{glyphs}<TextEquiv><Unicode>dias,</Unicode></TextEquiv></Word>
        <Word id="w2"><Coords points="70,10 90,10 90,40 70,40"/><TextEquiv><Unicode>e</Unicode></TextEquiv></Word>
      </TextLine>
    </TextRegion>
  </Page>
</PcGts>""", encoding="utf-8")
    words = pagexml_to_rows(tmp_path / "p.xml", PAGE)["words"]
    assert [(w["text"], w["token_kind"], w["seq"]) for w in words] == [("dias", "word", 1), (",", "symbol", 2), ("e", "word", 3)]
    comma = words[1]["polygon"]
    assert min(p[0] for p in comma) >= 50 and max(p[0] for p in comma) <= 60
    assert len({w["id"] for w in words}) == 3


# --- linhas -----------------------------------------------------------------

def _line(x0, x1, y0=100, y1=140, line_id=None):
    return {"id": line_id or str(uuid.uuid4()), "polygon": [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
            "baseline": [[x0 + 1, y1 - 5], [x1 - 1, y1 - 5]], "source_xml_id": "l"}


def test_line_is_split_at_a_large_blank_gap_and_trimmed_at_the_ends():
    mask = np.zeros((300, 1200), dtype=bool)
    mask[105:135, 100:400] = True   # anotação lateral
    mask[105:135, 700:1000] = True  # texto principal, 300 px depois
    spans = ink_spans(_line(0, 1150), mask)
    assert len(spans) == 2
    assert spans[0][0] >= 90 and spans[0][1] <= 410
    assert spans[1][0] >= 690 and spans[1][1] <= 1010


def test_small_gaps_and_isolated_specks_do_not_split_a_line():
    mask = np.zeros((300, 1200), dtype=bool)
    mask[105:135, 100:400] = True
    mask[105:135, 430:700] = True   # vão normal entre palavras
    mask[120:124, 1100:1103] = True  # pinta isolada na ponta
    assert len(ink_spans(_line(0, 1150), mask)) == 1
    assert ink_spans(_line(0, 1150), mask)[0][1] < 720


def test_refine_moves_words_and_rebuilds_text_of_split_lines():
    mask = np.zeros((300, 1200), dtype=bool)
    mask[105:135, 100:400] = True
    mask[105:135, 700:1000] = True
    line = _line(0, 1150, line_id=str(uuid.uuid4()))
    words = [{"id": "w1", "line_id": line["id"], "seq": 1, "polygon": [[110, 105], [300, 105], [300, 135], [110, 135]], "text": "Maria"},
             {"id": "w2", "line_id": line["id"], "seq": 2, "polygon": [[310, 105], [330, 105], [330, 135], [310, 135]], "text": ","},
             {"id": "w3", "line_id": line["id"], "seq": 3, "polygon": [[710, 105], [990, 105], [990, 135], [710, 135]], "text": "Aos"}]
    parsed = {"lines": [line], "words": words, "transcriptions": [{"line_id": line["id"], "text": "Maria , Aos"}]}
    out = refine_lines(parsed, mask, image_id=PAGE)
    assert out["refine_stats"]["split"] == 1
    first, second = out["lines"]
    assert first["id"] == line["id"] and second["id"] != line["id"]
    texts = {row["line_id"]: row["text"] for row in out["transcriptions"]}
    assert texts == {first["id"]: "Maria,", second["id"]: "Aos"}
    assert [w["line_id"] for w in out["words"]] == [first["id"], first["id"], second["id"]]


def test_line_never_crosses_a_drawn_area_and_baseline_stays_inside():
    area = [[0, 0], [500, 0], [500, 300], [0, 300]]
    clipped = clip_to_area(_line(100, 900), area)
    assert max(p[0] for p in clipped["polygon"]) <= 500
    assert max(p[0] for p in clipped["baseline"]) < 500
    assert clip_to_area(_line(480, 900), area) is None  # quase toda fora


# --- áreas desenhadas ---------------------------------------------------------

def test_each_pixel_goes_to_the_smallest_drawn_area(tmp_path: Path):
    image = np.full((400, 400, 3), 255, dtype=np.uint8)
    image[50:60, 50:350] = 0
    ok, encoded = cv2.imencode(".png", image)
    outer = {"id": "registro", "polygon": [[10, 10], [390, 10], [390, 390], [10, 390]]}
    inner = {"id": "paragrafo", "polygon": [[40, 40], [360, 40], [360, 80], [40, 80]]}
    inputs = crops.plan_inputs(tmp_path, encoded.tobytes(), ".png", [outer, inner])
    assert [item.area_id for item in inputs] == ["paragrafo", "registro", None]
    outer_crop = cv2.imread(str(inputs[1].image))
    # o texto já pertence à sub-área: no recorte do registro ele está em branco
    assert outer_crop[55 - inputs[1].dy, 100 - inputs[1].dx].min() == 255
    inner_crop = cv2.imread(str(inputs[0].image))
    assert inner_crop[55 - inputs[0].dy, 100 - inputs[0].dx].max() == 0
    rest = cv2.imread(str(inputs[2].image))
    assert rest[55, 100].min() == 255


def test_suggested_area_does_not_overlap_drawn_area():
    out = subtract_areas([[0, 0], [100, 0], [100, 100], [0, 100]], [[[0, 0], [100, 0], [100, 40], [0, 40]]])
    assert min(p[1] for p in out) >= 40


# --- registros ------------------------------------------------------------------

def _page_with_two_records():
    lines = []
    y = 100
    for record in range(2):
        for index in range(5):
            x0 = 260 if index == 0 else 200  # recuo no início do registro
            x1 = 1500 if index < 4 else 900  # última linha curta
            lines.append({"id": f"r{record}-l{index}", "polygon": [[x0, y], [x1, y], [x1, y + 40], [x0, y + 40]],
                          "baseline": [[x0, y + 35], [x1, y + 35]]})
            y += 50
        y += 30
    # nome à margem no início de cada registro
    lines.append({"id": "m0", "polygon": [[20, 100], [150, 100], [150, 140], [20, 140]], "baseline": [[20, 135], [150, 135]]})
    lines.append({"id": "m1", "polygon": [[20, 380], [150, 380], [150, 420], [20, 420]], "baseline": [[20, 415], [150, 415]]})
    return lines


def test_lines_are_grouped_into_one_suggested_area_per_record():
    proposals = records.propose(_page_with_two_records(), 1600, 1200)
    assert [sorted(p.line_ids) for p in proposals] == [
        sorted(["m0"] + [f"r0-l{i}" for i in range(5)]), sorted(["m1"] + [f"r1-l{i}" for i in range(5)])]
    first, second = (p.polygon for p in proposals)
    assert max(pt[1] for pt in first) <= min(pt[1] for pt in second)  # sem sobreposição


def test_calibration_learns_from_confirmed_records_and_keeps_defaults_without_examples():
    assert records.calibrate([]).source == "padrão"
    lines = _page_with_two_records()
    record_of = {line["id"]: line["id"].split("-")[0] for line in lines if "-" in line["id"]}
    examples = records.boundary_examples(lines, record_of) * 3
    calibration = records.calibrate(examples)
    assert calibration.source == "livro" and calibration.positives == 3
    assert calibration.weights != records.DEFAULT_WEIGHTS


# --- alinhamento ao texto corrigido ---------------------------------------------

def test_ctc_alignment_uses_the_whole_line():
    # 3 rótulos com picos nos quadros 2, 10 e 18 de 20; branco no resto.
    frames, classes = 20, 4
    probs = np.full((frames, classes), 0.01)
    probs[:, 0] = 0.97
    for frame, label in ((2, 1), (10, 2), (18, 3)):
        probs[frame] = 0.01
        probs[frame, label] = 0.97
    spans = ctc_align(np.log(probs), [1, 2, 3])
    assert [round(s) for s, _ in spans] == [1, 6, 14]
    assert spans[-1][1] >= 18


def test_alignment_keeps_every_word_even_unknown_characters():
    encoded = encode_for_model("e ç,", {"e", " ", "c", "̧", ","})
    assert encoded.text == "e ç,"
    assert encoded.origin == [0, 1, 2, 2, 3]
    units = units_from_cuts("e ç,", encoded, lambda a, b: [[a, 0], [b, 0], [b, 10], [a, 10]])
    assert [(u["text"], u["token_kind"], u["char_start"]) for u in units] == [("e", "word", 0), ("ç", "word", 2), (",", "symbol", 3)]


def test_decomposed_model_output_is_stored_composed(tmp_path: Path):
    # «Março,» em NFD (c + cedilha) com um contorno por código, como o PP-OCRv6 devolve.
    text = "Março,".replace("ç", "ç")
    glyphs = "".join(
        f'<Glyph id="c{i}"><Coords points="{10 + 10 * i},10 {20 + 10 * i},10 {20 + 10 * i},40 {10 + 10 * i},40"/>'
        f'<TextEquiv><Unicode>{ch}</Unicode></TextEquiv></Glyph>' for i, ch in enumerate(text))
    (tmp_path / "p.xml").write_text(f"""<PcGts xmlns="http://schema.primaresearch.org/PAGE/gts/pagecontent/2019-07-15">
  <Page imageFilename="p.jpg" imageWidth="300" imageHeight="200">
    <TextRegion id="r1"><Coords points="0,0 290,0 290,190 0,190"/>
      <TextLine id="l1"><Coords points="10,10 280,10 280,40 10,40"/><Baseline points="10,35 280,35"/>
        <Word id="w1"><Coords points="10,10 90,10 90,40 10,40"/>{glyphs}<TextEquiv><Unicode>{text}</Unicode></TextEquiv></Word>
        <TextEquiv><Unicode>{text}</Unicode></TextEquiv>
      </TextLine>
    </TextRegion>
  </Page>
</PcGts>""", encoding="utf-8")
    rows = pagexml_to_rows(tmp_path / "p.xml", PAGE)
    assert [w["text"] for w in rows["words"]] == ["Março", ","]
    assert rows["transcriptions"][0]["text"] == "Março,"


def _spread_with_two_records_per_sheet():
    """Duas folhas abertas; em cada uma, dois registros com número e nome na margem
    (na altura da 2ª linha do registro, como no livro de Santa Valha)."""
    lines = []
    for sheet, dx in (("e", 0), ("d", 1700)):
        y = 100
        for record in range(2):
            top = y
            for index in range(6):
                x1 = 1500 if index < 5 else 1000  # última linha curta (assinatura)
                x0 = 400 if index == 5 else 200
                lines.append({"id": f"{sheet}{record}-l{index}",
                              "polygon": [[dx + x0, y], [dx + x1, y], [dx + x1, y + 40], [dx + x0, y + 40]],
                              "baseline": [[dx + x0, y + 35], [dx + x1, y + 35]]})
                y += 50
            note = top + 50
            lines.append({"id": f"{sheet}{record}-nota", "polygon": [[dx + 20, note], [dx + 150, note], [dx + 150, note + 40], [dx + 20, note + 40]],
                          "baseline": [[dx + 20, note + 35], [dx + 150, note + 35]]})
            y += 30
    return lines


def test_two_page_spread_gets_one_area_per_record_on_each_sheet():
    proposals = records.propose(_spread_with_two_records_per_sheet(), 3400, 900)
    groups = [sorted(p.line_ids) for p in proposals]
    expected = [sorted([f"{s}{r}-nota"] + [f"{s}{r}-l{i}" for i in range(6)]) for s in "ed" for r in range(2)]
    assert groups == expected
    for proposal in proposals:  # nenhuma área atravessa a dobra do livro
        xs = [p[0] for p in proposal.polygon]
        assert max(xs) < 1650 or min(xs) > 1650
    from shapely.geometry import Polygon as _P
    shapes = [_P(p.polygon) for p in proposals]
    assert all(a.intersection(b).area < 1 for i, a in enumerate(shapes) for b in shapes[i + 1:])


# --- leitor de letras ---------------------------------------------------------

def test_each_letter_gets_its_own_box_and_composed_letters_stay_together():
    from segmentation.align_words import chars_from_cuts
    text = "João e"
    encoded = encode_for_model(text, {"J", "o", "a", "̃", "e", " "})
    units = chars_from_cuts(text, encoded, lambda a, b: [[a, 0], [b, 0], [b, 10], [a, 10]])
    assert [(u["char"], u["index"]) for u in units] == [("J", 0), ("o", 1), ("ã", 2), ("o", 3), ("e", 5)]
    a_tilde = units[2]["polygon"]
    assert max(p[0] for p in a_tilde) - min(p[0] for p in a_tilde) == 2  # «a» + til juntos


def test_letter_crop_is_square_and_normalized():
    from recognition.glyphs.reader import crop
    gray = np.full((100, 200), 255, dtype=np.uint8)
    gray[30:70, 50:60] = 0
    image = crop(gray, [[40, 20], [70, 20], [70, 80], [40, 80]])
    assert image.shape == (48, 48) and image.max() == pytest.approx(1.0) and image.min() < 0.05
