import { Activity, BookOpenCheck, ChevronRight, Trophy } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { Achievement, ResearcherAccuracy, ResearcherSummary } from '../../services/researcherService'
import { percent } from '../../utils/contributionProgress'
import { recordTypeOntologyLabels } from '../../utils/format'

export const numberLabel = (value: number) => value.toLocaleString('pt-BR')
export const rateLabel = (value: number) => `${numberLabel(Math.round(value * 1000) / 10)}%`
export function dateLabel(value: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }) {
  const iso = value.length === 7 ? `${value}-01` : value
  return new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: 'UTC' }).format(new Date(iso))
}

export function MilestoneProgress({ item }: { item: Achievement }) {
  return <div className="research-milestone">
    <strong>{item.title}</strong>
    <progress value={Math.min(item.current, item.target)} max={item.target} aria-label={item.title} />
    <small>{numberLabel(item.current)} de {numberLabel(item.target)} {item.unit} · {percent(item.current, item.target)}%</small>
  </div>
}

function AccuracyTrend({ accuracy }: { accuracy: ResearcherAccuracy }) {
  const series = accuracy.series.slice(-6)
  if (series.length < 2) return null
  return <figure className="research-trend">
    <div className="research-trend-bars" aria-hidden="true">
      {series.map(point => <div key={point.month}>
        <span style={{ height: `${point.rate * 100}%` }} />
      </div>)}
    </div>
    <figcaption>
      <span>{dateLabel(series[0].month, { month: 'short' })}</span>
      <span>{dateLabel(series.at(-1)!.month, { month: 'short' })}</span>
      <span className="visually-hidden">{series.map(point => `${dateLabel(point.month, { month: 'long', year: 'numeric' })}, ${rateLabel(point.rate)} em ${point.samples} linhas`).join('. ')}</span>
    </figcaption>
  </figure>
}

export function AccuracySummary({ accuracy, detailed = false }: { accuracy: ResearcherAccuracy | null; detailed?: boolean }) {
  if (!accuracy?.samples) return <p className="research-muted">Aguardando linhas com leitura de referência para medir o acerto.</p>
  const period = accuracy.from && accuracy.to
    ? `${dateLabel(accuracy.from)} a ${dateLabel(accuracy.to)}`
    : 'Histórico disponível'
  return <>
    <div className="research-accuracy-head">
      <strong>{accuracy.rate == null ? '—' : rateLabel(accuracy.rate)}</strong>
      <span>{numberLabel(accuracy.samples)} {accuracy.samples === 1 ? 'linha comparada' : 'linhas comparadas'}<br />{period}</span>
    </div>
    <AccuracyTrend accuracy={accuracy} />
    {detailed && <>
      <p>{accuracy.method}</p>
      {!!accuracy.series.length && <details><summary>Veja a evolução mensal</summary>
        <table className="research-accuracy-table"><thead><tr><th>Mês</th><th>Acerto</th><th>Linhas</th></tr></thead>
          <tbody>{accuracy.series.map(item => <tr key={item.month}><td>{dateLabel(item.month, { month: 'long', year: 'numeric' })}</td><td>{rateLabel(item.rate)}</td><td>{item.samples}</td></tr>)}</tbody>
        </table>
      </details>}
      {!!accuracy.categories.length && <details><summary>Veja o acerto por tipo documental</summary>
        <table className="research-accuracy-table"><thead><tr><th>Tipo</th><th>Acerto</th><th>Linhas</th></tr></thead>
          <tbody>{accuracy.categories.map(item => <tr key={item.key}>
            <td>{recordTypeOntologyLabels[item.key] ?? 'Sem tipo classificado'}</td><td>{rateLabel(item.rate)}</td><td>{item.samples}</td>
          </tr>)}</tbody>
        </table>
      </details>}
    </>}
  </>
}

export function Participation({ participation }: Pick<ResearcherSummary, 'participation'>) {
  if (!participation) return <p className="research-muted">Histórico de participação indisponível.</p>
  const { activeDays, windowDays, series } = participation
  return <>
    <p><strong>{numberLabel(activeDays)} {activeDays === 1 ? 'dia ativo' : 'dias ativos'}</strong> nos últimos {windowDays} dias</p>
    {!!series.length && <div className="research-activity-days" aria-hidden="true">
      {series.map(day => <span key={day.date} className={day.count > 0 ? 'is-active' : ''} title={`${dateLabel(day.date)} · ${day.count} contribuições`} />)}
    </div>}
  </>
}

export function HomePerformance({ summary, error, onRetry }: { summary?: ResearcherSummary; error?: string; onRetry: () => void }) {
  return <section className="home-side-panel" aria-labelledby="home-performance">
    <h2 id="home-performance">Meu desempenho</h2>
    {error ? <div role="alert"><p className="research-muted">{error}</p><button type="button" className="btn quiet small" onClick={onRetry}>Tentar novamente</button></div>
      : !summary ? <p role="status" className="research-muted">Consultando suas contribuições…</p>
        : <div className="home-performance-sections">
          <section><h3><BookOpenCheck size={17} aria-hidden="true" /> Precisão de leitura</h3><AccuracySummary accuracy={summary.accuracy} /></section>
          <section><h3><Activity size={17} aria-hidden="true" /> Participação</h3><Participation participation={summary.participation} /></section>
          {summary.nextMilestone && <section><h3><Trophy size={17} aria-hidden="true" /> Próxima conquista</h3><MilestoneProgress item={summary.nextMilestone} /></section>}
        </div>}
    <Link className="research-text-link" to="/meu-desempenho">Ver meu desempenho <ChevronRight size={16} aria-hidden="true" /></Link>
  </section>
}
