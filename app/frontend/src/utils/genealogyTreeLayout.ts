import type { GenealogyBranch, GenealogyLink, GenealogyParentSet, GenealogyPerson } from '../services/genealogyService'

export type TreeDirection = 'ancestors' | 'descendants'
export type BranchDirection = TreeDirection | 'lateral'
export const CARD_WIDTH = 156
export const CARD_HEIGHT = 194
const COLUMN_GAP = 34
const GENERATION_GAP = 70

export interface GenealogyNode {
  key: string
  person: GenealogyPerson
  via?: GenealogyLink
  x: number
  y: number
  depth: number
  parent?: GenealogyNode
  relatives: GenealogyNode[]
  branchDirection?: BranchDirection
  focusDirection?: TreeDirection
  otherParents?: GenealogyNode[]
}

export interface TreeBounds { left: number; right: number; top: number; bottom: number }

export function familyConnectionPaths(nodes: GenealogyNode[], branches: ReadonlyMap<string, GenealogyBranch>,
  inView: (left: number, right: number, top: number, bottom: number) => boolean = () => true) {
  const families = new Map<string, { parents: GenealogyNode[]; children: Set<GenealogyNode> }>()
  const sideLinks = new Map<GenealogyNode, GenealogyNode[]>()
  const keyFor = (people: GenealogyNode[]) => JSON.stringify(people.map(person => person.key).sort())
  function connect(parents: GenealogyNode[], child: GenealogyNode) {
    const key = keyFor(parents)
    const family = families.get(key) ?? { parents, children: new Set() }
    family.children.add(child)
    families.set(key, family)
  }
  for (const node of nodes) {
    if (node.parent && node.branchDirection === 'lateral') {
      const list = sideLinks.get(node.parent) ?? []
      list.push(node)
      sideLinks.set(node.parent, list)
    }
    const parents = node.relatives.filter(relative => relative.branchDirection === 'ancestors')
    if (parents.length) connect(parents, node)
  }
  for (const node of nodes) {
    if (!node.parent || node.branchDirection !== 'descendants') continue
    const parent = node.parent
    const peers = [...(sideLinks.get(parent) ?? []), ...(parent.branchDirection === 'lateral' && parent.parent ? [parent.parent] : [])]
    const additional = peers.filter(peer => peer.via?.type !== 'sibling' &&
      branches.get(peer.person.id)?.children.some(child => child.person.id === node.person.id))
    connect([...new Set([parent, ...(node.otherParents ?? []), ...additional])], node)
  }

  const paths: string[] = []
  for (const { parents, children } of families.values()) {
    const parentXs = parents.map(parent => parent.x)
    const childXs = [...children].map(child => child.x)
    const start = parents[0].y + CARD_HEIGHT / 2
    const end = [...children][0].y - CARD_HEIGHT / 2
    const left = Math.min(...parentXs), right = Math.max(...parentXs)
    if (!inView(Math.min(left, ...childXs) - 1, Math.max(right, ...childXs) + 1, start, end)) continue
    const center = (left + right) / 2
    const union = start + (end - start) / 3
    const split = start + (end - start) * 2 / 3
    const exits = [center, ...childXs]
    if (parents.length > 1) paths.push(`M${left},${union} H${right}`)
    for (const x of parentXs) paths.push(`M${x},${start} V${union}`)
    paths.push(`M${center},${union} V${split}`)
    if (Math.min(...exits) !== Math.max(...exits)) paths.push(`M${Math.min(...exits)},${split} H${Math.max(...exits)}`)
    for (const x of childXs) paths.push(`M${x},${split} V${end}`)
  }
  for (const [person, relatives] of sideLinks) {
    for (const relative of relatives) {
      if (families.has(keyFor([person, relative]))) continue
      const bottom = person.y + CARD_HEIGHT / 2
      if (inView(Math.min(person.x, relative.x) - 1, Math.max(person.x, relative.x) + 1, bottom, bottom + 20)) {
        paths.push(`M${person.x},${bottom} V${bottom + 20} H${relative.x} V${bottom}`)
      }
    }
  }
  return paths
}
const roleOrder = { mother: 0, father: 1 }

const generations = ['','', 'Bis', 'Tris', 'Tetra', 'Penta', 'Hexa', 'Hepta']

export function isSpouseLink(link?: GenealogyLink): boolean {
  return !!link && link.status !== 'disputed' && ['marriage', 'spouse', 'partner', 'civil_union'].includes(link.type)
}

