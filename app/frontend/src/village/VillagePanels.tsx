import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAccount } from '../components/auth/AccountAccess'
import { Eye, LocateFixed, X } from 'lucide-react'
import { DeathIcon } from '../components/ui/DeathIcon'
import { FIGURE_LABELS, type FigureKind } from './characters'
import { formatVillageDate, lifeRange } from './format'
import { formatHistoricalDate } from '../utils/historicalDate'
import { historicalLinkLabel, historicalPeriod } from '../services/historicalService'
import { useLoad } from './useLoad'
import type {
  CemeteryInfo, HouseInfo, ParishEvent, ParishInfo, RelationKind, VillagePerson, VillagePersonEvent, VillageSource,
} from './types'

const RELATION_LABELS: Record<RelationKind, string> = {
  parent: 'Pai/mãe', child: 'Filho(a)', spouse: 'Cônjuge', sibling: 'Irmão(ã)', godparent: 'Padrinho/madrinha', godchild: 'Afilhado(a)',
}

function PanelShell({ eyebrow, title, subtitle, onClose, children }: {
  eyebrow: string; title: string; subtitle?: React.ReactNode; onClose(): void; children: React.ReactNode
}) {
  return (
    <aside className="village-panel" aria-label={title}>
      <header>
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h2>{title}</h2>
          {subtitle && <p className="village-muted">{subtitle}</p>}
        </div>
        <button type="button" className="icon-button small" onClick={onClose} aria-label="Fechar"><X size={16} /></button>
      </header>
      {children}
    </aside>
  )
}

function Loading({ loading, error }: { loading: boolean; error: string | null }) {
  if (error) return <p className="alert error">{error}</p>
  if (loading) return <p className="village-muted">Carregando…</p>
  return null
}

function PersonButton({ id, name, onPerson }: { id: string | null; name: string; onPerson(id: string, name: string): void }) {
  if (!id) return <span>{name}</span>
  return <button type="button" className="village-link" onClick={() => onPerson(id, name)}>{name}</button>
}

// --------------------------------------------------------------- Pessoa

