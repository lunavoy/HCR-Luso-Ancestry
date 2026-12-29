import type {
  Annotation, Collection, CreateCollectionInput, CreateDocumentInput, UpdateCollectionInput, Document, DocumentRecord, MapStats, Page,
  OrganizationHierarchy, PageWorkflowStage, PageWorkflowStatus, PersonDetail, PersonDirectoryEntry, PersonMapStats, PersonSummary, Place, PlaceNameVariant, PlaceRelationship, RecordDetail, Scribe, SegmentProgress,
  LexiconStats, LexiconSuggestion, DashboardStats, ScribeMapEntry, PredictionAction, WordContextLabel,
} from '../types/domain'
import type { Point } from '../types/domain'
import type { GeoJSON } from 'geojson'
import type { SegmentationStage } from '../types/segmentation'
import { getAuthClient } from './authClient'
import { cacheImage, hydratePages, sha256Hex } from './imageCache'

export interface Workspace {
  collections: Collection[]
  documents: Document[]
  pages: Page[]
}

export interface RegionType {
  code: string
  label_pt: string
  has_text?: boolean | null
  transcribe?: boolean | null
  relation?: string | null
  phase?: number
  active?: boolean
}

export interface BookSegmentProgress { total: number; segmented: number; running: number; waiting: number; mode: 'queue' | 'local' }

export interface DataService {
  saveDocumentMetadata(id: string, values: Record<string, unknown>): Promise<Document>
  createCollection(input: CreateCollectionInput): Promise<Collection>
  updateCollection(id: string, input: UpdateCollectionInput): Promise<Collection>
  deleteCollection(id: string): Promise<void>
  createDocument(input: CreateDocumentInput): Promise<Document>
  getDocumentMissingRequired(documentId: string): Promise<{ missing: string[] }>
  listPages(documentId: string): Promise<Page[]>
  getPage(pageId: string): Promise<Page>
  importLocalImages(documentId: string, files: LocalImportFile[]): Promise<Page[]>
  resolveImport(url: string): Promise<ImportPreview>
  getImportQuota(): Promise<ImportQuota>
  confirmImport(input: ConfirmImportInput): Promise<ConfirmImportResult>
  saveAnnotations(pageId: string, annotations: Annotation[], stage?: SegmentationStage): Promise<Annotation[]>
  listAnnotations(pageId: string, check?: (rows: Annotation[]) => void): Promise<Annotation[]>
  listDocumentRecords(documentId: string): Promise<DocumentRecord[]>
  updatePageWorkflowStatus(pageId: string, status: PageWorkflowStatus): Promise<{ status: PageWorkflowStatus; updated_by: string; updated_at: string }>
  getPageWorkflowHistory(pageId: string): Promise<{ previous_status: PageWorkflowStatus | null; new_status: PageWorkflowStatus; changed_by: string; changed_at: string }[]>
  getRecord(recordId: string): Promise<RecordDetail>
  saveRecordContent(recordId: string, fields: Record<string, unknown>, markVerified?: boolean): Promise<unknown>
}

const errorMessage = async (response: Response) => {
  const raw = await response.text()
  try {
    const parsed = JSON.parse(raw) as { detail?: unknown; error?: unknown }
    const detail = parsed.detail ?? parsed.error
    if (typeof detail === 'string') return detail
    if (detail) return JSON.stringify(detail)
  } catch {
    // resposta não JSON
  }
  return raw || `Erro ${response.status} na API`
}

const annotationVersions = new Map<string,string>()
const annotationRequests = new Map<string,number>()
import { recordTables } from './tableTrace'
const rawApi = async (path: string, init?: RequestInit, check?: (rows: any) => void): Promise<any> => {
  const page = window.location.pathname
  const client = await getAuthClient()
  const { data: { session } } = await client.auth.getSession()
  if (!session) throw new Error('Entre na sua conta para continuar.')
  const headers = new Headers(init?.headers)
  headers.set('Authorization', `Bearer ${session.access_token}`)
  const versionKey = `${session.user.id}:${path}`
  const isAnnotations = /^\/pages\/[^/]+\/annotations$/.test(path)
  const requestVersion = (annotationRequests.get(versionKey) ?? 0) + 1
  if (isAnnotations) annotationRequests.set(versionKey, requestVersion)
  if (isAnnotations && init?.method === 'PUT' && annotationVersions.has(versionKey)) headers.set('If-Match',annotationVersions.get(versionKey)!)
  let response: Response
  try {
    response = await fetch(`/api${path}`, { ...init, headers })
    recordTables(page, response.headers.get('X-Workspace-Tables'))
  } catch {
    throw new Error('Não foi possível contactar a API. Verifique se os servidores estão em execução.')
  }
  if (!response.ok) {
    const error = new Error(await errorMessage(response)) as Error & { status?: number }
    error.status = response.status
    throw error
  }
  const payload = response.status === 204 ? undefined : await response.json()
  check?.(payload)
  if (isAnnotations && annotationRequests.get(versionKey) === requestVersion && response.headers.get('ETag')) annotationVersions.set(versionKey,response.headers.get('ETag')!)
  return payload
}

// Concurrent identical GETs (two panels mounting together, StrictMode, a
// refresh while the first load is still running) share one network request.
// Any write clears the table so a read issued after it is always fresh, and
// each caller gets its own copy so nobody mutates another caller's result.
const inflightReads = new Map<string, Promise<unknown>>()
const api = (path: string, init?: RequestInit): Promise<any> => {
  const method = (init?.method ?? 'GET').toUpperCase()
  if (method !== 'GET') { inflightReads.clear(); return rawApi(path, init) }
  if (init?.signal || init?.headers || init?.body) return rawApi(path, init)
  let shared = inflightReads.get(path)
  if (!shared) {
    shared = rawApi(path, init)
    inflightReads.set(path, shared)
    const settle = () => { if (inflightReads.get(path) === shared) inflightReads.delete(path) }
    shared.then(settle, settle)
  }
  return shared.then(value => value === undefined ? value : structuredClone(value))
}

export { api as requestApi }

export type WorkspaceLevel = 'videira' | 'cacho' | 'vinho'

