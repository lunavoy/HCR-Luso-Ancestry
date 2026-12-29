import { useEffect, useState, type FormEvent } from 'react'
import { BookOpen, CalendarDays, CircleUserRound, FileText, MapPin, ScrollText, Tags, X } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAccount } from '../components/auth/AccountAccess'
import { useNotifications } from '../components/ui/Notifications'
import { getQualityRubrics, getRecordQuality, saveQualityAssessment, type QualityBasis, type QualityCategory,
  type QualityRubrics, type QualityTarget, type RecordQuality } from '../services/informationQualityService'
import { listBookRecords, type BookRecord } from '../services/stageService'
import { useAppStore } from '../stores/useAppStore'
import { formatHistoricalDate } from '../utils/historicalDate'
import '../styles/stages.css'
import '../styles/information-quality.css'

const categories = [
  ['date', CalendarDays], ['name', CircleUserRound], ['location', MapPin],
  ['event', ScrollText], ['source', BookOpen], ['attribute', Tags],
] as const

const bases: Record<QualityBasis, string> = {
  documented: 'Documentado', inferred: 'Inferido', uncertain: 'Incerto', inconclusive: 'Inconclusivo',
}
const evidenceStatus: Record<string, string> = {
  validated: 'Leitura validada', doubt: 'Leitura com dúvida', pending: 'Leitura pendente',
}
const sourceThresholds: Partial<Record<QualityCategory, number>> = { source: 7, event: 9 }
const regId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

function sourceRecordId(input: string) {
  const value = input.trim()
  if (regId.test(value)) return value.toLowerCase()
  try {
    const url = new URL(value, window.location.origin)
    const id = url.pathname.match(/^\/(?:contextualizar|lapidar|records)\/([^/]+)\/?$/)?.[1] ?? url.searchParams.get('registro')
    return id && regId.test(id) ? id.toLowerCase() : null
  } catch { return null }
}

