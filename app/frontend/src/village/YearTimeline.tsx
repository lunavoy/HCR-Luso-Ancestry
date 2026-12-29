import { ChevronLeft, ChevronRight, Pause, Play, X } from 'lucide-react'
import { TIMELINE_SPEEDS, formatVillageDate } from './format'
import type { ParishEvent } from './types'

interface Props {
  year: number
  min: number
  max: number
  playing: boolean
  speed: number
  event: ParishEvent | null
  onYear(year: number): void
  onPlaying(playing: boolean): void
  onSpeed(speed: number): void
  onClearEvent(): void
}

/**
 * Linha do tempo da vila: só o ano. A data exata (e a hora, quando o assento
 * a traz) aparece apenas quando a pessoa escolhe ver um evento acontecer.
 */
export function YearTimeline({ year, min, max, playing, speed, event, onYear, onPlaying, onSpeed, onClearEvent }: Props) {
  const clamp = (value: number) => Math.min(max, Math.max(min, value))
  const dateLabel = event ? formatVillageDate(event.date, event.date_detail) : null
  return (
    <div className="village-timeline-dock">
      {event && <section className="village-event-card" aria-live="polite">
        <div>
          <span className="badge info">{event.type_label}</span>
          <strong>{event.label}</strong>
          <p>{dateLabel ?? (event.year || 'Data desconhecida')}</p>
          {event.extra_dates.map(extra => {
            const text = formatVillageDate(extra.date, extra.date_detail)
            return text ? <p key={extra.label}>{extra.label}: {text}</p> : null
          })}
        </div>
        <button type="button" className="icon-button small" onClick={onClearEvent} aria-label="Fechar evento"><X size={16} /></button>
      </section>}
      <div className="village-timeline" role="group" aria-label="Linha do tempo">
        <button type="button" className="icon-button" onClick={() => onPlaying(!playing)} aria-label={playing ? 'Pausar' : 'Fazer o tempo passar'}>
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <div className="village-year-stepper">
          <button type="button" onClick={() => onYear(clamp(year - 1))} disabled={year <= min} aria-label="Ano anterior"><ChevronLeft size={16} /></button>
          <output aria-live="polite">{year}</output>
          <button type="button" onClick={() => onYear(clamp(year + 1))} disabled={year >= max} aria-label="Ano seguinte"><ChevronRight size={16} /></button>
        </div>
        <div className="village-range">
          <span>{min}</span>
          <input type="range" min={min} max={max} value={clamp(year)} aria-label="Ano"
            onChange={e => onYear(Number(e.target.value))} />
          <span>{max}</span>
        </div>
        <div className="segmented" role="group" aria-label="Velocidade">
          {TIMELINE_SPEEDS.map((option, index) => (
            <button key={option.label} type="button" aria-pressed={speed === index} onClick={() => onSpeed(index)}>{option.label}</button>
          ))}
        </div>
      </div>
    </div>
  )
}
