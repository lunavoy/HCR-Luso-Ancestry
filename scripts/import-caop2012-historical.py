#!/usr/bin/env python3
"""Import historical freguesias from a CAOP 2012 administrative-boundary shapefile."""
import argparse
import json
import re
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import geopandas as gpd
from dotenv import dotenv_values
from shapely.geometry import mapping


ROOT = Path(__file__).resolve().parents[1]
CURRENT_GPKG = ROOT / "geo-src" / "gpkg" / "Continente_CAOP2025.gpkg"
SOURCE_MARKER = "CAOP2012 (Cont_AAd_CAOP20121)"
END_DATE = "2013-01-28"
OVERLAP_REVIEW_THRESHOLD = 0.98
SIMPLIFY_METRES = 10
ROUND_DECIMALS = 5
PLACE_FIELDS = (
    "id,name,kind,parent_id,freguesia_code,concelho_code,distrito_code,"
    "valid_to,administrative_status,notes"
)


def normalize_name(value):
    value = unicodedata.normalize("NFKD", str(value or ""))
    value = "".join(char for char in value if not unicodedata.combining(char))
    return re.sub(r"\s+", " ", value).strip().casefold().replace("’", "'")


def display_name(value):
    name = str(value).strip().lower().title()
    name = re.sub(
        r"(?<=\s)(De|Da|Do|Dos|Das|E|Em)(?=\s)",
        lambda match: match.group(0).lower(),
        name,
    )
    return re.sub(
        r"\bD'([a-z])",
        lambda match: "d'" + match.group(1).upper(),
        name,
    )


def padded_code(value, length, numeric=False):
    code = str(value).strip()
    if code.endswith(".0"):
        code = code[:-2]
    if not code.isalnum() or (numeric and not code.isdigit()):
        raise ValueError(f"Código territorial inválido: {value!r}")
    return code.zfill(length)


def rounded_coordinates(value):
    if isinstance(value, (list, tuple)):
        if len(value) >= 2 and all(isinstance(part, (int, float)) for part in value[:2]):
            return [round(float(part), ROUND_DECIMALS) for part in value]
        return [rounded_coordinates(part) for part in value]
    return value


def rest(method, path, payload=None, prefer=None):
    env = dotenv_values(ROOT / ".env")
    base_url = env.get("SUPABASE_URL")
    secret = env.get("SUPABASE_SECRET_KEY")
    if not base_url or not secret:
        raise RuntimeError("SUPABASE_URL e SUPABASE_SECRET_KEY são necessários em .env.")
    headers = {
        "apikey": secret,
        "Authorization": f"Bearer {secret}",
        "Content-Type": "application/json",
    }
    if prefer:
        headers["Prefer"] = prefer
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    request = urllib.request.Request(
        f"{base_url.rstrip('/')}/rest/v1/{path}",
        data=data,
        headers=headers,
        method=method,
    )
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            body = response.read()
            return json.loads(body) if body else []
    except urllib.error.HTTPError as exc:
        detail = exc.read()[:500].decode("utf-8", errors="replace")
        raise RuntimeError(f"{method} {path} -> {exc.code}: {detail}") from exc


def get_all_places():
    rows = []
    for offset in range(0, 100000, 1000):
        batch = rest(
            "GET",
            f"places?select={urllib.parse.quote(PLACE_FIELDS)}"
            f"&order=id&limit=1000&offset={offset}",
        )
        rows.extend(batch)
        if len(batch) < 1000:
            return rows
    raise RuntimeError("A paginação de places excedeu o limite de segurança.")


def get_all_relationships():
    rows = []
    for offset in range(0, 100000, 1000):
        batch = rest(
            "GET",
            "place_relationships?select=id,subject_place_id,target_place_id,"
            "relationship_type,valid_from_year,valid_to_year"
            f"&order=id&limit=1000&offset={offset}",
        )
        rows.extend(batch)
        if len(batch) < 1000:
            return rows
    raise RuntimeError("A paginação de place_relationships excedeu o limite de segurança.")


