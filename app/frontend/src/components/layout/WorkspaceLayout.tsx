import { matchPath, Navigate, Outlet, ScrollRestoration, useLocation, useNavigate } from 'react-router-dom'
import { useEffect, useState, type MouseEvent } from 'react'
import { DialogBackdrop } from '../ui/DialogBackdrop'
import { AppHeader, PageBreadcrumbs } from './AppHeader'
import { AppSidebar } from './AppSidebar'
import { WorkspaceStatusBanner } from './WorkspaceStatusBanner'
import { useAppStore } from '../../stores/useAppStore'
import { useSession } from '../auth/AuthProvider'
import { AccountAccess, canVisitBeforeTutorial, PAUSED_TUTORIAL_PATH, useAccount, useAccountAccess } from '../auth/AccountAccess'
import { ContributionProvider } from '../contributions/ContributionProvider'
import { NotificationProvider } from '../ui/Notifications'
import { ProgressNotices } from '../contributions/ProgressNotices'

export function WorkspaceLayout() {
  const session = useSession()
  const location = useLocation()
  if (!session) {
    const from = location.pathname + location.search + location.hash
    return <Navigate to="/login" replace state={{ from }} />
  }
  return <NotificationProvider><AccountAccess key={session.user.id}><ContributionProvider><ProgressNotices /><AuthenticatedWorkspace /></ContributionProvider></AccountAccess></NotificationProvider>
}

function AuthenticatedWorkspace() {
  const theme = useAppStore(state => state.theme)
  const loadWorkspace = useAppStore(state => state.loadWorkspace)
  const location = useLocation()
  const [navigationOpen, setNavigationOpen] = useState(false)
  useEffect(() => { setNavigationOpen(false) }, [location.pathname])
  useEffect(() => {
    if (!navigationOpen) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setNavigationOpen(false) }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [navigationOpen])
  const viewerMode = location.pathname.startsWith('/viewer/')

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  useEffect(() => { void loadWorkspace() }, [loadWorkspace])

  const { admin, canImport } = useAccountAccess()
  const { contributionsPaused, tutorialRequired } = useAccount()
  const navigate = useNavigate()
  const [tutorialPromptOpen, setTutorialPromptOpen] = useState(false)
  const tutorialPaused = Boolean(matchPath(PAUSED_TUTORIAL_PATH, location.pathname))

  function confirmLeavingTutorial(event: MouseEvent<HTMLDivElement>) {
    if (!tutorialRequired || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!(link instanceof HTMLAnchorElement) || link.origin !== window.location.origin ||
        link.target || link.hasAttribute('download') ||
        canVisitBeforeTutorial(link.pathname) || link.pathname.startsWith('/site/')) return
    event.preventDefault()
    setTutorialPromptOpen(true)
  }
  const allowedPaths = [
    '/qualidade', '/pessoas', '/pessoas/:personId', '/pessoas/:personId/arvore',
    '/minha-arvore', '/workspace', '/tutorial', PAUSED_TUTORIAL_PATH, '/perfil', '/contributions', '/village', '/documents', '/documents/:documentId', '/viewer/:pageId', '/line-review', '/stats',
    '/aprender', '/saiba-mais', '/meu-desempenho', '/comunidade/*', '/pesquisadores/*', '/missao', '/geografia', '/map', '/places', '/segmentar/:pageId',
    '/etapas', '/etapas/:stage', '/lapidar/:recordId', '/contextualizar/:recordId',
    ...(canImport ? ['/import-url', '/paleography', '/paleography/:pageId'] : []),
  ]
  if (!admin && !allowedPaths.some(
    path => matchPath(path, location.pathname),
  )) return <Navigate to="/contributions" replace />

  return (
    <div onClickCapture={confirmLeavingTutorial} className={`workspace-shell ${viewerMode ? 'viewer-mode' : ''} ${navigationOpen ? 'navigation-open' : ''}`}>
      {navigationOpen && <button className="editor-navigation-backdrop" aria-label="Fechar menu principal" onClick={() => setNavigationOpen(false)} />}
      {navigationOpen && <AppSidebar onClose={() => setNavigationOpen(false)} onBlockedNavigation={tutorialRequired ? () => setTutorialPromptOpen(true) : undefined} />}
      <div className="workspace-column" inert={navigationOpen}>
        <AppHeader navigationOpen={navigationOpen} onToggleNavigation={() => setNavigationOpen(open => !open)} />
        {!viewerMode && <WorkspaceStatusBanner />}
        {contributionsPaused && <p className="contribution-notice" role="status">Suas contribuições estão pausadas pela administração.</p>}
        <PageBreadcrumbs />
        <Outlet context={{ requestTutorialDeferral: () => setTutorialPromptOpen(true) }} />
        {tutorialPromptOpen && tutorialRequired && <DialogBackdrop onDismiss={() => setTutorialPromptOpen(false)}>
          <section className="dialog confirm">
            <h2>{tutorialPaused ? 'Conclua o tutorial para acessar esta seção' : 'Deixar o tutorial para depois?'}</h2>
            <p>O treino apresenta as ferramentas de contribuição. Para continuar de onde parou, abra <strong>Saiba Mais</strong> e selecione <strong>Tutoriais</strong>.</p>
            <div className="tutorial-nav">
              <button className="primary-button" type="button" onClick={() => {
                setTutorialPromptOpen(false)
                if (tutorialPaused) navigate('/tutorial')
              }}>{tutorialPaused ? 'Retomar tutorial' : 'Continuar o tutorial'}</button>
              <button className="secondary-button" type="button" onClick={() => {
                setTutorialPromptOpen(false)
                if (!tutorialPaused) navigate('/workspace')
              }}>{tutorialPaused ? 'Voltar' : 'Pausar e fazer depois'}</button>
            </div>
          </section>
        </DialogBackdrop>}
        {/* Cada página nova abre no topo; voltar restaura a posição anterior. */}
        <ScrollRestoration />
      </div>
    </div>
  )
}
