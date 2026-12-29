import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useWorkspaceRole } from '../components/auth/AuthProvider'
import { CurationActions, CurationStatusMark, ItemPoints } from '../components/curation/CurationParts'
import { PolygonCrop } from '../components/ui/PolygonCrop'
import { useAppStore } from '../stores/useAppStore'
import { regionTypeLabels } from '../utils/format'
import {
  ITEM_LABELS, LAYER_LABELS, STATUS_LABELS, getCurationBook, getCurationPage,
  type CurationBook, type CurationCounts, type CurationItem, type CurationLayer, type CurationLine, type CurationPage,
  type CurationRegion, type CurationStatus,
} from '../services/curationService'
import '../styles/curation.css'

type Filter = 'all' | CurationStatus | 'approved'
const LAYERS: CurationLayer[] = ['lines', 'regions', 'words']
const FILTERS: Filter[] = ['all', 'ready', 'near', 'below', 'returned', 'approved']
const FILTER_LABELS: Record<Filter, string> = { all: 'Todas', ...STATUS_LABELS, approved: 'aprovadas' }
const LAYER_HINTS: Record<CurationLayer, string> = {
  lines: 'Entram no fine-tuning da IA de leitura.',
  regions: 'Contorno e função de cada parte da página.',
  words: 'Contorno e leitura de cada ocorrência.',
}

function CountsBar({ counts }: { counts: CurationCounts }) {
  const total = Math.max(1, counts.total)
  return <div className="curation-stack" aria-hidden="true">
    {(['ready', 'near', 'below', 'returned'] as const).map(key => counts[key] > 0 &&
      <span key={key} className={`is-${key}`} style={{ width: `${(counts[key] / total) * 100}%` }} />)}
  </div>
}

function itemTitle(layer: CurationLayer, item: CurationItem, index: number) {
  if (layer === 'regions') {
    const region = item as CurationRegion
    return `${ITEM_LABELS.regions} ${index + 1} · ${region.region_type ? regionTypeLabels[region.region_type] ?? region.region_type : 'sem função'}`
  }
  return `${ITEM_LABELS[layer]} ${index + 1}`
}