def dissolve_source(path):
    source = gpd.read_file(path)
    required = {"Dicofre", "Freguesia", "Municipio", "Distrito", "geometry"}
    missing = required.difference(source.columns)
    if missing:
        raise RuntimeError(f"Campos ausentes no shapefile: {', '.join(sorted(missing))}")
    if source.crs is None:
        raise RuntimeError("O shapefile não declara CRS; não é seguro transformar coordenadas.")
    feature_count = len(source)
    source = source.to_crs(epsg=3763)
    source["code"] = source["Dicofre"].map(lambda value: padded_code(value, 6, numeric=True))
    conflicts = source.groupby("code")[["Freguesia", "Municipio", "Distrito"]].nunique()
    if (conflicts > 1).any(axis=None):
        raise RuntimeError("Há nomes ou municípios contraditórios para um código DICOFRE.")
    return (
        source.dissolve(
            by="code",
            aggfunc={"Freguesia": "first", "Municipio": "first", "Distrito": "first"},
            as_index=False,
        ),
        feature_count,
    )


def index_places(rows, kind, key_fn):
    indexed = {}
    for row in rows:
        if row["kind"] == kind:
            indexed.setdefault(key_fn(row), []).append(row)
    return indexed


def append_source_note(existing):
    note = (
        f"Nome e contorno importados de {SOURCE_MARKER}; "
        "parcelas secundárias dissolvidas por código DICOFRE."
    )
    existing = (existing or "").strip()
    return existing if note in existing else "\n".join(part for part in (existing, note) if part)


def make_geojson(geometry, code, name):
    geometry = geometry.simplify(SIMPLIFY_METRES, preserve_topology=True)
    if not geometry.is_valid:
        geometry = geometry.buffer(0)
    if geometry.is_empty or not geometry.is_valid:
        raise RuntimeError(f"Geometria inválida após simplificação: {code}")
    transformed = gpd.GeoSeries([geometry], crs="EPSG:3763").to_crs(epsg=4326).iloc[0]
    transformed_mapping = mapping(transformed)
    return {
        "type": "Feature",
        "properties": {"code": code, "name": name, "source": "CAOP2012"},
        "geometry": {
            "type": transformed_mapping["type"],
            "coordinates": rounded_coordinates(transformed_mapping["coordinates"]),
        },
    }


def batches(rows, max_rows=20, max_bytes=1_000_000):
    batch = []
    size = 2
    for row in rows:
        row_size = len(json.dumps(row, ensure_ascii=False).encode("utf-8")) + 1
        if batch and (len(batch) >= max_rows or size + row_size > max_bytes):
            yield batch
            batch, size = [], 2
        if row_size > max_bytes:
            raise RuntimeError(f"Uma geometria excede {max_bytes} bytes.")
        batch.append(row)
        size += row_size
    if batch:
        yield batch


