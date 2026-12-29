import type { Point } from './domain'

export interface GlyphGeometry {
  kind: 'rectangle' | 'polygon'
  points: Point[]
  strokes: Point[][]
}
export interface PaleographicLabel {
  character: string
  reading: 'identified' | 'uncertain' | 'unknown'
  category: 'letter' | 'diacritic' | 'abbreviation' | 'ligature' | 'symbol' | 'unknown'
  variant: string
  position: 'initial' | 'medial' | 'final' | 'isolated' | 'unknown'
  legibility: 'good' | 'partial' | 'illegible' | 'unknown'
  notes: string
}
export interface GlyphImage {
  id: string; kind: 'original' | 'grayscale' | 'contrast' | 'binarized' | 'mask'
  url: string; sha256: string; width: number; height: number; pixel_bounds: number[]
}
export interface Glyph {
  id: string; page_id: string; line_id: string | null; word_id: string | null
  source_sha256: string; image_width: number; image_height: number
  revision: number; status: 'draft' | 'validated'
  created_by: string; updated_by: string; created_at: string; updated_at: string
  validated_by: string | null; validated_at: string | null
  geometry: GlyphGeometry
  label: PaleographicLabel & { unicode?: string[] }
  images: GlyphImage[]
  source_snapshot: {
    document_id: string; page_id: string; line_id: string; line_polygon: number[][]
    transcriptions: { id: string; text: string; source: string; model_name?: string; confidence?: number }[]
  }
}
export interface GlyphRevision {
  revision: number; operation: string; changed_by: string; changed_at: string
  snapshot: { glyph: Glyph; geometry: GlyphGeometry; label: PaleographicLabel }
}
export const emptyLabel: PaleographicLabel = {
  character: '', reading: 'unknown', category: 'unknown', variant: '',
  position: 'unknown', legibility: 'unknown', notes: '',
}
