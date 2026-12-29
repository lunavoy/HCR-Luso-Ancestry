import { useEffect, useRef, useState } from 'react'
import { ChevronRight, UserRound, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAccount } from '../auth/AccountAccess'
import { genealogyLinkLabel, type GenealogyBranch, type GenealogyLink, type GenealogyPerson } from '../../services/genealogyService'
import { personProfiles } from '../../services/dataService'
import type { PersonProfile } from '../../types/domain'
import { formatHistoricalDate } from '../../utils/historicalDate'
import { compactYear, formatLifeYears } from '../../utils/lifeYears'
import { visiblePersonName } from '../../utils/personNames'

type Member = GenealogyPerson & { role?: string | null; sources?: string[]; note?: string; current?: boolean; prefix?: string; marriage_date?: string | null }
type Group = { label: string; members: Member[]; empty?: string; showCount?: boolean; nested?: boolean }
type RelationshipDetails = { title: string; groups: Group[] }

const sexFromRole = (role?: string | null) => ['mother', 'Mãe', 'Madrinha', 'Afilhada'].includes(role ?? '') ? 'feminino'
  : ['father', 'Pai', 'Padrinho', 'Afilhado'].includes(role ?? '') ? 'masculino' : undefined
const memberSex = (person: Member) => person.sex ?? sexFromRole(person.role)
const socialRole = (role: string, person: GenealogyPerson) => role === 'Afilhado ou afilhada'
  ? person.sex === 'masculino' ? 'Afilhado' : person.sex === 'feminino' ? 'Afilhada' : role
  : role
const parentLabel = (role?: string | null) => role === 'mother' ? 'Mãe' : role === 'father' ? 'Pai' : 'Progenitor'
const sourceIds = (link: GenealogyLink) => link.sources?.map(source => source.record_id) ?? []

function mergeMembers(people: Member[]) {
  const merged = new Map<string, Member>()
  for (const person of people) {
    const previous = merged.get(person.id)
    const values = Object.fromEntries(Object.entries(person).filter(([, value]) => value != null && value !== ''))
    merged.set(person.id, { ...previous, ...values, id: person.id,
      sources: [...new Set([...(previous?.sources ?? []), ...(person.sources ?? [])])] })
  }
  return [...merged.values()]
}

function birthOrder(person: Member) {
  const detail = person.birth_date_detail ?? person.birth_estimate?.detail
  if (detail?.qualifier && !['on', 'about', 'calculated'].includes(detail.qualifier)) return null
  return detail?.anchor ?? person.birth_date ?? null
}

function orderedChildren(people: Member[]) {
  return [...people].sort((a, b) => (birthOrder(a) ?? '9999-99-99').localeCompare(birthOrder(b) ?? '9999-99-99')
    || (a.name ?? '').localeCompare(b.name ?? '', 'pt') || a.id.localeCompare(b.id))
    .map((person, index) => ({ ...person, prefix: people.length === 1 || birthOrder(person) ? String(index + 1) : undefined }))
}

function inferredDate(value: string | null) {
  return value ? `Data inferida · ${value.replace(/^Calculado: /, '')}` : null
}

function memberBirth(person: GenealogyPerson) {
  return formatHistoricalDate(person.birth_date_detail, person.birth_date) ?? inferredDate(formatHistoricalDate(person.birth_estimate?.detail))
}

function memberDeath(person: GenealogyPerson) {
  return formatHistoricalDate(person.death_date_detail, person.death_date)
    ?? (person.death_before ? formatHistoricalDate({ anchor: person.death_before, qualifier: 'before' }) : null)
    ?? inferredDate(formatHistoricalDate(person.death_estimate?.detail))
}

function MemberDates({ person }: { person: Member }) {
  const birth = memberBirth(person)
  const death = memberDeath(person)
  const birthYear = compactYear(person.birth_date_detail, person.birth_date) ?? compactYear(person.birth_estimate?.detail)
  const deathYear = compactYear(person.death_date_detail, person.death_date) ?? compactYear(null, person.death_before) ?? compactYear(person.death_estimate?.detail)
  const birthNote = !person.birth_date && !person.birth_date_detail && person.birth_estimate
    ? person.birth_estimate.basis === 'childbirth' ? 'Limite pelo nascimento de filhos ou netos'
      : person.birth_estimate.basis === 'minimum_age' ? 'Limite pela idade mínima no assento' : 'Estimativa pela idade documentada' : undefined
  const deathNote = !person.death_date && !person.death_date_detail && !person.death_before && person.death_estimate
    ? `Estimativa pela idade presumida de ${person.death_estimate.assumed_age} anos` : undefined
  const birthLabel = [ `Nascimento: ${birth || 'Desconhecido'}`, birthNote ].filter(Boolean).join(' · ')
  const deathLabel = [ `Óbito: ${death || 'Desconhecido'}`, deathNote ].filter(Boolean).join(' · ')
  return <span className="person-member-dates" title={`${birthLabel}\n${deathLabel}`} aria-label={`${birthLabel}. ${deathLabel}`}>
    {formatLifeYears(birthYear, deathYear, person.deceased !== false)}
  </span>
}

