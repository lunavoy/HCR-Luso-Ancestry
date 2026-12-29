"""Calibragem silenciosa: acerto por caractere contra o gabarito da administração."""
import unicodedata

from app.backend.app.core import calibration


def test_missing_accent_is_one_wrong_character():
    result = calibration.compare("João", "Joao")
    assert (result["correct"], result["errors"], result["compared"]) == (3, 1, 4)
    assert result["error_kinds"]["accent"] == 1
    op = next(op for op in result["ops"] if op["op"] == "replace")
    assert (op["gold_code"], op["typed_code"]) == (ord("ã"), ord("a"))


def test_one_error_weighs_by_line_length():
    gold = "João nasceu no dia 20 de abril"
    result = calibration.compare(gold, "Joao nasceu no dia 20 de abril")
    assert result["errors"] == 1
    assert abs(result["accuracy"] - (len(gold) - 1) / len(gold)) < 1e-9


def test_composed_and_decomposed_accents_are_equal_and_spaces_collapse():
    decomposed = unicodedata.normalize("NFD", "João")
    assert calibration.compare("João  nasceu", f" {decomposed} nasceu ")["errors"] == 0


def test_missing_extra_and_case_errors():
    kinds = calibration.compare("anno", "Ano")["error_kinds"]
    assert kinds["case"] == 1 and kinds["missing"] == 1
    extra = calibration.compare("mez", "mezz")
    assert extra["error_kinds"]["extra"] == 1
    assert extra["compared"] == extra["correct"] + extra["errors"] == 4


def test_bands_follow_the_admin_thresholds():
    assert calibration.band(0.49) == "risk"
    assert calibration.band(0.50) == "learning"
    assert calibration.band(0.80) == "good"
    assert calibration.band(0.95) == "promote"


def test_summary_is_weighted_by_characters_and_needs_a_whole_unit():
    attempts = [{"correct_chars": 290, "compared_chars": 300, "error_kinds": {"accent": 10}},
                {"correct_chars": 9, "compared_chars": 10, "error_kinds": {"other": 1}}]
    building = calibration.summarize(attempts, "videira", units_done=0)
    assert building["status"] == "building" and building["recommended_level"] is None
    done = calibration.summarize(attempts, "videira", units_done=1)
    assert done["rate"] == round(299 / 310, 4)
    assert done["status"] == "promote" and done["recommended_level"] == "cacho"
    assert calibration.summarize(attempts, "cacho", 1)["recommended_level"] == "vinho"
    assert calibration.summarize(attempts, "vinho", 1)["recommended_level"] is None
    assert done["error_kinds"]["accent"] == 10


def test_live_attempts_compare_readings_with_admin_gold_and_skip_later_ones():
    from app.backend.app.api import calibration as api
    gold = {"L1": {"id": "G1", "text": "João nasceu", "created_at": "2026-12-03T10:00:00"}}
    reads = [
        {"user_id": "u1", "line_id": "L1", "kind": "wrote", "text": "Joao nasceu", "version_id": "V1", "level": "videira", "at": "2026-12-02T10:00:00"},
        {"user_id": "u2", "line_id": "L1", "kind": "confirmed", "text": "João nasceu", "version_id": "G1", "level": "videira", "at": "2026-12-04T10:00:00"},
        {"user_id": "u3", "line_id": "L1", "kind": "doubt", "text": None, "version_id": None, "level": "videira", "at": "2026-12-02T10:00:00"},
        {"user_id": "u4", "line_id": "L2", "kind": "wrote", "text": "x", "version_id": "V2", "level": "videira", "at": "2026-12-02T10:00:00"},
    ]
    rows = api.live_attempts(gold, reads)
    assert [r["user_id"] for r in rows] == ["u1"]  # u2 confirmou o próprio gabarito, u3 só duvidou, L2 sem gabarito
    assert (rows[0]["correct_chars"], rows[0]["compared_chars"]) == (10, 11)
