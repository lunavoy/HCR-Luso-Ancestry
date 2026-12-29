// Importa os lugares das ilhas (Açores e Madeira) das tabelas LOC_* para `places`.
// As tabelas LOC_* usam códigos CAOP: id_freguesia = dtmnfr (6 dígitos),
// concelho_code = 4 primeiros dígitos, ilha = 2 primeiros dígitos.
// distrito_code segue a numeração das LOC_Distritos ('20' Açores, '30' Madeira).
import { readFileSync } from 'node:fs'

const env = Object.fromEntries(
  readFileSync(new URL('../.env', import.meta.url), 'utf8')
    .split('\n').filter(l => l.includes('=')).map(l => l.split('=').map(s => s.trim()))
)
const SUPA = env.SUPABASE_URL
const KEY = env.SUPABASE_SECRET_KEY
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }

async function getAll(table) {
  const rows = []
  for (let offset = 0; ; offset += 1000) {
    const res = await fetch(`${SUPA}/rest/v1/${table}?select=*&limit=1000&offset=${offset}`, { headers: H })
    if (!res.ok) throw new Error(`${table}: ${res.status} ${await res.text()}`)
    const page = await res.json()
    rows.push(...page)
    if (page.length < 1000) return rows
  }
}

// As LOC_* foram gravadas com encoding duplo (UTF-8 lido como latin-1).
function fixEncoding(s) {
  if (typeof s !== 'string') return s
  try {
    const buf = Buffer.from(s, 'latin1')
    const fixed = buf.toString('utf8')
    return fixed.includes('�') ? s : fixed
  } catch { return s }
}

const [distritos, conselhos, freguesias] = await Promise.all([
  getAll('LOC_Distritos'), getAll('LOC_Concelhos'), getAll('LOC_Freguesias'),
])

const ilhas = distritos.filter(d => [20, 30].includes(Number(d.district_code)))
const ilhaIds = new Set(ilhas.map(d => Number(d.district_code)))
const concelhosIlha = conselhos.filter(c => ilhaIds.has(Number(c.district_code)))
const concelhoIdsIlha = new Set(concelhosIlha.map(c => Number(c.id_concelho)))
const freguesiasIlha = freguesias.filter(f => concelhoIdsIlha.has(Number(f.concelho)))

console.log(`ilhas: ${ilhas.map(d => fixEncoding(d.name)).join(', ')}`)
console.log(`concelhos: ${concelhosIlha.length} | freguesias: ${freguesiasIlha.length}`)

// códigos por concelho (4 primeiros dígitos do id_freguesia)
const concelhoCode = new Map()
for (const f of freguesiasIlha) {
  const cid = Number(f.concelho)
  const code = String(f.id_freguesia).slice(0, 4)
  if (!concelhoCode.has(cid)) concelhoCode.set(cid, code)
}

// id do lugar-pai por concelho/distrito
const concelhoRow = new Map(concelhosIlha.map(c => [Number(c.id_concelho), c]))
const regiaoPorDistrito = new Map() // district_code -> place id
const placesCriados = []

async function insertPlace(row) {
  const res = await fetch(`${SUPA}/rest/v1/places`, {
    method: 'POST', headers: { ...H, Prefer: 'return=representation' },
    body: JSON.stringify(row),
  })
  if (!res.ok) throw new Error(`insert ${row.name}: ${res.status} ${await res.text()}`)
  const [created] = await res.json()
  placesCriados.push(created)
  return created
}

// 1) regiões (nível distrito)
for (const d of ilhas) {
  const dc = String(d.district_code)
  const name = fixEncoding(d.name)
  const existing = await fetch(`${SUPA}/rest/v1/places?select=id&name=eq.${encodeURIComponent(name)}&kind=eq.regiao_atual&limit=1`, { headers: H }).then(r => r.json())
  regiaoPorDistrito.set(dc, existing[0]?.id ?? (await insertPlace({
    name, kind: 'regiao_atual', distrito_code: dc,
    notes: 'Região autónoma — dados vindos das tabelas LOC_* (substituídas pelo sistema places).',
  })).id)
}

// 2) concelhos
const concelhoPlaceId = new Map()
for (const c of concelhosIlha) {
  const cid = Number(c.id_concelho)
  const dc = String(c.district_code)
  const name = fixEncoding(c.concelho_name)
  const code = concelhoCode.get(cid) ?? null
  const row = await insertPlace({
    name, kind: 'concelho_atual', parent_id: regiaoPorDistrito.get(dc),
    concelho_code: code, distrito_code: dc,
    notes: 'Concelho da ilha — migrado de LOC_Concelhos.',
  })
  concelhoPlaceId.set(cid, row.id)
}

// 3) freguesias
for (const f of freguesiasIlha) {
  const cid = Number(f.concelho)
  const code = String(f.id_freguesia)
  await insertPlace({
    name: fixEncoding(f.freguesia), kind: 'freguesia_atual',
    parent_id: concelhoPlaceId.get(cid),
    freguesia_code: code, concelho_code: code.slice(0, 4), distrito_code: String(concelhoRow.get(cid).district_code),
    notes: `lat ${f.lat}, lon ${f.lon} — migrado de LOC_Freguesias.`,
  })
}

console.log(`OK: ${placesCriados.length} lugares criados (${ilhas.length} regiões + ${concelhosIlha.length} concelhos + ${freguesiasIlha.length} freguesias)`)
