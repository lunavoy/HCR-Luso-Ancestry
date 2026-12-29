import type { Examination, ExaminationFields, MarkKind, MarkSeverity, PericiaHistoryEntry, PericiaMark, PericiaPageSummary } from '../types/pericia'
import { requestApi } from './dataService'

const root = '/pericia'
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export interface MarkInput { kind: MarkKind; severity: MarkSeverity; affects_text: boolean; polygon: [number, number][]; notes: string }

export const pericia = {
  document: (documentId: string): Promise<PericiaPageSummary[]> => requestApi(`${root}/documents/${documentId}`),
  page: (pageId: string): Promise<{ examination: Examination | null; marks: PericiaMark[] }> => requestApi(`${root}/pages/${pageId}`),
  save: (pageId: string, fields: ExaminationFields, expectedRevision?: number): Promise<Examination> =>
    requestApi(`${root}/pages/${pageId}`, json('PUT', { ...fields, expected_revision: expectedRevision ?? null })),
  validate: (pageId: string, expectedRevision: number): Promise<Examination> =>
    requestApi(`${root}/pages/${pageId}/validate`, json('POST', { expected_revision: expectedRevision })),
  createMark: (pageId: string, mark: MarkInput): Promise<PericiaMark> => requestApi(`${root}/pages/${pageId}/marks`, json('POST', mark)),
  updateMark: (markId: string, changes: Partial<MarkInput>): Promise<PericiaMark> => requestApi(`${root}/marks/${markId}`, json('PATCH', changes)),
  removeMark: (markId: string): Promise<void> => requestApi(`${root}/marks/${markId}`, { method: 'DELETE' }),
  history: (pageId: string): Promise<PericiaHistoryEntry[]> => requestApi(`${root}/pages/${pageId}/history`),
}
