"""Publish CAOP 2025 from the local DGT GeoPackages with shared boundary edges.

Run split-atlas-boundaries.py afterwards to refresh the Atlas tiles.
"""
import json
from pathlib import Path

import geopandas as gpd
import shapely
from shapely.geometry import mapping

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "app/frontend/public/geo"
SOURCES = {
    "gpkg/Continente_CAOP2025.gpkg": "cont",
    "ilha/ArqAcores_GCentral_GOriental_CAOP2025.gpkg": "raa_cen_ori",
    "ilha/ArqAcores_GOcidental_CAOP2025.gpkg": "raa_oci",
    "ilha/ArqMadeira_CAOP2025.gpkg": "ram",
}


def feature(properties, geometry):
    return {
        "type": "Feature",
        "properties": properties,
        "geometry": mapping(shapely.orient_polygons(geometry, exterior_cw=True)),
    }


def write(name, features):
    (OUTPUT / name).write_text(
        json.dumps({"type": "FeatureCollection", "features": features},
                   ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )


def metadata(name):
    collection = json.loads((OUTPUT / name).read_text(encoding="utf-8"))
    return {row["properties"]["code"]: row["properties"] for row in collection["features"]}


def build():
    parish_metadata = {}
    for path in (OUTPUT / "freguesias").glob("*.geojson"):
        parish_metadata.update(metadata(path.relative_to(OUTPUT)))
    municipal_metadata = metadata("concelhos.geojson")
    district_metadata = metadata("distritos.geojson")
    parishes_by_municipality = {}
    municipalities = {}
    districts = {}
    for source, layer in SOURCES.items():
        parishes = gpd.read_file(ROOT / "geo-src" / source, layer=f"{layer}_freguesias", columns=["dtmnfr"])
        # Simplify every shared edge at once in the projected CRS, before aggregating.
        if not shapely.coverage_is_valid(parishes.geometry.array):
            raise ValueError(f"Invalid source coverage: {source}")
        parishes["geometry"] = shapely.coverage_simplify(parishes.geometry.array, 38)
        parishes = parishes.to_crs(4326)
        parishes["geometry"] = shapely.set_precision(parishes.geometry.array, 0.000001)
        if not shapely.coverage_is_valid(parishes.geometry.array) or parishes.geometry.is_empty.any():
            raise ValueError(f"Invalid exported coverage: {source}")

        for code, rows in parishes.groupby(parishes.dtmnfr.str[:4]):
            parishes_by_municipality[code] = [
                feature(parish_metadata[row.dtmnfr], row.geometry) for row in rows.itertuples()
            ]
            municipalities[code] = feature(municipal_metadata[code], rows.union_all(method="coverage"))
        for code, rows in parishes.groupby(parishes.dtmnfr.str[:2]):
            districts[code] = feature(district_metadata[code], rows.union_all(method="coverage"))

    if set(municipalities) != set(municipal_metadata) or set(districts) != set(district_metadata):
        raise ValueError("Administrative coverage differs from the published code lists.")
    exported_codes = {row["properties"]["code"] for rows in parishes_by_municipality.values() for row in rows}
    if exported_codes != set(parish_metadata):
        raise ValueError("Parish coverage differs from the published code list.")

    for code, rows in parishes_by_municipality.items():
        write(f"freguesias/{code}.geojson", sorted(rows, key=lambda row: row["properties"]["code"]))
    write("concelhos.geojson", [municipalities[code] for code in sorted(municipalities)])
    write("distritos.geojson", [districts[code] for code in sorted(districts)])


if __name__ == "__main__":
    build()
