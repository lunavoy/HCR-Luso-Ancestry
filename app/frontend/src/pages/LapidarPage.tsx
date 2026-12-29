import { useNotifications } from '../components/ui/Notifications'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, CircleHelp, Info, Pencil, Redo2, Undo2 } from 'lucide-react'
import { Link, useBlocker, useParams, useSearchParams } from 'react-router-dom'
import { DialogBackdrop } from '../components/ui/DialogBackdrop'
import { IconButton } from '../components/ui/IconButton'
import { LapidarManuscript } from '../components/stages/LapidarManuscript'
import { StageTabs, StatusMark } from '../components/stages/StageTabs'
import { ReadingOrderIndex, applyOrdering, orderingOf, stepArea, stepLine, type Ordering } from '../components/stages/ReadingOrderIndex'
import { regionTypeLabels } from '../utils/format'
import {
  LEVEL_NAMES, clearLineDraft, decideLines, getLapidarRecord,
  readLineDraft, rememberStage, saveLapidarOrder, saveLineDraft,
  type QueuedLineDecision, type LapidarRecord, type StageLevel,
} from '../services/stageService'
import '../styles/lapidar.css'

export function AuthorLine({ author, level, at, extra }: { author?: string | null; level?: string | null; at?: string | null; extra?: string | null }) {
  const known = level && level in LEVEL_NAMES ? level as StageLevel : null
  return <span className="author-line">
    {known && known !== 'admin' && <span className="workspace-level-icon" data-level={known} aria-hidden="true" />}
    {author ?? 'Colaborador(a)'}{known ? ` · ${LEVEL_NAMES[known]}` : ''}{at ? ` · ${new Date(at).toLocaleString('pt-BR')}` : ''}{extra ? ` · ${extra}` : ''}
  </span>
}

