import { NoSources } from '../components/NoSources'
import { useEffect, useId, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { BriefcaseBusiness, ChevronDown, ChevronRight, Church, Copy, Cross, FileText, HeartHandshake, House, Info, MapPin, Maximize2, Pencil, Star, TreeDeciduous, Type, UserRound, type LucideIcon } from 'lucide-react'
import { DeathIcon } from '../components/ui/DeathIcon'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAccount } from '../components/auth/AccountAccess'
import { CommunityReferenceActions } from '../components/community/CommunityUI'
import { PersonLifeTimeline } from '../components/people/PersonLifeTimeline'
import { FamilyTimeline } from '../components/people/FamilyTimeline'
import { ProfileFamily } from '../components/people/ProfileFamily'
import { HistoricalEvidencePanel } from '../components/places/HistoricalEvidencePanel'
import { PersonTreeWorkspace } from './PersonTreePage'
import { HistoricalDateField } from '../components/ui/HistoricalDateField'
import { DialogBackdrop } from '../components/ui/DialogBackdrop'
import { useNotifications } from '../components/ui/Notifications'
import { personProfiles, type PersonNameVariant } from '../services/dataService'
import type { GenealogyBranch } from '../services/genealogyService'
import type { PersonDirectoryEntry, PersonLifeEvent, PersonNamePart, PersonProfile, PersonProfileDraft } from '../types/domain'
import { formatHistoricalDate, historicalDateDraft, historicalDateValue, type HistoricalDate } from '../utils/historicalDate'
import { visiblePersonName } from '../utils/personNames'
import { birthStatusLabels, type HistoricalBirthStatus } from '../utils/historicalBirth'
import '../styles/person-profile.css'

function directoryYear(detail?: HistoricalDate | null, date?: string | null) {
  const anchor = detail?.anchor ?? date
  if (!anchor || detail?.qualifier === 'broad') return null
  return formatHistoricalDate({ anchor, precision: 'year', qualifier: detail?.qualifier,
    end: detail?.end, end_precision: 'year' })
}

function PersonDirectoryCard({ person, name }: { person: PersonDirectoryEntry; name: string }) {
  const publicId = person.public_id
  const estimate = person.birth_estimate
  const birth = directoryYear(person.birth_date_detail, person.birth_date)
    || (estimate?.basis === 'death_age' || estimate?.basis === 'record_age' ? directoryYear(estimate.detail) : null)
  const death = directoryYear(person.death_date_detail, person.death_date)
    || directoryYear({ anchor: person.death_before, qualifier: 'before' })
  const sex = person.sex === 'feminino' ? 'Feminino' : person.sex === 'masculino' ? 'Masculino' : undefined
  const surname = person.paternal_surname
  const showSurname = surname && !name.toLocaleLowerCase('pt').split(/\s+/).includes(surname.toLocaleLowerCase('pt'))
  return <Link className="person-directory-card" to={`/pessoas/${publicId || person.id}`}
    target="_blank" rel="noopener noreferrer">
    <span className="person-directory-avatar" data-sex={person.sex ?? undefined}>
      <UserRound size={20} aria-hidden="true" />
      {sex && <span className="visually-hidden">{sex}</span>}
    </span>
    <span className="person-directory-details">
      <span className="person-directory-heading">
        <strong>{name}{showSurname && ` ${surname}`}</strong>
        {publicId && <code aria-label={`ID público ${publicId}`}>{publicId}</code>}
        {showSurname && <span className="person-directory-inference">Sobrenome inferido</span>}
      </span>
      {(birth || death || person.birth_place) && <span className="person-directory-facts">
        {birth && <span><Star size={14} aria-hidden="true" /> Nascimento · {birth}</span>}
        {death && <span><Cross size={14} aria-hidden="true" /> Óbito · {death}</span>}
        {person.birth_place && <span><MapPin size={14} aria-hidden="true" /> Naturalidade · {person.birth_place}</span>}
      </span>}
    </span>
    <ChevronRight size={16} aria-hidden="true" className="person-directory-chevron" />
  </Link>
}

function SearchPeople({ exclude, onChoose }: { exclude?: string; onChoose?: (id: string) => void }) {
  const { nameDisplay } = useAccount()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Awaited<ReturnType<typeof personProfiles.search>>>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(!exclude)
  useEffect(() => {
    if (exclude && !query.trim()) return
    let active = true
    const timeout = window.setTimeout(() => {
      void personProfiles.search(query, !exclude).then(rows => {
        if (active) setResults(rows.filter(row => row.id !== exclude))
      }).catch((reason: Error) => {
        if (active) setError(reason.message)
      }).finally(() => { if (active) setLoading(false) })
    }, 250)
    return () => { active = false; window.clearTimeout(timeout) }
  }, [query, exclude])
  return <>
    <label>Buscar por nome<input type="search" value={query} onChange={event => {
      setQuery(event.target.value); setResults([]); setError('')
      setLoading(!exclude || !!event.target.value.trim())
    }} /></label>
    {loading && <p role="status">Buscando pessoas…</p>}
    {error && <p role="alert">{error}</p>}
    <ul className={exclude ? 'person-list' : 'person-directory-list'}>{results.map(person => <li key={person.id}>
      {!exclude ? <PersonDirectoryCard person={person} name={visiblePersonName(person, nameDisplay)} /> :
      <button type="button" className="secondary-button" onClick={() => onChoose?.(person.id)}>
        {visiblePersonName(person, nameDisplay)} {[formatHistoricalDate(null, person.birth_date), formatHistoricalDate(null, person.death_date)].filter(Boolean).join(' — ')}
      </button>}
    </li>)}</ul>
    {!loading && !error && results.length === 0 && (!exclude || query.trim()) && <p>Nenhuma pessoa encontrada.</p>}
  </>
}