def prepare(source_path):
    source, source_features = dissolve_source(source_path)
    places = get_all_places()
    current_by_code = {}
    concelho_by_code = {}
    for row in places:
        if row["kind"] == "freguesia_atual" and row.get("freguesia_code"):
            code = padded_code(row["freguesia_code"], 6)
            if code in current_by_code:
                raise RuntimeError(f"Código CAOP atual duplicado na base: {code}")
            current_by_code[code] = row
        if row["kind"] == "concelho_atual" and row.get("concelho_code"):
            code = padded_code(row["concelho_code"], 4)
            if code in concelho_by_code:
                raise RuntimeError(f"Código CAOP de concelho duplicado na base: {code}")
            concelho_by_code[code] = row

    current_name_index = index_places(
        places,
        "freguesia_atual",
        lambda row: (
            normalize_name(row["name"]),
            padded_code(row.get("concelho_code") or "0", 4),
        ),
    )
    history_name_index = index_places(
        places,
        "freguesia",
        lambda row: (
            normalize_name(row["name"]),
            padded_code(row.get("concelho_code") or "0", 4),
        ),
    )
    history_code_index = index_places(
        places,
        "freguesia",
        lambda row: (
            padded_code(row.get("freguesia_code") or "0", 6),
            padded_code(row.get("concelho_code") or "0", 4),
        ),
    )

    current_geometry = gpd.read_file(CURRENT_GPKG, layer="cont_freguesias").to_crs(epsg=3763)
    current_geometry["code"] = current_geometry["dtmnfr"].map(
        lambda value: padded_code(value, 6)
    )
    if current_geometry["code"].duplicated().any():
        raise RuntimeError("A camada CAOP2025 contém códigos de freguesia duplicados.")
    missing_current = set(current_geometry["code"]) - set(current_by_code)
    if missing_current:
        raise RuntimeError(
            f"{len(missing_current)} geometrias CAOP2025 não têm freguesia atual correspondente."
        )
    current_index = current_geometry.sindex
    current_codes = current_geometry["code"].tolist()

    # Count all CAOP2012 polygons, including same-name units not imported as history.
    spatial_successors = {}
    successor_counts = Counter()
    for row in source.itertuples():
        geometry = row.geometry
        if geometry.is_empty or geometry.area <= 0:
            raise RuntimeError(f"Geometria vazia para {row.code}.")
        candidates = []
        candidate_indices = [
            index for index in current_index.intersection(geometry.bounds)
            if current_codes[index][:4] == row.code[:4]
        ]
        for index in candidate_indices:
            candidate_geometry = current_geometry.geometry.iloc[index]
            if geometry.intersects(candidate_geometry):
                overlap = geometry.intersection(candidate_geometry).area / geometry.area
                if overlap > 0:
                    candidates.append((overlap, current_codes[index]))
        if candidates:
            overlap, successor_code = max(candidates)
            spatial_successors[row.code] = (min(overlap, 1.0), successor_code)
            successor_counts[successor_code] += 1

    actions = []
    for row in source.itertuples():
        code = row.code
        concelho_code = code[:4]
        distrito_code = code[:2]
        name = str(row.Freguesia).strip()
        key = (normalize_name(name), concelho_code)
        historical_matches = history_name_index.get(key, [])
        code_matches = history_code_index.get((code, concelho_code), [])
        current_matches = current_name_index.get(key, [])
        if len(historical_matches) > 1 or len(code_matches) > 1 or len(current_matches) > 1:
            raise RuntimeError(
                f"Correspondência ambígua para {name}, {concelho_code}, {code}; "
                "revise as duplicatas antes de importar."
            )
        if historical_matches and code_matches and historical_matches[0]["id"] != code_matches[0]["id"]:
            raise RuntimeError(f"Correspondências históricas conflitantes para {code}.")
        historical = historical_matches[0] if historical_matches else (
            code_matches[0] if code_matches else None
        )
        if not historical and current_matches:
            continue
        if concelho_code not in concelho_by_code:
            raise RuntimeError(f"Concelho CAOP atual ausente para {name} ({concelho_code}).")

        spatial_match = spatial_successors.get(code)
        if spatial_match is None:
            raise RuntimeError(f"Não foi possível encontrar sucessora espacial para {code}.")
        overlap, successor_code = spatial_match
        successor = current_by_code.get(successor_code)
        if successor is None:
            raise RuntimeError(f"Sucessora CAOP2025 não encontrada na base: {successor_code}")

        place_id = historical["id"] if historical else str(
            uuid5(NAMESPACE_URL, f"lusoancestry:caop2012:freguesia:{code}")
        )
        if historical:
            update = {
                "name": historical["name"],
                "kind": "freguesia",
                "freguesia_code": code,
                "concelho_code": concelho_code,
                "distrito_code": distrito_code,
                "valid_to": historical.get("valid_to") or END_DATE,
                "administrative_status": "extinct",
                "notes": append_source_note(historical.get("notes")),
                "geojson": make_geojson(geometry, code, name),
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
            if not historical.get("parent_id"):
                update["parent_id"] = concelho_by_code[concelho_code]["id"]
            action = {"operation": "update", "place_id": place_id, "payload": update}
        else:
            historical_name = display_name(name)
            action = {
                "operation": "insert",
                "place_id": place_id,
                "payload": {
                    "id": place_id,
                    "name": historical_name,
                    "kind": "freguesia",
                    "parent_id": concelho_by_code[concelho_code]["id"],
                    "freguesia_code": code,
                    "concelho_code": concelho_code,
                    "distrito_code": distrito_code,
                    "valid_to": END_DATE,
                    "administrative_status": "extinct",
                    "notes": append_source_note(None),
                    "geojson": make_geojson(geometry, code, historical_name),
                },
            }
        action["source_code"] = code
        action["source_name"] = name
        action["municipality"] = str(row.Municipio).strip()
        action["successor_id"] = successor["id"]
        action["successor_name"] = successor["name"]
        action["successor_code"] = successor_code
        action["overlap"] = min(overlap, 1.0)
        action["predecessor_count"] = successor_counts[successor_code]
        action["administrative_status"] = (
            "unida" if action["predecessor_count"] > 1 else "historical"
        )
        action["payload"]["administrative_status"] = action["administrative_status"]
        action["already_imported"] = bool(
            historical and SOURCE_MARKER in (historical.get("notes") or "")
        )
        actions.append(action)

    relationships = get_all_relationships()
    existing_successors = {}
    for row in relationships:
        if (
            row["relationship_type"] == "administrative_successor"
            and row.get("valid_from_year") is not None
            and row["valid_from_year"] >= 2013
        ):
            existing_successors.setdefault(row["subject_place_id"], set()).add(row["target_place_id"])
    planned_relationships = []
    conflicting_relationships = []
    for action in actions:
        existing = existing_successors.get(action["place_id"], set())
        if action["successor_id"] in existing:
            continue
        if existing:
            conflicting_relationships.append(action)
            continue
        confidence_note = (
            f"Sucessora provável estimada pela maior sobreposição de área "
            f"entre CAOP2012 e CAOP2025 ({action['overlap']:.1%})."
        )
        if action["administrative_status"] == "unida":
            confidence_note += (
                f" Classificada como unida: {action['predecessor_count']} contornos "
                "CAOP2012 apontam para esta freguesia CAOP2025."
            )
        else:
            confidence_note += (
                " Situação sem união espacial múltipla; requer confirmação legal."
            )
        if action["overlap"] < OVERLAP_REVIEW_THRESHOLD:
            confidence_note += " Correspondência parcial; requer revisão da fonte legal."
        else:
            confidence_note += " Vínculo inferido espacialmente; confirmar na fonte legal."
        planned_relationships.append({
            "subject_place_id": action["place_id"],
            "target_place_id": action["successor_id"],
            "relationship_type": "administrative_successor",
            "valid_from_year": 2013,
            "source_reference": "CAOP2012 + CAOP2025 (sobreposição geométrica)",
            "notes": confidence_note,
        })

    return {
        "source_features": source_features,
        "source": source,
        "actions": actions,
        "relationships": planned_relationships,
        "conflicting_relationships": conflicting_relationships,
        "current_matches": len(
            source[
                [
                    (normalize_name(row.Freguesia), row.code[:4]) in current_name_index
                    for row in source.itertuples()
                ]
            ]
        ),
    }


def apply(plan):
    inserts = [row["payload"] for row in plan["actions"] if row["operation"] == "insert"]
    total_inserts = len(inserts)
    inserted = 0
    updates = [row for row in plan["actions"] if row["operation"] == "update"]
    for chunk in batches(inserts):
        rest(
            "POST",
            "places?on_conflict=id",
            chunk,
            prefer="resolution=merge-duplicates,return=minimal",
        )
        inserted += len(chunk)
        print(f"  lugares inseridos/atualizados: {inserted}/{total_inserts}")
    status_only_updates = [row for row in updates if row["already_imported"]]
    full_updates = [row for row in updates if not row["already_imported"]]
    for row in full_updates:
        rest(
            "PATCH",
            f"places?id=eq.{row['place_id']}",
            row["payload"],
            prefer="return=minimal",
        )
    status_groups = defaultdict(list)
    for row in status_only_updates:
        status_groups[row["administrative_status"]].append(row["place_id"])
    for status, place_ids in status_groups.items():
        for offset in range(0, len(place_ids), 100):
            filters = ",".join(place_ids[offset:offset + 100])
            rest(
                "PATCH",
                f"places?id=in.({filters})",
                {"administrative_status": status},
                prefer="return=minimal",
            )
    print(f"  registros históricos enriquecidos: {len(full_updates)}")
    print(f"  situações corrigidas em lote: {len(status_only_updates)}")
    for chunk in batches(plan["relationships"], max_rows=100):
        rest(
            "POST",
            "place_relationships",
            chunk,
            prefer="return=minimal",
        )
    print(f"  sucessoras inferidas adicionadas: {len(plan['relationships'])}")

    ids = [row["place_id"] for row in plan["actions"]]
    verified = {}
    for offset in range(0, len(ids), 100):
        filters = ",".join(ids[offset:offset + 100])
        rows = rest(
            "GET",
            "places?select=id,kind,freguesia_code,administrative_status,geojson&"
            f"id=in.({filters})",
        )
        verified.update({row["id"]: row for row in rows})
    missing = [
        row["place_id"] for row in plan["actions"]
        if row["place_id"] not in verified
        or verified[row["place_id"]]["kind"] != "freguesia"
        or verified[row["place_id"]].get("administrative_status") != row["administrative_status"]
        or verified[row["place_id"]].get("geojson") is None
    ]
    if missing:
        raise RuntimeError(f"Verificação pós-importação falhou para {len(missing)} lugares.")
    print(f"  verificação: {len(verified)} freguesias históricas com GeoJSON presentes.")

    verified_links = set()
    for offset in range(0, len(ids), 50):
        filters = ",".join(ids[offset:offset + 50])
        rows = rest(
            "GET",
            "place_relationships?select=subject_place_id,target_place_id&"
            f"subject_place_id=in.({filters})&relationship_type=eq.administrative_successor"
            "&valid_from_year=eq.2013",
        )
        verified_links.update(
            (row["subject_place_id"], row["target_place_id"]) for row in rows
        )
    missing_links = [
        row for row in plan["actions"]
        if (row["place_id"], row["successor_id"]) not in verified_links
    ]
    if missing_links:
        raise RuntimeError(
            f"Verificação pós-importação falhou para {len(missing_links)} vínculos sucessores."
        )
    print(f"  verificação: {len(verified_links)} vínculos sucessores presentes.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, help="Caminho do arquivo .shp CAOP2012")
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Grava no Supabase; sem esta opção apenas calcula e mostra o plano.",
    )
    args = parser.parse_args()

    plan = prepare(Path(args.source))
    inserts = sum(row["operation"] == "insert" for row in plan["actions"])
    updates = sum(row["operation"] == "update" for row in plan["actions"])
    status_counts = Counter(row["administrative_status"] for row in plan["actions"])
    low_confidence = [
        row for row in plan["actions"] if row["overlap"] < OVERLAP_REVIEW_THRESHOLD
    ]
    print(f"Features shapefile: {plan['source_features']}")
    print(f"Freguesias únicas após dissolver DICOFRE: {len(plan['source'])}")
    print(f"Correspondências com freguesias atuais (nome + concelho): {plan['current_matches']}")
    print(f"Freguesias históricas existentes a atualizar: {updates}")
    print(f"Freguesias históricas novas: {inserts}")
    print(f"Situação administrativa a gravar: {dict(status_counts)}")
    print(f"Sucessoras inferidas a adicionar: {len(plan['relationships'])}")
    print(f"Sucessoras existentes divergentes preservadas: {len(plan['conflicting_relationships'])}")
    print(f"Correspondências espaciais abaixo de 98%: {len(low_confidence)}")
    for row in low_confidence[:20]:
        print(
            f"  revisar {row['source_code']} {row['source_name']} ({row['municipality']})"
            f" -> {row['successor_name']} ({row['successor_code']}),"
            f" sobreposição {row['overlap']:.1%}"
        )
    for row in plan["conflicting_relationships"]:
        print(
            f"  vínculo existente preservado: {row['source_name']} ({row['source_code']})"
            f" -> sucessora espacial {row['successor_name']} ({row['successor_code']})"
        )
    if not args.apply:
        print("Dry run: nenhuma alteração foi gravada. Use --apply para importar.")
        return
    apply(plan)


if __name__ == "__main__":
    main()
