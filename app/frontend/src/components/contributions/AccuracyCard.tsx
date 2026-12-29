import { Award, Target } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getMyAccuracy, listAccuracy, type Accuracy } from '../../services/dataService'

/** Taxa de acerto pessoal: comparação com o que um Vinho validou (PER-05 revisto). */
export function AccuracyCard() {
  const [accuracy, setAccuracy] = useState<Accuracy | null>()
  useEffect(() => { getMyAccuracy().then(setAccuracy).catch(() => setAccuracy(null)) }, [])
  if (!accuracy) return null
  return <article className={`contribution-card accuracy-card is-${accuracy.status}`} aria-label="Taxa de acerto">
    <div>{accuracy.badge ? <Award size={22} /> : <Target size={22} />}<h3>Taxa de acerto{accuracy.badge ? ' · Leitor preciso' : ''}</h3></div>
    <p className="accuracy-rate">{accuracy.rate === null ? '—' : `${Math.round(accuracy.rate * 100)}%`}</p>
    <p role={accuracy.status === 'low' || accuracy.status === 'high' ? 'status' : undefined}>{accuracy.message}</p>
    <small>{accuracy.samples} {accuracy.samples === 1 ? 'linha comparada' : 'linhas comparadas'} com a leitura de um Vinho.</small>
  </article>
}

/** Administração: taxa de cada Videira e Cacho. */
export function AccuracyTable() {
  const [rows, setRows] = useState<(Accuracy & { user_id: string; name: string })[]>()
  useEffect(() => { listAccuracy().then(setRows).catch(() => setRows([])) }, [])
  if (!rows) return <p role="status">Calculando as taxas de acerto…</p>
  if (!rows.length) return <p>Ainda não há linhas de Videira ou Cacho validadas por um Vinho.</p>
  return <div className="ai-table-wrap"><table><thead><tr><th>Pessoa</th><th>Taxa</th><th>Linhas</th><th>Situação</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.user_id}><td>{row.name}</td><td>{row.rate === null ? '—' : `${Math.round(row.rate * 100)}%`}</td><td>{row.samples}</td>
      <td>{row.status === 'high' ? 'Leitor preciso' : row.status === 'low' ? 'Precisa de atenção' : row.status === 'ok' ? 'Bom' : 'Poucos dados'}</td></tr>)}</tbody></table></div>
}