export function affinityToFocus(node: GenealogyNode): string | undefined {
  const sex = node.via?.role === 'mother' ? 'feminino' : node.via?.role === 'father' ? 'masculino' : node.person.sex
  const gendered = (male: string, female: string, neutral: string) => sex === 'feminino' ? female : sex === 'masculino' ? male : neutral
  if (node.branchDirection === 'lateral' && isSpouseLink(node.via)) {
    return gendered('Esposo', 'Esposa', 'Cônjuge') + (node.via?.status === 'inferred' ? '*' : '')
  }
  const spouse = node.parent
  if (spouse?.parent && !spouse.parent.parent && spouse.branchDirection === 'lateral' && isSpouseLink(spouse.via)) {
    if (node.branchDirection === 'ancestors') return gendered('Sogro', 'Sogra', 'Sogro(a)')
    if (node.via?.type === 'sibling') return gendered('Cunhado', 'Cunhada', 'Cunhado(a)')
  }
}

export function relationshipToFocus(node: GenealogyNode, direction: TreeDirection): string {
  if (!node.depth) return ''
  if (node.branchDirection === 'lateral') {
    if (node.via?.label) return node.via.label
    if (node.via?.type === 'sibling') return node.person.sex === 'feminino' ? 'Irmã' : node.person.sex === 'masculino' ? 'Irmão' : 'Irmão / irmã'
    return ''
  }
  const ascending = direction === 'ancestors'
  if (node.depth > generations.length) {
    return `${ascending ? 'Ascendente' : 'Descendente'} de ${node.depth} gerações`
  }
  const role = ascending ? node.via?.role : undefined
  const sex = role === 'mother' ? 'feminino' : role === 'father' ? 'masculino' : node.person.sex
  const [male, female] = node.depth === 1
    ? ascending ? ['Pai', 'Mãe'] : ['Filho', 'Filha']
    : ascending ? ['Avô', 'Avó'] : ['Neto', 'Neta']
  const prefix = generations[node.depth - 1]
  const label = (word: string) => prefix ? prefix + word.toLowerCase() : word
  if (sex === 'feminino') return label(female)
  if (sex === 'masculino') return label(male)
  return `${label(male)} / ${label(female).toLowerCase()}`
}

export function lateralLinks(branch?: GenealogyBranch): GenealogyLink[] {
  if (!branch) return []
  const inferred = (branch.inferred_marriages ?? []).flatMap(item => item.partner ? [{
    person: item.partner, type: 'marriage', label: 'Casamento inferido', status: 'inferred',
    relationship_id: `inferred:${item.source_record_id}`, sources: [{ record_id: item.source_record_id }],
  }] : [])
  const seen = new Set<string>()
  return [...branch.partners.map(link => ({ ...link, label: link.type === 'former_spouse' ? 'Ex-cônjuge' : 'Cônjuge' })),
    ...inferred, ...(branch.co_parents ?? []), ...(branch.siblings ?? [])].filter(link => {
    if (seen.has(link.person.id)) return false
    seen.add(link.person.id)
    return true
  })
}

export function treePartners(branch?: GenealogyBranch): GenealogyLink[] {
  return lateralLinks(branch).filter(link => link.status !== 'disputed' && link.type !== 'sibling' &&
    (isSpouseLink(link) || link.type === 'former_spouse' || link.type === 'co_parent'))
    .sort((a, b) => (a.start_date ?? a.end_date ?? '9999').localeCompare(b.start_date ?? b.end_date ?? '9999')
      || Number(b.type === 'former_spouse') - Number(a.type === 'former_spouse'))
}

