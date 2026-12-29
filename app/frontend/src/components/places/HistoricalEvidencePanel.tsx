import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { MapPin, Network, Plus } from 'lucide-react'
import { useAccount } from '../auth/AccountAccess'
import { apiDataService } from '../../services/dataService'
import { historicalKinds, historicalLinkLabel, historicalPeriod, historicalService, relationOptions,
  type HistoricalEvidence, type HistoricalKind, type HistoricalRelationKind } from '../../services/historicalService'
import type { PersonAppearance, Place } from '../../types/domain'
import '../../styles/historical-evidence.css'

type Subject = { personId: string; appearances: PersonAppearance[] } | { placeId: string }
type Participant = { id: string; name: string }
const geographyKinds = ['historical_locality', 'historical_name', 'parish_correspondence', 'historical_perimeter'] as const

function PlaceChooser({ current, onChoose }: { current?: string; onChoose: (id: string) => void }) {
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<Place[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    if (query.trim().length < 2) return
    const timer = window.setTimeout(() => {
      setError('')
      apiDataService.listPlaces(query.trim(), '', 20).then(values => { if (live) setRows(values) })
        .catch(reason => { if (live) setError((reason as Error).message) })
    }, 220)
    return () => { live = false; window.clearTimeout(timer) }
  }, [query])
  return <>
    <label>Pesquisar localidade<input type="search" value={query} onChange={event => {
      setQuery(event.target.value); onChoose(''); setRows([])
    }} placeholder="Nome da freguesia ou lugar" /></label>
    <label>Localidade vinculada<select name="place" required value={current ?? ''} onChange={event => onChoose(event.target.value)}>
      <option value="">Selecione uma localidade</option>
      {rows.map(place => <option key={place.id} value={place.id}>{place.name}{place.parent_name ? ` · ${place.parent_name}` : ''}</option>)}
    </select></label>
    {error && <p role="alert">{error}</p>}
  </>
}

