import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import {
  Award, BookOpen, Camera, CreditCard, Eye, KeyRound, Lock, LogOut, Mail, MapPin,
  Pencil, Settings as SettingsIcon, ShieldAlert, Trash2, Users,
} from 'lucide-react'
import { useAccount } from '../components/auth/AccountAccess'
import { usePublicCode } from '../components/auth/AuthProvider'
import { Avatar } from '../components/profile/Avatar'
import { AvatarCropDialog } from '../components/profile/AvatarCropDialog'
import { notifyProgressKey, useNotifications, writeMark } from '../components/ui/Notifications'
import { getAuthClient } from '../services/authClient'
import { getProfile, removeAvatar, updateProfile, uploadAvatar, type OwnProfile } from '../services/profileService'
import { researcherPath, useResearcherData, type ResearcherProfile } from '../services/researcherService'
import { useAppStore } from '../stores/useAppStore'
import type { NameDisplay } from '../utils/personNames'
import { Achievements, ResearcherProfileSettings } from './ResearcherPage'
import './profile.css'

const STAT_LABELS: [string, string, string][] = [
  ['confirmedLines', 'Linhas confirmadas', 'Leituras conferidas por você, na versão atual.'],
  ['pagesContributed', 'Páginas com participação', 'Páginas onde você salvou trabalho.'],
  ['geometriesAdjusted', 'Contornos trabalhados', 'Áreas, linhas e palavras ajustadas.'],
  ['wordsWorked', 'Palavras trabalhadas', 'Leituras ou papéis atribuídos a palavras.'],
  ['doubtsMarked', 'Dúvidas sinalizadas', 'Marcar incerteza também ajuda.'],
  ['awaitingSecondReading', 'Aguardando segunda leitura', 'Confirmadas por você; falta outra pessoa.'],
]

const TABS = [
  { id: 'activity', label: 'Atividade', icon: BookOpen },
  { id: 'badges', label: 'Conquistas', icon: Award },
  { id: 'books', label: 'Livros', icon: BookOpen },
  { id: 'followers', label: 'Seguidores', icon: Users },
] as const
type TabId = typeof TABS[number]['id']

