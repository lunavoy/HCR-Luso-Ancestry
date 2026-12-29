import { useEffect, useMemo, useRef, useState } from 'react'
import { GitCompareArrows, Lock, Search } from 'lucide-react'
import { useGeography } from './context'
import { badgeLabel, unitBadge, type TimeMode } from './shared'
import type { Place } from '../../types/domain'

const TIME_MODES: { value: TimeMode; label: string }[] = [
  { value: 'vigente', label: 'Vigente' },
  { value: 'pre2013', label: 'Pré-2013' },
  { value: 'linha', label: 'Linha do tempo' },
]

const MIN_YEAR = 1000
const MAX_YEAR = new Date().getFullYear()

export function GeographyContextBar({ mode = "all" }: { mode?: "all" | "time" | "search" }) {
  const {
    data, index, selectPlace, timeMode, setTimeMode, timelineYear, setTimelineYear,
    tab, compareCurrent, setCompareCurrent,
  } = useGeography()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (!boxRef.current?.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [])

  const matches = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('pt')
    if (q.length < 2) return []
    const seen = new Map<string, Place>()
    const variants = new Set((data.name_variants ?? []).filter(n=>n.name.toLocaleLowerCase('pt').includes(q)).map(n=>n.place_id))
    for (const place of data.places) {
      const haystack = `${place.name} ${(place.aliases ?? []).join(' ')}`.toLocaleLowerCase('pt')
      const variantHit = variants.has(place.id)
      if (haystack.includes(q) || variantHit) seen.set(place.id, place)
    }
    return Array.from(seen.values()).slice(0, 10)
  }, [query, data])

  const crumbOf = (place: Place) => index.currentChain(place)
    .filter(item => item.id !== place.id)
    .map(item => item.name).slice(-2).join(' › ')

  const choose = (place: Place) => {
    selectPlace(place.id)
    setQuery('')
    setOpen(false)
  }

  return (
    <div className="geo-context-strip">
      {mode !== "search" && <div className="geo-time" role="group" aria-label="Recorte temporal">
        <div className="geo-time-modes" role="group" aria-label="Período de referência">
          {TIME_MODES.filter(item => mode !== 'time' || item.value !== 'linha' || timeMode === 'linha').map(mode => {
            const locked = mode.value === 'linha'
            return (
              <button key={mode.value} type="button"
                aria-pressed={timeMode === mode.value}
                disabled={locked}
                className={timeMode === mode.value ? 'is-active' : ''}
                title={locked ? 'Linha do tempo — funcionalidade em desenvolvimento' : undefined}
                onClick={() => setTimeMode(mode.value)}>
                {locked && <Lock size={11} aria-hidden="true" />}{mode.label}
              </button>
            )
          })}
        </div>
        {timeMode === 'linha' && (
          <label className="geo-timeline">
            <input type="range" min={MIN_YEAR} max={MAX_YEAR} value={timelineYear}
              onChange={event => setTimelineYear(Number(event.target.value))} aria-label="Ano de referência" />
            <output className="mono">{timelineYear}</output>
          </label>
        )}
        {timeMode === 'pre2013' && tab === 'ficha' && (
          <button type="button" className={`geo-compare${compareCurrent ? ' is-active' : ''}`}
            aria-pressed={compareCurrent} title="Comparar com a vigência atual"
            onClick={() => setCompareCurrent(!compareCurrent)}>
            <GitCompareArrows size={13} aria-hidden="true" />
          </button>
        )}
      </div>}

      {mode !== "time" && <div className="geo-search" ref={boxRef}>
        <Search size={15} aria-hidden="true" />
        <input
          value={query}
          onChange={event => { setQuery(event.target.value); setOpen(true) }}
          onFocus={() => setOpen(true)}
          placeholder="Buscar território ou lugar…"
          aria-label="Busca territorial unificada"
          role="combobox" aria-expanded={open && matches.length > 0} aria-controls="geo-search-results"
        />
        {open && matches.length > 0 && (
          <div className="geo-search-results" id="geo-search-results" role="listbox">
            {matches.map(place => {
              const badge = unitBadge(place)
              const crumb = crumbOf(place)
              const showBadge = badge !== 'caop' ? badge : null
              return (
                <button key={place.id} type="button" role="option" aria-selected={false}
                  onClick={() => choose(place)}>
                  <span className="geo-search-name">{place.name}</span>
                  <span className="geo-search-meta">
                    {crumb && <span>{crumb}</span>}
                    {showBadge && <em className={`geo-badge badge-${showBadge}`}>{badgeLabel[showBadge]}</em>}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>}
    </div>
  )
}
