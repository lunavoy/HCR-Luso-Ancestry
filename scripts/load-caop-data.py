#!/usr/bin/env python3
"""load-caop-data.py — sincroniza a CAOP2025 com o Supabase.

Fontes (geo-src/, não versionado):
  - areas/*.csv          áreas, perímetros e altitudes (DGT)
  - gpkg/*.gpkg          geometrias oficiais EPSG:3763 (Continente + ilhas)

O que faz:
  1. places: preenche area_km2 / perimeter_km / altitude_* nas unidades
     existentes (freguesia_atual, concelho_atual, distrito_atual).
  2. places: cria as unidades insulares que faltam — 2 regiões autónomas,
     11 distritos-ilha, 30 concelhos e 210 freguesias (códigos CAOP 31xx-49xx),
     com parent_id, centróide e medidas.
  3. place_boundaries: upsert da geometria simplificada de TODOS os
     distritos/concelhos/freguesias (continente + ilhas), por código CAOP.

Pré-requisito: aplicar supabase/migrations/093 e 094 no SQL Editor.

Uso: .venv/Scripts/python.exe scripts/load-caop-data.py [--dry-run]
"""
import csv
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import geopandas as gpd
import pandas as pd
from dotenv import dotenv_values
from shapely.geometry import mapping, shape

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AREAS_DIR = os.path.join(ROOT, 'geo-src', 'areas')
GPKG_DIRS = [os.path.join(ROOT, 'geo-src', 'gpkg'), os.path.join(ROOT, 'geo-src', 'ilha')]

GPKG_LAYERS = [
    ('Continente_CAOP2025.gpkg', 'cont_'),
    ('ArqAcores_GOcidental_CAOP2025.gpkg', 'raa_oci_'),
    ('ArqAcores_GCentral_GOriental_CAOP2025.gpkg', 'raa_cen_ori_'),
    ('ArqMadeira_CAOP2025.gpkg', 'ram_'),
]

TOL = {'distritos': 0.0012, 'municipios': 0.0008, 'freguesias': 0.0004}
DECIMALS = 5
DRY = '--dry-run' in sys.argv

_env = dotenv_values(os.path.join(ROOT, '.env'))
SB_URL = _env['SUPABASE_URL'].rstrip('/')
SB_KEY = _env['SUPABASE_SECRET_KEY']
HEADERS = {'apikey': SB_KEY, 'Authorization': f'Bearer {SB_KEY}',
           'Content-Type': 'application/json'}


