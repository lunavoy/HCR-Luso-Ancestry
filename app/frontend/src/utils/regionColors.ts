import { annotationPalette as palette } from './annotationPalette'
import { markColor, PERICIA_PREFIX } from './periciaLabels'

// Cor indica o tipo visual; pertencimento documental exige associação explícita.
export const annotationColors = {
  record: palette.record, region: palette.region, line: palette.line, word: palette.word,
}
export const annotationFocusColor = palette.focus
export const annotationLineOutlineColor = palette.lineOutline
export const annotationLineOutlineFocusColor = palette.lineOutlineFocus
export const annotationDangerColor = palette.danger

const regionColors: Record<string, string> = {
  main_text: palette.gold, MainZone: palette.gold,
  heading: palette.ochre, header: palette.ochre, RunningTitleZone: palette.ochre,
  record_number: palette.honey, NumberingZone: palette.honey,
  page_number: palette.goldBright, folio_number: palette.goldBright,
  signature: palette.sage,
  marginal_note: palette.rose, margin_note: palette.rose, MarginTextZone: palette.rose,
  annotation: palette.pink, page_annotation: palette.pink,
  date_annotation: palette.sky,
  seal: palette.red, SealZone: palette.red,
  stamp: palette.terracotta, StampZone: palette.terracotta,
  unclassified: palette.gold, other: palette.gold,
}
const complementary = [palette.gold, palette.honey, palette.ochre, palette.sage, palette.sky, palette.rose, palette.pink, palette.red]
export function regionColor(regionType?: string): string {
  const key = (regionType ?? 'unclassified').trim() || 'unclassified'
  if (key.startsWith(PERICIA_PREFIX)) return markColor(key.slice(PERICIA_PREFIX.length))
  if (regionColors[key]) return regionColors[key]
  // Tipos personalizados conservam a cor ao reabrir a página ou trocar de tema.
  let hash = 5381
  for (const char of key) hash = ((hash << 5) + hash + char.charCodeAt(0)) >>> 0
  return complementary[hash % complementary.length]
}

export function contrastingText(color: string): string {
  const hex = color.replace('#', '')
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  const linear = [r, g, b].map(value => {
    const channel = value / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
  const darkLuminance = 0.0104 // Texto azul profundo #0D1A30.
  return (luminance + 0.05) / (darkLuminance + 0.05) >= 1.05 / (luminance + 0.05) ? '#0D1A30' : '#FFFFFF'
}