export interface WorkspaceAccount {
  /** USR-02: conta desativada não inicia sessão. */
  active: boolean
  id: string
  email: string | null
  displayName: string | null
  role: 'admin' | 'contributor'
  level: WorkspaceLevel
  changeCount: number
  contributionsPaused: boolean
}

export function listWorkspaceAccounts(page: number, query: string): Promise<{ users: WorkspaceAccount[]; hasNext: boolean }> {
  return api(`/admin/users?page=${page}&q=${encodeURIComponent(query)}`)
}

export interface TrainingInterest {
  email: string
  name: string
  experience: string
  submitted_at: string
}

export interface WorkspaceInvite {
  id: string
  email: string
  createdAt: string
  expiresAt: string
  usedAt: string | null
  status: 'pending' | 'used' | 'revoked' | 'expired'
}

/** USR-01: o código e o link só existem nesta resposta. */
export function createInvite(email: string, days = 14): Promise<WorkspaceInvite & { code: string; link: string }> {
  return api('/admin/invites', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, days }) })
}
export function listInvites(): Promise<WorkspaceInvite[]> {
  return api('/admin/invites')
}
export function revokeInvite(id: string): Promise<WorkspaceInvite> {
  return api(`/admin/invites/${encodeURIComponent(id)}/revoke`, { method: 'POST' })
}
export function setAccountActive(id: string, active: boolean): Promise<WorkspaceAccount> {
  return api(`/admin/users/${encodeURIComponent(id)}/active`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ active }),
  })
}

export function listTrainingInterest(page: number): Promise<{ entries: TrainingInterest[]; hasNext: boolean }> {
  return api(`/admin/training-interest?page=${page}`)
}

export function setWorkspaceLevel(id: string, level: WorkspaceLevel): Promise<WorkspaceAccount> {
  return api(`/admin/users/${encodeURIComponent(id)}/level`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ level }),
  })
}

export interface WorkspaceChange {
  id: number
  page_id: string
  created_at: string
  changes: { id: string; before: unknown; after: unknown }[]
}

export interface AdminLineReview {
  change_id: number
  line_id: string
  submitted_text: string
  reviewed_text: string
  reviewed_at: string
}

export interface WorkspaceHistory {
  entries: WorkspaceChange[]
  reviews: AdminLineReview[]
  quality: { reviewed: number; accepted: number } | null
  hasNext: boolean
}

export interface TrainingReservation {
  id: string; document_id: string; document_title: string; reserved_by?: string
  reserved_at: string; expires_at: string; status: 'reserved' | 'released' | 'expired' | 'completed'
}
export interface TrainingPreview {
  reservation: TrainingReservation; line_count: number; page_count: number; warning?: string | null
  /** Linhas fora do conjunto e o motivo (texto, contorno, geometria com peso < 10, imagem). */
  pending?: { reason: string; label: string; lines: number }[]
  rule?: string
}
export interface TrainingRun {
  id: string; document_id?: string; model_version: string; dataset_sha256: string
  train_lines: number; validation_lines: number; test_lines: number; page_count: number
  status: 'running' | 'completed' | 'failed'; test_metrics?: Record<string, number> | null
  started_at: string; completed_at?: string | null; error?: string | null
}

export const getTrainingReservation = (): Promise<TrainingReservation | null> => api('/training/reservation')
export const reserveTrainingBook = (documentId: string): Promise<TrainingReservation> => api('/training/reservation', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ document_id: documentId }),
})
export const releaseTrainingReservation = (): Promise<{ released: boolean }> => api('/training/reservation/release', { method: 'POST' })
export const previewTrainingSet = (): Promise<TrainingPreview> => api('/training/preview')
export const getTrainingRuns = (): Promise<TrainingRun[]> => api('/training/runs')

/** STV-05/06: peso acumulado por linha (validada com 10) e o que eu já fiz nela. */
export interface LineReviewState {
  /** threshold, my_weight, weight e validated só vêm para a administração. */
  threshold?: number; my_weight?: number; my_level: 'videira' | 'cacho' | 'vinho' | 'admin'
  can_edit_text: boolean; needs_justification: boolean
  /** Etapas: confirmar a linha inteira é do Cacho em diante (a Videira confirma palavras em Lapidar). */
  can_confirm_line?: boolean
  lines: Record<string, { weight?: number; validated?: boolean; mine: 'confirmed' | 'doubt' | null; doubt: boolean }>
}
export const getLineReview = (pageId: string): Promise<LineReviewState> => api(`/pages/${pageId}/line-review`)

/** Taxa de acerto de Videira e Cacho, comparada com o que um Vinho validou. */
export interface Accuracy { rate: number | null; samples: number; status: 'building' | 'high' | 'ok' | 'low'; message: string; badge: boolean }
export const getMyAccuracy = (): Promise<Accuracy> => api('/accuracy/me')
export const listAccuracy = (): Promise<(Accuracy & { user_id: string; name: string })[]> => api('/accuracy')

