import { getAuthClient } from './authClient'
import type { Point } from '../types/domain'
import type { GeoJSON } from 'geojson'
import type { HistoricalDate } from '../utils/historicalDate'
import type { HistoricalBirthStatus } from '../utils/historicalBirth'

/**
 * Etapas Segmentar, Lapidar e Contextualizar (docs/human/product/etapas-e-niveis-de-contribuicao.md).
 * O servidor decide nível, alvo, versão e peso; a interface só espelha as regras.
 */

export type StageId = 'segmentar' | 'lapidar' | 'contextualizar'
export type StageLevel = 'videira' | 'cacho' | 'vinho' | 'admin'

export const STAGES: { id: StageId; label: string; question: string }[] = [
  { id: 'segmentar', label: 'Segmentar', question: 'Onde começa e termina cada parte?' },
  { id: 'lapidar', label: 'Lapidar', question: 'Que caracteres a pessoa escreveu aqui?' },
  { id: 'contextualizar', label: 'Contextualizar', question: 'Quem aparece, o que aconteceu, quando e onde?' },
]

export const LEVEL_NAMES: Record<StageLevel, string> = { videira: 'Videira', cacho: 'Cacho', vinho: 'Vinho', admin: 'Administração' }

/** Mensagem e ação principal ao entrar em cada aba, por nível (tabela da Parte II). */
export const STAGE_GUIDE: Record<StageId, Record<'videira' | 'cacho' | 'vinho', { message: string; actions: string[] }>> = {
  segmentar: {
    videira: { message: 'Contorne este batismo. Depois confira se alguma linha ou palavra ficou de fora.', actions: ['Conferir área'] },
    cacho: { message: 'Que parte do documento é esta? Confira o contorno e indique a qual registro pertence.', actions: ['Classificar trecho'] },
    vinho: { message: 'Confira o limite do assento e examine a outra face quando houver continuação.', actions: ['Revisar composição'] },
  },
  lapidar: {
    videira: { message: 'Que palavra você consegue ler? Clique nela e escreva como aparece no papel.', actions: ['Confirmar palavra'] },
    cacho: { message: 'Leia a linha até o fim e confira a sua escrita com a imagem.', actions: ['Confirmar linha'] },
    vinho: { message: 'Compare as leituras com o manuscrito e confira também a pontuação.', actions: ['Comparar leituras', 'Fixar gabarito'] },
  },
  contextualizar: {
    videira: { message: 'Selecione o nome no texto. Depois marque as datas e onde ocorreu o evento.', actions: ['Marcar trecho'] },
    cacho: { message: 'A quem se refere esta informação? Selecione a passagem que estabelece o vínculo.', actions: ['Vincular informação'] },
    vinho: { message: 'Que evidência sustenta esta interpretação? Registre também as alternativas.', actions: ['Registrar hipótese'] },
  },
}

export const guideLevel = (level: StageLevel): 'videira' | 'cacho' | 'vinho' => level === 'admin' ? 'vinho' : level