function ProfileEditor({ profile, onSave, onClose }: {
  profile: PersonProfile; onSave: (profile: PersonProfile) => void; onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sex, setSex] = useState(profile.sex_from_role ? '' : profile.sex ?? '')
  const [birthDraft, setBirthDraft] = useState(() => historicalDateDraft(profile.birth_date_detail, profile.birth_date))
  const [deathDraft, setDeathDraft] = useState(() => historicalDateDraft(profile.death_date_detail, profile.death_date))
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const birthDetail = historicalDateValue(birthDraft)
    const deathDetail = historicalDateValue(deathDraft)
    if (birthDetail === undefined || deathDetail === undefined) {
      setError('Confira a data, a ordem do intervalo e os horários informados.')
      return
    }
    const values = new FormData(event.currentTarget)
    const value = (key: string) => String(values.get(key) || '').trim() || null
    const draft: PersonProfileDraft = {
      name: value('name') || '', sex: value('sex') as PersonProfileDraft['sex'],
      married_name: value('married_name'), familysearch_id: value('familysearch_id')?.toUpperCase() ?? null,
      birth_date: birthDetail?.qualifier === 'on' && birthDetail.precision === 'day' ? birthDetail.anchor ?? null : null,
      death_date: deathDetail?.qualifier === 'on' && deathDetail.precision === 'day' ? deathDetail.anchor ?? null : null,
      birth_date_detail: birthDetail, death_date_detail: deathDetail,
      birth_place: value('birth_place'), death_place: value('death_place'),
      alternative_names: (value('alternative_names') || '').split('\n').map(name => name.trim()).filter(Boolean),
      vital_source_ids: values.getAll('sources').map(String),
      other_events: profile.other_events,
    }
    setBusy(true); setError('')
    try { onSave(await personProfiles.save(profile.id, draft)) }
    catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  return <form className="dialog person-editor person-profile-edit-dialog" onSubmit={save}>
    <h2>Editar perfil</h2>
    <label>Nome completo<input name="name" defaultValue={profile.name} required maxLength={250} /></label>
    <label>Sexo documentado<select name="sex" value={sex} onChange={event => setSex(event.target.value as typeof sex)}>
      <option value="">Não informado</option><option value="feminino">Feminino</option><option value="masculino">Masculino</option>
    </select></label>
    {sex !== 'masculino' && <label>Nome de casada<input name="married_name" defaultValue={profile.married_name ?? ''} maxLength={250} /></label>}
    <label>Nomes alternativos, um por linha<textarea name="alternative_names" defaultValue={profile.alternative_names?.join('\n')} /></label>
    <label>ID do FamilySearch<input name="familysearch_id" defaultValue={profile.familysearch_id ?? ''} placeholder="XXXX-XXX" pattern="[A-Za-z0-9]{4}-[A-Za-z0-9]{3}" /></label>
    <HistoricalDateField label="Nascimento" value={birthDraft} onChange={setBirthDraft} />
    <label>Local de nascimento<input name="birth_place" defaultValue={profile.birth_place} maxLength={300} /></label>
    <HistoricalDateField label="Óbito" value={deathDraft} onChange={setDeathDraft} />
    <label>Local de óbito<input name="death_place" defaultValue={profile.death_place ?? ''} maxLength={300} /></label>
    {!!profile.appearances.length && <details><summary>Fontes dos dados vitais</summary>
      <fieldset><legend className="visually-hidden">Vincular fontes aos dados vitais</legend>
        {profile.appearances.map(item => <label key={item.mention_id}>
          <input type="checkbox" name="sources" value={item.mention_id} defaultChecked={profile.vital_source_ids.includes(item.mention_id)} />
          {' '}{item.display_label || item.record_type_label} · {item.role_label}
        </label>)}
      </fieldset>
    </details>}
    {error && <p role="alert">{error}</p>}
    <div className="stage-actions"><button type="submit" className="primary-button" disabled={busy}>Salvar perfil</button>
      <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Cancelar</button></div>
  </form>
}

