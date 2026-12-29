import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useAccountAccess } from '../components/auth/AccountAccess'
import { PageCanvas, type PageCanvasHandle } from '../components/pages/PageCanvas'
import { DialogBackdrop } from '../components/ui/DialogBackdrop'
import { apiDataService } from '../services/dataService'
import { pericia } from '../services/periciaService'
import { useAppStore } from '../stores/useAppStore'
import type { Page, Point } from '../types/domain'
import type { Examination, ExaminationFields, MarkKind, MarkSeverity, PericiaFace, PericiaHistoryEntry, PericiaMark, PericiaPageSummary } from '../types/pericia'
import {
  authenticityLabels, conservationLabels, contentLabels, digitizationLabels, emptyExamination, examinationFields,
  layoutLabels, leafKindLabels, legibilityImpactLabels, markColor, markKindGroups, markKindLabels, markToAnnotation,
  materialLabels, severityLabels, sideLabels,
} from '../utils/periciaLabels'
import './pericia.css'

const message = (error: unknown) => error instanceof Error ? error.message : 'Não foi possível concluir a operação.'
const visibleTypes = { region: true, record: false, line: false, word: false }
const options = <T extends string>(labels: Record<T, string>) =>
  (Object.entries(labels) as [T, string][]).map(([value, label]) => <option key={value} value={value}>{label}</option>)