function EvidenceForm({ subject, saved }: { subject: Subject; saved: () => void }) {
  const personId = 'personId' in subject ? subject.personId : undefined
  const records = new Map(('appearances' in subject ? subject.appearances : []).filter(row => row.record_id && row.pages.length)
    .map(row => [row.record_id!, row]))
  const kinds = personId ? Object.keys(relationOptions) as HistoricalRelationKind[] : geographyKinds
  const [kind, setKind] = useState<HistoricalKind>(kinds[0])
  const [record, setRecord] = useState('')
  const [participants, setParticipants] = useState<Participant[]>([])
  const [participantError, setParticipantError] = useState('')
  const [place, setPlace] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [recordInfo, setRecordInfo] = useState<{ title?: string | null; label?: string | null }>()
  const isPlaceLink = kind === 'residence' || kind === 'life_place'
  const perimeter = kind === 'historical_perimeter'
  const numbersRequired = perimeter || isPlaceLink
  const source = records.get(record)
  const options = kind in relationOptions ? Object.entries(relationOptions[kind as HistoricalRelationKind]) : []
  useEffect(() => {
    if (!record) return
    let live = true
    historicalService.participants(record).then(values => { if (live) setParticipants(values) })
      .catch(reason => { if (live) setParticipantError((reason as Error).message) })
    apiDataService.getRecord(record).then(result => {
      if (live) setRecordInfo({ title: result.document?.title, label: result.record.display_label })
    }).catch(() => undefined)
    return () => { live = false }
  }, [record])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setBusy(true)
    const data = new FormData(event.currentTarget)
    const field = (key: string) => String(data.get(key) ?? '').trim() || undefined
    const year = (key: string) => field(key) ? Number(field(key)) : undefined
    try {
      const points = field('polygon')?.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => line.split(',').map(value => Number(value.trim())))
      if (points && points.some(point => point.length !== 2 || point.some(value => !Number.isFinite(value)))) {
        throw new Error('Informe um par longitude, latitude por linha, em graus decimais.')
      }
      await historicalService.submit({ kind, person_id: personId, related_person_id: field('person'),
        place_id: 'placeId' in subject ? subject.placeId : isPlaceLink ? place : undefined,
        related_place_id: kind === 'parish_correspondence' ? place : undefined,
        record_id: record || undefined, page_id: field('page'), relation_type: field('type'),
        start_year: year('start'), end_year: year('end'), certainty: field('certainty'),
        excerpt: field('excerpt'), source_reference: field('citation'), historical_name: field('name'),
        uncertainty: field('uncertainty'), polygon: points })
      saved()
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }

  return <form className="historical-form" onSubmit={submit}>
    <label>Tipo de evidência<select value={kind} onChange={event => { setKind(event.target.value as HistoricalKind); setPlace('') }}>
      {kinds.map(value => <option key={value} value={value}>{historicalKinds[value]}</option>)}
    </select></label>
    {!!options.length && <label>Relação<select key={kind} name="type" required>{options.map(([value, label]) =>
      <option key={value} value={value}>{label}</option>)}</select></label>}
    {personId && <>
      <label>Assento de origem<select value={record} onChange={event => {
        setRecord(event.target.value); setParticipants([]); setParticipantError(''); setRecordInfo(undefined)
      }} required>
        <option value="">Selecione um assento</option>
        {[...records].map(([id, row]) => <option value={id} key={id}>{row.display_label || row.record_type_label}{row.event_year ? ` · ${row.event_year}` : ''}</option>)}
      </select></label>
      {recordInfo?.title && <p className="historical-secondary">{recordInfo.title}{recordInfo.label ? ` · ${recordInfo.label}` : ''}</p>}
      {source && <label>Página citada<select name="page" key={record} required defaultValue={source.pages.length === 1 ? source.pages[0].id : ''}>
        <option value="">Selecione uma página</option>
        {source.pages.map(page => <option key={page.id} value={page.id}>{page.page_number ? `Página ${page.page_number}` : page.filename || 'Página sem número'}</option>)}
      </select></label>}
      {!isPlaceLink && <label>Pessoa relacionada<select name="person" disabled={!record} required>
        <option value="">Selecione uma pessoa do assento</option>
        {participants.filter(row => row.id !== personId).map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
      </select></label>}
      {participantError && <p role="alert">{participantError}</p>}
    </>}
    {(isPlaceLink || kind === 'parish_correspondence') && <PlaceChooser key={kind} current={place} onChoose={setPlace} />}
    {!personId && <label>Referência documental<input name="citation" required minLength={3} maxLength={500} placeholder="Arquivo, cota, título do mapa ou referência bibliográfica" /></label>}
    {kind === 'historical_name' && <label>Grafia na fonte<input name="name" required maxLength={150} /></label>}
    <label>Trecho ou descrição da evidência<textarea name="excerpt" minLength={3} maxLength={4000} required rows={3} /></label>
    <div className="historical-years">
      <label>Ano inicial<input type="number" name="start" min={1} max={9999} required={numbersRequired} /></label>
      <label>Ano final<input type="number" name="end" min={1} max={9999} required={perimeter || kind === 'residence'} /></label>
    </div>
    {perimeter && <>
      <label>Vértices do perímetro<textarea name="polygon" required rows={5} placeholder="Um par por linha no formato longitude, latitude" /></label>
      <label>Incerteza do traçado<input name="uncertainty" required minLength={3} maxLength={500} /></label>
    </>}
    <label>Como a fonte sustenta a proposta<select name="certainty">
      <option value="explicit">Declarada na fonte</option><option value="inferred">Inferida a partir dos indícios</option>
    </select></label>
    {error && <p role="alert" className="form-error">{error}</p>}
    <button className="primary-button" disabled={busy || (personId !== undefined && !records.size)}>{busy ? 'Enviando…' : 'Enviar para revisão'}</button>
    {personId && !records.size && <p>Este perfil ainda não tem um assento com página vinculada.</p>}
  </form>
}