export function PersonPanel({ person, figure, year, source, canOpenRecords, onClose, onPerson, onCenter }: {
  person: VillagePerson; figure: FigureKind | null; year: number; source: VillageSource; canOpenRecords: boolean
  onClose(): void; onPerson(id: string, name: string): void; onCenter(): void
}) {
  const { admin, level, contributionsPaused } = useAccount()
  const canContextualizeResidence = !contributionsPaused && (admin || level !== 'videira')
  const { data: history, loading, error } = useLoad(`${person.id}`, async () => source.personHistory
    ? source.personHistory(person.id) : { events: await source.personEvents(person.id), historical_evidence: [] })
  const events: VillagePersonEvent[] | undefined = history?.events
  const links = (history?.historical_evidence ?? []).filter(item => {
    if (item.kind === 'life_place' && item.start_year) return year >= item.start_year && year <= (item.end_year ?? item.start_year)
    return (!item.start_year || year >= item.start_year) && (!item.end_year || year <= item.end_year)
  })
  const birth = formatHistoricalDate(person.birth_date_detail ?? person.birth_estimate?.detail)
  const birthSource = !person.birth_date_detail ? person.birth_estimate?.sources[0]?.record_id : undefined
  const death = formatHistoricalDate(person.death_date_detail ?? { anchor: person.death_before, qualifier: 'before' })
  const dated = !!(birth || death)
  const ageEstimated = person.birth_estimated || person.birth_estimate ||
    (person.birth_date_detail?.qualifier && person.birth_date_detail.qualifier !== 'on')
  const groups = useMemo(() => {
    const map = new Map<RelationKind, { id: string; name: string }[]>()
    for (const r of person.relations) {
      if (!map.has(r.kind)) map.set(r.kind, [])
      map.get(r.kind)!.push(r)
    }
    return [...map.entries()]
  }, [person])
  return (
    <PanelShell eyebrow={person.visitor ? 'Visitante' : person.priest ? 'Padre ou escriba' : 'Morador'} title={person.name} onClose={onClose}
      subtitle={dated ? undefined : <>{lifeRange(person.birth_year, person.death_year, person.end_year, person.end_estimated)}
        {person.birth_estimated && ' (nascimento estimado)'}
        {!person.death_year && person.end_estimated && ' (óbito presumido)'}</>}>
      {person.helped && <span className="badge success">Você ajudou a revelar esta pessoa</span>}
      {person.verified && <span className="badge success">Assento validado</span>}
      <dl className="village-facts">
        {person.visitor && <><dt>Residência</dt><dd>{person.residence_name ?? 'Local não identificado'}</dd></>}
        <dt>Em {year}</dt>
        <dd>{figure ? person.priest ? 'Padre ou escriba · adulto' : person.birth_year && year - person.birth_year < 3 ? 'Bebê' : `${FIGURE_LABELS[figure]}${person.birth_year ? `, ${ageEstimated ? '~' : ''}${year - person.birth_year} anos` : ''}` : 'fora da vida documentada'}</dd>
        {dated && <>
          <dt>Nascimento</dt><dd>{birth || (person.birth_estimated && person.birth_year ? `Por volta de ${person.birth_year}` : person.birth_year) || '—'}
            {birthSource && <small> · Pela idade registrada
              {canOpenRecords && <> · <Link to={`/qualidade?registro=${birthSource}`}>Qualidade da fonte</Link></>}
            </small>}
          </dd>
          <dt>Óbito</dt><dd>{death || person.death_year || (person.end_year && person.end_estimated ? `Por volta de ${person.end_year}` : '—')}</dd>
        </>}
        <dt>Sexo</dt><dd>{person.sex === 'F' ? 'Feminino' : person.sex === 'M' ? 'Masculino' : 'Não informado'}{person.sex_from_role ? ' (pelo papel no assento)' : ''}</dd>
        <dt>Assentos</dt><dd>{person.appearances}</dd>
      </dl>
      <button type="button" className="secondary-button small" onClick={onCenter}><LocateFixed size={15} /> Centrar na vila</button>
      {canOpenRecords && <Link className="secondary-button small" to={`/pessoas/${person.id}`}>Abrir perfil</Link>}
      {groups.length > 0 && <section>
        <h3>Família e laços</h3>
        <ul className="village-kv-list">
          {groups.map(([kind, list]) => <li key={kind}>
            <span>{RELATION_LABELS[kind]}</span>
            <div>{list.map(r => <PersonButton key={r.id} id={r.id} name={r.name} onPerson={onPerson} />)}</div>
          </li>)}
        </ul>
      </section>}
      {!!links.length && <section>
        <h3>Relações com evidência validada</h3>
        <ul className="village-kv-list">{links.map(item => {
          const outgoing = item.person_id === person.id
          const related = outgoing ? item.related_person_id : item.person_id
          const name = outgoing ? item.related_person_name : item.subject_name
          return <li key={item.id}>
            <span>{historicalLinkLabel(item, person.id)}{historicalPeriod(item) && ` · ${historicalPeriod(item)}`}</span>
            <div>{related && name && <PersonButton id={related} name={name} onPerson={onPerson} />}
              {item.place_name && (canOpenRecords && item.place_id ? <Link to={`/places?freguesia=${item.place_id}`}>{item.place_name}</Link> : item.place_name)}
              {item.record_id && canOpenRecords && <Link to={`/contextualizar/${item.record_id}`}>Ver fonte</Link>}
            </div>
          </li>
        })}</ul>
      </section>}
      <section>
        <h3>Assentos</h3>
        <Loading loading={loading} error={error} />
        {events && (events.length === 0 ? <p className="village-muted">Sem aparições registradas.</p>
          : <ol className="village-year-list">
            {events.map((event, index) => <li key={`${event.record_id}-${index}`}>
              <strong>{event.year ?? '—'}</strong>
              <span>{[event.label, formatHistoricalDate(event.date_detail), event.place].filter(Boolean).join(' · ')}</span>
              {event.record_id && ((event.verified && canContextualizeResidence) || canOpenRecords) &&
                <Link to={`/contextualizar/${event.record_id}`}>Contextualizar</Link>}
            </li>)}
          </ol>)}
      </section>
    </PanelShell>
  )
}

