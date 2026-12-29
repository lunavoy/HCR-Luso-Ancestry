"""Export DGT CAOP 2012.1 polygons from the five source ZIPs in geo-src."""
import json
from pathlib import Path

import geopandas as gpd
import shapely
from shapely.geometry import mapping

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "app/frontend/public/geo/pre2013"
SOURCES = (
    "Cont", "ArqMadeira", "ArqAcores_GOriental", "ArqAcores_GCentral",
    "ArqAcores_GOcidental",
)


def feature(code, name, geometry):
    return {
        "type": "Feature",
        "properties": {"code": code, "name": name.strip(), "distrito": code[:2]},
        "geometry": mapping(shapely.orient_polygons(geometry, exterior_cw=True)),
    }


def write(name, features):
    (OUTPUT / f"{name}.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": features},
                   ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )


def build():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    municipalities = []
    districts = []
    for prefix in SOURCES:
        rows = gpd.read_file(
            ROOT / "geo-src" / f"{prefix}_AAd_CAOP20121.zip", encoding="cp1252",
        ).rename(columns=str.lower)
        rows["code"] = rows.dicofre.str.strip()
        rows = rows[rows.code.str.fullmatch(r"\d{6}", na=False)].copy()
        rows["geometry"] = rows.geometry.make_valid()
        parishes = rows.dissolve(by="code")
        # Simplify the coverage together so adjacent parishes keep a shared edge.
        parishes["geometry"] = shapely.coverage_simplify(parishes.geometry.array, 20)
        parishes["municipality"] = parishes.index.str[:4]
        parishes["district"] = parishes.index.str[:2]
        for code, group in parishes.groupby("district"):
            local = group.to_crs(4326)
            local["geometry"] = shapely.set_precision(local.geometry.array, 0.000001)
            if not local.geometry.geom_type.isin(["Polygon", "MultiPolygon"]).all():
                raise ValueError(f"Non-polygonal parish in {code}")
            write(code, [feature(key, row.freguesia, row.geometry) for key, row in local.iterrows()])
            for municipal_code, parts in local.groupby("municipality"):
                municipalities.append(feature(municipal_code, parts.iloc[0].municipio, parts.union_all()))
            district_name = group.iloc[0].get("distrito", group.iloc[0].get("ilha"))
            districts.append(feature(code, district_name, local.union_all()))
    write("concelhos", sorted(municipalities, key=lambda item: item["properties"]["code"]))
    write("distritos", sorted(districts, key=lambda item: item["properties"]["code"]))


if __name__ == "__main__":
    build()