/** Curadoria do treino: o que já tem pontos suficientes e o que a administração aprova ou devolve. */
export function CurationPage() {
  const admin = useWorkspaceRole() === 'admin'
  const [search, setSearch] = useSearchParams()
  const documents = useAppStore(state => state.documents)
  const allPages = useAppStore(state => state.pages)
  const books = useMemo(() => documents.filter(document => allPages.some(page => page.documentId === document.id)), [documents, allPages])
  const bookId = search.get('book') ?? books[0]?.id ?? null
  const [book, setBook] = useState<CurationBook>()
  const [detail, setDetail] = useState<CurationPage>()
  const [error, setError] = useState('')
  const [layer, setLayer] = useState<CurationLayer>(() => (LAYERS as string[]).includes(search.get('layer') ?? '') ? search.get('layer') as CurationLayer : 'lines')
  const [filter, setFilter] = useState<Filter>('all')
  const [focused, setFocused] = useState<string | null>(search.get('item'))
  const pageId = search.get('page') ?? book?.pages.find(page => page[layer].total > 0)?.id ?? book?.pages[0]?.id ?? null

  const update = (changes: Record<string, string | null>) => setSearch(current => {
    const next = new URLSearchParams(current)
    Object.entries(changes).forEach(([key, value]) => value === null ? next.delete(key) : next.set(key, value))
    return next
  }, { replace: true })

  const loadBook = useCallback(() => {
    if (!bookId) return
    getCurationBook(bookId).then(value => { setBook(value); setError('') }).catch((reason: Error) => setError(reason.message))
  }, [bookId])
  useEffect(() => { setBook(undefined); loadBook() }, [loadBook])
  useEffect(() => {
    if (!pageId) return
    setDetail(undefined)
    getCurationPage(pageId).then(setDetail).catch((reason: Error) => setError(reason.message))
  }, [pageId])
  useEffect(() => {
    if (!focused || !detail) return
    window.requestAnimationFrame(() => document.getElementById(`curation-${focused}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
  }, [focused, detail, layer])

  const decided = (value: CurationPage) => { setDetail(value); loadBook() }

  if (!admin) return <main className="page-shell"><h1>Curadoria do treino</h1><p>Esta área é da administração.</p></main>

  const items = (detail?.[layer] ?? []) as CurationItem[]
  const shown = items.filter(item => filter === 'all' || (filter === 'approved' ? item.curation?.decision === 'approved' : item.status === filter))
  const threshold = detail?.rules.threshold ?? book?.rules.threshold ?? 10
  const imageUrl = detail?.page.image_url ?? ''
  const size = detail?.page.width && detail.page.height ? { w: detail.page.width, h: detail.page.height } : undefined

  return <main className="page-shell curation-page">
    <header className="curation-header">
      <div>
        <p className="eyebrow">Administração</p>
        <h1>Curadoria do treino</h1>
        <p>Quantos pontos cada linha, área e palavra já reuniu e o que está pronto para o fine-tuning. Aprove o que você conferiu. Devolva o que precisa de mais revisão: a linha devolvida fica fora do treino até mudar.</p>
      </div>
      <label className="stage-card">Livro
        <select value={bookId ?? ''} onChange={event => update({ book: event.target.value, page: null, item: null })}>
          {books.length === 0 && <option value="">Nenhum livro com páginas</option>}
          {books.map(document => <option key={document.id} value={document.id}>{document.title}</option>)}
        </select>
      </label>
    </header>

    {error && <p className="stage-notice is-error" role="alert">{error}</p>}
    {!book && !error && bookId && <p role="status">Somando os pontos do livro…</p>}

    {book && <>
      <section className="curation-totals" aria-label="Resumo do livro">
        {LAYERS.map(kind => {
          const counts = book.totals[kind]
          return <button key={kind} type="button" className={`curation-total ${kind === layer ? 'is-active' : ''}`} onClick={() => { setLayer(kind); setFilter('all') }} aria-pressed={kind === layer}>
            <span className="curation-total-title">{LAYER_LABELS[kind]}</span>
            <strong>{counts.ready} <small>de {counts.total} prontas</small></strong>
            <CountsBar counts={counts} />
            <span className="curation-total-detail">{counts.near} perto · {counts.below} abaixo · {counts.returned} devolvidas · {counts.approved} aprovadas</span>
            <small>{LAYER_HINTS[kind]}</small>
          </button>
        })}
      </section>
      <p className="training-rule">{book.rules[layer]} {book.rules.near_text} <Link to="/training">Treino HTR</Link></p>

      <div className="curation-layout">
        <nav className="curation-pages" aria-label="Páginas do livro">
          {book.pages.map(page => <button key={page.id} type="button" className={page.id === pageId ? 'is-active' : ''}
            aria-current={page.id === pageId ? 'page' : undefined} onClick={() => { update({ page: page.id, item: null }); setFocused(null) }}>
            <span>Página {page.number ?? '?'}</span>
            <small>{page[layer].ready}/{page[layer].total} prontas{page[layer].returned ? ` · ${page[layer].returned} devolvidas` : ''}</small>
            <CountsBar counts={page[layer]} />
          </button>)}
        </nav>

        <section className="curation-detail" aria-label="Itens da página">
          {!detail ? <p role="status">Carregando a página…</p> : <>
            <div className="curation-detail-head">
              <h2>Página {detail.page.number ?? '?'} · {LAYER_LABELS[layer]}</h2>
              <Link className="secondary-button" to={`/viewer/${detail.page.id}?segment=${layer}`}>Abrir no editor</Link>
            </div>
            <div className="curation-filters" role="group" aria-label="Filtrar">
              {FILTERS.map(value => {
                const count = value === 'all' ? items.length : value === 'approved' ? items.filter(item => item.curation?.decision === 'approved').length : items.filter(item => item.status === value).length
                return <button key={value} type="button" className={`btn quiet small ${filter === value ? 'is-selected' : ''}`} aria-pressed={filter === value} onClick={() => setFilter(value)}>
                  {FILTER_LABELS[value]} ({count})</button>
              })}
            </div>

            {size && imageUrl && items.length > 0 && <figure className="curation-map">
              <svg viewBox={`0 0 ${size.w} ${size.h}`} role="img" aria-label={`Mapa da página com ${LAYER_LABELS[layer].toLowerCase()} por estado`}>
                <image href={imageUrl} width={size.w} height={size.h} />
                {items.map(item => <polygon key={item.id} points={item.polygon.map(point => `${point.x},${point.y}`).join(' ')}
                  className={`is-${item.status} ${item.id === focused ? 'is-focused' : ''} ${shown.includes(item) ? '' : 'is-hidden'}`}
                  onClick={() => setFocused(item.id)}><title>{STATUS_LABELS[item.status]}</title></polygon>)}
              </svg>
              <figcaption><span className="is-ready" /> pronta <span className="is-near" /> perto <span className="is-below" /> abaixo <span className="is-returned" /> devolvida</figcaption>
            </figure>}

            {shown.length === 0 ? <p className="stage-muted">Nada nesta página com esse filtro.</p>
              : <ul className="curation-list">{shown.map(item => {
                const index = items.indexOf(item)
                return <li key={item.id} id={`curation-${item.id}`} className={`curation-row is-${item.status} ${item.id === focused ? 'is-focused' : ''}`}
                  onClick={() => setFocused(item.id)}>
                  {imageUrl && item.polygon.length >= 3 && <PolygonCrop src={imageUrl} polygon={item.polygon} size={size} maxHeight={layer === 'regions' ? 180 : layer === 'lines' ? 80 : 60} className="curation-crop" />}
                  <div className="curation-row-body">
                    <div className="curation-row-head"><strong>{itemTitle(layer, item, index)}</strong><CurationStatusMark status={item.status} />
                      <Link className="btn quiet small" to={`/viewer/${detail.page.id}?segment=${layer}&annotation=${item.id}`} onClick={event => event.stopPropagation()}>Abrir no editor</Link></div>
                    {'text' in item && item.text && <p className="curation-text">{item.text}</p>}
                    <ItemPoints layer={layer} item={item} threshold={threshold} />
                    {layer === 'lines' && (item as CurationLine).reason && item.status !== 'returned' && <small className="stage-muted">Falta: {(item as CurationLine).reason_label}</small>}
                    {layer === 'regions' && (item as CurationRegion).record_check?.not_record ? <small className="stage-muted">Indicada como «não é registro paroquial» ({(item as CurationRegion).record_check!.not_record} pts).</small> : null}
                    <CurationActions pageId={detail.page.id} layer={layer} item={item} onDone={decided} />
                  </div>
                </li>
              })}</ul>}
          </>}
        </section>
      </div>
    </>}
  </main>
}
