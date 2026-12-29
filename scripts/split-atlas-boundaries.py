"""Partition the published CAOP district and municipality layers for Atlas navigation."""
import json
from collections import defaultdict
from pathlib import Path

GEO = Path(__file__).resolve().parents[1] / "app/frontend/public/geo"
AZORES = {str(code) for code in range(41, 50)}


def write_layers(directory, layer, partitions):
    output = directory / layer
    output.mkdir(exist_ok=True)
    for code, features in partitions.items():
        collection = {"type": "FeatureCollection", "features": features}
        (output / f"{code}.geojson").write_text(
            json.dumps(collection, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )


def split(directory):
    districts = json.loads((directory / "distritos.geojson").read_text(encoding="utf-8"))
    regions = defaultdict(list)
    for feature in districts["features"]:
        code = feature["properties"]["code"]
        region = "madeira" if code in {"31", "32"} else "acores" if code in AZORES else "continente"
        regions[region].append(feature)
    write_layers(directory, "distritos", regions)

    municipalities = json.loads((directory / "concelhos.geojson").read_text(encoding="utf-8"))
    grouped = defaultdict(list)
    for feature in municipalities["features"]:
        code = feature["properties"]["code"][:2]
        grouped[code].append(feature)
        if code in {"31", "32"}:
            grouped["30"].append(feature)
        elif code in AZORES:
            grouped["20"].append(feature)
    write_layers(directory, "concelhos", grouped)


if __name__ == "__main__":
    for directory in (GEO, GEO / "pre2013"):
        split(directory)