const nameKindLabels = { given: 'Nome dado', surname: 'Sobrenome', connector: 'Conector', title: 'Título' }
const connectors = new Set(['de', 'da', 'do', 'das', 'dos', 'e'])

function ProfileVariantEditor({ profile, onSave }: { profile: PersonProfile; onSave: (profile: PersonProfile) => void }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const tokens = [...new Set((profile.historical_name ?? profile.name ?? '').match(/\p{L}+(?:[-’']\p{L}+)*[’'°.]*/gu) ?? [])]
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true); setMessage('')
    try {
      await personProfiles.saveNameVariant({
        variant: String(form.get('variant')),
        standard_name: String(form.get('standard')),
        name_kind: form.get('kind') as PersonNameVariant['name_kind'],
      })
      onSave(await personProfiles.load(profile.id))
      setMessage('Grafia salva no cadastro.')
    } catch (reason) { setMessage((reason as Error).message) }
    finally { setBusy(false) }
  }
  return <details>
    <summary>Grafia de referência</summary>
    <form className="person-editor" onSubmit={save}>
      <label>Termo no perfil<select name="variant" required>
        {tokens.map(token => <option key={token}>{token}</option>)}
      </select></label>
      <label>Tipo<select name="kind">
        {Object.entries(nameKindLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Grafia padronizada<input name="standard" required maxLength={80} /></label>
      <button type="submit" className="secondary-button" disabled={busy || !tokens.length}>Salvar grafia no cadastro</button>
      {message && <p role="status">{message}</p>}
    </form>
  </details>
}

function NameParts({ profile, editable, onSave }: {
  profile: PersonProfile; editable: boolean; onSave: (profile: PersonProfile) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const tokens = (profile.historical_name ?? profile.name ?? '').match(/\p{L}+(?:[-’']\p{L}+)*[’'°.]*/gu) ?? []
  const saved = profile.name_parts ?? []
  const titles = saved.filter(part => part.name_kind === 'title')
    .map(part => part.person_name_variants?.standard_name ?? part.written)
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true); setError('')
    try {
      onSave(await personProfiles.saveNameParts(profile.id, tokens.map((written, index) => ({
        written, name_kind: form.get(`part-${index}`) as PersonNamePart['name_kind'],
      }))))
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  return <details className="person-name-parts">
    <summary>Composição do nome</summary>
    <dl className="person-life-facts">
      <LifeFact label="Forma histórica" icon={Type}>{profile.historical_name || profile.name}</LifeFact>
      <LifeFact label="Forma padronizada" icon={Type}>{profile.standard_name || 'Por definir'}</LifeFact>
      {titles.length > 0 && <LifeFact label="Título" icon={Type}>{titles.join(' · ')}</LifeFact>}
    </dl>
    {editable && tokens.length > 0 && <form className="person-editor" onSubmit={save}>
      {tokens.map((written, index) => <label key={index}>{written}
        <select required name={`part-${index}`} defaultValue={
          saved[index]?.written === written ? saved[index].name_kind ?? '' :
            connectors.has(written.toLowerCase()) ? 'connector' : ''
        }>
          <option value="">Classificar termo</option>
          {Object.entries(nameKindLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
      </label>)}
      <button className="secondary-button" type="submit" disabled={busy}>Salvar composição</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    {editable && <ProfileVariantEditor profile={profile} onSave={onSave} />}
  </details>
}

function LifeFact({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return <div className="person-life-fact">
    <dt><Icon size={17} aria-hidden="true" />{label}</dt>
    <dd>{children}</dd>
  </div>
}

function InfoNote({ label, children }: { label: string; children: ReactNode }) {
  return <details className="person-info-note">
    <summary title={label} aria-label={label}><Info size={15} aria-hidden="true" /></summary>
    <span className="person-info-content">{children}</span>
  </details>
}



type ProfileGenealogy = GenealogyBranch

function GenealogyFacts({ data }: { data?: ProfileGenealogy }) {
  if (!data) return null
  return <>
    {data.birth_status.length > 0 && <LifeFact label="Condição de nascimento" icon={Star}>
      {data.birth_status.map((item, index) => <Link key={`${item.record_id}:${index}`} to={`/qualidade?registro=${item.record_id}`} title={item.original_text ?? undefined}>
        {birthStatusLabels[item.kind as HistoricalBirthStatus] || item.original_text || item.kind}
      </Link>)}
      {data.birth_status.some(item => item.kind === 'illegitimate') && <small>Filiação declarada fora do casamento.</small>}
      {data.birth_status.some(item => item.kind === 'natural') && <small>Maternidade declarada no assento.</small>}
      {data.birth_status.some(item => item.kind === 'exposed') && <small>Sem filiação declarada nesse assento.</small>}
    </LifeFact>}
  </>
}

function ProfileSection({ className, title, children }: { className: string; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(true)
  const id = useId()
  return <section className={className}>
    <h2><button className="person-section-toggle" type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
      {title}<ChevronDown size={18} aria-hidden="true" />
    </button></h2>
    <div id={id} hidden={!open}>{children}</div>
  </section>
}

function PersonIdentity({ profile, genealogy, editable, editing, onEdit, onSave }: {
  profile: PersonProfile; genealogy?: GenealogyBranch; editable: boolean; editing: boolean; onEdit: () => void; onSave: (profile: PersonProfile) => void
}) {
  const { notify } = useNotifications()
  const { nameDisplay } = useAccount()
  const priest = profile.appearances.some(item => item.role === "scribe")
  const selectedName = visiblePersonName(profile, nameDisplay)
  const [failedArms, setFailedArms] = useState<string>()
  const arms = profile.birth_location?.arms_image_url
  const showArms = arms && arms !== failedArms
  const birth = formatHistoricalDate(profile.birth_date_detail, profile.birth_date)
  const estimate = !birth ? profile.birth_estimate : null
  const approximateBirth = estimate?.basis === 'childbirth' || estimate?.basis === 'minimum_age'
    ? `Até ${estimate.detail.anchor?.slice(0, 4)} (estimado)` : formatHistoricalDate(estimate?.detail)
  const deathRecord = profile.timeline?.find(event => event.kind === 'death' && (event.date_detail || event.date || event.date_as_written))
  const deathDetail = profile.death_date_detail ?? deathRecord?.date_detail
  const deathDate = profile.death_date ?? deathRecord?.date
  const death = formatHistoricalDate(deathDetail, deathDate) ?? deathRecord?.date_as_written
  const deathLimit = profile.death_before ? { anchor: profile.death_before, qualifier: 'before' as const } : null
  const documentaryDeathLimit = formatHistoricalDate(deathLimit)
  const assumedDeath = !death ? profile.death_estimate : null
  const assumedDetail = assumedDeath?.detail
  const approximateDeath = assumedDetail?.qualifier === 'calculated'
    ? `Data inferida · ${formatHistoricalDate({ ...assumedDetail, qualifier: 'on' })}` : formatHistoricalDate(assumedDetail)
  const documentNames = [...new Set(profile.appearances.map(item => item.name_as_written?.trim()).filter(Boolean))]
  // O nome escolhido para o perfil e os nomes alternativos cadastrados não são
  // automaticamente grafias transcritas dos assentos.
  const alternativeNames = [...new Set((profile.alternative_names ?? []).filter(name => !documentNames.includes(name) && name !== profile.married_name))]
  const familySurname = profile.family_surname_inference?.value || profile.paternal_surname
  const hasFamilySurname = familySurname && selectedName.toLocaleLowerCase('pt-PT').split(/\s+/).includes(familySurname.toLocaleLowerCase('pt-PT'))
  const displayName = familySurname && !hasFamilySurname ? `${selectedName} ${familySurname}` : selectedName
  const birthPlace = profile.birth_location?.label || profile.birth_place || profile.birth_place_name
  const deathPlace = profile.death_location?.label || profile.death_place
  const estimateRecord = estimate?.sources[0]?.record_id
  const deathLimitSource = profile.appearances.find(item => item.event_date === profile.death_before &&
    (item.role === 'late_wife' || item.role === 'late_husband'))?.pages[0]

  async function copyIdentifier(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); notify({ title: `${label} copiado`, tone: 'success' }) }
    catch { notify({ title: `Não foi possível copiar ${label}`, tone: 'error' }) }
  }
  return <section className="person-panel person-identity" aria-labelledby="person-full-name">
    <header className="person-identity-header">
      <div className="person-id-actions">
        {editable && <button type="button" className="person-edit-icon" title="Editar perfil" aria-label="Editar perfil"
          aria-expanded={editing} onClick={onEdit}><Pencil size={16} aria-hidden="true" /></button>}
        <div className="person-identifier-menu">
          <button type="button" className="person-edit-icon" title="Informações dos identificadores" aria-label="Informações dos identificadores"
            aria-describedby="person-identifiers"><Info size={17} aria-hidden="true" /></button>
          <div id="person-identifiers" className="person-identifier-popover">
            <button type="button" onClick={() => void copyIdentifier(profile.public_id ?? profile.id, 'ID')}><span>ID</span><code>{profile.public_id ?? profile.id}</code><Copy size={13} /></button>
            {profile.familysearch_id && <button type="button" onClick={() => void copyIdentifier(profile.familysearch_id!, 'ID do FamilySearch')}><span>FamilySearch</span><code>{profile.familysearch_id}</code><Copy size={13} /></button>}
          </div>
        </div>
      </div>
      <div className="person-heading">
        <div className={`person-avatar${showArms ? ' has-parish-arms' : ''}`} data-sex={profile.sex ?? undefined}>
          {priest ? <Cross size={30} strokeWidth={1.7} aria-label="Padre" /> : showArms
            ? <img className="person-parish-arms" src={arms} alt={`Brasão de ${profile.birth_location?.name}`} onError={() => setFailedArms(arms)} />
            : <UserRound size={32} strokeWidth={1.6} aria-hidden="true" />}
        </div>
        <div className="person-name-block">
          {priest && <p><Cross size={14} aria-hidden="true" /> Padre / Escriba</p>}
          <h1 id="person-full-name">{displayName} {familySurname && !hasFamilySurname &&
            <InfoNote label="Sobrenome inferido">O sobrenome da família foi inferido pelo sobrenome do pai.</InfoNote>}
            {!profile.vital_source_ids.length && !profile.appearances.length &&
            !profile.timeline?.some(event => event.source?.record_id || event.source?.pages.length) &&
            !profile.events?.some(event => event.record_id) &&
            !profile.family_surname_inference?.source_record_ids.length &&
            !Object.values(profile.family).some(group => group.some(person => person.record_ids?.length)) &&
            <NoSources />}</h1>
          <div className="person-life-years">
            {(birth || approximateBirth) && <span><Star size={14} aria-label="Nascimento" />{birth || approximateBirth}</span>}
            {(death || documentaryDeathLimit || approximateDeath) && <span><DeathIcon size={14} aria-label="Óbito" />{death || documentaryDeathLimit || approximateDeath}</span>}
          </div>
          {profile.married_name && profile.married_name !== displayName && <p>{profile.married_name}</p>}
        </div>
      </div>
    </header>
    <ProfileSection className="person-vital-section" title="Dados vitais">
    <dl className="person-life-facts person-vital-facts">
      <LifeFact label="Nome completo" icon={Type}>{displayName}</LifeFact>
      <LifeFact label="Nascimento" icon={Star}>
        <div className="person-fact-value">{birth || approximateBirth || 'Data desconhecida'}
        {approximateBirth && <InfoNote label="Informações sobre a estimativa de nascimento">
          {estimate?.basis === 'childbirth' && estimateRecord ? <Link to={`/contextualizar/${estimateRecord}`}>
            {estimate.sources[0].age_years === 18 ? '18 anos antes do nascimento do filho, pela idade mínima adotada' : '18 anos por geração antes do nascimento do neto'}
          </Link> : estimateRecord ? <Link to={`/contextualizar/${estimateRecord}`}>
            {estimate?.basis === 'death_age' ? 'Estimativa pela idade no óbito' : 'Estimativa pela idade registrada'}
          </Link> : 'Estimativa pela idade registrada'}
        </InfoNote>}</div>
        {birthPlace && <span className="person-fact-place">{birthPlace}</span>}
      </LifeFact>
      {profile.deceased === false ? <LifeFact label="Visibilidade" icon={UserRound}>Pessoa viva · perfil privado</LifeFact> : <LifeFact label="Óbito" icon={DeathIcon}>
        <div className="person-fact-value">{death || documentaryDeathLimit || approximateDeath || 'Data desconhecida'}
        {((approximateDeath && assumedDeath) || (!death && deathLimitSource)) && <InfoNote label="Informações sobre a data de óbito">
          {approximateDeath && assumedDeath && <span>
          {documentaryDeathLimit && `${approximateDeath} · `}Estimativa pela idade presumida de {assumedDeath.assumed_age} anos
          </span>}
          {!death && deathLimitSource && <Link to={`/viewer/${deathLimitSource.id}`}>Ver menção no assento</Link>}
        </InfoNote>}</div>
        {deathPlace && <span className="person-fact-place">{deathPlace}</span>}
      </LifeFact>}
      <LifeFact label="Sexo" icon={UserRound}>
        <div className="person-fact-value"><span className="person-sex-label" data-sex={profile.sex ?? undefined}>{profile.sex === 'feminino' ? 'Feminino' : profile.sex === 'masculino' ? 'Masculino' : 'Não informado'}</span>
        {profile.sex_from_role && <InfoNote label="Informação sobre o sexo">Identificado pelo papel no assento.</InfoNote>}</div>
      </LifeFact>
    </dl>
    </ProfileSection>
    <ProfileSection className="person-relationships-section" title="Relacionamentos">
      <ProfileFamily profile={profile} data={genealogy} />
    </ProfileSection>
    <ProfileSection className="person-other-section" title="Outras informações">
    <dl className="person-life-facts">
      <GenealogyFacts data={genealogy} />
      {profile.occupation && <LifeFact label="Ocupação" icon={BriefcaseBusiness}><span>{profile.occupation}</span>
        {profile.occupation_description && <details><summary>Sobre a profissão</summary>{profile.occupation_description}</details>}
      </LifeFact>}
      {profile.residence && <LifeFact label="Residência" icon={House}>{profile.residence}</LifeFact>}
      {profile.personal_facts?.filter(fact => fact.field !== 'person_left_children').map(fact =>
        <LifeFact key={fact.mention_id} label={fact.label} icon={fact.field === 'person_civil_status' ? HeartHandshake : fact.field === 'person_last_sacraments' ? Church : FileText}><Link to={`/contextualizar/${fact.record_id}`}>{fact.value}</Link></LifeFact>)}
      {!genealogy?.birth_status.length && !genealogy?.inferred_marriages?.length && !profile.occupation && !profile.residence && !profile.personal_facts?.some(fact => fact.field !== 'person_left_children') && <div className="person-empty-facts">Sem outras informações registradas.</div>}
    </dl>
    </ProfileSection>
    <ProfileSection className="person-names-section" title="Nomes">
      <dl className="person-life-facts">
        <LifeFact label="Nome nos documentos" icon={Type}>{documentNames.join(' · ') || 'Sem nome identificado nos documentos'}</LifeFact>
        {familySurname && <LifeFact label="Sobrenome da família" icon={Type}><div className="person-fact-value">{familySurname}<InfoNote label="Inferido">Inferido pelo sobrenome do pai.{profile.family_surname_inference?.source_record_ids.map((id, index) => <Link key={id} to={`/contextualizar/${id}`}>Assento {index + 1}</Link>)}</InfoNote></div></LifeFact>}
        {!!alternativeNames.length && <LifeFact label="Nomes alternativos" icon={Type}>{alternativeNames.join(' · ')}</LifeFact>}
        {profile.married_name && <LifeFact label="Nome de casada" icon={Type}>{profile.married_name}</LifeFact>}
      </dl>
      <NameParts key={profile.historical_name || profile.name} profile={profile} editable={editable} onSave={onSave} />
    </ProfileSection>
    {profile.familysearch_id && <a className="person-familysearch" target="_blank" rel="noreferrer"
      href={`https://www.familysearch.org/pt/tree/person/details/${profile.familysearch_id}`}>FamilySearch · {profile.familysearch_id}</a>}
  </section>
}

function PersonProfileView({ personId }: { personId: string }) {
  const navigate = useNavigate()
  const { admin, contributionsPaused } = useAccount()
  const [profile, setProfile] = useState<PersonProfile>()
  const personal = /^[A-Z0-9]{8}$/.test(profile?.id ?? '')
  const editable = admin && !personal
  const [genealogy, setGenealogy] = useState<GenealogyBranch>()
  const [eventSelection, setEventSelection] = useState<{ event: PersonLifeEvent; click: number }>()
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [destination, setDestination] = useState('')
  const [profileTab, setProfileTab] = useState<'life' | 'contributions'>('life')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    void personProfiles.load(personId).then(result => { if (active) {
      setProfile(result)
      if (result.public_id && result.public_id !== personId) navigate(`/pessoas/${result.public_id}`, { replace: true })
    } })
      .catch((reason: Error) => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [personId])
  if (!profile) return error ? <p role="alert">{error}</p> : <p role="status">Carregando perfil…</p>

  const priestContributions = profile.appearances.filter(item => item.role === "scribe")
  const selected = profile.appearances.find(item => item.mention_id === selectedId)
  async function link(target: string | null) {
    if (!selected) return
    setBusy(true); setError('')
    try {
      const result = await personProfiles.link(profile!.id, selected.mention_id, target)
      if (result.person_id === profile!.id) {
        setProfile(await personProfiles.load(personId)); setSelectedId(''); setDestination('')
      } else {
        navigate(`/pessoas/${result.person_id}`)
      }
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  return <div className="person-profile-columns">
    <div className="person-profile-side">
      <PersonIdentity profile={profile} genealogy={genealogy} editable={editable} editing={editing} onEdit={() => setEditing(value => !value)} onSave={setProfile} />
      {!personal && <CommunityReferenceActions kind="person" id={profile.id} allowCreate={!contributionsPaused} />}
      {editing && <>
        <DialogBackdrop onDismiss={() => setEditing(false)} className="dialog-backdrop person-profile-edit-backdrop">
        <ProfileEditor profile={profile} onClose={() => setEditing(false)} onSave={result => {
          setProfile(result); setEditing(false)
        }} />
        </DialogBackdrop>
        {profile.appearances.length > 0 && <details className="person-panel person-editor">
          <summary>Identificar ocorrência</summary>
          <label>Ocorrência no assento<select value={selectedId} disabled={busy} onChange={event => {
            setSelectedId(event.target.value); setDestination(''); setError('')
          }}><option value="">Selecione</option>{profile.appearances.map(item => <option value={item.mention_id} key={item.mention_id}>
            {[item.name_as_written, item.display_label || item.record_type_label, item.role_label].filter(Boolean).join(' · ')}
          </option>)}</select></label>
          {selected && <>
            <SearchPeople key={selected.mention_id} exclude={profile.id} onChoose={setDestination} />
            {destination && <p>Perfil escolhido <Link to={`/pessoas/${destination}`} target="_blank">Ver perfil</Link></p>}
            <div className="stage-actions">
              <button type="button" className="primary-button" disabled={!destination || busy} onClick={() => void link(destination)}>Confirmar mesma pessoa</button>
              <button type="button" className="secondary-button" disabled={busy} onClick={() => void link(null)}>Criar perfil separado</button>
            </div>
          </>}
          {error && <p role="alert">{error}</p>}
        </details>}
      </>}
    </div>
    <div className="person-profile-side">
      {priestContributions.length > 0 && <div className="stage-actions" role="group" aria-label="Seções do perfil do padre">
        <button className="chip" type="button" aria-pressed={profileTab === 'life'} onClick={() => setProfileTab('life')}>Linha do tempo</button>
        <button className="chip" type="button" aria-pressed={profileTab === 'contributions'}
          onClick={() => setProfileTab('contributions')}>Contribuições ({priestContributions.length})</button>
      </div>}
      {profileTab === 'life' || !priestContributions.length
        ? <PersonLifeTimeline key={`vida:${profile.id}`} profile={profile} activeEvent={eventSelection?.event}
          onEvent={event => setEventSelection(previous => event ? { event, click: (previous?.click ?? 0) + 1 } : undefined)} />
        : <section className="person-panel" aria-label="Contribuições do padre">
          <ul>{priestContributions.map(item => <li key={item.mention_id}>
            <Link to={`/contextualizar/${item.record_id}`}>{item.display_label || item.record_type_label}</Link>
            {item.name_as_written && <small> · {item.name_as_written}</small>}
          </li>)}</ul>
        </section>}
      <section className="person-panel person-tree-panel" aria-labelledby="person-tree-title">
        <header className="person-tree-panel-header"><h2 id="person-tree-title"><TreeDeciduous size={21} aria-hidden="true" />Árvore Genealógica</h2>
          <Link className="secondary-button" to={`/pessoas/${profile.public_id ?? profile.id}/arvore`}><Maximize2 size={16} aria-hidden="true" />Expandir</Link>
        </header>
        <PersonTreeWorkspace personId={profile.id} embedded onRootChange={setGenealogy} />
      </section>
      <FamilyTimeline key={`faixas:${profile.id}`} profile={profile} branch={genealogy} eventSelection={eventSelection} />
      {!personal && <HistoricalEvidencePanel key={`evidencias:${profile.id}`} subject={{ personId: profile.id, appearances: profile.appearances }} />}
    </div>
  </div>
}

function NameVariants() {
  const { admin: editable } = useAccount()
  const [rows, setRows] = useState<PersonNameVariant[]>([])
  const [offset, setOffset] = useState(-1)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function load(next: number) {
    setBusy(true)
    setError('')
    try {
      const page = await personProfiles.nameVariants(next)
      setRows(current => next ? [...current, ...page] : page)
      setOffset(next)
      setMore(page.length === 50)
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    setBusy(true)
    setError('')
    try {
      await personProfiles.addNameVariant({
        variant: String(fields.get('variant') || ''),
        standard_name: String(fields.get('standard_name') || ''),
        name_kind: fields.get('name_kind') === 'surname' ? 'surname' : 'given',
      })
      form.reset()
      await load(0)
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }

  return <details className="person-panel" onToggle={event => {
    if (event.currentTarget.open && offset < 0 && !busy) void load(0)
  }}>
    <summary>Variantes de nomes</summary>
    <p>A busca também encontra as grafias documentadas na tabela.</p>
    {rows.length > 0 && <div className="person-variant-table"><table>
      <thead><tr><th scope="col">Tipo</th><th scope="col">Grafia encontrada</th><th scope="col">Grafia padronizada</th></tr></thead>
      <tbody>{rows.map(row => <tr key={`${row.name_kind}:${row.variant}`}>
        <td>{nameKindLabels[row.name_kind]}</td><td>{row.variant}</td><td>{row.standard_name}</td>
      </tr>)}</tbody>
    </table></div>}
    {more && <button type="button" className="secondary-button" disabled={busy}
      onClick={() => void load(offset + 50)}>Mostrar mais</button>}
    {editable && offset >= 0 && <form className="person-editor" onSubmit={add}>
      <label>Grafia encontrada<input name="variant" required maxLength={80} /></label>
      <label>Tipo<select name="name_kind"><option value="given">Nome dado</option><option value="surname">Sobrenome</option></select></label>
      <label>Grafia padronizada<input name="standard_name" required maxLength={80} /></label>
      <button type="submit" className="secondary-button" disabled={busy}>Cadastrar variante</button>
    </form>}
    {busy && <p role="status">Carregando…</p>}
    {error && <p role="alert">{error}</p>}
  </details>
}

function MergePeople({ onClose, onMerge }: { onClose: () => void; onMerge: (id: string) => void }) {
  const [first, setFirst] = useState('')
  const [second, setSecond] = useState('')
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof personProfiles.mergePreview>>>()
  const [choices, setChoices] = useState([0, 0, 0])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const display = (person: PersonProfile) => [
    person.name, formatHistoricalDate(person.birth_date_detail, person.birth_date),
    formatHistoricalDate(person.death_date_detail, person.death_date),
  ]
  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !first.trim() || !second.trim()) return
    setBusy(true)
    setError('')
    try {
      const result = await personProfiles.mergePreview(first.trim(), second.trim())
      setChoices(display(result.profiles[0]).map((value, index) => value || !display(result.profiles[1])[index] ? 0 : 1))
      setPreview(result)
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  async function merge() {
    if (!preview || busy) return
    setBusy(true)
    setError('')
    try {
      if (preview.identity_link) {
        await personProfiles.linkTreeIdentity(preview.identity_link)
        onMerge(preview.public_id)
        return
      }
      const [a, b] = preview.profiles
      const result = await personProfiles.merge({ first: a.id, second: b.id, public_id: preview.public_id,
        name_from: choices[0], birth_from: choices[1], death_from: choices[2] })
      onMerge(result.public_id)
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  const labels = ['Nome', 'Nascimento', 'Óbito']
  return <DialogBackdrop onDismiss={busy ? undefined : onClose}>
    <section className="dialog person-merge-dialog" role="dialog" aria-modal="true" aria-label="Unir pessoas">
      <h2>Unir pessoas</h2>
      {error && <p role="alert">{error}</p>}
      {preview ? <>
        <div className="person-merge-comparison">
          {preview.profiles.map((person, column) => <section key={person.id}>
            <h3>{preview.identity_link ? (person.id === preview.identity_link.subject ? 'Árvore familiar' : 'Acervo') : `Pessoa ${column + 1}`}</h3>
            <p>ID {person.public_id ?? person.id}</p>
            <dl>{display(person).map((value, index) => <div key={labels[index]}><dt>{labels[index]}</dt><dd>{value || 'Sem informação'}</dd></div>)}
              <div><dt>Profissão</dt><dd>{person.occupation || 'Sem informação'}</dd></div></dl>
          </section>)}
          {!preview.identity_link && <section>
            <h3>Resultado da união</h3>
            <p>ID {preview.public_id}</p>
            {labels.map((label, index) => <label key={label}>{label}
              <select value={choices[index]} disabled={busy} onChange={event => {
                const value = Number(event.target.value)
                setChoices(previous => previous.map((choice, slot) => slot === index ? value : choice))
              }}>{preview.profiles.map((person, column) => <option key={person.id} value={column}
                disabled={!display(person)[index] && !!display(preview.profiles[1 - column])[index]}>
                {display(person)[index] || 'Sem informação'} · Pessoa {column + 1}
              </option>)}</select>
            </label>)}
            <p>Profissões · {[...new Set(preview.profiles.map(person => person.occupation).filter(Boolean))].join(', ') || 'Sem informação'}</p>
          </section>}
        </div>
        <p>{preview.identity_link
          ? 'Confirme que os dois perfis representam a mesma pessoa para vincular a sua árvore ao perfil do acervo.'
          : 'Os dois perfis antigos serão excluídos após a transferência dos eventos, fontes e relacionamentos para o novo perfil.'}</p>
        <button className="primary-button" type="button" disabled={busy} onClick={() => void merge()}>
          {preview.identity_link ? 'Vincular à árvore familiar' : 'Unir pessoas'}
        </button>
        <button className="secondary-button" type="button" disabled={busy} onClick={() => {
          setPreview(undefined)
          setError('')
        }}>Alterar IDs</button>
      </> : <form className="person-merge-form" onSubmit={compare}>
        <label>ID da primeira pessoa
          <input value={first} onChange={event => { setFirst(event.target.value); setError('') }}
            autoComplete="off" spellCheck={false} required maxLength={64} disabled={busy} />
        </label>
        <label>ID da segunda pessoa
          <input value={second} onChange={event => { setSecond(event.target.value); setError('') }}
            autoComplete="off" spellCheck={false} required maxLength={64} disabled={busy} />
        </label>
        <button className="primary-button" type="submit" disabled={busy || !first.trim() || !second.trim()}>
          {busy ? 'Carregando perfis…' : 'Revisar união'}
        </button>
      </form>}
      <button className="secondary-button" type="button" disabled={busy} onClick={onClose}>Cancelar</button>
    </section>
  </DialogBackdrop>
}

export function PersonProfilePage() {
  const { personId } = useParams()
  const navigate = useNavigate()
  const { admin } = useAccount()
  const [merging, setMerging] = useState(false)
  return <main className={`person-workspace${personId ? ' person-workspace-profile' : ''}`}>
    {personId ? <PersonProfileView key={personId} personId={personId} />
      : <><section className="person-panel"><h1>Identificar pessoas</h1>
        {admin && <button className="secondary-button" type="button" onClick={() => setMerging(true)}>Unir pessoas</button>}
        <SearchPeople /></section><NameVariants />
        {merging && <MergePeople onClose={() => setMerging(false)} onMerge={id => {
          setMerging(false)
          navigate(`/pessoas/${id}`)
        }} />}</>}
  </main>
}
