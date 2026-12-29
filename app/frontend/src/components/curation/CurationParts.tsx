import { useState } from 'react'
import { StatusMark } from '../stages/StageTabs'
import {
  STATUS_LABELS, decideCuration, itemMeasures,
  type CurationItem, type CurationLayer, type CurationPage, type CurationStatus,
} from '../../services/curationService'
import '../../styles/curation.css'

const MARKS: Record<CurationStatus, 'validated' | 'pending' | 'empty' | 'recheck'> = { ready: 'validated', near: 'pending', below: 'empty', returned: 'recheck' }

export function CurationStatusMark({ status }: { status: CurationStatus }) {
  return <StatusMark status={MARKS[status]} label={STATUS_LABELS[status]} />
}

/** Pontos de uma medida (contorno, texto, leitura ou função) contra o limiar 10. */
export function PointsBar({ label, value, threshold = 10 }: { label: string; value: number; threshold?: number }) {
  const full = value >= threshold
  return <span className={`points-bar ${full ? 'is-full' : value >= threshold / 2 ? 'is-near' : ''}`}
    title={`${label}: ${value} de ${threshold} pontos`}>
    <span className="points-bar-label">{label}</span>
    <span className="points-bar-track" aria-hidden="true"><span style={{ width: `${Math.min(100, (value / threshold) * 100)}%` }} /></span>
    <strong>{value}/{threshold}</strong>
  </span>
}

export function ItemPoints({ layer, item, threshold }: { layer: CurationLayer; item: CurationItem; threshold?: number }) {
  return <div className="curation-points">{itemMeasures(layer, item).map(measure =>
    <PointsBar key={measure.label} label={measure.label} value={measure.value} threshold={threshold} />)}</div>
}

/**
 * Decisão da administração sobre a versão vista: aprovar (conferido, pronto
 * para o treino) ou devolver (fica fora do treino até ser revisto).
 */
export function CurationActions({ pageId, layer, item, onDone, compact = false }: {
  pageId: string; layer: CurationLayer; item: CurationItem; onDone: (page: CurationPage) => void; compact?: boolean
}) {
  const [returning, setReturning] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const decision = item.curation?.decision
  const send = async (value: 'approved' | 'returned' | 'clear') => {
    if (busy) return
    setBusy(true); setError('')
    try {
      onDone(await decideCuration({ page_id: pageId, target: layer, id: item.id, decision: value, version: item.version, ...(value === 'returned' ? { note } : {}) }))
      setReturning(false); setNote('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível gravar a decisão.')
    } finally { setBusy(false) }
  }
  return <div className={`curation-actions ${compact ? 'is-compact' : ''}`}>
    {item.curation && <p className={`curation-decision is-${item.curation.decision}`}>
      {item.curation.decision === 'approved' ? '✓ Aprovada pela administração' : `! Devolvida: ${item.curation.note ?? ''}`}
    </p>}
    {returning ? <div className="curation-return">
      <label>O que precisa ser revisto?
        <textarea rows={2} value={note} maxLength={500} onChange={event => setNote(event.target.value)} placeholder="Ex.: a faixa corta a cauda do p" />
      </label>
      <div className="stage-actions">
        <button className="primary-button" type="button" disabled={busy || note.trim().length < 3} onClick={() => void send('returned')}>Devolver</button>
        <button className="secondary-button" type="button" disabled={busy} onClick={() => setReturning(false)}>Cancelar</button>
      </div>
    </div> : <div className="stage-actions">
      {decision !== 'approved' && <button className="secondary-button" type="button" disabled={busy} onClick={() => void send('approved')}>Aprovar para o treino</button>}
      {decision !== 'returned' && <button className="secondary-button" type="button" disabled={busy} onClick={() => setReturning(true)}>Devolver</button>}
      {decision && <button className="btn quiet small" type="button" disabled={busy} onClick={() => void send('clear')}>Limpar decisão</button>}
    </div>}
    {error && <p className="stage-notice is-error" role="alert">{error}</p>}
  </div>
}