/** Erro da API; num conflito de versão traz o estado atual do servidor. */
export class StageError<T = unknown> extends Error {
  status: number
  current?: T
  constructor(message: string, status: number, current?: T) {
    super(message)
    this.status = status
    this.current = current
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const session = (await (await getAuthClient()).auth.getSession()).data.session
  if (!session) throw new StageError('Entre na sua conta para continuar.', 401)
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      ...init,
      headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${session.access_token}`, ...init?.headers },
    })
  } catch {
    throw new StageError('Sem conexão com o servidor. Sua proposta continua na tela: tente de novo.', 0)
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { detail?: unknown; current?: unknown }
    const detail = typeof body.detail === 'string' ? body.detail
      : Array.isArray(body.detail) ? String((body.detail[0] as { msg?: string })?.msg ?? '') : ''
    throw new StageError(detail || `Erro ${response.status}`, response.status, body.current)
  }
  return response.json() as Promise<T>
}

const post = <T>(path: string, body: unknown) => call<T>(path, { method: 'POST', body: JSON.stringify(body) })

export const toPoints = (value: unknown): Point[] => Array.isArray(value)
  ? value.map(point => Array.isArray(point) ? { x: Number(point[0]), y: Number(point[1]) } : { x: Number((point as Point).x), y: Number((point as Point).y) })
  : []

// ---------------------------------------------------------------------------
// Lapidar
// ---------------------------------------------------------------------------

export interface LineVersion { id: string; text: string; source?: string | null; author_level?: string | null; justification?: string | null; created_at?: string | null }
export interface ReadingToken { index: number; text: string; target: string; word_id: string | null; polygon: unknown; validated: boolean; mine: 'confirmed' | 'doubt' | null; doubt: boolean; weight?: number }
export interface Suggestion { id: string; target: string; token_index: number | null; text: string; note: string | null; level: string | null; author: string | null; at: string | null; mine: boolean; current_version: boolean }
export interface LapidarLine {
  id: string; page_id: string; page_number: number | null; region_id: string; region_type: string
  polygon: unknown; baseline?: unknown; reading_order: number
  version: LineVersion | null; ai_text: string | null
  status: 'validated' | 'doubt' | 'empty' | 'pending'; validated: boolean; doubt: boolean
  mine: 'confirmed' | 'doubt' | null; aligned: boolean; alignment_pending: boolean
  tokens: ReadingToken[]; suggestions: Suggestion[]
  gabarito: { transcription_id: string; level: string | null; author: string | null; at: string | null } | null
  weight?: number
}
export interface StagePage { id: string; number: number | null; image_url: string | null; width: number | null; height: number | null }
export interface RecordComponent { id: string; region_type: string; page_id: string; page_number: number | null; lines: number; without_writing: boolean; polygon?: unknown }
export interface LapidarRecord {
  record: { id: string; label: string | null; record_type: string | null; composition_verified: boolean }
  document: { id: string; title: string | null }
  pages: StagePage[]; components: RecordComponent[]; lines: LapidarLine[]
  summary: { total: number; with_text: number; validated: number; first_pending: string | null; ready_for_context: boolean; main_text_without_lines: string[] }
  me: { level: StageLevel; can: Record<'lapidar.word' | 'lapidar.suggest' | 'lapidar.line' | 'lapidar.gabarito' | 'order', boolean>; needs_justification: boolean }
}
export interface BookRecord { id: string; record_type: string | null; label: string | null; pages: number[]; first_page_id: string | null; lines: number; validated: number; ready: boolean; context_done: boolean; has_main_text: boolean }
export interface LineResult { message: string; notice?: string | null; line: LapidarLine }
export interface LineHistory {
  line_id: string; ai_text: string | null
  versions: { id: string; text: string; source: string | null; current: boolean; validated: boolean; author: string | null; author_level: string | null; justification: string | null; created_at: string | null; gabarito: { author: string | null; at: string | null } | null; weight?: number }[]
  events: { event: string; decision: string | null; text: string | null; target: string | null; level: string | null; author: string | null; justification: string | null; note: string | null; at: string | null; transcription_id: string | null }[]
  suggestions: LineHistory['events']
}
export interface DiffSegment { op: 'equal' | 'replace' | 'insert' | 'delete'; a: string; b: string }

export const getLapidarRecord = (recordId: string) => call<LapidarRecord>(`/lapidar/records/${recordId}`)
export const listBookRecords = (documentId: string, includeContext = false) =>
  call<BookRecord[]>(`/lapidar/documents/${documentId}/records?include_context=${includeContext}`)
export const decideWord = (lineId: string, body: { base_transcription_id: string | null; token_index: number; text: string; decision: 'confirmed' | 'doubt' }) =>
  post<LineResult>(`/lapidar/lines/${lineId}/word`, body)
export const suggestReading = (lineId: string, body: { base_transcription_id: string | null; token_index: number | null; text: string; note?: string }) =>
  post<LineResult>(`/lapidar/lines/${lineId}/suggestion`, body)
export const decideLine = (lineId: string, body: { base_transcription_id: string | null; text?: string; justification?: string; decision: 'confirmed' | 'doubt'; gabarito?: boolean; note?: string }) =>
  post<LineResult>(`/lapidar/lines/${lineId}/line`, body)
export type QueuedLineDecision = Parameters<typeof decideLine>[1] & { line_id: string }
export const decideLines = (batch: QueuedLineDecision[]) =>
  post<{ saved: { id: string; notice?: string | null }[]; failed: { id: string; message: string }[] }>('/lapidar/lines/batch', batch)
export const getLineHistory = (lineId: string) => call<LineHistory>(`/lapidar/lines/${lineId}/history`)
export const compareReadings = (a: string, b: string) => post<{ segments: DiffSegment[] }>('/lapidar/compare', { a, b })

// ---------------------------------------------------------------------------
// Contextualizar
// ---------------------------------------------------------------------------

export type ContextValueKind = 'age' | 'civil_status' | 'assertion' | 'occupation' | 'place' | 'person'
export interface ContextValueInput {
  age_years?: number
  civil_status?: string
  assertion_value?: 'yes' | 'no'
  occupation_id?: string
  place_id?: string
  person_id?: string
  new_person_name?: string
}
export type ContextCategory = 'name' | 'date' | 'place' | 'attribute' | 'event'
export type FieldAvailability = 'not_stated' | 'unreviewed'
export type ContextKinship = 'parent_of' | 'child_of' | 'grandparent_of' | 'grandchild_of' | 'sibling_of' | 'spouse_of' | 'godparent_of' | 'uncle_of' | 'maternal_uncle_of' | 'paternal_uncle_of' | 'cousin_of' | 'family_member_of'
export interface ContextField { name: string; label: string; group: string; group_label: string; level: 'videira' | 'cacho' | 'vinho'; value_kind?: ContextValueKind; category: ContextCategory; person_attribute: boolean }
export interface Mention {
  legacy?: boolean
  normalized_value?: { kind: ContextValueKind; value: number | string; label: string | null } | null
  normalization_pending?: boolean
  documented_sex?: string | null; primary?: boolean; occurrence?: 'primary' | 'repeat' | null; area_type?: string | null
  source_inconsistency?: boolean
  subjects?: string[]; kinship?: ContextKinship | null
  historical_birth_status?: HistoricalBirthStatus | null
  related_mention_id?: string | null; normalized_date?: string | null; approximate_time?: string | null
  date_detail?: HistoricalDate | null
  id: string; field_name: string; label: string; line_id: string | null; token_start: number | null; token_end: number | null
  /** Trecho por linha (um segmento quando cabe numa linha só). */
  segments?: MentionSegment[]
  text: string | null; place_source: 'text' | 'book_metadata' | 'inferred' | 'legacy'; note: string | null; transcription_id: string | null
  author: string | null; author_level: string | null; mine_author: boolean; mine: 'confirmed' | 'doubt' | null
  status: 'validated' | 'pending' | 'recheck'; stale_reason: string | null; at: string | null; weight?: number
}
export interface MentionSegment { line_id: string; token_start: number; token_end: number; transcription_id?: string }
export interface Hypothesis {
  id: string; statement: string; subject: string | null; relation: string | null; alternatives: string[]
  evidence_mentions: string[]; evidence_note: string | null; place: string | null; period: string | null; approximate: boolean
  author: string | null; author_level: string | null; at: string | null; mine: boolean
  status: 'open' | 'supported' | 'contested' | 'withdrawn'
  reviews: { status: string; note: string | null; author: string | null; level: string | null; at: string | null }[]
}
export interface ContextRecord {
  record: LapidarRecord['record']; document: LapidarRecord['document']; pages: StagePage[]
  lines: { id: string; region_id: string; page_id: string; page_number: number | null; region_type: string; polygon: unknown; validated: boolean; version: LineVersion | null; tokens: { index: number; text: string; polygon: unknown }[] }[]
  /** Áreas com texto do registro, na ordem de leitura. */
  areas: { id: string; region_type: string; page_number: number | null }[]
  /** Cacho em diante: organizar a ordem das áreas e das linhas. */
  can_order: boolean
  ready: boolean
  pending: { id: string; page_number: number | null; region_type: string; reason: string }[]
  main_text_without_lines: string[]
  mentions: Mention[]; hypotheses: Hypothesis[]; fields: ContextField[]; allowed_fields: string[]
  availability?: Record<string, FieldAvailability>
  can_hypothesis: boolean; book_place: string | null
  book_parish_id?: string | null
  book_civil_place_id?: string | null; book_civil_name?: string | null
  persons: { name: string; role: string | null; person_id: string | null }[]
  content: Record<string, unknown> & {
    event_date?: string | null; event_date_detail?: HistoricalDate | null
    birth_date_detail?: HistoricalDate | null; burial_date_detail?: HistoricalDate | null
  }
  level: StageLevel
}
export interface ContextResult { message: string; context: ContextRecord }

export const getContext = (recordId: string) => call<ContextRecord>(`/contextualizar/records/${recordId}`)
export interface CemeteryDetails {
  locality_id?: string
  official_name?: string
  successor_id?: string
  status: 'active' | 'extinct' | 'unknown'
  opened_year?: number
  closed_year?: number
  area_m2?: number
  perimeter?: [number, number][]
}
export interface Cemetery {
  id: string
  name: string
  parent_id: string
  parish_name?: string
  locality_name?: string
  notes?: string
  cemetery_details: CemeteryDetails
  geojson?: GeoJSON | null
}
export const listCemeteries = () => call<Cemetery[]>('/places/cemeteries')
export const getCemeteryParishForPlace = (id: string) => call<{parish: {id: string; name: string} | null; parishes: {id: string; name: string}[]; civil_place_id: string | null}>(`/places/cemeteries/parish-for-place/${id}`)
export const saveCemetery = (value: CemeteryDetails & {locality_id: string; parish_id: string; notes?: string; geojson?: GeoJSON}, id?: string) =>
  call<Cemetery>(id ? `/places/cemeteries/${id}` : '/places/cemeteries', {
    method: id ? 'PUT' : 'POST', body: JSON.stringify(value),
  })
export const getCemeteryBurials = (id: string) =>
  call<{record_id: string; name: string; person_id: string | null; date_detail?: HistoricalDate}[]>(`/places/cemeteries/${id}/burials`)
export const searchContextOccupations = (query: string) =>
  call<{ id: string; name: string }[]>(`/contextualizar/occupations?q=${encodeURIComponent(query)}`)
export const createContextOccupation = (name: string, description?: string) =>
  post<{ id: string; name: string }>('/contextualizar/occupations', { name, description })
export const normalizeContextMentions = (recordId: string) =>
  post<{ saved: number; message: string; context: ContextRecord }>(`/contextualizar/records/${recordId}/normalize`, {})
export const saveMentionBatch = (recordId: string, mentions: Parameters<typeof addMention>[1][]) =>
  post<{ saved: number; error: string | null; context: ContextRecord }>(`/contextualizar/records/${recordId}/mentions/batch`, { mentions })
export const addMention = (recordId: string, body: { field_name: string; line_id?: string; transcription_id?: string; token_start?: number; token_end?: number; segments?: MentionSegment[]; tokenization?: 'context'; allow_gaps?: boolean; place_source: 'text' | 'book_metadata' | 'inferred'; note?: string; occurrence?: 'primary' | 'repeat'; related_mention_id?: string; normalized_date?: string; approximate_time?: string; date_detail?: HistoricalDate; documented_sex?: "masculino" | "feminino" | "não informado"; historical_birth_status?: HistoricalBirthStatus; normalized_value?: ContextValueInput; source_inconsistency?: boolean; subjects?: string[]; kinship?: ContextKinship; availability?: FieldAvailability }) =>
  post<ContextResult>(`/contextualizar/records/${recordId}/mentions`, body)
export const saveContextOrder = (recordId: string, body: { areas: string[]; lines: Record<string, string[]> }) =>
  post<ContextResult>(`/contextualizar/records/${recordId}/order`, body)
export const saveLapidarOrder = (recordId: string, body: { areas: string[]; lines: Record<string, string[]>; expected_lines?: Record<string, string[]> }) =>
  post<{ message: string }>(`/contextualizar/records/${recordId}/order?compact=true`, body)
export const decideMention = (mentionId: string, decision: 'confirmed' | 'doubt') => post<ContextResult>(`/contextualizar/mentions/${mentionId}/decision`, { decision })
export const removeMention = (mentionId: string) => call<ContextResult>(`/contextualizar/mentions/${mentionId}`, { method: 'DELETE' })
export const addHypothesis = (recordId: string, body: { statement: string; subject?: string; relation?: string; alternatives: string[]; evidence_mentions: string[]; evidence_note: string; place?: string; period?: string; approximate: boolean }) =>
  post<ContextResult>(`/contextualizar/records/${recordId}/hypotheses`, body)
export const reviewHypothesis = (recordId: string, hypothesisId: string, status: 'supported' | 'contested' | 'withdrawn', note?: string) =>
  post<ContextResult>(`/contextualizar/records/${recordId}/hypotheses/${hypothesisId}/review`, { status, note })

// ---------------------------------------------------------------------------
// Segmentar: classificação, associação e composição
// ---------------------------------------------------------------------------

export interface LabelState { value: string | null; validated: boolean; mine: boolean; weight?: number
  /** Alguém já decidiu o valor atual (inclusive «não pertence a um registro»). */
  decided?: boolean }
export interface SegmentarPage {
  page: { id: string; document_id: string; number: number | null }
  level: StageLevel
  can: Record<'segment.classify' | 'segment.associate' | 'segment.composition', boolean>
  regions: { id: string; region_type: string | null; record_id: string | null; continues_region_id: string | null; parent_id: string | null; labels: Record<'classification' | 'association' | 'continuation', LabelState>
    /** Peso de quem disse que a área é ou não é um registro paroquial. */
    record_check: { record: number; not_record: number } | null }[]
  /** Registros do livro; `pages` = páginas (ordem digital) onde já têm partes. */
  records: { id: string; record_type: string | null; is_verified: boolean; label: string | null; pages?: number[] }[]
  /** Tipo de um novo registro paroquial, dos metadados do livro (baptism, marriage, death). */
  book_record_type?: string | null
  composition: Record<string, { verified: boolean; issues: string[]; components: number }>
}
export const getSegmentarPage = (pageId: string) => call<SegmentarPage>(`/segmentar/pages/${pageId}`)
export const setRegionLabel = (regionId: string, body: { kind: 'classification' | 'association' | 'continuation'; value: string | null; expected: string | null; status?: 'confirmed' | 'uncertain' }) =>
  call<SegmentarPage>(`/segmentar/regions/${regionId}/label`, { method: 'PUT', body: JSON.stringify(body) })
export interface PageLabelResult { region_id: string; kind: 'classification' | 'association' | 'continuation'; ok: boolean; status: number; value?: string | null; detail?: string }
/** Todas as escolhas de função, registro e continuidade de uma página num pedido só. `new:<marca>` cria um registro novo. */
export const setRegionLabels = (pageId: string, labels: { region_id: string; kind: 'classification' | 'association' | 'continuation'; value: string | null; expected: string | null; status?: 'confirmed' | 'uncertain' }[]) =>
  call<{ results: PageLabelResult[] }>(`/segmentar/pages/${pageId}/labels`, { method: 'PUT', body: JSON.stringify({ labels }) })
export const reviewComposition = (recordId: string, decision: 'confirmed' | 'doubt', note?: string) =>
  post<{ record_id: string; verified: boolean; issues: string[] }>(`/segmentar/records/${recordId}/composition`, { decision, note })

// ---------------------------------------------------------------------------
// Créditos (Vila como recompensa)
// ---------------------------------------------------------------------------

export interface CreditRole { role: string; label: string; stage: string; count?: number }
export interface RecordCredits {
  record: { id: string; record_type: string | null; label: string | null; persons: { name: string; role: string | null; person_id: string | null }[]; village_place_id: string | null }
  contributors: { user_id: string; name: string; level: StageLevel | null; roles: CreditRole[]; highlight: boolean; highlight_reason: string | null }[]
}
export const getRecordCredits = (recordId: string) => call<RecordCredits>(`/credits/records/${recordId}`)
export const getMyCredits = () => call<{ records: (RecordCredits['record'] & { roles: CreditRole[] })[] }>('/credits/mine')

// ---------------------------------------------------------------------------
// Retomada: último lugar de cada etapa e rascunhos locais.
// ---------------------------------------------------------------------------

export interface StageResume { stage: StageId; documentId?: string; recordId?: string; pageId?: string; itemId?: string; label?: string; at: string }
const RESUME_KEY = 'htr-stage-resume'

export function rememberStage(entry: Omit<StageResume, 'at'>) {
  try {
    const all = JSON.parse(localStorage.getItem(RESUME_KEY) ?? '{}') as Record<string, StageResume>
    all[entry.stage] = { ...entry, at: new Date().toISOString() }
    localStorage.setItem(RESUME_KEY, JSON.stringify(all))
  } catch { /* armazenamento indisponível: a retomada é só conveniência */ }
}

export function stageResume(): Partial<Record<StageId, StageResume>> {
  try { return JSON.parse(localStorage.getItem(RESUME_KEY) ?? '{}') } catch { return {} }
}

const draftKey = (lineId: string) => `htr-lapidar-draft:${lineId}`
export function saveLineDraft(lineId: string, versionId: string | null, text: string) {
  try { localStorage.setItem(draftKey(lineId), JSON.stringify({ versionId, text })) } catch { /* sem armazenamento */ }
}
export function readLineDraft(lineId: string): { versionId: string | null; text: string } | null {
  try { return JSON.parse(localStorage.getItem(draftKey(lineId)) ?? 'null') } catch { return null }
}
export function clearLineDraft(lineId: string) {
  try { localStorage.removeItem(draftKey(lineId)) } catch { /* sem armazenamento */ }
}

export const stageHref = (stage: StageId, target: { recordId?: string | null; pageId?: string | null; itemId?: string | null }) => {
  if (stage === 'segmentar') return target.pageId ? `/segmentar/${target.pageId}${target.itemId ? `?annotation=${target.itemId}` : ''}` : '/etapas/segmentar'
  if (!target.recordId) return `/etapas/${stage}`
  return `/${stage}/${target.recordId}${target.itemId ? `?linha=${target.itemId}` : ''}`
}

export const openContextVillage = (recordId: string) =>
  post<{ place_id: string; person_id: string | null }>(`/contextualizar/records/${recordId}/village`, {})
