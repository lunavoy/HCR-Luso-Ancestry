import { Archive, ArrowDown, ArrowRight, ArrowUpRight, BookOpen, ChevronRight, ClipboardCheck, Feather, GitFork, GraduationCap, MessageCircle, MessagesSquare, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAccount, useAccountAccess } from '../components/auth/AccountAccess'
import { useSession } from '../components/auth/AuthProvider'
import { CommunityPreview } from '../components/community/CommunityPreview'
import { useContributions } from '../components/contributions/ContributionProvider'
import { HomePerformance } from '../components/profile/ResearcherPerformance'
import { getCurrentMission, type Mission } from '../services/missionService'
import { listPageDrafts, type PageDraft } from '../services/pageDrafts'
import { researcherPath, useResearcherData, type ResearcherSummary } from '../services/researcherService'
import { useAppStore } from '../stores/useAppStore'
import { contributionStages, contributionUrl } from '../types/contributions'
import { nextContribution } from '../utils/contributionProgress'
import { readTutorialStep } from '../utils/tutorialProgress'
import './research-workspace.css'

type Activity = {
  title: string
  description: string
  action: string
  to: string
  context?: string
  image?: string
  icon: typeof BookOpen
}

function currentGreeting() {
  const hour = new Date().getHours()
  if (hour < 5 || hour >= 18) return 'Boa noite'
  return hour < 12 ? 'Bom dia' : 'Boa tarde'
}

