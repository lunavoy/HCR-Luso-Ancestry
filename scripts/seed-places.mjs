#!/usr/bin/env node
/**
 * seed-places.mjs — popula `places` com as unidades administrativas atuais
 * (CAOP2025, Continente) já existentes no cache do build-geo.
 *
 * Insere, com parent_id:
 *   distrito_atual (18) → concelho_atual (278) → freguesia_atual (3049)
 *
 * Lugares históricos (freguesias extintas, aldeias) NÃO entram aqui — são
 * cadastrados manualmente pela API /api/places.
 *
 * Uso: node scripts/seed-places.mjs [--refresh]
 */
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CACHE = join(ROOT, 'geo-src', 'cache')

// .env manual (sem dependência)
for (const line of readFileSync(join(ROOT, '.env'), 'utf8').split('\n')) {
  const t = line.trim()
  if (t && !t.startsWith('#') && t.includes('=')) {
    const i = t.indexOf('=')
    process.env[t.slice(0, i).trim()] = t.slice(i + 1).trim()
  }
}
const API = process.env.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1'
const KEY = process.env.SUPABASE_SECRET_KEY
const HEADERS = {
  apikey: KEY, Authorization: `Bearer ${KEY}`,
  'Content-Type': 'application/json', Prefer: 'return=representation',
}

const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/\s+/g, ' ').trim()

async function rest(path, init = {}) {
  const res = await fetch(`${API}${path}`, { ...init, headers: { ...HEADERS, ...(init.headers ?? {}) } })
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`)
  const text = await res.text()
  return text ? JSON.parse(text) : []
}

async function insertRows(table, rows) {
  const out = []
  for (let i = 0; i < rows.length; i += 400) {
    const chunk = rows.slice(i, i + 400)
    out.push(...await rest(`/${table}`, { method: 'POST', body: JSON.stringify(chunk) }))
    process.stdout.write(`\r  insert ${table}: ${Math.min(i + 400, rows.length)}/${rows.length}   `)
  }
  console.log()
  return out
}

const load = name => JSON.parse(readFileSync(join(CACHE, `${name}.json`), 'utf8'))

async function main() {
  const distritos = load('distritos')
  const municipios = load('municipios')
  const freguesias = load('freguesias')
  console.log(`${distritos.length} distritos, ${municipios.length} concelhos, ${freguesias.length} freguesias`)

  // places já existentes (dedup por kind+código) — PostgREST limita a 1000/página
  const existing = []
  for (let offset = 0; ; offset += 1000) {
    const batch = await rest(`/places?select=id,name,kind,distrito_code,concelho_code,freguesia_code&limit=1000&offset=${offset}`)
    existing.push(...batch)
    if (batch.length < 1000) break
  }
  const seen = new Set(existing.map(p => {
    const code = p.kind === 'distrito_atual' ? p.distrito_code
      : p.kind === 'concelho_atual' ? p.concelho_code
      : p.kind === 'freguesia_atual' ? p.freguesia_code : null
    return code ? `${p.kind}:${code}` : null
  }).filter(Boolean))
  console.log(`${existing.length} places já existentes`)

  const dtByName = new Map(distritos.map(f => [norm(f.properties.distrito), String(f.properties.dt)]))
  const distritoCodeOf = name => dtByName.get(norm(name)) ?? null

  // mapa código → id dos places atuais (existentes + recém-inseridos)
  const distritoId = new Map()
  const concelhoId = new Map()
  for (const p of existing) {
    if (p.kind === 'distrito_atual' && p.distrito_code) distritoId.set(p.distrito_code, p.id)
    if (p.kind === 'concelho_atual' && p.concelho_code) concelhoId.set(p.concelho_code, p.id)
  }

  // ---- distritos ----
  const newDistritos = distritos
    .map(f => ({ name: f.properties.distrito, kind: 'distrito_atual', distrito_code: String(f.properties.dt) }))
    .filter(r => !seen.has(`distrito_atual:${r.distrito_code}`))
  if (newDistritos.length) {
    console.log(`Inserindo ${newDistritos.length} distritos…`)
    for (const row of await insertRows('places', newDistritos)) {
      distritoId.set(row.distrito_code, row.id)
    }
  }

  // ---- concelhos ----
  const newConcelhos = municipios.map(f => {
    const p = f.properties
    const dtmn = String(p.dtmn)
    const dcode = distritoCodeOf(p.distrito_ilha) ?? dtmn.slice(0, 2)
    return {
      name: p.municipio, kind: 'concelho_atual',
      concelho_code: dtmn, distrito_code: dcode,
      parent_id: distritoId.get(dcode) ?? null,
    }
  }).filter(r => !seen.has(`concelho_atual:${r.concelho_code}`))
  if (newConcelhos.length) {
    console.log(`Inserindo ${newConcelhos.length} concelhos…`)
    for (const row of await insertRows('places', newConcelhos)) {
      concelhoId.set(row.concelho_code, row.id)
    }
  }

  // ---- freguesias ----
  const newFreguesias = freguesias.map(f => {
    const p = f.properties
    const dtmnfr = String(p.dtmnfr)
    const mun = String(p.dtmnfr).slice(0, 4)
    const dcode = distritoCodeOf(p.distrito_ilha) ?? mun.slice(0, 2)
    return {
      name: p.freguesia, kind: 'freguesia_atual',
      freguesia_code: dtmnfr, concelho_code: mun, distrito_code: dcode,
      parent_id: concelhoId.get(mun) ?? null,
    }
  }).filter(r => !seen.has(`freguesia_atual:${r.freguesia_code}`))
  if (newFreguesias.length) {
    console.log(`Inserindo ${newFreguesias.length} freguesias…`)
    await insertRows('places', newFreguesias)
  }

  const orphans = [...concelhoId.keys()].length
  console.log(`Pronto. distritoId=${distritoId.size} concelhoId=${concelhoId.size}`)
}

main().catch(err => { console.error(err); process.exit(1) })
