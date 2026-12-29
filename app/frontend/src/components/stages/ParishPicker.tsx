import { useEffect, useId, useState } from 'react'
import { apiDataService } from '../../services/dataService'
import type { Place } from '../../types/domain'

export function parishLabel(place: Place) {
  return [place.name, place.concelho_name, place.distrito_name,
    place.kind === 'freguesia' ? 'histórica' : null].filter(Boolean).join(' · ')
}

export function ParishPicker({ label, currentOnly = false, onChoose, onQuery }: {
  label: string; currentOnly?: boolean; onChoose: (place: Place) => void; onQuery?: (text: string) => void
}) {
  const listId = useId()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [results, setResults] = useState<Place[]>([])
  const [activeIndex, setActiveIndex] = useState(-1)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    let active = true
    const timer = window.setTimeout(() => {
      const term = query.trim()
      const current = apiDataService.listPlaces(term, 'freguesia_atual', 15)
      const historical = currentOnly ? Promise.resolve([]) : apiDataService.listPlaces(term, 'freguesia', 15)
      void Promise.all([historical, current]).then(groups => {
        if (active) setResults(groups.flat())
      }).catch((reason: Error) => {
        if (active) setError(reason.message)
      }).finally(() => { if (active) setLoading(false) })
    }, 230)
    return () => { active = false; window.clearTimeout(timer) }
  }, [currentOnly, open, query])
  useEffect(() => {
    if (open && activeIndex >= 0) {
      document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIndex, listId, open])

  const choose = (place: Place) => {
    setQuery(parishLabel(place))
    setOpen(false)
    onChoose(place)
  }
  const start = () => {
    setOpen(true)
    setLoading(true)
    setResults([])
    setActiveIndex(-1)
    setError('')
  }
  return <div className="context-parish-picker">
    <label htmlFor={`${listId}-input`}>{label}</label>
    <input id={`${listId}-input`} value={query} type="search" role="combobox" autoComplete="off" maxLength={160}
      aria-expanded={open} aria-controls={open ? listId : undefined} aria-autocomplete="list"
      aria-activedescendant={open && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
      onFocus={start} onClick={() => { if (!open) start() }} onBlur={() => setOpen(false)}
      onChange={event => {
        setQuery(event.target.value)
        onQuery?.(event.target.value)
        start()
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') { setOpen(false); return }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          if (!open) { start(); return }
          if (!results.length) return
          setActiveIndex(index => Math.max(0, Math.min(results.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))))
        } else if (event.key === 'Enter' && open && results[activeIndex]) {
          event.preventDefault()
          choose(results[activeIndex])
        }
      }} />
    {open && <div className="context-parish-menu">
      <ul id={listId} role="listbox" aria-label={label}>
        {results.map((place, index) => <li id={`${listId}-${index}`} key={place.id} role="option"
          aria-selected={activeIndex === index} onMouseDown={event => event.preventDefault()}
          onMouseEnter={() => setActiveIndex(index)} onClick={() => choose(place)}>{parishLabel(place)}</li>)}
      </ul>
      {loading && <p role="status">Buscando…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && results.length === 0 && <p role="status">Nenhuma freguesia encontrada.</p>}
    </div>}
  </div>
}
