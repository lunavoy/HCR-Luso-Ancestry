export type Role = 'mother' | 'father'
export type Draft = {
  key: string
  name: string
  title: string
  surname: string
  family: string
  suffix: string
  sex: string
  born: string
  died: string
  birth: string
  death: string
  deceased: boolean
  mother?: string
  father?: string
  spouses?: string[]
  families?: string[]
  parentFamilies?: string[]
  uid?: string
}
export const empty = (): Draft => ({
  key: '',
  name: '',
  title: '',
  surname: '',
  family: '',
  suffix: '',
  sex: '',
  born: '',
  died: '',
  birth: '',
  death: '',
  deceased: false,
})
export const fullName = (d: Draft) =>
  [d.title, d.name, d.surname.trim() || d.family, d.suffix].join(' ').trim().replace(/\s+/g, ' ')
const months = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')
function normalizeDate(raw: string) {
  const m = raw.toUpperCase().match(/^(\d{1,2})\s+([A-Z]{3})\s+(\d{4})$/)
  if (!m || !months.includes(m[2])) return raw
  return [m[3], String(months.indexOf(m[2]) + 1).padStart(2, '0'), m[1].padStart(2, '0')].join('-')
}
export function parseGedcom(raw: string) {
  const people = new Map<string, Draft>()
  const families: { key: string; mother?: string; father?: string; children: string[]; married?: boolean }[] =
    []
  let person: Draft | undefined,
    fam: (typeof families)[number] | undefined,
    section = ''
  for (const line of raw.split(/\r\n?|\n/)) {
    const match = line.trim().match(/^(\d+)\s+(?:(@[^@]+@)\s+)?(\w+)(?:\s+(.*))?$/)
    if (!match) continue
    const [, level, key, tag, v = ''] = match
    if (level === '0') {
      person = undefined
      fam = undefined
      section = ''
      if (key && tag === 'INDI') {
        if (people.has(key)) throw Error('ID individual duplicado no GEDCOM.')
        person = { ...empty(), key }
        people.set(key, person)
      }
      if (tag === 'FAM') {
        fam = { key, children: [] }
        families.push(fam)
      }
    } else if (level === '1') {
      section = tag
      if (fam) {
        if (tag === 'HUSB') fam.father = v
        if (tag === 'WIFE') fam.mother = v
        if (tag === 'CHIL') fam.children.push(v)
        if (tag === 'MARR') fam.married = v !== 'N'
      }
      if (!person) continue
      if (['UID', '_UID', 'REFN'].includes(tag)) person.uid = v
      if (tag === 'FAMC') (person.parentFamilies ??= []).push(v)
      if (tag === 'FAMS') (person.families ??= []).push(v)
      if (tag === 'NAME') {
        if (person.name) {
          section = ''
          continue
        }
        const [given, surname = '', suffix = ''] = v.split('/')
        Object.assign(person, { name: given.trim(), surname: surname.trim(), suffix: suffix.trim() })
      }
      if (tag === 'SEX') person.sex = v === 'F' ? 'feminino' : v === 'M' ? 'masculino' : ''
      if (tag === 'DEAT') person.deceased = v === '' || v === 'Y'
    } else if (person && level === '2') {
      if (section === 'NAME') {
        if (tag === 'GIVN') person.name = v
        if (tag === 'SURN') person.surname = v
        if (tag === 'NPFX') person.title = v
        if (tag === 'NSFX') person.suffix = v
      }
      if (section === 'BIRT' || section === 'DEAT') {
        if (tag === 'DATE') person[section === 'BIRT' ? 'born' : 'died'] = normalizeDate(v)
        if (tag === 'PLAC') person[section === 'BIRT' ? 'birth' : 'death'] = v
      }
    }
  }
  const byKey = new Map(families.map((f) => [f.key, f]))
  for (const p of people.values()) {
    for (const key of p.parentFamilies ?? []) byKey.get(key)?.children.push(p.key)
    for (const key of p.families ?? []) {
      const f = byKey.get(key)
      if (!f || [f.mother, f.father].includes(p.key)) continue
      if (p.sex === 'masculino') f.father ??= p.key
      if (p.sex === 'feminino') f.mother ??= p.key
    }
  }
  for (const f of families) {
    if (f.married && f.father && f.mother) {
      const a = people.get(f.father),
        b = people.get(f.mother)
      if (a && b) (a.spouses ??= []).push(b.key)
    }
    for (const key of f.children) {
      const child = people.get(key)
      if (child) {
        child.mother ??= f.mother
        child.father ??= f.father
      }
    }
  }
  if (!people.size) throw Error('Nenhuma pessoa encontrada no GEDCOM.')
  return [...people.values()]
}

