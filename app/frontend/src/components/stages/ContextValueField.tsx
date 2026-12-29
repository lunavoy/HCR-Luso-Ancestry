import { useEffect, useRef, useState } from 'react'
import { apiDataService, personProfiles } from '../../services/dataService'
import { useAccount } from '../auth/AccountAccess'
import { createContextOccupation, searchContextOccupations, type ContextValueInput, type ContextValueKind } from '../../services/stageService'
import type { Place } from '../../types/domain'
import { ParishPicker, parishLabel } from './ParishPicker'

interface Choice { id: string; name: string }
const civilOptions = {
  single: 'Solteiro(a)', widowed: 'Viúvo(a)', married: 'Casado(a)',
  divorced: 'Divorciado(a)', separated: 'Separado(a)', other: 'Outro',
}

async function findChoices(kind: 'occupation' | 'person', query: string): Promise<Choice[]> {
  if (kind === 'occupation') return searchContextOccupations(query)
  const people = await personProfiles.search(query)
  return people.map(person => ({
    id: person.id,
    name: [person.name, person.birth_date, person.death_date].filter(Boolean).join(' · '),
  }))
}

function PersonById({ onChoose }: { onChoose: (person: Choice) => void }) {
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(0)
  useEffect(() => () => { request.current++ }, [])
  const code = input.trim().toUpperCase()
  const valid = /^(?:[A-Z0-9]{8}|[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12})$/.test(code)

  async function lookup() {
    if (!valid || loading) return
    const current = ++request.current
    setLoading(true)
    setError('')
    try {
      const person = await apiDataService.getPerson(code.length === 8 ? code : code.toLowerCase())
      if (current === request.current) onChoose({ id: person.id, name: `${person.name} · ${code}` })
    } catch (reason) {
      if (current === request.current) setError((reason as Error).message)
    } finally {
      if (current === request.current) setLoading(false)
    }
  }

  return <>
    <label>ID da pessoa
      <input value={input} maxLength={36} disabled={loading} autoCapitalize="characters" spellCheck={false}
        onChange={event => { setInput(event.target.value); setError('') }}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void lookup() } }} />
    </label>
    <button className="secondary-button" type="button" disabled={!valid || loading} onClick={() => void lookup()}>
      {loading ? 'Consultando…' : 'Consultar ID'}
    </button>
    {error && <p role="alert">{error}</p>}
  </>
}

function HistoricalParishForm({ search, onChoose }: { search: string; onChoose: (place: Place) => void }) {
  const [name, setName] = useState(search)
  const [successor, setSuccessor] = useState<Place>()
  const [year, setYear] = useState('')
  const [source, setSource] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const validYear = !year || (/^\d{1,4}$/.test(year) && Number(year) > 0)
  async function save() {
    if (!successor || !name.trim() || !source.trim() || !validYear || saving) return
    setSaving(true)
    setError('')
    try {
      const place = await apiDataService.createHistoricalParish({
        name: name.trim(), successor_id: successor.id, successor_year: year ? Number(year) : undefined,
        source_reference: source.trim(),
      })
      onChoose(place)
    } catch (reason) { setError((reason as Error).message) }
    finally { setSaving(false) }
  }

  return <details className="context-historical-parish" onToggle={event => {
    if (event.currentTarget.open && !name) setName(search.trim())
  }}>
    <summary>Cadastrar freguesia histórica</summary>
    <label>Nome histórico<input value={name} maxLength={160} onChange={event => setName(event.target.value)} /></label>
    <ParishPicker label="Buscar freguesia atual sucessora" currentOnly onChoose={setSuccessor}
      onQuery={() => setSuccessor(undefined)} />
    {successor && <p className="stage-muted">Sucessora selecionada · {parishLabel(successor)}</p>}
    <label>Ano da união, se conhecido<input type="number" min={1} max={9999} step={1} value={year} onChange={event => setYear(event.target.value)} /></label>
    <label>Fonte do vínculo<input value={source} maxLength={500} onChange={event => setSource(event.target.value)} /></label>
    {error && <p role="alert">{error}</p>}
    <button type="button" className="secondary-button" disabled={saving || !successor || !name.trim() || !source.trim() || !validYear}
      onClick={() => void save()}>{saving ? 'Cadastrando…' : 'Cadastrar e selecionar'}</button>
  </details>
}

