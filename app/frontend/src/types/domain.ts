import type { BirthEstimate, HistoricalDate } from '../utils/historicalDate'
import type { GeoJSON } from 'geojson'

export type RecordType = 'batismo' | 'casamento' | 'obito'
export type PageWorkflowStage = 'segment' | 'segmenting' | 'segmentation-error' | 'transcribe' | 'validate' | 'validated'
export type ProcessingStatus = 'imported' | 'processing' | 'annotated' | 'reviewed' | 'error'
export type PageWorkflowStatus = 'pending' | 'in_progress' | 'completed'
export type VerificationStatus = 'pending' | 'in_review' | 'verified'
export type AnnotationType = 'record' | 'region' | 'line' | 'word'
export type PredictionAction = 'accepted' | 'edited' | 'rejected'
export type WordContextLabel = 'baptized_name' | 'father_name' | 'mother_name' | 'godfather_name' | 'godmother_name' | 'witness_name' | 'place' | 'occupation' | 'date' | 'clergy_name' | 'relationship' | 'other'

export interface Point {
  x: number
  y: number
}

/** Coleção = tipo de registro + freguesia; o título é calculado pelo backend. */
export interface Collection {
  id: string
  title: string
  /** Paróquia como aparece no arquivo (ex.: Paróquia de Tinhela). */
  subtitle: string
  /** Visível só para administradores. */
  isPrivate: boolean
  /** Nome definido por um administrador (não é recalculado). */
  titleLocked: boolean
  recordType: RecordType
  startYear: number
  endYear: number
  startDate?: string
  endDate?: string
  placeId?: string | null
  parish: string
  municipality: string
  district: string
  notes: string
  sourceUrl: string
  documentIds: string[]
  pageCount: number
  updatedAt: string
}

export interface Scribe {
  id: string
  person_id?: string | null
  name: string
  aliases?: string[]
  notes?: string | null
  active_from?: string | null
  active_to?: string | null
  document_count?: number
}

export interface Document {
  totalPages?: number
  parish?: string
  municipality?: string
  district?: string
  id: string
  collectionId: string
  /** Calculado pelo backend: tipo + período (ex.: Batismos de 1903). */
  title: string
  recordType: RecordType
  startYear: number
  endYear: number
  archivalReference: string
  sourceUrl: string
  /** IMP-03: metadados opcionais do livro. */
  unitCode?: string
  bookNumber?: string
  conservationState?: string
  notes?: string
  holder?: string
  scribeId?: string | null
  scribes?: { id: string; name: string; is_primary?: boolean }[]
  pageIds: string[]
  status: ProcessingStatus
}

export interface Page {
  id: string
  documentId: string
  pageNumber: number
  originalFilename: string
  imageUrl: string
  /** Onde estão os bytes: Storage, fonte remota ou só na cache do navegador (IMP-03). */
  byteLocation?: 'storage' | 'remote' | 'browser'
  sha256?: string
  sourceUrl?: string
  width: number
  height: number
  fileSize: number
  status: ProcessingStatus
  rotation: number
  importedAt: string
  workflowStatus: PageWorkflowStatus
  workflowUpdatedBy?: string | null
  workflowUpdatedAt?: string | null
}

/**
 * Área = geometria física; unidade documental = entidade identificada por recordId.
 * Registros genealógicos exigem main_text; componentes adicionais mantêm áreas,
 * linhas e palavras independentes. Ver docs/human/algorithms/segmentacao-semantica.md.
 * type='record' é a representação legada de um fragmento físico da unidade.
 */
export interface Annotation {
  id: string
  pageId: string
  /** Pai físico, sem inferência de vínculo documental. */
  parentId?: string
  type: AnnotationType
  polygon: Point[]
  baseline?: Point[]
  readingOrder: number
  predictedText?: string
  correctedText?: string
  confidence?: number
  status: VerificationStatus
  originalPolygon?: Point[]
  originalBaseline?: Point[]
  /** Papel do componente: main_text, signature, marginal_note, page_number etc. */
  regionType?: string
  suggestedType?: string
  lineType?: string
  recordType?: string
  recordLabel?: string
  displayLabel?: string
  completeness?: string
  /** Categoria informacional; independente da morfologia de palavra/número/símbolo. */
  entityType?: string | null
  /** Rótulo contextual da palavra, independente de linha e entidade genérica (STV-04). */
  contextLabel?: WordContextLabel | null
  isAmbiguous?: boolean
  /** PER-04: motivo de uma alteração de texto (Cacho e Vinho). */
  changeReason?: string
  predictionAction?: PredictionAction | null
  origin?: string
  tokenKind?: string
  legibility?: string
  normalizedText?: string
  /** Vínculo semântico explícito, estável entre páginas; vazio quando não confirmado. */
  recordId?: string
  memberLineIds?: string[]
  continuesRecordId?: string
  continuesRegionId?: string
  recordPages?: { pageId: string; pageNumber?: number; filename?: string; regionId?: string; fragmentOrder?: number; fragmentRole?: string }[]
  fragmentOrder?: number
  fragmentRole?: string
  scribeId?: string | null
  scribeRole?: string | null
}

