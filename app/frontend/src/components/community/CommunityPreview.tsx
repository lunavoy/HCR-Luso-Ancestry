import { ArrowRight, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { community, type CommunityCategory, type CommunityDiscussion, type CommunityFilter } from '../../services/communityService'
import { DiscussionRows, errorText, ForumError } from './CommunityUI'

const quickFilters = [
  { key: 'recent', label: 'Recentes', param: '' },
  { key: 'unanswered', label: 'Sem resposta', param: 'sem-resposta' },
  { key: 'answered', label: 'Respondidas', param: 'respondidas' },
] as const

export function CommunityPreview({ readOnly = false }: { readOnly?: boolean }) {
  const [filter, setFilter] = useState<CommunityFilter>('recent')
  const [category, setCategory] = useState('')
  const [categories, setCategories] = useState<CommunityCategory[]>([])
  const [items, setItems] = useState<CommunityDiscussion[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    community.categories().then(rows => { if (live) setCategories(rows) }).catch(() => {})
    return () => { live = false }
  }, [attempt])

  useEffect(() => {
    let live = true
    setItems(undefined); setError('')
    community.list({ filter, category, limit: 3 }).then(data => { if (live) setItems(data.items) })
      .catch(reason => { if (live) setError(errorText(reason)) })
    return () => { live = false }
  }, [filter, category, attempt])

  const query = new URLSearchParams()
  const filterParam = quickFilters.find(item => item.key === filter)?.param
  if (filterParam) query.set('filtro', filterParam)
  if (category) query.set('categoria', category)

  return <section className="forum-preview" aria-labelledby="home-community-title">
    <header className="forum-section-heading">
      <h2 id="home-community-title">Comunidade</h2>
      {!readOnly && <Link className="primary-button" to="/comunidade/nova"><Plus size={16} aria-hidden="true" /> Criar nova discussão</Link>}
    </header>
    <div className="forum-filter-row">
      <div className="forum-filter-chips" role="group" aria-label="Filtrar discussões">
        {quickFilters.map(item => <button className="forum-filter-chip" aria-pressed={filter === item.key} key={item.key}
          type="button" onClick={() => setFilter(item.key)}>{item.label}</button>)}
      </div>
      {categories.length > 0 && <select aria-label="Categoria da discussão" value={category} onChange={event => setCategory(event.target.value)}>
        <option value="">Todas as categorias</option>
        {categories.map(item => <option value={item.key} key={item.key}>{item.name}</option>)}
      </select>}
    </div>
    {error ? <ForumError message={error} retry={() => setAttempt(value => value + 1)} />
      : !items ? <p className="forum-feedback" role="status">Carregando discussões…</p>
      : items.length ? <DiscussionRows items={items} compact />
      : <p className="forum-feedback">Nenhuma discussão neste filtro.</p>}
    <Link className="forum-all" to={query.size ? `/comunidade?${query}` : '/comunidade'}>Ver todas as discussões <ArrowRight size={16} aria-hidden="true" /></Link>
  </section>
}
