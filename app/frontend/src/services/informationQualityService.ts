import { requestApi } from './dataService'
import type { HistoricalDate } from '../utils/historicalDate'

export type QualityCategory = 'date' | 'name' | 'location' | 'event' | 'source' | 'attribute'
export type QualityBasis = 'documented' | 'inferred' | 'uncertain' | 'inconclusive'
export interface QualityLevel { level: number; title: string; description: string; example: string }
export type QualityRubrics = Record<QualityCategory, { label: string; purpose: string; levels: QualityLevel[] }>

interface QualitySource { id: string; title: string; record_label: string | null }
interface QualityEvidence {
  id: string; label: string; text: string; status: string; origin: string
  page_id: string | null; page_number: number | null
}
export interface QualityTarget {
  id: string; category: QualityCategory; label: string; value: string | null; evidence: QualityEvidence[]
  evidence_version: string; date_detail: HistoricalDate | null; suggested_level: number | null
  page_id: string | null
  assessment: { level: number | null; basis: QualityBasis; note: string; at: string; mine: boolean; stale: boolean; sources: QualitySource[] } | null
}
export interface RecordQuality {
  record: { id: string; label: string | null }; document: { id: string; title: string | null }
  ready: boolean; targets: QualityTarget[]; can_assess: boolean
}
interface AssessmentInput {
  level: number | null; basis: QualityBasis; note: string; source_record_ids: string[]; evidence_version: string
}

export const getQualityRubrics = (): Promise<QualityRubrics> => requestApi('/qualidade/criterios')
export const getRecordQuality = (id: string): Promise<RecordQuality> => requestApi(`/qualidade/registros/${id}`)
export const saveQualityAssessment = (recordId: string, targetId: string, input: AssessmentInput): Promise<RecordQuality> =>
  requestApi(`/qualidade/registros/${recordId}/avaliacoes/${targetId}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