export function PericiaPage() {
  const { canValidate } = useAccountAccess()
  const { pageId } = useParams()
  const navigate = useNavigate()
  const [search] = useSearchParams()
  const documents = useAppStore(state => state.documents)
  const [source, setSource] = useState<{ pageId: string; documentId: string; error?: string }>()
  const documentId = pageId ? (source?.pageId === pageId ? source.documentId : '') : search.get('document') ?? ''
  const [listing, setListing] = useState<{ documentId: string; pages: Page[]; error?: string }>()
  const pages = useMemo(() => listing?.documentId === documentId ? listing.pages : [], [listing, documentId])
  const error = (source && source.pageId === pageId ? source.error : '') || (listing?.documentId === documentId ? listing.error : '')
  useEffect(() => {
    const controller = new AbortController()
    if (!pageId || !canValidate) return
    void apiDataService.getPage(pageId).then(page => { if (!controller.signal.aborted) setSource({ pageId, documentId: page.documentId }) })
      .catch(error => { if (!controller.signal.aborted) setSource({ pageId, documentId: '', error: message(error) }) })
    return () => controller.abort()
  }, [pageId, canValidate])
  useEffect(() => {
    const controller = new AbortController()
    if (documentId && canValidate) void apiDataService.listPages(documentId).then(pages => { if (!controller.signal.aborted) setListing({ documentId, pages }) })
      .catch(error => { if (!controller.signal.aborted) setListing({ documentId, pages: [], error: message(error) }) })
    return () => controller.abort()
  }, [documentId, canValidate])

  if (!canValidate) return <main className="page-shell pericia-page">
    <div className="page-heading"><div><p className="eyebrow">Etapa avançada</p><h1>Perícia</h1></div></div>
    <div className="pericia-card"><h2><span className="workspace-level-icon" data-level="vinho" aria-hidden="true" /> Disponível no nível Vinho</h2>
      <p>A Perícia examina o documento físico — tipo de folha, frente e verso, conservação, danos e validade. Ela exige experiência e fica reservada a pesquisadores do nível Vinho e à administração.</p></div>
  </main>

  const index = pages.findIndex(page => page.id === pageId)
  const go = (target?: Page) => { if (target) navigate(`/pericia/${target.id}`) }
  return <main className="page-shell pericia-page">
    <div className="page-heading"><div><p className="eyebrow"><span className="workspace-level-icon" data-level="vinho" aria-hidden="true" /> Etapa avançada · nível Vinho</p><h1>Perícia</h1>
      <p>Exame do documento físico: classificação da folha, conservação, validade e detalhes técnicos. Independente das áreas, linhas e palavras.</p></div>
      {pageId && <Link className="secondary-button" to={`/viewer/${pageId}`}>Abrir no editor de segmentação</Link>}
    </div>
    <div className="pericia-picker">
      <label>Livro<select value={documentId} onChange={e => navigate(e.target.value ? `/pericia?document=${encodeURIComponent(e.target.value)}` : '/pericia')}>
        <option value="">Escolha um livro</option>{documents.map(doc => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
      </select></label>
      <label>Página<select value={pageId ?? ''} disabled={!documentId} onChange={e => navigate(e.target.value ? `/pericia/${e.target.value}` : `/pericia?document=${encodeURIComponent(documentId)}`)}>
        <option value="">Visão geral do livro</option>{pages.map(page => <option key={page.id} value={page.id}>Página {page.pageNumber} · {page.originalFilename}</option>)}
      </select></label>
      {pageId && <div className="pericia-actions">
        <button className="secondary-button" type="button" disabled={index <= 0} onClick={() => go(pages[index - 1])}><ChevronLeft size={15} /> Anterior</button>
        <button className="secondary-button" type="button" disabled={index < 0 || index >= pages.length - 1} onClick={() => go(pages[index + 1])}>Seguinte <ChevronRight size={15} /></button>
      </div>}
    </div>
    {error && <p className="error-text" role="alert">{error}</p>}
    {pageId ? <PericiaWorkbench key={pageId} pageId={pageId} />
      : documentId ? <BookOverview documentId={documentId} />
      : <div className="pericia-card"><h2>Como funciona a Perícia</h2>
        <ol className="pericia-note">
          <li>Classifique o que a imagem mostra e cada folha: frente ou verso, capa, guarda, folha de anotação, papel solto…</li>
          <li>Contorne na imagem cada característica física: rasgos, furos, manchas, tinta corroída, escrita do outro lado, margens, marcas d’água.</li>
          <li>Avalie a conservação, a validade do documento e a qualidade da digitalização. Valide quando o exame estiver completo.</li>
        </ol>
        <p>Estas informações ficam separadas da segmentação e servem para orientar a IA a reconhecer linhas e palavras em folhas deterioradas.</p>
      </div>}
  </main>
}

function BookOverview({ documentId }: { documentId: string }) {
  const [rows, setRows] = useState<PericiaPageSummary[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setRows(undefined); setError('')
    void pericia.document(documentId).then(value => { if (live) setRows(value) }).catch(error => { if (live) setError(message(error)) })
    return () => { live = false }
  }, [documentId])
  if (error) return <p className="error-text" role="alert">{error}</p>
  if (!rows) return <p role="status">Carregando o livro…</p>
  const examined = rows.filter(row => row.examination).length
  const validated = rows.filter(row => row.examination?.status === 'validated').length
  const describe = (faces: PericiaFace[] = []) => faces.map(face => `${leafKindLabels[face.leaf_kind]}${face.side !== 'unknown' ? ` · ${sideLabels[face.side]}` : ''}`).join(' | ')
  return <div className="pericia-card">
    <h2>Visão geral do livro</h2>
    <p>{rows.length} imagens · {examined} com Perícia iniciada · {validated} validadas</p>
    <table className="pericia-table"><thead><tr><th>Página</th><th>O que a imagem mostra</th><th>Folhas</th><th>Conservação</th><th>Marcas</th><th>Estado</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.page_id}>
        <td><Link to={`/pericia/${row.page_id}`}>Página {row.page_number ?? '—'}</Link></td>
        <td>{row.examination ? layoutLabels[row.examination.layout] : '—'}</td>
        <td>{row.examination ? describe(row.examination.faces) : '—'}</td>
        <td>{row.examination ? conservationLabels[row.examination.conservation] : '—'}</td>
        <td>{row.marks}</td>
        <td>{!row.examination ? 'Não iniciada' : row.examination.status === 'validated' ? 'Validada' : 'Rascunho'}</td>
      </tr>)}</tbody></table>
  </div>
}

