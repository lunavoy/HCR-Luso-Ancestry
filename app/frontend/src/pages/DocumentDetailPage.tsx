import { ArrowLeft, Cpu, Feather, Sparkles, Grid2X2, Info, Lightbulb, List, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { StatusBadge } from '../components/ui/StatusBadge'
import { apiDataService, type BookSegmentProgress } from '../services/dataService'
import { pollWhileVisible } from '../utils/visiblePoll'
import { useAppStore } from '../stores/useAppStore'
import type { RecordType, ScribeMapEntry } from '../types/domain'
import { BookContributors } from '../components/profile/BookContributors'
import { CommunityReferenceActions } from '../components/community/CommunityUI'
import { useWorkspaceRole } from '../components/auth/AuthProvider'
import { RecordTypeIcon, recordTypeTone } from '../components/ui/RecordTypeIcon'
import './collections.css'
import { AiWorkerStatus, useAiStatus } from '../components/ai/AiControl'

const KIND_ORDER: Record<string, number> = { Área: 0, 'Sub-área': 1, Registro: 2 }

/** O mínimo que o voluntário precisa saber para começar, por tipo de livro. */
const BOOK_TIPS: Record<RecordType, { title: string; focus: string }> = {
  batismo: { title: 'Este é um livro de batismos', focus: 'Atente ao nome do batizado, à data e ao local.' },
  casamento: { title: 'Este é um livro de casamentos', focus: 'Atente aos nomes dos noivos, à data e ao local.' },
  obito: { title: 'Este é um livro de óbitos', focus: 'Atente ao nome do falecido, à data e ao local.' },
}
const tipKey = (documentId: string) => `luso-book-tip:${documentId}`
const tipSeen = (documentId: string) => { try { return localStorage.getItem(tipKey(documentId)) === '1' } catch { return false } }
const markTipSeen = (documentId: string) => { try { localStorage.setItem(tipKey(documentId), '1') } catch { /* sem armazenamento: a dica volta a aparecer */ } }

export function DocumentDetailPage() {
  const admin = useWorkspaceRole() === 'admin'
  const aiStatus = useAiStatus(admin)
  const [search] = useSearchParams()
  const review = search.get('review') === 'lines'
  const { documentId } = useParams()
  const document = useAppStore(state => state.documents.find(item => item.id === documentId))
  const collection = useAppStore(state => state.collections.find(c => c.id === document?.collectionId))
  const allPages = useAppStore(state => state.pages)
  const [queuing, setQueuing] = useState(false)
  const [queueMessage, setQueueMessage] = useState('')
  const [progress, setProgress] = useState<BookSegmentProgress | null>(null)
  const progressPoll = useRef<{ stop: () => void } | null>(null)
  const loadWorkspace = useAppStore(state => state.loadWorkspace)
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [scribeMap, setScribeMap] = useState<ScribeMapEntry[] | null>(null)
  const [tipOpen, setTipOpen] = useState(false)
  const pages = useMemo(() => allPages.filter(page => page.documentId === documentId).sort((a, b) => a.pageNumber - b.pageNumber), [allPages, documentId])
  const visible = pages.filter(page => !query.trim() || String(page.pageNumber).includes(query.trim())
    || page.originalFilename.toLowerCase().includes(query.trim().toLowerCase()))
  const recordType = (document?.recordType || collection?.recordType) as RecordType | undefined
  const tip = recordType ? BOOK_TIPS[recordType] : undefined

  // Dica no canto superior direito: só na primeira visita a cada livro.
  useEffect(() => { if (documentId && tip) setTipOpen(!tipSeen(documentId)) }, [documentId, tip])
  const closeTip = () => { if (documentId) markTipSeen(documentId); setTipOpen(false) }

  // Acompanha a segmentação do livro até não haver páginas em andamento.
  const watchProgress = () => {
    if (!documentId) return
    progressPoll.current?.stop()
    let segmented = -1
    progressPoll.current = pollWhileVisible(async () => {
      const state = await apiDataService.getBookSegmentProgress(documentId)
      setProgress(state)
      if (segmented >= 0 && state.segmented !== segmented) void loadWorkspace()
      segmented = state.segmented
      if (state.running > 0) return 5000
      progressPoll.current?.stop()
      void loadWorkspace()
      return 60000
    })
  }
  useEffect(() => {
    setProgress(null); setQueueMessage('')
    if (admin && documentId) watchProgress()
    return () => progressPoll.current?.stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin, documentId])

  const queueBook = async () => {
    if (!documentId) return
    setQueuing(true); setQueueMessage('')
    try {
      const { queued, already_running = 0, already_segmented = 0, skipped_browser, mode } = await apiDataService.segmentDocument(documentId)
      const parts: string[] = []
      if (queued) parts.push(`${queued} ${queued === 1 ? 'página enviada' : 'páginas enviadas'} para a IA.`)
      if (already_running) parts.push(`${already_running} ${already_running === 1 ? 'página já estava' : 'páginas já estavam'} em processamento.`)
      if (!queued && !already_running) parts.push('Não há páginas sem segmentação neste livro.')
      if (already_segmented) parts.push(`${already_segmented} ${already_segmented === 1 ? 'página já segmentada não é refeita' : 'páginas já segmentadas não são refeitas'}; para refazer uma, use «Segmentar» na própria página.`)
      if (mode === 'queue' && queued) parts.push('O seu PC vai processá-las assim que estiver ligado.')
      if (skipped_browser) parts.push(`${skipped_browser} ${skipped_browser === 1 ? 'página existe' : 'páginas existem'} só na cache do navegador.`)
      setQueueMessage(parts.join(' '))
      watchProgress()
    } catch (error) {
      setQueueMessage(error instanceof Error ? error.message : 'Falha ao iniciar a segmentação.')
    } finally { setQueuing(false) }
  }

  const loadScribes = () => {
    if (!documentId || scribeMap) return
    apiDataService.getDocumentScribeMap(documentId).then(setScribeMap).catch(() => setScribeMap([]))
  }
  const scribeGroups = useMemo(() => {
    const byPage = new Map<string, ScribeMapEntry[]>()
    for (const entry of [...(scribeMap ?? [])].sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9))) {
      byPage.set(entry.page_label, [...(byPage.get(entry.page_label) ?? []), entry])
    }
    return [...byPage.entries()]
  }, [scribeMap])

  if (!document) return <main className="page-shell"><h1>Livro não encontrado</h1></main>
  const place = [collection?.parish || document.parish, collection?.municipality || document.municipality].filter(Boolean).join(', ')
  const details: [string, React.ReactNode][] = [
    ['Origem', document.sourceUrl ? <a href={document.sourceUrl} target="_blank" rel="noreferrer">Ver no arquivo digital</a> : null],
    ['Referência', document.archivalReference ? <span className="mono">{document.archivalReference.trim()}</span> : null],
    ['Detentor', document.holder || null],
    ['Unidade', document.unitCode || null],
    ['Nº do livro', document.bookNumber || null],
    ['Conservação', document.conservationState || null],
  ]

  return (
    <main className="page-shell book-page">
      <Link className="back-link" to={review ? '/line-review' : admin ? `/collections/${document.collectionId}` : '/documents'}><ArrowLeft size={15} /> {admin && !review ? 'Coleção' : 'Voltar aos livros'}</Link>

      <section className="book-heading">
        {recordType && <span className={`book-heading-icon type-mark ${recordTypeTone(recordType)}`}><RecordTypeIcon type={recordType} size={24} /></span>}
        <div>
          <h1>{document.title}</h1>
          {document.totalPages && pages.length < document.totalPages && <p>Livro parcial · {pages.length} de {document.totalPages} imagens
            {admin && <Link to={'/import-url?url='+encodeURIComponent(document.sourceUrl)}> · Completar livro</Link>}</p>}
          <p>{[place, `${pages.length} ${pages.length === 1 ? 'página' : 'páginas'}`].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="book-heading-actions">
          {tip && !tipOpen && <button className="icon-button always-visible" type="button" title="Dica para este livro" aria-label="Mostrar dica para este livro" onClick={() => setTipOpen(true)}><Lightbulb size={17} /></button>}
          <button className="icon-button always-visible" type="button" title="Mais detalhes sobre o livro" aria-label="Mais detalhes sobre o livro" aria-expanded={detailsOpen} onClick={() => setDetailsOpen(open => !open)}><Info size={17} /></button>
        </div>
      </section>

      <CommunityReferenceActions kind="document" id={document.id} />

      {admin && pages.length > 0 && <section className="ai-box" aria-label="Segmentação pela IA">
        <header><Sparkles size={16} aria-hidden="true" /><strong>Segmentação pela IA</strong><span className="badge">Administração</span></header>
        <p className="ai-box-hint">A IA propõe os contornos de todas as páginas que ainda não têm. As já segmentadas não são refeitas.</p>
        <div className="ai-box-actions"><button className="primary-button" type="button" disabled={queuing} onClick={() => void queueBook()}><Cpu size={16} /> Segmentar o livro inteiro</button></div>
        {progress && progress.running > 0 && <p className="ai-box-message" role="status">
          Segmentando: {progress.segmented} de {progress.total} páginas prontas, {progress.running} em andamento. Cada página leva cerca de um minuto.
        </p>}
        {queueMessage && <p className="ai-box-message">{queueMessage}</p>}
        <AiWorkerStatus status={aiStatus} />
      </section>}

      {detailsOpen && <section className="book-details card" aria-label="Mais detalhes sobre o livro">
        <div className="book-details-header"><strong>Mais detalhes sobre o livro</strong><button className="icon-button bare" type="button" aria-label="Fechar detalhes" onClick={() => setDetailsOpen(false)}><X size={16} /></button></div>
        <dl>{details.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        {document.notes && <p className="book-notes">{document.notes}</p>}
        {admin && <div className="book-admin">
          <strong>Administração</strong>
          <details onToggle={event => { if ((event.target as HTMLDetailsElement).open) loadScribes() }}>
            <summary><Feather size={14} /> Escribas por área</summary>
            {scribeMap === null ? <p role="status">Carregando…</p> : !scribeGroups.length ? <p className="confirm-empty">Nenhuma área delimitada neste livro ainda.</p>
              : scribeGroups.map(([pageLabel, entries]) => <div className="scribe-page-group" key={pageLabel}><h3>{pageLabel}</h3>
                <table className="scribe-table"><thead><tr><th>Área</th><th>Tipo</th><th>Escriba</th><th>Função</th></tr></thead>
                  <tbody>{entries.map(entry => <tr key={entry.region_id}><td>{entry.label}</td><td>{entry.kind}</td><td>{entry.scribe_name ?? '—'}</td><td>{entry.scribe_role ?? '—'}</td></tr>)}</tbody></table></div>)}
          </details>
        </div>}
      </section>}

      <BookContributors documentId={document.id} />

      <div className="book-toolbar">
        <span className="filter-count">{visible.length} {visible.length === 1 ? 'página' : 'páginas'}</span>
        {searchOpen
          ? <label className="search-field book-search"><Search size={16} /><input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="Número da página" aria-label="Procurar página" />
              <button className="icon-button bare" type="button" aria-label="Fechar pesquisa" onClick={() => { setQuery(''); setSearchOpen(false) }}><X size={14} /></button></label>
          : <button className="icon-button always-visible" type="button" title="Procurar página" aria-label="Procurar página" onClick={() => setSearchOpen(true)}><Search size={16} /></button>}
        <div className="segmented-control"><button className={view === 'grid' ? 'is-active' : ''} onClick={() => setView('grid')} title="Grade" type="button"><Grid2X2 size={16} /></button><button className={view === 'list' ? 'is-active' : ''} onClick={() => setView('list')} title="Lista" type="button"><List size={16} /></button></div>
      </div>

      <div className={`pages-browser ${view}`}>
        {visible.map(page => (
          <Link className="page-card" key={page.id} to={`/viewer/${page.id}${review ? '?review=lines' : ''}`}>
            <div className="page-card-image">{page.imageUrl ? <img src={page.imageUrl} alt={`Página ${page.pageNumber}`} loading="lazy" /> : <span className="no-image">Sem imagem</span>}<span className="page-number">{String(page.pageNumber).padStart(2, '0')}</span></div>
            <div className="page-card-info"><strong>Página {page.pageNumber}</strong><StatusBadge status={page.status} /></div>
          </Link>
        ))}
      </div>

      {tipOpen && tip && recordType && <aside className={`book-tip alert ${recordTypeTone(recordType)}`} role="dialog" aria-labelledby="book-tip-title">
        <span className="type-mark book-tip-icon"><RecordTypeIcon type={recordType} size={20} /></span>
        <div><strong id="book-tip-title">{tip.title}</strong><p>{tip.focus}</p></div>
        <button className="icon-button bare" type="button" aria-label="Entendi" title="Entendi" onClick={closeTip}><X size={16} /></button>
      </aside>}
    </main>
  )
}
