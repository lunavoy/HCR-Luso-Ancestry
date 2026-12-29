import { Archive, BookOpen } from 'lucide-react'
import { NavLink } from 'react-router-dom'
import { useWorkspaceRole } from '../auth/AuthProvider'

export function AcervoNavigation() {
  const role = useWorkspaceRole()
  if (role !== 'admin') return null

  return (
    <nav className="acervo-navigation" aria-label="Consultar acervo documental">
      <NavLink to="/collections" className={({ isActive }) => `secondary-button ${isActive ? 'is-active' : ''}`}>
        <Archive size={16} aria-hidden="true" /> Por coleção
      </NavLink>
      <NavLink to="/documents" className={({ isActive }) => `secondary-button ${isActive ? 'is-active' : ''}`}>
        <BookOpen size={16} aria-hidden="true" /> Todos os livros
      </NavLink>
    </nav>
  )
}