export function ProfilePage() {
  const publicCode = usePublicCode()
  const { hash } = useLocation()
  const [profile, setProfile] = useState<OwnProfile>()
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [tab, setTab] = useState<TabId>('activity')
  const [photo, setPhoto] = useState<File>()
  const [busy, setBusy] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const { notify } = useNotifications()
  const { updateIdentity } = useAccount()

  useEffect(() => {
    getProfile().then(setProfile).catch((reason: Error) => setError(reason.message))
  }, [])
  useEffect(() => {
    if (!profile) return
    writeMark(notifyProgressKey(profile.userId), profile.preferences.notifyProgress ? 'on' : 'off')
    updateIdentity({ displayName: profile.displayName, avatarUrl: profile.avatarUrl })
  }, [profile]) // eslint-disable-line react-hooks/exhaustive-deps

  const profileLoaded = !!profile
  useEffect(() => {
    if (profileLoaded && ['#settings-title', '#identidade-publica'].includes(hash)) document.getElementById(hash.slice(1))?.scrollIntoView()
  }, [hash, profileLoaded])

  async function savePhoto(image: Blob) {
    setBusy(true)
    try {
      setProfile(await uploadAvatar(image))
      setPhoto(undefined)
      notify({ id: 'avatar', title: 'Foto de perfil atualizada' })
    } catch (reason) {
      notify({ id: 'avatar', title: 'Não foi possível salvar a foto', body: reason instanceof Error ? reason.message : undefined })
    } finally {
      setBusy(false)
    }
  }
  async function deletePhoto() {
    if (!window.confirm('Remover a foto de perfil? Suas iniciais aparecem no lugar.')) return
    try { setProfile(await removeAvatar()) } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível remover a foto.') }
  }

  if (error && !profile) return <main className="page-shell"><p className="form-error" role="alert">{error}</p></main>
  if (!profile) return <main className="page-shell"><p role="status">Carregando seu perfil…</p></main>

  return <main className="page-shell profile-page">
    {/* 1. Identidade, contato e ações principais: tudo visível sem rolar. */}
    <section className="card profile-hero" aria-labelledby="profile-name">
      <div className="profile-cover" aria-hidden="true" />
      <div className="profile-hero-body">
        <div className="profile-photo">
          <Avatar name={profile.displayName} url={profile.avatarUrl} size="xl" />
          <button type="button" className="icon-button profile-photo-button" onClick={() => fileInput.current?.click()} aria-label="Alterar foto de perfil" title="Alterar foto de perfil">
            <Camera size={16} aria-hidden="true" />
          </button>
          <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" hidden
            onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) setPhoto(file) }} />
        </div>
        {editing
          ? <EditProfile profile={profile} onCancel={() => setEditing(false)} onSaved={next => { setProfile(next); setEditing(false); notify({ id: 'profile', title: 'Alterações salvas' }) }} />
          : <div className="profile-identity">
            <h1 id="profile-name">{profile.displayName}</h1>
            {profile.displayName === 'Colaborador(a)' && <p className="profile-name-hint" role="note">Você ainda não disse como quer ser chamado(a).
              <button className="btn quiet small" type="button" onClick={() => setEditing(true)}>Definir meu nome</button></p>}
            <p className="profile-handle">@{profile.handle}</p>
            <p className="profile-meta">
              <span>ID público <code>{publicCode === null ? '…' : publicCode || 'indisponível'}</code></span>
              <Link className="research-text-link" to="/minha-arvore">Minha Árvore</Link>
            </p>
            <p className="profile-meta"><span className="badge">{profile.role}</span>
              {profile.memberSince && <span>Membro desde {new Date(profile.memberSince).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}</span>}</p>
            <ul className="profile-contact" aria-label="Seus contatos (privados)">
              <li><Mail size={15} aria-hidden="true" /> {profile.email ?? '—'}</li>
              <li><MapPin size={15} aria-hidden="true" /> {profile.location || <span className="profile-muted">Localidade não informada</span>}</li>
              <li className="profile-private"><Lock size={13} aria-hidden="true" /> Só você vê o e-mail e a localidade.</li>
            </ul>
          </div>}
        {!editing && <div className="profile-actions">
          <button className="primary-button" type="button" onClick={() => setEditing(true)}><Pencil size={15} aria-hidden="true" /> Editar perfil</button>
          <Link className="secondary-button" to={`/pesquisadores/${profile.userId}?preview=1`}><Eye size={15} aria-hidden="true" /> Ver como os outros me veem</Link>
          {profile.avatarUrl && <button className="btn quiet small" type="button" onClick={() => void deletePhoto()}>Remover foto</button>}
        </div>}
      </div>
    </section>

    {/* 2. Nível e sobre. */}
    <div className="profile-grid">
      <LevelCard profile={profile} />
      <section className="card profile-about" aria-labelledby="about-title">
        <h2 id="about-title">Sobre</h2>
        {profile.bio
          ? <p className="profile-bio">{profile.bio}</p>
          : <p className="profile-muted">Conte em poucas palavras quem você é e o que o traz aos registos antigos. Aparece no seu cartão público.</p>}
        <dl className="profile-facts">
          <div><dt>Função</dt><dd>{profile.role}</dd></div>
          <div><dt>Identificador</dt><dd>@{profile.handle}</dd></div>
        </dl>
        {!profile.bio && <button className="btn quiet small" type="button" onClick={() => setEditing(true)}>Escrever minha bio</button>}
      </section>
    </div>

    {/* 3. Atividade, conquistas, livros e seguidores. */}
    <section className="profile-tabs" aria-label="Atividade">
      <Tabs value={tab} onChange={setTab} />
      <div className="tab-content" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} tabIndex={0}>
        {tab === 'activity' && <Activity profile={profile} />}
        {tab === 'badges' && <Badges />}
        {tab === 'books' && <Books />}
        {tab === 'followers' && <Followers />}
      </div>
    </section>

    {/* 4. Configurações e privacidade, separadas; ações de alto risco no fim. */}
    <ResearcherProfileSettings />
    <SettingsPanel profile={profile} onProfile={setProfile} />

    {photo && <AvatarCropDialog file={photo} busy={busy} onCancel={() => setPhoto(undefined)} onConfirm={image => void savePhoto(image)} />}
  </main>
}

