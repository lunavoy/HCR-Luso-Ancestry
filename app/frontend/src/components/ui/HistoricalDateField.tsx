import { DAY_PARTS, type DatePrecision, type HistoricalDateDraft } from '../../utils/historicalDate'
import '../../styles/historical-date.css'

const PRECISIONS: Record<DatePrecision, string> = { year: 'Ano', month: 'Mês e ano', day: 'Dia, mês e ano' }
const PLACEHOLDERS: Record<DatePrecision, string> = { year: 'AAAA', month: 'MM/AAAA', day: 'DD/MM/AAAA' }

function formatDateDigits(value: string, precision: DatePrecision) {
  const digits = value.replace(/\D/g, '').slice(0, { year: 4, month: 6, day: 8 }[precision])
  if (precision === 'year') return digits
  if (precision === 'month') return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits
  return digits.length > 4 ? `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`
    : digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits
}

export function HistoricalDateField({ label, value, onChange, required = false }: {
  label: string
  value: HistoricalDateDraft
  onChange: (value: HistoricalDateDraft) => void
  required?: boolean
}) {
  const change = (patch: Partial<HistoricalDateDraft>) => onChange({ ...value, ...patch })
  const calendar = (end: boolean) => {
    const precision = end ? value.endPrecision : value.precision
    const date = end ? value.end : value.date
    return <div className="historical-date-row">
      <label>{value.qualifier === 'between' ? end ? 'Precisão final' : 'Precisão inicial' : 'Precisão'}
        <select value={precision} onChange={event => {
          const next = event.target.value as DatePrecision
          const limit = { year: 1, month: 2, day: 3 }[next]
          const shortened = formatDateDigits(date, next).split('/').slice(-limit).join('/')
          change(end ? { endPrecision: next, end: shortened } : { precision: next, date: shortened })
        }}>
          {Object.entries(PRECISIONS).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
        </select>
      </label>
      <label>{value.qualifier === 'between' ? end ? 'Fim' : 'Início' : label}
        <input type="text" inputMode="numeric" pattern="[0-9]*"
          maxLength={PLACEHOLDERS[precision].length} placeholder={PLACEHOLDERS[precision]} value={date}
          onChange={event => {
            const next = formatDateDigits(event.target.value, precision)
            change(end ? { end: next } : { date: next })
          }} required />
      </label>
    </div>
  }
  const hoursKnown = value.timeKind && value.timeKind !== 'part'
  const clock = (end: boolean) => {
    const time = end ? value.endTime : value.time
    const update = (time: string) => change(end ? { endTime: time } : { time })
    return <label>{end ? 'Horário final' : value.hasEndTime ? 'Horário inicial' : 'Horário'}
      {value.timeKind === 'hour' ? <select required value={time.slice(0, 2)} onChange={event => update(event.target.value ? `${event.target.value}:00` : '')}>
        <option value="">Selecione</option>
        {Array.from({ length: 24 }, (_, hour) => {
          const text = String(hour).padStart(2, '0')
          return <option key={text} value={text}>{text}h</option>
        })}
      </select> : <input type="time" required step={value.timeKind === 'second' ? 1 : 60} value={time} onChange={event => update(event.target.value)} />}
    </label>
  }
  return <fieldset className="historical-date-field">
    <legend>{label}</legend>
    <label>Tipo de data
      <select value={value.qualifier} onChange={event => change({ qualifier: event.target.value as HistoricalDateDraft['qualifier'] })}>
        {!required && <option value="">Sem data</option>}
        <option value="on">Data conhecida</option>
        <option value="about">Por volta de</option>
        <option value="calculated">Data calculada</option>
        <option value="before">Antes de</option>
        <option value="after">Depois de</option>
        <option value="between">Entre duas datas</option>
        <option value="broad">Período amplo</option>
      </select>
    </label>
    {value.qualifier === 'broad' ? <label>Período
      <input value={value.description} placeholder="Década de 1850" maxLength={300} required
        onChange={event => change({ description: event.target.value })} />
    </label> : value.qualifier && <>
      {calendar(false)}
      {value.qualifier === 'between' && calendar(true)}
      {value.precision === 'day' && value.qualifier === 'on' && <>
        <label>Horário documentado
          <select value={value.timeKind} onChange={event => {
            const timeKind = event.target.value as HistoricalDateDraft['timeKind']
            const adapt = (time: string) => !time ? '' : timeKind === 'second' ? `${time.slice(0, 5)}:00` : time.slice(0, 5)
            change({ timeKind, time: adapt(value.time), endTime: adapt(value.endTime) })
          }}>
            <option value="">Sem horário</option>
            <option value="part">Parte do dia</option>
            <option value="hour">Hora</option>
            <option value="minute">Hora e minutos</option>
            <option value="second">Hora, minutos e segundos</option>
          </select>
        </label>
        {value.timeKind === 'part' && <label>Parte do dia
          <select value={value.dayPart} onChange={event => change({ dayPart: event.target.value as HistoricalDateDraft['dayPart'] })} required>
            <option value="">Selecione</option>
            {Object.entries(DAY_PARTS).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </select>
        </label>}
        {hoursKnown && <>
          <div className="historical-date-row">{clock(false)}{value.hasEndTime && clock(true)}</div>
          <label className="historical-date-check"><input type="checkbox" checked={value.approximate}
            onChange={event => change({ approximate: event.target.checked })} /> Horário aproximado</label>
          <label className="historical-date-check"><input type="checkbox" checked={value.hasEndTime}
            onChange={event => change({ hasEndTime: event.target.checked })} /> Há um horário final</label>
        </>}
      </>}
    </>}
  </fieldset>
}
