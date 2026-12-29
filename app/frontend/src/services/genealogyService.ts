import { personProfiles, requestApi } from './dataService'
import type { BirthEstimate, HistoricalDate } from '../utils/historicalDate'

export type ParentRole = 'mother' | 'father' | null
export type GenealogyMode = 'genealogical' | 'biological' | 'adoptive'
export type ParentNature = 'biological' | 'adopted' | 'step' | 'guardianship' | 'foster' | 'unknown'

export interface GenealogyPerson {
  id: string
  public_id?: string | null
  name?: string | null
  historical_name?: string | null
  standard_name?: string | null
  sex?: string | null
  deceased?: boolean
  birth_date?: string | null
  death_date?: string | null
  birth_date_detail?: HistoricalDate | null
  death_date_detail?: HistoricalDate | null
  birth_estimate?: BirthEstimate | null
  death_before?: string | null
  death_estimate?: { detail: HistoricalDate; assumed_age: number } | null
  thumbnail_url?: string | null
}

export interface GenealogyLink {
  person: GenealogyPerson
  role?: ParentRole
  type: string
  relationship_id: string
  category?: string
  label?: string | null
  focus_label?: string | null
  status?: string
  start_date?: string | null
  end_date?: string | null
  sources?: { record_id: string; mention_id?: string | null; original_text?: string | null; interpretation?: string | null }[]
}

export interface GenealogyParentSet {
  id: string
  label: string
  primary: boolean
  parents: GenealogyLink[]
}

export interface MarriageInference {
  before: string | null
  before_precision?: HistoricalDate['precision']
  parish: string | null
  source_record_id: string
  parent_ids: string[]
  partner?: GenealogyPerson | null
}

export interface GenealogyBranch {
  person: GenealogyPerson
  parent_sets: GenealogyParentSet[]
  ancestor_preview?: Record<string, GenealogyParentSet[]>
  children: GenealogyLink[]
  children_by_partner?: Record<string, string[]>
  partners: GenealogyLink[]
  co_parents?: GenealogyLink[]
  siblings?: GenealogyLink[] | null
  social: GenealogyLink[]
  birth_status: { kind: string; original_text: string | null; record_id: string; interpretation?: string | null; status?: string }[]
  inferred_parent_marriage: MarriageInference | null
  inferred_marriages?: MarriageInference[]
  migration_pending?: boolean
}

export interface GenealogyPath {
  kind: string
  label: string
  distance_a: number
  distance_b: number
  generational_difference?: number | null
  degree?: number | null
  common_ancestor_id: string | null
  source_record_id?: string | null
  path: string[]
  mode: GenealogyMode
}

export interface GenealogyComparison {
  primary: GenealogyPath | null
  alternatives: GenealogyPath[]
  total: number
  has_more?: boolean
  people: Record<string, GenealogyPerson>
}

export interface GenealogyRelationshipInput {
  person_id: string
  related_person_id: string
  category: 'parent_child' | 'couple' | 'social' | 'legal' | 'other'
  type: string
  parent_role?: ParentRole
  parent_set_id?: string
  parent_set_label?: string
  direction?: 'directed' | 'reciprocal'
  start_date?: string
  end_date?: string
  status?: 'documented' | 'confirmed' | 'inferred' | 'disputed'
  record_id: string
  original_text?: string
  notes?: string
}

export const genealogyService = {
  branch: (personId: string, lateral = false): Promise<GenealogyBranch> =>
    requestApi(`/genealogy/people/${encodeURIComponent(personId)}${lateral ? '?laterais=true' : ''}`),
  compare: (reference: string, target: string, mode: GenealogyMode, offset = 0): Promise<GenealogyComparison> => {
    const query = new URLSearchParams({ reference, target, mode, offset: String(offset), limit: '10' })
    return requestApi(`/genealogy/relationship?${query}`)
  },
  search: (name: string): Promise<GenealogyPerson[]> => personProfiles.search(name),
  link: (relationship: GenealogyRelationshipInput) => requestApi('/genealogy/relationships', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(relationship),
  }),
}

export const parentNatureLabels: Record<ParentNature, string> = {
  biological: 'Biológica', adopted: 'Adotiva', step: 'Padrasto ou madrasta', guardianship: 'Tutela',
  foster: 'Acolhimento', unknown: 'Natureza desconhecida',
}

export function genealogyLinkLabel(type: string) {
  const labels: Record<string, string> = {
    ...parentNatureLabels, marriage: 'Casamento', spouse: 'Cônjuge', partner: 'Parceiro ou parceira',
    partnership: 'União', former_spouse: 'Ex-cônjuge',
    godfather: 'Padrinho', godmother: 'Madrinha', godchild: 'Afilhado ou afilhada', witness: 'Testemunha',
    compadre: 'Compadre', comadre: 'Comadre', neighbor: 'Vizinho ou vizinha', friend: 'Amizade',
    employer: 'Empregador', employee: 'Empregado', master: 'Senhor', servant: 'Criado', guardian: 'Tutor ou tutora',
    responsible: 'Responsável', other: 'Outro vínculo',
  }
  return labels[type] ?? type.replaceAll('_', ' ')
}
