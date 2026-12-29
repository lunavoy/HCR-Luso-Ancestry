"""Reconhecimento deriva das observações e conserva critérios independentes."""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.backend.app.api import historical, researchers
from app.backend.app.api.researchers import SettingsIn
from app.backend.app.core.auth import current_user
from app.backend.app.core import researcher_reputation as reputation


def _sample(index, *, category="baptism", rate=0.99):
    return {"rate": rate, "category": category,
            "at": datetime(2025, 1, 1, tzinfo=timezone.utc) + timedelta(days=index)}


def test_precision_requires_sustained_accuracy_in_a_single_document_type():
    criterion = {"minimum_samples": 4, "minimum_days": 30, "target": 9800}
    small = [_sample(0), _sample(30), _sample(31)]
    assert reputation.precision_progress(criterion, small) == (0, None)
    assert reputation.precision_progress(criterion, small + [_sample(32, category="death")]) == (0, None)
    assert reputation.precision_progress(criterion, [_sample(i) for i in range(4)]) == (0, None)
    assert reputation.precision_progress(criterion, small + [_sample(32)]) == (99, "2025-02-02T00:00:00+00:00")


def test_precision_explains_period_document_type_and_sample_count():
    values = [_sample(0, rate=0.9), _sample(31, rate=1.0, category="marriage")]
    result = reputation.accuracy_view(values)
    assert (result["rate"], result["samples"], result["from"], result["to"]) == (0.95, 2, "2025-01-01", "2025-02-01")
    assert result["series"][1] == {"month": "2025-02", "rate": 1.0, "samples": 1}
    assert [row["key"] for row in result["categories"]] == ["baptism", "marriage"]


def test_geography_prerequisite_blocks_unlock_until_both_metrics_are_verified():
    rules = [
        {"key": "geografia-1", "family": "geografia", "title": "Aprendiz", "description": "Localidade", "unit": "localidades",
         "metric": "historicalPlaces", "target": 1, "current": 0, "earnedAt": None, "prerequisite_key": None},
        {"key": "geografia-2", "family": "geografia", "title": "Estudioso", "description": "Topônimos", "unit": "topônimos",
         "metric": "historicalNames", "target": 5, "current": 5, "earnedAt": "2025-01-03", "prerequisite_key": "geografia-1"},
    ]
    incomplete = reputation.achievement_views(rules, [], ["geografia-2"])
    assert incomplete[1]["earnedAt"] is None and incomplete[1]["featured"] is False
    assert [a["key"] for a in reputation.next_milestones(incomplete)] == ["geografia-1"]
    rules[0].update(current=1, earnedAt="2025-01-05")
    complete = reputation.achievement_views(rules, [], ["geografia-2"])
    assert complete[1]["earnedAt"] == "2025-01-05" and complete[1]["featured"] is True


def test_settings_accept_interests_as_preferences_and_reject_asserted_reputation():
    settings = SettingsIn(interests=[" Paleografia ", "paleografia", "Pesquisa  genealógica"])
    assert settings.interests == ["Paleografia", "Pesquisa genealógica"]
    with pytest.raises(ValidationError):
        SettingsIn.model_validate({"interests": ["Paleografia"], "level": "vinho", "confirmedLines": 300})


def test_owner_preview_enforces_the_same_visibility_as_a_public_reader(monkeypatch):
    user = SimpleNamespace(id=uuid4(), created_at=datetime(2025, 1, 1, tzinfo=timezone.utc), app_metadata={})
    profile = {
        "user_id": str(user.id), "handle": "ana", "display_name": "Ana", "bio": "Biografia privada",
        "location": "Local privado", "researcher_visibility": "public", "researcher_show_bio": False,
        "researcher_show_contributions": False, "researcher_show_progress": True,
        "researcher_interests": ["Paleografia"], "researcher_primary_specialty": None,
        "researcher_featured_achievements": [],
    }
    monkeypatch.setattr(researchers.profiles, "ensure_profile", lambda _user: profile)
    monkeypatch.setattr(researchers.profiles, "_rows", lambda *_args, **_kwargs: {str(user.id): profile})
    monkeypatch.setattr(researchers, "_follow_state", lambda *_args: {"followers": 0, "following": False})
    monkeypatch.setattr(researchers, "_progress", lambda *_args: ({"confirmedLines": 50}, [], {}))
    monkeypatch.setattr(researchers, "_specialties", lambda *_args: [{"key": "transcription", "primary": True}])
    monkeypatch.setattr(researchers, "_activity", lambda _user_id: {"activeDays": 1})
    monkeypatch.setattr(historical, "list_patronage", lambda **_kwargs: [])
    app = FastAPI()
    app.include_router(researchers.router)
    app.dependency_overrides[current_user] = lambda: user
    with TestClient(app) as client:
        own = client.get("/api/researchers/me").json()
        preview = client.get(f"/api/researchers/{user.id}?preview=true").json()
        profile["researcher_visibility"] = "private"
        private_preview = client.get(f"/api/researchers/{user.id}?preview=true")
    assert own["bio"] == "Biografia privada" and own["metrics"][0]["count"] == 50
    assert preview["bio"] == "" and not preview["metrics"] and not preview["specialties"]
    assert preview["settings"] is None and preview["participation"] is None and "location" not in preview
    assert private_preview.status_code == 404