export interface ScribeMapEntry {
  region_id: string
  page_id: string | null
  page_label: string
  kind: string
  label: string
  record_type?: string | null
  scribe_id: string | null
  scribe_name: string | null
  scribe_role: string | null
}

export interface LexiconToken {
  orig: string
  suggestion?: string | null
  score?: number | null
  method?: string
}

export interface LexiconSuggestion {
  id: string
  line_id: string
  original_text: string
  suggested_text?: string | null
  tokens?: LexiconToken[]
  status: 'pending' | 'accepted' | 'rejected' | 'auto_applied'
  created_at?: string
}

export interface LexiconStats {
  total: number
  by_kind: Record<string, number>
  by_source: Record<string, number>
}

export interface DashboardStats {
  generated_at?: string
  cache_seconds?: number
  unavailable_sections?: string[]
  regions?: {total:number;verified:number;unclassified:number;linked:number;invalid_polygons:number;complex_polygons:number;geometry_changed:number;by_type:Record<string,number>} | null
  glyphs?: {total:number;validated:number;identified_with_current_crop:number;self_validated:number;by_character:Record<string,number>;by_category:Record<string,number>;by_reading:Record<string,number>} | null
  consensus?: {ordinary_quorum:number;ambiguous_quorum:number;current_versions_with_two_reviewers:number;verified_below_quorum:number;users:{user_id:string;confirmed:number;current_confirmations:number;ambiguity_marked:number}[]} | null
  training?: {eligible_lines:number|null;exportable_lines:number|null;missing_storage_or_geometry:number|null;pages:number|null;runs:{id:string;status:string;model_version:string;train_lines:number;validation_lines:number;test_lines:number;test_metrics:Record<string,number>|null}[]|null}

  lines: { total: number; verified: number; human_origin: number; pending: number; confirmed_human?:number|null; awaiting_consensus?:number|null; missing_baseline?:number|null; geometry_changed?:number|null; ambiguous?:number|null }
  words: { total: number; verified: number; human_origin: number; pending: number }
  transcriptions: { total: number; htr: number; human: number; avg_confidence: number | null; models?:Record<string,number>|null }
  accuracy: {
    corpus_cer?:number|null
    corpus_wer?:number|null
    reference_characters?:number
    reference_words?:number
    sample_lines: number
    exact_match_rate: number | null
    mean_cer: number | null
    mean_wer: number | null
    char_accuracy: number | null
    word_accuracy: number | null
  }
  suggestions: Record<string, number> | null
}

export interface DocumentRecord {
  id: string
  recordType: string
  recordLabel?: string
  displayLabel?: string
  completeness?: string
  seq?: number
  eventDate?: string | null
  preview?: { pageId: string; pageNumber?: number; polygon?: unknown }
}

export interface RecordListItem {
  id: string
  document_id: string
  record_type: string
  record_label?: string
  completeness?: string
  extraction_status?: string
  is_verified: boolean
  document_title?: string
  pages?: { id: string; filename?: string; page_number?: number }[]
  content?: { is_verified: boolean; updated_at: string } | null
}

export interface RecordSectionLine {
  line_id: string
  reading_order: number
  text: string
}

export interface RecordSection {
  region_id?: string
  region_type: string
  role: string
  lines: RecordSectionLine[]
  text: string
}

export interface RecordMention {
  id: string
  record_id: string
  group_key: string
  field_name: string
  line_id?: string
  token_start?: number
  token_end?: number
  char_start?: number
  char_end?: number
  text: string
  seq: number
}

export interface MapAreaStat {
  documents: number
  done: number
}

export interface ParishDetails {
  code: string
  category?: string
  jurisdiction?: string
  deanery?: string
  rite?: string
  address?: string
  latitude?: number
  longitude?: number
  plus_code?: string
  source_url?: string
  locality_id?: string
}

