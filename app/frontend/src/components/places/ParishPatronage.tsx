import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Landmark } from 'lucide-react'
import { useAccount } from '../auth/AccountAccess'
import { listWorkspaceAccounts, requestApi, type WorkspaceAccount } from '../../services/dataService'
import { historicalService, type PatronCriteria } from '../../services/historicalService'
import '../../styles/historical-evidence.css'

const criteriaFields: { key: Exclude<keyof PatronCriteria, 'independent'>; label: string; min: number; percent?: boolean }[] = [
  { key: 'record_coverage', label: 'Cobertura dos registros (%)', min: 0, percent: true },
  { key: 'page_coverage', label: 'Cobertura das páginas (%)', min: 0, percent: true },
  { key: 'records', label: 'Registros validados', min: 1 },
  { key: 'books', label: 'Livros concluídos com participação em todas as páginas', min: 0 },
  { key: 'reviews', label: 'Revisões de linhas confirmadas', min: 0 },
  { key: 'periods', label: 'Décadas distintas no início dos livros trabalhados', min: 0 },
  { key: 'accuracy', label: 'Concordância literal com a referência administrativa (%)', min: 0, percent: true },
  { key: 'accuracy_sample', label: 'Amostra mínima de linhas comparadas', min: 0 },
]

const percentage = (value: number) => new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 }).format(value / 100)

