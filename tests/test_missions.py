"""Missão da Videira: data normalizada, rotas abertas e campos limitados."""
import pytest
from fastapi import HTTPException

from app.backend.app.api.missions import BasicsIn, DateIn, normalize_date
from app.backend.app.core import auth


def test_date_must_exist():
    assert normalize_date(DateIn(day=19, month=1, year=1903)).isoformat() == "1903-01-19"
    assert normalize_date(DateIn(day=29, month=2, year=1896)).isoformat() == "1896-02-29"
    with pytest.raises(HTTPException) as error:
        normalize_date(DateIn(day=30, month=2, year=1903))
    assert "28 dias" in error.value.detail


def test_date_range_is_historical():
    with pytest.raises(ValueError):
        DateIn(day=1, month=1, year=2025)


def test_videira_reaches_mission_and_map_routes():
    for route in [("POST", "/api/missions/start"), ("PUT", "/api/missions/{mission_id}/basics"),
                  ("PUT", "/api/missions/{mission_id}/date"), ("GET", "/api/map/stats")]:
        assert route in auth._VIDEIRA_ROUTES
    # Menções completas e treino continuam fora do alcance da Videira.
    assert ("PUT", "/api/records/{record_id}/mentions") not in auth._VIDEIRA_ROUTES
    assert ("POST", "/api/training/jobs") not in auth._VIDEIRA_ROUTES


def test_basics_accepts_only_three_fields():
    with pytest.raises(ValueError):
        BasicsIn(baptized_given_name="José", place="Tinhela", event_datetime="19", father_name="Antonio")
