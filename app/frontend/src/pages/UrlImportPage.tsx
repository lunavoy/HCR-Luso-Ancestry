import { ArrowLeft, BookOpen, Check, Compass, ExternalLink, Globe, Link2, Loader2, MapPin, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { apiDataService, type ImportPreview, type ImportQuota } from '../services/dataService'
import { useAppStore } from '../stores/useAppStore'
import type { Place } from '../types/domain'
import { bookTitle, collectionTitle } from '../utils/collectionNaming'
import { Coverage } from './ParishSources'
import './collections.css'

const TOMBO_URL = 'https://tombo.pt/'

const missingLabels: Record<string, string> = {
  place: 'freguesia', period: 'período', record_type: 'tipo de livro',
}

export function UrlImportPage() {
  const navigate = useNavigate()
  const params = new URLSearchParams(window.location.search)
  const person = params.get('person')
  const [fact,setFact] = useState<'birth'|'marriage'|'death'|''>(
    params.get('event') === 'birth' ? 'birth' : params.get('event') === 'death' ? 'death' : params.get('event') === 'marriage' ? 'marriage' : '')
  const [range, setRange] = useState('')
  const [partial, setPartial] = useState(false)
  const collections = useAppStore(state => state.collections)
  const documents = useAppStore(state => state.documents)
  const addDocument = useAppStore(state => state.addDocument)
  const addPages = useAppStore(state => state.addPages)
  const [url, setUrl] = useState(params.get('url') ?? '')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [busy, setBusy] = useState<'resolve' | 'confirm' | null>(null)
  const [error, setError] = useState('')
  const [quota, setQuota] = useState<ImportQuota | null>(null)

  const [recordType, setRecordType] = useState('')
  const [startYear, setStartYear] = useState('')
  const [endYear, setEndYear] = useState('')
  const [bookNumber, setBookNumber] = useState('')
  const [conservationState, setConservationState] = useState('')
  const [notes, setNotes] = useState('')

  // Freguesia: sugestão do fundo ou escolha manual via Places.
  const [place, setPlace] = useState<Place | null>(null)
  const [useSuggestion, setUseSuggestion] = useState(true)
  const [placeQuery, setPlaceQuery] = useState('')
  const [placeResults, setPlaceResults] = useState<Place[]>([])
  const [placeOpen, setPlaceOpen] = useState(false)
  const placeBoxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    apiDataService.getImportQuota().then(setQuota).catch(reason => {
      setError(reason instanceof Error ? reason.message : 'Não foi possível consultar o limite de importação.')
    })
  }, [])

  const missing = useMemo(() => new Set(preview?.missing_required ?? []), [preview])
  const effectivePlaceId = place?.id ?? (useSuggestion ? preview?.suggested_place?.place_id : null) ?? null

  useEffect(() => {
    if (!placeQuery.trim() || place) { setPlaceResults([]); return }
    const handle = setTimeout(() => {
      const q = placeQuery.trim()
      if (q.length < 2) { setPlaceResults([]); return }
      Promise.all([
        apiDataService.listPlaces(q, 'freguesia_atual', 20),
        apiDataService.listPlaces(q, 'freguesia', 20),
      ]).then(([current, historic]) => {
        setPlaceResults([...current, ...historic]
          .sort((a, b) => a.name.localeCompare(b.name, 'pt')).slice(0, 20))
        setPlaceOpen(true)
      }).catch(() => setPlaceResults([]))
    }, 250)
    return () => clearTimeout(handle)
  }, [placeQuery, place])

  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (placeBoxRef.current && !placeBoxRef.current.contains(event.target as Node)) {
        setPlaceOpen(false)
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    return () => document.removeEventListener('mousedown', onMouseDown)
  }, [])

  const resolve = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    setBusy('resolve')
    try {
      const result = await apiDataService.resolveImport(url.trim())
      const file = new URL(url.trim(), window.location.href).searchParams.get('selectedFile')
      const page = result.pages.find(p => String(p.file_id) === file)
      setPartial(Boolean(person || file))
      setRange(page ? String(page.page_number) : '')
      setPreview(result)
      setPlace(null)
      setUseSuggestion(true)
      setPlaceQuery('')
      setPlaceResults([])
      setRecordType(result.record_type ?? '')
      setStartYear(result.date_initial?.slice(0, 4) ?? '')
      setEndYear(result.date_final?.slice(0, 4) ?? '')
      setNotes(`Origem: ${result.url}\nReferência: ${result.reference_code}\nDetentor: ${result.holder}`)
    } catch (reason) {
      setPreview(null)
      setError(reason instanceof Error ? reason.message : 'Não foi possível resolver o endereço.')
    } finally {
      setBusy(null)
    }
  }

  const numbers = new Set<number>()
  const valid = !partial || range.split(',').every(part => {
    if (!/^\s*\d+\s*(-\s*\d+)?\s*$/.test(part)) return false
    const [a, b = a] = part.split('-').map(Number)
    if (!a || b < a || b > (preview?.pages.length ?? 0)) return false
    for (let i = a; i <= b; i++) numbers.add(i)
    return true
  })
  const selected = preview?.pages.filter(p => !partial || numbers.has(p.page_number)) ?? []
  const saved = preview?.existing_pages ?? []
  const confirm = async () => {
    if (!preview) return
    setError('')
    setBusy('confirm')
    try {
      const result = await apiDataService.confirmImport({
        provider: preview.provider,
        doc_id: preview.doc_id,
        record_type: recordType || preview.record_type,
        start_year: startYear ? Number(startYear) : null,
        end_year: endYear ? Number(endYear) : null,
        unit_code: preview.segments?.unit || null,
        book_number: bookNumber.trim() || null,
        conservation_state: conservationState.trim() || null,
        place_id: effectivePlaceId,
        notes: notes.trim(),
        ...(person && fact ? {person_code: person, event: fact} : {}),
        pages: selected.map(page => ({
          file_id: page.file_id, filename: page.filename,
          frame_label: page.frame_label, page_number: page.page_number,
          source_url: page.source_url, thumbnail_url: page.thumbnail_url,
        })),
      })
      if (result.document && !documents.some(d => d.id === result.document.id)) addDocument(result.document)
      if (result.pages?.length) addPages(result.pages)
      // IMP-04: abre o visualizador na primeira imagem importada.
      const first = result.pages?.find(p => p.pageNumber === selected[0]?.page_number) ?? result.pages?.[0]
      navigate(first ? `/viewer/${first.id}` : `/documents/${result.document.id}`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Falha ao importar o documento.')
    } finally {
      setBusy(null)
    }
  }

  const canConfirm = Boolean((!person || (fact && recordType === (fact === 'birth' ? 'baptism' : fact))) && preview && effectivePlaceId && valid && selected.length > 0 && recordType
    && (startYear || endYear) && !(startYear && endYear && Number(startYear) > Number(endYear))
    && !busy && (saved.length > 0 || (quota?.can_import ?? preview.import_quota?.can_import ?? false)))

  const locationLabel = useSuggestion && !place && preview?.suggested_place
    ? [preview.suggested_place.parish, preview.suggested_place.municipality,
       preview.suggested_place.district].filter(Boolean).join(', ')
    : place
      ? [place.name, place.concelho_name || place.parent_name, place.distrito_name]
          .filter(Boolean).join(', ')
      : ''

  // Prévia dos nomes calculados; o backend recalcula na confirmação.
  const parish = place?.name ?? (useSuggestion ? preview?.suggested_place?.parish : '') ?? ''
  const municipality = place ? (place.concelho_name || place.parent_name || '') : (useSuggestion ? preview?.suggested_place?.municipality ?? '' : '')
  const district = place ? (place.distrito_name ?? '') : (useSuggestion ? preview?.suggested_place?.district ?? '' : '')
  const kind = recordType === 'baptism' ? 'batismo' : recordType === 'marriage' ? 'casamento' : recordType === 'death' ? 'obito' : undefined
  const previewCollection = kind && parish ? collectionTitle(kind, parish, municipality, district) : ''
  const previewBook = kind ? bookTitle(kind, startYear ? Number(startYear) : null, endYear ? Number(endYear) : null) : null
  const existing = kind ? collections.find(c => c.recordType === kind && (effectivePlaceId ? c.placeId === effectivePlaceId : c.parish === parish)) : undefined
  const duplicate = existing && preview ? documents.find(d => d.collectionId === existing.id && d.archivalReference.trim() === preview.reference_code.trim()) : undefined

  return (
    <main className="page-shell import-page">
      <Link className="back-link" to="/documents"><ArrowLeft size={15} /> Documentos</Link>
      <section className="page-heading">
        <p className="eyebrow">Entrada de acervo</p>
        <h1>Importar por URL</h1>
        <p>Informe um livro do DIGITARQ ou do Archeevo (Arquivo da Universidade de Coimbra). Os metadados e as imagens são consultados na fonte; os bytes da imagem não são armazenados permanentemente pela aplicação.</p>
      </section>

      <aside className="alert import-guide" aria-label="Como escolher livros">
        <Compass size={20} aria-hidden="true" />
        <div>
          <strong>Encontre os livros da freguesia no Tombo</strong>
          <p>No <a href={TOMBO_URL} target="_blank" rel="noreferrer">Tombo <ExternalLink size={12} aria-hidden="true" /></a>, procure a freguesia, escolha o tipo (batismos, casamentos ou óbitos) e o ano. Abra o livro no DIGITARQ e cole aqui o endereço. A coleção (tipo + freguesia) e o nome do livro (tipo + período) são definidos automaticamente.</p>
        </div>
      </aside>

      {quota && !quota.is_admin && (
        <section className="section-block import-quota" aria-live="polite">
          <strong>{quota.can_import ? 'Você pode importar um livro.' : 'Importação pausada até avançar a revisão.'}</strong>
          {quota.books.map(book => (
            <p key={book.document_id}>
              Livro em andamento · {book.verified_lines}/{book.total_lines} linhas verificadas
              {' · '}{book.percent}%{book.unlocks_next ? ' · próxima importação liberada' : ''}
            </p>
          ))}
          {!quota.books.length && <p>Importações compartilhadas com toda a comunidade.</p>}
        </section>
      )}
      {quota?.is_admin && <p className="saved-toast">Conta administradora · importações sem limite.</p>}

      <Coverage admin={Boolean(quota?.is_admin)} />
      {person && <div className="source-selection">
        <label>Evento de <Link to={`/pessoas/${person}`}>{person}</Link>
          <select value={fact} onChange={e => setFact(e.target.value as typeof fact)}>
            <option value="">Escolha o evento</option>
            <option value="birth">Nascimento · Batismo</option>
            {params.get('event') !== 'birth' && <><option value="marriage">Casamento</option><option value="death">Óbito</option></>}
          </select>
        </label>
        {preview && fact && recordType !== (fact === 'birth' ? 'baptism' : fact) && <p role="alert">O tipo de livro precisa corresponder ao evento.</p>}
        Todas as páginas selecionadas serão anexadas a este evento.
      </div>}
      <form className="import-url-form"  onSubmit={resolve}>
        <label className="search-field grow"><Link2 size={17} />
          <input value={url} onChange={event => { setUrl(event.target.value); setPreview(null) }}
            placeholder="DIGITARQ /documentDetails/… ou Archeevo /viewer/descriptions/…" required />
        </label>
        <button className="primary-button" disabled={busy !== null || !url.trim()} type="submit">
          {busy === 'resolve' ? <Loader2 size={16} className="spin" /> : <Globe size={16} />} Resolver
        </button>
      </form>
      {error && <p className="error-text">{error}</p>}
      {!quota && !error && <p role="status">Consultando limite de importação…</p>}

      {startYear && endYear && Number(startYear) > Number(endYear) && <p className="error-text">O ano inicial não pode ser posterior ao ano final.</p>}
      {preview && (
        <section className="import-queue">
          <div className="section-heading">
            <div>
              <h2>{preview.title || 'Documento'}</h2>
              <p>
                <span className="mono">{preview.reference_code}</span>
                {preview.holder && <> · {preview.holder}</>}
                {preview.parent_title && <> · {preview.parent_title}</>}
                {' · '}{preview.pages.length} imagens
                {(preview.date_initial || preview.date_final) &&
                  <> · {preview.date_initial?.slice(0, 4)}–{preview.date_final?.slice(0, 4)}</>}
              </p>
            </div>
            {preview.missing_required.length > 0 && (
              <span className="error-text">
                Faltam: {preview.missing_required.map(key => missingLabels[key] ?? key).join(', ')}
              </span>
            )}
          </div>

          <fieldset className="source-selection">
            <legend>Imagens a importar</legend>
            <label><input type="radio" checked={!partial} onChange={() => setPartial(false)} /> Livro inteiro</label>
            <label><input type="radio" checked={partial} onChange={() => setPartial(true)} /> Páginas específicas</label>
            {partial && <label>Páginas ou intervalos<input placeholder="18-19, 23" value={range} onChange={e => setRange(e.target.value)} /></label>}
            {!valid && <small>Informe páginas de 1 a {preview.pages.length}. Exemplo: 18-19.</small>}
            {saved.length > 0 && <p>Já disponíveis ({saved.length} de {preview.pages.length}) · {saved.join(', ')}. As páginas e suas marcações serão preservadas.</p>}
            {valid && <strong>{selected.filter(p => !saved.includes(p.page_number)).length} novas · {selected.filter(p => saved.includes(p.page_number)).length} reutilizadas</strong>}
          </fieldset>
          {valid && selected.length > 0 && (
            <div className="queue-list">
              {selected.slice(0, 12).map(page => (
                <div className="queue-item" key={page.file_id}>
                  <div className="queue-preview">
                    {page.thumbnail_url
                      ? <img src={page.thumbnail_url} alt={page.filename} loading="lazy" />
                      : <Globe size={21} />}
                  </div>
                  <div className="queue-name">
                    <strong>{page.frame_label || `pág. ${page.page_number}`}</strong>
                    <span className="mono">{page.filename}</span>
                  </div>
                  <a className="icon-button always-visible bare" href={page.source_url} target="_blank" rel="noreferrer" title="Ver imagem original">
                    <Globe size={16} />
                  </a>
                </div>
              ))}
              {selected.length > 12 && (
                <p className="queue-more">… e mais {selected.length - 12} imagens</p>
              )}
            </div>
          )}

          <div className="form-grid import-confirm-grid">
            <label><span>Tipo de livro</span>
              <select value={recordType} onChange={event => setRecordType(event.target.value)}>
                <option value="">—</option>
                <option value="baptism">Batismos</option>
                <option value="marriage">Casamentos</option>
                <option value="death">Óbitos</option>
              </select>
            </label>
            <div className="field-pair">
              <label><span>Ano inicial</span>
                <input type="number" value={startYear} onChange={event => setStartYear(event.target.value)} />
              </label>
              <label><span>Ano final</span>
                <input type="number" value={endYear} onChange={event => setEndYear(event.target.value)} />
              </label>
            </div>
            <div className="full-field place-picker" ref={placeBoxRef}>
              <span>Freguesia</span>
              {useSuggestion && preview.suggested_place && !place ? (
                <div className="place-suggested">
                  <MapPin size={15} />
                  <span><strong>{preview.suggested_place.parish}</strong>
                    {locationLabel && <> · {locationLabel}</>}</span>
                  <button className="icon-button bare" type="button" title="Escolher outra freguesia"
                    onClick={() => { setUseSuggestion(false); setPlaceQuery(''); setPlaceOpen(true) }}><Search size={14} /></button>
                </div>
              ) : place ? (
                <div className="place-suggested">
                  <MapPin size={15} />
                  <span><strong>{place.name}</strong>
                    {locationLabel && <> · {locationLabel}</>}</span>
                  <button className="icon-button bare" type="button" title="Limpar"
                    onClick={() => { setPlace(null); setUseSuggestion(false); setPlaceQuery('') }}><X size={14} /></button>
                </div>
              ) : (
                <>
                  <input
                    type="search"
                    value={placeQuery}
                    onChange={event => { setPlaceQuery(event.target.value); setPlaceOpen(true) }}
                    onFocus={() => placeQuery.trim().length >= 2 && setPlaceOpen(true)}
                    autoFocus
                    placeholder="Pesquisar freguesia (ex.: Santa Valha)…"
                    autoComplete="off"
                    required={missing.has('place')}
                  />
                  {placeOpen && placeResults.length > 0 && (
                    <ul className="place-results">
                      {placeResults.map(item => (
                        <li key={item.id}>
                          <button type="button" onClick={() => {
                            setPlace(item); setPlaceQuery(item.name); setPlaceOpen(false)
                          }}>
                            <strong>{item.name}</strong>
                            <small>{[item.concelho_name || item.parent_name, item.distrito_name]
                              .filter(Boolean).join(' · ')}</small>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <small>
                    A paróquia, o concelho e o distrito são derivados da freguesia.
                    {' '}<Link to="/places" target="_blank" rel="noreferrer">A freguesia não existe? Criar em Places</Link>
                  </small>
                </>
              )}
            </div>
            <div className="field-pair">
              <label><span>Número do livro <small>(opcional)</small></span>
                <input value={bookNumber} onChange={event => setBookNumber(event.target.value)} placeholder="Ex.: 12" />
              </label>
              <label><span>Estado de conservação <small>(opcional)</small></span>
                <input value={conservationState} onChange={event => setConservationState(event.target.value)} placeholder="Ex.: Bom" />
              </label>
            </div>
            <label className="full-field"><span>Notas / proveniência</span>
              <textarea value={notes} onChange={event => setNotes(event.target.value)} rows={2} />
            </label>
          </div>

          <div className="import-naming" aria-live="polite">
            <div className="naming-preview">
              <span className="eyebrow">Coleção {existing ? '· já existe' : '· será criada'}</span>
              <strong>{existing?.title ?? (previewCollection || 'Escolha a freguesia e o tipo')}</strong>
              <small>{existing?.subtitle || preview.naming?.collection_subtitle || 'Tipo de registro + freguesia'}</small>
            </div>
            <div className="naming-preview">
              <span className="eyebrow"><BookOpen size={12} aria-hidden="true" /> Livro</span>
              <strong>{previewBook ?? 'Informe o período'}</strong>
              <small><span className="mono">{preview.reference_code}</span></small>
            </div>
          </div>
          {duplicate && !saved.length && <p className="error-text" role="alert">Este livro já está na coleção como «{duplicate.title}».</p>}

          <div className="queue-footer">
            <span>Apenas metadados e URLs são guardados — a visualização usa a fonte original.</span>
            <button className="primary-button" disabled={!canConfirm} onClick={() => void confirm()} type="button">
              {busy === 'confirm' ? <Loader2 size={16} className="spin" /> : <Check size={16} />}
              Confirmar {selected.length} {selected.length === 1 ? "imagem" : "imagens"}
            </button>
          </div>
        </section>
      )}

    </main>
  )
}
