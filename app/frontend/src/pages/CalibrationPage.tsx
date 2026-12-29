import { Check, Gauge, RefreshCw, Send } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { PolygonCrop } from '../components/ui/PolygonCrop'
import { useAccountAccess } from '../components/auth/AccountAccess'
import { CalibrationTable } from '../components/contributions/CalibrationTable'
import { apiDataService, getNextCalibration, submitCalibration, type CalibrationNext } from '../services/dataService'
import type { Page, Point } from '../types/domain'
import '../styles/calibration.css'

const RECORD_LABEL: Record<string, string> = { baptism: 'Registro de batismo', marriage: 'Registro de casamento', death: 'Registro de óbito' }
const toPoints = (polygon: number[][]): Point[] => polygon.map(([x, y]) => ({ x, y }))

/**
 * Calibragem silenciosa: a pessoa corrige linhas que a administração já
 * corrigiu, partindo da leitura da IA. O app compara caractere a caractere com
 * o gabarito, mas não mostra nota aqui: o resultado é só da administração.
 */
export function CalibrationPage() {
  const { admin } = useAccountAccess()
  // A calibragem é secreta: só a administração vê esta tela.
  if (!admin) return <Navigate replace to="/workspace" />
  return <main className="page-shell calibration-page">
    <section className="page-heading">
      <p className="eyebrow">Administração</p>
      <h1>Calibragem silenciosa</h1>
      <p>Valide as linhas que os colaboradores corrigiram. A sua leitura vira o gabarito, e o app mede, caractere a caractere, quanto a leitura de cada pessoa bate com a sua.</p>
    </section>
    <details className="disclosure calibration-help">
      <summary>Como o acerto é calculado</summary>
      <p>Cada caractere que a pessoa escreve é comparado com o da sua leitura. «Joao» no lugar de «João» é 1 caractere errado; na frase «João nasceu no dia 20 de abril» isso dá 29 de 30, ou 96,7%. Linhas longas pesam mais, porque têm mais caracteres.</p>
      <ul className="calibration-bands">
        <li><span className="badge danger">abaixo de 50%</span> pode prejudicar o treino</li>
        <li><span className="badge warning">50% a 80%</span> em formação</li>
        <li><span className="badge info">80% a 95%</span> boa leitura</li>
        <li><span className="badge success">95% ou mais</span> pronta para subir de nível, depois de um registro inteiro</li>
      </ul>
    </details>
    <CalibrationTable />
  </main>
}

/** Tela de correção da calibragem (ainda não exposta ao colaborador). */
export function CalibrationWork() {
  const [state, setState] = useState<CalibrationNext | null>()
  const [page, setPage] = useState<Page>()
  const [texts, setTexts] = useState<Record<string, string>>({})
  const [sending, setSending] = useState<string>()
  const [error, setError] = useState<string>()

  const load = useCallback(() => {
    setError(undefined)
    getNextCalibration().then(next => {
      setState(next)
      setTexts(Object.fromEntries((next.unit?.lines ?? []).map(line => [line.id, line.seed_text])))
      if (next.unit) apiDataService.getPage(next.unit.page_id).then(setPage).catch(() => setPage(undefined))
    }).catch(err => { setState(null); setError(err instanceof Error ? err.message : 'Não foi possível abrir a calibragem.') })
  }, [])
  useEffect(load, [load])

  const send = async (lineId: string) => {
    setSending(lineId); setError(undefined)
    try {
      await submitCalibration(lineId, texts[lineId] ?? '')
      const unit = state?.unit
      if (!unit) return
      const lines = unit.lines.map(line => line.id === lineId ? { ...line, done: true } : line)
      if (lines.every(line => line.done)) load()
      else setState({ ...state, unit: { ...unit, lines }, progress: { ...state.progress, lines_done: state.progress.lines_done + 1 } })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar a linha.')
    } finally { setSending(undefined) }
  }

  if (state === undefined) return <p role="status">Abrindo a calibragem…</p>
  const unit = state?.unit
  return <section className="calibration-page">
    <header className="page-heading">
      <h1><Gauge size={22} /> Calibragem</h1>
      <p>Corrija estas linhas como faria normalmente: compare letra por letra com a imagem e mantenha a grafia antiga. Elas não entram no treino da IA; servem para ajustar o seu nível.</p>
    </header>
    {error && <p className="form-error" role="alert">{error}</p>}
    {state && <p className="calibration-progress">{state.progress.lines_done} {state.progress.lines_done === 1 ? 'linha corrigida' : 'linhas corrigidas'} · {state.progress.units_done} {state.progress.units_done === 1 ? 'registro completo' : 'registros completos'}</p>}
    {state && !unit && <div className="calibration-empty"><Check size={20} /><p>Não há mais linhas para calibrar agora. Obrigado!</p>
      <button type="button" className="secondary-button" onClick={load}><RefreshCw size={15} /> Procurar de novo</button></div>}
    {unit && <article className="calibration-unit">
      <h2>{RECORD_LABEL[unit.record_type ?? ''] ?? 'Trecho'}{unit.page_number ? ` · imagem ${unit.page_number}` : ''}</h2>
      <ol className="calibration-lines">
        {unit.lines.map(line => <li key={line.id} className={line.done ? 'is-done' : ''}>
          {page?.imageUrl && <PolygonCrop src={page.imageUrl} polygon={toPoints(line.polygon)} maxHeight={80} size={{ w: page.width, h: page.height }} />}
          {line.done
            ? <p className="calibration-done"><Check size={15} /> Enviada</p>
            : <form onSubmit={event => { event.preventDefault(); void send(line.id) }}>
              <input aria-label="Texto da linha" value={texts[line.id] ?? ''} spellCheck={false} autoComplete="off"
                onChange={event => setTexts(current => ({ ...current, [line.id]: event.target.value }))} />
              <button type="submit" className="primary-button" disabled={sending === line.id}><Send size={15} /> Enviar</button>
            </form>}
        </li>)}
      </ol>
    </article>}
  </section>
}
