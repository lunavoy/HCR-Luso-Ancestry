import { DialogBackdrop } from '../components/ui/DialogBackdrop'
import { useEffect, useRef, useState } from 'react'
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { GlyphCanvas, type GlyphTool } from '../components/paleography/GlyphCanvas'
import { useSession, useWorkspaceRole } from '../components/auth/AuthProvider'
import { apiDataService } from '../services/dataService'
import { paleography } from '../services/paleographyService'
import { useAppStore } from '../stores/useAppStore'
import type { Annotation, Page } from '../types/domain'
import { emptyLabel, type Glyph, type GlyphGeometry, type GlyphRevision, type PaleographicLabel } from '../types/paleography'
import './paleography.css'
import { useContributions } from '../components/contributions/ContributionProvider'

const noGeometry = (): GlyphGeometry => ({ kind: 'rectangle', points: [], strokes: [] })
const message = (error: unknown) => error instanceof Error ? error.message : 'Não foi possível concluir a operação.'
const labelOnly = (label: PaleographicLabel): PaleographicLabel => ({
  character: label.character, reading: label.reading, category: label.category, variant: label.variant,
  position: label.position, legibility: label.legibility, notes: label.notes,
})

export function PaleographyPage() {
  const { visit } = useContributions()
  const { pageId } = useParams()
  const navigate = useNavigate()
  const [search] = useSearchParams()
  const documents = useAppStore(state => state.documents)
  const [source, setSource] = useState<{ pageId: string; documentId: string; error?: string }>()
  const documentId = pageId ? (source?.pageId === pageId ? source.documentId : '') : search.get('document') ?? ''
  useEffect(() => {
    if(pageId&&documentId) visit({pageId,documentId,stage:'characters',tab:'transcription'})
  }, [pageId,documentId,visit])
  const [listing, setListing] = useState<{ documentId: string; pages: Page[]; error?: string }>()
  const pages = listing?.documentId === documentId ? listing.pages : []
  const error = (source && source.pageId === pageId ? source.error : '') || (listing?.documentId === documentId ? listing.error : '')
  useEffect(() => {
    const controller = new AbortController()
    if (!pageId) return
    void apiDataService.getPage(pageId).then(page => { if (!controller.signal.aborted) setSource({ pageId, documentId: page.documentId }) })
      .catch(error => { if (!controller.signal.aborted) setSource({ pageId, documentId: '', error: message(error) }) })
    return () => controller.abort()
  }, [pageId])
  useEffect(() => {
    const controller = new AbortController()
    if (documentId) void apiDataService.listPages(documentId).then(pages => { if (!controller.signal.aborted) setListing({ documentId, pages }) })
      .catch(error => { if (!controller.signal.aborted) setListing({ documentId, pages: [], error: message(error) }) })
    return () => controller.abort()
  }, [documentId])
  return <main className="page-shell paleography-page">
    <div className="page-heading"><div><p className="eyebrow">Anotação paleográfica</p><h1>Verificação de caracteres</h1>
      <p>Selecione uma linha segmentada, delimite a forma gráfica e registre sua interpretação.</p></div>
      {pageId && <Link className="secondary-button" to={`/viewer/${pageId}`}>Voltar à correção de linhas</Link>}
    </div>
    <div className="glyph-source-picker">
      <label>Livro<select value={documentId} onChange={e => navigate(`/paleography?document=${encodeURIComponent(e.target.value)}`)}>
        <option value="">Escolha um livro</option>{documents.map(doc => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
      </select></label>
      <label>Página<select value={pageId ?? ''} disabled={!documentId} onChange={e => navigate(e.target.value ? `/paleography/${e.target.value}` : '/paleography')}>
        <option value="">Escolha uma página</option>{pages.map(page => <option key={page.id} value={page.id}>Página {page.pageNumber} · {page.originalFilename}</option>)}
      </select></label>
    </div>
    {error && <p className="error-text" role="alert">{error}</p>}
    {pageId ? <GlyphWorkbench key={pageId} pageId={pageId} /> : <div className="glyph-empty">
      <h2>Da linha ao caractere</h2><p>Comece por um livro e uma página. As linhas e as palavras seguem a organização já existente no acervo.</p>
      <ol><li>Segmente e corrija as linhas no editor.</li><li>Delimite caracteres e acrescente traços auxiliares.</li><li>Confira o recorte original e valide a identificação.</li></ol>
      <p>Leituras incertas e desconhecidas são permitidas. A criação de conjuntos de treino e o classificador visual pertencem às próximas etapas.</p>
    </div>}
  </main>
}

function GlyphWorkbench({ pageId }: { pageId: string }) {
  const userId = useSession()?.user.id
  const admin = useWorkspaceRole() === 'admin'
  const [page, setPage] = useState<Page>()
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [glyphs, setGlyphs] = useState<Glyph[]>([])
  const [lineId, setLineId] = useState('')
  const [selected, setSelected] = useState<Glyph>()
  const [geometry, setGeometry] = useState<GlyphGeometry>(noGeometry)
  const [tool, setTool] = useState<GlyphTool>('rectangle')
  const [label, setLabel] = useState<PaleographicLabel>({ ...emptyLabel })
  const [wordId, setWordId] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [history, setHistory] = useState<GlyphRevision[] | null>(null)
  const [pending, setPending] = useState<(() => void) | null>(null)
  const mounted = useRef(true)
  const blocker = useBlocker(dirty || busy)
  useEffect(() => {
    mounted.current = true
    const controller = new AbortController()
    void Promise.allSettled([apiDataService.getPage(pageId), apiDataService.listAnnotations(pageId), paleography.listPage(pageId)])
      .then(([p, a, g]) => {
        if (controller.signal.aborted) return
        if (p.status === 'fulfilled') setPage(p.value)
        if (a.status === 'fulfilled') { setAnnotations(a.value); setLineId(a.value.filter(item => item.type === 'line').sort((x,y) => x.readingOrder-y.readingOrder)[0]?.id ?? '') }
        if (g.status === 'fulfilled') setGlyphs(g.value)
        const failed = [p, a, g].find(result => result.status === 'rejected')
        if (failed?.status === 'rejected') setError(message(failed.reason))
        setLoading(false)
      })
    return () => { controller.abort(); mounted.current = false }
  }, [pageId])
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty || busy) event.preventDefault() }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [dirty, busy])
  const lines = annotations.filter(item => item.type === 'line').sort((a,b) => a.readingOrder-b.readingOrder)
  const line = lines.find(item => item.id === lineId)
  const words = annotations.filter(item => item.type === 'word' && item.parentId === lineId).sort((a,b) => a.readingOrder-b.readingOrder)
  const currentGlyphs = glyphs.filter(glyph => glyph.line_id === lineId)
  const writable = !selected || admin || selected.created_by === userId
  const original = selected?.images.find(image => image.kind === 'original')
  const [previewKind, setPreviewKind] = useState('original')
  const preview = selected?.images.find(image => image.kind === previewKind)
  function reset(glyph?: Glyph) {
    setSelected(glyph); setGeometry(glyph?.geometry ?? noGeometry()); setLabel(glyph ? labelOnly(glyph.label) : { ...emptyLabel })
    setTool(glyph ? 'select' : 'rectangle')
    setWordId(glyph?.word_id ?? null); setDirty(false); setHistory(null); setNotice(''); setPreviewKind('original')
  }
  function guarded(action: () => void) {
    if (busy) return
    if (dirty) setPending(() => action)
    else action()
  }
  function replace(glyph: Glyph) {
    setGlyphs(items => [...items.filter(item => item.id !== glyph.id), glyph].sort((a,b) => a.created_at.localeCompare(b.created_at)))
    reset(glyph)
  }
  async function run(action: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('')
    try { await action() } catch (error) { if (mounted.current) setError(message(error)) }
    finally { if (mounted.current) setBusy(false) }
  }
  async function save() {
    if (!page || !line) return
    await run(async () => {
      const saved = selected ? await paleography.update(selected, wordId, geometry, label)
        : await paleography.create(line.id, wordId, page.sha256 ?? '', geometry, label)
      replace(saved)
      // Identidade já persistida. Se a extração falhar, o rascunho continua editável.
      if (!saved.images.some(image => image.kind === 'original')) {
        try { replace(await paleography.process(saved)) }
        catch (error) { throw new Error(`Anotação salva; o recorte ainda precisa ser gerado. ${message(error)}`) }
      }
      setNotice('Anotação salva. Confira a evidência visual antes de validar.')
    })
  }
  const changeLabel = <K extends keyof PaleographicLabel>(key: K, value: PaleographicLabel[K]) => { setLabel(current => ({ ...current, [key]: value })); setDirty(true) }
  const unicode = Array.from(label.character).map(char => `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`).join(' ')
  if (loading) return <p role="status">Carregando linhas e anotações…</p>
  if (!page) return <p className="error-text" role="alert">{error || 'Página indisponível.'}</p>
  return <>
    {error && <p className="error-text" role="alert">{error}</p>}
    {notice && <p className="glyph-notice" role="status">{notice}</p>}
    {!lines.length ? <div className="glyph-empty"><h2>Esta página ainda não tem linhas</h2><p>Execute a segmentação Kraken e salve as linhas antes de anotar caracteres.</p><Link to={`/viewer/${pageId}`}>Abrir o editor da página</Link></div> : <>
      <div className="glyph-workflow"><span>01 · Linhas segmentadas</span><strong>02 · Caracteres e evidência visual</strong><span>03 · Identificação e validação</span></div>
      <div className="glyph-line-picker"><label>Linha de origem<select value={lineId} disabled={busy} onChange={e => { const nextLineId = e.target.value; guarded(() => { setLineId(nextLineId); reset() }) }}>
        {lines.map(line => <option key={line.id} value={line.id}>Linha {line.readingOrder} · {(line.correctedText ?? line.predictedText ?? 'Sem transcrição').slice(0,90)}</option>)}
      </select></label><span>{currentGlyphs.length} caracteres · {currentGlyphs.filter(g => g.status === 'validated').length} validados</span></div>
      {line && <div className="glyph-workbench">
        <aside className="glyph-list"><h2>Caracteres da linha</h2>
          <button type="button" className="primary-button" disabled={busy} onClick={() => guarded(() => reset())}>Novo caractere</button>
          {!currentGlyphs.length && <p>Ainda não há anotações nesta linha. Selecione uma forma na imagem.</p>}
          {currentGlyphs.map(g => <button className={`glyph-list-item ${selected?.id === g.id ? 'is-selected' : ''}`} type="button" key={g.id} disabled={busy}
            onClick={() => guarded(() => reset(g))}>
            <strong>{g.label.character || '?'}</strong><span>{g.label.variant || 'Sem variante'}<small>{g.status === 'validated' ? 'Validado' : 'Rascunho'} · {g.label.reading === 'unknown' ? 'Leitura desconhecida' : g.label.reading === 'uncertain' ? 'Leitura incerta' : 'Identificado'}</small></span>
          </button>)}
        </aside>
        <section className="glyph-visual" aria-label="Evidência visual e contexto">
          <GlyphCanvas key={line.id} page={page} line={line} glyphs={currentGlyphs} selected={selected?.id} geometry={geometry}
            tool={tool} onToolChange={setTool}
            disabled={busy || !writable} onChange={next => { setGeometry(next); setDirty(true) }} onSelect={glyph => guarded(() => reset(glyph))} />
          <div className="glyph-context"><h2>Contexto da linha</h2><p className="glyph-transcription">{line.correctedText ?? line.predictedText ?? 'Sem transcrição disponível.'}</p>
            <p>O contexto auxilia a interpretação. Ele não constitui evidência de reconhecimento visual do caractere.</p>
            {selected?.source_snapshot.transcriptions.filter(t => t.source === 'htr').slice(0,1).map(t => <div key={t.id}><strong>Hipótese HTR preservada na origem</strong><p className="glyph-transcription">{t.text}</p><small>Modelo: {t.model_name ?? 'não informado'}{t.confidence != null ? ` · confiança da sequência: ${t.confidence}` : ''}</small></div>)}
          </div>
          <div className="glyph-crop"><h2>Recorte individual</h2>
            {dirty && <p>Há alterações pendentes. O recorte exibido corresponde à última versão salva.</p>}
            {selected?.images.length ? <><label>Visualização<select value={previewKind} onChange={e => setPreviewKind(e.target.value)}>
              {selected.images.map(image => <option key={image.id} value={image.kind}>{{ original: 'Original', grayscale: 'Escala de cinza', contrast: 'Contraste', binarized: 'Binarização', mask: 'Máscara do polígono' }[image.kind]}</option>)}
            </select></label>{preview?.url && <img src={preview.url} alt={`Recorte: ${preview.kind}`} />}<p>O original mantém os pixels do documento. A máscara e as versões processadas são arquivos independentes.</p></>
              : <p>Salve a seleção para extrair o recorte da imagem original.</p>}
            {selected && writable && <button className="secondary-button" type="button" disabled={busy || dirty} onClick={() => void run(async () => { replace(await paleography.process(selected)); setNotice('Recortes gerados a partir da imagem original.') })}>Gerar recortes</button>}
          </div>
        </section>
        <section className="glyph-identification"><h2>Identificação paleográfica</h2>
          <p className="glyph-active-label" role="status">{selected ? `Caractere ativo: ${selected.label.character || 'leitura desconhecida'}` : 'Novo caractere · anotação independente'}</p>
          {!writable && <p>Você pode consultar esta anotação. A edição é feita pelo autor ou administrador.</p>}
          <form onSubmit={e => { e.preventDefault(); void save() }}>
            <fieldset disabled={busy || !writable}><legend>Interpretação do pesquisador</legend>
              <label>Estado da leitura<select value={label.reading} onChange={e => { const reading = e.target.value as PaleographicLabel['reading']; setLabel(current => ({ ...current, reading, character: reading === 'unknown' ? '' : current.character })); setDirty(true) }}>
                <option value="unknown">Desconhecida</option><option value="uncertain">Incerta / hipótese</option><option value="identified">Identificada</option>
              </select></label>
              <label>Caractere ou sequência<input value={label.character} maxLength={64} disabled={label.reading === 'unknown'} spellCheck={false} placeholder="Letra, ligadura, abreviatura…" onChange={e => changeLabel('character', e.target.value)} /></label>
              <label>Código Unicode<output>{unicode || 'Sem atribuição'}</output></label>
              <label>Categoria<select value={label.category} onChange={e => changeLabel('category', e.target.value as PaleographicLabel['category'])}>
                {Object.entries({ unknown: 'Não determinada', letter: 'Letra (qualquer alfabeto)', diacritic: 'Diacrítico', abbreviation: 'Abreviatura', ligature: 'Ligadura', symbol: 'Sinal / símbolo' }).map(([value,text]) => <option key={value} value={value}>{text}</option>)}
              </select></label>
              <label>Variante gráfica<input value={label.variant} maxLength={200} onChange={e => changeLabel('variant', e.target.value)} placeholder="Ex.: cursiva 01" /></label>
              <label>Palavra de origem<select value={wordId ?? ''} onChange={e => { setWordId(e.target.value || null); setDirty(true) }}><option value="">Sem associação / não segmentada</option>
                {words.map(word => <option key={word.id} value={word.id}>Palavra {word.readingOrder} · {word.correctedText ?? word.predictedText ?? 'Sem texto'}</option>)}
              </select></label>
              <label>Posição na palavra<select value={label.position} onChange={e => changeLabel('position', e.target.value as PaleographicLabel['position'])}>
                {Object.entries({ unknown: 'Não determinada', initial: 'Inicial', medial: 'Medial', final: 'Final', isolated: 'Isolada' }).map(([value,text]) => <option key={value} value={value}>{text}</option>)}
              </select></label>
              <label>Legibilidade<select value={label.legibility} onChange={e => changeLabel('legibility', e.target.value as PaleographicLabel['legibility'])}>
                {Object.entries({ unknown: 'Não avaliada', good: 'Boa', partial: 'Parcial', illegible: 'Ilegível' }).map(([value,text]) => <option key={value} value={value}>{text}</option>)}
              </select></label>
              <label>Observação<textarea value={label.notes} maxLength={10000} rows={3} onChange={e => changeLabel('notes', e.target.value)} /></label>
              <button className="primary-button" type="submit" disabled={geometry.points.length < 3 || !page.sha256 || (!dirty && Boolean(selected))}>{busy ? 'Salvando…' : 'Salvar anotação'}</button>
            </fieldset>
          </form>
          {selected && <div className="glyph-validation"><strong>{selected.status === 'validated' ? 'Identificação validada' : 'Aguardando validação'}</strong>
            <p>Validar confirma a revisão humana. Leituras incertas e desconhecidas não devem ser usadas como classes supervisionadas.</p>
            {writable && <button className="primary-button" type="button" disabled={busy || dirty || !original || selected.status === 'validated'} onClick={() => void run(async () => { replace(await paleography.validate(selected)); setNotice('Revisão humana validada.') })}>Validar identificação</button>}
            <small>Revisão {selected.revision} · {new Date(selected.updated_at).toLocaleString('pt-BR')}</small>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => void run(async () => setHistory(await paleography.history(selected)))}>Ver procedência e histórico</button>
            {writable && <button type="button" className="glyph-delete btn danger small" disabled={busy || dirty} onClick={() => setDeleteOpen(true)}>Excluir anotação</button>}
          </div>}
          {!page.sha256 && <p role="alert">A imagem precisa ter o SHA-256 de origem confirmado. Execute a segmentação no editor antes de salvar.</p>}
        </section>
      </div>}
    </>}
    {glyphs.some(g => !g.line_id || !lines.some(line => line.id === g.line_id)) && <details className="glyph-context"><summary>Amostras preservadas com linha de origem removida</summary>
      <p>As amostras abaixo conservam a procedência e os recortes. Uma nova segmentação não as associa automaticamente por proximidade.</p>
      {glyphs.filter(g => !g.line_id || !lines.some(line => line.id === g.line_id)).map(g => <div key={g.id} className="glyph-detached"><strong>{g.label.character || 'Leitura desconhecida'}</strong><span>Revisão {g.revision} · linha original {g.source_snapshot.line_id}</span>
        {g.images.find(image => image.kind === 'original')?.url && <img src={g.images.find(image => image.kind === 'original')!.url} alt="Recorte preservado" />}
        <button className="btn secondary" type="button" onClick={() => void run(async () => setHistory(await paleography.history(g)))}>Ver histórico</button></div>)}
    </details>}
    {history && <DialogBackdrop onDismiss={() => setHistory(null)} className="dialog-backdrop"><div className="dialog glyph-history" role="dialog" aria-modal="true" aria-labelledby="glyph-history-title">
      <div className="dialog-header"><h2 id="glyph-history-title">Procedência e revisões</h2><button type="button" className="secondary-button" onClick={() => setHistory(null)}>Fechar</button></div>
      {history.map(item => <article key={item.revision}><strong>Revisão {item.revision} · {{ create: 'Criação', update: 'Edição', process: 'Processamento dos recortes', validate: 'Validação', delete: 'Exclusão' }[item.operation] ?? item.operation}</strong>
        <p>{new Date(item.changed_at).toLocaleString('pt-BR')} · pesquisador {item.changed_by}</p><p>Leitura: {item.snapshot.label.character || 'Desconhecida'} · {item.snapshot.label.variant}</p>
        <small>Documento: {item.snapshot.glyph.source_snapshot.document_id}<br />Página: {item.snapshot.glyph.page_id}<br />Linha original: {item.snapshot.glyph.source_snapshot.line_id}<br />Imagem SHA-256: {item.snapshot.glyph.source_sha256}</small>
      </article>)}
    </div></DialogBackdrop>}
    {deleteOpen && selected && <DialogBackdrop onDismiss={() => { if (!busy) setDeleteOpen(false) }} className="dialog-backdrop"><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="glyph-delete-title"><h2 id="glyph-delete-title">Excluir esta anotação?</h2>
      <p>A anotação sairá da lista ativa. O histórico científico e os recortes serão preservados.</p><div className="dialog-footer"><button className="btn secondary" type="button" disabled={busy} onClick={() => setDeleteOpen(false)}>Cancelar</button>
      <button type="button" className="primary-button" disabled={busy} onClick={() => void run(async () => { await paleography.remove(selected); setGlyphs(items => items.filter(g => g.id !== selected.id)); reset(); setDeleteOpen(false); setNotice('Anotação excluída da lista ativa.') })}>Excluir</button></div>
    </div></DialogBackdrop>}
    {(pending || blocker.state === 'blocked') && <DialogBackdrop className="dialog-backdrop"><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="glyph-leave-title"><h2 id="glyph-leave-title">{busy ? 'Salvamento em andamento' : 'Alterações não salvas'}</h2>
      <p>{busy ? 'Aguarde a confirmação para continuar.' : 'Salve sua anotação ou descarte as alterações para continuar.'}</p><div className="dialog-footer">
        <button className="btn secondary" type="button" onClick={() => { setPending(null); if (blocker.state === 'blocked') blocker.reset() }}>Continuar editando</button>
        <button className="btn secondary" type="button" disabled={busy} onClick={() => { setDirty(false); if (pending) pending(); setPending(null); if (blocker.state === 'blocked') blocker.proceed() }}>Descartar e continuar</button>
      </div></div></DialogBackdrop>}
  </>
}