// ----------------------------------------------------------------- Casa

export function HousePanel({ houseId, year, locked, source, onClose, onPerson }: {
  houseId: string; year: number; locked: boolean; source: VillageSource; onClose(): void; onPerson(id: string, name: string): void
}) {
  const { data, loading, error } = useLoad<HouseInfo>(`${houseId}:${year}`, () => source.house(houseId, year))
  return (
    <PanelShell eyebrow="Casa" title={data?.family ?? (locked ? 'Casa por desbloquear' : 'Casa')} onClose={onClose}
      subtitle={data ? `${data.members.length} morador(es)${data.locked_members ? ` · ${data.locked_members} por desbloquear` : ''}` : undefined}>
      <Loading loading={loading} error={error} />
      {data && data.members.length === 0 && data.locked_members === 0 && <p>Casa sem moradores neste ano.</p>}
      {data && data.members.length === 0 && data.locked_members > 0 && <div className="alert info">
        <div>
          <strong>Família ainda por desbloquear</strong>
          <p>Esta família já está no acervo. Confirme mais linhas para que os moradores venham viver nesta casa.</p>
          <Link className="primary-button small" to="/line-review">Corrigir mais registros</Link>
        </div>
      </div>}
      {data && data.members.length > 0 && <section>
        <h3>Moradores</h3>
        <ul className="village-people-list">
          {data.members.map(m => <li key={m.id}>
            <PersonButton id={m.id} name={m.name} onPerson={onPerson} />
            <span>{lifeRange(m.birth_year, m.death_year, m.end_year, m.end_estimated)}</span>
          </li>)}
        </ul>
      </section>}
      {data && <section>
        <h3>Familiares</h3>
        {data.relatives.length === 0 ? <p className="village-muted">Nenhum familiar ligado nos assentos até agora.</p>
          : <ul className="village-people-list">
            {data.relatives.map(r => <li key={r.id}>
              <div>
                {r.lives_here ? <PersonButton id={r.id} name={r.name} onPerson={onPerson} /> : <span>{r.name}</span>}
                <small>{r.links.join(' · ')}{r.lives_here ? '' : r.residence_known ? ' · mora noutra vila' : ' · residência sem registro para este ano'}</small>
              </div>
              <span>{lifeRange(r.birth_year, r.death_year, r.end_year, r.end_estimated)}</span>
            </li>)}
          </ul>}
      </section>}
    </PanelShell>
  )
}

// ---------------------------------------------------------------- Igreja

const EVENT_FILTERS = [
  { key: 'all', label: 'Todos' }, { key: 'baptism', label: 'Batismos' },
  { key: 'marriage', label: 'Casamentos' }, { key: 'death', label: 'Óbitos' },
] as const