type Tool = 'select' | 'pan' | 'polygon' | 'vertices'
type Tab = 'classification' | 'marks' | 'history'
interface MarkDraft { kind: MarkKind; severity: MarkSeverity; affects_text: boolean; notes: string }
const toPairs = (points: Point[]): [number, number][] => points.map(point => [Math.round(point.x), Math.round(point.y)])

function PericiaWorkbench({ pageId }: { pageId: string }) {
  const canvasRef = useRef<PageCanvasHandle>(null)
  const [page, setPage] = useState<Page>()
  const [examination, setExamination] = useState<Examination | null>(null)
  const [fields, setFields] = useState<ExaminationFields>(emptyExamination)
  const [examDirty, setExamDirty] = useState(false)
  const [marks, setMarks] = useState<PericiaMark[]>([])
  const [dirtyMarks, setDirtyMarks] = useState<ReadonlySet<string>>(new Set())
  const [selectedId, setSelectedId] = useState<string>()
  const [tool, setTool] = useState<Tool>('select')
  const [tab, setTab] = useState<Tab>('classification')
  const [zoom, setZoom] = useState(0)
  const [contrast, setContrast] = useState(1)
  const [brightness, setBrightness] = useState(1)
  const [pending, setPending] = useState<Point[] | null>(null)
  const [draft, setDraft] = useState<MarkDraft>({ kind: 'tear', severity: 'unknown', affects_text: false, notes: '' })
  const [removing, setRemoving] = useState<PericiaMark | null>(null)
  const [history, setHistory] = useState<PericiaHistoryEntry[]>()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const dirty = examDirty || dirtyMarks.size > 0
  const blocker = useBlocker(({ currentLocation, nextLocation }) => currentLocation.pathname !== nextLocation.pathname && (dirty || busy))

  useEffect(() => {
    let live = true
    void Promise.allSettled([apiDataService.getPage(pageId), pericia.page(pageId)]).then(([p, e]) => {
      if (!live) return
      if (p.status === 'fulfilled') setPage(p.value)
      if (e.status === 'fulfilled') {
        setExamination(e.value.examination)
        setFields(e.value.examination ? examinationFields(e.value.examination) : emptyExamination())
        setMarks(e.value.marks)
      }
      const failed = [p, e].find(result => result.status === 'rejected')
      if (failed?.status === 'rejected') setError(message(failed.reason))
      setLoading(false)
    })
    return () => { live = false }
  }, [pageId])
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty || busy) event.preventDefault() }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [dirty, busy])
  useEffect(() => {
    if (tab === 'history') void pericia.history(pageId).then(setHistory).catch(error => setError(message(error)))
  }, [tab, pageId, examination?.revision, marks])

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true); setError(''); setNotice('')
    try { await action() } catch (error) { setError(message(error)) } finally { setBusy(false) }
  }, [])

  const annotations = useMemo(() => marks.map(markToAnnotation), [marks])
  const selected = marks.find(mark => mark.id === selectedId)
  const patchFields = (changes: Partial<ExaminationFields>) => { setFields(current => ({ ...current, ...changes })); setExamDirty(true) }
  const changeLayout = (layout: ExaminationFields['layout']) => {
    const blank = (position: PericiaFace['position']): PericiaFace => ({ position, side: 'unknown', leaf_kind: 'unknown', content: 'unknown' })
    const faces = layout === 'spread'
      ? [fields.faces.find(f => f.position === 'left') ?? { ...(fields.faces[0] ?? blank('left')), position: 'left' as const }, fields.faces.find(f => f.position === 'right') ?? blank('right')]
      : [{ ...(fields.faces[0] ?? blank('single')), position: 'single' as const }]
    patchFields({ layout, faces })
  }
  const changeFace = (index: number, changes: Partial<PericiaFace>) =>
    patchFields({ faces: fields.faces.map((face, i) => i === index ? { ...face, ...changes } : face) })
  const changeMark = (id: string, changes: Partial<PericiaMark>) => {
    setMarks(current => current.map(mark => mark.id === id ? { ...mark, ...changes } : mark))
    setDirtyMarks(current => new Set(current).add(id))
  }

  const saveAll = () => run(async () => {
    if (examDirty) {
      const saved = await pericia.save(pageId, fields, examination?.revision)
      setExamination(saved); setFields(examinationFields(saved)); setExamDirty(false)
    }
    for (const id of dirtyMarks) {
      const mark = marks.find(item => item.id === id)
      if (!mark) continue
      const saved = await pericia.updateMark(id, { kind: mark.kind, severity: mark.severity, affects_text: mark.affects_text, notes: mark.notes, polygon: mark.polygon })
      setMarks(current => current.map(item => item.id === id ? saved : item))
      setDirtyMarks(current => { const next = new Set(current); next.delete(id); return next })
    }
    setNotice('Perícia salva.')
  })
  const validate = () => run(async () => {
    if (!examination) return
    const saved = await pericia.validate(pageId, examination.revision)
    setExamination(saved); setFields(examinationFields(saved)); setNotice('Perícia validada.')
  })
  const createMark = () => run(async () => {
    if (!pending) return
    const saved = await pericia.createMark(pageId, { ...draft, polygon: toPairs(pending) })
    setMarks(current => [...current, saved]); setSelectedId(saved.id); setPending(null); setTool('select'); setTab('marks')
    setNotice(`${markKindLabels[saved.kind]} marcada.`)
  })
  const removeMark = () => run(async () => {
    if (!removing) return
    await pericia.removeMark(removing.id)
    setMarks(current => current.filter(mark => mark.id !== removing.id))
    setDirtyMarks(current => { const next = new Set(current); next.delete(removing.id); return next })
    if (selectedId === removing.id) setSelectedId(undefined)
    setRemoving(null); setNotice('Marca excluída. O histórico preserva o registro.')
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      if (event.key === 'Enter' && tool === 'polygon') { event.preventDefault(); canvasRef.current?.finishPolygon() }
      else if (event.key === 'Escape') { canvasRef.current?.cancelPolygon(); setTool('select') }
      else if (event.key.toLowerCase() === 'v') setTool('select')
      else if (event.key.toLowerCase() === 'p') setTool('polygon')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tool])

  if (loading) return <p role="status">Carregando a página…</p>
  if (!page) return <p className="error-text" role="alert">{error || 'Página indisponível.'}</p>
  const canValidateExam = Boolean(examination) && !dirty && examination?.status !== 'validated'
    && fields.layout !== 'unknown' && fields.faces.every(face => face.leaf_kind !== 'unknown')
  const textField = (key: 'support_notes' | 'condition_notes' | 'margin_notes' | 'technical_notes' | 'validity_notes', label: string, placeholder: string) =>
    <label>{label}<textarea rows={3} maxLength={4000} value={fields[key]} placeholder={placeholder} onChange={e => patchFields({ [key]: e.target.value })} /></label>

  return <>
    {error && <p className="error-text" role="alert">{error}</p>}
    {notice && <p className="pericia-note" role="status">{notice}</p>}
    <div className="pericia-steps"><span>01 · Classificar a imagem e as folhas</span><span>02 · Marcar características físicas</span><span>03 · Avaliar validade e validar</span></div>
    <div className="pericia-workbench">
      <section className="pericia-visual" aria-label="Imagem da página">
        <div className="pericia-tools" role="toolbar" aria-label="Ferramentas da Perícia">
          {([['select', 'Selecionar (V)'], ['polygon', 'Contornar (P)'], ['vertices', 'Editar vértices'], ['pan', 'Mover']] as const).map(([value, label]) =>
            <button key={value} type="button" aria-pressed={tool === value} disabled={value === 'vertices' && !selected}
              onClick={() => { if (value !== 'polygon') canvasRef.current?.cancelPolygon(); setTool(value) }}>{label}</button>)}
          <button type="button" onClick={() => canvasRef.current?.zoomBy(1 / 1.25)} aria-label="Reduzir zoom">−</button>
          <output>{Math.round(zoom * 100)}%</output>
          <button type="button" onClick={() => canvasRef.current?.zoomBy(1.25)} aria-label="Ampliar zoom">+</button>
          <button type="button" onClick={() => canvasRef.current?.fit('page')}>Ajustar</button>
          <label className="pericia-slider">Contraste<input type="range" min={0.5} max={2.5} step={0.05} value={contrast} onChange={e => setContrast(Number(e.target.value))} /></label>
          <label className="pericia-slider">Brilho<input type="range" min={0.5} max={2} step={0.05} value={brightness} onChange={e => setBrightness(Number(e.target.value))} /></label>
        </div>
        <div className="pericia-canvas">
          <PageCanvas ref={canvasRef} page={page} annotations={annotations} selectedId={selectedId} tool={tool}
            visibleTypes={visibleTypes} rotation={page.rotation} immediateGeometry contrast={contrast} brightness={brightness}
            onSelect={id => { setSelectedId(id); if (id) setTab('marks') }}
            onCreate={points => { setPending(points); setDraft(current => ({ ...current, notes: '' })) }}
            onUpdatePolygon={(id, polygon) => changeMark(id, { polygon: toPairs(polygon) })}
            onEditVertices={id => { setSelectedId(id); setTool('vertices') }}
            onDeleteAnnotation={id => setRemoving(marks.find(mark => mark.id === id) ?? null)}
            onZoomChange={setZoom} onDraftChange={() => undefined}
            draftLabel="Contorne a característica física — Enter conclui" />
        </div>
      </section>

      <aside className="pericia-side">
        <div className="pericia-card">
          <div className="pericia-actions" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <span className={`pericia-status ${examination?.status === 'validated' ? 'is-validated' : ''}`}>
              {!examination ? 'Perícia não iniciada' : examination.status === 'validated' ? 'Validada' : `Rascunho · revisão ${examination.revision}`}
            </span>
            <span className="pericia-note">{marks.length} {marks.length === 1 ? 'marca' : 'marcas'}</span>
          </div>
          <div className="pericia-tabs" role="tablist">
            {([['classification', 'Classificação'], ['marks', 'Marcas físicas'], ['history', 'Histórico']] as const).map(([value, label]) =>
              <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? 'is-active' : ''} onClick={() => setTab(value)}>{label}</button>)}
          </div>

          {tab === 'classification' && <div className="pericia-form">
            <label>O que a imagem mostra?<select value={fields.layout} onChange={e => changeLayout(e.target.value as ExaminationFields['layout'])}>{options(layoutLabels)}</select></label>
            {fields.faces.map((face, index) => <div className="pericia-face" key={face.position}>
              <strong>{face.position === 'left' ? 'Página à esquerda' : face.position === 'right' ? 'Página à direita' : 'Folha'}</strong>
              <label>Tipo de folha<select value={face.leaf_kind} onChange={e => changeFace(index, { leaf_kind: e.target.value as PericiaFace['leaf_kind'] })}>{options(leafKindLabels)}</select></label>
              <div className="pericia-grid-2">
                <label>Lado<select value={face.side} onChange={e => changeFace(index, { side: e.target.value as PericiaFace['side'] })}>{options(sideLabels)}</select></label>
                <label>Conteúdo<select value={face.content} onChange={e => changeFace(index, { content: e.target.value as PericiaFace['content'] })}>{options(contentLabels)}</select></label>
              </div>
            </div>)}
            <small className="pericia-note">A posição na imagem e o número do arquivo não comprovam frente ou verso. Marque somente quando houver evidência (numeração, reclamos, sequência do texto).</small>
            <h3>Suporte e conservação</h3>
            <div className="pericia-grid-2">
              <label>Material<select value={fields.support_material} onChange={e => patchFields({ support_material: e.target.value as ExaminationFields['support_material'] })}>{options(materialLabels)}</select></label>
              <label>Conservação<select value={fields.conservation} onChange={e => patchFields({ conservation: e.target.value as ExaminationFields['conservation'] })}>{options(conservationLabels)}</select></label>
            </div>
            <label>Impacto na leitura<select value={fields.legibility_impact} onChange={e => patchFields({ legibility_impact: e.target.value as ExaminationFields['legibility_impact'] })}>{options(legibilityImpactLabels)}</select></label>
            {textField('support_notes', 'Suporte e encadernação', 'Papel, gramagem, encadernação, cadernos…')}
            {textField('condition_notes', 'Estado de conservação', 'Rasgos, manchas, tinta corroída, restauros…')}
            {textField('margin_notes', 'Margens e organização do espaço', 'Margens, pautado, dobras…')}
            <h3>Validade e detalhes técnicos</h3>
            <div className="pericia-grid-2">
              <label>Validade do documento<select value={fields.authenticity} onChange={e => patchFields({ authenticity: e.target.value as ExaminationFields['authenticity'] })}>{options(authenticityLabels)}</select></label>
              <label>Qualidade da digitalização<select value={fields.digitization_quality} onChange={e => patchFields({ digitization_quality: e.target.value as ExaminationFields['digitization_quality'] })}>{options(digitizationLabels)}</select></label>
            </div>
            {textField('validity_notes', 'Fundamentação da validade', 'Assinaturas, selos, termos de abertura, indícios de cópia…')}
            {textField('technical_notes', 'Detalhes técnicos', 'Marca d’água, tipo de tinta, instrumentos de escrita…')}
          </div>}

          {tab === 'marks' && <div className="pericia-form">
            <p className="pericia-note">Use <strong>Contornar</strong> para marcar cada característica física. As marcas podem sobrepor-se à escrita, mas não são áreas de texto.</p>
            {!marks.length && <p className="pericia-note">Nenhuma marca nesta página.</p>}
            <ul className="pericia-mark-list">{marks.map(mark => <li key={mark.id}>
              <button type="button" className={mark.id === selectedId ? 'is-selected' : ''} onClick={() => setSelectedId(mark.id)}>
                <i className="pericia-swatch" style={{ background: markColor(mark.kind) }} />
                <span>{markKindLabels[mark.kind]}{dirtyMarks.has(mark.id) ? ' •' : ''}<small>{severityLabels[mark.severity]}{mark.affects_text ? ' · afeta o texto' : ''}{mark.origin === 'migrated' ? ' · migrada da segmentação' : ''}</small></span>
              </button></li>)}</ul>
            {selected && <div className="pericia-face">
              <strong>Marca selecionada</strong>
              <label>Característica<select value={selected.kind} onChange={e => changeMark(selected.id, { kind: e.target.value as MarkKind })}>
                {markKindGroups.map(group => <optgroup key={group.label} label={group.label}>{Object.entries(group.kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</optgroup>)}
              </select></label>
              <label>Gravidade<select value={selected.severity} onChange={e => changeMark(selected.id, { severity: e.target.value as MarkSeverity })}>{options(severityLabels)}</select></label>
              <label className="pericia-check"><input type="checkbox" checked={selected.affects_text} onChange={e => changeMark(selected.id, { affects_text: e.target.checked })} />Afeta a leitura do texto</label>
              <label>Observação<textarea rows={2} maxLength={4000} value={selected.notes} onChange={e => changeMark(selected.id, { notes: e.target.value })} /></label>
              <div className="pericia-actions">
                <button className="secondary-button" type="button" onClick={() => setTool('vertices')}>Ajustar contorno</button>
                <button className="btn danger small" type="button" disabled={busy} onClick={() => setRemoving(selected)}>Excluir marca</button>
              </div>
            </div>}
          </div>}

          {tab === 'history' && (!history ? <p role="status">Carregando histórico…</p> : <ul className="pericia-history">
            {!history.length && <li>Sem alterações registradas.</li>}
            {history.map(entry => <li key={entry.id}>
              <strong>{{ create: 'Criação', update: 'Edição', validate: 'Validação', delete: 'Exclusão', migrate: 'Migração da segmentação' }[entry.operation]}</strong>
              {' · '}{entry.entity === 'mark' ? `marca ${markKindLabels[entry.snapshot.kind as MarkKind] ?? ''}` : 'classificação da página'}
              <br />{new Date(entry.changed_at).toLocaleString('pt-PT')}{entry.changed_by ? ` · utilizador ${entry.changed_by}` : ''}
            </li>)}
          </ul>)}

          <div className="pericia-actions" style={{ marginTop: 16 }}>
            <button className="primary-button" type="button" disabled={busy || !dirty} onClick={() => void saveAll()}>{busy ? 'Salvando…' : 'Salvar Perícia'}</button>
            <button className="secondary-button" type="button" disabled={busy || !canValidateExam} onClick={() => void validate()}>Validar Perícia</button>
          </div>
          {!canValidateExam && examination?.status !== 'validated' && <small className="pericia-note">Para validar: salve e classifique o que a imagem mostra e o tipo de cada folha.</small>}
        </div>
      </aside>
    </div>

    {pending && <DialogBackdrop className="dialog-backdrop" onDismiss={() => setPending(null)}><div className="dialog type-dialog pericia-page" role="dialog" aria-modal="true" aria-labelledby="pericia-mark-title">
      <div className="dialog-header"><h2 id="pericia-mark-title">Que característica física é esta?</h2><button className="secondary-button" type="button" onClick={() => setPending(null)}>Cancelar</button></div>
      <div className="pericia-form">
        <label>Característica<select value={draft.kind} onChange={e => setDraft(current => ({ ...current, kind: e.target.value as MarkKind }))}>
          {markKindGroups.map(group => <optgroup key={group.label} label={group.label}>{Object.entries(group.kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</optgroup>)}
        </select></label>
        <label>Gravidade<select value={draft.severity} onChange={e => setDraft(current => ({ ...current, severity: e.target.value as MarkSeverity }))}>{options(severityLabels)}</select></label>
        <label className="pericia-check"><input type="checkbox" checked={draft.affects_text} onChange={e => setDraft(current => ({ ...current, affects_text: e.target.checked }))} />Afeta a leitura do texto</label>
        <label>Observação<textarea rows={2} maxLength={4000} value={draft.notes} onChange={e => setDraft(current => ({ ...current, notes: e.target.value }))} /></label>
      </div>
      <div className="dialog-footer"><button className="primary-button" type="button" disabled={busy} onClick={() => void createMark()}>{busy ? 'Salvando…' : 'Adicionar marca'}</button></div>
    </div></DialogBackdrop>}

    {removing && <DialogBackdrop className="dialog-backdrop" onDismiss={() => { if (!busy) setRemoving(null) }}><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="pericia-remove-title">
      <h2 id="pericia-remove-title">Excluir esta marca?</h2>
      <p>{markKindLabels[removing.kind]} sairá da página. O histórico da Perícia preserva o registro.</p>
      <div className="dialog-footer"><button className="secondary-button" type="button" disabled={busy} onClick={() => setRemoving(null)}>Cancelar</button>
        <button className="btn danger" type="button" disabled={busy} onClick={() => void removeMark()}>Excluir</button></div>
    </div></DialogBackdrop>}

    {blocker.state === 'blocked' && <DialogBackdrop className="dialog-backdrop"><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="pericia-leave-title">
      <h2 id="pericia-leave-title">{busy ? 'Salvamento em andamento' : 'Alterações não salvas'}</h2>
      <p>{busy ? 'Aguarde a confirmação para continuar.' : 'A Perícia desta página tem alterações que ainda não foram salvas.'}</p>
      <div className="dialog-footer">
        <button className="secondary-button" type="button" onClick={() => blocker.reset()}>Continuar editando</button>
        <button className="secondary-button" type="button" disabled={busy} onClick={() => blocker.proceed()}>Descartar e sair</button>
      </div>
    </div></DialogBackdrop>}
  </>
}
