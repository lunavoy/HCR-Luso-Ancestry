#!/usr/bin/env python3
"""build-geo-ilhas.py — estende os GeoJSON do mapa com Açores e Madeira (CAOP2025).

Lê os GeoPackage oficiais da DGT (geo-src/ilha/*.gpkg) e faz merge nos
ficheiros estáticos de app/frontend/public/geo/:

  - distritos.geojson   + 11 distritos-ilha (41-49 Açores, 31-32 Madeira)
  - concelhos.geojson   + 30 concelhos insulares
  - freguesias/{dtmn}.geojson  novo para cada concelho insular
  - manifest.json       actualizado com distritos/concelhos insulares

Requer: geopandas/pyogrio/shapely (.venv). O gpkg vem em EPSG:3763;
reprojeta para EPSG:4326 e simplifica com as mesmas tolerâncias de
scripts/build-geo.mjs (graus; ~0.001 ≈ 100 m).

Uso: .venv/Scripts/python.exe scripts/build-geo-ilhas.py
"""
import json
import os
import sys

import geopandas as gpd
import pandas as pd
import pyogrio
from shapely.geometry import mapping, shape
from shapely.ops import transform

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GPKG_DIR = os.path.join(ROOT, 'geo-src', 'ilha')
OUT_DIR = os.path.join(ROOT, 'app', 'frontend', 'public', 'geo')

SOURCES = {
    'raa_oci': 'ArqAcores_GOcidental_CAOP2025.gpkg',
    'raa_cenori': 'ArqAcores_GCentral_GOriental_CAOP2025.gpkg',
    'ram': 'ArqMadeira_CAOP2025.gpkg',
}
SUFFIX = {
    'raa_oci': 'raa_oci_',
    'raa_cenori': 'raa_cen_ori_',
    'ram': 'ram_',
}

TOL = {'distritos': 0.0012, 'municipios': 0.0008, 'freguesias': 0.0004}
DECIMALS = 5

NUTS1_BY_DT = {str(d): 'Continente' for d in range(1, 19)}


def read_layer(gpkg, suffix, level):
    layer = f'{suffix}{level}'
    return gpd.read_file(os.path.join(GPKG_DIR, gpkg), layer=layer)


def to_4326(gdf):
    if gdf.crs is None:
        gdf = gdf.set_crs(3763)
    return gdf.to_crs(4326)


def clean_geom(geom, tol):
    if geom is None:
        return None
    g = shape(geom)
    if tol:
        g = g.simplify(tol, preserve_topology=True)
    g = g.buffer(0) if not g.is_valid else g
    coords = mapping(g)
    # arredonda coordenadas
    def rnd(c):
        if isinstance(c[0], (int, float)):
            return [round(c[0], DECIMALS), round(c[1], DECIMALS)]
        return [rnd(x) for x in c]
    coords['coordinates'] = rnd(coords['coordinates'])
    return coords


def main():
    frames = {level: [] for level in ('distritos', 'municipios', 'freguesias')}
    for tag, fname in SOURCES.items():
        suffix = SUFFIX[tag]
        for level in frames:
            gdf = to_4326(read_layer(fname, suffix, level))
            gdf['__src'] = tag
            frames[level].append(gdf)
        print(f'{fname}: ok')

    distritos = pd.concat(frames['distritos'], ignore_index=True)
    municipios = pd.concat(frames['municipios'], ignore_index=True)
    freguesias = pd.concat(frames['freguesias'], ignore_index=True)

    # ---------- distritos.geojson ----------
    out_path = os.path.join(OUT_DIR, 'distritos.geojson')
    data = json.load(open(out_path, encoding='utf8'))
    existing = {f['properties']['code'] for f in data['features']}
    added = 0
    for _, row in distritos.iterrows():
        code = str(row['dt']).zfill(2)
        if code in existing:
            continue
        data['features'].append({
            'type': 'Feature',
            'properties': {
                'code': code,
                'name': row['distrito'],
                'nuts1': row['nuts1'],
            },
            'geometry': clean_geom(row.geometry, TOL['distritos']),
        })
        added += 1
    json.dump(data, open(out_path, 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
    print(f'distritos.geojson: +{added} (total {len(data["features"])})')

    # ---------- concelhos.geojson ----------
    out_path = os.path.join(OUT_DIR, 'concelhos.geojson')
    data = json.load(open(out_path, encoding='utf8'))
    existing = {f['properties']['code'] for f in data['features']}
    added = 0
    for _, row in municipios.iterrows():
        code = str(row['dtmn'])
        if code in existing:
            continue
        data['features'].append({
            'type': 'Feature',
            'properties': {
                'code': code,
                'name': row['municipio'],
                'distrito': str(row['dtmn'])[:2],
                'distrito_name': row['distrito_ilha'],
                'nuts3': row['nuts3'],
            },
            'geometry': clean_geom(row.geometry, TOL['municipios']),
        })
        added += 1
    json.dump(data, open(out_path, 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
    print(f'concelhos.geojson: +{added} (total {len(data["features"])})')

    # ---------- freguesias/{dtmn}.geojson ----------
    freg_dir = os.path.join(OUT_DIR, 'freguesias')
    by_concelho = {}
    for _, row in freguesias.iterrows():
        by_concelho.setdefault(str(row['dtmnfr'])[:4], []).append(row)
    written = 0
    for conc_code, rows in sorted(by_concelho.items()):
        out_path = os.path.join(freg_dir, f'{conc_code}.geojson')
        if os.path.exists(out_path):
            continue
        features = [{
            'type': 'Feature',
            'properties': {
                'code': str(row['dtmnfr']),
                'name': row['freguesia'],
                'municipio': row['municipio'],
                'distrito': str(row['dtmnfr'])[:2],
                'distrito_name': row['distrito_ilha'],
            },
            'geometry': clean_geom(row.geometry, TOL['freguesias']),
        } for row in rows]
        json.dump({'type': 'FeatureCollection', 'features': features},
                  open(out_path, 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
        written += 1
    print(f'freguesias/: +{written} ficheiros de concelho')

    # ---------- manifest.json ----------
    mpath = os.path.join(OUT_DIR, 'manifest.json')
    manifest = json.load(open(mpath, encoding='utf8'))
    for _, row in distritos.iterrows():
        code = str(row['dt']).zfill(2)
        manifest['distritos'][code] = row['distrito']
    for _, row in municipios.iterrows():
        code = str(row['dtmn'])
        manifest['concelhos'][code] = {
            'name': row['municipio'],
            'distrito': str(row['dtmn'])[:2],
            'distrito_name': row['distrito_ilha'],
        }
    manifest['source'] = 'CAOP2025 — DGT (Continente + Açores + Madeira)'
    json.dump(manifest, open(mpath, 'w', encoding='utf8'), ensure_ascii=False, indent=1)
    print('manifest.json: actualizado')


if __name__ == '__main__':
    main()