/** Calibragem silenciosa: linhas com gabarito da administração; o gabarito nunca vem para cá. */
export interface CalibrationUnit {
  region_id: string; page_id: string; page_number: number | null; record_type: string | null
  lines: { id: string; polygon: number[][]; seed_text: string; done: boolean }[]
}
export interface CalibrationNext { unit: CalibrationUnit | null; progress: { lines_done: number; units_done: number; units_available: number } }
export type CalibrationErrorKinds = Record<'accent' | 'case' | 'other' | 'missing' | 'extra', number>
export interface CalibrationSummary {
  user_id: string; name: string; level: WorkspaceLevel; rate: number | null; lines: number; units_done: number
  correct_chars: number; error_chars: number; compared_chars: number; error_kinds: CalibrationErrorKinds
  status: 'building' | 'risk' | 'learning' | 'good' | 'promote'; recommended_level: WorkspaceLevel | null
}
export interface CalibrationOp { op: 'equal' | 'replace' | 'missing' | 'extra'; gold?: string; typed?: string; gold_code?: number; typed_code?: number; kind?: string }
export interface CalibrationAttempt {
  id: string; line_id: string; gold_text: string; seed_text: string | null; typed_text: string
  correct_chars: number; compared_chars: number; accuracy: number; ops: CalibrationOp[]; created_at: string
}
export const getNextCalibration = (): Promise<CalibrationNext> => rawApi('/calibration/next')
export const submitCalibration = (lineId: string, text: string): Promise<{ saved: boolean }> => api(`/calibration/lines/${lineId}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
})
export interface CalibrationOverview { gold_lines: number; units: number; record_units: number; pending_lines: number; people: CalibrationSummary[] }
/** Linha corrigida por Videira/Cacho/Vinho à espera da leitura da administração. */
export interface CalibrationPendingLine {
  line_id: string; page_id: string; page_number: number | null; document_title: string | null
  polygon: number[][]; current_text: string; ai_text: string
  readings: { user_id: string; name: string; level: WorkspaceLevel; kind: 'wrote' | 'confirmed' | 'doubt'; text: string | null; at: string | null }[]
}
export const listCalibrationPending = (): Promise<{ total: number; items: CalibrationPendingLine[] }> => rawApi('/calibration/pending')
export const reviewCalibrationLine = (lineId: string, text: string): Promise<{ saved: boolean }> => api(`/calibration/pending/${lineId}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
})
export const listCalibration = (): Promise<CalibrationOverview> => rawApi('/calibration')
export const getCalibrationDetail = (userId: string): Promise<CalibrationAttempt[]> => rawApi(`/calibration/users/${encodeURIComponent(userId)}`)

/** Fila de IA: o site enfileira, o PC com GPU (scripts/ai_worker.py) executa. */
export interface AiJob {
  id: string; kind: 'segment_page' | 'train'; page_id?: string | null; document_id?: string | null
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  stage?: string | null; percent?: number | null; detail?: string; error?: string | null
  result?: Record<string, unknown> | null; params?: Record<string, unknown>
  created_at: string; started_at?: string | null; finished_at?: string | null
}
export interface AiStatus {
  available: boolean; online: boolean; mode: 'queue' | 'local'
  workers: { id: string; device: string; last_seen_at: string }[]
  last_seen_at?: string | null; queued: number; running: Pick<AiJob, 'id' | 'kind' | 'detail' | 'percent' | 'page_id' | 'document_id'>[]
}
export const getAiStatus = (): Promise<AiStatus> => api('/ai/status')
export const listAiJobs = (documentId?: string): Promise<AiJob[]> => api(`/ai/jobs${documentId ? `?document_id=${encodeURIComponent(documentId)}` : ''}`)
export const cancelDocumentAiJobs = (documentId: string): Promise<{ cancelled: number }> => api(`/ai/documents/${documentId}/cancel`, { method: 'POST' })
export const queueTraining = (epochs: number, batchSize: number): Promise<AiJob> => api('/training/jobs', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ epochs, batch_size: batchSize }),
})
export const listTrainingJobs = (): Promise<AiJob[]> => api('/training/jobs')

export function listWorkspaceChanges(id: string, page: number): Promise<WorkspaceHistory> {
  return api(`/admin/users/${encodeURIComponent(id)}/changes?page=${page}`)
}

export function reviewWorkspaceLine(id: string, changeId: number, lineId: string, text: string): Promise<void> {
  return api(`/admin/users/${encodeURIComponent(id)}/changes/${changeId}/lines/${encodeURIComponent(lineId)}/review`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
  })
}

export function setWorkspaceContributionsPaused(id: string, paused: boolean): Promise<WorkspaceAccount> {
  return api(`/admin/users/${encodeURIComponent(id)}/contributions`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused }),
  })
}

const toPage = (row: Record<string, unknown>): Page => ({
  id: String(row.id), documentId: String(row.document_id),
  pageNumber: Number(row.digital_order ?? row.page_number ?? 0),
  originalFilename: String(row.original_filename ?? ''), imageUrl: String(row.image_url ?? ''),
  sha256: row.sha256 ? String(row.sha256) : undefined,
  sourceUrl: row.source_url ? String(row.source_url) : undefined,
  byteLocation: (row.byte_location as Page['byteLocation']) ?? undefined,
  width: Number(row.width_px ?? row.width ?? 0), height: Number(row.height_px ?? row.height ?? 0),
  fileSize: Number(row.file_size ?? 0), status: (row.status ?? 'imported') as Page['status'],
  rotation: Number(row.rotation ?? 0),
  importedAt: String(row.created_at ?? row.imported_at ?? new Date().toISOString()),
  workflowStatus: (row.workflow_status ?? 'pending') as Page['workflowStatus'],
  workflowUpdatedBy: row.workflow_updated_by ? String(row.workflow_updated_by) : null,
  workflowUpdatedAt: row.workflow_updated_at ? String(row.workflow_updated_at) : null,
})

const toDocument = (row: Record<string, unknown>): Document => {
  const meta = (row.metadata ?? {}) as Record<string, unknown>
  return {
  id: String(row.id), collectionId: String(row.collection_id), title: String(row.title),
  totalPages: Number(meta.total_pages) || undefined,
  recordType: (row.record_type ?? meta.record_type) as Document['recordType'],
  startYear: Number(row.start_year ?? meta.start_year), endYear: Number(row.end_year ?? meta.end_year),
  archivalReference: String(row.archival_reference ?? row.source_reference ?? ''),
  sourceUrl: String(row.source_url ?? ''), pageIds: (row.page_ids ?? []) as string[],
  unitCode: row.unit_code ? String(row.unit_code) : (meta.unit_code ? String(meta.unit_code) : undefined),
  bookNumber: meta.book_number ? String(meta.book_number) : undefined,
  conservationState: meta.conservation_state ? String(meta.conservation_state) : undefined,
  notes: meta.notes ? String(meta.notes) : undefined,
  holder: meta.holder ? String(meta.holder) : undefined,
  parish: String(meta.parish ?? ''), municipality: String(meta.municipality ?? ''), district: String(meta.district ?? ''),
  scribeId: row.scribe_id ? String(row.scribe_id) : null,
  scribes: Array.isArray(row.scribes) ? (row.scribes as Record<string, unknown>[]).map(s => ({
    id: String(s.id), name: String(s.name), is_primary: Boolean(s.is_primary),
  })) : undefined,
  status: (row.status ?? 'imported') as Document['status'],
  }
}

