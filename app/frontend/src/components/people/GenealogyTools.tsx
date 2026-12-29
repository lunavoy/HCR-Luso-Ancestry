import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ExternalLink, GitCompareArrows, Search, X } from 'lucide-react'
import {
  genealogyLinkLabel, genealogyService, parentNatureLabels,
  type GenealogyBranch, type GenealogyComparison, type GenealogyMode, type GenealogyPath, type GenealogyPerson, type ParentNature,
} from '../../services/genealogyService'
import { personProfiles, requestApi } from '../../services/dataService'
import { allPeople, loadPersonal, pendingLinks } from '../../services/personalLinks'
import { useSession } from '../auth/AuthProvider'
import type { PersonAppearance } from '../../types/domain'
import { formatHistoricalDate } from '../../utils/historicalDate'
import { compactYear, formatLifeYears } from '../../utils/lifeYears'

type NameOf = (person: GenealogyPerson) => string

function PersonPicker({ label, value, onChange, nameOf, exclude, personal }: {
  personal?: GenealogyPerson[]
  label: string; value?: GenealogyPerson; onChange: (person?: GenealogyPerson) => void; nameOf: NameOf; exclude?: string
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<GenealogyPerson[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (value || query.trim().length < 2) return
    let active = true
    const timer = window.setTimeout(() => {
      setLoading(true)
      void genealogyService.search(query.trim()).then(result => {
        const local = personal?.filter(p => (p.name || '').toLowerCase().includes(query.trim().toLowerCase()) ||
          p.id === query.trim().toUpperCase()) ?? []
        if (active) setResults([...new Map([...local,...result].map(p=>[p.id,p])).values()].filter(person => person.id !== exclude).slice(0, 8))
      }).catch((reason: Error) => {
        if (active) setError(reason.message)
      }).finally(() => {
        if (active) setLoading(false)
      })
    }, 250)
    return () => { active = false; window.clearTimeout(timer) }
  }, [exclude, query, value, personal])

  if (value) return <div className="genealogy-picker">
    <span className="genealogy-field-label">{label}</span>
    <div className="genealogy-chosen"><span>{nameOf(value)}</span><button className="icon-button" type="button" aria-label={`Trocar ${label.toLowerCase()}`} onClick={() => {
      setQuery(''); setResults([]); setError(''); setLoading(false); onChange(undefined)
    }}><X size={15} aria-hidden="true" /></button></div>
  </div>

  return <div className="genealogy-picker">
    <label>
      {label}
      <span className="genealogy-search-field"><Search size={16} aria-hidden="true" /><input type="search" value={query} placeholder="Buscar pessoa pelo nome"
        onChange={event => { setQuery(event.target.value); setError(''); setResults([]); setLoading(event.target.value.trim().length >= 2) }} /></span>
    </label>
    {loading && <p role="status">Buscando…</p>}
    {error && <p role="alert">{error}</p>}
    {!loading && !error && query.trim().length >= 2 && !results.length && <p>Nenhuma pessoa encontrada.</p>}
    {!!results.length && <ul className="genealogy-search-results">{results.map(person => <li key={person.id}>
      <button type="button" className="quiet-button" onClick={() => { setLoading(false); onChange(person) }}>
        <span>{nameOf(person)}</span><small>{formatLifeYears(compactYear(person.birth_date_detail, person.birth_date), compactYear(person.death_date_detail, person.death_date), person.deceased !== false)}</small>
      </button>
    </li>)}</ul>}
  </div>
}

const modes: Record<GenealogyMode, string> = { genealogical: 'Genealógico', biological: 'Biológico confirmado', adoptive: 'Com adoção' }

function PathView({ path, people, nameOf }: { path: GenealogyPath; people: GenealogyComparison['people']; nameOf: NameOf }) {
  const ancestor = path.common_ancestor_id ? people[path.common_ancestor_id] : undefined
  return <div className="genealogy-path">
    <h3>{path.label}</h3>
    <div className="genealogy-path-meta">
      <span>{modes[path.mode]}</span>
      {typeof path.degree === 'number' && path.degree > 0 && <span>{path.degree}º grau</span>}
      {typeof path.generational_difference === 'number' && path.generational_difference > 0 && <span>{path.generational_difference} {path.generational_difference === 1 ? 'geração de diferença' : 'gerações de diferença'}</span>}
      {ancestor && <span>Antepassado em comum · <Link to={`/pessoas/${ancestor.id}`}>{nameOf(ancestor)}</Link></span>}
    </div>
    <ol className="genealogy-path-list">
      {path.path.map((id, index) => <li key={`${id}-${index}`}><Link to={`/pessoas/${people[id]?.public_id || id}`}>{people[id] ? nameOf(people[id]) : 'Pessoa'}</Link></li>)}
    </ol>
    {path.source_record_id && <Link to={`/contextualizar/${path.source_record_id}`}>Ver assento do vínculo</Link>}
  </div>
}

