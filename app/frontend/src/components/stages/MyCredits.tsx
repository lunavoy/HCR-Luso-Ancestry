import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getMyCredits, type CreditRole, type RecordCredits } from '../../services/stageService'
import '../../styles/stages.css'

type MyRecord = RecordCredits['record'] & { roles: CreditRole[] }

/** Onde a contribuição desta conta foi usada: registro, papel e pessoa histórica. */
export function MyCredits() {
  const [records, setRecords] = useState<MyRecord[]>()
  const [error, setError] = useState('')
  useEffect(() => { getMyCredits().then(result => setRecords(result.records)).catch((reason: Error) => setError(reason.message)) }, [])
  return <section className="section-block" aria-labelledby="my-credits-title">
    <div className="section-heading"><div><h2 id="my-credits-title">Onde minha contribuição foi usada</h2>
      <p>Cada crédito liga o que você fez ao registro e à pessoa histórica. Repetir uma confirmação não gera outro crédito.</p></div></div>
    {error && <p className="stage-muted" role="alert">{error}</p>}
    {!records && !error && <p role="status">Consultando seus créditos…</p>}
    {records?.length === 0 && <p className="stage-muted">Seus créditos aparecem aqui quando você confirmar palavras, linhas ou marcações em Lapidar e Contextualizar.</p>}
    {records && records.length > 0 && <ul className="record-queue">{records.map(record => <li key={record.id}>
      <div>
        <h3>{record.label ?? 'Registro'}</h3>
        {record.persons.length > 0 && <p className="stage-muted">{record.persons.map(person => person.name).join(' · ')}</p>}
        <p>{record.roles.map(role => `${role.stage}: ${role.label.toLowerCase()}`).join(' · ')}</p>
      </div>
      <div className="stage-actions">
        <Link className="secondary-button" to={`/contextualizar/${record.id}`}>Ver registro</Link>
        <Link className="secondary-button" to={record.village_place_id ? `/village?place=${record.village_place_id}` : '/village'}>Ver na vila</Link>
      </div>
    </li>)}</ul>}
  </section>
}
