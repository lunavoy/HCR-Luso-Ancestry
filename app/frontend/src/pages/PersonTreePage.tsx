import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useNavigate } from 'react-router-dom'
import { GitCompareArrows, UserRound, X } from 'lucide-react'
import { useOptionalAccount } from '../components/auth/AccountAccess'
import { useSession } from '../components/auth/AuthProvider'
import { loadPersonal, mergeBranch, privateCode, type PersonalData } from '../services/personalLinks'
import { GenealogyCanvas } from '../components/people/GenealogyCanvas'
import { GenealogyCompare, LinkRelativeForm } from '../components/people/GenealogyTools'
import { useNotifications } from '../components/ui/Notifications'
import { genealogyService, type GenealogyBranch, type GenealogyPerson } from '../services/genealogyService'
import { isSpouseLink, layoutFamilyMap, treePartners, type GenealogyNode, type BranchDirection } from '../utils/genealogyTreeLayout'
import { visiblePersonName } from '../utils/personNames'
import '../styles/person-tree.css'

import { personProfiles } from '../services/dataService'
import { formatHistoricalDate } from '../utils/historicalDate'
import { compactYear, formatLifeYears } from '../utils/lifeYears'
import type { PersonProfile } from '../types/domain'

function TreePersonSummary({ person, branch, inferredMarriageSource, nameOf, onClose }: {
  person: GenealogyPerson; branch?: GenealogyBranch; inferredMarriageSource?: string; nameOf: (person: GenealogyPerson) => string; onClose: () => void
}) {
  const [profile, setProfile] = useState<PersonProfile>()
  const account = useOptionalAccount()
  const admin = account?.admin
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    if (!account) return
    personProfiles.load(person.id).then(result => { if (active) setProfile(result) })
      .catch((reason: Error) => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [person.id, account])
  const birth = compactYear(profile?.birth_date_detail ?? person.birth_date_detail, profile?.birth_date ?? person.birth_date)
    ?? compactYear(profile?.birth_estimate?.detail ?? person.birth_estimate?.detail)
  const death = compactYear(profile?.death_date_detail ?? person.death_date_detail, profile?.death_date ?? person.death_date)
  const lifeYears = formatLifeYears(birth, death, (profile?.deceased ?? person.deceased) !== false)
  const merge = (people: GenealogyPerson[]) => [...new Map(people.map(item => [item.id, item])).values()]
  const parents = merge([...(profile?.family.parents ?? []), ...(branch?.parent_sets.flatMap(set => set.parents.map(link => link.person)) ?? [])])
  const children = merge([...(profile?.family.children ?? []), ...(branch?.children.map(link => link.person) ?? [])])
  const arms = profile?.birth_location?.arms_image_url
  const publicId = profile?.public_id ?? person.public_id
  const sources = new Set(profile?.appearances.map(entry => entry.record_id).filter(Boolean)).size
  const baptism = profile?.appearances.find(entry => entry.record_type === 'baptism' && entry.role === 'referred')
  return <aside className="genealogy-person-summary" aria-label="Resumo da pessoa">
    <header><span className={`genealogy-summary-avatar${arms ? ' has-arms' : ''}`} data-sex={profile?.sex ?? person.sex}>
      {arms ? <img src={arms} alt="" /> : <UserRound size={21} aria-hidden="true" />}
    </span><h2>{nameOf(profile ?? person)}</h2><button className="icon-button" type="button" onClick={onClose} aria-label="Fechar resumo"><X size={18} /></button></header>
    {inferredMarriageSource && <p>* Casamento inferido pela fonte documental.{' '}
      <Link to={`/contextualizar/${inferredMarriageSource}`}>Ver assento</Link></p>}
    {lifeYears && <p>{lifeYears}</p>}
    {publicId && <p>ID público · <code>{publicId}</code></p>}
    {account && (error ? <p role="alert">{error}</p> : !profile ? <p role="status">Carregando resumo…</p> : <>
      <dl>{([{ label: 'Pais', people: parents }, { label: 'Filhos', people: children }]).map(group =>
        <div key={group.label}><dt>{group.label}</dt><dd>{group.people.length
          ? group.people.map(item => nameOf(item)).join(' · ') : 'Sem registros'}</dd></div>)}
        {profile.timeline?.filter(event => ['baptism', 'death', 'burial'].includes(event.kind)).map(event =>
          <div key={event.id}><dt>{event.label}</dt><dd>{[formatHistoricalDate(event.date_detail, event.date), event.place].filter(Boolean).join(' · ') || 'Data desconhecida'}</dd></div>)}
        <div><dt>Fontes</dt><dd>{sources}</dd></div>
      </dl>
    </>)}
    <Link className="secondary-button" to={`/pessoas/${publicId || person.id}`}>Visualizar perfil completo</Link>
    <Link className="secondary-button" to={`/pessoas/${publicId || person.id}/arvore`} onClick={onClose}>Visualizar árvore</Link>
    {admin && baptism?.record_id && <p><Link to={`/contextualizar/${baptism.record_id}?campo=legitimacy_status`}>Marcar condição de nascimento</Link></p>}
  </aside>
}