function EditProfile({ profile, onCancel, onSaved }: { profile: OwnProfile; onCancel: () => void; onSaved: (next: OwnProfile) => void }) {
  const [form, setForm] = useState({ displayName: profile.displayName, handle: profile.handle, bio: profile.bio, location: profile.location })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const changed = form.displayName !== profile.displayName || form.handle !== profile.handle || form.bio !== profile.bio || form.location !== profile.location
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm(current => ({ ...current, [key]: event.target.value }))

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!changed) return onCancel()
    setSaving(true); setError('')
    try { onSaved(await updateProfile(form)) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível salvar. As alterações continuam aqui.') }
    finally { setSaving(false) }
  }
  return <form className="profile-edit" onSubmit={submit} aria-labelledby="edit-title">
    <h1 id="edit-title" className="sr-only">Editar perfil</h1>
    <label>Como quer ser chamado(a)<input value={form.displayName} onChange={set('displayName')} required maxLength={80} autoComplete="nickname" /></label>
    <label>Identificador público
      <span className="profile-handle-field"><span aria-hidden="true">@</span><input value={form.handle} onChange={set('handle')} required minLength={3} maxLength={30} pattern="@?[a-zA-Z0-9][a-zA-Z0-9._]{1,28}[a-zA-Z0-9]" autoCapitalize="none" spellCheck={false} /></span>
      <small>3 a 30 letras, números, ponto ou _.</small>
    </label>
    <label>Sobre você <small>(público, até 500 caracteres)</small><textarea value={form.bio} onChange={set('bio')} maxLength={500} rows={3} /></label>
    <label>Localidade <small>(privada: só você vê)</small><input value={form.location} onChange={set('location')} maxLength={120} autoComplete="address-level2" /></label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="profile-edit-actions">
      <button className="primary-button" type="submit" disabled={saving || !changed}>{saving ? 'Salvando…' : changed ? 'Salvar alterações' : 'Sem alterações'}</button>
      <button className="secondary-button" type="button" disabled={saving} onClick={onCancel}>Cancelar</button>
    </div>
  </form>
}

function LevelCard({ profile }: { profile: OwnProfile }) {
  const { progress } = profile
  return <section className="card profile-level" aria-labelledby="level-title">
    <h2 id="level-title">Nível da conta</h2>
    <div className="profile-level-head">
      <span className="workspace-level" data-level={progress.current.id}><span className="workspace-level-icon" aria-hidden="true" /> {progress.current.name}</span>
    </div>
    {profile.admin ? <p>Conta de administração.</p> : <p>A equipe avalia a precisão, a experiência e a consistência das contribuições para progredir de nível.</p>}
    <Link className="research-text-link" to="/meu-desempenho">Meu desempenho</Link>
  </section>
}

