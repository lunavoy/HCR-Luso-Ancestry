import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { ArrowLeft, ArrowRight, CalendarRange, Star } from 'lucide-react'
import { Link } from 'react-router-dom'
import { requestApi } from '../../services/dataService'
import type { GenealogyBranch, GenealogyPerson } from '../../services/genealogyService'
import type { PersonLifeEvent, PersonProfile } from '../../types/domain'
import { formatLifeYears } from '../../utils/lifeYears'
import './family-timeline.css'

type Life = GenealogyPerson & { lifespan_end?: number | null; lifespan_estimated?: boolean }
type Generation = 'focus' | 'parent' | 'grandparent' | 'parish'
type Parish = { parish: { id: string; name: string } | null; people: Life[] }
const getYear = (date?: string | null) => Number(date?.slice(0, 4)) || null
const pageSize = 25

export function FamilyTimeline({ profile, branch, eventSelection }: {
  profile: PersonProfile; branch?: GenealogyBranch; eventSelection?: { event: PersonLifeEvent; click: number }
}) {
  const [mode, setMode] = useState<'family' | 'selection' | 'parish'>('family')
  const [parish, setParish] = useState<Parish>()
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [page, setPage] = useState(0)
  const [query, setQuery] = useState('')
  const chartRef = useRef<HTMLDivElement>(null)
  const markerRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const chart = chartRef.current
    const marker = markerRef.current
    if (!eventSelection || !chart || !marker) return
    const offset = marker.getBoundingClientRect().left - chart.getBoundingClientRect().left
    chart.scrollBy({ left: offset - chart.clientWidth * .65,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }, [eventSelection])
  useEffect(() => {
    if (mode === 'family' || parish) return
    let active = true
    setError('')
    void requestApi(`/persons/${profile.id}/parish-timeline`).then((result: Parish) => {
      if (active) setParish(result)
    }).catch((reason: Error) => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [profile.id, mode, parish])

  const family = new Map<string, { person: Life; role: string; generation: Generation }>()
  const add = (person: Life, role: string, generation: Generation) => {
    if (!family.has(person.id)) family.set(person.id, { person, role, generation })
  }
  add({ ...branch?.person, ...profile, birth_estimate: profile.birth_estimate ?? branch?.person.birth_estimate },
    profile.appearances.some(entry => entry.record_type === 'baptism' && entry.role === 'referred') ? 'Batizado' : 'Pessoa do perfil', 'focus')
  const parents = branch?.parent_sets.flatMap(set => set.parents) ?? []
  parents.forEach(link => add(link.person, link.role === 'mother' ? 'Mãe' : link.role === 'father' ? 'Pai' : 'Progenitor', 'parent'))
  for (const parent of parents) {
    for (const set of branch?.ancestor_preview?.[parent.person.id] ?? [])
      for (const link of set.parents) {
        const role = link.role === 'mother'
          ? parent.role === 'mother' ? 'Avó materna' : parent.role === 'father' ? 'Avó paterna' : 'Avó'
          : link.role === 'father'
            ? parent.role === 'mother' ? 'Avô materno' : parent.role === 'father' ? 'Avô paterno' : 'Avô'
            : 'Ascendente'
        add(link.person, role, 'grandparent')
      }
  }
  const candidates = (parish?.people ?? []).filter(person => !family.has(person.id))
  const comparisons = mode === 'parish' ? candidates : mode === 'selection' ? candidates.filter(person => selected.includes(person.id)) : []
  const familyRows = [...family.values()].sort((a, b) => {
    const order = { grandparent: 0, parent: 1, focus: 2, parish: 3 }
    return order[a.generation] - order[b.generation]
  })
  const allRows = [...familyRows, ...comparisons.map(person => ({ person, role: 'Freguesia', generation: 'parish' as const }))].map(({ person, role, generation }) => {
    const start = getYear(person.birth_date_detail?.anchor ?? person.birth_date ?? person.birth_estimate?.detail.anchor)
    const death = getYear(person.death_date_detail?.anchor ?? person.death_date)
    const end = death ?? getYear(person.death_before) ?? getYear(person.death_estimate?.detail.anchor) ?? person.lifespan_end ??
      (start !== null ? start + 80 : null)
    return { person, role, generation, start, end, estimated: death === null && end !== null && !person.death_before }
  })
  const event = eventSelection?.event
  const eventYear = event?.year ?? getYear(event?.date_detail?.anchor ?? event?.date)
  const years = [...allRows.flatMap(row => [row.start, row.end]), eventYear].filter((year): year is number => year !== null)
  const earliest = years.reduce((value, year) => Math.min(value, year), Infinity)
  const latest = years.reduce((value, year) => Math.max(value, year), -Infinity)
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000].find(unit => (latest - earliest) / unit <= 11) ?? 1000
  const min = years.length ? Math.floor(earliest / step) * step : 0
  const max = years.length ? Math.max(min + step, Math.ceil(latest / step) * step) : step
  const position = (year: number) => `${(year - min) / (max - min) * 100}%`
  const ticks = Array.from({ length: (max - min) / step + 1 }, (_, index) => min + index * step)
  const chartStyle = {
    '--family-tick-gap': `${step / (max - min) * 100}%`,
    '--family-event-x': eventYear !== null ? position(eventYear) : undefined,
  } as CSSProperties
  const rows = [...allRows.slice(0, family.size), ...allRows.slice(family.size + page * pageSize, family.size + (page + 1) * pageSize)]

  const scrollChart = (direction: number) => {
    const chart = chartRef.current
    if (chart) chart.scrollBy({ left: direction * chart.clientWidth * .65,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }
  return <section className="person-panel family-timeline" aria-labelledby="family-timeline-title">
    <header className="family-timeline-header">
    <h2 id="family-timeline-title"><CalendarRange size={21} aria-hidden="true" />Linha do Tempo</h2>
    <label>Comparar com <select value={mode} onChange={event => { setMode(event.target.value as typeof mode); setPage(0) }}>
      <option value="family">Somente família</option>
      <option value="selection">Selecionar pessoas da freguesia</option>
      <option value="parish">Freguesia inteira</option>
    </select></label>
    </header>
    {mode !== 'family' && (error ? <p role="alert">{error}</p> : !parish ? <p role="status">Carregando pessoas da freguesia…</p> :
      !parish.parish ? <p>Freguesia ainda por identificar nos assentos deste perfil.</p> : <p>{parish.parish.name} · Pessoas vinculadas pelos assentos</p>)}
    {mode === 'selection' && !!candidates.length && <details>
      <summary>Selecionar pessoas ({selected.length})</summary>
      <label>Buscar pelo nome <input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="family-timeline-choices">{candidates.filter(person => (person.name ?? '').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).map(person =>
        <label key={person.id}><input type="checkbox" checked={selected.includes(person.id)} onChange={event => {
          setPage(0)
          setSelected(ids => event.target.checked ? [...ids, person.id] : ids.filter(id => id !== person.id))
        }} />{person.name ?? 'Sem nome'}</label>)}</div>
    </details>}
    <div className="family-timeline-scroll-tools" role="group" aria-label="Mover a escala cronológica">
      <button className="secondary-button small" type="button" aria-label="Ir para anos anteriores" onClick={() => scrollChart(-1)}><ArrowLeft size={16} aria-hidden="true" /></button>
      <button className="secondary-button small" type="button" aria-label="Ir para anos posteriores" onClick={() => scrollChart(1)}><ArrowRight size={16} aria-hidden="true" /></button>
    </div>
    <div ref={chartRef} className="family-timeline-scroll" tabIndex={0} role="region" aria-label="Gráfico de períodos de vida">
      <div className="family-timeline-chart" style={chartStyle} data-event={eventYear !== null}>
        {!!years.length && <div className="family-timeline-axis family-timeline-row" aria-hidden="true">
          <span className="family-timeline-label">Pessoa</span>
          <div className="family-timeline-plot">
            {ticks.map(year => <span className="family-timeline-tick" key={year} style={{ left: position(year) }}>{year}</span>)}
            {eventYear !== null && <span ref={markerRef} key={eventSelection?.click} className="family-timeline-event-label">{event?.label} · {eventYear}</span>}
          </div>
        </div>}
        <ul>{rows.map(({ person, role, start, end, estimated, generation }) => {
          const first = start ?? end
          const last = Math.max(first ?? 0, end ?? first ?? 0)
          return <li key={person.id} className="family-timeline-row" data-generation={generation} data-sex={person.sex}>
            <div className="family-timeline-label">
              <Link to={`/pessoas/${person.id}`} aria-current={generation === 'focus' ? 'page' : undefined}>{person.name ?? 'Sem nome'}</Link>
              <small>{role}{first !== null && <span className="visually-hidden"> · {start ?? 'nascimento desconhecido'} a {end ?? 'óbito desconhecido'}{estimated ? ' (fim estimado)' : ''}</span>}</small>
            </div>
            <div className="family-timeline-plot" aria-hidden="true">
              {generation === 'focus' && eventYear !== null && <span key={eventSelection?.click} className="family-timeline-event-star"><Star size={17} /></span>}
              {first === null
                ? <span className="family-timeline-undated">Sem datas documentadas</span>
                : <span className="family-timeline-bar" data-estimated={estimated} data-point={last === first}
                    style={{ left: position(first), width: `${(last - first) / (max - min) * 100}%` }}
                    title={formatLifeYears(start, end !== null && estimated ? `c. ${end}` : end, person.deceased !== false)}>
                    {last !== first && <span>{formatLifeYears(start, end !== null && estimated ? `c. ${end}` : end, person.deceased !== false)}</span>}
                  </span>}
            </div>
          </li>
        })}</ul>
      </div>
    </div>
    {comparisons.length > pageSize && <div className="stage-actions">
      <button type="button" className="secondary-button" disabled={!page} onClick={() => setPage(page - 1)}>Anterior</button>
      <span>{page + 1} de {Math.ceil(comparisons.length / pageSize)}</span>
      <button type="button" className="secondary-button" disabled={(page + 1) * pageSize >= comparisons.length} onClick={() => setPage(page + 1)}>Próxima</button>
    </div>}
    {allRows.some(row => row.estimated && row.start !== null) && <small>O fim da vida é estimado em 80 anos após o nascimento quando falta um óbito documentado.</small>}
  </section>
}
