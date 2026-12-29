import { lazy } from 'react'
import { createBrowserRouter, Navigate, redirect, useLocation, useSearchParams } from 'react-router-dom'
import { WorkspaceLayout } from './components/layout/WorkspaceLayout'
import { AuthPage } from './pages/AuthPage'
import { PAUSED_TUTORIAL_PATH } from './components/auth/AccountAccess'
import { PausedTutorialPage, TutorialPage } from './pages/TutorialPage'

const OverviewPage = lazy(() => import('./pages/OverviewPage').then(module => ({ default: module.OverviewPage })))
const CommunityPage = lazy(() => import('./pages/CommunityPage').then(module => ({ default: module.CommunityPage })))
const HelpPage = lazy(() => import('./pages/HelpPage'))
const ResearchersPage = lazy(() => import('./pages/ResearcherPage').then(module => ({ default: module.ResearchersPage })))
const PublicResearcherPage = lazy(() => import('./pages/ResearcherPage').then(module => ({ default: module.PublicResearcherPage })))
const ResearcherPerformancePage = lazy(() => import('./pages/ResearcherPage').then(module => ({ default: module.ResearcherPerformancePage })))
const ContributionsPage = lazy(() => import('./pages/ContributionsPage').then(module => ({ default: module.ContributionsPage })))
const CollectionsPage = lazy(() => import('./pages/CollectionsPage').then(module => ({ default: module.CollectionsPage })))
const CollectionDetailPage = lazy(() => import('./pages/CollectionDetailPage').then(module => ({ default: module.CollectionDetailPage })))
const DocumentsPage = lazy(() => import('./pages/DocumentsPage').then(module => ({ default: module.DocumentsPage })))
const DocumentDetailPage = lazy(() => import('./pages/DocumentDetailPage').then(module => ({ default: module.DocumentDetailPage })))
const ImportPage = lazy(() => import('./pages/ImportPage').then(module => ({ default: module.ImportPage })))
const UrlImportPage = lazy(() => import('./pages/UrlImportPage').then(module => ({ default: module.UrlImportPage })))
const PlaceholderPage = lazy(() => import('./pages/PlaceholderPage').then(module => ({ default: module.PlaceholderPage })))
const ViewerPage = lazy(() => import('./pages/ViewerPage').then(module => ({ default: module.ViewerPage })))
const GeographyPage = lazy(() => import('./pages/GeographyPage').then(module => ({ default: module.GeographyPage })))
const ScribesPage = lazy(() => import('./pages/ScribesPage').then(module => ({ default: module.ScribesPage })))
const FamilyPage = lazy(() => import('./pages/FamilyPage'))
const PersonProfilePage = lazy(() => import('./pages/PersonProfilePage').then(module => ({ default: module.PersonProfilePage })))
const PersonTreePage = lazy(() => import('./pages/PersonTreePage').then(module => ({ default: module.PersonTreePage })))
const StatsPage = lazy(() => import('./pages/StatsPage').then(module => ({ default: module.StatsPage })))
const AdminPage = lazy(() => import('./pages/AdminPage').then(module => ({ default: module.AdminPage })))
const MissionPage = lazy(() => import('./pages/MissionPage').then(module => ({ default: module.MissionPage })))
const TrainingPage = lazy(() => import('./pages/TrainingPage').then(module => ({ default: module.TrainingPage })))
const CurationPage = lazy(() => import('./pages/CurationPage').then(module => ({ default: module.CurationPage })))
const VillagePage = lazy(() => import('./pages/VillagePage').then(module => ({ default: module.VillagePage })))
const PaleographyPage = lazy(() => import('./pages/PaleographyPage').then(module => ({ default: module.PaleographyPage })))
const ProfilePage = lazy(() => import('./pages/ProfilePage').then(module => ({ default: module.ProfilePage })))
const CalibrationPage = lazy(() => import('./pages/CalibrationPage').then(module => ({ default: module.CalibrationPage })))
const StageHomePage = lazy(() => import('./pages/StageHomePage').then(module => ({ default: module.StageHomePage })))
const LapidarPage = lazy(() => import('./pages/LapidarPage').then(module => ({ default: module.LapidarPage })))
const ContextualizarPage = lazy(() => import('./pages/ContextualizarPage').then(module => ({ default: module.ContextualizarPage })))
const InformationQualityPage = lazy(() => import('./pages/InformationQualityPage').then(module => ({ default: module.InformationQualityPage })))
const PericiaPage = lazy(() => import('./pages/PericiaPage').then(module => ({ default: module.PericiaPage })))

// /places virou a aba Cadastro de Locais da Geografia; o redirect é client-side
// para preservar o state (contextPlaceRegistration) usado pelo Contextualizar.
function PlacesRedirect() {
  const location = useLocation()
  const [params] = useSearchParams()
  const next = new URLSearchParams({ aba: 'cadastro' })
  const section = params.get('aba')
  if (section === 'paroquias' || section === 'cemiterios') next.set('secao', section)
  if (params.get('freguesia')) next.set('unidade', params.get('freguesia')!)
  return <Navigate to={`/geografia?${next}`} state={location.state} replace />
}

