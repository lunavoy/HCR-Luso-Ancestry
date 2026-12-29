import type { ExaminationFields, LeafKind, MarkKind, MarkSeverity, PericiaFace, PericiaMark } from '../types/pericia'
import type { Annotation } from '../types/domain'
import { annotationPalette as palette } from './annotationPalette'

export const layoutLabels: Record<ExaminationFields['layout'], string> = {
  unknown: 'Não confirmado', single_face: 'Uma página', spread: 'Livro aberto — duas páginas',
  partial: 'Parte de uma página', detail: 'Detalhe ampliado',
}
export const sideLabels: Record<PericiaFace['side'], string> = { unknown: 'Não confirmado', recto: 'Frente (recto)', verso: 'Verso' }
export const leafKindLabels: Record<LeafKind, string> = {
  unknown: 'Não classificada', leaf: 'Folha do miolo', cover: 'Capa', inner_cover: 'Contracapa interna',
  back_cover: 'Contracapa', flyleaf: 'Folha de guarda', title_page: 'Folha de rosto / termo',
  annotation: 'Folha de anotação', loose: 'Papel solto / avulso', insert: 'Documento inserido',
  blank: 'Folha em branco', other: 'Outro',
}
export const contentLabels: Record<PericiaFace['content'], string> = { unknown: 'Não confirmado', written: 'Com escrita', blank: 'Em branco' }
export const materialLabels: Record<ExaminationFields['support_material'], string> = {
  unknown: 'Não determinado', paper: 'Papel', parchment: 'Pergaminho', card: 'Cartão / cartolina', other: 'Outro',
}
export const conservationLabels: Record<ExaminationFields['conservation'], string> = {
  unknown: 'Não avaliado', good: 'Bom', fair: 'Razoável', poor: 'Mau', critical: 'Crítico',
}
export const legibilityImpactLabels: Record<ExaminationFields['legibility_impact'], string> = {
  unknown: 'Não avaliado', none: 'Sem impacto', partial: 'Prejudica parte do texto', severe: 'Prejudica muito o texto',
}
export const authenticityLabels: Record<ExaminationFields['authenticity'], string> = {
  unverified: 'Não verificada', original: 'Original', certified_copy: 'Cópia autenticada / pública-forma',
  copy: 'Cópia simples', reproduction: 'Reprodução (fotocópia, microfilme)', doubtful: 'Duvidosa',
}
export const digitizationLabels: Record<ExaminationFields['digitization_quality'], string> = {
  unknown: 'Não avaliada', good: 'Boa', acceptable: 'Aceitável', poor: 'Deficiente',
}
export const markKindGroups: { label: string; kinds: Partial<Record<MarkKind, string>> }[] = [
  { label: 'Perda e rasgo do suporte', kinds: { tear: 'Rasgo', hole: 'Furo / perda de papel', insect_damage: 'Dano por insetos', damage: 'Dano não especificado' } },
  { label: 'Manchas e alterações', kinds: { stain: 'Mancha', water_damage: 'Dano por água', foxing: 'Manchas de oxidação (foxing)', mold: 'Fungos / bolor', ink_corrosion: 'Corrosão da tinta', fading: 'Tinta esmaecida' } },
  { label: 'Escrita e intervenções', kinds: { bleed_through: 'Escrita visível do outro lado', erasure: 'Rasura / raspagem', repair: 'Restauro / remendo', adhesive: 'Fita ou cola' } },
  { label: 'Estrutura da folha', kinds: { page_surface: 'Área da página', margin: 'Margem', gutter: 'Dobra / união do livro', fold: 'Vinco / dobra', ruling: 'Pautado / linhas-guia', watermark: 'Marca d’água' } },
  { label: 'Imagem', kinds: { digitization_artifact: 'Marca da digitalização', other: 'Outra característica' } },
]
export const markKindLabels = Object.assign({}, ...markKindGroups.map(group => group.kinds)) as Record<MarkKind, string>
export const severityLabels: Record<MarkSeverity, string> = { unknown: 'Não avaliada', light: 'Leve', moderate: 'Moderada', severe: 'Grave' }

const markColors: Record<MarkKind, string> = {
  tear: palette.red, hole: palette.red, insect_damage: palette.red, damage: palette.red,
  stain: palette.terracotta, water_damage: palette.sky, foxing: palette.terracotta, mold: palette.sage,
  ink_corrosion: palette.rose, fading: palette.honey,
  bleed_through: palette.pink, erasure: palette.rose, repair: palette.green, adhesive: palette.ochre,
  page_surface: palette.goldBright, margin: palette.honey, gutter: palette.ochre, fold: palette.ochre,
  ruling: palette.sage, watermark: palette.blue, digitization_artifact: palette.sky, other: palette.gold,
}
/** Prefixo que separa marcas da Perícia das áreas ao reutilizar o PageCanvas. */
export const PERICIA_PREFIX = 'pericia:'
export const markColor = (kind: string) => markColors[kind as MarkKind] ?? palette.gold

/** Adapta a marca ao PageCanvas (mesmo sistema de polígonos) sem torná-la área documental. */
export function markToAnnotation(mark: PericiaMark, index: number): Annotation {
  return {
    id: mark.id, pageId: mark.image_id, type: 'region', readingOrder: index + 1,
    polygon: mark.polygon.map(([x, y]) => ({ x, y })), status: 'pending',
    regionType: `${PERICIA_PREFIX}${mark.kind}`, displayLabel: markKindLabels[mark.kind] ?? mark.kind, origin: mark.origin,
  }
}

export const emptyExamination = (): ExaminationFields => ({
  layout: 'unknown', faces: [{ position: 'single', side: 'unknown', leaf_kind: 'unknown', content: 'unknown' }],
  support_material: 'unknown', conservation: 'unknown', legibility_impact: 'unknown', authenticity: 'unverified',
  digitization_quality: 'unknown', support_notes: '', condition_notes: '', margin_notes: '', technical_notes: '', validity_notes: '',
})
export const examinationFields = (value: ExaminationFields): ExaminationFields => ({
  layout: value.layout, faces: value.faces.map(face => ({ ...face })), support_material: value.support_material,
  conservation: value.conservation, legibility_impact: value.legibility_impact, authenticity: value.authenticity,
  digitization_quality: value.digitization_quality, support_notes: value.support_notes, condition_notes: value.condition_notes,
  margin_notes: value.margin_notes, technical_notes: value.technical_notes, validity_notes: value.validity_notes,
})
