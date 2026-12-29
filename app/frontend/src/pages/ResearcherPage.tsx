import { Award, Bookmark, ChevronLeft, ChevronRight, MapPin, MessageSquare, Search, ShieldCheck, Star, UserPlus } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Avatar } from '../components/profile/Avatar'
import { AccuracySummary, MilestoneProgress, Participation, dateLabel, numberLabel } from '../components/profile/ResearcherPerformance'
import {
  followResearcher, researcherPath, updateResearcherSettings, useResearcherData,
  type Achievement, type Patronage, type ResearcherCard, type ResearcherDirectory, type ResearcherProfile, type ResearcherSettings,
} from '../services/researcherService'
import { LEVEL_NAMES } from '../services/stageService'
import './research-workspace.css'

const pageSize = 15
const families: Record<string, string> = {
  transcricao: 'Transcrição', revisao: 'Revisão e precisão', genealogia: 'Genealogia', relacoes: 'Relações históricas',
  paleografia: 'Paleografia', comunidade: 'Comunidade', exploracao: 'Exploração documental',
  batismos: 'Batismos', casamentos: 'Casamentos', obitos: 'Óbitos', geografia: 'Geografia histórica', patronato: 'Patronato',
}

function Level({ level }: Pick<ResearcherCard, 'level'>) {
  return <span className="research-level"><ShieldCheck size={14} aria-hidden="true" /> {LEVEL_NAMES[level]}</span>
}

export function ResearchersPage() {
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const specialty = params.get('especialidade') ?? ''
  const page = Math.max(1, Math.min(1000, Math.trunc(Number(params.get('pagina'))) || 1))
  const apiParams = new URLSearchParams({ query, limit: String(pageSize), offset: String((page - 1) * pageSize) })
  if (specialty) apiParams.set('specialty', specialty)
  const { data, loading, error, refresh } = useResearcherData<ResearcherDirectory>(`${researcherPath}?${apiParams}`)
  const [choices, setChoices] = useState<ResearcherDirectory['specialties']>([])
  useEffect(() => { if (data) setChoices(data.specialties) }, [data])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const nextQuery = String(values.get('q') ?? '').trim()
    const nextSpecialty = String(values.get('specialty') ?? '')
    const next = new URLSearchParams()
    if (nextQuery) next.set('q', nextQuery)
    if (nextSpecialty) next.set('especialidade', nextSpecialty)
    setParams(next)
  }

  function turnPage(next: number) {
    const location = new URLSearchParams(params)
    if (next === 1) location.delete('pagina')
    else location.set('pagina', String(next))
    setParams(location)
  }

  return <main className="page-shell researcher-page">
    <header className="page-heading"><h1>Pesquisadores</h1><p>Encontre pessoas pelas competências demonstradas nas suas contribuições.</p></header>
    <form className="research-directory-filter" onSubmit={submit} key={`${query}/${specialty}`}>
      <label>Nome ou identificador <input type="search" name="q" defaultValue={query} maxLength={100} placeholder="Pesquisar pessoas" /></label>
      <label>Especialização <select name="specialty" defaultValue={specialty}>
        <option value="">Todas as especializações</option>
        {specialty && !choices.some(item => item.key === specialty) && <option value={specialty}>{specialty}</option>}
        {choices.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select></label>
      <button className="primary-button" type="submit"><Search size={17} aria-hidden="true" /> Pesquisar</button>
    </form>
    {loading && <p role="status">Buscando pesquisadores…</p>}
    {error && <LoadError error={error} refresh={refresh} />}
    {data && !data.items.length && <p role="status">Nenhum pesquisador encontrado para esta busca.</p>}
    {!!data?.items.length && <ul className="research-directory-list">
      {data.items.map(card => <li key={card.userId}><Link className="research-panel" to={`/pesquisadores/${card.userId}`}>
        <span className="research-directory-name"><Avatar name={card.displayName} url={card.avatarUrl} /><strong>{card.displayName}</strong></span>
        <Level level={card.level} />
        {card.primarySpecialty && <span>{card.primarySpecialty.label}</span>}
      </Link></li>)}
    </ul>}
    {data && (data.total > pageSize || page > 1) && <nav className="research-pagination" aria-label="Páginas de pesquisadores">
      <button className="secondary-button" type="button" disabled={page === 1} onClick={() => turnPage(page - 1)}><ChevronLeft size={16} aria-hidden="true" /> Anterior</button>
      <span>Página {page}</span>
      <button className="secondary-button" type="button" disabled={page * pageSize >= data.total} onClick={() => turnPage(page + 1)}>Próxima <ChevronRight size={16} aria-hidden="true" /></button>
    </nav>}
  </main>
}