// Data router (createBrowserRouter): necessário para useBlocker — o aviso
// de "sair sem salvar" do editor de página depende dele.
export const router = createBrowserRouter([
  { path: '/', element: <Navigate to="/workspace" replace /> },
  { path: 'arvore-publica', element: <FamilyPage guest /> },
  { path: 'login', element: <AuthPage key="login" /> },
  { path: 'cadastro', element: <AuthPage key="cadastro" register /> },
  {
    element: <WorkspaceLayout />,
    children: [
      { path: 'minha-arvore', element: <FamilyPage /> },
      { path: 'workspace', element: <OverviewPage /> },
      { path: 'saiba-mais', element: <HelpPage /> },
      { path: 'aprender', element: <Navigate replace to="/saiba-mais?aba=Tutoriais" /> },
      { path: 'comunidade', element: <CommunityPage /> },
      { path: 'comunidade/nova', element: <CommunityPage /> },
      { path: 'comunidade/:discussionId', element: <CommunityPage /> },
      { path: 'pesquisadores', element: <ResearchersPage /> },
      { path: 'pesquisadores/:userId', element: <PublicResearcherPage /> },
      { path: 'meu-desempenho', element: <ResearcherPerformancePage /> },
      { path: 'tutorial', element: <TutorialPage /> },
      { path: PAUSED_TUTORIAL_PATH, element: <PausedTutorialPage /> },
      { path: 'perfil', element: <ProfilePage /> },
      { path: 'contributions', element: <ContributionsPage /> },
      { path: 'village', element: <VillagePage /> },
      { path: 'missao', element: <MissionPage /> },
      { path: 'collections', element: <CollectionsPage /> },
      { path: 'collections/:collectionId', element: <CollectionDetailPage /> },
      { path: 'line-review', element: <DocumentsPage review /> },
      { path: 'documents', element: <DocumentsPage /> },
      { path: 'documents/:documentId', element: <DocumentDetailPage /> },
      { path: 'import/:documentId', element: <ImportPage /> },
      { path: 'import-url', element: <UrlImportPage /> },
      { path: 'viewer/:pageId', element: <ViewerPage /> },
      // Etapas de primeiro nível: Segmentar (página), Lapidar e Contextualizar (registro).
      { path: 'etapas', element: <StageHomePage /> },
      { path: 'etapas/:stage', element: <StageHomePage /> },
      { path: 'segmentar/:pageId', element: <ViewerPage /> },
      { path: 'lapidar/:recordId', element: <LapidarPage /> },
      { path: 'lapidar/pagina/:pageId', element: <Navigate to="/etapas/lapidar" replace /> },
      { path: 'contextualizar/:recordId', element: <ContextualizarPage /> },
      { path: 'qualidade', element: <InformationQualityPage /> },
      { path: 'paleography', element: <PaleographyPage /> },
      { path: 'paleography/:pageId', element: <PaleographyPage /> },
      { path: 'calibragem', element: <CalibrationPage /> },
      { path: 'pericia', element: <PericiaPage /> },
      { path: 'pericia/:pageId', element: <PericiaPage /> },
      { path: 'records/:recordId', loader: ({ params }) => redirect(`/contextualizar/${params.recordId}`) },
      { path: 'validation', loader: () => redirect('/etapas/contextualizar?situacao=pendentes') },
      { path: 'geografia', element: <GeographyPage /> },
      { path: 'map', loader: ({ request }) => {
        const params = new URL(request.url).searchParams
        const next = new URLSearchParams({ aba: 'atlas' })
        if (params.get('mission')) next.set('mission', params.get('mission')!)
        return redirect(`/geografia?${next}`)
      } },
      { path: 'pessoas', element: <PersonProfilePage /> },
      { path: 'pessoas/:personId', element: <PersonProfilePage /> },
      { path: 'pessoas/:personId/arvore', element: <PersonTreePage /> },
      { path: 'places', element: <PlacesRedirect /> },
      { path: 'organization', loader: ({ request }) => {
        const params = new URL(request.url).searchParams
        const next = new URLSearchParams({ aba: 'ficha' })
        if (params.get('place')) next.set('unidade', params.get('place')!)
        return redirect(`/geografia?${next}`)
      } },
      { path: 'scribes', element: <ScribesPage /> },
      { path: 'stats', element: <StatsPage /> },
      { path: 'training', element: <TrainingPage /> },
      { path: 'curadoria', element: <CurationPage /> },
      { path: 'admin', element: <AdminPage /> },
      { path: 'models', element: <PlaceholderPage page="models" /> },
      { path: 'experiments', element: <PlaceholderPage page="experiments" /> },
      { path: 'settings', element: <PlaceholderPage page="settings" /> },
      { path: '*', element: <Navigate replace to="/workspace" /> },
    ],
  },
])