export function layoutFamilyMap(root: GenealogyPerson, branches: ReadonlyMap<string, GenealogyBranch>,
  expanded: (key: string, direction: BranchDirection) => boolean, parentSets: ReadonlyMap<string, string>,
  selectedPartnerId?: string) {
  const focus: GenealogyNode = { key: root.id, person: root, depth: 0, x: 0, y: 0, relatives: [] }
  const nodes = [focus]
  const rows = new Map<number, GenealogyNode[]>([[0, [focus]]])
  const pitch = CARD_WIDTH + COLUMN_GAP
  const step = CARD_HEIGHT + GENERATION_GAP
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]
    const branch = branches.get(node.person.id)
    for (const direction of ['ancestors', 'descendants', 'lateral'] as const) {
      const open = expanded(node.key, direction)
      const showFocusPartner = direction === 'lateral' && !node.parent
      if (!open && !showFocusPartner) continue
      const preview = direction === 'ancestors' && !branch && node.parent
        ? branches.get(node.parent.person.id)?.ancestor_preview?.[node.person.id] : undefined
      const isPartner = (link: GenealogyLink) => ['marriage', 'former_spouse', 'co_parent'].includes(link.type) ||
        branch?.partners.some(partner => partner.relationship_id === link.relationship_id)
      const links = (direction === 'lateral' ? lateralLinks(branch).filter(link => open || isPartner(link)) : relativesFor(
        branch ?? (preview ? { parent_sets: preview, children: [] } : undefined), direction, parentSets.get(node.key)))
        .filter(link => {
          if (!selectedPartnerId || node.parent) return true
          if (direction === 'lateral' && isPartner(link)) return link.person.id === selectedPartnerId
          if (direction !== 'descendants') return true
          return branch?.children_by_partner?.[selectedPartnerId]?.includes(link.person.id) ?? false
        })
        .filter(link => !pathContains(node, link.person.id) && !node.relatives.some(relative => relative.person.id === link.person.id))
      if (!links.length) continue
      const y = node.y + (direction === 'ancestors' ? -step : direction === 'descendants' ? step : 0)
      const row = rows.get(y) ?? []
      rows.set(y, row)
      links.forEach((link, position) => {
        if (direction === 'lateral' && isPartner(link) && node.parent?.relatives.some(relative =>
          relative.y === node.y && relative.person.id === link.person.id && relative.branchDirection === 'ancestors')) return
        if (direction === 'descendants' && node.branchDirection === 'lateral' && node.parent &&
            lateralLinks(branches.get(node.parent.person.id)).some(link => link.person.id === node.person.id &&
              ['marriage', 'former_spouse', 'co_parent'].includes(link.type))) {
          const shared = node.parent.relatives.find(relative => relative.y === y && relative.person.id === link.person.id)
          if (shared) {
            shared.otherParents = [...(shared.otherParents ?? []), node]
            return
          }
        }
        const desired = node.x + (direction === 'lateral' ? position + 1 : position - (links.length - 1) / 2) * pitch
        let x = desired
        for (let shift = 1; row.some(other => Math.abs(other.x - x) < pitch - .01); shift++) {
          x = desired + (direction === 'lateral' ? shift : shift % 2 ? (shift + 1) / 2 : -shift / 2) * pitch
        }
        const direct = direction !== 'lateral' && (!node.parent || node.focusDirection === direction)
        const child: GenealogyNode = { key: `${node.key}/${direction}/${link.person.id}`, parent: node, via: link,
          person: branches.get(link.person.id)?.person ?? link.person, x, y, relatives: [],
          depth: direct ? node.depth + 1 : 1, branchDirection: direction, focusDirection: direct ? direction : undefined }
        row.push(child)
        node.relatives.push(child)
        nodes.push(child)
      })
    }
  }
  const partner = focus.relatives.find(node => node.branchDirection === 'lateral' &&
    node.person.id === selectedPartnerId)
  if (partner) {
    for (const child of focus.relatives.filter(node => node.branchDirection === 'descendants')) {
      child.otherParents = [...new Set([...(child.otherParents ?? []), partner])]
    }
  }
  const bounds = { left: -CARD_WIDTH / 2, right: CARD_WIDTH / 2, top: -CARD_HEIGHT / 2, bottom: CARD_HEIGHT / 2 }
  for (const node of nodes) {
    bounds.left = Math.min(bounds.left, node.x - CARD_WIDTH / 2)
    bounds.right = Math.max(bounds.right, node.x + CARD_WIDTH / 2)
    bounds.top = Math.min(bounds.top, node.y - CARD_HEIGHT / 2)
    bounds.bottom = Math.max(bounds.bottom, node.y + CARD_HEIGHT / 2)
  }
  return { nodes, bounds }
}

export function currentParentSet(branch: Pick<GenealogyBranch, 'parent_sets'> | undefined, id?: string): GenealogyParentSet | undefined {
  return branch?.parent_sets.find(set => set.id === id) ?? branch?.parent_sets.find(set => set.primary) ?? branch?.parent_sets[0]
}

function relativesFor(branch: Pick<GenealogyBranch, 'parent_sets' | 'children'> | undefined, direction: TreeDirection, parentSet?: string): GenealogyLink[] {
  if (!branch) return []
  const candidates = direction === 'ancestors' ? [...(currentParentSet(branch, parentSet)?.parents ?? [])] : branch.children
  if (direction === 'ancestors') candidates.sort((a, b) => (a.role ? roleOrder[a.role] : 2) - (b.role ? roleOrder[b.role] : 2))
  const unique = new Map<string, GenealogyLink>()
  for (const link of candidates) if (!unique.has(link.person.id)) unique.set(link.person.id, link)
  return [...unique.values()]
}