function ManagePatronage({ placeId, onAward }: { placeId: string; onAward: () => void }) {
  const [criteria, setCriteria] = useState<PatronCriteria | null>()
  const [query, setQuery] = useState('')
  const [people, setPeople] = useState<WorkspaceAccount[]>([])
  const [researcher, setResearcher] = useState('')
  const [assessment, setAssessment] = useState<Awaited<ReturnType<typeof historicalService.evaluate>>>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    historicalService.criteria(placeId).then(value => { if (live) setCriteria(value) })
      .catch(reason => { if (live) setError((reason as Error).message) })
    return () => { live = false }
  }, [placeId])
  useEffect(() => {
    if (query.trim().length < 2) return
    let live = true
    const timer = window.setTimeout(() => listWorkspaceAccounts(1, query.trim()).then(value => {
      if (live) setPeople(value.users.filter(user => user.active))
    }).catch(reason => { if (live) setError((reason as Error).message) }), 250)
    return () => { live = false; window.clearTimeout(timer) }
  }, [query])
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setNotice(''); setAssessment(undefined)
    const form = new FormData(event.currentTarget)
    const values = Object.fromEntries(criteriaFields.map(({ key }) => [key, Number(form.get(key))]))
    try {
      setCriteria(await historicalService.saveCriteria(placeId, { ...values, independent: form.get('independent') === 'on' } as PatronCriteria))
      setNotice('Critérios salvos para esta freguesia.')
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  async function evaluate(award: boolean) {
    setBusy(true); setError(''); setNotice('')
    try {
      setAssessment(await historicalService.evaluate(placeId, researcher, award))
      if (award) { setNotice('Reconhecimento registrado.'); onAward() }
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  return <details><summary>Gerenciar patronato</summary>
    {criteria === undefined ? !error && <p role="status">Carregando critérios…</p> : <form className="historical-form" onSubmit={save}>
      <p>Defina os requisitos para o acervo público catalogado nesta freguesia. Os denominadores vêm dos livros, páginas e registros disponíveis.</p>
      <div className="historical-years">{criteriaFields.map(({ key, label, min, percent }) => <label key={key}>{label}
        <input name={key} type="number" min={min} step={percent ? 0.01 : 1} max={percent ? 100 : undefined}
          required defaultValue={criteria?.[key] ?? (min === 0 ? 0 : undefined)} />
      </label>)}</div>
      <label className="historical-check"><input type="checkbox" name="independent" defaultChecked={criteria?.independent ?? true} /> Exigir confirmação independente das transcrições</label>
      <button type="submit" className="secondary-button" disabled={busy}>Salvar critérios</button>
    </form>}
    {criteria && <div className="historical-form">
      <label>Buscar pesquisador<input type="search" value={query} onChange={event => {
        setQuery(event.target.value); setResearcher(''); setPeople([]); setAssessment(undefined)
      }} /></label>
      <label>Conta para avaliar<select value={researcher} onChange={event => { setResearcher(event.target.value); setAssessment(undefined) }}>
        <option value="">Selecione um pesquisador</option>
        {people.map(person => <option key={person.id} value={person.id}>{person.displayName || person.email || person.id}</option>)}
      </select></label>
      <button className="secondary-button" type="button" disabled={!researcher || busy} onClick={() => void evaluate(false)}>Avaliar contribuições</button>
      {assessment && <div role="status">
        <p>{assessment.qualifies ? 'Critérios atingidos.' : 'Os critérios ainda não foram atingidos.'}</p>
        <ContributionFacts facts={assessment.contributions} />
        {assessment.qualifies && <button className="primary-button" type="button" disabled={busy} onClick={() => void evaluate(true)}>Conceder patronato</button>}
      </div>}
    </div>}
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
  </details>
}

type PatronRow = {
  userId: string; displayName: string;
  patronage: { earnedAt: string; criteria: PatronCriteria; contributions: Awaited<ReturnType<typeof historicalService.evaluate>>['contributions'] };
}

function ContributionFacts({ facts }: { facts: PatronRow['patronage']['contributions'] }) {
  return <ul className="historical-facts">
    <li>{facts.records_validated} de {facts.records_cataloged} registros catalogados ({percentage(facts.record_coverage)})</li>
    <li>{facts.pages_worked} de {facts.pages_cataloged} páginas ({percentage(facts.page_coverage)})</li>
    <li>{facts.books_completed} de {facts.books_cataloged} livros concluídos · {facts.reviews} revisões</li>
    {!!facts.periods.length && <li>Décadas de {facts.periods.map(period => `${period}0`).sort().join(', ')}</li>}
    {facts.accuracy !== null && <li>Concordância com a referência em {facts.accuracy_sample} linhas · {percentage(facts.accuracy)}</li>}
    {!!facts.books?.length && <li>Livros com participação validada<ul>{facts.books.map(book =>
      <li key={book.id}>{book.title} · {book.pages_worked} de {book.pages_total} páginas</li>)}</ul></li>}
  </ul>
}

export function ParishPatronage({ placeId, label = 'da freguesia' }: { placeId: string; label?: string }) {
  const { admin, contributionsPaused } = useAccount()
  const { hash } = useLocation()
  const section = useRef<HTMLElement>(null)
  const [rows, setRows] = useState<PatronRow[]>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [managing, setManaging] = useState(false)
  useEffect(() => {
    if (hash === '#historical-patronage') section.current?.scrollIntoView({ block: 'start' })
  }, [hash, placeId])
  useEffect(() => {
    let live = true
    setError('')
    requestApi(`/researchers/parishes/${placeId}/patrons`).then((payload: PatronRow[]) => { if (live) setRows(payload) })
      .catch((reason: Error) => { if (live) setError(reason.message) })
    return () => { live = false }
  }, [placeId, revision])
  return <section ref={section} id="historical-patronage" className="person-panel historical-panel">
    <header><h2><Landmark size={19} aria-hidden="true" />Patronos {label}</h2></header>
    {error ? <p role="alert">{error}</p> : !rows ? <p role="status">Carregando reconhecimentos…</p> : !rows.length ? <p>Ainda não há patronos públicos para este local.</p>
      : <ul className="historical-evidence-list">{rows.map(({ userId, displayName, patronage: { criteria, contributions, earnedAt } }) => <li key={userId}>
        <Link to={`/pesquisadores/${userId}`}>{displayName}</Link><strong>Patrono {label}</strong>
        <time className="historical-secondary" dateTime={earnedAt}>Reconhecimento em {new Intl.DateTimeFormat('pt-BR').format(new Date(earnedAt))}</time>
        <details><summary>Contribuições e critérios do reconhecimento</summary>
          <ContributionFacts facts={contributions} />
          <p>Os critérios exigiam {criteria.records} registros e {criteria.books} livros, com cobertura de {percentage(criteria.record_coverage)} dos registros e {percentage(criteria.page_coverage)} das páginas.</p>
        </details>
      </li>)}</ul>}
    {admin && !contributionsPaused && <>
      {!managing && <button type="button" className="secondary-button" onClick={() => setManaging(true)}>Administrar patronato</button>}
      {managing && <ManagePatronage placeId={placeId} onAward={() => setRevision(value => value + 1)} />}
    </>}
  </section>
}