export function GenealogyCompare({ mainPerson, nameOf }: { mainPerson: GenealogyPerson; nameOf: NameOf }) {
  const user = useSession()?.user.id
  const [personal, setPersonal] = useState<GenealogyPerson[]>([])
  useEffect(()=>{
    if(user) void loadPersonal(user).then(data=>setPersonal(allPeople(data))).catch(()=>setPersonal([]))
  },[user])
  const [reference, setReference] = useState<GenealogyPerson | undefined>(mainPerson)
  const [target, setTarget] = useState<GenealogyPerson>()
  const [mode, setMode] = useState<GenealogyMode>('genealogical')
  const [result, setResult] = useState<GenealogyComparison>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const generation = useRef(0)

  function clearResult() {
    generation.current += 1
    setBusy(false); setError(''); setResult(undefined)
  }

  async function compare(extend = false) {
    if (!reference || !target) return
    const sequence = ++generation.current
    setBusy(true); setError('')
    try {
      const offset = extend ? result?.alternatives.length ?? 0 : 0
      const page: GenealogyComparison = user ? await requestApi('/family/compare', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({reference:reference.id,target:target.id,mode,offset,links:pendingLinks(user)})
      }) : await genealogyService.compare(reference.id, target.id, mode, offset)
      if (sequence !== generation.current) return
      setResult(previous => extend && previous ? {
        ...page, primary: page.primary ?? previous.primary,
        alternatives: [...previous.alternatives, ...page.alternatives], people: { ...previous.people, ...page.people },
      } : page)
    } catch (reason) {
      if (sequence === generation.current) setError((reason as Error).message)
    } finally {
      if (sequence === generation.current) setBusy(false)
    }
  }

  return <section className="genealogy-panel" aria-labelledby="genealogy-compare-title">
    <h2 id="genealogy-compare-title">Calcular parentesco</h2>
    <form onSubmit={event => { event.preventDefault(); void compare() }}>
      <div className="genealogy-form-grid">
        <PersonPicker personal={personal} label="Pessoa de referência" value={reference} onChange={person => { setReference(person); clearResult() }} nameOf={nameOf} exclude={target?.id} />
        <PersonPicker personal={personal} label="Pessoa investigada" value={target} onChange={person => { setTarget(person); clearResult() }} nameOf={nameOf} exclude={reference?.id} />
        <label>Tipo de parentesco<select value={mode} onChange={event => { setMode(event.target.value as GenealogyMode); clearResult() }}>
          {Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </div>
      <button type="submit" className="primary-button" disabled={busy || !reference || !target}><GitCompareArrows size={16} aria-hidden="true" />Calcular</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Buscando caminhos na árvore…</p>}
    {result && (result.primary ? <>
      <PathView path={result.primary} people={result.people} nameOf={nameOf} />
      {result.total > 1 && <details className="genealogy-path-others">
        <summary>Outros caminhos ({result.total - 1}{result.has_more ? '+' : ''})</summary>
        {result.alternatives.map((path, index) => <PathView key={`${path.common_ancestor_id}-${index}`} path={path} people={result.people} nameOf={nameOf} />)}
        {(result.has_more || result.alternatives.length + 1 < result.total) && <button className="secondary-button" type="button" disabled={busy} onClick={() => void compare(true)}>Carregar mais caminhos</button>}
      </details>}
    </> : <p>Nenhum caminho de parentesco encontrado nos vínculos disponíveis.</p>)}
  </section>
}

const linkKinds = {
  mother: 'Mãe', father: 'Pai', child: 'Filho ou filha', couple: 'Cônjuge', partnership: 'Parceiro ou parceira', former_spouse: 'Ex-cônjuge',
  godmother: 'Madrinha', godfather: 'Padrinho', witness: 'Testemunha', compadre: 'Compadre', comadre: 'Comadre',
  neighbor: 'Vizinho ou vizinha', friend: 'Amigo ou amiga', employer: 'Empregador', employee: 'Empregado',
  master: 'Senhor ou senhora', servant: 'Criado ou criada', guardian: 'Tutor ou tutora', responsible: 'Responsável', other: 'Outro vínculo',
} as const
type LinkKind = keyof typeof linkKinds
const roleProvidedByRelative = new Set<LinkKind>(['child', 'godmother', 'godfather', 'witness', 'employer', 'servant', 'guardian', 'responsible'])
const reciprocalRoles = new Set<LinkKind>(['couple', 'partnership', 'former_spouse', 'compadre', 'comadre', 'friend', 'neighbor'])
const canonicalRelationTypes: Partial<Record<LinkKind, string>> = { couple: 'marriage', employee: 'employer', master: 'servant' }

