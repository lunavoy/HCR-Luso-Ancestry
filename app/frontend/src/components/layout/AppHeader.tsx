import { NavigationToggle } from './AppSidebar'
import { useEffect, useState } from 'react'
import { Database } from 'lucide-react'
import { useAccount } from '../auth/AccountAccess'
import { pageTables } from '../../services/tableTrace'
import { Library, Archive, ChevronRight, CircleUserRound, House, MessagesSquare } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { StageNavigation } from '../stages/StageTabs'
import { STAGES } from '../../services/stageService'
import './module-navigation.css'

const labels: Record<string, string> = {
  workspace: 'Início',
  comunidade: 'Comunidade',
  pesquisadores: 'Pesquisadores',
  tutorial: 'Tutorial',
  contributions: 'Minha próxima contribuição',
  village: 'Vila dos antepassados',
  pericia: 'Perícia',
  qualidade: 'Qualidade da informação',
  pessoas: 'Identificar pessoas',
  'import-url': 'Importar por URL',
  'line-review': 'Correção de linhas',
  paleography: 'Verificação de caracteres',
  geografia: 'Geografia',
  map: 'Mapa',
  places: 'Cadastro de lugares',
  organization: 'Organização territorial',
  scribes: 'Padres e escribas',
  stats: 'Estatísticas',
  training: 'Treino HTR',
  missao: 'Minha missão',
  collections: 'Coleções',
  documents: 'Livros',
  annotations: 'Anotações',
  models: 'Modelos de IA',
  experiments: 'Experimentos de treinamento',
  settings: 'Configurações',
  admin: 'Administração',
  perfil: 'Meu perfil',
  import: 'Importar imagens',
  viewer: 'Editor de página',
}

const modules = [
  { label: 'Início', to: '/workspace', icon: House, paths: ['workspace', 'contributions', 'stats', 'meu-desempenho'] },
  { label: 'Acervo', to: '/documents', icon: Archive, paths: ['documents', 'collections', 'places', 'line-review', 'records', 'map'] },
  { label: 'Comunidade', to: '/comunidade', icon: MessagesSquare, paths: ['comunidade', 'pesquisadores'] },
  { label: 'Saiba Mais', to: '/saiba-mais', icon: Library, paths: ['saiba-mais', 'tutorial'] },
  { label: 'Conta', to: '/perfil', icon: CircleUserRound, paths: ['perfil', 'settings'] },
]

function TableMenu() {
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  const [, refresh] = useState(0)
  useEffect(() => {
    const update = () => refresh(n => n+1)
    window.addEventListener('workspace-tables',update)
    return () => window.removeEventListener('workspace-tables',update)
  }, [])
  const tables = pageTables(pathname)
  return <div className="admin-tables">
    <button className="secondary-button" aria-expanded={open} onClick={()=>setOpen(!open)}><Database size={16}/> Tabelas</button>
    {open && <aside><strong>Consultas desta página</strong>
      {!tables.length && <p>Nenhuma consulta registrada.</p>}
      {tables.map(name=><code key={name}>{name.startsWith('rpc:')?'Função · '+name.slice(4):'public.'+name}</code>)}
    </aside>}
  </div>
}

export function AppHeader({ navigationOpen = false, onToggleNavigation }: { navigationOpen?: boolean; onToggleNavigation?: () => void }) {
  const { admin } = useAccount()
  const [root, id, detail] = useLocation().pathname.split('/').filter(Boolean)
  const pageReading = root === 'lapidar' && id === 'pagina'
  const stage = STAGES.find(item => item.id === (root === 'etapas' ? id : root === 'viewer' ? 'segmentar' : root))?.id
  const stageView = root !== 'etapas' && stage !== undefined
  return <header className={`app-header${stageView ? '' : ' workspace-module-header'}`}>
    <NavigationToggle open={navigationOpen} onToggle={onToggleNavigation} />
    {stageView ? <div className="app-stage-navigation">
      <div id="workspace-stage-navigation" />
      <div className="app-stage-fallback"><StageNavigation stage={stage} target={{
        pageId: pageReading ? detail : root === 'viewer' || root === 'segmentar' ? id : undefined,
        recordId: (root === 'lapidar' && !pageReading) || root === 'contextualizar' ? id : undefined,
      }} /></div>
    </div> : <nav className="workspace-modules" aria-label="Módulos do aplicativo">
      {modules.map(({ label, to, icon: Icon, paths }) => <Link className="workspace-module" key={to} to={to} aria-current={paths.includes(root) ? 'page' : undefined}>
        <Icon size={17} aria-hidden="true" /><span>{label}</span>
      </Link>)}
    </nav>}
    {admin && <TableMenu key={root + id + detail}/>}
  </header>
}

export function PageBreadcrumbs() {
  const [root, id, detail] = useLocation().pathname.split('/').filter(Boolean)
  if (!root || !labels[root] || root === 'viewer') return null
  if (root === 'pessoas' && id) return <nav className="page-breadcrumbs" aria-label="Navegação do perfil">
    <Link to="/pessoas">{labels.pessoas}</Link>
    <ChevronRight size={14} aria-hidden="true" />
    {detail === 'arvore' ? <>
      <Link to={`/pessoas/${id}`}>Perfil</Link><ChevronRight size={14} aria-hidden="true" />
      <strong aria-current="page">Árvore</strong>
    </> : <strong aria-current="page">Perfil</strong>}
  </nav>
  if (!id) return null
  return <nav className="page-breadcrumbs" aria-label="Localização na aplicação">
    {['documents', 'collections', 'paleography', 'comunidade', 'pesquisadores'].includes(root)
      ? <Link to={`/${root}`}>{labels[root]}</Link>
      : <strong aria-current="page">{labels[root]}</strong>}
    {labels[id] && <><ChevronRight size={14} aria-hidden="true" /><strong aria-current="page">{labels[id]}</strong></>}
  </nav>
}