export function LapidarPage() {
  const { recordId } = useParams()
  const [search, setSearch] = useSearchParams()
  const [savedData, setData] = useState<LapidarRecord>()
  const [orderHistory, setOrderHistory] = useState<{ recordId: string; entries: Ordering[]; index: number }>()
  const history = orderHistory?.recordId === recordId ? orderHistory : undefined
  const savedOrdering = useMemo(() => orderingOf(savedData?.lines ?? [], savedData?.components ?? []), [savedData])
  const draftOrder = history?.entries[history.index]
  const pendingOrder = draftOrder && JSON.stringify(draftOrder) !== JSON.stringify(savedOrdering) ? draftOrder : undefined
  const [highlightedArea, setHighlightedArea] = useState<string>()
  const [queued, setQueued] = useState<Record<string, QueuedLineDecision>>({})
  const queue = Object.values(queued)
  const hasPending = Boolean(pendingOrder || queue.length)
  const leave = useBlocker(({ currentLocation, nextLocation }) =>
    hasPending && currentLocation.pathname !== nextLocation.pathname)
  const data = useMemo(() => savedData && pendingOrder
    ? { ...savedData, lines: applyOrdering(savedData.lines, pendingOrder, savedData.components) }
    : savedData, [savedData, pendingOrder])
  useEffect(() => {
    if (!hasPending) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasPending])
  const [loadError, setLoadError] = useState('')
  const { notify } = useNotifications()
  const [savingOrder, setSavingOrder] = useState(false)
  const [lineDraft, setLineDraft] = useState('')
  const indexScrollRef = useRef<HTMLDivElement>(null)

  const load = useCallback(() => {
    if (!recordId) return
    setLoadError('')
    getLapidarRecord(recordId).then(result => {
      setData(result)
      rememberStage({ stage: 'lapidar', recordId, documentId: result.document.id, label: result.record.label ?? undefined })
    }).catch((error: Error) => setLoadError(error.message))
  }, [recordId])
  useEffect(load, [load])

  const requestedLine = search.get('linha')
  const lineId = data?.lines.some(item => item.id === requestedLine) ? requestedLine
    : data?.summary.first_pending ?? data?.lines[0]?.id ?? null
  const line = data?.lines.find(item => item.id === lineId)
  const position = data && line ? data.lines.indexOf(line) : -1
  const page = data?.pages.find(item => item.id === (data.components.find(area => area.id === highlightedArea)?.page_id ?? line?.page_id)) ?? data?.pages[0]
  const can = data?.me.can

  // Ao trocar de linha: rascunho local da linha (se ainda for da mesma versão).
  useEffect(() => {
    if (!line) return
    const draft = readLineDraft(line.id)
    setLineDraft(draft && draft.versionId === (line.version?.id ?? null) ? draft.text : line.version?.text ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line?.id, line?.version?.id])

  useEffect(() => {
    const list = indexScrollRef.current
    const current = list?.querySelector('[aria-current="true"]')
    if (!list || !current || !list.clientHeight) return
    const itemBox = current.getBoundingClientRect()
    const listBox = list.getBoundingClientRect()
    if (itemBox.top < listBox.top) list.scrollTop += itemBox.top - listBox.top
    else if (itemBox.bottom > listBox.bottom) list.scrollTop += itemBox.bottom - listBox.bottom
  }, [line?.id, position])

  const selectLine = (id: string) => setSearch(current => { const next = new URLSearchParams(current); next.set('linha', id); return next }, { replace: true })
  const move = (delta: number) => {
    if (!data || position < 0) return
    const target = data.lines[position + delta]
    if (target) selectLine(target.id)
  }

  const textChanged = Boolean(line) && lineDraft !== (line?.version?.text ?? '')
  const sendLine = (decision: 'confirmed' | 'doubt') => {
    if (!line || savingOrder) return
    const item = {
      line_id: line.id, base_transcription_id: line.version?.id ?? null, decision,
      ...(textChanged && decision === 'confirmed' ? { text: lineDraft } : {}),
    }
    setQueued(current => ({ ...current, [line.id]: item }))
    notify({ title: 'Linha adicionada à fila de salvamento.', tone: 'info' })
    move(1)
  }

  // Índice do registro: blocos por área, na ordem de leitura; arrastar reorganiza.
  const ordering = pendingOrder ?? savedOrdering
  const unfinishedAreas = new Set(data?.lines.filter(line => !line.validated).map(line => line.region_id))
  const orderGroups = (data?.components ?? []).map(item => ({
    key: item.id, title: regionTypeLabels[item.region_type] ?? item.region_type, page: item.page_id,
  }))
  const reorder = (next: Ordering) => {
    if (!recordId || savingOrder) return
    if (line && !search.has('linha')) selectLine(line.id)
    setOrderHistory(current => {
      if (current?.recordId === recordId) {
        const entries = [...current.entries.slice(0, current.index + 1), next]
        return { recordId, entries, index: entries.length - 1 }
      }
      return { recordId, entries: [savedOrdering, next], index: 1 }
    })
  }

  const moveRecordTextToMain = () => {
    if (savingOrder || !data) return
    const recordAreas = data.components.filter(component => component.region_type === 'record').map(component => component.id)
    const mainArea = data.components.find(component => component.region_type === 'main_text')?.id
    if (!mainArea || !recordAreas.length) return
    const moved = recordAreas.flatMap(area => ordering.lines[area] ?? [])
    if (!moved.length) return
    const remaining = Object.fromEntries(Object.entries(ordering.lines).map(([area, ids]) => [area, ids.filter(id => !moved.includes(id))]))
    reorder({ ...ordering, lines: { ...remaining, [mainArea]: [...(remaining[mainArea] ?? []), ...moved] } })
  }

  const stepHistory = (delta: number) => {
    if (savingOrder) return
    setOrderHistory(current => {
      if (!current || current.recordId !== recordId) return current
      const index = current.index + delta
      return index >= 0 && index < current.entries.length ? { ...current, index } : current
    })
  }

  const saveAll = async () => {
    if (!recordId || !hasPending || savingOrder) return
    setSavingOrder(true)
    const failures: string[] = []
    const warnings: string[] = []
    let savedCount = 0
    try {
      for (let offset = 0; offset < queue.length; offset += 100) {
        const result = await decideLines(queue.slice(offset, offset + 100))
        const savedIds = new Set(result.saved.map(item => item.id))
        setQueued(current => Object.fromEntries(Object.entries(current).filter(([id]) => !savedIds.has(id))))
        for (const id of savedIds) clearLineDraft(id)
        savedCount += savedIds.size
        for (const item of result.saved) if (item.notice) warnings.push(item.notice)
        for (const item of result.failed) {
          const number = data?.lines.findIndex(line => line.id === item.id) ?? -1
          failures.push(number >= 0 ? `Linha ${number + 1}. ${item.message}` : item.message)
        }
      }
      if (pendingOrder) {
        await saveLapidarOrder(recordId, { ...pendingOrder, expected_lines: savedOrdering.lines })
      }
    } catch (error) {
      failures.push(error instanceof Error ? error.message : 'Não foi possível salvar as alterações.')
    } finally {
      if (queue.length || pendingOrder) {
        try { setData(await getLapidarRecord(recordId)) }
        catch { failures.push('Recarregue o registro para consultar as linhas gravadas.') }
      }
      setSavingOrder(false)
    }
    notify({
      title: failures.length ? 'Salvamento incompleto' : savedCount ? `${savedCount} decisões gravadas.` : 'Ordem do texto gravada.',
      body: failures[0] ?? warnings[0],
      tone: failures.length ? 'error' : warnings.length ? 'warning' : 'success',
    })
  }

  if (loadError) return <main className="stage-page"><div className="stage-empty" role="alert"><p>{loadError}</p>
    <button className="secondary-button" type="button" onClick={load}>Tentar novamente</button>
    <Link to="/etapas/lapidar">Escolher outro registro</Link></div></main>
  if (!data) return <main className="stage-page"><div className="stage-empty" role="status">Carregando o registro…</div></main>

  const firstPage = data.pages[0]?.id
  return (
    <main className="stage-page lapidar-page" onKeyDown={event => {
      const key = event.key.toLowerCase()
      const isEditingText = event.target instanceof HTMLElement
        && event.target.closest('input, textarea, select, [contenteditable="true"]')
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !isEditingText && (key === 'z' || key === 'y')) {
        event.preventDefault()
        stepHistory(key === 'y' || event.shiftKey ? 1 : -1)
        return
      }
      // Alt+↑/↓ move a linha selecionada; com Shift, o bloco inteiro da área dela.
      if (!event.altKey || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || !line) return
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      if (!data.me.can.order) { move(delta); return }
      const next = event.shiftKey ? stepArea(ordering, line.region_id, delta, area => orderGroups.find(group => group.key === area)?.page ?? null)
        : stepLine(ordering, line.id, delta)
      if (next) void reorder(next)
    }}>
      <StageTabs compact stage="lapidar" book={data.document} unit={data.record.label ?? 'Registro'}
        target={{ recordId: data.record.id, pageId: line?.page_id ?? firstPage }}
        blocked={data.summary.ready_for_context ? undefined : { contextualizar: 'Todas as linhas de texto precisam estar validadas.' }} />
      {leave.state === 'blocked' && <DialogBackdrop onDismiss={leave.reset}>
        <section className="dialog confirm" role="dialog" aria-modal="true" aria-labelledby="lapidar-unsaved-title">
          <h2 id="lapidar-unsaved-title">Alterações por salvar</h2>
          <p>Volte para salvar as alterações ou saia e descarte as alterações pendentes.</p>
          <div className="stage-actions">
            <button className="primary-button" type="button" onClick={leave.reset}>Voltar</button>
            <button className="secondary-button" type="button" disabled={savingOrder} onClick={() => {
              setOrderHistory(undefined)
              setQueued({})
              leave.proceed()
            }}>Sair e descartar</button>
          </div>
        </section>
      </DialogBackdrop>}
      <div className="lapidar-layout">
        <LapidarManuscript page={page} components={data.components} lines={data.lines}
          selectedId={line?.id} highlightedArea={highlightedArea} onSelect={selectLine} actions={<>
          <IconButton label="Desfazer alteração na ordem" shortcut="Ctrl+Z" disabled={savingOrder || !history?.index}
            onClick={() => stepHistory(-1)}><Undo2 size={18} aria-hidden="true" /></IconButton>
          <IconButton label="Refazer alteração na ordem" shortcut="Ctrl+Y" disabled={savingOrder || !history || history.index >= history.entries.length - 1}
            onClick={() => stepHistory(1)}><Redo2 size={18} aria-hidden="true" /></IconButton>
          <button className="primary-button" type="button" disabled={!hasPending || savingOrder}
          onClick={() => void saveAll()}>{savingOrder ? 'Salvando…' : `Salvar todas as alterações${queue.length ? ` (${queue.length})` : ''}`}</button>
        </>} />

        <aside className="lapidar-side" aria-label="Revisão do registro">
          <section className="lapidar-section lapidar-progress-content" aria-labelledby="lapidar-progress-label">
            <strong id="lapidar-progress-label">Progresso</strong>
            <div className="lapidar-record-progress">
              <progress value={data.summary.validated} max={data.summary.total || 1} tabIndex={0}
                aria-label="Progresso da validação" aria-valuetext={`${data.summary.validated} de ${data.summary.total} linhas validadas`} />
              <p role="tooltip">{data.summary.validated} de {data.summary.total} linhas validadas</p>
            </div>
            <span className="lapidar-progress-percent">{data.summary.total ? Math.floor(100 * data.summary.validated / data.summary.total) : 0}%</span>
            {data.summary.ready_for_context && !pendingOrder && <div className="lapidar-next-step">
              <Link className="primary-button" to={`/contextualizar/${data.record.id}`}>Abrir em Contextualizar</Link>
            </div>}
          </section>
          <details className="lapidar-section" open>
            <summary>Componentes</summary>
            <ul className="lapidar-components">
              {data.components.filter(component => component.region_type !== 'record').map(component => {
                const id = component.id
                const lines = ordering.lines[id] ?? []
                const savedLines = savedOrdering.lines[id] ?? []
                const orderSaved = !pendingOrder || (
                  ordering.areas.indexOf(id) === savedOrdering.areas.indexOf(id)
                  && lines.length === savedLines.length
                  && lines.every((lineId, index) => lineId === savedLines[index])
                )
                const ready = lines.length > 0 && !unfinishedAreas.has(id) && orderSaved
                return <li key={id} className={ready ? 'is-ready' : undefined} tabIndex={0}
                  onMouseEnter={() => setHighlightedArea(id)} onMouseLeave={() => setHighlightedArea(undefined)}
                  onFocus={() => setHighlightedArea(id)} onBlur={() => setHighlightedArea(undefined)}>
                  {regionTypeLabels[component.region_type] ?? component.region_type}
                  {ready && <><Check size={14} aria-hidden="true" /><span className="visually-hidden"> concluído</span></>}
                </li>
              })}
            </ul>
          </details>
          <details className="lapidar-section lapidar-review-section" open>
            <summary>Revisar linha</summary>
            <div className="lapidar-review-help tooltip-wrap">
              <button className="icon-button small" type="button" aria-label="Informações sobre revisar linha" aria-describedby="lapidar-review-info">
                <Info size={16} aria-hidden="true" />
              </button>
              <span className="tooltip-box floating" id="lapidar-review-info" role="tooltip">
                Cada palavra é separada por um espaço.
              </span>
            </div>
            <div className="lapidar-review">
              {!line ? <div className="stage-empty">Escolha uma linha no índice.</div> : <div className="focus-line">
                <LinePanel draft={can?.['lapidar.line'] ? lineDraft : line.version?.text ?? ''} busy={savingOrder}
                  aiText={line.ai_text} canReview={Boolean(can?.['lapidar.line'])}
                  contourHref={`/segmentar/${line.page_id}?annotation=${line.id}&segment=lines`}
                  textChanged={textChanged}
                  onDraft={value => { setLineDraft(value); saveLineDraft(line.id, line.version?.id ?? null, value) }}
                  onSend={sendLine} />
              </div>}
            </div>
          </details>
          <details className="lapidar-section lapidar-index" open>
            <summary>Índice</summary>
            <div className="lapidar-index-help">
              <button type="button" className="icon-button small" aria-label="Informações do índice" aria-describedby="lapidar-index-help">
                <Info size={16} aria-hidden="true" />
              </button>
              <p id="lapidar-index-help" role="tooltip">
                {data.summary.validated} de {data.summary.total} linhas validadas.
                {data.me.can.order
                  ? ' Arraste a linha para outra área da mesma página. Solte no título para torná-la a primeira linha. Arraste um título para mover a área inteira. Salve pelo botão no topo.'
                  : ' Alt+↑/↓ troca de linha.'}
              </p>
            </div>
            <nav className="lapidar-index-content" aria-label="Linhas do registro">
              {data.summary.first_pending && data.summary.first_pending !== line?.id &&
                <button className="secondary-button" type="button" onClick={() => selectLine(data.summary.first_pending!)}>Ir para a primeira pendência</button>}
              {data.summary.main_text_without_lines.some(id => !ordering.lines[id]?.length) && <p className="stage-notice is-warning">
                Há texto principal sem linhas detectadas: ele volta para Segmentar.{' '}
                {data.components.filter(c => data.summary.main_text_without_lines.includes(c.id) && !ordering.lines[c.id]?.length).map(c =>
                  <Link key={c.id} to={`/segmentar/${c.page_id}?annotation=${c.id}&segment=lines`}>Segmentar linhas</Link>)}
              </p>}
              {data.lines.length === 0 && <p className="stage-muted">Este registro ainda não tem linhas. Comece por Segmentar.</p>}
              {data.lines.length > 0 && <div className="lapidar-index-scroll" ref={indexScrollRef}><ReadingOrderIndex groups={orderGroups} ordering={ordering} canMove={data.me.can.order && !savingOrder}
                nonTextAreas={new Set(data.components.filter(area => area.region_type === 'record').map(area => area.id))}
                onAreaHover={setHighlightedArea} onReorder={next => void reorder(next)}
                renderLine={(id, number) => {
                  const item = data.lines.find(entry => entry.id === id)
                  if (!item) return null
                  const selected = item.id === line?.id
                  return <button type="button" aria-current={selected ? 'true' : undefined} onClick={() => selectLine(item.id)}>
                    <span className="line-index-number">{number}</span>
                    <span className="line-index-text">{item.version?.text || '(sem leitura)'}</span>
                    {queued[id] ? <StatusMark status="pending" label="Na fila" /> : <StatusMark status={item.status} />}
                  </button>
                }} /></div>}
              {data.me.can.order && data.components.some(area => area.region_type === 'record' && (ordering.lines[area.id] ?? []).length)
                && data.components.some(area => area.region_type === 'main_text') &&
                <button className="secondary-button" type="button" disabled={savingOrder} onClick={moveRecordTextToMain}>
                  Mover textos para parágrafo principal
                </button>}
            </nav>
          </details>


          {line && line.suggestions.length > 0 && <details className="lapidar-section">
            <summary>Sugestões de leitura</summary>
            <ul className="history-list">{line.suggestions.map(item => <li key={item.id}>
              <span className="history-text">{item.text}</span>
              <span className="stage-muted">{item.token_index !== null ? `palavra ${item.token_index + 1}` : 'linha inteira'}{item.current_version ? '' : ' · feita sobre versão anterior'}</span>
              {item.note && <p>{item.note}</p>}
              <AuthorLine author={item.mine ? 'Você' : item.author} level={item.level} at={item.at} />
            </li>)}</ul>
          </details>}
        </aside>
      </div>
    </main>
  )
}

