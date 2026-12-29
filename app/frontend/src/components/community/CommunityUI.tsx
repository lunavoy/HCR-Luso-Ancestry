import { ArrowRight, CheckCircle2, MessageCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAccount } from '../auth/AccountAccess'
import { Avatar } from '../profile/Avatar'
import { useAppStore } from '../../stores/useAppStore'
import { referenceHref, referenceLabels, type CommunityAuthor, type CommunityDiscussion,
  type CommunityReference, type CommunityStatus, type ReferenceKind } from '../../services/communityService'
import '../../styles/community.css'

const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium' })
const levels = { videira: 'Videira', cacho: 'Cacho', vinho: 'Vinho' }
const statuses: Record<CommunityStatus, string> = {
  unanswered: 'Sem resposta', discussion: 'Em discussão', answered: 'Respondida',
}

export function ForumDate({ value }: { value: string }) {
  const parsed = new Date(value)
  return <time dateTime={value}>{Number.isNaN(parsed.valueOf()) ? value : date.format(parsed)}</time>
}

export function AuthorStamp({ author, posted, placeId }: { author: CommunityAuthor | null; posted?: string; placeId?: string }) {
  const name = author?.displayName || 'Conta removida'
  const patronage = placeId ? author?.patronages?.find(item => item.placeId === placeId) : undefined
  return <div className="forum-author">
    <Avatar name={name} url={author?.avatarUrl ?? null} size="small" />
    <div>
      <div className="forum-author-name">
        {author?.profileVisible ? <Link to={`/pesquisadores/${author.userId}`}>{name}</Link> : <span>{name}</span>}
        {author && <span className="forum-level"><span className="workspace-level-icon" data-level={author.level} aria-hidden="true" />{levels[author.level]}</span>}
      </div>
      {(author?.primarySpecialty || patronage || posted) && <div className="forum-byline">
        {author?.primarySpecialty && <span>{author.primarySpecialty.label}</span>}
        {patronage && <span>Patrono de {patronage.placeName}</span>}
        {posted && <ForumDate value={posted} />}
      </div>}
    </div>
  </div>
}

export function DiscussionState({ discussion }: { discussion: CommunityDiscussion }) {
  return <div className="forum-state-group">
    <span className="forum-state" data-status={discussion.status}>
      {discussion.status === 'answered' && <CheckCircle2 size={14} aria-hidden="true" />}{statuses[discussion.status]}
    </span>
    {discussion.closed_at && <span className="forum-state">Encerrada</span>}
    {discussion.hidden_at && <span className="forum-state">Oculta pela moderação</span>}
  </div>
}

export function ReferenceLinks({ references }: { references: CommunityReference[] }) {
  return references.length > 0 && <ul className="forum-reference-links" aria-label="Referências">
    {references.map(ref => <li key={`${ref.kind}:${ref.id}`}>
      <Link to={referenceHref(ref)}>{referenceLabels[ref.kind]} <span aria-hidden="true">·</span> {ref.label}</Link>
    </li>)}
  </ul>
}

export function DiscussionRows({ items, compact = false }: { items: CommunityDiscussion[]; compact?: boolean }) {
  return <ol className="forum-list" aria-label="Discussões">
    {items.map(item => <li key={item.id}>
      <article className="forum-list-row">
        <div className="forum-row-heading">
          <span className="forum-category">{item.category_name}</span>
          <DiscussionState discussion={item} />
        </div>
        <h3><Link to={`/comunidade/${item.id}`}>{item.title}</Link></h3>
        <p className="forum-excerpt">{item.excerpt}</p>
        {!compact && <ReferenceLinks references={item.references} />}
        <div className="forum-row-footer">
          <AuthorStamp author={item.author} posted={item.created_at} placeId={item.references.find(ref => ref.kind === 'place')?.id} />
          <span className="forum-reply-count"><MessageCircle size={16} aria-hidden="true" />
            {item.reply_count} {item.reply_count === 1 ? 'resposta' : 'respostas'}</span>
        </div>
      </article>
    </li>)}
  </ol>
}

export function ForumError({ message, retry }: { message: string; retry?: () => void }) {
  return <div className="forum-error" role="alert"><p>{message}</p>
    {retry && <button className="secondary-button" type="button" onClick={retry}>Tentar novamente</button>}
  </div>
}

export const errorText = (error: unknown) => error instanceof Error ? error.message : 'Não foi possível concluir esta ação.'

export function CommunityReferenceActions({ kind, id, documentId, allowCreate = true }: {
  kind: ReferenceKind; id: string; documentId?: string; allowCreate?: boolean
}) {
  const { admin, contributionsPaused } = useAccount()
  const privateSource = useAppStore(state => {
    const book = state.documents.find(item => item.id === (documentId ?? (kind === 'document' ? id : undefined)))
    return state.collections.some(collection => collection.id === book?.collectionId && collection.isPrivate)
  })
  if (privateSource) return null
  const query = new URLSearchParams({ referencia: kind, id })
  return <div className="forum-context-links">
    <Link to={`/comunidade?${query}`} className="secondary-button"><MessageCircle size={16} aria-hidden="true" /> Discussões</Link>
    {allowCreate && (!contributionsPaused || admin) && <Link to={`/comunidade/nova?${query}`} className="secondary-button">Pedir ajuda <ArrowRight size={15} aria-hidden="true" /></Link>}
  </div>
}
