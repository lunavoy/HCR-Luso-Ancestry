import { useState } from 'react'
import { getAuthClient } from '../../services/authClient'
import { useAppStore } from '../../stores/useAppStore'
import {
  Library, Archive,
  BarChart3,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronDown,
  FileSearch,
  Feather,
  ScanText,
  LayoutDashboard,
  Link2,
  Globe,
  Network,
  Shield,
  FlaskConical,
  Church,
  ShieldCheck,
  CircleUserRound,
  MessagesSquare,
  Sparkles,
  Gauge,
  Scissors,
  Gem,
  Users,
  ListChecks,
  LogOut, Moon, Sun, Settings,
} from 'lucide-react'
import { useSession } from '../auth/AuthProvider'
import { Link, useLocation } from 'react-router-dom'
import { canVisitBeforeTutorial, useAccountAccess } from '../auth/AccountAccess'

const navigation = [
  { label: 'Início', links: [
    { to: '/workspace', label: 'Início', icon: LayoutDashboard },
    { to: '/minha-arvore', label: 'Minha Árvore', icon: Network },
    { to: '/contributions', label: 'Minhas contribuições', icon: FileSearch },
    { to: '/stats', label: 'Estatísticas', icon: BarChart3 },
    { to: '/saiba-mais', label: 'Saiba Mais', icon: Library, activePaths: ['/saiba-mais', '/tutorial'] },
  ] },
  { label: 'Comunidade', links: [
    { to: '/comunidade', label: 'Discussões', icon: MessagesSquare },
    { to: '/pesquisadores', label: 'Pesquisadores', icon: Users },
  ] },
  { label: 'Etapas', links: [
    { to: '/etapas/segmentar', label: 'Segmentar', icon: Scissors, activePaths: ['/etapas/segmentar', '/segmentar'] },
    { to: '/etapas/lapidar', label: 'Lapidar', icon: Gem, activePaths: ['/etapas/lapidar', '/lapidar', '/line-review'] },
    { to: '/etapas/contextualizar', label: 'Contextualizar', icon: Users, activePaths: ['/etapas/contextualizar', '/contextualizar'] },
    { to: '/pessoas', label: 'Identificar pessoas', icon: CircleUserRound },
    { to: '/qualidade', label: 'Qualidade da informação', icon: ListChecks },
  ] },
  { label: 'Recompensa', links: [
    { to: '/village', label: 'Vila dos antepassados', icon: Church },
    { to: '/missao', label: 'Minha missão', icon: Sparkles },
  ] },
  { label: 'Acervo documental', links: [
    { to: '/import-url', label: 'Importar por URL', icon: Link2 },
    { to: '/collections', label: 'Coleções e livros', icon: Archive, adminOnly: true, activePaths: ['/collections', '/documents', '/import', '/records', '/viewer'] },
    { to: '/documents', label: 'Livros', icon: Archive, memberOnly: true, activePaths: ['/documents', '/viewer'] },
    { to: '/scribes', label: 'Padres e escribas', icon: Feather, adminOnly: true },
  ] },
  { label: 'Ferramentas de revisão', links: [
    { to: '/paleography', label: 'Verificação de caracteres', icon: ScanText },
    { to: '/calibragem', label: 'Calibragem', icon: Gauge, adminOnly: true },
    { to: '/pericia', label: 'Perícia', icon: ShieldCheck, adminOnly: true },
  ] },
  { label: 'Locais e contexto', links: [
    { to: '/geografia', label: 'Geografia', icon: Globe },
  ] },
  { label: 'Administração', links: [
    { to: '/training', label: 'Treino HTR', icon: FlaskConical, adminOnly: true },
    { to: '/curadoria', label: 'Curadoria do treino', icon: ListChecks, adminOnly: true },
    { to: '/admin', label: 'Gestão de usuários', icon: Shield, adminOnly: true },
  ] },
]

export function NavigationToggle({ open, onToggle }: { open: boolean; onToggle?: () => void }) {
  return (
        <button className="brand-toggle" type="button" onClick={onToggle} aria-expanded={open}
          aria-controls="workspace-primary-nav" aria-label={!open ? 'Expandir painel' : 'Recolher painel'}
          title={!open ? 'Expandir painel' : 'Recolher painel'}>
          <img className="brand-mark official-logo" src="/logo.svg" width="40" height="40" alt="" />
          {!open ? <PanelLeftOpen size={20} aria-hidden="true" /> : <PanelLeftClose size={20} aria-hidden="true" />}
        </button>
  )
}