function useGenealogyBranches(personId?: string, lateral = false, data?: PersonalData) {
  const user = useSession()?.user.id
  const context = useRef<Promise<PersonalData> | undefined>(undefined)
  const cache = useRef(new Map<string, GenealogyBranch>())
  const requests = useRef(new Map<string, Promise<void>>())
  const [branches, setBranches] = useState(new Map<string, GenealogyBranch>())
  const [pending, setPending] = useState(new Set<string>())
  const [errors, setErrors] = useState(new Map<string, string>())

  const loadBranch = useCallback(function loadBranch(id: string, reload = false, lateral = false): Promise<void> {
    const existing = requests.current.get(id)
    if (existing) return lateral ? existing.then(() => loadBranch(id, reload, true)) : existing
    if (!reload && cache.current.has(id) && (!lateral || cache.current.get(id)?.siblings != null)) return Promise.resolve()
    setPending(ids => new Set(ids).add(id))
    setErrors(previous => {
      const next = new Map(previous)
      next.delete(id)
      return next
    })
    const original = privateCode(id) ? undefined : genealogyService.branch(id, lateral || cache.current.get(id)?.siblings != null)
    const personal = data ?? (context.current ??= loadPersonal(user || '').catch(error => {
      context.current = undefined
      if (privateCode(id)) throw error
      return {people:[],archives:[],links:[],synced:false}
    }))
    const request = Promise.all([personal, original]).then(([personal, source]) => {
      const branch = mergeBranch(personal, id, source)
      cache.current.set(id, branch)
      setBranches(new Map(cache.current))
    }).catch((reason: Error) => setErrors(previous => new Map(previous).set(id, reason.message)))
      .finally(() => {
        requests.current.delete(id)
        setPending(previous => {
          const next = new Set(previous)
          next.delete(id)
          return next
        })
      })
    requests.current.set(id, request)
    return request
  }, [data, user])

  useEffect(() => {
    if (personId) void loadBranch(personId, false, lateral)
  }, [loadBranch, personId, lateral])

  return { branches, pending, errors, loadBranch }
}

export function PersonTreePage() {
  const { personId } = useParams()
  const navigate = useNavigate()
  const [resolved, setResolved] = useState<string>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    if (personId) personProfiles.load(personId).then(person => {
      if (!active) return
      setResolved(person.id)
      if (person.public_id && person.public_id !== personId) navigate(`/pessoas/${person.public_id}/arvore`, { replace: true })
    }).catch(e => { if (active) setError(String(e)) })
    return () => { active = false }
  }, [personId, navigate])
  return error ? <p role="alert">{error}</p> : resolved ? <PersonTreeWorkspace key={resolved} personId={resolved} /> : <p>Carregando árvore…</p>
}

