import pytest
from shapely.geometry import shape

from app.backend.app.api.places import PlaceIn, _geojson_geometries, _payload, _union_geojson


def _polygon(x1, y1, x2, y2):
    return {
        "type": "Polygon",
        "coordinates": [[
            [x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1],
        ]],
    }


def test_geojson_rejects_coordinates_outside_wgs84():
    with pytest.raises(ValueError, match="WGS84"):
        _geojson_geometries(_polygon(-181, 0, -180, 1))


def test_geojson_union_removes_overlap_between_historical_boundaries():
    merged = _union_geojson([
        _polygon(0, 0, 2, 2),
        _polygon(1, 1, 3, 3),
    ])

    geometry = shape(merged)
    assert geometry.is_valid
    assert geometry.geom_type == "Polygon"
    assert geometry.area == pytest.approx(7)


def test_place_payload_omits_empty_geojson_until_a_geometry_is_provided():
    payload = _payload(PlaceIn(name="Exemplo"))

    assert "geojson" not in payload
