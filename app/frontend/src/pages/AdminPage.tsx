import { useEffect, useState } from 'react'
import { useAccount } from '../components/auth/AccountAccess'
import { Link } from 'react-router-dom'
import {
  createInvite, listInvites, listTrainingInterest, listWorkspaceAccounts, listWorkspaceChanges, revokeInvite,
  setAccountActive, setWorkspaceLevel, reviewWorkspaceLine, setWorkspaceContributionsPaused,
  type TrainingInterest, type WorkspaceAccount, type WorkspaceHistory, type WorkspaceInvite, type WorkspaceLevel,
} from '../services/dataService'

const levels = { videira: 'Videira', cacho: 'Cacho', vinho: 'Vinho' }

export function AdminPage() {
  const { admin, level } = useAccount()
  if (!admin) {
    return <main className="page-shell"><p role="alert">Esta página exige acesso de administrador.</p></main>
  }
  return <AccountManagement canReview={level === 'vinho'} />
}

function AccountManagement({ canReview }: { canReview: boolean }) {
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{ users: WorkspaceAccount[]; hasNext: boolean }>()
  const [error, setError] = useState('')
  const [savingId, setSavingId] = useState('')
  const [selected, setSelected] = useState<WorkspaceAccount>()
  const [inviteEmail, setInviteEmail] = useState('')

  useEffect(() => {
    let active = true
    listWorkspaceAccounts(page, query).then(data => {
      if (active) setResult(data)
    }).catch((error: Error) => {
      if (active) setError(error.message)
    })
    return () => { active = false }
  }, [page, query])

  function changePage(nextPage: number) {
    setError('')
    setResult(undefined)
    setSelected(undefined)
    setPage(nextPage)
  }

  async function updateAccount(account: WorkspaceAccount, save: () => Promise<WorkspaceAccount>) {
    setSavingId(account.id)
    setError('')
    try {
      const updated = await save()
      setResult(previous => previous && ({
        ...previous, users: previous.users.map(user => user.id === updated.id ? updated : user),
      }))
      setSelected(previous => previous?.id === updated.id ? updated : previous)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Não foi possível alterar o acesso.')
    } finally {
      setSavingId('')
    }
  }

  return (
    <main className="page-shell">
      <section className="page-heading">
        <h1>Administração de usuários</h1>
        <Link className="secondary-button" to="/saiba-mais">Gerenciar artigos do Saiba Mais</Link>
        <p>Consulte o histórico por pessoa, revise transcrições e gerencie o acesso dos colaboradores.</p>
      </section>
      <div className="workspace-levels">
        {Object.entries(levels).map(([id, label]) => (
          <div className="workspace-level" key={id} data-level={id}>
            <div className="workspace-level-banner" aria-hidden="true" />
            <span className="workspace-level-icon" aria-hidden="true" /> {label}
          </div>
        ))}
      </div>
      <form className="filter-bar" onSubmit={event => {
        event.preventDefault()
        const next = search.trim()
        if (next === query && page === 1) return
        changePage(1)
        setQuery(next)
      }}>
        <label className="search-field">
          <input aria-label="Buscar por nome, e-mail ou ID" placeholder="Nome, e-mail ou ID da conta"
            value={search} maxLength={160} onChange={event => setSearch(event.target.value)} />
        </label>
        <button className="secondary-button" type="submit">Buscar</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!result && !error && <p role="status">Carregando contas…</p>}
      {result && (
        <div className="data-table">
          <table className="admin-accounts">
            <thead><tr><th scope="col">Conta</th><th scope="col">Nível</th><th scope="col">Contribuições</th><th scope="col">Acesso</th></tr></thead>
            <tbody>
              {result.users.map(account => (
                <tr key={account.id}>
                  <td><strong>{account.displayName ?? 'Sem nome cadastrado'}</strong><br />{account.email ?? account.id}</td>
                  <td>
                    <select aria-label={`Nível de ${account.email ?? account.id}`} value={account.level}
                      disabled={Boolean(savingId)}
                      onChange={event => {
                        const level = event.target.value as WorkspaceLevel
                        void updateAccount(account, () => setWorkspaceLevel(account.id, level))
                      }}>
                      {Object.entries(levels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                    </select>
                    {account.role === 'admin' && <span> · Administrador</span>}
                    {savingId === account.id && <span role="status"> Salvando…</span>}
                  </td>
                  <td><button className="secondary-button" type="button" onClick={() => setSelected(account)}>
                    Ver histórico ({account.changeCount})
                  </button>
                  {account.contributionsPaused && <span> · Pausadas</span>}
                  </td>
                  <td>{account.role === 'admin' ? 'Administrador' : <>
                    <span className={`badge ${account.active ? 'success' : 'outline'}`}>{account.active ? 'Ativa' : 'Desativada'}</span>{' '}
                    <button className="secondary-button" type="button" disabled={Boolean(savingId)}
                      onClick={() => {
                        if (account.active && !window.confirm(`Desativar ${account.email ?? 'esta conta'}? A pessoa deixa de conseguir entrar até ser reativada.`)) return
                        void updateAccount(account, () => setAccountActive(account.id, !account.active))
                      }}>{account.active ? 'Desativar' : 'Reativar'}</button>
                  </>}</td>
                </tr>
              ))}
              {!result.users.length && <tr><td colSpan={4}>Nenhuma conta nesta página.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {selected && <ChangeHistory key={selected.id} account={selected} canReview={canReview}
        accessBusy={Boolean(savingId)} close={() => setSelected(undefined)}
        changeContributionAccess={() => void updateAccount(selected, () => setWorkspaceContributionsPaused(selected.id, !selected.contributionsPaused))} />}
      {(page > 1 || result?.hasNext) && (
        <div className="filter-bar">
          <button className="secondary-button" type="button" disabled={page === 1 || Boolean(savingId)}
            onClick={() => changePage(page - 1)}>Anterior</button>
          <span>Página {page}</span>
          <button className="secondary-button" type="button" disabled={!result?.hasNext || Boolean(savingId)}
            onClick={() => changePage(page + 1)}>Próxima</button>
        </div>
      )}
      <InviteManagement email={inviteEmail} onEmail={setInviteEmail} />
      <InterestManagement onInvite={email => { setInviteEmail(email); document.getElementById('invites-title')?.scrollIntoView({ behavior: 'smooth' }) }} />
    </main>
  )
}

function ChangeHistory({ account, canReview, accessBusy, close, changeContributionAccess }: {
  account: WorkspaceAccount; canReview: boolean; accessBusy: boolean; close: () => void; changeContributionAccess: () => void
}) {
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<WorkspaceHistory>()
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const quality = result?.quality
  const reviews = new Map(result?.reviews.map(review => [`${review.change_id}:${review.line_id}`, review]))

  useEffect(() => {
    let active = true
    listWorkspaceChanges(account.id, page).then(data => {
      if (active) setResult(data)
    }).catch((error: Error) => {
      if (active) setError(error.message)
    })
    return () => { active = false }
  }, [account.id, page, reload])

  function changePage(next: number) {
    setResult(undefined)
    setError('')
    setPage(next)
  }

  return (
    <section className="section-block">
      <h2>Histórico de {account.displayName ?? account.email ?? account.id}</h2>
      <button className="secondary-button" type="button" onClick={close}>Fechar histórico</button>
      {canReview && account.role === 'contributor' && <button className="secondary-button" type="button"
        disabled={accessBusy} onClick={changeContributionAccess}>
        {account.contributionsPaused ? 'Retomar contribuições' : 'Pausar contribuições'}
      </button>}
      {result?.quality === null && <p>A revisão administrativa aguarda a migração 046.</p>}
      {quality && <p>{quality.reviewed
        ? <><strong>{new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 }).format(quality.accepted / quality.reviewed)}</strong> das linhas revisadas foram aceitas ({quality.accepted} de {quality.reviewed}).</>
        : 'Ainda não há linhas com revisão administrativa.'}</p>}
      {error && <p role="alert">{error}</p>}
      {!result && !error && <p role="status">Carregando histórico…</p>}
      {result?.entries.length === 0 && <p>Nenhum salvamento registrado.</p>}
      {result?.entries.map(entry => (
        <details key={entry.id}>
          <summary>{new Date(entry.created_at).toLocaleString('pt-BR')} · {entry.changes.length} anotações alteradas</summary>
          {entry.changes.map(change => {
            const original = lineText(change.before)
            const submitted = lineText(change.after)
            const review = reviews.get(`${entry.id}:${change.id}`)
            return (
            <details key={change.id}>
              <summary>{submitted && original !== submitted ? `Transcrição · ${submitted}` : `${change.before == null ? 'Adição' : change.after == null ? 'Remoção' : 'Edição'} · ${change.id}`}</summary>
              <p><Link to={`/viewer/${encodeURIComponent(entry.page_id)}?tab=transcription&annotation=${encodeURIComponent(change.id)}`} target="_blank" rel="noopener">Conferir imagem da página</Link></p>
              {submitted && original !== submitted ? <>
                {original && <p><strong>Leitura anterior</strong> {original}</p>}
                <p><strong>Leitura enviada</strong> {submitted}</p>
                {review
                  ? <p><strong>{review.submitted_text === review.reviewed_text ? 'Leitura confirmada' : 'Leitura corrigida'}</strong> {review.reviewed_text}</p>
                  : canReview && quality && account.role === 'contributor' && <LineReviewForm
                    submitted={submitted}
                    save={text => reviewWorkspaceLine(account.id, entry.id, change.id, text)}
                    onSaved={() => setReload(value => value + 1)}
                  />}
              </> : <pre className="workspace-change-diff">{JSON.stringify({ antes: change.before, depois: change.after }, null, 2)}</pre>}
            </details>
            )
          })}
        </details>
      ))}
      <button className="btn secondary" type="button" disabled={page === 1} onClick={() => changePage(page - 1)}>Anterior</button>
      <button className="btn secondary" type="button" disabled={!result?.hasNext} onClick={() => changePage(page + 1)}>Próxima</button>
    </section>
  )
}

function lineText(value: unknown) {
  if (!value || typeof value !== 'object') return undefined
  const annotation = value as { type?: string; corrected_text?: unknown }
  return annotation.type === 'line' && typeof annotation.corrected_text === 'string'
    ? annotation.corrected_text : undefined
}

function LineReviewForm({ submitted, save, onSaved }: {
  submitted: string; save: (text: string) => Promise<void>; onSaved: () => void
}) {
  const [text, setText] = useState(submitted)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <form onSubmit={async event => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await save(text.trim())
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar a revisão.')
      setBusy(false)
    }
  }}>
    <label>Leitura revisada<br />
      <textarea rows={3} value={text} onChange={event => setText(event.target.value)} maxLength={10000} required />
    </label>
    <button className="secondary-button" type="submit" disabled={busy || !text.trim()}>
      {busy ? 'Salvando…' : text.trim() === submitted ? 'Confirmar leitura' : 'Salvar leitura corrigida'}
    </button>
    {error && <p role="alert">{error}</p>}
  </form>
}

