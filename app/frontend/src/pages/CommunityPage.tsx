import { Bell, Plus, Search, Shield, Users, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom'
import { useAccount } from '../components/auth/AccountAccess'
import { CommunityComposer, referenceKind } from '../components/community/CommunityComposer'
import { DiscussionPage } from '../components/community/DiscussionPage'
import { DiscussionRows, errorText, ForumDate, ForumError } from '../components/community/CommunityUI'
import { ForumActionDialog, moderationLabels, type ForumAction } from '../components/community/ForumActionDialog'
import { community, reportLabels, type CommunityCategory, type CommunityDiscussion, type CommunityFilter,
  type CommunityNotification, type CommunityReference, type CommunityReport, type ModerationEntry } from '../services/communityService'

const filters: { id: string; key: CommunityFilter; label: string }[] = [
  { id: '', key: 'recent', label: 'Recentes' },
  { id: 'sem-resposta', key: 'unanswered', label: 'Sem resposta' },
  { id: 'em-discussao', key: 'discussion', label: 'Em discussão' },
  { id: 'respondidas', key: 'answered', label: 'Respondidas' },
  { id: 'acompanhando', key: 'following', label: 'Acompanho' },
  { id: 'minhas', key: 'mine', label: 'Minhas discussões' },
]

function ForumNotices({ items, onRead, loadMore }: {
  items: CommunityNotification[]; onRead: (id: string) => void; loadMore?: () => void
}) {
  return <section className="forum-surface forum-inbox" aria-labelledby="forum-inbox-title">
    <h2 id="forum-inbox-title">Notificações</h2>
    {items.length ? <ul>{items.map(item => <li key={item.id} data-unread={!item.read_at}>
      <Link to={`/comunidade/${item.discussion_id}#resposta-${item.reply_id}`} onClick={() => onRead(item.id)}>
        <strong>{item.title}</strong><span>{item.kind === 'solution' ? 'Sua resposta foi marcada como solução' : 'Nova interação'}</span>
      </Link><ForumDate value={item.created_at} />
    </li>)}</ul> : <p className="forum-feedback">Você ainda não recebeu notificações.</p>}
    {loadMore && <button className="secondary-button" type="button" onClick={loadMore}>Carregar mais notificações</button>}
  </section>
}

function ForumModeration() {
  const [reports, setReports] = useState<CommunityReport[]>()
  const [history, setHistory] = useState<ModerationEntry[]>()
  const [showHistory, setShowHistory] = useState(false)
  const [offset, setOffset] = useState(0)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [current, setCurrent] = useState<{ id: string; action: ForumAction }>()

  useEffect(() => {
    let live = true
    setError(''); setReports(undefined)
    if (showHistory) {
      setHistory(undefined)
      community.moderationHistory(offset).then(items => { if (live) setHistory(items) })
        .catch(reason => { if (live) setError(errorText(reason)) })
    } else {
      community.reports(offset).then(items => { if (live) setReports(items) })
        .catch(reason => { if (live) setError(errorText(reason)) })
    }
    return () => { live = false }
  }, [offset, attempt, showHistory])

  return <section className="forum-surface forum-moderation" aria-labelledby="forum-moderation-title">
    <div className="forum-section-heading">
      <h2 id="forum-moderation-title">{showHistory ? 'Histórico de moderação' : 'Denúncias pendentes'}</h2>
      <button type="button" className="secondary-button" onClick={() => { setShowHistory(current => !current); setOffset(0) }}>
        {showHistory ? 'Ver denúncias pendentes' : 'Ver histórico'}
      </button>
    </div>
    {error ? <ForumError message={error} retry={() => setAttempt(value => value + 1)} />
      : showHistory ? (!history ? <p className="forum-feedback" role="status">Carregando histórico…</p>
        : !history.length ? <p className="forum-feedback">Nenhuma ação registrada nesta página.</p>
        : <ul>{history.map(item => <li key={item.id}>
          <span className="forum-category">{moderationLabels[item.action]} · <ForumDate value={item.created_at} /></span>
          <h3><Link to={`/comunidade/${item.discussion_id}${item.reply_id ? `#resposta-${item.reply_id}` : ''}`}>{item.title}</Link></h3>
          <p className="forum-body">{item.reason}</p>
        </li>)}</ul>)
      : !reports ? <p className="forum-feedback" role="status">Carregando denúncias…</p>
      : !reports.length ? <p className="forum-feedback">Nenhuma denúncia pendente nesta página.</p>
      : <ul>{reports.map(item => <li key={item.id}>
        <span className="forum-category">{reportLabels[item.reason]}</span>
        <h3><Link to={`/comunidade/${item.discussion_id}${item.reply_id ? `#resposta-${item.reply_id}` : ''}`}>{item.title}</Link></h3>
        <p className="forum-body">{item.body}</p>
        {item.note && <p className="forum-feedback">Relato: {item.note}</p>}
        <div className="forum-inline-actions">
          <button type="button" onClick={() => setCurrent({ id: item.discussion_id,
            action: { kind: 'moderate', action: 'hide', replyId: item.reply_id ?? undefined, reportId: item.id } })}>Ocultar conteúdo</button>
          <button type="button" onClick={() => setCurrent({ id: item.discussion_id,
            action: { kind: 'moderate', action: 'dismiss_report', replyId: item.reply_id ?? undefined, reportId: item.id } })}>Arquivar denúncia</button>
        </div>
      </li>)}</ul>}
    <div className="forum-pagination">
      {offset > 0 && <button type="button" className="secondary-button" onClick={() => setOffset(value => value - 30)}>Anterior</button>}
      {(showHistory ? history : reports)?.length === 30 && <button type="button" className="secondary-button" onClick={() => setOffset(value => value + 30)}>Próxima</button>}
    </div>
    {current && <ForumActionDialog id={current.id} selection={current.action} onClose={() => setCurrent(undefined)}
      onSaved={() => { setCurrent(undefined); setAttempt(value => value + 1) }} />}
  </section>
}

function CommunityList() {
  const [params, setParams] = useSearchParams()
  const { admin, contributionsPaused } = useAccount()
  const [input, setInput] = useState(params.get('q') ?? '')
  const [categories, setCategories] = useState<CommunityCategory[]>([])
  const [data, setData] = useState<{ items: CommunityDiscussion[]; has_more: boolean }>()
  const [reference, setReference] = useState<CommunityReference>()
  const [notifications, setNotifications] = useState<CommunityNotification[]>([])
  const [notificationError, setNotificationError] = useState('')
  const [noticeOffset, setNoticeOffset] = useState(0)
  const [noticeMore, setNoticeMore] = useState(false)
  const [canModerate, setCanModerate] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const q = params.get('q') ?? ''
  const category = params.get('categoria') ?? ''
  const filter = filters.find(item => item.id === (params.get('filtro') ?? '')) ?? filters[0]
  const kind = referenceKind(params.get('referencia'))
  const referenceId = params.get('id') ?? ''
  const author = params.get('autor') ?? ''
  const offset = Math.max(0, parseInt(params.get('inicio') ?? '0', 10) || 0)
  const panel = params.get('painel') ?? ''

  useEffect(() => { setInput(q) }, [q])
  useEffect(() => {
    let live = true
    community.categories().then(rows => { if (live) setCategories(rows) }).catch(() => {})
    community.capabilities().then(state => { if (live) setCanModerate(state.can_moderate) }).catch(() => {})
    return () => { live = false }
  }, [attempt])

  useEffect(() => {
    let live = true
    setError(''); setData(undefined)
    community.list({ q, category, filter: filter.key, author_id: author, reference_kind: kind,
      reference_id: kind ? referenceId : undefined, offset }).then(found => { if (live) setData(found) })
      .catch(reason => { if (live) setError(errorText(reason)) })
    return () => { live = false }
  }, [q, category, filter.key, author, kind, referenceId, offset, attempt])

  useEffect(() => {
    let live = true
    setReference(undefined)
    if (kind && referenceId) community.getReference(kind, referenceId).then(item => { if (live) setReference(item) }).catch(() => {})
    return () => { live = false }
  }, [kind, referenceId])

  useEffect(() => {
    let live = true
    setNotificationError('')
    community.notifications(noticeOffset).then(items => {
      if (!live) return
      setNotifications(current => noticeOffset ? [...new Map([...current, ...items].map(item => [item.id, item])).values()] : items)
      setNoticeMore(items.length === 20)
    }).catch(reason => { if (live) setNotificationError(errorText(reason)) })
    return () => { live = false }
  }, [noticeOffset, attempt])

  function change(values: Record<string, string>) {
    const next = new URLSearchParams(params)
    if (!Object.hasOwn(values, 'inicio')) next.delete('inicio')
    for (const [key, value] of Object.entries(values)) { if (value) next.set(key, value); else next.delete(key) }
    setParams(next)
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); change({ q: input.trim(), painel: '' })
  }

  function markRead(id: string) {
    const notification = notifications.find(item => item.id === id)
    if (notification?.read_at) return
    void community.read(id).then(() => setNotifications(current => current.map(item => item.id === id ? { ...item, read_at: new Date().toISOString() } : item)))
      .catch(reason => setNotificationError(errorText(reason)))
  }

  const unread = notifications.filter(item => !item.read_at).length
  const composer = new URLSearchParams()
  if (category) composer.set('categoria', category)
  if (kind && referenceId) { composer.set('referencia', kind); composer.set('id', referenceId) }
  return <div className="forum-page">
    <header className="forum-page-heading forum-list-heading">
      <div><h1>Comunidade Luso-Ancestry</h1><p>Compartilhe descobertas, resolva dúvidas e ajude a reconstruir histórias.</p></div>
      {(!contributionsPaused || admin) && <Link className="primary-button" to={composer.size ? `/comunidade/nova?${composer}` : '/comunidade/nova'}>
        <Plus size={18} aria-hidden="true" /> Criar discussão
      </Link>}
    </header>
    <div className="forum-list-tools">
      <Link to="/pesquisadores" className="secondary-button"><Users size={16} aria-hidden="true" /> Pesquisadores</Link>
      <button className="secondary-button" type="button" aria-pressed={panel === 'notificacoes'}
        onClick={() => change({ painel: panel === 'notificacoes' ? '' : 'notificacoes' })}>
        <Bell size={16} aria-hidden="true" /> Notificações {unread > 0 && <span className="forum-notice-count" aria-label={`${unread} não lidas`}>{unread}</span>}
      </button>
      {canModerate && <button className="secondary-button" type="button" aria-pressed={panel === 'moderacao'}
        onClick={() => change({ painel: panel === 'moderacao' ? '' : 'moderacao' })}><Shield size={16} aria-hidden="true" /> Moderação</button>}
    </div>
    {panel === 'notificacoes' && (notificationError ? <ForumError message={notificationError} retry={() => setAttempt(value => value + 1)} />
      : <ForumNotices items={notifications} onRead={markRead} loadMore={noticeMore ? () => setNoticeOffset(value => value + 20) : undefined} />)}
    {panel === 'moderacao' && canModerate && <ForumModeration />}
    <section className="forum-directory" aria-label="Encontre uma discussão">
      <form className="forum-search" onSubmit={search}>
        <label>Buscar discussões<input type="search" value={input} onChange={event => setInput(event.target.value)}
          placeholder="Palavra-chave, localidade, documento ou pesquisador" maxLength={120} /></label>
        <button className="secondary-button" type="submit"><Search size={17} aria-hidden="true" /> Buscar</button>
      </form>
      <div className="forum-filter-row">
        <div className="forum-filter-chips" role="group" aria-label="Filtrar discussões por estado">
          {filters.map(item => <button type="button" key={item.key} className="forum-filter-chip" aria-pressed={filter.key === item.key}
            onClick={() => change({ filtro: item.id, painel: '' })}>{item.label}</button>)}
        </div>
        <select aria-label="Categoria da discussão" value={category} onChange={event => change({ categoria: event.target.value, painel: '' })}>
          <option value="">Todas as categorias</option>
          {categories.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
        </select>
      </div>
      {(referenceId || author) && <div className="forum-active-filters">
        {referenceId && <button type="button" className="forum-filter-chip" onClick={() => change({ referencia: '', id: '' })}>
          {reference?.label ?? 'Referência vinculada'} <X size={14} aria-label="Remover filtro de referência" />
        </button>}
        {author && <button type="button" className="forum-filter-chip" onClick={() => change({ autor: '' })}>
          Discussões do pesquisador <X size={14} aria-label="Remover filtro de pesquisador" />
        </button>}
      </div>}
      {error ? <ForumError message={error} retry={() => setAttempt(value => value + 1)} />
        : !data ? <p className="forum-feedback" role="status">Carregando discussões…</p>
        : data.items.length ? <DiscussionRows items={data.items} />
        : <p className="forum-feedback">Nenhuma discussão encontrada.</p>}
      <div className="forum-pagination">
        {offset > 0 && <button type="button" className="secondary-button" onClick={() => change({ inicio: String(Math.max(0, offset - 20)) })}>Página anterior</button>}
        {data?.has_more && <button type="button" className="secondary-button" onClick={() => change({ inicio: String(offset + 20) })}>Próxima página</button>}
      </div>
    </section>
  </div>
}

export function CommunityPage() {
  const { discussionId } = useParams()
  const { pathname } = useLocation()
  if (pathname.replace(/\/$/, '').endsWith('/nova')) return <CommunityComposer />
  if (discussionId) return <DiscussionPage key={discussionId} id={discussionId} />
  return <CommunityList />
}
