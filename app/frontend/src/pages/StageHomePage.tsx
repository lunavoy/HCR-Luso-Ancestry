import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useAccount } from '../components/auth/AccountAccess'
import { useContributions } from '../components/contributions/ContributionProvider'
import { StatusMark } from '../components/stages/StageTabs'
import { useAppStore } from '../stores/useAppStore'
import { recordTypeOntologyLabels } from '../utils/format'
import {
  LEVEL_NAMES, STAGE_GUIDE, STAGES, guideLevel, listBookRecords, stageHref, stageResume,
  type BookRecord, type StageId,
} from '../services/stageService'
import type { Page } from '../types/domain'
import '../styles/stages.css'

/** Estado da página em Segmentar: sem resultado da IA ≠ examinada e vazia. */
function pageState(page: Page, lines: number | undefined, records: number | undefined): { text: string; status: 'pending' | 'validated' | 'doubt' | 'empty' } {
  if (page.status === 'imported') return { text: 'Sem resultado da IA', status: 'empty' }
  if (page.status === 'processing') return { text: 'A IA está processando', status: 'pending' }
  if (page.status === 'error') return { text: 'Falha no processamento', status: 'doubt' }
  if (page.workflowStatus === 'completed') return lines === 0 && records === 0
    ? { text: 'Examinada: sem escrita', status: 'validated' } : { text: 'Examinada', status: 'validated' }
  return { text: page.workflowStatus === 'in_progress' ? 'Em revisão' : 'Proposta da IA para conferir', status: 'pending' }
}

