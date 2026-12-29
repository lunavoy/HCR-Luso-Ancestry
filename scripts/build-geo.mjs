#!/usr/bin/env node
/**
 * build-geo.mjs — gera os GeoJSON simplificado do mapa de Portugal.
 *
 * Fonte: OGC API oficial da DGT (CAOP2025, apenas Continente).
 * Saída: app/frontend/public/geo/
 *   - portugal.geojson   contorno do país (distritos fundidos, só preenchimento)
 *   - distritos.geojson  18 distritos
 *   - concelhos.geojson  278 concelhos (com código do distrito pai)
 *   - freguesias/{dtmn}.geojson  freguesias fatiadas por concelho (~278 arquivos)
 *   - manifest.json      nomes/códigos para a UI
 *
 * Uso: node scripts/build-geo.mjs [--refresh]
 * Cache bruto em geo-src/cache/ (apague ou use --refresh para rebaixar).
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import simplifyPkg from 'simplify-js'
const simplify = simplifyPkg.default ?? simplifyPkg

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CACHE_DIR = join(ROOT, 'geo-src', 'cache')
const OUT_DIR = join(ROOT, 'app', 'frontend', 'public', 'geo')
const API = 'https://ogcapi.dgterritorio.gov.pt/collections'
const PAGE = 200
const COORD_DECIMALS = 5

// Tolerâncias de simplificação (graus; ~0.001 ≈ 100 m)
const TOL = { distritos: 0.0012, municipios: 0.0008, freguesias: 0.0004 }
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/\s+/g, ' ').trim()

async function fetchCollection(name, refresh) {
  const cacheFile = join(CACHE_DIR, `${name}.json`)
  if (!refresh && existsSync(cacheFile)) {
    console.log(`  ${name}: cache`)
    return JSON.parse(readFileSync(cacheFile, 'utf8'))
  }
  const features = []
  for (let offset = 0; ; offset += PAGE) {
    const url = `${API}/${name}/items?limit=${PAGE}&offset=${offset}`
    const res = await fetch(url)
    if (!res.ok) throw new Error(`${name} offset=${offset}: HTTP ${res.status}`)
    const data = await res.json()
    features.push(...data.features)
    process.stdout.write(`\r  ${name}: ${features.length}/${data.numberMatched ?? '?'}   `)
    if (!data.features.length || features.length >= (data.numberMatched ?? Infinity)) break
    await new Promise(r => setTimeout(r, 120))
  }
  console.log()
  writeFileSync(cacheFile, JSON.stringify(features))
  return features
}

function simplifyGeometry(geom, tolerance) {
  const round = n => Number(n.toFixed(COORD_DECIMALS))
  const walk = coords => {
    if (typeof coords[0] === 'number') return coords // posição [x, y]
    if (typeof coords[0][0] === 'number') {
      // anel: array de posições → simplifica e fecha
      const pts = coords.map(([x, y]) => ({ x, y }))
      const out = simplify(pts, tolerance, true).map(p => [round(p.x), round(p.y)])
      const first = out[0]; const last = out[out.length - 1]
      if (first && last && (first[0] !== last[0] || first[1] !== last[1])) out.push([...first])
      return out
    }
    return coords.map(walk)
  }
  const geom2 = JSON.parse(JSON.stringify(geom))
  geom2.coordinates = walk(geom2.coordinates)
  return geom2
}

function slimFeature(feature, tolerance, props) {
  return {
    type: 'Feature',
    properties: props,
    geometry: simplifyGeometry(feature.geometry, tolerance),
  }
}

function writeGeoJSON(name, features) {
  const file = join(OUT_DIR, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ type: 'FeatureCollection', features }))
  const kb = (Buffer.byteLength(JSON.stringify(features)) / 1024).toFixed(0)
  console.log(`  ${name}: ${features.length} feats, ~${kb} KB`)
}

async function main() {
  const refresh = process.argv.includes('--refresh')
  mkdirSync(CACHE_DIR, { recursive: true })
  mkdirSync(OUT_DIR, { recursive: true })

  console.log('Baixando CAOP2025 (OGC API DGT)…')
  const [distritos, municipios, freguesias] = await Promise.all([
    fetchCollection('distritos', refresh),
    fetchCollection('municipios', refresh),
    fetchCollection('freguesias', refresh),
  ])
  console.log(`  total: ${distritos.length} distritos, ${municipios.length} concelhos, ${freguesias.length} freguesias`)

  // distrito: nome normalizado → código dt
  const dtByName = new Map()
  for (const f of distritos) {
    dtByName.set(norm(f.properties.distrito), f.properties.dt)
  }
  const distritoCode = name => dtByName.get(norm(name)) ?? null

  // ---- distritos.geojson ----
  const distritoFeatures = distritos.map(f => slimFeature(f, TOL.distritos, {
    code: String(f.properties.dt),
    name: f.properties.distrito,
    nuts1: f.properties.nuts1 ?? null,
  }))
  writeGeoJSON('distritos.geojson', distritoFeatures)

  // ---- concelhos.geojson ----
  const concelhoFeatures = municipios.map(f => {
    const p = f.properties
    const dName = p.distrito_ilha
    let dCode = distritoCode(dName)
    if (!dCode && /^[0-9]{2}$/.test(String(p.dtmn).slice(0, 2))) {
      const guess = String(p.dtmn).slice(0, 2)
      if (dtByName.size && [...dtByName.values()].includes(guess)) dCode = guess
    }
    return slimFeature(f, TOL.municipios, {
      code: String(p.dtmn),
      name: p.municipio,
      distrito: dCode,
      distrito_name: dName ?? null,
      nuts3: p.nuts3 ?? null,
    })
  })
  const missingDt = concelhoFeatures.filter(f => !f.properties.distrito)
  if (missingDt.length) console.warn(`  AVISO: ${missingDt.length} concelhos sem distrito resolvido`)
  writeGeoJSON('concelhos.geojson', concelhoFeatures)

  // ---- portugal.geojson (contorno fundido dos distritos, sem bordas internas) ----
  const portugalGeom = { type: 'MultiPolygon', coordinates: [] }
  for (const f of distritos) {
    const g = simplifyGeometry(f.geometry, TOL.distritos)
    if (g.type === 'Polygon') portugalGeom.coordinates.push(g.coordinates)
    else portugalGeom.coordinates.push(...g.coordinates)
  }
  writeGeoJSON('portugal.geojson', [{
    type: 'Feature',
    properties: { code: 'PT', name: 'Portugal' },
    geometry: portugalGeom,
  }])

  // ---- freguesias/{dtmn}.geojson ----
  const fregDir = join(OUT_DIR, 'freguesias')
  mkdirSync(fregDir, { recursive: true })
  const byConcelho = new Map()
  for (const f of freguesias) {
    const code = String(f.properties.dtmnfr).slice(0, 4)
    if (!byConcelho.has(code)) byConcelho.set(code, [])
    byConcelho.get(code).push(f)
  }
  const munByCode = new Map(municipios.map(f => [String(f.properties.dtmn), f.properties]))
  let fregCount = 0
  for (const [code, feats] of byConcelho) {
    const mun = munByCode.get(code) ?? {}
    const dName = mun.distrito_ilha ?? feats[0].properties.distrito_ilha
    const slim = feats.map(f => slimFeature(f, TOL.freguesias, {
      code: String(f.properties.dtmnfr),
      name: f.properties.freguesia,
      municipio: f.properties.municipio ?? mun.municipio ?? null,
      distrito: distritoCode(dName) ?? null,
      distrito_name: dName ?? null,
    }))
    writeFileSync(join(fregDir, `${code}.geojson`), JSON.stringify({
      type: 'FeatureCollection', features: slim,
    }))
    fregCount += slim.length
  }
  console.log(`  freguesias/: ${byConcelho.size} concelhos, ${fregCount} freguesias`)

  // ---- manifest.json ----
  const manifest = {
    generated: new Date().toISOString(),
    source: 'CAOP2025 — OGC API DGT (Continente)',
    distritos: Object.fromEntries(distritoFeatures.map(f => [f.properties.code, f.properties.name])),
    concelhos: Object.fromEntries(concelhoFeatures.map(f => [f.properties.code, {
      name: f.properties.name,
      distrito: f.properties.distrito,
      distrito_name: f.properties.distrito_name,
    }])),
  }
  writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest))
  console.log('Pronto →', OUT_DIR)
}

main().catch(err => { console.error(err); process.exit(1) })