const inviteStatus: Record<WorkspaceInvite['status'], string> = { pending: 'Aguardando cadastro', used: 'Usado', revoked: 'Revogado', expired: 'Expirado' }

/** USR-01: convites de cadastro. O código aparece uma vez — copie e envie à pessoa. */
function InviteManagement({ email, onEmail }: { email: string; onEmail: (value: string) => void }) {
  const [days, setDays] = useState(14)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<WorkspaceInvite & { code: string; link: string }>()
  const [invites, setInvites] = useState<WorkspaceInvite[]>()
  const [copied, setCopied] = useState(false)
  const load = () => listInvites().then(setInvites).catch((reason: Error) => setError(reason.message))
  useEffect(() => { void load() }, [])

  async function submit() {
    setBusy(true); setError(''); setCopied(false)
    try { setCreated(await createInvite(email, days)); onEmail(''); await load() }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível criar o convite.') }
    finally { setBusy(false) }
  }
  async function revoke(invite: WorkspaceInvite) {
    if (!window.confirm(`Revogar o convite de ${invite.email}? O código deixa de funcionar.`)) return
    setError('')
    try { await revokeInvite(invite.id); await load() }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível revogar o convite.') }
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setCopied(true) } catch { setCopied(false) }
  }

  return <section className="admin-interest" aria-labelledby="invites-title">
    <h2 id="invites-title">Convites de cadastro</h2>
    <p>O cadastro só é aceito com convite. Cada convite vale para um e-mail, uma única vez, e expira no prazo escolhido. As contas começam no nível Videira.</p>
    <form className="filter-bar" onSubmit={event => { event.preventDefault(); void submit() }}>
      <label className="search-field"><input type="email" required aria-label="E-mail da pessoa convidada" placeholder="E-mail da pessoa convidada" value={email} onChange={event => onEmail(event.target.value)} /></label>
      <label>Validade <select value={days} onChange={event => setDays(Number(event.target.value))}>{[7, 14, 30, 60].map(d => <option key={d} value={d}>{d} dias</option>)}</select></label>
      <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Criando…' : 'Criar convite'}</button>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {created && <div className="contribution-card" role="status">
      <p><strong>Convite criado para {created.email}.</strong> Copie agora: o código não poderá ser visto de novo.</p>
      <p>Código: <code>{created.code}</code></p>
      <input aria-label="Link de cadastro com o convite" readOnly value={created.link} onFocus={event => event.target.select()} />
      <button className="secondary-button" type="button" onClick={() => void copy(created.link)}>{copied ? 'Link copiado' : 'Copiar link'}</button>
    </div>}
    {invites && invites.length > 0 && <div className="data-table"><table className="admin-accounts">
      <thead><tr><th scope="col">E-mail</th><th scope="col">Situação</th><th scope="col">Validade</th><th scope="col">Ações</th></tr></thead>
      <tbody>{invites.map(invite => <tr key={invite.id}>
        <td>{invite.email}</td>
        <td>{inviteStatus[invite.status]}{invite.usedAt ? ` em ${new Date(invite.usedAt).toLocaleDateString('pt-BR')}` : ''}</td>
        <td>{new Date(invite.expiresAt).toLocaleDateString('pt-BR')}</td>
        <td>{invite.status === 'pending' && <button className="secondary-button" type="button" onClick={() => void revoke(invite)}>Revogar</button>}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>
}

function InterestManagement({ onInvite }: { onInvite: (email: string) => void }) {
  const [page, setPage] = useState(0)
  const [result, setResult] = useState<{ entries: TrainingInterest[]; hasNext: boolean }>()
  const [error, setError] = useState('')

  useEffect(() => {
    if (!page) return
    let active = true
    listTrainingInterest(page).then(data => {
      if (active) setResult(data)
    }).catch((error: Error) => {
      if (active) setError(error.message)
    })
    return () => { active = false }
  }, [page])

  function changePage(nextPage: number) {
    setResult(undefined)
    setError('')
    setPage(nextPage)
  }

  return (
    <section className="admin-interest">
      <h2>Candidaturas para validar transcrições</h2>
      <p>Pessoas que se candidataram pelo site. Use «Convidar» para preparar o convite de cadastro.</p>
      <button className="secondary-button" type="button" onClick={() => changePage(page ? 0 : 1)} aria-expanded={page > 0}>
        {page ? 'Ocultar candidaturas' : 'Ver candidaturas'}
      </button>
      {error && <p className="form-error" role="alert">{error}</p>}
      {page > 0 && !result && !error && <p role="status">Carregando candidaturas…</p>}
      {result && (
        <div className="data-table">
          <table className="admin-accounts">
            <thead><tr><th scope="col">Nome</th><th scope="col">E-mail</th><th scope="col">Experiência</th><th scope="col">Recebida em</th><th scope="col">Ações</th></tr></thead>
            <tbody>
              {result.entries.map(entry => (
                <tr key={entry.email}>
                  <td>{entry.name}</td>
                  <td><a className="text-link" href={`mailto:${encodeURIComponent(entry.email)}`}>{entry.email}</a></td>
                  <td>{entry.experience || '—'}</td>
                  <td>{new Date(entry.submitted_at).toLocaleDateString('pt-BR')}</td>
                  <td><button className="secondary-button" type="button" onClick={() => onInvite(entry.email)}>Convidar</button></td>
                </tr>
              ))}
              {!result.entries.length && <tr><td colSpan={5}>Nenhuma candidatura nesta página.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {result && (page > 1 || result.hasNext) && (
        <div className="filter-bar">
          <button className="secondary-button" type="button" disabled={page === 1} onClick={() => changePage(page - 1)}>Anterior</button>
          <span>Página {page}</span>
          <button className="secondary-button" type="button" disabled={!result.hasNext} onClick={() => changePage(page + 1)}>Próxima</button>
        </div>
      )}
    </section>
  )
}
