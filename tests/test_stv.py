from __future__ import annotations

import pytest

from app.backend.app.api.training import _eligible
from app.backend.app.api.pages import AnnotationIn, confirmation_quorum
from src.recognition.htr.training.export_supabase import eligible_reserved_lines
from src.recognition.htr.training.prepare_dataset import _split
from src.recognition.htr.training.metrics import compute_test_metrics


def test_training_preview_requires_verified_human_text_polygon_and_image():
    base = {
        "is_verified": True,
        "transcription_source": "human",
        "corrected_text": "  texto  ",
        "polygon": [[0, 0], [10, 0], [10, 5]],
        "storage_bucket": "documents",
        "storage_path": "page.png",
        "geometry_confirmations": 1,
        "geometry_weight": 10,
    }
    assert _eligible(base)
    for update in (
        {"is_verified": False},
        {"transcription_source": "ai"},
        {"corrected_text": " "},
        {"polygon": [[0, 0], [10, 0]]},
        {"storage_path": None},
        {"geometry_weight": 9},   # três Videiras legadas (6) ou Cacho + 2 Videiras (9)
        {"geometry_weight": 0},
    ):
        assert not _eligible({**base, **update})


def test_export_filters_to_reserved_document_and_eligible_lines():
    rows = [
        {"id": "in", "document_id": "book-a", "is_verified": True,
         "transcription_source": "human", "corrected_text": "texto",
         "storage_bucket": "images", "storage_path": "a.png", "geometry_weight": 10,
         "polygon": [[0, 0], [10, 0], [10, 5]]},
        {"id": "other", "document_id": "book-b", "is_verified": True,
         "transcription_source": "human", "corrected_text": "texto",
         "storage_bucket": "images", "storage_path": "b.png"},
        {"id": "ai", "document_id": "book-a", "is_verified": True,
         "transcription_source": "ai", "corrected_text": "texto",
         "storage_bucket": "images", "storage_path": "c.png"},
    ]
    assert [row["id"] for row in eligible_reserved_lines(rows, "book-a")] == ["in"]


def test_split_separates_pages_across_train_validation_and_test():
    rows = [
        {"line_id": f"{page}-{line}", "source_image": page}
        for page in range(10) for line in range(2)
    ]
    train, validation, test = _split(rows, val_ratio=0.2, test_ratio=0.2, seed=11)
    assert train and validation and test
    train_pages = {row["source_image"] for row in train}
    validation_pages = {row["source_image"] for row in validation}
    test_pages = {row["source_image"] for row in test}
    assert train_pages.isdisjoint(validation_pages)
    assert train_pages.isdisjoint(test_pages)
    assert validation_pages.isdisjoint(test_pages)


def test_split_rejects_too_few_examples_for_three_sets():
    with pytest.raises(ValueError, match="pelo menos 3 linhas"):
        _split([{"source_image": "one"}, {"source_image": "two"}], 0.2, 0.2, 1)


def test_test_metrics_record_cer_wer_and_exact_match():
    metrics = compute_test_metrics(["texto", "errado"], ["texto", "certo"])
    assert metrics["cer"] >= 0
    assert metrics["wer"] == 0.5
    assert metrics["exact_match"] == 0.5


def test_test_metrics_requires_paired_nonempty_test_set():
    with pytest.raises(ValueError, match="conjunto de teste"):
        compute_test_metrics([], [])
    with pytest.raises(ValueError, match="conjunto de teste"):
        compute_test_metrics(["texto"], [])


def test_line_validation_needs_weight_ten_from_different_people():
    from app.backend.app.core import line_review as lr
    assert confirmation_quorum(False) == confirmation_quorum(True) == 10
    assert not lr.is_validated({"a": 2, "b": 2, "c": 2, "d": 2})        # 4 Videiras = 8
    assert lr.is_validated({"a": 2, "b": 2, "c": 2, "d": 2, "e": 2})    # 5 Videiras = 10
    assert lr.is_validated({"cacho1": 5, "cacho2": 5})                  # 2 Cachos
    assert lr.is_validated({"vinho": 10})                               # 1 Vinho
    # Quem marcou dúvida não valida a linha: outras pessoas precisam somar 10.
    assert not lr.is_validated({"vinho": 10}, {"vinho"})
    assert lr.is_validated({"vinho": 10, "outro": 10}, {"vinho"})