function MemberCard({ person, nameOf }: { person: Member; nameOf: (person: Member) => string }) {
  return <span className="person-member" data-sex={memberSex(person)} data-current={person.current ? 'true' : undefined}>
    <UserRound className="person-member-icon" size={17} aria-hidden="true" />
    <span className="person-member-content">
      <strong>{person.prefix && `${person.prefix} • `}{nameOf(person)}</strong>
      {person.note && <small>{person.note}</small>}
      <MemberDates person={person} />
    </span>
  </span>
}

function RelativeDetails({ person, nameOf }: { person: Member; nameOf: (person: Member) => string }) {
  const [profile, setProfile] = useState<PersonProfile>()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open || profile) return
    let active = true
    personProfiles.load(person.id).then(result => { if (active) setProfile(result) })
      .catch((reason: Error) => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [open, person.id, profile])
  return <details className="person-relative-details" onToggle={event => { setOpen(event.currentTarget.open); setError('') }}>
    <summary>Mais informações familiares</summary>
    {error ? <p role="alert">{error}</p> : !profile ? <p role="status">Carregando informações.</p> : <dl>
      <div><dt>Nascimento</dt><dd>{memberBirth(profile) || 'Data desconhecida'}{profile.birth_location?.label || profile.birth_place ? ` • ${profile.birth_location?.label || profile.birth_place}` : ''}</dd></div>
      <div><dt>Óbito</dt><dd>{memberDeath(profile) || 'Data desconhecida'}{profile.death_location?.label || profile.death_place ? ` • ${profile.death_location?.label || profile.death_place}` : ''}</dd></div>
      {([{ label: 'Pais', people: profile.family.parents }, { label: 'Avós', people: profile.family.grandparents },
        { label: 'Irmãos', people: profile.family.siblings }, { label: 'Cônjuges', people: profile.family.partners },
        { label: profile.personal_facts?.some(fact => fact.field === 'person_left_children' && fact.value === 'Sim') && !profile.family.children.length
          ? 'Teve filhos' : `Filhos (${profile.family.children.length})`, people: profile.family.children }]).map(group => <div key={group.label}>
        <dt>{group.label}</dt><dd>{group.people.length ? group.people.map(nameOf).join(' • ') : 'Sem registros'}</dd>
      </div>)}
    </dl>}
  </details>
}

function FamilyDialog({ details, nameOf, onClose }: {
  details: RelationshipDetails; nameOf: (person: Member) => string; onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { element?.close() }
  }, [])
  return <dialog ref={dialog} className="person-family-dialog" aria-labelledby="person-family-dialog-title"
    onCancel={event => { event.preventDefault(); onClose() }} onClick={event => {
      if (event.target === event.currentTarget) {
        const rect = event.currentTarget.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose()
      }
    }}>
    <header><h2 id="person-family-dialog-title">{details.title}</h2>
      <button type="button" className="icon-button" aria-label="Fechar detalhes" onClick={onClose}><X size={20} /></button></header>
    <div className="person-family-dialog-body">
      {details.groups.map(group => <section key={group.label}>
        <h3>{group.label} <span>({group.label === 'Irmãos' ? group.members.filter(person => !person.current).length : group.members.length})</span></h3>
        {group.members.length ? <ul>{group.members.map(person => <li key={person.id}>
          <MemberCard person={person} nameOf={nameOf} />
          {person.role && !person.prefix && <small className="person-family-detail-role">{person.role}</small>}
          {!!person.sources?.length && <div className="person-family-sources"><span>Fontes:</span>{person.sources.map((id, index) => <Link key={id} to={`/contextualizar/${id}`} onClick={onClose}>Assento {index + 1}</Link>)}</div>}
          {!person.current && <RelativeDetails person={person} nameOf={nameOf} />}
          {!person.current && <Link className="person-family-profile-link" to={`/pessoas/${person.id}`} onClick={onClose}>Ver perfil completo <ChevronRight size={15} /></Link>}
        </li>)}</ul> : <p>{group.empty ?? 'Sem registros'}</p>}
      </section>)}
      {details.groups.some(group => group.members.some(person => person.prefix === '—')) && <p className="person-family-order-note">Pessoas sem data de nascimento comparável aparecem ao final, sem posição de nascimento definida.</p>}
    </div>
  </dialog>
}

