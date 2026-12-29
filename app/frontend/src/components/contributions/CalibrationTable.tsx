import { ArrowUpCircle, ChevronDown, ChevronRight } from 'lucide-react'
import { Fragment, useEffect, useState } from 'react'
import { CalibrationPending } from './CalibrationPending'
import {
  getCalibrationDetail, listCalibration, setWorkspaceLevel,
  type CalibrationAttempt, type CalibrationOverview, type CalibrationSummary, type WorkspaceLevel,
} from '../../services/dataService'

const LEVEL: Record<WorkspaceLevel, string> = { videira: 'Videira', cacho: 'Cacho', vinho: 'Vinho' }
const STATUS: Record<CalibrationSummary['status'], { label: string; tone: string }> = {
  building: { label: 'Poucos dados', tone: 'outline' },
  risk: { label: 'Pode prejudicar o treino', tone: 'danger' },
  learning: { label: 'Em formação', tone: 'warning' },
  good: { label: 'Boa leitura', tone: 'info' },
  promote: { label: 'Pronta para subir', tone: 'success' },
}
const pct = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1).replace('.', ',')}%`
const charName = (char?: string, code?: number) => `${char === ' ' ? '␣' : char ?? ''}${code !== undefined ? ` (${code})` : ''}`

/** Diferença caractere a caractere entre o que a pessoa escreveu e a sua leitura. */
function AttemptDiff({ attempt }: { attempt: CalibrationAttempt }) {
  return <li className="calibration-attempt">
    <p className="calibration-diff">
      {attempt.ops.map((op, index) => op.op === 'equal'
        ? <span key={index}>{op.gold}</span>
        : <mark key={index} className={`is-${op.op}`} title={op.op === 'replace' ? `Escreveu ${charName(op.typed, op.typed_code)}; o certo é ${charName(op.gold, op.gold_code)}`
          : op.op === 'missing' ? `Faltou ${charName(op.gold, op.gold_code)}` : `Sobrou ${charName(op.typed, op.typed_code)}`}>
          {op.op === 'extra' ? op.typed : op.gold}
        </mark>)}
    </p>
    <p className="calibration-attempt-meta">
      <span>Escreveu: «{attempt.typed_text}»</span>
      <span className={`badge ${attempt.accuracy >= 0.95 ? 'success' : attempt.accuracy >= 0.8 ? 'info' : attempt.accuracy >= 0.5 ? 'warning' : 'danger'}`}>
        {attempt.correct_chars} de {attempt.compared_chars} · {pct(attempt.accuracy)}
      </span>
    </p>
  </li>
}

/** Administração: gabarito disponível e acerto por caractere de cada pessoa. */
export function CalibrationTable() {
  const [data, setData] = useState<CalibrationOverview>()
  const [error, setError] = useState<string>()
  const [open, setOpen] = useState<string>()
  const [detail, setDetail] = useState<CalibrationAttempt[]>()
  const [tab, setTab] = useState<'pending' | 'people'>('pending')
  const load = () => listCalibration().then(setData).catch(err => setError(err instanceof Error ? err.message : String(err)))
  useEffect(() => { void load() }, [])

  const toggle = (userId: string) => {
    if (open === userId) { setOpen(undefined); return }
    setOpen(userId); setDetail(undefined)
    getCalibrationDetail(userId).then(setDetail).catch(() => setDetail([]))
  }
  const promote = async (row: CalibrationSummary) => {
    if (!row.recommended_level || !window.confirm(`Subir ${row.name} para ${LEVEL[row.recommended_level]}?`)) return
    try { await setWorkspaceLevel(row.user_id, row.recommended_level); await load() }
    catch (err) { setError(err instanceof Error ? err.message : String(err)) }
  }

  if (error) return <div className="alert error" role="alert"><p>{error}</p></div>
  if (!data) return <p role="status">Calculando a calibragem…</p>
  const ready = data.people.filter(row => row.status === 'promote').length
  return <>
    <div className="stats-grid calibration-stats">
      {[
        ['Pendências', data.pending_lines, 'linhas corrigidas por outras pessoas'],
        ['Linhas com a sua leitura', data.gold_lines, 'validadas por você, peso 10'],
        ['Pessoas calibradas', data.people.length, 'com pelo menos uma linha conferida'],
        ['Prontas para subir', ready, '95% ou mais'],
      ].map(([label, value, hint]) => <article className="stat-card" key={String(label)}>
        <span className="stat-label">{label}</span><strong className="stat-value">{value}</strong><small>{hint}</small>
      </article>)}
    </div>

    <div className="tabs calibration-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === 'pending'} onClick={() => setTab('pending')}>Pendências ({data.pending_lines})</button>
      <button type="button" role="tab" aria-selected={tab === 'people'} onClick={() => setTab('people')}>Resultado por pessoa ({data.people.length})</button>
    </div>
    {tab === 'pending' ? <div className="tab-content"><CalibrationPending onReviewed={() => void load()} /></div> : <section className="tab-content">
      <div className="section-heading"><div><h2>Resultado por pessoa</h2>
        <p>Clique no nome para ver cada linha com os caracteres errados marcados.</p></div></div>
      {!data.people.length
        ? <div className="alert info"><p><strong>Ninguém foi calibrado ainda.</strong>A taxa aparece quando você valida, em Pendências, uma linha que alguém corrigiu.</p></div>
        : <div className="calibration-results"><table className="calibration-table">
          <thead><tr><th scope="col">Pessoa</th><th scope="col">Acerto por caractere</th><th scope="col">Erros</th><th scope="col">Registros</th><th scope="col">Situação</th></tr></thead>
          <tbody>{data.people.map(row => <Fragment key={row.user_id}>
            <tr>
              <td><button type="button" className="calibration-person" onClick={() => toggle(row.user_id)} aria-expanded={open === row.user_id}>
                {open === row.user_id ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                <span><strong>{row.name}</strong><small>{LEVEL[row.level]} · {row.lines} {row.lines === 1 ? 'linha' : 'linhas'}</small></span>
              </button></td>
              <td data-label="Acerto por caractere"><div className="calibration-rate">
                <strong>{pct(row.rate)}</strong>
                <div className="progress-track" aria-hidden="true"><span style={{ width: `${(row.rate ?? 0) * 100}%` }} /></div>
                <small>{row.correct_chars} de {row.compared_chars} caracteres</small>
              </div></td>
              <td data-label="Erros"><ul className="calibration-kinds">
                <li>Acento <strong>{row.error_kinds.accent}</strong></li><li>Maiúscula <strong>{row.error_kinds.case}</strong></li>
                <li>Letra trocada <strong>{row.error_kinds.other}</strong></li><li>Faltou <strong>{row.error_kinds.missing}</strong></li>
                <li>Sobrou <strong>{row.error_kinds.extra}</strong></li>
              </ul></td>
              <td data-label="Registros">{row.units_done}</td>
              <td data-label="Situação"><div className="calibration-status">
                <span className={`badge ${STATUS[row.status].tone}`}>{STATUS[row.status].label}</span>
                {row.recommended_level && <button type="button" className="primary-button btn small" onClick={() => void promote(row)}>
                  <ArrowUpCircle size={15} /> Subir para {LEVEL[row.recommended_level]}</button>}
              </div></td>
            </tr>
            {open === row.user_id && <tr className="calibration-detail-row"><td colSpan={5}>{!detail ? <p role="status">Carregando as linhas…</p>
              : <ol className="calibration-attempts">{detail.map(attempt => <AttemptDiff key={attempt.id} attempt={attempt} />)}</ol>}</td></tr>}
          </Fragment>)}</tbody>
        </table></div>}
    </section>}
  </>
}