function LinePanel({ aiText, canReview, contourHref, draft, busy, textChanged, onDraft, onSend }: {
  draft: string; busy: boolean; textChanged: boolean
  aiText: string | null; canReview: boolean; contourHref: string
  onDraft: (value: string) => void; onSend: (decision: 'confirmed' | 'doubt') => void
}) {
  return <div className="stage-card" aria-label="Texto da linha">
    <label>Texto da linha
      <textarea className="reading-input" rows={3} value={draft} readOnly={!canReview} spellCheck={false} autoCorrect="off" autoCapitalize="off"
        onChange={event => onDraft(event.target.value)} />
    </label>
    <small className="lapidar-ai-proposal"><strong>Proposta original da IA</strong> · {aiText || "—"}</small>
    <div className="stage-actions">
      {canReview && <><button className="primary-button" type="button" disabled={busy || !draft.trim()} onClick={() => onSend('confirmed')}>
        <Check size={16} aria-hidden="true" /> Confirmar</button>
      <button className="secondary-button" type="button" disabled={busy || textChanged} onClick={() => onSend('doubt')}
        title={textChanged ? 'Desfaça a alteração para registrar dúvida' : undefined}><CircleHelp size={16} aria-hidden="true" /> Pular / Dúvida</button></>}
      <Link className="secondary-button" to={contourHref}><Pencil size={16} aria-hidden="true" /> Ajustar contorno</Link>
    </div>
  </div>
}
