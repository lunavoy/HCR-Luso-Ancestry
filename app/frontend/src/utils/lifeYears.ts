import type { HistoricalDate } from './historicalDate'

export function compactYear(detail?: HistoricalDate | null, date?: string | null) {
  if (detail?.qualifier === 'broad') return null
  const year = (detail?.anchor ?? date)?.match(/^\d{4}/)?.[0]
  const end = detail?.qualifier === 'between' ? detail.end?.match(/^\d{4}/)?.[0] : null
  return year && end && end !== year ? `${year}–${end}` : year ?? null
}

export function formatLifeYears(birth?: string | number | null, death?: string | number | null, deceased = true) {
  if (death != null) return `${birth ?? ''}-${death}`
  if (!deceased) return birth == null ? '' : String(birth)
  return birth == null ? 'Falecido(a)' : `${birth}-Falecido(a)`
}