function Tabs({ value, onChange }: { value: TabId; onChange: (tab: TabId) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  function key(event: KeyboardEvent<HTMLDivElement>) {
    const index = TABS.findIndex(t => t.id === value)
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: TABS.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const target = (next + TABS.length) % TABS.length
    onChange(TABS[target].id)
    refs.current[target]?.focus()
  }
  return <div className="tabs" role="tablist" aria-label="Seções do perfil" onKeyDown={key}>
    {TABS.map(({ id, label, icon: Icon }, index) => <button key={id} ref={node => { refs.current[index] = node }} id={`tab-${id}`} role="tab" type="button"
      aria-selected={value === id} aria-controls={`panel-${id}`} tabIndex={value === id ? 0 : -1} onClick={() => onChange(id)}>
      <Icon size={15} aria-hidden="true" /> {label}
    </button>)}
  </div>
}

function Activity({ profile }: { profile: OwnProfile }) {
  if (!profile.stats) return <p className="profile-muted">As contagens não estão disponíveis agora. Tente de novo mais tarde.</p>
  return <div className="stats-grid">{STAT_LABELS.map(([key, label, hint]) => <div className="stat-card" key={key}>
    <div><span className="stat-label">{label}</span><strong className="stat-value">{(profile.stats?.[key] ?? 0).toLocaleString('pt-BR')}</strong><small>{hint}</small></div>
  </div>)}</div>
}

function Badges() {
  const { data, error, refresh } = useResearcherData<ResearcherProfile>(`${researcherPath}/me`)
  if (error) return <p role="alert">{error} <button type="button" className="btn quiet small" onClick={refresh}>Tentar novamente</button></p>
  if (!data) return <p role="status">Carregando conquistas…</p>
  return <Achievements items={data.achievements} />
}

function Books() {
  const { bookId } = useAccount()
  const documents = useAppStore(state => state.documents)
  const book = documents.find(d => d.id === bookId)
  return book
    ? <div className="card profile-book"><BookOpen size={20} aria-hidden="true" /><div><strong>{book.title}</strong><p className="profile-muted">Livro em que você participa. As próximas tarefas vêm daqui.</p></div>
      <Link className="primary-button" to={`/documents/${book.id}`}>Abrir livro</Link><Link className="secondary-button" to="/documents">Trocar livro</Link></div>
    : <div className="card profile-book"><p>Você ainda não escolheu um livro para participar.</p><Link className="primary-button" to="/documents">Escolher um livro</Link></div>
}

function Followers() {
  const { data, error, refresh } = useResearcherData<ResearcherProfile>(`${researcherPath}/me`)
  return <div className="card profile-soon-panel">
    <Users size={22} aria-hidden="true" />
    <div>{error ? <p role="alert">{error} <button type="button" className="btn quiet small" onClick={refresh}>Tentar novamente</button></p>
      : data ? <strong>{data.followers} {data.followers === 1 ? 'seguidor' : 'seguidores'}</strong> : <p role="status">Carregando seguidores…</p>}</div>
    <Link className="secondary-button" to="/pesquisadores">Encontrar pesquisadores</Link>
  </div>
}

function SettingsPanel({ profile, onProfile }: { profile: OwnProfile; onProfile: (next: OwnProfile) => void }) {
  const theme = useAppStore(state => state.theme)
  const toggleTheme = useAppStore(state => state.toggleTheme)
  const [saving, setSaving] = useState(false)
  const [savingName, setSavingName] = useState(false)
  const { nameDisplay, chooseNameDisplay } = useAccount()
  const { notify } = useNotifications()
  async function toggleNotices() {
    setSaving(true)
    try { onProfile(await updateProfile({ notifyProgress: !profile.preferences.notifyProgress })) } finally { setSaving(false) }
  }
  async function changeNameDisplay(value: NameDisplay) {
    setSavingName(true)
    try { await chooseNameDisplay(value) }
    catch (error) { notify({ title: error instanceof Error ? error.message : 'Não foi possível guardar a preferência.', tone: 'error' }) }
    finally { setSavingName(false) }
  }
  return <section className="profile-settings" aria-labelledby="settings-title">
    <h2 id="settings-title"><SettingsIcon size={20} aria-hidden="true" /> Configurações e privacidade</h2>
    <div className="profile-settings-grid">
      <section className="card" aria-labelledby="prefs-title">
        <h3 id="prefs-title">Preferências</h3>
        <SwitchRow label="Avisos de progresso" hint="Novo morador na vila e mudança de nível." checked={profile.preferences.notifyProgress} disabled={saving} onChange={() => void toggleNotices()} />
        <SwitchRow label="Tema escuro" hint="Guardado neste dispositivo." checked={theme === 'dark'} onChange={toggleTheme} />
        <label className="profile-switch-row">Nomes no acervo
          <select value={nameDisplay} disabled={savingName} onChange={event => void changeNameDisplay(event.target.value as NameDisplay)}>
            <option value="historical">Grafia histórica</option>
            <option value="standard">Grafia padronizada</option>
          </select>
        </label>
        <SwitchRow label="Resumo semanal por e-mail" hint="Em breve." checked={false} disabled onChange={() => {}} />
      </section>
      <section className="card" aria-labelledby="privacy-title">
        <h3 id="privacy-title">Privacidade</h3>
        <p>Escolha o que compartilhar na seção Identidade pública.</p>
        <p><Lock size={13} aria-hidden="true" /> E-mail, localidade e preferências ficam visíveis apenas para você.</p>
        <Link className="secondary-button" to="/perfil#identidade-publica">Gerir visibilidade do perfil</Link>
      </section>
      <Security />
      <section className="card profile-disabled" aria-labelledby="billing-title">
        <h3 id="billing-title"><CreditCard size={16} aria-hidden="true" /> Conta e cobrança <span className="badge outline">Em breve</span></h3>
        <p className="profile-muted">A participação no projeto é gratuita. Planos e cobrança não fazem parte da versão 1.0.</p>
        <button className="secondary-button" type="button" disabled>Gerir plano</button>
      </section>
    </div>
    <section className="card profile-danger" aria-labelledby="danger-title">
      <h3 id="danger-title"><ShieldAlert size={16} aria-hidden="true" /> Zona de risco</h3>
      <p>Excluir a conta apaga o seu perfil e o acesso. As correções já feitas continuam no acervo, sem o seu nome, porque fazem parte do histórico dos documentos.</p>
      <p className="profile-muted">Nesta versão, o pedido é feito à equipe do projeto (direito de eliminação do RGPD).</p>
      <button className="danger-button" type="button" disabled><Trash2 size={15} aria-hidden="true" /> Excluir minha conta</button>
    </section>
  </section>
}

function SwitchRow({ label, hint, checked, disabled, onChange }: { label: string; hint: string; checked: boolean; disabled?: boolean; onChange: () => void }) {
  const id = useMemo(() => `switch-${label.replace(/\W+/g, '-').toLowerCase()}`, [label])
  return <div className="profile-switch-row">
    <div><span id={id}>{label}</span><small>{hint}</small></div>
    <button type="button" role="switch" className="switch" aria-checked={checked} aria-labelledby={id} disabled={disabled} onClick={onChange} />
  </div>
}

function Security() {
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [state, setState] = useState<{ tone: 'ok' | 'error'; text: string }>()
  const [busy, setBusy] = useState(false)

  async function change(event: FormEvent) {
    event.preventDefault()
    if (password.length < 8) return setState({ tone: 'error', text: 'Use pelo menos 8 caracteres.' })
    if (password !== confirm) return setState({ tone: 'error', text: 'As duas senhas não são iguais.' })
    setBusy(true); setState(undefined)
    try {
      const { error } = await (await getAuthClient()).auth.updateUser({ password })
      if (error) throw error
      setPassword(''); setConfirm(''); setOpen(false)
      setState({ tone: 'ok', text: 'Senha alterada.' })
    } catch {
      setState({ tone: 'error', text: 'Não foi possível alterar a senha. Escolha uma senha mais forte ou entre de novo e tente outra vez.' })
    } finally { setBusy(false) }
  }
  async function signOutEverywhere() {
    if (!window.confirm('Sair de todos os dispositivos? Você precisará entrar de novo aqui também.')) return
    await (await getAuthClient()).auth.signOut({ scope: 'global' })
  }
  return <section className="card" aria-labelledby="security-title">
    <h3 id="security-title"><KeyRound size={16} aria-hidden="true" /> Segurança</h3>
    {open ? <form className="profile-edit" onSubmit={change}>
      <label>Nova senha<input type="password" autoComplete="new-password" minLength={8} value={password} onChange={e => setPassword(e.target.value)} required /></label>
      <label>Repita a nova senha<input type="password" autoComplete="new-password" minLength={8} value={confirm} onChange={e => setConfirm(e.target.value)} required /></label>
      <div className="profile-edit-actions"><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Salvando…' : 'Alterar senha'}</button><button className="secondary-button" type="button" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button></div>
    </form> : <button className="secondary-button" type="button" onClick={() => { setOpen(true); setState(undefined) }}>Alterar senha</button>}
    {state && <p className={state.tone === 'ok' ? 'profile-ok' : 'form-error'} role={state.tone === 'ok' ? 'status' : 'alert'}>{state.text}</p>}
    <button className="btn quiet small" type="button" onClick={() => void signOutEverywhere()}><LogOut size={14} aria-hidden="true" /> Sair de todos os dispositivos</button>
  </section>
}

