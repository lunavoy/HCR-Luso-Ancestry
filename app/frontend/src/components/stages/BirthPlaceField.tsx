import { useEffect, useState } from 'react'
import { useAccount } from '../auth/AccountAccess'
import { apiDataService } from '../../services/dataService'
import type { Place } from '../../types/domain'

interface Choice { id: string; name: string }
const birthKinds = new Set(['freguesia', 'freguesia_atual', 'aldeia', 'lugar', 'concelho', 'concelho_atual'])

export function BirthPlaceField({ value, onChoose, onCreate, label = 'Local de nascimento', bookPlace, parishOnly = false, includeCemeteries = false }: {
  value?: Choice
  label?: string
  bookPlace?: Choice
  onChoose: (place?: Choice) => void
  onCreate?: (query: string) => void
  parishOnly?: boolean
  includeCemeteries?: boolean
}) {
  const { admin } = useAccount()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Place[]>([])
  const [status, setStatus] = useState('')

  useEffect(() => {
    if (value || query.trim().length < 2) return
    let current = true
    const timer = window.setTimeout(() => {
      const name = query.trim()
      const localitySearch = apiDataService.listPlaces(name, parishOnly ? 'paroquia' : '', 20)
      const search = includeCemeteries
        ? Promise.all([apiDataService.listPlaces(name, 'cemiterio', 20), localitySearch]).then(([cemeteries, localities]) =>
            [...cemeteries, ...localities.filter(place => place.kind !== 'cemiterio')])
        : localitySearch
      search.then(places => {
        if (!current) return
        const matches = parishOnly ? places : places.filter(place => birthKinds.has(place.kind) || (includeCemeteries && place.kind === 'cemiterio'))
        setResults(matches)
        setStatus(matches.length ? '' : 'Nenhum lugar encontrado.')
      }).catch((error: Error) => {
        if (current) setStatus(error.message)
      })
    }, 250)
    return () => { current = false; window.clearTimeout(timer) }
  }, [query, value, parishOnly, includeCemeteries])

  return <fieldset>
    <legend>{label}</legend>
    {value ? <div className="context-identified-place">
      <strong>{value.name}</strong>
      <button className="text-link" type="button" onClick={() => onChoose()}>Trocar</button>
    </div> : <>
      <label>{parishOnly ? 'Buscar igreja ou paróquia' : 'Buscar lugar'}
        <input value={query} onChange={event => {
          const next = event.target.value
          setQuery(next)
          setResults([])
          setStatus(next.trim().length >= 2 ? 'Buscando…' : '')
        }} placeholder={parishOnly ? 'Nome ou código da paróquia' : 'Nome do lugar, da aldeia ou da freguesia'} />
      </label>
      {status && <small role="status">{status}</small>}
      {bookPlace && <button className="text-link" type="button" onClick={() => onChoose(bookPlace)}>
        Usar freguesia do livro · {bookPlace.name}
      </button>}
      {results.length > 0 && <ul className="context-birth-place-results">{results.map(place => {
        const name = [...new Set([place.name, place.aldeia_name, place.freguesia_name, place.concelho_name, place.distrito_name].filter(Boolean))].join(', ')
        return <li key={place.id}><button className="text-link" type="button" onClick={() => onChoose({ id: place.id, name })}>
          {name}
        </button></li>
      })}</ul>}
      {admin && onCreate && <button className="secondary-button" type="button" onClick={() => onCreate(query.trim())}>Cadastrar novo lugar</button>}
    </>}
  </fieldset>
}