function Assessment({ target, record, rubric, onSave }: {
  target: QualityTarget; record: RecordQuality; rubric: QualityRubrics[QualityCategory]; onSave: (response: RecordQuality) => void
}) {
  const previous = target.assessment
  const { notify } = useNotifications()
  const [basis, setBasis] = useState<QualityBasis | ''>(previous?.basis ?? '')
  const [level, setLevel] = useState(previous?.level ? String(previous.level) : '')
  const [note, setNote] = useState(previous?.note ?? '')
  const [sources, setSources] = useState(previous?.sources.map(source => source.id) ?? [])
  const [sourceInput, setSourceInput] = useState('')
  const [sourceError, setSourceError] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const definition = rubric.levels.find(item => String(item.level) === level && basis !== 'inconclusive')
  const needsSource = (target.category === 'name' ? level === '4' : Number(level) >= (sourceThresholds[target.category] ?? 10)) && basis !== 'inconclusive'
  const needsSignature = target.category === 'name' && level === '5' && basis !== 'inconclusive'
  const needsNote = needsSource || needsSignature || basis === 'inferred' || basis === 'uncertain'

  function addSource() {
    const id = sourceRecordId(sourceInput)
    if (!id || id === record.record.id || sources.includes(id) || sources.length >= 12) {
      setSourceError(!id ? 'Use o link ou o ID de um registro do acervo.' : id === record.record.id
        ? 'Escolha um registro diferente deste.' : sources.includes(id) ? 'Este registro já está vinculado.' : 'O limite é de 12 fontes complementares.')
      return
    }
    setSources([...sources, id]); setSourceInput(''); setSourceError('')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!basis || (basis !== 'inconclusive' && !level) || saving) return
    if (sourceInput.trim()) { setSourceError('Clique em Vincular para incluir este registro.'); return }
    setSaving(true); setError('')
    try {
      const result = await saveQualityAssessment(record.record.id, target.id, {
        basis, level: basis === 'inconclusive' ? null : Number(level), note,
        source_record_ids: sources, evidence_version: target.evidence_version,
      })
      onSave(result)
      notify({ title: 'Avaliação salva', tone: 'success' })
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível salvar a avaliação.') }
    finally { setSaving(false) }
  }

  const value = formatHistoricalDate(target.date_detail) ?? target.value
  return <section className="stage-card quality-assessment" aria-label="Avaliação da informação">
    <div className="quality-assessment-head">
      <div><h2>{target.label}</h2>{value && <p className="quality-value">{value}</p>}</div>
      {target.page_id && <Link className="quality-link" to={`/viewer/${target.page_id}`}><FileText size={15} aria-hidden="true" /> Ver manuscrito</Link>}
    </div>
    {target.evidence.length > 0 && <ul className="quality-evidence">
      {target.evidence.map(item => <li key={item.id}>
        <div><strong>{item.label}</strong><p>{item.text}</p></div>
        <small>{item.origin === 'book_metadata' ? 'Metadados do livro' : evidenceStatus[item.status] ?? 'Trecho do registro'}
          {item.page_number != null && ` · p. ${item.page_number}`}</small>
      </li>)}
    </ul>}
    {target.suggested_level != null && <p className="quality-suggestion">
      A precisão registrada sugere o <strong>nível {target.suggested_level}</strong>.
    </p>}
    {previous ? <p className="quality-saved" role="status">
      {previous.stale ? 'Pendente de qualidade · a evidência mudou' : 'Avaliação da administração'}
      {!previous.stale && <> · <span data-name-level={target.category === 'name' ? previous.level ?? undefined : undefined}>
        {previous.level == null ? 'Inconclusivo' : `Nível ${previous.level}`}</span>{previous.level != null && ` · ${bases[previous.basis]}`}</>}
    </p> : <p className="quality-saved" role="status">Pendente de qualidade
    </p>}
    {!record.can_assess && previous?.note && <p>{previous.note}</p>}
    {!record.can_assess && !!previous?.sources.length && <ul className="quality-sources">
      {previous.sources.map(source => <li key={source.id}><Link to={`/qualidade?registro=${source.id}`}>{source.record_label || source.title}</Link></li>)}
    </ul>}
    {record.can_assess && <form className="quality-form" onSubmit={save}>
      <fieldset disabled={saving}>
        <div className="quality-fields">
          <label>Base da leitura<select required value={basis} onChange={event => setBasis(event.target.value as QualityBasis | '')}>
            <option value="">Selecione</option>
            {Object.entries(bases).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          {basis !== 'inconclusive' && <label>Nível de especificidade<select required value={level} onChange={event => setLevel(event.target.value)}>
            <option value="">Selecione</option>
            {rubric.levels.map(row => <option key={row.level} value={row.level}>{row.level} · {row.title}</option>)}
          </select></label>}
        </div>
        {definition && <p className="quality-selected-criterion" data-name-level={target.category === 'name' ? definition.level : undefined}>{definition.description}</p>}
        {basis === 'inconclusive' && <p className="quality-selected-criterion">Esta avaliação fica sem nível de especificidade.</p>}
        <label>{needsSignature ? 'Referência da assinatura' : needsNote ? 'Fundamentação' : 'Fundamentação (opcional)'}
          <textarea rows={2} required={needsNote} maxLength={1200} value={note} onChange={event => setNote(event.target.value)} />
        </label>
        <details className="quality-extra-sources" open={needsSource || undefined}>
          <summary>Fontes complementares{sources.length ? ` (${sources.length})` : ''}</summary>
          {needsSource && <p>Vincule outro registro e descreva o que ele sustenta. Cópias do mesmo documento contam como uma única fonte.</p>}
          <ul className="quality-sources">
            {sources.map(id => <li key={id}>
              <Link to={`/qualidade?registro=${id}`} target="_blank" rel="noreferrer">{previous?.sources.find(source => source.id === id)?.record_label
                || previous?.sources.find(source => source.id === id)?.title || id}</Link>
              <button className="icon-button" type="button" aria-label="Remover fonte" onClick={() => setSources(sources.filter(source => source !== id))}><X size={14} /></button>
            </li>)}
          </ul>
          <div className="quality-source-input">
            <label>Link ou ID de um registro<input value={sourceInput} onChange={event => { setSourceInput(event.target.value); setSourceError('') }}
              onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addSource() } }} /></label>
            <button className="secondary-button" type="button" onClick={addSource}>Vincular</button>
          </div>
          {sourceError && <p className="quality-error" role="alert">{sourceError}</p>}
        </details>
        {error && <p className="quality-error" role="alert">{error}</p>}
        <button className="primary-button" type="submit" disabled={!basis || (basis !== 'inconclusive' && !level) || (needsSource && !sources.length)}>
          {saving ? 'Salvando…' : 'Salvar avaliação'}
        </button>
      </fieldset>
    </form>}
  </section>
}

