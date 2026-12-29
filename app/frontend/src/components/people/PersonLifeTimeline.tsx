import { useId, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useAccountAccess } from "../auth/AccountAccess"
import { TriangleAlert, BookOpen, BriefcaseBusiness, CalendarDays, Droplet, Clock, Heart, House, MapPin, Star, Tag, Plus, ChevronLeft, ChevronRight } from 'lucide-react'
import { DeathIcon } from '../ui/DeathIcon'
import type { PersonLifeEvent, PersonProfile } from '../../types/domain'
import { formatHistoricalDate, type HistoricalDate } from '../../utils/historicalDate'
import { PersonLifeMap } from './PersonLifeMap'
import '../../styles/person-life-timeline.css'

const eventIcons = { birth: Star, baptism: Droplet, marriage: Heart, death: DeathIcon, burial: DeathIcon,
  occupation: BriefcaseBusiness, residence: House, mention: BookOpen }

function eventAge(birth: HistoricalDate | undefined, event: PersonLifeEvent, minimum = false): string | null {
  if (event.pending) return null
  const end = event.date_detail ?? (event.date ? { anchor: event.date, precision: 'day', qualifier: 'on' } : null)
  if (!birth?.anchor || !end?.anchor) return null
  if (![birth.qualifier, end.qualifier].every(value => !value || ['on', 'about', 'calculated'].includes(value))) return null
  const [by, bm, bd] = birth.anchor.split('-').map(Number)
  const [ey, em, ed] = end.anchor.split('-').map(Number)
  const exact = birth.precision === 'day' && end.precision === 'day' &&
    birth.qualifier !== 'calculated' && birth.qualifier !== 'about' && end.qualifier !== 'calculated' && end.qualifier !== 'about'
  const amount = (n: number, singular: string, plural: string) => `${n} ${n === 1 ? singular : plural}`
  if (!exact) return ey > by ? `${minimum ? 'Pelo menos' : 'Cerca de'} ${amount(ey - by, 'ano', 'anos')}` : null
  const days = (Date.parse(`${end.anchor}T00:00:00Z`) - Date.parse(`${birth.anchor}T00:00:00Z`)) / 86_400_000
  if (!Number.isFinite(days) || days < 0) return null
  const lastDay = new Date(Date.UTC(ey, em, 0)).getUTCDate()
  const months = (ey - by) * 12 + em - bm - Number(ed < Math.min(bd, lastDay))
  if (months >= 12) return amount(Math.floor(months / 12), 'ano', 'anos')
  if (months >= 1) return amount(months, 'mês', 'meses')
  return amount(days, 'dia', 'dias')
}

function timeKey(event: PersonLifeEvent) {
  return event.date_detail?.anchor ?? event.date ?? String(event.year ?? 9999).padStart(4, '0')
}

function PendingIcon({event}: {event: PersonLifeEvent}) {
  if (!event.pending) return null
  const message = event.pending === 'segmentation'
    ? 'Fonte apenas importada. Falta segmentar, lapidar, contextualizar e vincular o registro à pessoa. Os dados são da árvore.'
    : 'Fonte importada. A vinculação do registro à pessoa ainda não foi confirmada. Confira a lapidação e a contextualização.'
  return <span className="pending-source" tabIndex={0} role="img" aria-label={message} title={message}>
    <TriangleAlert size={15} aria-hidden="true" />
  </span>
}

function PageLinks({event}: {event:PersonLifeEvent}) {
  const {source} = event
  const title = source.record_label || source.book_title || 'Ver registro'
  if (!source.pages.length) return source.record_id
    ? <Link className="person-life-source" to={'/contextualizar/'+source.record_id}>{title}</Link> : null
  return <>{source.pages.map((page,index) => <Link key={page.id} className="person-life-source"
    to={'/viewer/'+page.id} title={title+' · Abrir manuscrito'}>
    {!index && <BookOpen size={14} aria-hidden="true" />}
    {!index && (event.evidence === 'indirect' ? 'Ver menção' : title)}
    {page.page_number != null ? ((index ? '' : ' · ')+'p. '+page.page_number) : 'Ver imagem'}
  </Link>)}</>
}

