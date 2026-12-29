import { ScanLine } from 'lucide-react'
import type { Page } from '../../types/domain'

/** Segmentação pela IA de um livro: página segmentada = status diferente de "imported". */
export type SegmentationState = 'none' | 'partial' | 'all'
export type SegmentationFilterValue = 'any' | SegmentationState

export function bookSegmentation(pages: Page[], documentId: string) {
  const own = pages.filter(page => page.documentId === documentId)
  const segmented = own.filter(page => page.status !== 'imported' && page.status !== 'error').length
  const state: SegmentationState = !own.length || segmented === 0 ? 'none' : segmented === own.length ? 'all' : 'partial'
  return { segmented, total: own.length, state }
}

const OPTIONS: { value: SegmentationFilterValue; label: string }[] = [
  { value: 'any', label: 'Todos' },
  { value: 'all', label: 'Segmentados' },
  { value: 'partial', label: 'Em parte' },
  { value: 'none', label: 'Não segmentados' },
]

export function SegmentationFilter({ value, onChange }: { value: SegmentationFilterValue; onChange: (value: SegmentationFilterValue) => void }) {
  return <div className="chip-group" role="group" aria-label="Segmentação pela IA">
    <span className="chip-group-label"><ScanLine size={14} aria-hidden="true" /> IA</span>
    {OPTIONS.map(option => <button key={option.value} className="chip" type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>
}

export function SegmentationBadge({ segmented, total, state }: ReturnType<typeof bookSegmentation>) {
  const label = state === 'all' ? 'Segmentado' : state === 'partial' ? `${segmented} de ${total} segmentadas` : 'Não segmentado'
  return <span className={`badge ${state === 'all' ? 'tone-success' : state === 'partial' ? 'tone-warning' : ''}`} title="Páginas com contornos propostos pela IA"><ScanLine size={12} aria-hidden="true" /> {label}</span>
}
