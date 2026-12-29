/** Perícia: exame do documento físico, independente da segmentação de áreas. */
export type PericiaLayout = 'unknown' | 'single_face' | 'spread' | 'partial' | 'detail'
export type PericiaSide = 'unknown' | 'recto' | 'verso'
export type LeafKind = 'unknown' | 'leaf' | 'cover' | 'inner_cover' | 'back_cover' | 'flyleaf' | 'title_page'
  | 'annotation' | 'loose' | 'insert' | 'blank' | 'other'
export type FaceContent = 'unknown' | 'written' | 'blank'

export interface PericiaFace {
  position: 'single' | 'left' | 'right'
  side: PericiaSide
  leaf_kind: LeafKind
  content: FaceContent
}

export interface ExaminationFields {
  layout: PericiaLayout
  faces: PericiaFace[]
  support_material: 'unknown' | 'paper' | 'parchment' | 'card' | 'other'
  conservation: 'unknown' | 'good' | 'fair' | 'poor' | 'critical'
  legibility_impact: 'unknown' | 'none' | 'partial' | 'severe'
  authenticity: 'unverified' | 'original' | 'certified_copy' | 'copy' | 'reproduction' | 'doubtful'
  digitization_quality: 'unknown' | 'good' | 'acceptable' | 'poor'
  support_notes: string
  condition_notes: string
  margin_notes: string
  technical_notes: string
  validity_notes: string
}

export interface Examination extends ExaminationFields {
  image_id: string
  status: 'draft' | 'validated'
  revision: number
  created_by: string | null
  updated_by: string | null
  validated_by: string | null
  validated_at: string | null
  created_at: string
  updated_at: string
}

export type MarkKind = 'tear' | 'hole' | 'stain' | 'water_damage' | 'foxing' | 'ink_corrosion' | 'fading'
  | 'bleed_through' | 'erasure' | 'fold' | 'gutter' | 'margin' | 'page_surface' | 'ruling'
  | 'watermark' | 'insect_damage' | 'mold' | 'repair' | 'adhesive' | 'damage'
  | 'digitization_artifact' | 'other'
export type MarkSeverity = 'unknown' | 'light' | 'moderate' | 'severe'

export interface PericiaMark {
  id: string
  image_id: string
  kind: MarkKind
  severity: MarkSeverity
  affects_text: boolean
  /** Pixels da imagem original — mesmo espaço das áreas. */
  polygon: [number, number][]
  notes: string
  origin: 'human' | 'migrated' | 'auto_suggestion'
  source_region_id: string | null
  created_by: string | null
  updated_at: string
  created_at: string
}

export interface PericiaPageSummary {
  page_id: string
  page_number: number | null
  filename: string | null
  examination: Pick<Examination, 'layout' | 'faces' | 'conservation' | 'status' | 'authenticity'> | null
  marks: number
}

export interface PericiaHistoryEntry {
  id: number
  entity: 'examination' | 'mark'
  entity_id: string
  operation: 'create' | 'update' | 'validate' | 'delete' | 'migrate'
  changed_by: string | null
  changed_at: string
  snapshot: Record<string, unknown>
}