function EventEntry({ event, age, active, onSelect, order }: {
  order: number; event: PersonLifeEvent; age: string | null; active: boolean; onSelect(): void
}) {
  const Icon = eventIcons[event.kind]
  const date = formatHistoricalDate(event.date_detail, event.date) ?? event.date_as_written ?? event.year
  const place = event.place || event.location?.label
  return <li className="person-life-entry">
    <span className="person-life-entry-icon" data-kind={event.kind} aria-label={`${order}. ${event.label}`}>
      <Icon size={15} aria-hidden="true" /><small>{order}</small>
    </span>
    <div>
      <h3><button className="person-life-event-title" type="button" aria-pressed={active} onClick={onSelect}>{event.label}</button>
        <PendingIcon event={event} />
        {age && <span className="person-life-entry-age">{age}</span>}</h3>
      {(date || place) && <div className="person-life-entry-meta">
        {date && <span><CalendarDays size={14} aria-hidden="true" />{date}</span>}
        {place && (event.location
          ? <button type="button" className="person-life-event-place" onClick={onSelect} aria-label={`Local de ${event.label} no mapa: ${place}`}><MapPin size={14} aria-hidden="true" />{place}</button>
          : <span><MapPin size={14} aria-hidden="true" />{place}</span>)}
      </div>}
      {event.kind === 'residence' ? <p>Residência informada no evento</p> : event.description && <p>{event.description}</p>}
      {event.occupation_description && <details><summary>Sobre a profissão</summary>{event.occupation_description}</details>}
      <PageLinks event={event} />
      {event.source.record_id && <Link className="person-life-source person-life-source-action" to={`/contextualizar/${event.source.record_id}`} title="Abrir a ficha do registro em Contextualizar" aria-label="Abrir a ficha do registro em Contextualizar">
        <Tag size={14} aria-hidden="true" />
      </Link>}
    </div>
  </li>
}

export function PersonLifeTimeline({ profile, activeEvent, onEvent }: {
  profile: PersonProfile; activeEvent?: PersonLifeEvent; onEvent(event?: PersonLifeEvent): void
}) {
  const {canImport} = useAccountAccess()
  const headingId = useId()
  const events = useMemo(() => (profile.timeline ?? []).filter(event => event.kind !== 'occupation' && event.kind !== 'residence').map(event => event.kind === 'birth' ? {
    ...event,
    location: event.location ?? profile.birth_location ?? null,
    place: event.place ?? profile.birth_location?.label ?? profile.birth_place ?? null,
  } : event).sort((a, b) => timeKey(a).localeCompare(timeKey(b))), [profile.timeline, profile.birth_location, profile.birth_place])
  const birth = profile.birth_date_detail ?? events.find(event => event.kind === 'birth' && !event.pending && event.date_detail)?.date_detail ??
    (profile.birth_date ? { anchor: profile.birth_date, precision: 'day', qualifier: 'on' } as const : profile.birth_estimate?.detail)
  const minimumAge = birth === profile.birth_estimate?.detail &&
    (profile.birth_estimate?.basis === 'childbirth' || profile.birth_estimate?.basis === 'minimum_age')
  const index = events.findIndex(e => e.id === activeEvent?.id)
  const select = (event: PersonLifeEvent) => onEvent(event.id === activeEvent?.id ? undefined : event)
  return <section className="person-life-timeline" aria-labelledby={headingId}>
    <header className="life-heading">
      <h2 id={headingId}><Clock size={21} aria-hidden="true" />Eventos</h2>
      {canImport && profile.can_attach_sources && <Link className="life-add" aria-label="Anexar fonte"
        to={`/import-url?person=${profile.id}${profile.deceased ? '' : '&event=birth'}`}>
        <Plus size={19} aria-hidden="true" /><span>Anexar fonte</span>
      </Link>}
    </header>
    {events.length ? <>
      <PersonLifeMap events={events} active={index} onSelect={select} />
      <nav className="life-navigation" aria-label="Navegar pelos eventos">
        <button aria-label="Evento anterior" disabled={index === 0} onClick={() => onEvent(events[index < 0 ? events.length-1 : index-1])}><ChevronLeft size={17}/></button>
        <button disabled={index < 0} onClick={() => onEvent()}>{index < 0 ? 'Todos os locais' : 'Ver todos os locais'}</button>
        <button aria-label="Próximo evento" disabled={index === events.length-1} onClick={() => onEvent(events[index+1])}><ChevronRight size={17}/></button>
      </nav>
      <ol className="person-life-entries" aria-label="Eventos em ordem cronológica">
        {events.map((event,i) => <EventEntry event={event} age={eventAge(birth, event, minimumAge)} key={event.id}
          order={i+1} active={index === i} onSelect={() => select(event)} />)}
      </ol>
    </> : <p className="person-life-empty">Nenhum evento com fonte anexada.</p>}
  </section>
}
