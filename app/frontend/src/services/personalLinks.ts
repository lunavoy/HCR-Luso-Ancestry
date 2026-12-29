import { requestApi } from './dataService'
import type { GenealogyBranch, GenealogyPerson, GenealogyLink } from './genealogyService'
export type PersonalLink = {
  subject: string
  relative: string
  role: 'mother' | 'father' | 'marriage' | 'identity'
}
export type FamilyPerson = {
  code: string
  name: string
  sex: string
  root: boolean
  mine: boolean
  deceased: boolean
  born: string | null
  died: string | null
  birth: string | null
  death: string | null
  mother: string | null
  father: string | null
  authorized: string[] | null
  consent: string[] | null
}
export type PersonalData = {
  people: FamilyPerson[]
  archives: GenealogyPerson[]
  links: PersonalLink[]
  synced: boolean
}
export const privateCode = (id: string) => /^[A-Z0-9]{8}$/.test(id)
const storageKey = (user: string) => 'personal-links:' + user
export function pendingLinks(user: string): PersonalLink[] {
  try {
    return JSON.parse(localStorage.getItem(storageKey(user)) || '[]')
  } catch {
    return []
  }
}
export async function loadPersonal(
  user: string,
  action: 'read' | 'save' | 'remove' = 'read',
  changes: PersonalLink[] = [],
): Promise<PersonalData> {
  if (!user) {
    const response = await fetch('/api/family/public')
    if (!response.ok) throw Error('Árvore pública indisponível.')
    return { people: await response.json(), archives: [], links: [], synced: true }
  }
  const old = pendingLinks(user)
  const key = (l: PersonalLink) => [l.subject, l.relative, l.role].join(':')
  const links =
    action === 'remove' ? old.filter((l) => !changes.some((c) => key(c) === key(l))) : [...old, ...changes]
  async function submit(action: string, links: PersonalLink[]): Promise<PersonalData> {
    return requestApi('/family/links', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, links }),
    })
  }
  if (action === 'remove') await submit('remove', changes)
  const data = await submit(links.length ? 'save' : 'read', links)
  if (data.synced && old.length) localStorage.removeItem(storageKey(user))
  if (!data.synced && action !== 'read') localStorage.setItem(storageKey(user), JSON.stringify(data.links))
  return data
}
function dates(value: string | null) {
  return value?.length === 4
    ? { anchor: value + '-01-01', precision: 'year' as const, qualifier: 'on' as const }
    : null
}
export function familySummary(p: FamilyPerson): GenealogyPerson {
  return {
    id: p.code,
    public_id: p.code,
    name: p.name,
    sex: p.sex,
    deceased: p.deceased,
    birth_date: p.born,
    death_date: p.died,
    birth_date_detail: dates(p.born),
    death_date_detail: dates(p.died),
  }
}
export function allPeople(data: PersonalData) {
  return [...data.people.filter((p) => p.name).map(familySummary), ...data.archives]
}
export function mergeBranch(data: PersonalData, id: string, original?: GenealogyBranch): GenealogyBranch {
  const people = new Map(allPeople(data).map((p) => [p.id, p]))
  const person = original?.person || people.get(id)
  if (!person) throw Error('Perfil privado ou indisponível.')
  const branch: GenealogyBranch = original ?? {
    person,
    parent_sets: [],
    partners: [],
    children: [],
    siblings: [],
    social: [],
    birth_status: [],
    inferred_parent_marriage: null,
  }
  const edges = [...data.links]
  for (const p of data.people)
    for (const role of ['mother', 'father'] as const)
      if (p[role]) edges.push({ subject: p.code, relative: p[role], role })
  const parents: GenealogyLink[] = []
  const aliases = new Map(edges.filter((l) => l.role === 'identity').map((l) => [l.subject, l.relative]))
  const canonical = edges
    .filter((l) => l.role !== 'identity')
    .map((l) => ({
      ...l,
      subject: aliases.get(l.subject) ?? l.subject,
      relative: aliases.get(l.relative) ?? l.relative,
    }))
  for (const { subject, relative, role } of canonical) {
    if (role === 'identity') continue
    if (subject !== id && relative !== id) continue
    const other = people.get(subject === id ? relative : subject)
    if (!other) continue
    const marriage = role === 'marriage'
    const group = marriage ? branch.partners : subject === id ? parents : branch.children
    if (
      group.some((l) => l.person.id === other.id) ||
      (group === parents && branch.parent_sets.some((s) => s.parents.some((l) => l.person.id === other.id)))
    )
      continue
    group.push({
      person: other,
      role: marriage ? null : role,
      type: marriage ? 'marriage' : 'unknown',
      category: marriage ? 'couple' : 'parent_child',
      status: 'personal',
      relationship_id: [subject, role, relative].join(':'),
    })
  }
  if (parents.length) {
    const primary = branch.parent_sets.find((s) => s.primary) ?? branch.parent_sets[0]
    if (primary && !parents.some((p) => primary.parents.some((other) => other.role === p.role)))
      primary.parents.push(...parents)
    else
      branch.parent_sets.push({ id: 'personal:' + id, label: 'Filiação pessoal', primary: !primary, parents })
  }
  if (branch.siblings) {
    const parentIds = new Set(
      canonical.filter((l) => l.subject === id && l.role !== 'marriage').map((l) => l.relative),
    )
    for (const edge of canonical) {
      const sibling = people.get(edge.subject)
      if (
        edge.role !== 'marriage' &&
        sibling &&
        sibling.id !== id &&
        parentIds.has(edge.relative) &&
        !branch.siblings.some((l) => l.person.id === sibling.id)
      )
        branch.siblings.push({ person: sibling, type: 'sibling', relationship_id: 'sibling:' + sibling.id })
    }
  }
  return branch
}
