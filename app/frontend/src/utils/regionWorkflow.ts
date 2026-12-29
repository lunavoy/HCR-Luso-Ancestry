import type { Annotation } from '../types/domain'

// Componentes continuam no acervo: a primeira passagem mostra só áreas gerais.
const components = new Set([
  'main_text','page_number','folio_number','record_number','heading','signature',
  'seal','stamp','marginal_note','margin_note','annotation','date_annotation',
  'page_heading','page_annotation','NumberingZone','StampZone','SealZone',
  'MarginTextZone','RunningTitleZone','QuireMarksZone','DropCapitalZone',
])
export function visibleInRegionPass(annotation: Annotation, phase: 1 | 2, all:Annotation[]=[]): boolean {
  if (!['region','record'].includes(annotation.type)) return false
  const unit=annotation.recordId??(annotation.type==='record'?annotation.id:undefined)
  const primaryOnly=annotation.regionType==='main_text'&&unit&&!all.some(a=>a.type==='record'&&a.regionType!=='main_text'&&(a.recordId??a.id)===unit)
  return phase === 2 || (!annotation.parentId && (!components.has(annotation.regionType ?? '')||Boolean(primaryOnly)))
}
