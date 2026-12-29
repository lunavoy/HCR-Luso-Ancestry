export type DatePrecision = 'year' | 'month' | 'day'
export type DateQualifier = 'on' | 'before' | 'after' | 'between' | 'about' | 'calculated' | 'broad'
export type DayPart = 'morning' | 'afternoon' | 'evening' | 'night' | 'dawn'
export type TimePrecision = 'hour' | 'minute' | 'second'

export interface HistoricalDate {
  anchor?: string | null
  precision?: DatePrecision | null
  qualifier?: DateQualifier | null
  end?: string | null
  end_precision?: DatePrecision | null
  description?: string | null
  day_part?: DayPart | null
  time?: string | null
  time_precision?: TimePrecision | null
  time_approximate?: boolean | null
  time_end?: string | null
}

export interface BirthEstimate {
  basis?: 'childbirth' | 'death_age' | 'record_age' | 'minimum_age'
  detail: HistoricalDate
  sources: { record_id: string; mention_id: string; age_years: number }[]
}

export const DAY_PARTS: Record<DayPart, string> = {
  dawn: 'de madrugada', morning: 'pela manhã', afternoon: 'à tarde', evening: 'ao anoitecer', night: 'à noite',
}

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

function dateText(anchor?: string | null, precision: DatePrecision = 'day'): string | null {
  const date = anchor?.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!date) return null
  const [, year, month, day] = date
  if (precision === 'year') return year
  const monthName = MONTHS[Number(month) - 1]
  if (!monthName) return null
  return `${precision === 'day' ? `${Number(day)} de ` : ''}${monthName} de ${year}`
}

export function formatHistoricalDate(detail?: HistoricalDate | null, legacyDate?: string | null, legacyTime?: string | null): string | null {
  if (detail?.qualifier === 'broad') return detail.description ?? null
  const beginning = dateText(detail?.anchor ?? legacyDate, detail?.precision ?? 'day')
  if (!beginning) return null
  const qualifier = detail?.qualifier ?? 'on'
  const end = qualifier === 'between' ? dateText(detail?.end, detail?.end_precision ?? detail?.precision ?? 'day') : null
  const labels = { before: 'Antes de ', after: 'Depois de ', about: 'Por volta de ', calculated: 'Calculado: ' }
  const date = end ? `Entre ${beginning} e ${end}` : `${qualifier in labels ? labels[qualifier as keyof typeof labels] : ''}${beginning}`
  const time = (detail?.precision ?? 'day') === 'day' && qualifier === 'on'
    ? detail?.time ?? legacyTime : null
  const length = detail?.time_precision === 'second' ? 8 : 5
  const approximate = (detail?.time_approximate ?? !!legacyTime) ? '~' : ''
  if (time) {
    const displayTime = (value: string) => detail?.time_precision === 'hour'
      ? `${approximate}${Number(value.slice(0, 2))}h`
      : `${approximate}${value.slice(0, length)}`
    return detail?.time_end ? `${date}, das ${displayTime(time)} às ${displayTime(detail.time_end)}` : `${date}, às ${displayTime(time)}`
  }
  return detail?.day_part ? `${date}, ${DAY_PARTS[detail.day_part]}` : date
}

export interface HistoricalDateDraft {
  qualifier: DateQualifier | ''
  precision: DatePrecision
  date: string
  endPrecision: DatePrecision
  end: string
  description: string
  dayPart: DayPart | ''
  timeKind: TimePrecision | 'part' | ''
  time: string
  approximate: boolean
  hasEndTime: boolean
  endTime: string
}

function editableDate(value?: string | null, precision: DatePrecision = 'day'): string {
  return value ? value.split('-').slice(0, { year: 1, month: 2, day: 3 }[precision]).reverse().join('/') : ''
}

export function historicalDateDraft(detail?: HistoricalDate | null, legacyDate?: string | null, required = false): HistoricalDateDraft {
  const precision = detail?.precision ?? 'day'
  const endPrecision = detail?.end_precision ?? precision
  return {
    qualifier: detail?.qualifier ?? (legacyDate || required ? 'on' : ''),
    precision, date: editableDate(detail?.anchor ?? legacyDate, precision),
    endPrecision, end: editableDate(detail?.end, endPrecision), description: detail?.description ?? '',
    dayPart: detail?.day_part ?? '', timeKind: detail?.time ? detail.time_precision ?? 'minute' : detail?.day_part ? 'part' : '',
    time: detail?.time?.slice(0, detail.time_precision === 'second' ? 8 : 5) ?? '', approximate: detail?.time_approximate ?? true,
    hasEndTime: !!detail?.time_end, endTime: detail?.time_end?.slice(0, detail.time_precision === 'second' ? 8 : 5) ?? '',
  }
}

function daysInMonth(year: string, month: string): number {
  const leap = Number(year) % 4 === 0 && (Number(year) % 100 !== 0 || Number(year) % 400 === 0)
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][Number(month) - 1]
}

function anchor(input: string, precision: DatePrecision): string | undefined {
  const value = input.trim()
  const parts = value.split('/')
  const expected = { year: 1, month: 2, day: 3 }[precision]
  if (parts.length !== expected || !/^\d{4}$/.test(parts[expected - 1]) || parts.slice(0, -1).some(part => !/^\d{1,2}$/.test(part))) return
  const [year, month = '01', day = '01'] = parts.reverse()
  if (Number(year) < 1 || Number(month) < 1 || Number(month) > 12 || Number(day) < 1) return
  if (Number(day) > daysInMonth(year, month)) return
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
}

/** null representa data ausente. undefined indica preenchimento incompleto ou inválido. */
export function historicalDateValue(draft: HistoricalDateDraft): HistoricalDate | null | undefined {
  const { qualifier, precision, endPrecision, timeKind } = draft
  if (!qualifier) return null
  if (qualifier === 'broad') return draft.description.trim() ? { qualifier, description: draft.description.trim() } : undefined
  const start = anchor(draft.date, precision)
  if (!start) return
  const date: HistoricalDate = { qualifier, anchor: start, precision }
  if (qualifier === 'between') {
    const end = anchor(draft.end, endPrecision)
    if (!end) return
    const [year, month] = end.split('-')
    const latest = endPrecision === 'year' ? `${year}-12-31`
      : endPrecision === 'month' ? `${year}-${month}-${daysInMonth(year, month)}` : end
    if (start > latest) return
    return { ...date, end, end_precision: endPrecision }
  }
  if (precision !== 'day' || qualifier !== 'on' || !timeKind) return date
  if (timeKind === 'part') return draft.dayPart ? { ...date, day_part: draft.dayPart } : undefined
  const normalizeTime = (value: string) => {
    const reading = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value)
    if (!reading) return
    const [, hours, minutes, seconds = '00'] = reading
    return `${hours}:${timeKind === 'hour' ? '00' : minutes}${timeKind === 'second' ? `:${seconds}` : ''}`
  }
  const time = normalizeTime(draft.time)
  const timeEnd = draft.hasEndTime ? normalizeTime(draft.endTime) : undefined
  if (!time || (draft.hasEndTime && (!timeEnd || time >= timeEnd))) return
  return { ...date, time, time_precision: timeKind, time_approximate: draft.approximate, time_end: timeEnd }
}