export function AppSidebar({ onClose, onBlockedNavigation }: { onClose: () => void; onBlockedNavigation?: () => void }) {
  const { admin, canImport, canValidate } = useAccountAccess()
  const { pathname } = useLocation()
  const theme = useAppStore(state => state.theme)
  const toggleTheme = useAppStore(state => state.toggleTheme)
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState(false)
  const signOut = async () => {
    setSigningOut(true)
    setSignOutError(false)
    try {
      const { error } = await (await getAuthClient()).auth.signOut({ scope: 'local' })
      setSignOutError(Boolean(error))
    } catch {
      setSignOutError(true)
    } finally {
      setSigningOut(false)
    }
  }
  const userId = useSession()?.user.id
  const sectionKey = (label: string) => `luso-nav-section:${userId}:${label}`
  const isOpen = (label: string) => {
    try { return localStorage.getItem(sectionKey(label)) !== 'closed' }
    catch { return true }
  }
  const groups = navigation.map(group => ({
    ...group,
    links: group.links.filter(link => {
      if (admin) return !('memberOnly' in link && link.memberOnly)
      if (link.to === '/import-url' || link.to === '/paleography') return canImport
      if (link.to === '/pericia') return canValidate
      return !('adminOnly' in link && link.adminOnly)
    }),
  })).filter(group => group.links.length > 0)

  return (
    <aside className="app-sidebar">
      <div className="brand">
        <NavigationToggle open onToggle={onClose} />
          <div>
            <strong>LusoAncestry</strong>
            <span>Memória e património português</span>
          </div>
      </div>
      <nav id="workspace-primary-nav" className="primary-nav" aria-label="Navegação principal">
        <details className="nav-group">
          <summary className="nav-group-title">Conta<ChevronDown size={16} aria-hidden="true" /></summary>
          <Link className="nav-link" to="/perfil" onClick={onClose}>
            <CircleUserRound size={21} aria-hidden="true" /><span>Meu perfil</span>
          </Link>
          <Link className="nav-link" to="/perfil#settings-title" onClick={onClose}>
            <Settings size={21} aria-hidden="true" /><span>Configurações</span>
          </Link>
          <button className="nav-link nav-link-blocked" type="button" onClick={toggleTheme}>
            {theme === 'dark' ? <Sun size={21} aria-hidden="true" /> : <Moon size={21} aria-hidden="true" />}
            <span>{theme === 'dark' ? 'Tema claro' : 'Tema escuro'}</span>
          </button>
          <button className="nav-link nav-link-blocked" type="button" onClick={() => void signOut()} disabled={signingOut}>
            <LogOut size={21} aria-hidden="true" /><span>Sair</span>
          </button>
          {signOutError && <p role="alert">Não foi possível sair.</p>}
        </details>
        {groups.map(group => (
          <details className="nav-group" key={group.label} open={isOpen(group.label)}
            onToggle={event => {
              try { localStorage.setItem(sectionKey(group.label), event.currentTarget.open ? 'open' : 'closed') }
              catch { /* O menu continua utilizável sem armazenamento local. */ }
            }}>
            <summary className="nav-group-title">{group.label}<ChevronDown size={16} aria-hidden="true" /></summary>
            {group.links.map(link => {
              const { to, label, icon: Icon } = link
              const paths = ('activePaths' in link ? link.activePaths : undefined) ?? [to]
              const active = paths.some(path => pathname === path || pathname.startsWith(`${path}/`))
              const content = <>
                <Icon size={21} strokeWidth={1.8} aria-hidden="true" />
                <span>{label}</span>
              </>
              if (onBlockedNavigation && !canVisitBeforeTutorial(to)) {
                return <button key={to} type="button" className="nav-link nav-link-blocked" aria-label={label}
                  aria-haspopup="dialog" title={label} onClick={onBlockedNavigation}>
                  {content}
                </button>
              }
              return <Link
            className={`nav-link ${active ? 'is-active' : ''}`}
            aria-current={active ? 'page' : undefined}
            aria-label={label}
            key={to}
            to={to}
            onClick={onClose}
          >
            {content}
          </Link>
            })}
          </details>
        ))}
      </nav>
    </aside>
  )
}
