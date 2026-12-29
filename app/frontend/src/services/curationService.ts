import { requestApi } from './dataService'
import type { Point } from '../types/domain'

/** Curadoria do treino (administração): pontos por alvo e decisão aprovar/devolver. */
export type CurationLayer = 'regions' | 'lines' | 'words'
export type CurationStatus = 'ready' | 'near' | 'below' | 'returned'
export interface CurationDecision { decision: 'approved' | 'returned'; note: string | null; at: string }

interface CurationBase {
  id: string
  polygon: Point[]
  geometry_weight: number
  status: CurationStatus
  curation: CurationDecision | null
  /** Versão vista (contorno + texto/leitura); a decisão vale só para ela. */
  version: string
}
export interface CurationRegion extends CurationBase {
  reading_order: number; region_type: string | null; record_id: string | null
  classification_weight: number; record_check: { record: number; not_record: number } | null
}
export interface CurationLine extends CurationBase {
  region_id: string; reading_order: number; text: string; transcription_id: string | null; source: string | null
  text_weight: number; text_validated: boolean; ready: boolean; reason: string | null; reason_label: string | null
}
export interface CurationWord extends CurationBase {
  line_id: string; index: number; text: string; aligned: boolean; reading_weight: number
}
export type CurationItem = CurationRegion | CurationLine | CurationWord

export interface CurationCounts { total: number; ready: number; near: number; below: number; returned: number; approved: number }
export interface CurationRules { threshold: number; near: number; lines: string; regions: string; words: string; near_text: string }

export interface CurationPage {
  page: { id: string; document_id: string; number: number | null; width: number | null; height: number | null; image_url: string | null }
  rules: CurationRules
  regions: CurationRegion[]; lines: CurationLine[]; words: CurationWord[]
  counts: Record<CurationLayer, CurationCounts>
}
export interface CurationBook {
  document_id: string
  rules: CurationRules
  totals: Record<CurationLayer, CurationCounts>
  pages: ({ id: string; number: number | null } & Record<CurationLayer, CurationCounts>)[]
}

export const getCurationBook = (documentId: string): Promise<CurationBook> => requestApi(`/curation/documents/${documentId}`)
export const getCurationPage = (pageId: string): Promise<CurationPage> => requestApi(`/curation/pages/${pageId}`)
export const decideCuration = (body: { page_id: string; target: CurationLayer; id: string; decision: 'approved' | 'returned' | 'clear'; version: string; note?: string }): Promise<CurationPage> =>
  requestApi('/curation/items', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export const LAYER_LABELS: Record<CurationLayer, string> = { lines: 'Linhas', regions: 'Áreas', words: 'Palavras' }
export const ITEM_LABELS: Record<CurationLayer, string> = { lines: 'Linha', regions: 'Área', words: 'Palavra' }
export const STATUS_LABELS: Record<CurationStatus, string> = { ready: 'pronta', near: 'perto', below: 'abaixo', returned: 'devolvida' }

/** As duas medidas de cada alvo: contorno e texto (linha), leitura (palavra) ou função (área). */
export function itemMeasures(layer: CurationLayer, item: CurationItem): { label: string; value: number }[] {
  const second = layer === 'lines' ? { label: 'Texto', value: (item as CurationLine).text_weight }
    : layer === 'words' ? { label: 'Leitura', value: (item as CurationWord).reading_weight }
      : { label: 'Função', value: (item as CurationRegion).classification_weight }
  return [{ label: 'Contorno', value: item.geometry_weight }, second]
}

export function findCurationItem(page: CurationPage, id: string | null | undefined): { layer: CurationLayer; item: CurationItem } | undefined {
  if (!id) return undefined
  for (const layer of ['regions', 'lines', 'words'] as const) {
    const item = (page[layer] as CurationItem[]).find(row => row.id === id)
    if (item) return { layer, item }
  }
  return undefined
}
