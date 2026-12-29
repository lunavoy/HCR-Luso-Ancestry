import { useId, useMemo, useRef, useState } from 'react'
import { MapPin, Search } from 'lucide-react'
import type { VillagePlace } from './types'

const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/**
 * Pesquisa de freguesia. A lista vem do backend e só tem locais com pessoas
 * que aparecem em assentos reais.
 */
export function VillageSearch({ places, currentId, onSelect }: {
  places: VillagePlace[] | null; currentId: string | null; onSelect(id: string): void
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const current = places?.find(p => p.id === currentId) ?? null

  const matches = useMemo(() => {
    const q = fold(query.trim())
    const list = places ?? []
    if (!q) return list
    return list.filter(p => [p.name, p.freguesia, p.parent_name].some(text => text && fold(text).includes(q)))
  }, [places, query])

  const choose = (place: VillagePlace) => {
    onSelect(place.id)
    setQuery('')
    setOpen(false)
    inputRef.current?.blur()
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActive(i => Math.min(i + 1, matches.length - 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => Math.max(i - 1, 0)) }
    else if (event.key === 'Enter' && open && matches[active]) { event.preventDefault(); choose(matches[active]) }
    else if (event.key === 'Escape') { setOpen(false); setQuery('') }
  }

  return (
    <div className="village-search">
      <label htmlFor={`${listId}-input`}>Freguesia</label>
      <div className="village-search-field">
        <Search size={16} aria-hidden="true" />
        <input id={`${listId}-input`} ref={inputRef} type="search" role="combobox" autoComplete="off"
          aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={open && matches[active] ? `${listId}-${matches[active].id}` : undefined}
          placeholder={current ? current.name : places ? 'Escreva o nome da freguesia' : 'Carregando…'}
          value={query} disabled={!places}
          onChange={event => { setQuery(event.target.value); setOpen(true); setActive(0) }}
          onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKeyDown} />
      </div>
      {open && places && <ul className="village-search-results menu-panel" id={listId} role="listbox" aria-label="Freguesias encontradas">
        {matches.length === 0 && <li className="village-search-empty">Nenhuma freguesia com registos reais encontrada.</li>}
        {matches.map((place, index) => <li key={place.id} id={`${listId}-${place.id}`} role="option"
          aria-selected={place.id === currentId} className={index === active ? 'is-active' : ''}
          onMouseDown={event => { event.preventDefault(); choose(place) }} onMouseEnter={() => setActive(index)}>
          <MapPin size={15} aria-hidden="true" />
          <span>
            <strong>{place.name}</strong>
            <small>
              {place.freguesia && place.freguesia !== place.name ? `Freguesia de ${place.freguesia} · ` : ''}
              {place.parent_name ? `${place.parent_name} · ` : ''}
              {place.persons} {place.persons === 1 ? 'pessoa' : 'pessoas'}
            </small>
          </span>
        </li>)}
      </ul>}
    </div>
  )
}