function CatalogValue({ kind, value, onChange, bookPlace, priest }: {
  kind: 'occupation' | 'place' | 'person'
  value: ContextValueInput
  onChange: (value: ContextValueInput | null) => void
  bookPlace?: Choice
  priest?: boolean
}) {
  const { admin } = useAccount()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Choice[]>([])
  const [chosen, setChosen] = useState<Choice>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [personMode, setPersonMode] = useState('new')
  const searchEnabled = kind !== 'person' || personMode === 'name'
  const id = value.place_id ?? value.person_id ?? value.occupation_id
  useEffect(() => {
    if (kind === 'place' || !searchEnabled || query.trim().length < 2 || id) return
    let active = true
    const timer = window.setTimeout(() => {
      setLoading(true)
      setError('')
      void findChoices(kind, query.trim()).then(rows => {
        if (active) setResults(rows)
      }).catch((reason: Error) => {
        if (active) setError(reason.message)
      }).finally(() => { if (active) setLoading(false) })
    }, 230)
    return () => { active = false; window.clearTimeout(timer) }
  }, [id, kind, query, searchEnabled])

  function choose(item: Choice) {
    onChange(kind === 'person' ? { person_id: item.id }
      : kind === 'place' ? { place_id: item.id } : { occupation_id: item.id })
    setChosen(item)
  }

  const [occupationDescription, setOccupationDescription] = useState('')

  async function addOccupation() {
    setCreating(true)
    setError('')
    try { choose(await createContextOccupation(query.trim(), occupationDescription.trim())); setOccupationDescription('') }
    catch (reason) { setError((reason as Error).message) }
    finally { setCreating(false) }
  }

  return <fieldset>
    <legend>{kind === 'person' ? 'Pessoa vinculada' : kind === 'place' ? 'Freguesia do cadastro' : 'Profissão do catálogo'}</legend>
    {kind === 'person' && <label>Identidade
      <select value={personMode} onChange={event => {
        setPersonMode(event.target.value)
        setChosen(undefined)
        onChange(event.target.value === 'new' ? {} : null)
        setQuery('')
        setResults([])
        setLoading(false)
        setError('')
      }}>
        <option value="new">Criar pessoa pelo nome do trecho</option>
        <option value="id">Vincular pessoa pelo ID</option>
        <option value="name">Buscar pessoa por nome</option>
        {priest && <option value="scribe">Selecionar padre ou escriba</option>}
      </select>
    </label>}
    {kind === 'person' && personMode === 'new' && <label>Nome para o perfil
      <input value={value.new_person_name ?? ''} onChange={event => onChange({ new_person_name: event.target.value })}
        placeholder="Usar o nome do trecho" maxLength={250} />
    </label>}
    {kind === 'person' && personMode === 'scribe' && <PriestValue onChange={onChange} />}
    {id && chosen ? <div className="stage-actions">
      <span>{chosen.name}</span><button className="text-link" type="button" onClick={() => {
        onChange(kind === 'person' ? null : {}); setQuery(''); setResults([]); setLoading(false)
      }}>Trocar</button>
    </div> : personMode === 'id' ? <PersonById onChoose={choose} /> : searchEnabled && <>
      {kind === 'place' && bookPlace && <button className="secondary-button" type="button" onClick={() => choose(bookPlace)}>
        Usar freguesia do livro · {bookPlace.name}
      </button>}
      {kind === 'place' ? <>
        <ParishPicker label="Buscar freguesia" onQuery={setQuery}
          onChoose={place => choose({ id: place.id, name: parishLabel(place) })} />
        {admin && <HistoricalParishForm search={query} onChoose={place => choose({ id: place.id, name: parishLabel(place) })} />}
      </> : <>
      <label>{kind === 'person' ? 'Buscar pessoa por nome' : 'Buscar profissão'}
        <input type="search" value={query} maxLength={120} onChange={event => {
          setQuery(event.target.value); setResults([]); setLoading(false); setError('')
        }} />
      </label>
      {loading && <p role="status">Buscando…</p>}
      {results.length > 0 && <label>Resultado do cadastro
        <select value="" onChange={event => {
          const item = results.find(result => result.id === event.target.value)
          if (item) choose(item)
        }}>
          <option value="">Selecione…</option>
          {results.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
      {kind === 'occupation' && query.trim().length >= 2 && !results.some(item =>
        item.name.toLocaleLowerCase('pt') === query.trim().toLocaleLowerCase('pt')) &&
        <><label>Descrição da profissão<textarea value={occupationDescription} maxLength={600} onChange={event => setOccupationDescription(event.target.value)} /></label>
        <button className="secondary-button" type="button" disabled={creating || loading} onClick={() => void addOccupation()}>
          Cadastrar profissão “{query.trim()}”
        </button></>}
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
  </fieldset>
}

function PriestValue({ onChange }: { onChange: (value: ContextValueInput | null) => void }) {
  const [rows, setRows] = useState<import('../../types/domain').Scribe[]>([])
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [selected, setSelected] = useState('')
  useEffect(() => { apiDataService.listScribes().then(setRows).catch(e => setError(String(e))) }, [])
  return <fieldset><legend>Padre / Escriba</legend><label>Buscar no cadastro<input type="search" value={query} onChange={e => setQuery(e.target.value)} /></label>
    <select aria-label="Selecionar padre ou escriba" value={selected} onChange={e => {
      const id = e.target.value
      setSelected(id)
      onChange(null)
      if (id) apiDataService.scribePerson(id).then(person => onChange({ person_id: person.person_id })).catch(e => setError(String(e)))
    }}><option value="">Selecione…</option>{rows.filter(row => [row.name, ...(row.aliases ?? [])].join(' ').toLocaleLowerCase('pt').includes(query.toLocaleLowerCase('pt'))).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
    {error && <p role="alert">{error}</p>}</fieldset>
}

export function ContextValueField({ kind, value, onChange, bookPlace, priest }: {
  kind: ContextValueKind; value: ContextValueInput; onChange: (value: ContextValueInput | null) => void; bookPlace?: Choice; priest?: boolean
}) {
  if (kind === 'age') return <label>Idade no evento (anos)
    <input type="number" min={0} max={130} step={1} value={value.age_years ?? ''} onChange={event =>
      onChange({ age_years: event.target.value === '' ? undefined : Number(event.target.value) })} />
  </label>
  if (kind === 'civil_status') return <label>Estado civil no evento
    <select value={value.civil_status ?? ''} onChange={event => onChange({ civil_status: event.target.value })}>
      <option value="">Selecione o estado civil declarado…</option>
      {Object.entries(civilOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
  </label>
  if (kind === 'assertion') return <label>Informação declarada
    <select value={value.assertion_value ?? ''} onChange={event => onChange({ assertion_value: event.target.value ? event.target.value as 'yes' | 'no' : undefined })}>
      <option value="">Selecione…</option><option value="yes">Sim</option><option value="no">Não</option>
    </select>
  </label>
  return <CatalogValue kind={kind} value={value} onChange={onChange} bookPlace={bookPlace} priest={priest} />
}