export function InformationQualityPage() {
  const [search, setSearch] = useSearchParams()
  const { admin, bookId } = useAccount()
  const documents = useAppStore(state => state.documents)
  const [rubrics, setRubrics] = useState<QualityRubrics>()
  const [record, setRecord] = useState<RecordQuality>()
  const [records, setRecords] = useState<BookRecord[]>()
  const [rubricError, setRubricError] = useState('')
  const [recordError, setRecordError] = useState('')
  const [bookError, setBookError] = useState('')
  const [category, setCategory] = useState<QualityCategory>('date')
  const [selection, setSelection] = useState('')
  const recordId = search.get('registro') ?? ''
  const current = record?.record.id === recordId ? record : undefined
  const book = search.get('book') ?? current?.document.id ?? (recordId && !recordError ? '' : bookId ?? documents[0]?.id ?? '')
  const targets = current?.targets.filter(target => target.category === category) ?? []
  const target = targets.find(item => item.id === selection) ?? targets[0]
  const rubric = rubrics?.[category]

  useEffect(() => {
    let active = true
    getQualityRubrics().then(result => { if (active) setRubrics(result) })
      .catch((reason: Error) => { if (active) setRubricError(reason.message) })
    return () => { active = false }
  }, [])
  useEffect(() => {
    setRecordError(''); setSelection('')
    if (!recordId) return
    if (!regId.test(recordId)) { setRecordError('O link tem um ID de registro inválido.'); return }
    let active = true
    getRecordQuality(recordId).then(result => { if (active) setRecord(result) })
      .catch((reason: Error) => { if (active) setRecordError(reason.message) })
    return () => { active = false }
  }, [recordId])
  useEffect(() => {
    setRecords(undefined); setBookError('')
    if (!book) return
    let active = true
    listBookRecords(book).then(result => { if (active) setRecords(result) })
      .catch((reason: Error) => { if (active) setBookError(reason.message) })
    return () => { active = false }
  }, [book])

  function updateRecord(value: string) { setSearch({ book, ...(value && { registro: value }) }) }

  return <main className="stage-page">
    <div className="stage-home stage-home-queue quality-home">
      <header>
        <h1>Qualidade da informação</h1>
        <p>Avalie o detalhamento de cada informação e registre o que a fonte sustenta. Dados ausentes ou inconclusivos ficam sem nível.</p>
      </header>
      <div className="stage-card quality-book">
        <label>Livro<select value={book} onChange={event => setSearch({ book: event.target.value })} disabled={!documents.length}>
          {!documents.some(document => document.id === book) && <option value={book}>{current?.document.title ?? 'Selecione um livro'}</option>}
          {documents.map(document => <option key={document.id} value={document.id}>{[document.title, document.parish].filter(Boolean).join(' · ')}</option>)}
        </select></label>
        <label>Registro<select value={recordId} onChange={event => updateRecord(event.target.value)} disabled={!records?.length}>
          <option value="">{book && !records && !bookError ? 'Carregando registros…' : 'Selecione um registro'}</option>
          {recordId && !records?.some(item => item.id === recordId) && <option value={recordId}>{current?.record.label || 'Registro selecionado'}</option>}
          {records?.map((item, index) => <option value={item.id} key={item.id}>{item.label || `Registro n.º ${index + 1}`}</option>)}
        </select></label>
        {admin && current && <Link className="quality-link" to={`/contextualizar/${current.record.id}`}>Abrir em Contextualizar</Link>}
        {bookError && <p className="quality-error" role="alert">{bookError}</p>}
      </div>
      {rubricError && <p className="quality-error" role="alert">{rubricError}</p>}
      {recordError && <p className="quality-error" role="alert">{recordError}</p>}
      {recordId && !current && !recordError && <p role="status">Carregando evidências do registro…</p>}
      {rubrics && <>
        <nav className="stage-tabs quality-tabs" aria-label="Categorias de qualidade">
          {categories.map(([key, Icon]) => <button className={`stage-tab ${category === key ? 'is-active' : ''}`}
            key={key} type="button" aria-pressed={category === key} onClick={() => { setCategory(key); setSelection('') }}>
            <Icon size={16} aria-hidden="true" />{rubrics[key].label}</button>)}
        </nav>
        {rubric && <div className="quality-columns">
          <section className="stage-card quality-targets" aria-label="Informações do registro">
            <h2>Informações</h2>
            <p>{rubric.purpose}</p>
            {!recordId && <p>Selecione um registro para avaliar as informações.</p>}
            {current && !current.ready && <p className="quality-suggestion">O registro ainda tem leituras pendentes.</p>}
            {current && targets.length === 0 && <p>Nenhuma informação desta categoria foi marcada.</p>}
            {targets.length > 0 && <ul>
              {targets.map(item => <li key={item.id}><button type="button" aria-current={item.id === target?.id ? 'true' : undefined} onClick={() => setSelection(item.id)}>
                <span>{item.label}</span>
                <small data-name-level={category === 'name' && !item.assessment?.stale ? item.assessment?.level ?? undefined : undefined}>
                  {!item.assessment || item.assessment.stale ? 'Pendente de qualidade' : item.assessment.level == null ? 'Inconclusivo' : `Nível ${item.assessment.level}`}
                </small>
              </button></li>)}
            </ul>}
          </section>
          {current && target && <Assessment key={`${recordId}:${target.id}:${target.assessment?.at ?? ''}`} target={target} record={current} rubric={rubric}
            onSave={next => setRecord(value => value?.record.id === next.record.id ? next : value)} />}
          <details className="stage-card quality-rubric" open={!target || undefined}>
            <summary>Critérios de {rubric.label.toLocaleLowerCase('pt-BR')}</summary>
            <ol>{rubric.levels.map(item => <li key={item.level}>
              <span className="quality-rank" data-name-level={category === 'name' ? item.level : undefined}>{item.level}</span>
              <div><strong>{item.title}</strong><p>{item.description}</p><small>{item.example}</small></div>
            </li>)}</ol>
          </details>
        </div>}
      </>}
      <details className="stage-card quality-example">
        <summary>Como interpretar o alcance da fonte</summary>
        <p>“Natural e batizado na freguesia de Fiães” sustenta dois eventos, nascimento e batismo, com a precisão de freguesia para ambos. Para identificar o edifício do batismo, registre a evidência que liga a celebração à igreja.</p>
        <p>Um assento paroquial pode ser fonte primária. Registre sua função conforme a época e permita localizar a imagem e o trecho. Em Portugal, o registo civil obrigatório foi instituído em 1911. <a href="https://files.dre.pt/gratuitos/1s/1911/02/04100.pdf#page=1" target="_blank" rel="noreferrer">Código do Registo Civil de 1911</a></p>
      </details>
    </div>
  </main>
}