const toCollection = (row: Record<string, unknown>): Collection => ({
  id: String(row.id), title: String(row.title),
  subtitle: String(row.subtitle ?? ''), isPrivate: Boolean(row.is_private), titleLocked: Boolean(row.title_locked),
  recordType: (row.book_type ?? row.record_type ?? 'batismo') as Collection['recordType'],
  startYear: Number(String(row.start_date ?? row.start_year ?? '').slice(0, 4)),
  endYear: Number(String(row.end_date ?? row.end_year ?? '').slice(0, 4)),
  startDate: row.start_date ? String(row.start_date) : undefined,
  endDate: row.end_date ? String(row.end_date) : undefined,
  placeId: row.place_id ? String(row.place_id) : null,
  parish: String(row.parish ?? ''), municipality: String(row.municipality ?? ''),
  district: String(row.district ?? ''), notes: String(row.reuse_notes ?? row.notes ?? ''),
  sourceUrl: String(row.source_url ?? ''), documentIds: (row.document_ids ?? []) as string[],
  pageCount: Number(row.page_count ?? 0),
  updatedAt: String(row.updated_at ?? row.created_at ?? ''),
})

const toPoints = (value: unknown): Point[] | undefined => {
  if (!Array.isArray(value)) return undefined
  return value.map(point => {
    if (Array.isArray(point)) return { x: Number(point[0]), y: Number(point[1]) }
    const object = point as Record<string, unknown>
    return { x: Number(object.x), y: Number(object.y) }
  })
}

export const toAnnotation = (row: Record<string, unknown>): Annotation => ({
  id: String(row.id), pageId: String(row.page_id),
  parentId: row.parent_id ? String(row.parent_id) : undefined,
  type: row.type as Annotation['type'],
  polygon: toPoints(row.polygon) ?? [],
  baseline: toPoints(row.baseline),
  readingOrder: Number(row.reading_order ?? 0),
  predictedText: (row.predicted_text ?? undefined) as string | undefined,
  correctedText: (row.corrected_text ?? undefined) as string | undefined,
  confidence: row.confidence as number | undefined,
  status: row.status as Annotation['status'] ?? (row.is_verified ? 'verified' : row.corrected_text ? 'in_review' : 'pending'),
  originalPolygon: toPoints(row.original_polygon),
  originalBaseline: toPoints(row.original_baseline),
  regionType: row.region_type as string | undefined,
  suggestedType: row.suggested_type as string | undefined,
  lineType: row.line_type as string | undefined,
  recordType: row.record_type as string | undefined,
  recordLabel: row.record_label as string | undefined,
  displayLabel: row.display_label as string | undefined,
  completeness: row.completeness as string | undefined,
  entityType: row.entity_type ? String(row.entity_type) : undefined,
  contextLabel: row.context_label ? String(row.context_label) as WordContextLabel : null,
  isAmbiguous: Boolean(row.is_ambiguous),
  predictionAction: row.prediction_action ? String(row.prediction_action) as PredictionAction : null,
  origin: row.origin ? String(row.origin) : undefined,
  tokenKind: row.token_kind as string | undefined,
  legibility: row.legibility as string | undefined,
  normalizedText: row.normalized_text as string | undefined,
  recordId: row.record_id ? String(row.record_id) : undefined,
  memberLineIds: Array.isArray(row.member_line_ids) ? row.member_line_ids.map(String) : undefined,
  continuesRecordId: row.continues_record_id ? String(row.continues_record_id) : undefined,
  continuesRegionId: row.continues_region_id ? String(row.continues_region_id) : undefined,
  recordPages: Array.isArray(row.record_pages)
    ? (row.record_pages as Record<string, unknown>[]).map(page => ({
        pageId: String(page.page_id),
        pageNumber: page.page_number == null ? undefined : Number(page.page_number),
        filename: page.filename == null ? undefined : String(page.filename),
        regionId: page.region_id == null ? undefined : String(page.region_id),
        fragmentOrder: page.fragment_order == null ? undefined : Number(page.fragment_order),
        fragmentRole: page.fragment_role == null ? undefined : String(page.fragment_role),
      }))
    : undefined,
  fragmentOrder: row.fragment_order == null ? undefined : Number(row.fragment_order),
  fragmentRole: row.fragment_role == null ? undefined : String(row.fragment_role),
  scribeId: row.scribe_id ? String(row.scribe_id) : null,
  scribeRole: (row.scribe_role as string | null) ?? null,
})

export interface SegmentResult { page_id?: string, lines: number, regions: number, records?: number, words?: number, transcriptions?: number, ocr?: boolean, skipped?: number }

export interface ImportPreviewPage {
  file_id: string; filename: string; frame_label: string; page_number: number
  source_url: string; thumbnail_url: string
}
export interface ImportPreview {
  existing_pages?: number[]
  provider: 'digitarq' | 'archeevo'
  doc_id: string; url: string; reference_code: string
  segments: Record<string, string>
  title: string; description_level: string
  date_initial: string | null; date_final: string | null
  holder: string; parent_title: string; parent_reference: string
  has_images: boolean; conservation_state: string
  pages: ImportPreviewPage[]; missing_required: string[]
  record_type: string | null
  suggested_place: { place_id: string; parish: string; municipality: string; district: string } | null
  /** Prévia dos nomes calculados pelo backend (a confirmação recalcula). */
  naming?: { collection_title: string; collection_subtitle: string; book_title: string | null }
  import_quota?: ImportQuota
}
export interface ImportQuota {
  is_admin: boolean
  can_import: boolean
  active_count: number
  books: { document_id: string; total_lines: number; verified_lines: number; percent: number; unlocks_next: boolean }[]
}
export interface ConfirmImportInput {
  person_code?: string
  event?: 'birth' | 'marriage' | 'death'
    provider: 'digitarq' | 'archeevo'
  doc_id: string
  record_type?: string | null; start_year?: number | null; end_year?: number | null
  unit_code?: string | null; place_id?: string | null
  book_number?: string | null; conservation_state?: string | null
  parish?: string; municipality?: string; district?: string; notes?: string
  pages?: { file_id: string; filename: string; frame_label?: string
    page_number: number; source_url: string; thumbnail_url?: string }[]
}
export interface ConfirmImportResult { document: Document; pages: Page[] }