export function ProfileFamily({ profile, data }: { profile: PersonProfile; data?: GenealogyBranch }) {
  const { nameDisplay } = useAccount()
  const [details, setDetails] = useState<RelationshipDetails>()
  const nameOf = (person: Member) => visiblePersonName(person, nameDisplay)
  const legacy = (group: keyof PersonProfile['family']): Member[] => profile.family[group].map(person => ({
    ...person, role: person.relationship_role, sources: person.record_ids,
  }))
  const fromLink = (link: GenealogyLink): Member => ({ ...link.person, role: link.role, sources: sourceIds(link) })
  const parents = mergeMembers([...legacy('parents'), ...(data?.parent_sets.flatMap(set => set.parents.map(fromLink)) ?? [])])
    .sort((a, b) => (a.role === 'mother' ? 0 : a.role === 'father' ? 1 : 2) - (b.role === 'mother' ? 0 : b.role === 'father' ? 1 : 2))
    .map(person => ({ ...person, prefix: parentLabel(person.role) }))
  const children = orderedChildren(mergeMembers([...legacy('children'), ...(data?.children.map(link => ({ ...link.person, sources: sourceIds(link) })) ?? [])]))
  const documentedPartners = mergeMembers([...legacy('partners'), ...(data?.partners.map(link => ({
    ...link.person, sources: sourceIds(link), marriage_date: link.start_date,
    death_before: link.type === 'former_spouse' ? link.end_date ?? link.person.death_before : link.person.death_before,
  })) ?? [])])
  const coParents = data?.co_parents?.filter(link => !documentedPartners.some(person => person.id === link.person.id))
    .map(link => ({ ...link.person, note: 'Filhos em comum', sources: sourceIds(link) })) ?? []
  const partners = mergeMembers([...documentedPartners, ...coParents])
    .sort((a, b) => (a.marriage_date ?? a.death_before ?? '9999').localeCompare(b.marriage_date ?? b.death_before ?? '9999') ||
      Number(!!b.death_before) - Number(!!a.death_before) || a.id.localeCompare(b.id))
  const groupedChildren = new Set<string>()
  const unions: Group[] = partners.flatMap((partner, index) => {
    const ids = data?.children_by_partner?.[partner.id] ?? []
    const shared = children.filter(child => ids.includes(child.id) &&
      partners.filter(person => data?.children_by_partner?.[person.id]?.includes(child.id)).length === 1)
    shared.forEach(child => groupedChildren.add(child.id))
    return [{ label: `Cônjuge ${index + 1}`, members: [partner] },
      ...(shared.length ? [{ label: `Filhos de ${nameOf(partner)}`, members: shared, nested: true }] : [])]
  })
  const ungroupedChildren = children.filter(person => !groupedChildren.has(person.id))
  const focus: Member = { ...profile, current: true }
  const knownSiblings = mergeMembers([...legacy('siblings'), ...(data?.siblings?.map(fromLink) ?? [])]).filter(person => person.id !== profile.id)
  const siblings = orderedChildren(knownSiblings.length || parents.length ? [...knownSiblings, focus] : [])
  const sections: RelationshipDetails[] = [
    { title: 'Cônjuges e filhos', groups: [...unions, { label: 'Filhos sem união identificada', members: ungroupedChildren }] },
    { title: 'Pais e irmãos', groups: [{ label: 'Pais', members: parents }, { label: siblings.length === 1 ? 'Filho(a) único(a) conhecido(a)' : 'Irmãos', members: siblings, empty: 'Sem registros de irmãos', showCount: siblings.length !== 1 }] },
  ]
  const social = [...new Map((data?.social ?? []).filter(link => !link.type.startsWith('witness'))
    .map(link => [`${link.person.id}:${link.label}:${link.focus_label}`, link])).values()]
  return <>
    <div className="person-family-grid">
      {sections.map(section => <button type="button" className="person-family-column person-relationship-card" key={section.title} onClick={() => setDetails(section)} aria-haspopup="dialog">
        <span className="person-family-heading">{section.title}<ChevronRight size={16} aria-hidden="true" /></span>
        {section.groups.map(group => group.members.length > 0 &&
          <span className={`person-family-group${group.nested ? ' person-family-group--children' : ''}`} aria-label={group.label} key={group.label}>
            {group.members.map(person => <MemberCard key={person.id} person={person} nameOf={nameOf} />)}
          </span>)}
      </button>)}
    </div>
    {social.length > 0 && <section className="person-social"><h3>Outros relacionamentos</h3>
      {social.map(link => {
        const focusRole = socialRole(link.focus_label || 'Pessoa vinculada', focus)
        const otherRole = socialRole(link.label || genealogyLinkLabel(link.type), link.person)
        const members: Member[] = [
          { ...focus, role: focusRole, sources: sourceIds(link) },
          { ...link.person, role: otherRole, sources: sourceIds(link) },
        ]
        return <button className="person-social-pair person-relationship-card" type="button" key={link.relationship_id} aria-haspopup="dialog"
          onClick={() => setDetails({ title: ['godfather', 'godmother', 'godchild'].includes(link.type) ? 'Apadrinhamento' : 'Detalhes do relacionamento', groups: [{ label: 'Pessoas vinculadas', members }] })}>
          {members.map((person, index) => <span className="person-social-member" key={person.id} data-sex={memberSex(person)}>
            {index === 1 && <span className="person-social-connection" aria-hidden="true">↔</span>}
            <UserRound className="person-member-icon" size={22} aria-hidden="true" />
            <strong>{nameOf(person)}</strong><small>{person.role}</small>
          </span>)}
        </button>
      })}
    </section>}
    {details && <FamilyDialog details={details} nameOf={nameOf} onClose={() => setDetails(undefined)} />}
  </>
}
