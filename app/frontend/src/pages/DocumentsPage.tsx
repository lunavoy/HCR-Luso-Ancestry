import { Coverage } from './ParishSources'
import { Check, ChevronRight, FileImage, Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { DocumentHierarchyBrowser } from '../components/organization/DocumentHierarchyBrowser'
import { bookSegmentation, SegmentationBadge, SegmentationFilter, type SegmentationFilterValue } from '../components/ui/SegmentationFilter'
import { Link } from 'react-router-dom'
import { StatusBadge } from '../components/ui/StatusBadge'
import { AcervoNavigation } from '../components/layout/AcervoNavigation'
import { useWorkspaceRole } from '../components/auth/AuthProvider'
import { useAccount, useAccountAccess } from '../components/auth/AccountAccess'
import { useContributions } from '../components/contributions/ContributionProvider'
import { useNotifications } from '../components/ui/Notifications'
import { useAppStore } from '../stores/useAppStore'
import { percent } from '../utils/contributionProgress'
import type { Document } from '../types/domain'
import { RecordTypeIcon, recordTypeTone } from '../components/ui/RecordTypeIcon'
import type { RecordType } from '../types/domain'
import './collections.css'

const RECORD_TYPES: Record<string, string> = { batismo: 'Batismos', casamento: 'Casamentos', obito: 'Óbitos' }
const TYPE_ORDER: RecordType[] = ['batismo', 'casamento', 'obito']

export function DocumentsPage({ review = false }: { review?: boolean }) {
  const { admin, canImport } = useAccountAccess()
  const { bookId, chooseBook } = useAccount()
  const { summary, refresh, loading } = useContributions()
  const { notify } = useNotifications()
  const documents = useAppStore(state => state.documents)
  const pages = useAppStore(state => state.pages)
  const collections = useAppStore(state => state.collections)
  const [query, setQuery] = useState('')
  const [recordType, setRecordType] = useState<'all' | RecordType>('all')
  const [segFilter, setSegFilter] = useState<SegmentationFilterValue>('any')
  // ORG-01: navegar por distrito → concelho → freguesia → tipo → livro → ano → mês (todos os níveis de conta).
  const [browse, setBrowse] = useState<'list' | 'hierarchy'>('list')
  const [saving, setSaving] = useState<string>()
  const [error, setError] = useState('')
  useEffect(() => { if (!summary && !loading) void refresh() }, [summary, loading, refresh])

  const needle = query.toLowerCase()
  // Livros ainda sem páginas não têm o que revisar: só a administração os vê.
  const visible = documents
    .filter(document => admin || pages.some(page => page.documentId === document.id))
    .filter(document => recordType === 'all' || document.recordType === recordType)
    .filter(document => segFilter === 'any' || bookSegmentation(pages, document.id).state === segFilter)
    .filter(document => document.title.toLowerCase().includes(needle) || document.archivalReference.toLowerCase().includes(needle)
      || placeOf(document).toLowerCase().includes(needle))

  function placeOf(document: Document) {
    const collection = collections.find(item => item.id === document.collectionId)
    return collection ? [collection.parish, collection.municipality].filter(Boolean).join(', ') : document.parish ?? ''
  }
  function progressOf(document: Document) {
    const ids = new Set(pages.filter(page => page.documentId === document.id).map(page => page.id))
    const rows = summary?.pages.filter(row => ids.has(row.pageId)) ?? []
    const total = rows.reduce((n, row) => n + row.linesTotal, 0)
    const done = rows.reduce((n, row) => n + row.linesConfirmed, 0)
    const completed = pages.filter(page => ids.has(page.id) && page.workflowStatus === 'completed').length
    return { total, done, completed, pageCount: ids.size }
  }
  async function participate(document: Document) {
    setSaving(document.id)
    setError('')
    try {
      const next = bookId === document.id ? null : document.id
      await chooseBook(next)
      notify(next
        ? { id: 'book', title: `Você agora participa de «${document.title}»`, body: 'As próximas tarefas sugeridas virão deste livro.', action: { label: 'Começar a primeira tarefa', to: '/contributions' } }
        : { id: 'book', title: 'Você deixou de seguir este livro', body: 'As sugestões voltam a vir de todo o acervo.' })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível guardar sua escolha.')
    } finally {
      setSaving(undefined)
    }
  }

  return (
    <main className="page-shell">
      {!review && admin && <AcervoNavigation />}
      {!review && <Coverage admin={admin} />}
      <section className="page-heading">
        <p className="eyebrow">{review ? 'Correção de linhas' : 'Livros paroquiais'}</p>
        <h1>{review ? 'Correção rápida de linhas' : admin ? 'Livros do acervo' : 'Escolha um livro para participar'}</h1>
        <p>{review ? 'Escolha um livro para revisar as linhas página por página.'
          : admin ? 'Explore os livros e abra páginas no espaço de anotação.'
          : 'Escolha um livro para trabalhar nele. Você pode trocar quando quiser.'}</p>
      </section>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!review && <div className="chip-group" role="group" aria-label="Forma de navegar">
        <button className="chip" type="button" aria-pressed={browse === 'list'} onClick={() => setBrowse('list')}>Lista de livros</button>
        <button className="chip" type="button" aria-pressed={browse === 'hierarchy'} onClick={() => setBrowse('hierarchy')}>Por local e data</button>
      </div>}
      {browse === 'hierarchy' && !review ? <DocumentHierarchyBrowser /> : <>
      <div className="filter-bar"><div className="chip-group" role="group" aria-label="Tipo de registo">
        <button className="chip" type="button" aria-pressed={recordType === 'all'} onClick={() => setRecordType('all')}>Todos</button>
        {TYPE_ORDER.map(type => <button key={type} className={`chip ${recordTypeTone(type)}`} type="button" aria-pressed={recordType === type} onClick={() => setRecordType(type)}><RecordTypeIcon type={type} size={15} />{RECORD_TYPES[type]}</button>)}
      </div><SegmentationFilter value={segFilter} onChange={setSegFilter} /><label className="search-field"><Search size={17} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Pesquisar livro ou freguesia" aria-label="Pesquisar livros" /></label><span className="filter-count">{visible.length} {visible.length === 1 ? 'livro' : 'livros'}</span>{canImport && <Link className="primary-button" to="/import-url">Importar por URL</Link>}</div>
      <div className="document-list">
        {visible.map(document => {
          const progress = progressOf(document)
          const chosen = bookId === document.id
          const years = document.startYear && document.endYear ? (document.startYear === document.endYear ? String(document.startYear) : `${document.startYear}–${document.endYear}`) : ''
          // O título já diz tipo e período ("Batismos de 1903"); aqui só o local.
          const details = placeOf(document) || years
          return (
            <article className={`document-row ${chosen ? 'is-chosen' : ''}`} key={document.id}>
              <div className={`document-icon type-mark ${recordTypeTone(document.recordType)}`}><RecordTypeIcon type={document.recordType} size={21} /></div>
              <div>
                <h3>{document.title} {document.totalPages && pages.filter(p => p.documentId === document.id).length < document.totalPages && <small>· parcial</small>}</h3>
                <p>{details} <SegmentationBadge {...bookSegmentation(pages, document.id)} /></p>
                {!admin && <div className="document-progress">
                  <progress value={progress.done} max={progress.total || 1} aria-label={`Linhas confirmadas em ${document.title}`} />
                  <small>{summary ? (progress.total ? `${percent(progress.done, progress.total)}% conferido · ${progress.completed} de ${progress.pageCount} páginas prontas` : 'Ainda não começou') : 'Calculando o progresso…'}</small>
                </div>}
                <CollectionLink collectionId={document.collectionId} />
              </div>
              <div className="document-pages"><FileImage size={16} /><strong>{progress.pageCount}</strong><span>{progress.pageCount === 1 ? 'página' : 'páginas'}</span></div>
              {admin ? <StatusBadge status={document.status} /> : <button type="button" className="btn document-participate" disabled={Boolean(saving)} onClick={() => void participate(document)} aria-pressed={chosen}>
                {saving === document.id ? 'Salvando…' : chosen ? <><Check size={15} aria-hidden="true" /> Participando</> : 'Participar'}
              </button>}
              <Link className="row-open" to={`/documents/${document.id}${review ? '?review=lines' : ''}`}>Ver páginas <ChevronRight size={16} /></Link>
            </article>
          )
        })}
        {!visible.length && <p className="empty-state">{query ? 'Nenhum livro corresponde à pesquisa.' : 'Ainda não há livros disponíveis. A equipe avisará quando o primeiro estiver pronto.'}</p>}
      </div>
      </>}
    </main>
  )
}

function CollectionLink({ collectionId }: { collectionId: string }) {
  const collections = useAppStore(state => state.collections)
  const collection = collections.find(item => item.id === collectionId)
  // A navegação por coleções é restrita aos administradores.
  const role = useWorkspaceRole()
  return role === 'admin' && collection
    ? <Link className="text-link" to={`/collections/${collection.id}`}>{collection.title}</Link>
    : null
}