export function ChurchPanel({ source, cacheKey, onClose, onWatch, onPerson }: {
  source: VillageSource; cacheKey: string; onClose(): void; onWatch(event: ParishEvent): void; onPerson(id: string, name: string): void
}) {
  const { data, loading, error } = useLoad<ParishInfo>(`church:${cacheKey}`, () => source.parish())
  const [kind, setKind] = useState<(typeof EVENT_FILTERS)[number]['key']>('all')
  const events = (data?.events ?? []).filter(e => kind === 'all' || e.type === kind)
  const byYear = useMemo(() => {
    const map = new Map<string, ParishEvent[]>()
    for (const e of events) {
      const key = e.year ? String(e.year) : 'Ano desconhecido'
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(e)
    }
    return [...map.entries()]
  }, [events])
  const parish = data?.orago ? `Paróquia de ${data.orago}` : 'Igreja paroquial'
  return (
    <PanelShell eyebrow="Igreja" title={parish} onClose={onClose}
      subtitle={data ? `Freguesia de ${data.freguesia.name ?? '—'}` : undefined}>
      <Loading loading={loading} error={error} />
      {data && <>
        {data.orago_source === 'assento' && <p className="village-muted">Orago conforme escrito nos assentos (ainda não está no cadastro de lugares).</p>}
        {!data.orago && <p className="village-muted">O orago desta paróquia ainda não foi registrado.</p>}
        <div className="segmented village-segmented" role="group" aria-label="Tipo de evento">
          {EVENT_FILTERS.map(f => <button key={f.key} type="button" aria-pressed={kind === f.key} onClick={() => setKind(f.key)}>
            {f.label}{f.key !== 'all' ? ` (${data.counts[f.key]})` : ''}
          </button>)}
        </div>
        {events.length === 0 ? <p className="village-muted">Nenhum evento deste tipo registrado nos livros da paróquia.</p>
          : <div className="village-events">
            {byYear.map(([year, list]) => {
              const transcribed = list.filter(e => e.people.length > 0)
              const pending = list.length - transcribed.length
              return <section key={year}>
                <h3>{year}</h3>
                <ul>
                  {transcribed.map(event => <li key={event.record_id}>
                    <div>
                      <span>{event.label}</span>
                      <small>{formatVillageDate(event.date, event.date_detail)}</small>
                      {event.people.length > 1 && <small>
                        {event.people.filter(p => !['referred', 'spouse_a', 'spouse_b'].includes(p.role ?? '')).map((p, i) =>
                          <span key={i}>{i > 0 && ', '}<PersonButton id={p.person_id} name={p.name} onPerson={onPerson} /></span>)}
                      </small>}
                    </div>
                    <div className="village-event-actions">
                      {event.verified && <span className="badge success">validado</span>}
                      {event.year && <button type="button" className="secondary-button small" onClick={() => onWatch(event)}><Eye size={14} /> Ver acontecer</button>}
                    </div>
                  </li>)}
                  {pending > 0 && <li className="village-events-pending">
                    <span>{pending} assento(s) registrado(s), ainda por transcrever</span>
                  </li>}
                </ul>
              </section>
            })}
          </div>}
      </>}
    </PanelShell>
  )
}

// ------------------------------------------------------------- Cemitério

export function CemeteryPanel({ source, cacheKey, year, onClose, onPerson }: {
  source: VillageSource; cacheKey: string; year: number; onClose(): void; onPerson(id: string, name: string): void
}) {
  const { data, loading, error } = useLoad<CemeteryInfo>(`cemetery:${cacheKey}`, () => source.cemetery())
  const buried = (data?.buried ?? []).filter(b => b.death_year === null || b.death_year <= year)
  const later = (data?.buried.length ?? 0) - buried.length
  return (
    <PanelShell eyebrow="Cemitério" title={data?.title ?? 'Cemitério'} onClose={onClose}
      subtitle={data ? `${buried.length} sepultado(s) até ${year}${later ? ` · ${later} depois deste ano` : ''}` : undefined}>
      <Loading loading={loading} error={error} />
      {data && (buried.length === 0 ? <p className="village-muted">Ninguém sepultado até {year} nos registros desta paróquia.</p>
        : <ul className="village-people-list">
          {buried.map((b, i) => <li key={b.person_id ?? b.record_id ?? i}>
            <div>
              <PersonButton id={b.person_id} name={b.name} onPerson={onPerson} />
              <small>{b.source}{b.burial_place ? ` · ${b.burial_place}` : ''}</small>
            </div>
            <span><DeathIcon size={14} aria-label="Óbito" /> {b.death_year ?? 'Falecido(a)'}</span>
          </li>)}
        </ul>)}
    </PanelShell>
  )
}
