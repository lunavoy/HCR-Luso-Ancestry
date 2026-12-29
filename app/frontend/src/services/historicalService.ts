import type { Polygon } from 'geojson'
import { requestApi } from './dataService'

export const historicalKinds = {
  family: 'Relação familiar', social: 'Relação social', residence: 'Residência',
  life_place: 'Pessoa e localidade', documentary: 'Ligação documental',
  historical_locality: 'Localidade histórica', historical_name: 'Topónimo histórico',
  parish_correspondence: 'Correspondência territorial', historical_perimeter: 'Perímetro histórico',
} as const

export const relationOptions = {
  family: { parent: 'Progenitor da pessoa do perfil', marriage: 'Cônjuge', former_spouse: 'Ex-cônjuge',
    sibling_of: 'Irmão ou irmã', grandparent_of: 'Neto ou neta da pessoa do perfil', cousin_of: 'Primo ou prima' },
  social: { godparent_of: 'Afilhado ou afilhada da pessoa do perfil', witness: 'Pessoa testemunhada',
    compadre: 'Compadre ou comadre', neighbor: 'Vizinho ou vizinha', employer: 'Pessoa empregada' },
  residence: { residence: 'Residência documentada' },
  life_place: { birth: 'Nascimento', relocation: 'Mudança de residência', marriage_place: 'Local de casamento',
    death: 'Falecimento', burial: 'Sepultamento', property: 'Propriedade' },
  documentary: { co_occurrence: 'Participação no mesmo evento documentado' },
}

export type HistoricalKind = keyof typeof historicalKinds
export type HistoricalRelationKind = keyof typeof relationOptions
export type HistoricalLink = {
  id: string; kind: HistoricalKind; relation_type: string | null; person_id: string | null;
  related_person_id: string | null; place_id: string | null; record_id: string | null;
  start_year: number | null; end_year: number | null; place_name: string | null;
  subject_name: string | null; related_person_name: string | null;
}

export interface HistoricalEvidence extends HistoricalLink {
  related_place_id: string | null; related_place_name: string | null; excerpt: string;
  source_reference: string | null; historical_name: string | null; geometry: Polygon | null;
  uncertainty: string | null; certainty: 'explicit' | 'inferred'; page_id: string | null;
  validation_status: 'pending' | 'approved' | 'rejected'; created_at: string; can_review: boolean; own: boolean;
  public_author: { id: string; name: string } | null;
  decision: { decision: string; justification: string; decided_at: string } | null;
}

export interface PatronCriteria {
  record_coverage: number; page_coverage: number; records: number; books: number; reviews: number;
  periods: number; accuracy: number; accuracy_sample: number; independent: boolean;
}

interface PatronFacts {
  records_validated: number; records_cataloged: number; pages_worked: number; pages_cataloged: number;
  books_completed: number; books_cataloged: number; reviews: number; accuracy: number | null; accuracy_sample: number;
  record_coverage: number; page_coverage: number; periods: string[];
  books?: { id: string; title: string; completed: boolean; pages_worked: number; pages_total: number }[];
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

export const historicalService = {
  evidence: (subject: 'person' | 'place', id: string, offset = 0): Promise<HistoricalEvidence[]> =>
    requestApi(`/historical/evidence?${subject}=${encodeURIComponent(id)}&offset=${offset}`),
  submit: (input: object) => requestApi('/historical/evidence', json('POST', input)),
  participants: (id: string): Promise<{ id: string; name: string }[]> => requestApi(`/historical/records/${id}/participants`),
  decide: (id: string, decision: 'approved' | 'rejected', justification: string) =>
    requestApi(`/historical/evidence/${id}/decision`, json('POST', { decision, justification })),
  criteria: (place: string): Promise<PatronCriteria | null> => requestApi(`/historical/parishes/${place}/criteria`),
  saveCriteria: (place: string, values: PatronCriteria): Promise<PatronCriteria> =>
    requestApi(`/historical/parishes/${place}/criteria`, json('PUT', values)),
  evaluate: (place: string, researcher: string, award: boolean): Promise<{ contributions: PatronFacts; qualifies: boolean }> =>
    requestApi(`/historical/parishes/${place}/researchers/${researcher}?award=${award}`, { method: 'POST' }),
}

export function historicalPeriod(value: HistoricalLink) {
  if (value.start_year && value.end_year && value.start_year !== value.end_year) return `${value.start_year}–${value.end_year}`
  return value.start_year ?? value.end_year
}

export function historicalLinkLabel(item: HistoricalLink, personId?: string) {
  const outgoing = item.person_id === personId
  const kind = item.kind as HistoricalRelationKind
  const type = item.relation_type ?? ''
  const options: Record<string, string> | undefined = relationOptions[kind]
  const reverse: Record<string, string> = {
    parent: 'Filho ou filha', grandparent_of: 'Avô ou avó', godparent_of: 'Padrinho ou madrinha',
    witness: 'Testemunha', employer: 'Empregador ou empregadora',
  }
  return (!outgoing && reverse[type]) || options?.[type]?.replace(' da pessoa do perfil', '') || historicalKinds[item.kind]
}