def test_whole_line_text_is_cacho_up_and_cacho_up_must_justify():
    from types import SimpleNamespace
    from fastapi import HTTPException
    from app.backend.app.core import line_review as lr
    videira = SimpleNamespace(app_metadata={"workspace_level": "videira"})
    cacho = SimpleNamespace(app_metadata={"workspace_level": "cacho"})
    admin = SimpleNamespace(app_metadata={"workspace_admin": True})
    # Videira corrige por palavra (Lapidar); substituir a linha inteira é recusado.
    with pytest.raises(HTTPException) as refused:
        lr.check_text_change(videira, None)
    assert refused.value.status_code == 403
    with pytest.raises(HTTPException) as missing:
        lr.check_text_change(cacho, " ")
    assert missing.value.status_code == 422
    assert lr.check_text_change(cacho, "  letra mal lida ") == "letra mal lida"
    assert lr.check_text_change(admin, None) is None              # administração altera livremente


@pytest.mark.parametrize("label", [
    "baptized_name", "father_name", "mother_name", "godfather_name",
    "godmother_name", "witness_name", "place", "occupation", "date",
    "clergy_name", "relationship", "other",
])
def test_word_context_label_uses_the_fixed_vocabulary(label):
    annotation = AnnotationIn(id="word-1", type="word", context_label=label)
    assert annotation.context_label == label


def test_word_context_and_prediction_decision_reject_unknown_values():
    with pytest.raises(ValueError):
        AnnotationIn(id="word-1", type="word", context_label="arbitrary")
    with pytest.raises(ValueError):
        AnnotationIn(id="line-1", type="line", prediction_action="maybe")


def test_accuracy_compares_learners_with_vinho_reference(monkeypatch):
    from app.backend.app.api import accuracy
    versions = [
        {"id": "ai", "line_id": "L", "text": "Aos dezenove dias", "source": "human", "is_verified": False, "created_by": "cacho", "author_level": "cacho"},
        {"id": "gold", "line_id": "L", "text": "Aos dezanove dias", "source": "human", "is_verified": True, "created_by": "vinho", "author_level": "vinho"},
    ]
    events = [{"line_id": "L", "transcription_id": "ai", "user_id": "videira", "decision": "confirmed", "user_level": "videira"}]
    monkeypatch.setattr(accuracy, "_versions", lambda ids: versions)
    monkeypatch.setattr(accuracy, "_events", lambda ids: events)
    result = accuracy.scores(["L"])
    assert 0.9 < result["cacho"][0] < 1 and result["videira"] == result["cacho"]
    assert "vinho" not in result                      # quem dá o gabarito não é avaliado
    assert accuracy.summary([0.95] * 5)["badge"] is True
    assert accuracy.summary([0.5] * 5)["status"] == "low"
    assert accuracy.summary([1.0])["status"] == "building"


def test_segmentation_keeps_kraken_regions_as_proposals():
    from app.backend.app.api.pages import ORPHAN_REGION_MARKER, proposed_regions
    parsed = {"regions": [{"id": "k1", "polygon": [[0, 0], [100, 0], [100, 100], [0, 100]]},
                          {"id": "k2", "polygon": [[200, 0], [300, 0], [300, 100], [200, 100]]}],
              "lines": [{"id": "a", "region_id": "k1", "polygon": [[10, 10], [90, 10], [90, 20]]},
                        {"id": "b", "region_id": None, "polygon": [[10, 50], [90, 50], [90, 60]]}]}
    orphan = {"id": "orphan", "origin": "human", "source_xml_id": ORPHAN_REGION_MARKER,
              "polygon": [[0, 0], [999, 0], [999, 999], [0, 999]]}
    regions, lines = proposed_regions(parsed, [orphan], "cap")
    # A área do Kraken com linhas é gravada; a vazia não; o contêiner técnico não captura linhas.
    assert [r["id"] for r in regions] == ["k1"] and regions[0]["capture_id"] == "cap"
    assert lines[0]["region_id"] == "k1" and lines[1]["region_id"] is None
    # Área desenhada por uma pessoa continua a receber as linhas que contém.
    human = {"id": "h", "origin": "human", "polygon": [[0, 0], [100, 0], [100, 100], [0, 100]]}
    regions, lines = proposed_regions({**parsed, "lines": [dict(parsed["lines"][0])]}, [human], "cap")
    assert lines[0]["region_id"] == "h" and regions == []