/** Ficheiro local para registo sem envio de bytes (IMP-03); o blob fica na cache do navegador. */
export interface LocalImportFile {
  file: File
  width?: number
  height?: number
  sha256?: string
}

// Projeção "wire" da anotação: exatamente os campos que o PUT persiste.
// Usada tanto no payload quanto no fingerprint/contagem de pendências —
// campos voláteis de UI (displayLabel, memberLineIds…) ficam de fora.
export const annotationWire = (annotation: Annotation) => ({
  id: annotation.id, type: annotation.type, parent_id: annotation.parentId ?? null,
  reading_order: annotation.readingOrder,
  polygon: annotation.polygon.map(point => [point.x, point.y]),
  baseline: annotation.baseline?.map(point => [point.x, point.y]) ?? null,
  predicted_text: annotation.predictedText ?? null,
  corrected_text: annotation.correctedText ?? null,
  confidence: annotation.confidence ?? null,
  is_verified: annotation.status === 'verified',
  region_type: annotation.regionType ?? '',
  line_type: annotation.lineType ?? null,
  record_type: annotation.recordType ?? null,
  record_label: annotation.recordLabel ?? null,
  completeness: annotation.completeness ?? null,
  ...(annotation.entityType !== undefined ? { entity_type: annotation.entityType } : {}),
  ...(annotation.contextLabel !== undefined ? { context_label: annotation.contextLabel } : {}),
  is_ambiguous: annotation.isAmbiguous ?? false,
  ...(annotation.predictionAction !== undefined ? { prediction_action: annotation.predictionAction } : {}),
  ...(annotation.changeReason ? { change_reason: annotation.changeReason } : {}),
  token_kind: annotation.tokenKind ?? null,
  legibility: annotation.legibility ?? null,
  normalized_text: annotation.normalizedText ?? null,
  continues_record_id: annotation.continuesRecordId ?? null,
  continues_region_id: annotation.continuesRegionId ?? null,
  fragment_order: annotation.fragmentOrder ?? null,
  fragment_role: annotation.fragmentRole ?? null,
  scribe_id: annotation.scribeId ?? null,
  scribe_role: annotation.scribeRole ?? null,
  record_id: annotation.recordId ?? null,
})

// Remove o que o backend não conseguiria persistir e quebraria o PUT
// inteiro (FK de parent, polígono vazio, id duplicado):
// - word exige parent_id de uma line presente no payload;
// - line/region só aceitam parent_id de region/record presente;
// - anotação sem polígono não tem geometria para gravar.
const sanitizeAnnotations = (annotations: Annotation[]): Annotation[] => {
  const lineIds = new Set(annotations.filter(a => a.type === 'line').map(a => a.id))
  const containerIds = new Set(
    annotations.filter(a => a.type === 'region' || a.type === 'record').map(a => a.id))
  const seen = new Set<string>()
  const out: Annotation[] = []
  for (const annotation of annotations) {
    // 'record' pode vir sem polígono (membros noutros captures) — o backend
    // faz fallback para a geometria gravada; descartá-lo aqui apagaria o assento.
    if (seen.has(annotation.id)
        || (!annotation.polygon?.length && annotation.type !== 'record')) continue
    let parentId = annotation.parentId
    if (annotation.type === 'word') {
      if (!parentId || !lineIds.has(parentId)) continue
    } else if (parentId && !containerIds.has(parentId)) {
      parentId = undefined
    }
    seen.add(annotation.id)
    out.push(parentId === annotation.parentId ? annotation : { ...annotation, parentId })
  }
  return out
}

export interface PersonNameVariant {
  name_kind: 'given' | 'surname' | 'connector' | 'title'
  variant: string
  standard_name: string
}

export const personProfiles = {
  mergePreview: (first: string, second: string): Promise<{ profiles: import('../types/domain').PersonProfile[]; public_id: string; identity_link?: { subject: string; relative: string; role: 'identity' } }> =>
    api('/persons/merge-preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ first, second }) }),
  merge: (values: { first: string; second: string; public_id: string; name_from: number; birth_from: number; death_from: number }): Promise<{ public_id: string }> =>
    api('/persons/merge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) }),
  linkTreeIdentity: async (link: { subject: string; relative: string; role: 'identity' }) => {
    const result: { synced: boolean; links: typeof link[] } = await api('/family/links', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'save', links: [link] }),
    })
    if (!result.synced || !result.links.some(saved =>
      saved.subject === link.subject && saved.relative === link.relative && saved.role === link.role)) {
      throw new Error('Não foi possível confirmar o vínculo na árvore.')
    }
  },
  saveNameParts: (id: string, parts: Pick<import('../types/domain').PersonNamePart, 'written' | 'name_kind'>[]):
    Promise<import('../types/domain').PersonProfile> =>
    api(`/persons/${id}/name-parts`, { method: 'PUT', headers: { "Content-Type": "application/json" }, body: JSON.stringify(parts) }),
  nameVariants: (offset: number): Promise<PersonNameVariant[]> => api(`/persons/name-variants?offset=${offset}`),
  addNameVariant: (variant: PersonNameVariant): Promise<PersonNameVariant> =>
    api('/persons/name-variants', { method: 'POST', headers: { "Content-Type": "application/json" }, body: JSON.stringify(variant) }),
  saveNameVariant: (variant: PersonNameVariant): Promise<PersonNameVariant> =>
    api('/persons/name-variants', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(variant) }),
  search: (query: string, cards = false): Promise<PersonDirectoryEntry[]> =>
    api(`/persons/directory?q=${encodeURIComponent(query)}${cards ? '&cards=true' : ''}`),
  load: async (id: string): Promise<import('../types/domain').PersonProfile> => {
    if (!/^[A-Z0-9]{8}$/.test(id)) return api(`/persons/${id}`)
    const identity = await api(`/persons/identity/${id}`)
    return api(identity.documentary ? `/persons/${id}` : `/family/profile/${id}`)
  },
  save: (id: string, profile: import('../types/domain').PersonProfileDraft): Promise<import('../types/domain').PersonProfile> =>
    api(`/persons/${id}`, { method: 'PATCH', headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile) }),
  link: (id: string, mentionId: string, personId: string | null): Promise<{ person_id: string }> =>
    api(`/persons/${id}/appearances/${mentionId}`, { method: 'PUT', headers: { "Content-Type": "application/json" }, body: JSON.stringify({ person_id: personId }) }),
}