export function gedcomLinks(drafts: Draft[], ids: Record<string, string>) {
  const edges = new Map<string, { subject: string; relative: string; role: Role | 'marriage' }>()
  for (const d of drafts) {
    const subject = ids[d.key]
    if (!subject) continue
    for (const role of ['mother', 'father'] as const) {
      const relative = ids[d[role] || '']
      if (relative) edges.set([subject, role, relative].join(':'), { subject, relative, role })
    }
    for (const spouse of d.spouses ?? []) {
      if (!ids[spouse]) continue
      const [a, b] = [subject, ids[spouse]].sort()
      edges.set(a + ':marriage:' + b, { subject: a, relative: b, role: 'marriage' })
    }
  }
  return [...edges.values()]
}

export function identifyGedcom(
  drafts: Draft[],
  people: { id: string; name?: string | null; birth_date?: string | null; death_date?: string | null }[],
) {
  const ids: Record<string, string> = {}
  const used = new Set<string>()
  const fold = (v: string) => v.normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ')
  for (const d of drafts) {
    const matches = people.filter((p) => {
      if (d.uid === p.id) return true
      if (!p.name || fold(p.name) !== fold(fullName(d))) return false
      if (d.born && p.birth_date && d.born !== p.birth_date) return false
      if (d.died && p.death_date && d.died !== p.death_date) return false
      return (
        (d.born.length === 10 && d.born === p.birth_date) || (d.died.length === 10 && d.died === p.death_date)
      )
    })
    if (matches.length === 1 && !used.has(matches[0].id)) {
      ids[d.key] = matches[0].id
      used.add(matches[0].id)
    }
  }
  return ids
}
export function orderGedcomAncestors(drafts: Draft[], saved: Record<string, string>) {
  const byKey = new Map(drafts.map((d) => [d.key, d]))
  const queue = drafts.filter((d) => saved[d.key])
  const seen = new Set(queue.map((d) => d.key))
  const ancestors: Draft[] = []
  for (let index = 0; index < queue.length; index++) {
    for (const key of [queue[index].mother, queue[index].father]) {
      const parent = key ? byKey.get(key) : undefined
      if (!parent || seen.has(parent.key)) continue
      seen.add(parent.key)
      queue.push(parent)
      ancestors.push(parent)
    }
  }
  return [...ancestors, ...drafts.filter((d) => !seen.has(d.key))]
}

export type Batch = { raw: string; expires: number; saved: Record<string, string>; importId?: string }
const prefix = 'family-gedcom:'
export function purge() {
  try {
    for (const key of Object.keys(localStorage).filter((k) => k.startsWith(prefix))) {
      try {
        if (!(JSON.parse(localStorage.getItem(key)!).expires > Date.now())) localStorage.removeItem(key)
      } catch {
        localStorage.removeItem(key)
      }
    }
  } catch {
    /* navegador sem armazenamento */
  }
}
export function readBatch(user: string): Batch | null {
  purge()
  try {
    return JSON.parse(localStorage.getItem(prefix + user) || 'null')
  } catch {
    return null
  }
}
export function storeBatch(user: string, batch: Batch | null) {
  if (batch && batch.expires > Date.now()) localStorage.setItem(prefix + user, JSON.stringify(batch))
  else localStorage.removeItem(prefix + user)
}