export function PersonTreeWorkspace({ personId, embedded = false, onRootChange, personal, onLink, actions }: {
  personal?: PersonalData; onLink?: (person: GenealogyPerson) => void; actions?: React.ReactNode
  personId?: string; embedded?: boolean; onRootChange?: (branch: GenealogyBranch) => void
}) {
  const account = useOptionalAccount()
  const admin = account?.admin ?? false
  const nameDisplay = account?.nameDisplay ?? 'historical'
  const { notify } = useNotifications()
  const { branches, pending, errors, loadBranch } = useGenealogyBranches(personId, embedded, personal)
  const [summaryPerson, setSummaryPerson] = useState<GenealogyNode>()
  useEffect(() => setSummaryPerson(undefined), [personId])
  const [openBranches, setOpenBranches] = useState(new Map<string, boolean>())
  const [parentSetChoices, setParentSetChoices] = useState(new Map<string, string>())
  const [compare, setCompare] = useState(false)
  const [relativeFor, setRelativeFor] = useState<GenealogyPerson>()
  const lowerPanel = useRef<HTMLDivElement>(null)
  const root = personId ? branches.get(personId) : undefined
  const [partnerChoice, setPartnerChoice] = useState<string>()
  const partners = useMemo(() => treePartners(root), [root])
  const activePartner = partners.find(partner => partner.person.id === partnerChoice) ?? partners[0]
  const selectedPartnerId = partners.length > 1 ? activePartner?.person.id : undefined
  useEffect(() => { if (root) onRootChange?.(root) }, [root, onRootChange])
  const rootError = personId ? errors.get(personId) : undefined
  const nameOf = useCallback((person: GenealogyPerson) => visiblePersonName(person, nameDisplay), [nameDisplay])
  const expanded = useCallback((key: string, direction: BranchDirection) =>
    openBranches.get(`${direction}:${key}`) ?? ((key === personId && direction !== 'lateral') ||
      (direction === 'ancestors' && key.split('/').length === 3 && key.includes('/ancestors/'))), [openBranches, personId])
  const layout = useMemo(() => root ? layoutFamilyMap(root.person, branches, expanded, parentSetChoices, selectedPartnerId) : undefined,
    [root, branches, expanded, parentSetChoices, selectedPartnerId])
  const failedNode = layout?.nodes.find(node => errors.has(node.person.id))
  const loadingBranch = layout?.nodes.some(node => pending.has(node.person.id))

  useEffect(() => {
    const remaining = new Set(layout?.nodes.map(node => node.person.id) ?? [])
    for (const id of remaining) {
      if (branches.get(id)?.siblings != null || errors.has(id)) remaining.delete(id)
    }
    const available = [...remaining].filter(id => !pending.has(id))
    for (const id of available) {
      void loadBranch(id, false, true)
    }
  }, [layout, branches, errors, pending, loadBranch])

  useEffect(() => {
    if (!relativeFor && !compare) return
    const frame = requestAnimationFrame(() => lowerPanel.current?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [relativeFor, compare])

  function expand(node: GenealogyNode, direction: BranchDirection) {
    const open = expanded(node.key, direction)
    setOpenBranches(previous => new Map(previous).set(`${direction}:${node.key}`, !open))
    if (!open) void loadBranch(node.person.id, false, direction === 'lateral')
  }

  function changeParentSet(key: string, setId: string) {
    setParentSetChoices(previous => new Map(previous).set(key, setId))
  }

  function savedRelationship(ids: string[]) {
    setRelativeFor(undefined)
    notify({ title: 'Vínculo salvo.', tone: 'success' })
    for (const id of ids) void loadBranch(id, true)
  }

  if (!root || !layout) return <section className={embedded ? 'genealogy-embedded-state' : 'genealogy-page'}>
    {!embedded && <h1>Árvore genealógica</h1>}
    {rootError && personId ? <>
      <p role="alert">{rootError}</p><button type="button" className="secondary-button" onClick={() => void loadBranch(personId, true)}>Tentar novamente</button>
    </> : <p role="status">Carregando árvore…</p>}
  </section>

  const content = <>
    <div className="genealogy-workspace">
    <GenealogyCanvas key={personId} embedded={embedded} nodes={layout.nodes} bounds={layout.bounds} branches={branches}
      toolbar={<>{actions}{account && <button type="button" className="secondary-button" aria-expanded={compare}
        onClick={() => { setCompare(value => !value); setRelativeFor(undefined) }}>
        <GitCompareArrows size={16} aria-hidden="true" />Parentesco
      </button>}</>}
      expanded={expanded} parentSetChoices={parentSetChoices} pending={pending} canEdit={!!onLink || (admin && !privateCode(root.person.id) && !root.migration_pending)} nameOf={nameOf}
      nextPartner={selectedPartnerId ? () => {
        const index = partners.findIndex(partner => partner.person.id === selectedPartnerId)
        setPartnerChoice(partners[(index + 1) % partners.length].person.id)
        setSummaryPerson(undefined)
      } : undefined}
      partnerLabel={activePartner ? nameOf(activePartner.person) : undefined}
      expand={expand} changeParentSet={changeParentSet} addRelative={person => { if (onLink) onLink(person); else setRelativeFor(person); setCompare(false) }}
      selectPerson={node => { setSummaryPerson(node); void loadBranch(node.person.id) }}
      />
    {summaryPerson && <TreePersonSummary key={summaryPerson.key} person={summaryPerson.person} branch={branches.get(summaryPerson.person.id)}
      inferredMarriageSource={isSpouseLink(summaryPerson.via) && summaryPerson.via?.status === 'inferred' ? summaryPerson.via.sources?.[0]?.record_id : undefined}
      nameOf={nameOf} onClose={() => setSummaryPerson(undefined)} />}
    {loadingBranch && <p className="genealogy-state" role="status">Carregando ramo…</p>}
    {failedNode && <p role="alert" className="genealogy-state">{errors.get(failedNode.person.id)}{' '}
      <button type="button" className="quiet-button" onClick={() => void loadBranch(failedNode.person.id, true)}>Tentar novamente</button></p>}
    {admin && root.migration_pending && <p className="genealogy-state">A edição de vínculos requer a migração do cadastro genealógico.</p>}
    {(compare || relativeFor) && <div ref={lowerPanel} className="genealogy-overlay">
      <button type="button" className="icon-button" aria-label="Fechar painel" onClick={() => { setCompare(false); setRelativeFor(undefined) }}><X size={18} /></button>
      {compare && <GenealogyCompare key={personId} mainPerson={root.person} nameOf={nameOf} />}
      {relativeFor && admin && <LinkRelativeForm key={relativeFor.id} person={relativeFor} branch={branches.get(relativeFor.id)}
        nameOf={nameOf} onClose={() => setRelativeFor(undefined)} onSaved={savedRelationship} />}
    </div>}
    </div>
  </>
  return embedded ? <div className="genealogy-embedded">{content}</div> : <main className="genealogy-page">{content}</main>
}