def rest(method, path, payload=None, prefer=None):
    headers = dict(HEADERS)
    if prefer:
        headers['Prefer'] = prefer
    data = json.dumps(payload).encode('utf8') if payload is not None else None
    req = urllib.request.Request(f'{SB_URL}/rest/v1/{path}', data=data,
                                 headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            body = res.read()
            return json.loads(body) if body else []
    except urllib.error.HTTPError as exc:
        detail = exc.read()[:400]
        raise RuntimeError(f'{method} {path} -> {exc.code}: {detail}') from exc


def rest_get_all(table, select='*'):
    rows, offset = [], 0
    while True:
        batch = rest('GET', f'{table}?select={urllib.parse.quote(select)}'
                     f'&order=id&limit=1000&offset={offset}')
        rows.extend(batch)
        if len(batch) < 1000:
            return rows
        offset += 1000


# ---------------------------------------------------------------- medidas CSV
def load_measures():
    """code -> {'area_km2':…,'perimeter_km':…,'altitude_max_m':…,'altitude_min_m':…}"""
    measures = {}
    specs = [
        ('Areas_Distrito_CAOP2025.csv', 'dt', 'distrito'),
        ('Areas_Municipio_CAOP2025.csv', 'dtmn', 'concelho'),
        ('Areas_Freguesia_CAOP2025.csv', 'dtmnfr', 'freguesia'),
    ]
    for fname, code_col, kind in specs:
        path = os.path.join(AREAS_DIR, fname)
        with open(path, encoding='utf-8-sig', newline='') as fh:
            for row in csv.DictReader(fh, delimiter=';'):
                code = str(row[code_col]).strip().zfill(6 if kind == 'freguesia' else 4 if kind == 'concelho' else 2)
                entry = {'kind': kind}
                if row.get('area_km2'):
                    entry['area_km2'] = float(row['area_km2'])
                if row.get('perim_km'):
                    entry['perimeter_km'] = float(row['perim_km'])
                if row.get('altitude_max_m'):
                    entry['altitude_max_m'] = float(row['altitude_max_m'])
                if row.get('altitude_min_m'):
                    entry['altitude_min_m'] = float(row['altitude_min_m'])
                measures[code] = entry
    return measures


# ------------------------------------------------------------- geometrias gpkg
def iter_gpkg_features():
    """Yield dicts: level, code, name, distrito_code, concelho_code, geom, props."""
    for directory in GPKG_DIRS:
        for fname, suffix in GPKG_LAYERS:
            path = os.path.join(directory, fname)
            if not os.path.exists(path):
                continue
            for level, tol_key in (('distritos', 'distritos'),
                                   ('municipios', 'municipios'),
                                   ('freguesias', 'freguesias')):
                layer = f'{suffix}{level}'
                try:
                    gdf = gpd.read_file(path, layer=layer)
                except Exception as exc:
                    print(f'  !! {fname}/{layer}: {exc}')
                    continue
                if gdf.crs is None:
                    gdf = gdf.set_crs(3763)
                gdf = gdf.to_crs(4326)
                for _, row in gdf.iterrows():
                    if level == 'distritos':
                        code = str(row['dt']).zfill(2)
                        name = row['distrito']
                        conc = None
                    elif level == 'municipios':
                        code = str(row['dtmn'])
                        name = row['municipio']
                        conc = code
                    else:
                        code = str(row['dtmnfr'])
                        name = row['freguesia']
                        conc = code[:4]
                    yield {
                        'level': level[:-1] if level != 'municipios' else 'concelho',
                        'kind': {'distritos': 'distrito', 'municipios': 'concelho',
                                 'freguesias': 'freguesia'}[level],
                        'code': code,
                        'name': name,
                        'distrito_code': code[:2] if level != 'distritos' else code,
                        'concelho_code': conc,
                        'geom': row.geometry,
                        'tol': TOL[tol_key],
                        'designacao': row.get('designacao_simplificada') if level == 'freguesias' else None,
                        'nuts1': row.get('nuts1'),
                        'distrito_ilha': row.get('distrito_ilha') or row.get('distrito'),
                        'municipio': row.get('municipio'),
                    }


def clean_geom(geom, tol):
    g = shape(geom)
    if tol:
        g = g.simplify(tol, preserve_topology=True)
    if not g.is_valid:
        g = g.buffer(0)
    coords = mapping(g)

    def rnd(c):
        if isinstance(c[0], (int, float)):
            return [round(c[0], DECIMALS), round(c[1], DECIMALS)]
        return [rnd(x) for x in c]
    coords['coordinates'] = rnd(coords['coordinates'])
    return coords


def centroid_latlon(geom):
    g = shape(geom)
    pt = g.representative_point()
    return round(pt.y, 6), round(pt.x, 6)


# -------------------------------------------------------------------- main
def main():
    print('== medidas CSV ==')
    measures = load_measures()
    print(f'  {len(measures)} códigos (freg {sum(1 for v in measures.values() if v["kind"]=="freguesia")}, '
          f'concelho {sum(1 for v in measures.values() if v["kind"]=="concelho")}, '
          f'distrito {sum(1 for v in measures.values() if v["kind"]=="distrito")})')

    print('== geometrias gpkg ==')
    features = list(iter_gpkg_features())
    print(f'  {len(features)} features')

    # lugares existentes
    print('== places existentes ==')
    places = rest_get_all('places', 'id,name,kind,parent_id,distrito_code,concelho_code,freguesia_code,administrative_status')
    print(f'  {len(places)} places')
    by_code = {}
    for p in places:
        if p['kind'] == 'distrito_atual' and p.get('distrito_code'):
            by_code[('distrito', p['distrito_code'])] = p
        elif p['kind'] == 'concelho_atual' and p.get('concelho_code'):
            by_code[('concelho', p['concelho_code'])] = p
        elif p['kind'] == 'freguesia_atual' and p.get('freguesia_code'):
            by_code[('freguesia', p['freguesia_code'])] = p

    # 1) actualizar medidas nas unidades existentes
    updates = []
    for code, m in measures.items():
        place = by_code.get((m['kind'], code))
        if not place:
            continue
        fields = {k: v for k, v in m.items() if k != 'kind'}
        if not fields:
            continue
        updates.append((place['id'], fields))
    print(f'  {len(updates)} places com medidas a actualizar')
    if not DRY:
        for pid, fields in updates:
            rest('PATCH', f'places?id=eq.{pid}', fields)
        print('  places actualizados')

    # 2) unidades insulares em falta
    island = [f for f in features if f['nuts1'] != 'Continente']
    print(f'== ilhas: {len(island)} features ==')
    if not DRY:
        # regiões autónomas
        regioes = {}
        for nuts1, nome in (('Região Autónoma dos Açores', 'Região Autónoma dos Açores'),
                            ('Região Autónoma da Madeira', 'Região Autónoma da Madeira')):
            existing = [p for p in places if p['kind'] == 'regiao_atual' and p['name'] == nome]
            if existing:
                regioes[nuts1] = existing[0]['id']
            else:
                rows = rest('POST', 'places', {
                    'name': nome, 'kind': 'regiao_atual', 'administrative_status': 'active',
                }, prefer='return=representation')
                regioes[nuts1] = rows[0]['id']
        print(f'  regiões: {list(regioes)}')

        # distritos-ilha
        distrito_ids = {}
        for f in island:
            if f['kind'] != 'distrito':
                continue
            code = f['code']
            if ('distrito', code) in by_code:
                distrito_ids[code] = by_code[('distrito', code)]['id']
                continue
            lat, lon = centroid_latlon(f['geom'])
            m = measures.get(code, {})
            rows = rest('POST', 'places', {
                'name': f['name'], 'kind': 'distrito_atual', 'parent_id': regioes.get(f['nuts1']),
                'distrito_code': code, 'administrative_status': 'active',
                'latitude': lat, 'longitude': lon,
                'area_km2': m.get('area_km2'), 'perimeter_km': m.get('perimeter_km'),
                'altitude_max_m': m.get('altitude_max_m'), 'altitude_min_m': m.get('altitude_min_m'),
            }, prefer='return=representation')
            distrito_ids[code] = rows[0]['id']
        print(f'  distritos-ilha: {len(distrito_ids)}')

        # concelhos insulares
        concelho_ids = {}
        for f in island:
            if f['kind'] != 'concelho':
                continue
            code = f['code']
            if ('concelho', code) in by_code:
                concelho_ids[code] = by_code[('concelho', code)]['id']
                continue
            lat, lon = centroid_latlon(f['geom'])
            m = measures.get(code, {})
            rows = rest('POST', 'places', {
                'name': f['name'], 'kind': 'concelho_atual',
                'parent_id': distrito_ids.get(f['distrito_code']),
                'distrito_code': f['distrito_code'], 'concelho_code': code,
                'administrative_status': 'active',
                'latitude': lat, 'longitude': lon,
                'area_km2': m.get('area_km2'), 'perimeter_km': m.get('perimeter_km'),
                'altitude_max_m': m.get('altitude_max_m'), 'altitude_min_m': m.get('altitude_min_m'),
            }, prefer='return=representation')
            concelho_ids[code] = rows[0]['id']
        print(f'  concelhos insulares: {len(concelho_ids)}')

        # freguesias insulares
        freg_ids = 0
        for f in island:
            if f['kind'] != 'freguesia':
                continue
            code = f['code']
            if ('freguesia', code) in by_code:
                continue
            lat, lon = centroid_latlon(f['geom'])
            m = measures.get(code, {})
            alias = f.get('designacao')
            aliases = [alias] if alias and alias != f['name'] else []
            rest('POST', 'rpc/save_list_owner', {'target':'places','owner_key':None,'payload':{
                'name': f['name'], 'kind': 'freguesia_atual',
                'parent_id': concelho_ids.get(f['concelho_code']),
                'distrito_code': f['distrito_code'], 'concelho_code': f['concelho_code'],
                'freguesia_code': code, 'aliases': aliases,
                'administrative_status': 'active',
                'latitude': lat, 'longitude': lon,
                'area_km2': m.get('area_km2'),
            }}, prefer='return=minimal')
            freg_ids += 1
        print(f'  freguesias insulares criadas: {freg_ids}')

    # 3) place_boundaries
    print('== place_boundaries ==')
    rows = []
    for f in features:
        rows.append({
            'code': f['code'], 'kind': f['kind'], 'name': f['name'],
            'distrito_code': f['distrito_code'], 'concelho_code': f['concelho_code'],
            'geojson': {'type': 'FeatureCollection', 'features': [{
                'type': 'Feature', 'properties': {'code': f['code'], 'name': f['name']},
                'geometry': clean_geom(f['geom'], f['tol'])}]},
            'source': 'CAOP2025',
        })
    print(f'  {len(rows)} limites')
    if not DRY:
        B = 20
        for i in range(0, len(rows), B):
            rest('POST', 'place_boundaries', rows[i:i + B],
                 prefer='resolution=merge-duplicates,return=minimal')
            if (i // B) % 20 == 0:
                print(f'    {i + len(rows[i:i+B])}/{len(rows)}')
        print('  place_boundaries carregada')

    print('== fim' + (' (dry-run)' if DRY else '') + ' ==')


if __name__ == '__main__':
    main()
