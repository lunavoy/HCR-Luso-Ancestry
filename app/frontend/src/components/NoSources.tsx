import { TriangleAlert } from 'lucide-react'

const warning = 'Essa pessoa não possui fontes anexadas. Não há como confirmar sua existência.'

export function NoSources() {
  return <span title={warning} aria-label={warning} role="img" tabIndex={0}>
    <TriangleAlert size={18} color="#a4610a" aria-hidden="true" />
  </span>
}