export const apiDataService: DataService & {
  getWorkspace(): Promise<Workspace>
  getDocumentWorkflow(documentId: string): Promise<Record<string, PageWorkflowStage>>
  segmentDocument(documentId: string): Promise<{ queued: number; already_running?: number; already_segmented?: number; skipped_browser?: number; mode?: 'queue' | 'local' }>
  getBookSegmentProgress(documentId: string): Promise<BookSegmentProgress>
  segmentPage(pageId: string, file?: Blob): Promise<SegmentResult & { queued?: boolean; already_queued?: boolean }>
  getReviewSegmentStatus(pageId: string): Promise<SegmentProgress>
  getSegmentStatus(pageId: string): Promise<SegmentProgress>
  patchRegionFragment(regionId: string, patch: { fragmentOrder?: number; fragmentRole?: string }): Promise<unknown>
  getMapStats(): Promise<MapStats>
  listPlaces(query?: string, kind?: string, limit?: number): Promise<Place[]>
  listPlaceGeometries(concelhoCode: string): Promise<{ id: string; kind: string; geojson: GeoJSON }[]>
  getPlaceGeometry(placeId: string): Promise<GeoJSON | null>
  mergePlaceBoundaries(placeId: string): Promise<GeoJSON>
  getOrganizationHierarchy(): Promise<OrganizationHierarchy>
  createPlaceRelationship(input: Omit<PlaceRelationship, 'id'>): Promise<PlaceRelationship>
  updatePlaceRelationship(id: string, input: Partial<PlaceRelationship>): Promise<PlaceRelationship>
  deletePlaceRelationship(id: string): Promise<void>
  createPlaceNameVariant(input: Omit<PlaceNameVariant, 'id'>): Promise<PlaceNameVariant>
  updatePlaceNameVariant(id: string, input: Partial<PlaceNameVariant>): Promise<PlaceNameVariant>
  deletePlaceNameVariant(id: string): Promise<void>
  createPlace(input: Partial<Place>): Promise<Place>
  createHistoricalParish(input: { name: string; successor_id: string; successor_year?: number; source_reference: string }): Promise<Place>
  updatePlace(id: string, input: Partial<Place>): Promise<Place>
  listScribes(query?: string): Promise<Scribe[]>
  scribePerson(id: string): Promise<{ person_id: string }>
  scribeActivity(id: string): Promise<{ counts: { baptism: number; marriage: number; death: number; total: number } }>
  createScribe(input: Partial<Scribe>): Promise<Scribe>
  updateScribe(id: string, input: Partial<Scribe>): Promise<Scribe>
  updateDocument(id: string, input: { scribeId?: string | null; scribeIds?: string[] }): Promise<Document>
  listPersons(params?: { q?: string; placeId?: string; year?: number }): Promise<PersonSummary[]>
  getPerson(personId: string): Promise<PersonDetail>
  getPersonMapStats(): Promise<PersonMapStats>
  rescorePage(pageId: string): Promise<{ lines: number; suggestions: number; auto_applied: number; detail?: string }>
  listPageSuggestions(pageId: string): Promise<LexiconSuggestion[]>
  acceptSuggestion(id: string): Promise<LexiconSuggestion>
  rejectSuggestion(id: string): Promise<LexiconSuggestion>
  rebuildLexicon(): Promise<{ terms: number; sources: number }>
  getLexiconStats(): Promise<LexiconStats>
  getDashboardStats(): Promise<DashboardStats>
  getDocumentScribeMap(documentId: string): Promise<ScribeMapEntry[]>
  listRegionTypes(): Promise<RegionType[]>
  createRegionType(label: string): Promise<RegionType>
} = {
  async getDocumentWorkflow(documentId) {
    return api(`/pages/documents/${documentId}/workflow`)
  },
  async segmentDocument(documentId) {
    return api(`/pages/documents/${documentId}/segment`, { method: 'POST' })
  },
  async getBookSegmentProgress(documentId) {
    return api(`/pages/documents/${documentId}/segment-progress`)
  },
  async segmentPage(pageId, file) {
    if (file) {
      // IMP-03: os bytes só sobem quando o utilizador pede a segmentação.
      const form = new FormData()
      form.append('file', file, 'page.bin')
      return api(`/pages/${pageId}/segment-upload`, { method: 'POST', body: form })
    }
    return api(`/pages/${pageId}/segment`, { method: 'POST' })
  },
  async getReviewSegmentStatus(pageId) {
    return api(`/pages/${pageId}/review-segment-status`)
  },
  async getSegmentStatus(pageId) {
    return api(`/pages/${pageId}/segment-status`)
  },
  async listDocumentRecords(documentId) {
    return (await api(`/documents/${documentId}/records`)).map((row: Record<string, unknown>) => ({
      id: String(row.id), recordType: String(row.record_type ?? 'other'),
      recordLabel: row.record_label as string | undefined,
      displayLabel: row.display_label as string | undefined,
      completeness: row.completeness as string | undefined,
      eventDate: row.event_datetime == null ? null : String(row.event_datetime),
      seq: row.seq as number | undefined,
      preview: row.preview && typeof row.preview === 'object'
        ? {
            pageId: String((row.preview as Record<string, unknown>).page_id),
            pageNumber: (row.preview as Record<string, unknown>).page_number == null
              ? undefined : Number((row.preview as Record<string, unknown>).page_number),
            polygon: (row.preview as Record<string, unknown>).polygon,
          }
        : undefined,
    }))
  },
  async updatePageWorkflowStatus(pageId, status) {
    return api(`/pages/${pageId}/workflow-status`, { method: 'PATCH', body: JSON.stringify({ status }) })
  },
  async getPageWorkflowHistory(pageId) {
    return api(`/pages/${pageId}/workflow-status/history`)
  },
  async patchRegionFragment(regionId: string, patch: { fragmentOrder?: number; fragmentRole?: string }) {
    const body: Record<string, unknown> = {}
    if (patch.fragmentOrder !== undefined) body.fragment_order = patch.fragmentOrder
    if (patch.fragmentRole !== undefined) body.fragment_role = patch.fragmentRole || null
    return api(`/pages/regions/${regionId}/fragment`, { method: 'PATCH', body: JSON.stringify(body) })
  },
  async getWorkspace() {
    const data = await api('/workspace')
    return {
      collections: data.collections.map(toCollection),
      documents: data.documents.map(toDocument),
      pages: await hydratePages(data.pages.map(toPage)),
    }
  },
  async updateCollection(id, input) {
    const body: Record<string, unknown> = {}
    if (input.title !== undefined) body.title = input.title
    if (input.resetTitle) body.reset_title = true
    if (input.subtitle !== undefined) body.subtitle = input.subtitle
    if (input.isPrivate !== undefined) body.is_private = input.isPrivate
    if (input.placeId) body.place_id = input.placeId
    return toCollection(await api(`/collections/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))
  },
  async deleteCollection(id) {
    await api(`/collections/${id}`, { method: 'DELETE' })
  },
  async createCollection(input) {
    return toCollection(await api('/collections', { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ book_type: input.recordType, place_id: input.placeId, subtitle: input.subtitle ?? '' }) }))
  },
  async saveDocumentMetadata(id, values) {
    return toDocument(await api(`/documents/${id}/metadata`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) }))
  },
  async createDocument(input) {
    return toDocument(await api('/documents', { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: input.collectionId,
        record_type: input.recordType, start_year: input.startYear, end_year: input.endYear,
        book_number: input.bookNumber, conservation_state: input.conservationState, notes: input.notes, holder: input.holder, unit_code: input.unitCode,
        archival_reference: input.archivalReference || null, source_url: input.sourceUrl || null,
        scribe_id: input.scribeId || null,
        scribe_ids: input.scribeIds ?? (input.scribeId ? [input.scribeId] : []) }) }))
  },
  async getDocumentMissingRequired(documentId) {
    return api(`/documents/${documentId}/missing-required`)
  },
  async listPages(documentId) { return hydratePages((await api(`/documents/${documentId}/pages`)).map(toPage)) },
  async getPage(pageId) {
    return (await hydratePages([toPage(await api(`/pages/${pageId}`))]))[0]
  },
  async importLocalImages(documentId, files) {
    const existing = await this.listPages(documentId)
    const nextNumber = existing.reduce((max, page) => Math.max(max, page.pageNumber), 0) + 1
    // Ordem do catálogo: nome do arquivo com comparação numérica (m0001, m0002, ...).
    const ordered = [...files].sort((a, b) =>
      a.file.name.localeCompare(b.file.name, undefined, { numeric: true, sensitivity: 'base' }))
    const metas: (LocalImportFile & { page_number: number; sha256: string; width_px: number; height_px: number })[] = []
    for (const [index, item] of ordered.entries()) {
      let { width, height, sha256 } = item
      if (!width || !height) {
        const bitmap = await createImageBitmap(item.file)
        width = bitmap.width
        height = bitmap.height
        bitmap.close()
      }
      sha256 ??= await sha256Hex(item.file)
      metas.push({ ...item, page_number: nextNumber + index, sha256, width_px: width!, height_px: height! })
    }
    // Confirma IndexedDB ANTES do cadastro; pending:<hash> permite recuperar
    // após resposta perdida, quota insuficiente na associação ou fechamento da aba.
    for (const item of metas) {
      await cacheImage(`pending:${item.sha256}`, item.file, { sha256: item.sha256, origin: 'local' })
    }
    const rows = await api('/pages/import-local' , {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        document_id: documentId,
        pages: metas.map(item => ({
          page_number: item.page_number,
          filename: item.file.name,
          sha256: item.sha256,
          width_px: item.width_px,
          height_px: item.height_px,
        })),
      }),
    })
    const pages: Page[] = []
    for (const row of rows) {
      const page = toPage(row)
      const meta = metas.find(item => item.sha256 === row.sha256)
      if (meta) {
        // O registo já existe; só agora os bytes entram na cache do navegador.
        try { await cacheImage(page.id, meta.file, { sha256: meta.sha256, origin: 'local' }) }
        catch { /* A cópia pending já foi confirmada; hydratePages tenta recuperá-la. */ }
      }
      pages.push(page)
    }
    return hydratePages(pages)
  },
  async resolveImport(url) {
    return api('/imports/resolve', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    })
  },
  async getImportQuota(): Promise<ImportQuota> {
    return api('/imports/quota')
  },
  async confirmImport(input) {
    const result = await api('/imports/confirm', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
    return { document: toDocument(result.document ?? {}), pages: await hydratePages((result.pages ?? []).map(toPage)) }
  },
  async listAnnotations(pageId, check) {
    const path = `/pages/${pageId}/annotations`
    if (check) return (await rawApi(path, undefined, rows => check(rows.map(toAnnotation)))).map(toAnnotation)
    return (await api(path)).map(toAnnotation)
  },
  async getMapStats(): Promise<MapStats> {
    return api('/map/stats')
  },
  async listPlaces(query = '', kind = '', limit = 200): Promise<Place[]> {
    const params = new URLSearchParams({ limit: String(limit) })
    if (query) params.set('q', query)
    if (kind) params.set('kind', kind)
    return (await api(`/places?${params}`)).map((row: Record<string, unknown>) => ({
      id: String(row.id), name: String(row.name), kind: String(row.kind ?? 'lugar'),
      parent_id: row.parent_id ? String(row.parent_id) : null,
      parent_name: row.parent_name ? String(row.parent_name) : null,
      concelho_name: (row.concelho_name as string) ?? null,
      distrito_name: (row.distrito_name as string) ?? null,
      freguesia_code: (row.freguesia_code as string) ?? null,
      concelho_code: (row.concelho_code as string) ?? null,
      distrito_code: (row.distrito_code as string) ?? null,
      aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
      valid_from: (row.valid_from as string) ?? null,
      valid_to: (row.valid_to as string) ?? null,
      valid_from_precision: (row.valid_from_precision as Place['valid_from_precision']) ?? null,
      valid_to_precision: (row.valid_to_precision as Place['valid_to_precision']) ?? null,
      latitude: (row.latitude as number) ?? null,
      longitude: (row.longitude as number) ?? null,
      administrative_status: (row.administrative_status as Place['administrative_status']) ?? 'unknown',
      notes: (row.notes as string) ?? null,
      parish_details: row.parish_details as Place['parish_details'],
    }))
  },
  async listPlaceGeometries(concelhoCode): Promise<{ id: string; kind: string; geojson: GeoJSON }[]> {
    const params = new URLSearchParams({ concelho_code: concelhoCode })
    return api(`/places/geometries?${params}`)
  },
  async getPlaceGeometry(placeId): Promise<GeoJSON | null> {
    const result: { geojson: GeoJSON | null } = await api(`/places/${placeId}/geometry`)
    return result.geojson
  },
  async mergePlaceBoundaries(placeId): Promise<GeoJSON> {
    const result: { geojson: GeoJSON } = await api(`/places/${placeId}/merge-boundaries`, { method: 'POST' })
    return result.geojson
  },
  async getOrganizationHierarchy(): Promise<OrganizationHierarchy> {
    return api('/places/organization')
  },
  async createPlaceRelationship(input): Promise<PlaceRelationship> {
    return api('/places/relationships', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
  },
  async updatePlaceRelationship(id, input): Promise<PlaceRelationship> {
    return api(`/places/relationships/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
  },
  async deletePlaceRelationship(id): Promise<void> {
    await api(`/places/relationships/${id}`, { method: 'DELETE' })
  },
  async createPlaceNameVariant(input): Promise<PlaceNameVariant> {
    return api('/places/name-variants', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
  },
  async updatePlaceNameVariant(id, input): Promise<PlaceNameVariant> {
    return api(`/places/name-variants/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
  },
  async deletePlaceNameVariant(id): Promise<void> {
    await api(`/places/name-variants/${id}`, { method: 'DELETE' })
  },
  async createPlace(input) {
    return (await api('/places', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })) as Place
  },
  async createHistoricalParish(input) {
    return api('/places/historical-parishes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    })
  },
  async updatePlace(id, input) {
    return (await api(`/places/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })) as Place
  },
  async listScribes(query = ''): Promise<Scribe[]> {
    const params = new URLSearchParams()
    if (query) params.set('q', query)
    return (await api(`/scribes?${params}`)).map((row: Record<string, unknown>) => ({
      id: String(row.id), name: String(row.name),
      person_id: (row.person_id as string) ?? null,
      aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
      notes: (row.notes as string) ?? null,
      active_from: (row.active_from as string) ?? null,
      active_to: (row.active_to as string) ?? null,
      document_count: Number(row.document_count ?? 0),
    }))
  },
  async scribeActivity(id) {
    return await api(`/scribes/${encodeURIComponent(id)}/activity`)
  },
  async scribePerson(id) { return api(`/scribes/${encodeURIComponent(id)}/person`, { method: 'POST' }) },
  async createScribe(input) {
    return (await api('/scribes', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })) as Scribe
  },
  async updateScribe(id, input) {
    return (await api(`/scribes/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })) as Scribe
  },
  async updateDocument(id, input) {
    return toDocument(await api(`/documents/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input.scribeIds
        ? { scribe_ids: input.scribeIds }
        : { scribe_id: input.scribeId ?? null }),
    }))
  },
  async getRecord(recordId: string): Promise<RecordDetail> {
    return api(`/records/${recordId}`)
  },
  async listPersons(params?: { q?: string; placeId?: string; year?: number }): Promise<PersonSummary[]> {
    const search = new URLSearchParams()
    if (params?.q) search.set('q', params.q)
    if (params?.placeId) search.set('place_id', params.placeId)
    if (params?.year != null) search.set('year', String(params.year))
    const suffix = search.size ? `?${search}` : ''
    return api(`/persons${suffix}`)
  },
  async getPerson(personId: string): Promise<PersonDetail> {
    return api(`/persons/${personId}`)
  },
  async getPersonMapStats(): Promise<PersonMapStats> {
    return api('/map/person-stats')
  },
  async saveRecordContent(recordId: string, fields: Record<string, unknown>, markVerified = false) {
    return api(`/records/${recordId}/content`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fields, mark_verified: markVerified }),
    })
  },
  async saveAnnotations(pageId, annotations, stage) {
    const rows = await api(`/pages/${pageId}/annotations`, { method: 'PUT',
      headers: { 'content-type': 'application/json', ...(stage ? {'X-Segmentation-Stage':stage} : {}) },
      body: JSON.stringify(sanitizeAnnotations(annotations).map(annotationWire)) })
    return rows.map(toAnnotation)
  },
  async rescorePage(pageId) {
    return api(`/pages/${pageId}/rescore`, { method: 'POST' })
  },
  async listPageSuggestions(pageId) {
    return api(`/pages/${pageId}/suggestions`)
  },
  async acceptSuggestion(id) {
    return api(`/pages/suggestions/${id}/accept`, { method: 'POST' })
  },
  async rejectSuggestion(id) {
    return api(`/pages/suggestions/${id}/reject`, { method: 'POST' })
  },
  async rebuildLexicon() {
    return api('/lexicon/rebuild', { method: 'POST' })
  },
  async getLexiconStats() {
    return api('/lexicon/stats')
  },
  async getDashboardStats() {
    return api('/stats/dashboard')
  },
  async getDocumentScribeMap(documentId) {
    return api(`/documents/${documentId}/scribe-map`)
  },
  async listRegionTypes() {
    return api('/region-types')
  },
  async createRegionType(label) {
    return api('/region-types', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label }),
    })
  },
}