function sharedSources(a: PersonAppearance[], b: PersonAppearance[]) {
  const other = new Set(b.flatMap(entry => entry.record_id ? [entry.record_id] : []))
  return [...new Map(a.flatMap(entry => entry.record_id && other.has(entry.record_id) ? [[entry.record_id, entry] as const] : [])).values()]
}

export function LinkRelativeForm({ person, branch, nameOf, onClose, onSaved }: {
  person: GenealogyPerson; branch?: GenealogyBranch; nameOf: NameOf; onClose: () => void; onSaved: (ids: string[]) => void;
}) {
  const [kind, setKind] = useState<LinkKind>('mother')
  const [related, setRelated] = useState<GenealogyPerson>()
  const [sources, setSources] = useState<PersonAppearance[]>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [setChoice, setSetChoice] = useState<string>()
  const parental = kind === 'mother' || kind === 'father' || kind === 'child'
  const couple = kind === 'couple' || kind === 'partnership' || kind === 'former_spouse'
  const parentSets = (branch?.parent_sets ?? []).filter(set => /^[0-9a-f-]{36}$/i.test(set.id))
  const currentSet = setChoice ?? parentSets.find(set => set.primary)?.id ?? ''

  useEffect(() => {
    if (!related) return
    let active = true
    void Promise.all([personProfiles.load(person.id), personProfiles.load(related.id)]).then(([first, second]) => {
      if (active) setSources(sharedSources(first.appearances, second.appearances))
    }).catch((reason: Error) => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [person.id, related])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!related || !sources?.length || busy) return
    const form = new FormData(event.currentTarget)
    const record = String(form.get('record') ?? '')
    const selectedSet = String(form.get('parent_set') ?? '')
    const parentRole = form.get('parent_role')
    const relationType = canonicalRelationTypes[kind] ?? kind
    const field = (name: string) => String(form.get(name) ?? '').trim() || undefined
    const relativeFirst = roleProvidedByRelative.has(kind)
    if (!record) return
    setBusy(true); setError('')
    try {
      await genealogyService.link({
        person_id: relativeFirst ? related.id : person.id,
        related_person_id: relativeFirst ? person.id : related.id,
        category: parental ? 'parent_child' : couple ? 'couple' : 'social',
        type: parental ? String(form.get('nature')) : kind === 'other' ? field('custom') ?? 'other' : relationType,
        parent_role: kind === 'mother' || kind === 'father' ? kind : parentRole === 'mother' || parentRole === 'father' ? parentRole : undefined,
        parent_set_id: selectedSet || undefined,
        parent_set_label: parental && !selectedSet ? field('parent_set_label') : undefined,
        direction: reciprocalRoles.has(kind) ? 'reciprocal' : 'directed',
        start_date: field('start_date'),
        end_date: field('end_date'),
        status: (field('status') ?? 'confirmed') as 'documented' | 'confirmed' | 'inferred' | 'disputed',
        record_id: record,
        original_text: field('text'),
        notes: field('notes'),
      })
      onSaved([person.id, related.id])
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }

  return <section className="genealogy-panel" aria-labelledby="genealogy-link-title">
    <div className="genealogy-panel-heading"><h2 id="genealogy-link-title">Vincular parente a {nameOf(person)}</h2>
      <button type="button" className="icon-button" aria-label="Fechar vínculo" onClick={onClose}><X size={18} aria-hidden="true" /></button></div>
    <form onSubmit={save}>
      <div className="genealogy-form-grid">
        <PersonPicker label="Pessoa do acervo" value={related} onChange={selection => { setRelated(selection); setSources(undefined); setError('') }} nameOf={nameOf} exclude={person.id} />
        <label>Vínculo<select value={kind} onChange={event => setKind(event.target.value as LinkKind)}>
          {Object.entries(linkKinds).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></label>
        {kind === 'other' && <label>Nome do vínculo<input name="custom" required maxLength={80} /></label>}
        {parental && <label>Natureza<select name="nature" defaultValue={'unknown' satisfies ParentNature}>
          {Object.entries(parentNatureLabels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></label>}
        {kind === 'child' && <label>Papel de {nameOf(person)}<select name="parent_role" defaultValue="">
          <option value="">Não declarado</option><option value="mother">Mãe</option><option value="father">Pai</option>
        </select></label>}
        {parental && kind !== 'child' && !!parentSets.length && <label>Conjunto de pais<select name="parent_set" value={currentSet} onChange={event => setSetChoice(event.target.value)}>
          <option value="">Novo conjunto</option>{parentSets.map(set => <option key={set.id} value={set.id}>{set.label}</option>)}
        </select></label>}
        {parental && (kind === 'child' || !currentSet) && <label>Nome do conjunto alternativo<input name="parent_set_label" maxLength={120} /></label>}
        {!!sources?.length && <label>Assento em comum<select name="record" required>
          {sources.map(source => <option key={source.record_id} value={source.record_id}>{source.display_label || source.record_type_label}</option>)}
        </select></label>}
        {!!sources?.length && <label>Trecho da fonte<textarea name="text" maxLength={4000} rows={2} /></label>}
      </div>
      {!!sources?.length && <details className="genealogy-link-more">
        <summary>Data e estado do vínculo</summary>
        <div className="genealogy-form-grid">
          <label>Data inicial<input type="date" name="start_date" /></label>
          <label>Data final<input type="date" name="end_date" /></label>
          <label>Estado<select name="status" defaultValue="confirmed">
            <option value="confirmed">Confirmado</option><option value="documented">Documentado</option>
            <option value="inferred">Inferido</option><option value="disputed">Contestado</option>
          </select></label>
          <label>Observações<textarea name="notes" maxLength={4000} rows={2} /></label>
        </div>
      </details>}
      {related && !sources && !error && <p role="status">Buscando assentos em comum…</p>}
      {related && sources?.length === 0 && <p>As duas pessoas precisam aparecer no mesmo assento.</p>}
      {error && <p role="alert">{error}</p>}
      <button className="primary-button" type="submit" disabled={busy || !sources?.length}>{busy ? 'Salvando…' : 'Salvar vínculo'}</button>
    </form>
  </section>
}

const historicalBirthLabels: Record<string, string> = {
  legitimate: 'Legítimo', natural: 'Natural', illegitimate: 'Ilegítimo', exposed: 'Exposto', unknown: 'Incógnito', not_stated: 'Não declarado',
}

export function DocumentedRelationships({ branch, nameOf }: { branch: GenealogyBranch; nameOf: NameOf }) {
  const links = [...branch.parent_sets.flatMap(set => set.parents), ...branch.children, ...branch.partners, ...branch.social]
  if (!links.length && !branch.birth_status.length && !branch.inferred_parent_marriage) return null
  return <details className="genealogy-panel genealogy-evidence">
    <summary>Vínculos e fontes</summary>
    {!!links.length && <ul>{links.map(link => <li key={link.relationship_id}>
      <span>{link.label || (branch.children.includes(link) ? 'Filiação' : link.role === 'mother' ? 'Mãe' : link.role === 'father' ? 'Pai' : genealogyLinkLabel(link.type))}</span>
      <Link to={`/pessoas/${link.person.id}`}>{nameOf(link.person)}</Link>
      {!!link.sources?.length && <ul>{link.sources.map((source, index) => <li key={`${source.record_id}-${index}`}>
        {source.original_text && <span>“{source.original_text}”</span>}
        <Link to={`/contextualizar/${source.record_id}`}>Assento <ExternalLink size={12} aria-hidden="true" /></Link>
      </li>)}</ul>}
    </li>)}</ul>}
    {!!branch.birth_status.length && <div>
      <h3>Condição histórica de nascimento</h3>
      <ul>{branch.birth_status.map((item, index) => <li key={`${item.record_id}-${index}`}>
        <span>{historicalBirthLabels[item.kind] || item.kind}{item.original_text && ` · “${item.original_text}”`}</span>
        <Link to={`/contextualizar/${item.record_id}`}>Assento <ExternalLink size={12} aria-hidden="true" /></Link>
      </li>)}</ul>
    </div>}
    {branch.inferred_parent_marriage && <p>Casamento dos pais inferido · {formatHistoricalDate({
      anchor: branch.inferred_parent_marriage.before, precision: branch.inferred_parent_marriage.before_precision, qualifier: 'before',
    })}
      {branch.inferred_parent_marriage.parish && ` · ${branch.inferred_parent_marriage.parish}`}{' '}
      <Link to={`/contextualizar/${branch.inferred_parent_marriage.source_record_id}`}>Assento de batismo</Link>
    </p>}
  </details>
}