export function StageHomePage() {
  const params = useParams()
  const stage: StageId = STAGES.some(item => item.id === params.stage) ? params.stage as StageId : 'lapidar'
  const [search, setSearch] = useSearchParams()
  const navigate = useNavigate()
  const { bookId, level, admin } = useAccount()
  const { summary, refresh, loading } = useContributions()
  const documents = useAppStore(state => state.documents)
  const collections = useAppStore(state => state.collections)
  const pages = useAppStore(state => state.pages)
  const books = useMemo(() => documents.filter(document => pages.some(page => page.documentId === document.id)), [documents, pages])
  const book = search.get('book') ?? bookId ?? books[0]?.id ?? null
  const [records, setRecords] = useState<BookRecord[]>()
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const resume = stageResume()[stage]
  const guide = STAGE_GUIDE[stage][guideLevel(admin ? 'admin' : level)]

  useEffect(() => { if (stage === 'segmentar' && !summary && !loading) void refresh() }, [stage, summary, loading, refresh])
  useEffect(() => {
    setRecords(undefined); setError('')
    if (!book || stage === 'segmentar') return
    let active = true
    listBookRecords(book, stage === 'contextualizar').then(result => {
      if (active) setRecords(result)
    }).catch((reason: Error) => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [book, stage])

  const bookPages = pages.filter(page => page.documentId === book).sort((a, b) => a.pageNumber - b.pageNumber)
  const pendingPages = bookPages.filter(page => page.workflowStatus !== 'completed')
  const contextFilter = search.get('situacao') ?? 'todos'
  const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR')
  const queryText = normalize(query.trim())
  const filterRecords = records?.filter(record => stage === 'lapidar' ? !record.ready : record.ready &&
    (contextFilter === 'todos' || (contextFilter === 'concluidos' ? record.context_done : !record.context_done)))
  const visibleRecords = filterRecords?.filter(record => normalize(`${record.label ?? ''} ${record.pages.join(' ')}`).includes(queryText))
  const visiblePages = pendingPages.filter(page => !queryText || String(page.pageNumber).includes(queryText))
  const pageSummary = new Map(summary?.pages.map(row => [row.pageId, row]) ?? [])

  return <main className="stage-page">
    <div className="stage-home stage-home-queue">
      <header className="stage-queue-heading">
        <p className="eyebrow"><span className="workspace-level-icon" data-level={level} aria-hidden="true" /> {admin ? LEVEL_NAMES.admin : LEVEL_NAMES[level]}</p>
        <h1>{STAGES.find(item => item.id === stage)?.label}</h1>
        <nav className="stage-tabs" aria-label="Etapas do trabalho">
          {STAGES.map((item, index) => <Link key={item.id} to={`/etapas/${item.id}${book ? `?book=${book}` : ''}`}
            className={`stage-tab ${item.id === stage ? 'is-active' : ''}`} aria-current={item.id === stage ? 'page' : undefined} title={item.question}>
            <span className="stage-tab-index" aria-hidden="true">{index + 1}</span>{item.label}</Link>)}
        </nav>
        <p className="stage-guide"><span className="stage-guide-actions">{guide.actions.join(' · ')}</span> {guide.message}</p>
      </header>

      {resume && (resume.recordId || resume.pageId) &&
        (stage === 'segmentar' ? pendingPages.some(page => page.id === resume.pageId) : visibleRecords?.some(record => record.id === resume.recordId)) && <div className="resume-card">
        <span>Continuar de onde parou: <strong>{resume.label ?? 'último item'}</strong> ({new Date(resume.at).toLocaleString('pt-BR')})</span>
        <button className="primary-button" type="button" onClick={() => navigate(stageHref(stage, { recordId: resume.recordId, pageId: resume.pageId, itemId: resume.itemId }))}>Retomar</button>
      </div>}

      <div className="stage-queue-filters stage-card">
      <label>Livro
        <select value={book ?? ''} onChange={event => setSearch(current => { const next = new URLSearchParams(current); next.set('book', event.target.value); return next })}>
          {books.length === 0 && <option value="">Nenhum livro com páginas</option>}
          {books.map(document => {
            const parish = document.parish || collections.find(collection => collection.id === document.collectionId)?.parish
            return <option key={document.id} value={document.id}>{[document.title, parish].filter(Boolean).join(' — ')}{document.id === bookId ? ' (meu livro)' : ''}</option>
          })}
        </select>
      </label>
      <label>{stage === 'segmentar' ? 'Número da página' : 'Registro ou página'}
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={stage === 'segmentar' ? 'Buscar página' : 'Buscar por nome ou número'} />
      </label>
      {stage === 'contextualizar' && <label>Situação
        <select value={contextFilter} onChange={event => setSearch(current => {
          const next = new URLSearchParams(current)
          next.set('situacao', event.target.value)
          return next
        })}>
          <option value="todos">Todos prontos para contextualizar</option>
          <option value="pendentes">Contextualização pendente</option>
          <option value="concluidos">Contextualizados</option>
        </select>
      </label>}
      </div>

      {error && <p className="stage-notice is-error" role="alert">{error}</p>}

      {stage === 'segmentar' && <section aria-labelledby="pages-title">
        <h2 id="pages-title">Páginas do livro</h2>
        {bookPages.length === 0 ? <p className="stage-muted">Este livro ainda não tem páginas.</p>
          : pendingPages.length === 0 ? <p className="stage-muted">Nenhuma página pendente de segmentação neste livro.</p>
          : !visiblePages.length ? <p className="stage-muted">Nenhuma página corresponde à busca.</p>
          : <ul className="record-queue">{visiblePages.map(page => {
            const row = pageSummary.get(page.id)
            const state = pageState(page, row?.linesTotal, row?.recordsTotal)
            return <li key={page.id}>
              <div><h3>Página {page.pageNumber}</h3><StatusMark status={state.status} label={state.text} />
                {row && <span className="stage-muted"> · {row.recordsTotal} registro(s), {row.linesTotal} linha(s)</span>}</div>
              <div className="stage-actions"><Link className="secondary-button" to={`/segmentar/${page.id}`}>Abrir em Segmentar</Link></div>
            </li>
          })}</ul>}
      </section>}

      {stage !== 'segmentar' && <section aria-labelledby="records-title">
        <h2 id="records-title">Registros do livro</h2>
        <p className="stage-muted">{stage === 'lapidar'
          ? 'Lapidar percorre o registro inteiro, inclusive componentes associados em outras páginas.'
          : 'Contextualizar abre quando todas as linhas de texto do registro estão validadas.'}</p>
        {!records && !error && <p role="status">Carregando registros…</p>}
        {records?.length === 0 && <div className="stage-empty"><p>Nenhum registro identificado neste livro ainda.</p>
          <Link className="secondary-button" to={`/etapas/segmentar?book=${book}`}>Começar por Segmentar</Link></div>}
        {records?.length && visibleRecords?.length === 0 ? <p className="stage-muted">{queryText ? 'Nenhum registro corresponde à busca.' : stage === 'lapidar' ? 'Nenhum registro pendente de lapidação neste livro.' : 'Nenhum registro nesta situação neste livro.'}</p> : null}
        {visibleRecords && visibleRecords.length > 0 && <ul className="record-queue">{visibleRecords.map(record => {
          const ready = record.ready
          return <li key={record.id}>
            <div>
              <h3>{record.label ?? recordTypeOntologyLabels[record.record_type ?? ''] ?? 'Registro'}</h3>
              <span className="stage-muted">{record.pages.length ? `página(s) ${record.pages.join(', ')}` : 'sem página'} · </span>
              {record.lines === 0 ? <StatusMark status="empty" label={record.has_main_text ? 'texto principal sem linhas' : 'sem linhas'} />
                : <StatusMark status={ready ? 'validated' : 'pending'} label={`${record.validated} de ${record.lines} linhas validadas`} />}
              {stage === 'contextualizar' && <StatusMark status={record.context_done ? 'validated' : 'pending'} label={record.context_done ? 'Contextualizado' : 'Contextualização pendente'} />}
            </div>
            <div className="stage-actions">
              {record.lines === 0 && record.first_page_id
                ? <Link className="secondary-button" to={`/segmentar/${record.first_page_id}`}>Voltar a Segmentar</Link>
                : stage === 'lapidar'
                  ? <Link className="primary-button" to={`/lapidar/${record.id}`}>Abrir em Lapidar</Link>
                  : <Link className={ready ? 'primary-button' : 'secondary-button'} to={`/contextualizar/${record.id}`}>
                    {record.context_done ? 'Reabrir em Contextualizar' : ready ? 'Abrir em Contextualizar' : 'Ver o que falta'}</Link>}
            </div>
          </li>
        })}</ul>}
      </section>}
    </div>
  </main>
}