export function OverviewPage() {
  const session = useSession()!
  const { displayName, admin, bookId, contributionsPaused, tutorialRequired } = useAccount()
  const { canImport, canValidate } = useAccountAccess()
  const { summary, visits, error, refresh, syncNotice } = useContributions()
  const documents = useAppStore(state => state.documents)
  const pages = useAppStore(state => state.pages)
  const workspaceStatus = useAppStore(state => state.workspaceStatus)
  const { data: performance, error: performanceError, refresh: refreshPerformance } = useResearcherData<ResearcherSummary>(`${researcherPath}/me/summary`)
  const [mission, setMission] = useState<Mission | null>()
  const [drafts, setDrafts] = useState<PageDraft[]>()
  const [draftError, setDraftError] = useState(false)
  const [missionError, setMissionError] = useState(false)
  const canWork = !tutorialRequired && !contributionsPaused
  const userId = session.user.id

  useEffect(() => {
    if (!canWork) return
    void refresh()
    let active = true
    void listPageDrafts(userId).then(items => {
      if (active) setDrafts(items.sort((left, right) => right.savedAt.localeCompare(left.savedAt)))
    }).catch(() => { if (active) { setDraftError(true); setDrafts([]) } })
    void getCurrentMission().then(item => { if (active) setMission(item) }).catch(() => {
      if (active) { setMissionError(true); setMission(null) }
    })
    return () => { active = false }
  }, [canWork, refresh, userId])

  const eligiblePages = pages.filter(page => page.status !== 'processing')
  const pagesById = new Map(eligiblePages.map(page => [page.id, page]))
  const recent = visits.filter(visit => {
    const page = pagesById.get(visit.pageId)
    return page && page.workflowStatus !== 'completed' &&
      (visit.stage !== 'characters' || canImport) && (visit.stage !== 'validation' || canValidate)
  })
  const draft = drafts?.find(item => pagesById.has(item.pageId))
  const pending = summary && nextContribution(eligiblePages, summary.pages, recent, false, bookId)
  const tutorialStarted = readTutorialStep(userId, Number.MAX_SAFE_INTEGER) > 0
  const resolving = workspaceStatus === 'idle' || workspaceStatus === 'loading' ||
    drafts === undefined || mission === undefined || (!summary && !error)

  function pageContext(pageId: string) {
    const page = pagesById.get(pageId)
    const document = documents.find(item => item.id === page?.documentId)
    return [document?.title, document?.parish, page ? `Página ${page.pageNumber}` : undefined].filter(Boolean).join(' · ')
  }

  function nextActivity(): Activity | null {
    if (tutorialRequired) return {
      title: tutorialStarted ? 'Retome seu tutorial' : 'Faça seu primeiro treino',
      description: 'Pratique a leitura de um manuscrito e conheça as ferramentas do acervo.',
      action: tutorialStarted ? 'Retomar tutorial' : 'Começar tutorial', to: '/tutorial', icon: GraduationCap,
    }
    if (contributionsPaused) return {
      title: 'Explore o acervo', description: 'Consulte livros paroquiais e encontre novas fontes para a sua pesquisa.',
      action: 'Abrir acervo', to: '/documents', icon: Archive,
    }
    if (draft) return {
      title: 'Recupere seu rascunho', description: 'Você tem alterações guardadas neste navegador para esta página.',
      context: pageContext(draft.pageId), image: pagesById.get(draft.pageId)?.imageUrl,
      action: 'Abrir rascunho', to: `/viewer/${draft.pageId}`, icon: Feather,
    }
    if (mission?.status === 'active') return {
      title: 'Continue sua missão', description: `Etapa ${mission.step} de 6 · ${mission.step_label}`,
      context: [mission.document.title, mission.village.name, mission.page.number == null ? null : `Página ${mission.page.number}`].filter(Boolean).join(' · '),
      image: pagesById.get(mission.page.id)?.imageUrl,
      action: 'Retomar missão', to: '/missao', icon: Sparkles,
    }
    if (resolving) return null
    const lastVisit = recent[0]
    if (lastVisit) return {
      title: 'Continue de onde parou', description: contributionStages.find(item => item.id === lastVisit.stage)?.label ?? 'Volte à última página aberta.',
      context: pageContext(lastVisit.pageId), image: pagesById.get(lastVisit.pageId)?.imageUrl,
      action: 'Retomar trabalho', to: contributionUrl(lastVisit), icon: BookOpen,
    }
    if (pending) {
      const stage = contributionStages.find(item => item.id === pending.stage)!
      return {
        title: visits.length || summary?.stats.pagesContributed ? 'Abra sua próxima tarefa' : 'Comece sua primeira contribuição',
        description: stage.label, context: pageContext(pending.pageId), image: pagesById.get(pending.pageId)?.imageUrl,
        action: 'Abrir tarefa', to: contributionUrl(pending), icon: pending.stage === 'lines' ? ClipboardCheck : Feather,
      }
    }
    if ((!visits.length && !summary?.stats.pagesContributed) || workspaceStatus === 'error' || error) return {
      title: 'Comece uma pesquisa no acervo', description: 'Escolha um livro paroquial e consulte as imagens disponíveis.',
      action: 'Explorar livros', to: '/documents', icon: Archive,
    }
    return {
      title: 'Compartilhe o que descobriu', description: 'Troque referências e ajude outros pesquisadores a interpretar os documentos.',
      action: 'Explorar discussões', to: '/comunidade', icon: MessagesSquare,
    }
  }

  const activity = nextActivity()
  const firstName = displayName && displayName !== 'Colaborador(a)' ? displayName.trim().split(/\s+/)[0] : undefined
  return <main className="page-shell research-home">
    <header className="research-home-heading">
      <div><h1>{currentGreeting()}{firstName ? `, ${firstName}` : ''}.</h1><p>Cada leitura ajuda a preservar uma história.</p></div>
      <a className="research-text-link home-jump" href="#home-community">Ir para a comunidade <ArrowDown size={16} aria-hidden="true" /></a>
    </header>
    <div className="research-home-grid">
      <div className="research-home-main">
        <section className="home-activity" aria-labelledby="home-activity-title">
          <div className="home-activity-content">
            <p className="home-activity-kicker">{activity && <activity.icon size={17} aria-hidden="true" />} Minha próxima atividade</p>
            {activity ? <>
              <h2 id="home-activity-title">{activity.title}</h2>
              {activity.context && <p className="home-activity-context">{activity.context}</p>}
              <p>{activity.description}</p>
              <Link className="primary-button home-activity-cta" to={activity.to}>{activity.action}<ArrowRight size={17} aria-hidden="true" /></Link>
            </> : <h2 id="home-activity-title" role="status">Procurando sua próxima tarefa…</h2>}
          </div>
          {activity?.image && <img className="home-activity-folio" key={activity.image} src={activity.image} alt="" onError={event => { event.currentTarget.hidden = true }} />}
        </section>
        {canWork && (error || syncNotice || draftError || missionError) && <div className="home-task-status" role={error ? 'alert' : 'status'}>
          {error && <div>{error} <button type="button" className="btn quiet small" onClick={() => void refresh()}>Tentar novamente</button></div>}
          {syncNotice && <p>{syncNotice}</p>}
          {draftError && <p>Rascunhos deste navegador indisponíveis.</p>}
          {missionError && <p>Não foi possível consultar sua missão. <Link to="/missao">Abrir minhas missões</Link></p>}
        </div>}
        <nav className="home-quick-actions" aria-label="Outras atividades">
          <Link to="/documents"><Archive size={19} aria-hidden="true" /> Livros do acervo <ChevronRight size={16} aria-hidden="true" /></Link>
          {canWork && pending?.stage === 'lines'
            ? <Link to="/etapas/lapidar"><ClipboardCheck size={19} aria-hidden="true" /> Ajudar na revisão <ChevronRight size={16} aria-hidden="true" /></Link>
            : <Link to="/saiba-mais?aba=Tutoriais"><BookOpen size={19} aria-hidden="true" /> Guias de leitura <ChevronRight size={16} aria-hidden="true" /></Link>}
          <Link to="/comunidade?filtro=sem-resposta"><MessageCircle size={19} aria-hidden="true" /> Ajudar em uma dúvida <ChevronRight size={16} aria-hidden="true" /></Link>
        </nav>
        <div id="home-community"><CommunityPreview readOnly={contributionsPaused} /></div>
      </div>
      <aside className="research-home-side" aria-label="Desempenho pessoal e canais da comunidade">
        <HomePerformance summary={performance} error={performanceError} onRetry={refreshPerformance} />
        <CommunityChannels />
      </aside>
    </div>
    {!tutorialRequired && !contributionsPaused && admin && <Link className="research-text-link" to="/contributions">Visão detalhada do trabalho no acervo <ChevronRight size={16} aria-hidden="true" /></Link>}
  </main>
}

function CommunityChannels() {
  return <section className="home-side-panel home-channels" aria-labelledby="home-channels">
    <h2 id="home-channels">Canais oficiais</h2>
    <a href="https://discord.gg/YRbHSQ8wJX" target="_blank" rel="noreferrer"><MessagesSquare size={19} aria-hidden="true" /><span className="home-channel-label"><strong>Discord</strong><small>Converse com outros pesquisadores.</small></span><ArrowUpRight size={15} aria-hidden="true" /><span className="visually-hidden">Abre em uma nova aba</span></a>
    <a href="https://github.com/lunavoy/HCR-Luso-Ancestry" target="_blank" rel="noreferrer"><GitFork size={19} aria-hidden="true" /><span className="home-channel-label"><strong>GitHub</strong><small>Acompanhe o código do projeto.</small></span><ArrowUpRight size={15} aria-hidden="true" /><span className="visually-hidden">Abre em uma nova aba</span></a>
  </section>
}
