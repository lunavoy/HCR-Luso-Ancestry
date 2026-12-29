import type { VillageDate } from './types'
import { formatHistoricalDate, type HistoricalDate } from '../utils/historicalDate'
import { formatLifeYears } from '../utils/lifeYears'

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

/** "19 de janeiro de 1903, às 18h30" — só o que o assento traz. */
export function formatVillageDate(date: VillageDate | null | undefined, detail?: HistoricalDate | null): string | null {
  if (detail) return formatHistoricalDate(detail)
  if (!date) return null
  const parts: string[] = []
  if (date.day) parts.push(date.month ? `${date.day} de ${MONTHS[date.month - 1]}` : `dia ${date.day}`)
  else if (date.month) parts.push(MONTHS[date.month - 1])
  if (date.year) parts.push(parts.length ? `de ${date.year}` : String(date.year))
  let text = parts.join(' ')
  if (date.hour !== null && date.hour !== undefined) {
    const time = `~${String(date.hour).padStart(2, '0')}:${String(date.minute ?? 0).padStart(2, '0')}`
    text = text ? `${text}, às ${time}` : `às ${time}`
  }
  return text || null
}

export function lifeRange(birth: number | null, death: number | null, end?: number | null, estimated?: boolean): string {
  return formatLifeYears(birth, death ?? (end && estimated ? `c. ${end}` : null))
}

/** Velocidades da linha do tempo (segundos reais por ano). */
export const TIMELINE_SPEEDS = [
  { label: '1×', secondsPerYear: 4 },
  { label: '2×', secondsPerYear: 2 },
  { label: '4×', secondsPerYear: 1 },
]