export interface Place {
  id: string
  name: string
  kind: string
  parent_id?: string | null
  parent_name?: string | null
  aldeia_name?: string | null
  freguesia_name?: string | null
  concelho_name?: string | null
  distrito_name?: string | null
  freguesia_code?: string | null
  concelho_code?: string | null
  distrito_code?: string | null
  aliases?: string[]
  valid_from?: string | null
  valid_to?: string | null
  valid_from_precision?: 'exact' | 'approx' | 'century' | 'range' | null
  valid_to_precision?: 'exact' | 'approx' | 'century' | 'range' | null
  latitude?: number | null
  longitude?: number | null
  area_km2?: number | null
  population?: number | null
  perimeter_km?: number | null
  altitude_max_m?: number | null
  altitude_min_m?: number | null
    administrative_status?: 'active' | 'extinct' | 'historical' | 'unknown' | 'unida'
  notes?: string | null
  geojson?: GeoJSON | null
  parish_details?: ParishDetails | null
}

  export type PlaceRelationshipType = 'administrative_parent' | 'ecclesiastical_parish' | 'administrative_successor'

  export interface PlaceRelationship {
    id: string
    subject_place_id: string
    target_place_id: string
    relationship_type: PlaceRelationshipType
    valid_from_year?: number | null
    valid_to_year?: number | null
    source_reference?: string | null
    notes?: string | null
  }

  export type PlaceNameVariantType = 'official_name' | 'historical_name' | 'alternative_name' | 'archive_name' | 'orago'

  export interface PlaceNameVariant {
    id: string
    place_id: string
    name: string
    name_type: PlaceNameVariantType
    valid_from?: string | null
    valid_to?: string | null
    source_reference?: string | null
    notes?: string | null
  }

  export interface OrganizationHierarchy {
    places: Place[]
    relationships: PlaceRelationship[]
    name_variants?: PlaceNameVariant[]
    migration_pending?: boolean
    name_variants_pending?: boolean
  }

export interface SegmentProgress {
  status: 'idle' | 'running' | 'done' | 'error'
  stage?: string
  percent?: number | null
  lines_done?: number | null
  lines_total?: number | null
  detail?: string
  error?: string | null
  updated_at?: string | null
}

export interface MapStats {
  freguesias: Record<string, MapAreaStat>
  concelhos: Record<string, MapAreaStat>
  distritos: Record<string, MapAreaStat>
}

export interface RecordDetail {
  record: {
    id: string
    document_id: string
    record_type: string
    record_label?: string
    display_label?: string
    completeness?: string
    is_verified: boolean
    scribe_id?: string | null
  }
  document?: { id: string; title: string } | null
  content?: Record<string, unknown> | null
  page_ids: string[]
  pages?: { id: string; filename?: string; page_number?: number }[]
  mentions?: RecordMention[]
  transcription: { sections: RecordSection[]; full_text: string }
}

export interface ImportCandidate {
  id: string
  file: File
  previewUrl: string
  width?: number
  height?: number
  sha256?: string
  error?: string
  progress: number
  state: 'ready' | 'uploading' | 'complete' | 'error'
}

/** Criação (admin): só tipo + freguesia; o nome é calculado no backend. */
export interface CreateCollectionInput {
  recordType: RecordType
  placeId: string
  subtitle?: string
}

/** Edição (admin): renomear trava o nome; resetTitle volta ao nome calculado. */
export interface UpdateCollectionInput {
  title?: string
  resetTitle?: boolean
  subtitle?: string
  isPrivate?: boolean
  placeId?: string
}

export interface CreateDocumentInput {
  bookNumber?: string
  conservationState?: string
  notes?: string
  holder?: string
  unitCode?: string
  collectionId: string
  recordType: RecordType
  startYear: number
  endYear: number
  archivalReference: string
  sourceUrl: string
  scribeId?: string | null
  scribeIds?: string[]
}

// ---------------------------------------------------------------------------
// Timeline / Pessoas
// ---------------------------------------------------------------------------

export type PersonStatus = 'vivo' | 'presumido' | 'falecido' | 'desconhecido'

export interface PersonAppearance {
  mention_id: string
  record_id?: string
  name_as_written?: string
  role?: string
  role_label: string
  record_type?: string
  record_type_label: string
  is_verified: boolean
  event_date?: string
  date_detail?: HistoricalDate | null
  event_year?: number
  burial_date?: string
  burial_date_detail?: HistoricalDate | null
  burial_place?: string
  place?: string
  parish?: string
  parish_id?: string
  display_label?: string
  pages: { id: string; filename?: string; page_number?: number }[]
}

export interface PersonSummary {
  id: string
  name?: string
  historical_name?: string | null
  standard_name?: string | null
  name_variations?: string[]
  birth_date?: string
  death_date?: string
  birth_date_detail?: HistoricalDate | null
  death_date_detail?: HistoricalDate | null
  sex_from_role?: boolean
  birth_estimate?: BirthEstimate | null
  birth_year?: number
  death_year?: number
  birth_place?: string
  birth_place_id?: string
  birth_place_name?: string
  notes?: string
  lifespan_start?: number | null
  lifespan_end?: number | null
  lifespan_estimated: boolean
  appearances_count: number
  status: PersonStatus
}