export function PublicResearcherPage() {
  const { userId } = useParams()
  const [params] = useSearchParams()
  const preview = params.get('preview') === '1'
  const { data, loading, error, refresh } = useResearcherData<ResearcherProfile>(`${researcherPath}/${encodeURIComponent(userId ?? '')}${preview ? '?preview=true' : ''}`)
  return <main className="page-shell researcher-page">
    {preview && <Link className="research-text-link" to="/perfil#identidade-publica"><ChevronLeft size={16} aria-hidden="true" /> Voltar às opções do perfil</Link>}
    {loading && <p role="status">Carregando perfil…</p>}
    {error && <LoadError error={error} refresh={refresh} />}
    {data && <>
      <ResearcherIdentity profile={data} preview={preview} key={data.userId} />
      <ResearcherContent profile={data} />
    </>}
  </main>
}

function ResearcherIdentity({ profile, preview }: { profile: ResearcherProfile; preview: boolean }) {
  const [follow, setFollow] = useState({ following: profile.following, followers: profile.followers })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function toggleFollow() {
    setBusy(true)
    setError('')
    try { setFollow(await followResearcher(profile.userId, !follow.following)) }
    catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  return <header className="research-panel research-identity">
    <Avatar name={profile.displayName} url={profile.avatarUrl} size="xl" />
    <div>
      <h1>{profile.displayName}</h1>
      {profile.primarySpecialty && <p className="research-identity-title">{profile.primarySpecialty.label}</p>}
      <p className="research-muted"><Level level={profile.level} />
        {profile.handle && <span>@{profile.handle}</span>}
        {profile.memberSince && <span>Membro desde {dateLabel(profile.memberSince, { month: 'long', year: 'numeric' })}</span>}
        <span>{follow.followers} {follow.followers === 1 ? 'seguidor' : 'seguidores'}</span>
      </p>
      {profile.bio && <p>{profile.bio}</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
    </div>
    {profile.isYou && !preview && <Link className="secondary-button" to="/perfil">Editar meu perfil</Link>}
    {!profile.isYou && !preview && <button type="button" className="secondary-button" disabled={busy} aria-pressed={follow.following} onClick={() => void toggleFollow()}>
      <UserPlus size={17} aria-hidden="true" /> {follow.following ? 'Deixar de seguir' : 'Seguir pesquisador'}
    </button>}
  </header>
}

export function ResearcherPerformancePage() {
  const { data, loading, error, refresh } = useResearcherData<ResearcherProfile>(`${researcherPath}/me`)
  return <main className="page-shell researcher-page">
    <header className="page-heading heading-with-action"><div><h1>Meu desempenho</h1><p>Acompanhe suas contribuições confirmadas, suas competências e seus próximos marcos.</p></div>
      <Link className="secondary-button" to="/contributions">Ver minhas contribuições</Link>
    </header>
    {loading && <p role="status">Calculando seu progresso…</p>}
    {error && <LoadError error={error} refresh={refresh} />}
    {data && <ResearcherContent profile={data} own />}
  </main>
}

function ResearcherContent({ profile, own = false }: { profile: ResearcherProfile; own?: boolean }) {
  const featured = profile.achievements.filter(item => item.featured && item.earnedAt)
  return <div className="researcher-content">
    <div>
      {(own || !!profile.specialties.length) && <section className="research-panel"><h2>Áreas de especialização</h2>
        {profile.specialties.length ? <ul className="research-list">{profile.specialties.map(item => <li key={item.key}>
          <strong>{item.label} {item.primary && <span className="badge">Principal</span>}</strong><small>{item.evidenceCount} {item.evidenceCount === 1 ? 'contribuição com evidência' : 'contribuições com evidência'}</small>
        </li>)}</ul> : <p className="research-muted">Nenhuma especialização demonstrada ainda.</p>}
      </section>}
      {!!profile.metrics.length && <section className="research-panel"><h2>Contribuições confirmadas</h2>
        <Metrics metrics={profile.metrics} />
      </section>}
      {(own || !!profile.achievements.length) && <section className="research-panel"><h2>Conquistas</h2>
        {!!featured.length && <Achievements items={featured} featured />}
        {profile.achievements.length !== featured.length || !featured.length ? <Achievements items={profile.achievements.filter(item => !item.featured || !item.earnedAt)} /> : null}
      </section>}
      {!!profile.patronages.length && <section className="research-panel"><h2>Reconhecimento territorial</h2><ul className="research-list">
        {profile.patronages.map(item => <li key={item.placeId}><PatronageEntry item={item} /></li>)}
      </ul></section>}
    </div>
    <div>
      {(profile.accuracy || own) && <section className="research-panel"><h2>Precisão de leitura</h2><AccuracySummary accuracy={profile.accuracy} detailed /></section>}
      {(profile.participation || own) && <section className="research-panel"><h2>Participação</h2><Participation participation={profile.participation} /></section>}
      {!!profile.nextMilestones.length && <section className="research-panel"><h2>Próximos marcos</h2>{profile.nextMilestones.map(item => <MilestoneProgress key={item.key} item={item} />)}</section>}
      {profile.interests.length > 0 && <section className="research-panel"><h2>Tenho interesse em</h2><ul className="research-list">
        {profile.interests.map(interest => <li key={interest}>{interest}</li>)}
      </ul></section>}
      {profile.community && <section className="research-panel"><h2><MessageSquare size={18} aria-hidden="true" /> Na comunidade</h2>
        <Metrics metrics={[
          { key: 'discussions', label: 'Discussões criadas', count: profile.community.discussions },
          { key: 'helpfulAnswers', label: 'Respostas úteis', count: profile.community.helpfulAnswers },
          { key: 'solvedQuestions', label: 'Perguntas resolvidas', count: profile.community.solvedQuestions },
        ]} />
        <Link className="research-text-link" to={`/comunidade?autor=${profile.userId}`}>Ver discussões públicas <ChevronRight size={16} aria-hidden="true" /></Link>
      </section>}
    </div>
  </div>
}

function Metrics({ metrics }: Pick<ResearcherProfile, 'metrics'>) {
  return <dl className="researcher-metrics">{metrics.map(item => <div key={item.key}>
    <dt>{item.label}</dt><dd>{numberLabel(item.count)}</dd>
  </div>)}</dl>
}

function PatronageEntry({ item }: { item: Patronage }) {
  const criteria = typeof item.criteria === 'string' ? item.criteria : undefined
  const { record_coverage, books_worked, records_validated, periods } = item.contributions
  return <>
    <Link className="research-text-link" to={`/places?freguesia=${item.placeId}`}><MapPin size={16} aria-hidden="true" /> Patrono de {item.placeName}</Link>
    <p>Reconhecimento desde {dateLabel(item.earnedAt)}</p>
    {(typeof record_coverage === 'number' || typeof books_worked === 'number' || typeof records_validated === 'number') && <p className="research-muted">{[
      typeof record_coverage === 'number' ? `${numberLabel(record_coverage)}% dos registros de referência` : null,
      typeof books_worked === 'number' ? `${numberLabel(books_worked)} livros trabalhados` : null,
      typeof records_validated === 'number' ? `${numberLabel(records_validated)} registros validados` : null,
    ].filter(Boolean).join(' · ')}</p>}
    {Array.isArray(periods) && periods.length > 0 && periods.every(period => /^\d{3}$/.test(String(period))) && <p className="research-muted">Períodos trabalhados · {periods.map(period => `${period}0–${period}9`).join(', ')}</p>}
    {criteria && <small>{criteria}</small>}
    <Link className="research-text-link" to={`/places?freguesia=${item.placeId}#historical-patronage`}>Ver critérios e contribuições <ChevronRight size={16} aria-hidden="true" /></Link>
  </>
}

export function Achievements({ items, featured = false }: { items: Achievement[]; featured?: boolean }) {
  if (!items.length) return <p className="research-muted">Nenhuma conquista nesta coleção.</p>
  const groups = new Map<string, Achievement[]>()
  for (const item of items) {
    const family = featured ? 'Em destaque' : families[item.family] ?? item.family
    const collection = groups.get(family) ?? []
    collection.push(item)
    groups.set(family, collection)
  }
  return <div className="research-achievements">{Array.from(groups, ([family, collection]) => <section key={family}>
    <h3>{family}</h3><ul>{collection.map(item => <li key={item.key}>
      {featured ? <Star size={21} aria-hidden="true" /> : item.earnedAt ? <Award size={21} aria-hidden="true" /> : <Bookmark size={20} aria-hidden="true" />}
      <div>{item.earnedAt ? <strong>{item.title}</strong> : <MilestoneProgress item={item} />}
        <p>{item.description}</p>{item.earnedAt && <small>Conquistada em <time dateTime={item.earnedAt}>{dateLabel(item.earnedAt)}</time></small>}</div>
    </li>)}</ul>
  </section>)}</div>
}

export function ResearcherProfileSettings() {
  const { data, loading, error, refresh } = useResearcherData<ResearcherProfile>(`${researcherPath}/me`)
  return <section id="identidade-publica" className="research-panel" aria-labelledby="identidade-publica-title">
    <h2 id="identidade-publica-title">Identidade pública</h2>
    {loading && <p role="status">Carregando preferências…</p>}
    {error && <LoadError error={error} refresh={refresh} />}
    {data?.settings && <Preferences profile={data} settings={data.settings} />}
  </section>
}

function Preferences({ profile, settings }: { profile: ResearcherProfile; settings: ResearcherSettings }) {
  const [form, setForm] = useState(settings)
  const [interests, setInterests] = useState(settings.interests.join('\n'))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState({ text: '', error: false })
  const achieved = profile.achievements.filter(item => item.earnedAt)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const interestsList = Array.from(new Set(interests.split('\n').map(item => item.trim()).filter(Boolean)))
    if (interestsList.length > 12 || interestsList.some(item => item.length > 60)) {
      setMessage({ text: 'Informe até 12 interesses, com até 60 caracteres cada.', error: true })
      return
    }
    setBusy(true)
    setMessage({ text: '', error: false })
    try {
      const saved = await updateResearcherSettings({ ...form, interests: interestsList })
      if (saved.settings) {
        setForm(saved.settings)
        setInterests(saved.settings.interests.join('\n'))
      }
      setMessage({ text: 'Preferências salvas.', error: false })
    } catch (reason) { setMessage({ text: (reason as Error).message, error: true }) }
    finally { setBusy(false) }
  }

  return <form className="research-profile-form" onSubmit={save}>
    <label>Visibilidade do perfil
      <select value={form.visibility} onChange={event => setForm({ ...form, visibility: event.target.value as ResearcherSettings['visibility'] })}>
        <option value="public">Visível para pesquisadores da plataforma</option><option value="private">Privado</option>
      </select>
    </label>
    <fieldset><legend>O que mostrar no perfil</legend>
      {([
        ['showBio', 'Biografia'], ['showContributions', 'Histórico e conquistas'], ['showProgress', 'Progresso para próximos marcos'],
      ] as const).map(([key, label]) => <label key={key}><input type="checkbox" checked={form[key]} onChange={event => setForm({ ...form, [key]: event.target.checked })} /> {label}</label>)}
    </fieldset>
    <label>Tenho interesse em <textarea value={interests} rows={3} maxLength={731} onChange={event => setInterests(event.target.value)} /><small>Um interesse por linha, até 12.</small></label>
    {!!profile.specialties.length && <label>Especialização principal <select value={form.primarySpecialtyKey ?? ''} onChange={event => setForm({ ...form, primarySpecialtyKey: event.target.value || null })}>
      <option value="">Sem especialização em destaque</option>{profile.specialties.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
    </select></label>}
    {!!achieved.length && <fieldset><legend>Conquistas em destaque (até 4)</legend>{achieved.map(item => {
      const checked = form.featuredAchievementKeys.includes(item.key)
      return <label key={item.key}><input type="checkbox" checked={checked} disabled={!checked && form.featuredAchievementKeys.length >= 4} onChange={event => setForm({ ...form,
        featuredAchievementKeys: event.target.checked ? [...form.featuredAchievementKeys, item.key] : form.featuredAchievementKeys.filter(key => key !== item.key),
      })} /> {item.title}</label>
    })}</fieldset>}
    {message.text && <p role={message.error ? 'alert' : 'status'} className={message.error ? 'form-error' : undefined}>{message.text}</p>}
    <div className="profile-edit-actions"><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Salvando…' : 'Salvar preferências'}</button>
      <Link className="secondary-button" to={`/pesquisadores/${profile.userId}?preview=1`}>Prévia do perfil público</Link>
    </div>
  </form>
}

function LoadError({ error, refresh }: { error: string; refresh: () => void }) {
  return <div className="research-panel" role="alert"><p>{error}</p><div><button type="button" className="secondary-button" onClick={refresh}>Tentar novamente</button></div></div>
}