function ReviewEvidence({ item, changed }: { item: HistoricalEvidence; changed: () => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function decide(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('')
    const data = new FormData(event.currentTarget)
    try {
      await historicalService.decide(item.id, data.get('decision') === 'approved' ? 'approved' : 'rejected', String(data.get('justification')))
      changed()
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  return <details><summary>Revisar evidência</summary><form className="historical-form" onSubmit={decide}>
    <label>Decisão<select name="decision"><option value="approved">Validar com a certeza indicada</option><option value="rejected">Devolver para revisão</option></select></label>
    <label>Fundamentação<textarea name="justification" minLength={3} maxLength={4000} required rows={2} /></label>
    {error && <p role="alert">{error}</p>}
    <button type="submit" className="secondary-button" disabled={busy}>{busy ? 'Salvando…' : 'Registrar decisão'}</button>
  </form></details>
}

export function HistoricalEvidencePanel({ subject, onPerimeter }: {
  subject: Subject; onPerimeter?: (item: HistoricalEvidence) => void;
}) {
  const { contributionsPaused } = useAccount()
  const personId = 'personId' in subject ? subject.personId : undefined
  const id = 'placeId' in subject ? subject.placeId : subject.personId
  const [rows, setRows] = useState<HistoricalEvidence[]>([])
  const [loading, setLoading] = useState(true)
  const [offset, setOffset] = useState(0)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    let live = true
    setLoading(true); setError('')
    historicalService.evidence(personId ? 'person' : 'place', id, offset).then(items => { if (live) setRows(items) })
      .catch(reason => { if (live) setError((reason as Error).message) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [personId, id, offset, revision])
  function refresh(message: string) { setNotice(message); setOffset(0); setRevision(value => value + 1) }
  const Icon = personId ? Network : MapPin
  return <section className="person-panel historical-panel">
    <header><h2><Icon size={19} aria-hidden="true" />{personId ? 'Relações documentadas' : 'Geografia histórica'}</h2>
      {!contributionsPaused && !error && <button type="button" className="secondary-button" aria-expanded={creating} onClick={() => setCreating(!creating)}>
        {!creating && <Plus size={15} aria-hidden="true" />}{creating ? 'Fechar formulário' : 'Propor evidência'}
      </button>}
    </header>
    {creating && <EvidenceForm subject={subject} saved={() => { setCreating(false); refresh('Evidência enviada para revisão independente.') }} />}
    {notice && <p role="status">{notice}</p>}
    {loading ? <p role="status">Carregando evidências…</p> : error ? <p role="alert">{error} <button className="text-link" type="button" onClick={() => setRevision(value => value + 1)}>Tentar novamente</button></p>
      : (!rows.length ? <p>Nenhuma evidência registrada para esta ficha.</p> : <ul className="historical-evidence-list">{rows.map(item => {
        const related = item.person_id === personId ? item.related_person_id : item.person_id
        const relatedName = item.person_id === personId ? item.related_person_name : item.subject_name
        return <li key={item.id}>
          <div className="historical-evidence-title"><strong>{historicalLinkLabel(item, personId)}</strong>
            <span className="badge">{item.validation_status === 'pending' ? 'Em revisão' : item.validation_status === 'rejected' ? 'Revisão solicitada' : 'Validada'}</span>
            <span className="badge">{item.certainty === 'inferred' ? 'Inferida' : 'Declarada na fonte'}</span>
          </div>
          <p className="historical-secondary">
            {related && relatedName && <Link to={`/pessoas/${related}`}>{relatedName}</Link>}
            {personId && item.place_id && <Link to={`/places?freguesia=${item.place_id}`}>{item.place_name || 'Localidade'}</Link>}
            {item.related_place_id && <Link to={`/places?freguesia=${item.related_place_id}`}>{item.related_place_name || 'Localidade atual'}</Link>}
            {item.historical_name && <em>{item.historical_name}</em>}
            {historicalPeriod(item) && <span>{historicalPeriod(item)}</span>}
          </p>
          <p>{item.excerpt}</p>
          {item.own ? <p className="historical-secondary">Sua evidência</p> : item.public_author &&
            <p className="historical-secondary">Proposta por <Link to={`/pesquisadores/${item.public_author.id}`}>{item.public_author.name}</Link></p>}
          {item.record_id && <Link to={`/contextualizar/${item.record_id}`}>Ver assento de origem</Link>}
          {item.source_reference && <p className="historical-secondary">{item.source_reference}</p>}
          {item.uncertainty && <p className="historical-secondary">Incerteza: {item.uncertainty}</p>}
          {item.decision?.justification && <p className="historical-secondary">Parecer: {item.decision.justification}</p>}
          {item.geometry && item.validation_status === 'approved' && onPerimeter &&
            <button type="button" className="text-link" onClick={() => onPerimeter(item)}>Exibir perímetro no mapa</button>}
          {item.can_review && <ReviewEvidence item={item} changed={() => refresh('Decisão registrada.')} />}
        </li>
      })}</ul>)}
    {!error && (offset > 0 || rows.length >= 50) && <div className="stage-actions">
      <button className="secondary-button" type="button" disabled={offset === 0 || loading} onClick={() => setOffset(value => value - 50)}>Voltar</button>
      <button className="secondary-button" type="button" disabled={rows.length < 50 || loading} onClick={() => setOffset(value => value + 50)}>Mais evidências</button>
    </div>}
  </section>
}
