import { Check, CircleHelp, CornerDownLeft } from 'lucide-react'
import { useEffect, useState } from 'react'
import { PolygonCrop } from '../ui/PolygonCrop'
import {
  apiDataService, listCalibrationPending, reviewCalibrationLine,
  type CalibrationPendingLine, type WorkspaceLevel,
} from '../../services/dataService'
import type { Page, Point } from '../../types/domain'

const LEVEL: Record<WorkspaceLevel, string> = { videira: 'Videira', cacho: 'Cacho', vinho: 'Vinho' }
const KIND = { wrote: 'corrigiu', confirmed: 'confirmou', doubt: 'marcou dúvida' } as const
const toPoints = (polygon: number[][]): Point[] => polygon.map(([x, y]) => ({ x, y }))

function PendingLine({ line, page, onDone }: { line: CalibrationPendingLine; page?: Page; onDone: () => void }) {
  const latest = [...line.readings].reverse().find(reading => reading.text)?.text
  const [text, setText] = useState(latest ?? line.current_text ?? line.ai_text)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const save = async () => {
    setSaving(true); setError(undefined)
    try { await reviewCalibrationLine(line.line_id, text); onDone() }
    catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível validar a linha.') }
    finally { setSaving(false) }
  }
  return <article className="card calibration-pending-card">
    <p className="calibration-pending-source">{line.document_title ?? 'Livro'}{line.page_number ? ` · imagem ${line.page_number}` : ''}</p>
    {page?.imageUrl && <PolygonCrop src={page.imageUrl} polygon={toPoints(line.polygon)} maxHeight={90} size={{ w: page.width, h: page.height }} />}
    <ul className="calibration-readings">
      {line.ai_text && <li className="is-ai"><span className="badge outline">IA</span><span className="calibration-reading-text">{line.ai_text}</span></li>}
      {line.readings.map(reading => <li key={reading.user_id}>
        <span className="badge info">{reading.name} · {LEVEL[reading.level]}</span>
        <small>{KIND[reading.kind]}</small>
        {reading.text
          ? <>
            <span className="calibration-reading-text">{reading.text}</span>
            <button type="button" className="quiet-button btn small" onClick={() => setText(reading.text ?? '')} title="Copiar esta leitura para o campo">
              <CornerDownLeft size={14} /> Usar</button>
          </>
          : <span className="calibration-reading-text is-doubt"><CircleHelp size={14} /> sem leitura</span>}
      </li>)}
    </ul>
    <form className="calibration-review" onSubmit={event => { event.preventDefault(); void save() }}>
      <label>
        <span>Sua leitura (vira o gabarito)</span>
        <input value={text} onChange={event => setText(event.target.value)} spellCheck={false} autoComplete="off" />
      </label>
      <button type="submit" className="primary-button" disabled={saving || !text.trim()}><Check size={15} /> {saving ? 'Validando…' : 'Validar leitura'}</button>
    </form>
    {error && <div className="alert error" role="alert"><p>{error}</p></div>}
  </article>
}

/** Pendências: linhas que Videira, Cacho ou Vinho leram e a administração ainda não validou. */
export function CalibrationPending({ onReviewed }: { onReviewed: () => void }) {
  const [data, setData] = useState<{ total: number; items: CalibrationPendingLine[] }>()
  const [pages, setPages] = useState<Record<string, Page>>({})
  const [error, setError] = useState<string>()
  const load = () => listCalibrationPending().then(setData).catch(err => setError(err instanceof Error ? err.message : String(err)))
  useEffect(() => { void load() }, [])
  useEffect(() => {
    for (const id of new Set((data?.items ?? []).map(item => item.page_id))) {
      if (pages[id]) continue
      apiDataService.getPage(id).then(page => setPages(current => ({ ...current, [id]: page }))).catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  if (error) return <div className="alert error" role="alert"><p>{error}</p></div>
  if (!data) return <p role="status">Procurando linhas corrigidas pelos colaboradores…</p>
  if (!data.items.length) return <div className="alert info"><p><strong>Nenhuma pendência.</strong>Quando alguém de nível Videira, Cacho ou Vinho corrigir ou confirmar uma linha, ela aparece aqui para você validar. A sua leitura vira o gabarito e a taxa da pessoa é calculada na hora.</p></div>
  return <div className="calibration-pending">
    <p className="calibration-pending-intro">{data.total} {data.total === 1 ? 'linha espera' : 'linhas esperam'} a sua leitura{data.total > data.items.length ? ` (mostrando ${data.items.length})` : ''}. Corrija e clique em <strong>Validar leitura</strong>: o que cada pessoa escreveu é comparado com a sua leitura.</p>
    {data.items.map(line => <PendingLine key={line.line_id} line={line} page={pages[line.page_id]}
      onDone={() => { setData(current => current && { total: current.total - 1, items: current.items.filter(item => item.line_id !== line.line_id) }); onReviewed() }} />)}
  </div>
}