function pathContains(node: GenealogyNode, id: string): boolean {
  for (let entry: GenealogyNode | undefined = node; entry; entry = entry.parent) if (entry.person.id === id) return true
  return false
}

export function hasExpandableBranch(node: GenealogyNode, direction: BranchDirection, branch?: GenealogyBranch,
  preview?: GenealogyParentSet[], parentSet?: string): boolean {
  if (direction !== 'lateral' && node.relatives.some(relative => relative.branchDirection === direction)) return true
  const links = direction === 'lateral' ? lateralLinks(branch) : relativesFor(
    branch ?? (preview ? { parent_sets: preview, children: [] } : undefined), direction, parentSet)
  return links.some(link => !pathContains(node, link.person.id) && (direction !== 'lateral' || (
    (node.parent || !['marriage', 'former_spouse', 'co_parent'].includes(link.type) &&
      !branch?.partners.some(partner => partner.relationship_id === link.relationship_id)) &&
    !node.parent?.relatives.some(relative => relative.person.id === link.person.id && relative.y === node.y)
  )))
}

export function layoutGenealogyTree(
  root: GenealogyPerson,
  direction: TreeDirection,
  branches: ReadonlyMap<string, GenealogyBranch>,
  expanded: (key: string) => boolean,
  parentSetChoices: ReadonlyMap<string, string>,
) {
  const first: GenealogyNode = { key: root.id, person: root, x: 0, y: 0, depth: 0, relatives: [] }
  const nodes = [first]
  const ordinals = direction === 'ancestors' ? -1 : 1
  // Different occurrences use path keys, so pedigree collapse stays visible without reopening cycles.
  for (let index = 0; index < nodes.length; index += 1) {
    const current = nodes[index]
    if (!expanded(current.key)) continue
    const branch = branches.get(current.person.id)
    const preview = direction === 'ancestors' && !branch && current.parent
      ? branches.get(current.parent.person.id)?.ancestor_preview?.[current.person.id] : undefined
    const links = relativesFor(branch ?? (preview ? { parent_sets: preview, children: [] } : undefined), direction, parentSetChoices.get(current.key))
    for (const link of links) {
      if (pathContains(current, link.person.id)) continue
      const depth = current.depth + 1
      const relative: GenealogyNode = {
        key: `${current.key}/${link.person.id}`, person: branches.get(link.person.id)?.person ?? link.person,
        via: link, x: 0, y: depth * ordinals * (CARD_HEIGHT + GENERATION_GAP), depth, parent: current, relatives: [],
      }
      current.relatives.push(relative)
      nodes.push(relative)
    }
  }

  // Place disjoint subtrees within adjacent column spans, then align a child to its parents' span.
  const breadth = new Map<GenealogyNode, number>()
  const pitch = CARD_WIDTH + COLUMN_GAP
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index]
    const offspring = node.relatives.reduce((width, next) => width + (breadth.get(next) ?? 0), 0)
    const sole = node.relatives.length === 1 ? node.relatives[0].via?.role : undefined
    breadth.set(node, Math.max(pitch, offspring + (direction === 'ancestors' && sole ? pitch : 0)))
  }
  const positions = new Map<GenealogyNode, number>([[first, 0]])
  for (const node of nodes) {
    const left = positions.get(node) ?? 0
    const width = breadth.get(node) ?? pitch
    node.x = left + width / 2
    let nextLeft = left + (direction === 'ancestors' && node.relatives.length === 1 && node.relatives[0].via?.role === 'father' ? pitch : 0)
    for (const relative of node.relatives) {
      positions.set(relative, nextLeft)
      nextLeft += breadth.get(relative) ?? pitch
    }
  }

  const rootX = first.x
  const bounds: TreeBounds = { left: -CARD_WIDTH / 2, right: CARD_WIDTH / 2, top: -CARD_HEIGHT / 2, bottom: CARD_HEIGHT / 2 }
  for (const node of nodes) {
    node.x -= rootX
    bounds.left = Math.min(bounds.left, node.x - CARD_WIDTH / 2)
    bounds.right = Math.max(bounds.right, node.x + CARD_WIDTH / 2)
    bounds.top = Math.min(bounds.top, node.y - CARD_HEIGHT / 2)
    bounds.bottom = Math.max(bounds.bottom, node.y + CARD_HEIGHT / 2)
  }
  return { nodes, bounds }
}