export interface PersonDirectoryEntry {
  id: string
  public_id?: string | null
  name: string
  historical_name?: string | null
  standard_name?: string | null
  paternal_surname?: string | null
  sex?: string | null
  birth_date?: string | null
  death_date?: string | null
  birth_date_detail?: HistoricalDate | null
  death_date_detail?: HistoricalDate | null
  birth_estimate?: BirthEstimate | null
  death_before?: string | null
  birth_place?: string | null
}

export interface PersonEvent {
  kind: 'birth' | 'death' | 'appearance'
  label: string
  date?: string
  year?: number
  place?: string
  record_id?: string
  display_label?: string
  pages?: { id: string; filename?: string; page_number?: number }[]
  name_as_written?: string
  is_verified?: boolean
}

export interface PersonDetail extends PersonSummary {
  events: PersonEvent[]
  appearances: PersonAppearance[]
}

export interface PersonProfileDraft {
  name: string
  sex: 'masculino' | 'feminino' | null
  married_name: string | null
  alternative_names: string[]
  familysearch_id: string | null
  birth_date: string | null
  death_date: string | null
  birth_date_detail?: HistoricalDate | null
  death_date_detail?: HistoricalDate | null
  birth_place: string | null
  death_place: string | null
  vital_source_ids: string[]
  other_events: { label: string; date: string | null; date_detail?: HistoricalDate | null; place: string | null }[]
}

export interface PersonNamePart {
  written: string
  name_kind: 'given' | 'surname' | 'connector' | 'title' | null
  person_name_variants?: { standard_name: string } | null
}

export interface PersonLifeLocation {
  id: string
  name: string
  label: string
  kind: string
  freguesia_name?: string | null
  freguesia_code: string | null
  concelho_code: string | null
  distrito_code: string | null
  arms_image_url?: string | null
  latitude?: number | null
  longitude?: number | null
}

export interface PersonLifeEvent {
  pending?: 'segmentation' | 'link'
  mentioned_kind?: 'birth' | 'baptism' | 'marriage' | 'death'
  evidence?: 'indirect'
  id: string
  kind: 'birth' | 'baptism' | 'marriage' | 'death' | 'burial' | 'occupation' | 'residence' | 'mention'
  label: string
  date: string | null
  date_detail: HistoricalDate | null
  date_as_written?: string | null
  year: number | null
  description: string
  occupation_description?: string | null
  value?: string | null
  place: string | null
  location: PersonLifeLocation | null
  source: {
    record_id: string | null
    document_id: string | null
    book_title: string | null
    record_label: string | null
    pages: PersonAppearance['pages']
    mention_id: string | null
  }
}

export interface PersonProfile extends PersonDetail {
  can_attach_sources?: boolean
  public_id?: string
  deceased?: boolean
  death_before?: string | null
  death_estimate?: { detail: HistoricalDate; assumed_age: number } | null
  birth_location?: PersonLifeLocation | null
  death_location?: PersonLifeLocation | null
  occupation?: string | null
  occupation_description?: string | null
  residence?: string | null
  timeline?: PersonLifeEvent[]
  personal_facts?: { field: string; label: string; value: string; record_id: string; mention_id: string }[]
  name_parts: PersonNamePart[]
  search_name: string | null
  paternal_surname: string | null
  family_surname_inference?: { value: string; status: 'inferred'; father_id: string; source_record_ids: string[] } | null
  sex: PersonProfileDraft['sex']
  married_name: string | null
  alternative_names: string[] | null
  familysearch_id: string | null
  death_place: string | null
  vital_source_ids: string[]
  other_events: PersonProfileDraft['other_events']
  family: Record<'parents' | 'grandparents' | 'siblings' | 'partners' | 'children',
    { id: string; name: string; historical_name?: string | null; standard_name?: string | null;
      sex?: string | null; birth_date?: string | null; death_date?: string | null;
      birth_date_detail?: HistoricalDate | null; death_date_detail?: HistoricalDate | null;
      birth_estimate?: BirthEstimate | null; death_before?: string | null;
      death_estimate?: { detail: HistoricalDate; assumed_age: number } | null;
      record_ids: string[]; marriage_date?: string | null; relationship_role?: 'mother' | 'father' | null }[]>
}

export interface PersonAreaStat {
  persons: number
  events: number
}

export interface PersonMapStats {
  freguesias: Record<string, PersonAreaStat>
  concelhos: Record<string, PersonAreaStat>
  distritos: Record<string, PersonAreaStat>
}
