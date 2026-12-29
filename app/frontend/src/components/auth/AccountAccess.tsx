import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Link, matchPath, Navigate, useLocation } from 'react-router-dom'
import { requestApi, type WorkspaceLevel } from '../../services/dataService'
import { getAuthClient } from '../../services/authClient'
import type { NameDisplay } from '../../utils/personNames'

interface Account {
  level: WorkspaceLevel
  admin: boolean
  tutorialCompleted: boolean
  contributionsPaused: boolean
  /** Livro em que a pessoa escolheu participar (orienta a próxima tarefa). */
  bookId: string | null
  nameDisplay: NameDisplay
  displayName?: string
  avatarUrl?: string | null
}

interface AccountActions {
  tutorialRequired: boolean
  finishTutorial: () => Promise<void>
  chooseBook: (documentId: string | null) => Promise<void>
  chooseNameDisplay: (nameDisplay: NameDisplay) => Promise<void>
  /** O perfil mudou nome ou foto: atualiza o cabeçalho sem recarregar. */
  updateIdentity: (identity: { displayName: string; avatarUrl: string | null }) => void
}

export const PAUSED_TUTORIAL_PATH = '/tutorial/pausado'
export const canVisitBeforeTutorial = (path: string) => [
  '/minha-arvore', '/workspace', '/tutorial/*', '/aprender', '/saiba-mais', '/comunidade/*', '/pesquisadores/*',
  '/perfil', '/meu-desempenho', '/documents', '/documents/:documentId',
].some(pattern => matchPath(pattern, path) != null)

const AccountContext = createContext<(Account & AccountActions) | null>(null)
export const useOptionalAccount = () => useContext(AccountContext)

export function useAccount() {
  const account = useContext(AccountContext)
  if (!account) throw new Error('Contexto da conta indisponível')
  return account
}

export function useAccountAccess() {
  const { admin, level } = useAccount()
  return { admin, canImport: admin || level !== 'videira', canValidate: admin || level === 'vinho' }
}

export function AccountAccess({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<Account>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const location = useLocation()

  useEffect(() => {
    const controller = new AbortController()
    requestApi('/account', { signal: controller.signal })
      .then((profile: Account) => { if (!controller.signal.aborted) setAccount({ ...profile, bookId: profile.bookId ?? null, nameDisplay: profile.nameDisplay ?? 'historical' }) })
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message) })
    return () => controller.abort()
  }, [attempt])

  if (error) return <main className="route-loading">
    <p role="alert">{error}</p>
    <button className="secondary-button" onClick={() => { setError(''); setAttempt(value => value + 1) }}>Tentar novamente</button>
    <Link to="/site/" reloadDocument>Voltar ao site</Link>
    <button className="secondary-button" onClick={() => { void getAuthClient().then(client => client.auth.signOut({ scope: 'local' })) }}>Sair da conta</button>
  </main>
  if (!account) return <div className="route-loading" role="status">Carregando sua conta…</div>
  const tutorialRequired = !account.admin && account.level === 'videira' && !account.tutorialCompleted
  const path = location.pathname.replace(/\/+$/, '').toLowerCase()
  if (tutorialRequired && !canVisitBeforeTutorial(path)) {
    return <Navigate to="/tutorial" replace />
  }

  async function finishTutorial() {
    await requestApi('/account/tutorial', { method: 'PUT' })
    setAccount(current => current && { ...current, tutorialCompleted: true })
  }

  async function chooseBook(documentId: string | null) {
    const result = await requestApi('/account/book', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ documentId }),
    }) as { bookId: string | null }
    setAccount(current => current && { ...current, bookId: result.bookId })
  }

  function updateIdentity(identity: { displayName: string; avatarUrl: string | null }) {
    setAccount(current => current && { ...current, ...identity })
  }

  async function chooseNameDisplay(nameDisplay: NameDisplay) {
    const result = await requestApi('/account/name-display', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nameDisplay }),
    }) as { nameDisplay: NameDisplay }
    setAccount(current => current && { ...current, nameDisplay: result.nameDisplay })
  }

  return <AccountContext.Provider value={{ ...account, tutorialRequired, finishTutorial, chooseBook, chooseNameDisplay, updateIdentity }}>{children}</AccountContext.Provider>
}
