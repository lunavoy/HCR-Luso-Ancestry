import { requestApi, type WorkspaceLevel } from './dataService'

export type CommunityStatus = 'unanswered' | 'discussion' | 'answered'
export type CommunityFilter = 'recent' | CommunityStatus | 'mine' | 'following'
export type ReferenceKind = 'document' | 'page' | 'record' | 'place' | 'person' | 'relationship' | 'researcher'

export interface CommunityCategory { key: string; name: string }

export interface CommunityAuthor {
  userId: string
  displayName: string
  avatarUrl: string | null
  level: WorkspaceLevel
  profileVisible: boolean
  primarySpecialty: { key: string; label: string } | null
  patronages?: { placeId: string; placeName: string }[]
}

export interface CommunityReference {
  kind: ReferenceKind
  id: string
  label: string
  context: string | null
  document_id: string | null
  record_id: string | null
  person_id: string | null
}

export interface CommunityDiscussion {
  id: string
  title: string
  author: CommunityAuthor | null
  category_key: string
  category_name: string
  excerpt: string
  body?: string
  tags: string[]
  references: CommunityReference[]
  created_at: string
  reply_count: number
  status: CommunityStatus
  accepted_reply_id: string | null
  closed_at: string | null
  hidden_at: string | null
}

export interface CommunityReply {
  id: string
  parent_id: string | null
  body: string
  author: CommunityAuthor | null
  created_at: string
  reference: CommunityReference | null
  hidden: boolean
  hidden_at: string | null
}

export interface DiscussionDetail {
  discussion: CommunityDiscussion
  replies: CommunityReply[]
  solution: CommunityReply | null
  focused_reply?: CommunityReply | null
  has_more: boolean
  following: boolean
  you: string
  can_reply: boolean
  can_solve: boolean
  can_moderate: boolean
}

export interface CommunityNotification {
  id: string
  discussion_id: string
  reply_id: string
  title: string
  kind: 'new_reply' | 'solution'
  created_at: string
  read_at: string | null
}

export type ReportReason = 'spam' | 'inadequado' | 'privacidade' | 'outro'
export type ModerationAction = 'hide' | 'restore' | 'close' | 'open' | 'categorize' | 'dismiss_report'
export interface CommunityReport {
  id: string
  discussion_id: string
  reply_id: string | null
  title: string
  body: string
  reason: ReportReason
  note: string
  created_at: string
}

export interface ModerationEntry {
  id: string
  discussion_id: string
  reply_id: string | null
  title: string
  action: ModerationAction
  reason: string
  created_at: string
}

export const reportLabels: Record<ReportReason, string> = {
  spam: 'Spam', inadequado: 'Conteúdo inadequado', privacidade: 'Exposição de dados privados', outro: 'Outro motivo',
}

export const referenceLabels: Record<ReferenceKind, string> = {
  document: 'Livro', page: 'Página', record: 'Registro paroquial', place: 'Freguesia ou localidade',
  person: 'Pessoa histórica', relationship: 'Relação histórica', researcher: 'Pesquisador',
}

export function referenceHref(reference: CommunityReference): string {
  const id = encodeURIComponent(reference.id)
  switch (reference.kind) {
    case 'document': return `/documents/${id}`
    case 'page': return `/viewer/${id}`
    case 'record': return `/contextualizar/${id}`
    case 'place': return `/places?freguesia=${id}`
    case 'person': return `/pessoas/${id}`
    case 'relationship': return `/pessoas/${encodeURIComponent(reference.person_id ?? '')}/arvore`
    case 'researcher': return `/pesquisadores/${id}`
  }
}

const forum = '/community'
const discussions = `${forum}/discussions`
const thread = (id: string) => `${discussions}/${encodeURIComponent(id)}`
const write = (path: string, method: string, data?: object) => requestApi(path, {
  method,
  ...(data && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
})

export const community = {
  categories: (): Promise<CommunityCategory[]> => requestApi(`${forum}/categories`),
  list: (filters: { q?: string; category?: string; filter?: CommunityFilter; author_id?: string;
    reference_kind?: ReferenceKind; reference_id?: string; limit?: number; offset?: number } = {}):
    Promise<{ items: CommunityDiscussion[]; has_more: boolean }> => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, String(value))
    return requestApi(`${discussions}?${params}`)
  },
  create: (payload: { title: string; body: string; category_key: string; tags: string[]; request_id: string } &
    Partial<Record<`${ReferenceKind}_id`, string>>): Promise<{ id: string }> => write(discussions, 'POST', payload),
  discussion: (id: string, offset = 0, focus?: string): Promise<DiscussionDetail> => {
    const params = new URLSearchParams({ offset: String(offset) })
    if (focus) params.set('focus', focus)
    return requestApi(`${thread(id)}?${params}`)
  },
  reply: (id: string, payload: { body: string; request_id: string; parent_id?: string; record_id?: string }):
    Promise<{ id: string }> => write(`${thread(id)}/replies`, 'POST', payload),
  solve: (id: string, reply_id: string | null) => write(`${thread(id)}/solution`, 'PUT', { reply_id }),
  follow: (id: string, follow: boolean): Promise<{ following: boolean }> => write(`${thread(id)}/follow`, follow ? 'PUT' : 'DELETE'),
  report: (id: string, data: { reply_id?: string; reason: ReportReason; note: string }) => write(`${thread(id)}/reports`, 'POST', data),
  moderate: (id: string, data: { action: ModerationAction; reason: string; reply_id?: string; report_id?: string; category_key?: string }) =>
    write(`${thread(id)}/moderation`, 'POST', data),
  capabilities: (): Promise<{ can_moderate: boolean }> => requestApi(`${forum}/capabilities`),
  reports: (offset: number): Promise<CommunityReport[]> => requestApi(`${forum}/reports?offset=${offset}`),
  moderationHistory: (offset: number): Promise<ModerationEntry[]> => requestApi(`${forum}/moderation/history?offset=${offset}`),
  notifications: (offset = 0): Promise<CommunityNotification[]> => requestApi(`${forum}/notifications?offset=${offset}`),
  read: (id: string) => write(`${forum}/notifications/${encodeURIComponent(id)}`, 'PUT'),
  getReference: (kind: ReferenceKind, id: string): Promise<CommunityReference> => requestApi(`${forum}/references/${kind}/${encodeURIComponent(id)}`),
  findReferences: async (kind: ReferenceKind, query: string, documentId?: string, recordId?: string): Promise<CommunityReference[]> => {
    const params = new URLSearchParams({ kind, q: query })
    if (kind === 'researcher') {
      params.set('query', query)
      const { items } = await requestApi(`/researchers?${params}`) as { items: CommunityAuthor[] }
      return items.map(author => ({ kind, id: author.userId, label: author.displayName, context: author.primarySpecialty?.label ?? null,
        document_id: null, record_id: null, person_id: null }))
    }
    if (documentId) params.set('document_id', documentId)
    if (recordId) params.set('record_id', recordId)
    return requestApi(`${forum}/references?${params}`)
  },
  specialists: (specialty: string): Promise<{ items: CommunityAuthor[] }> =>
    requestApi(`/researchers?${new URLSearchParams({ specialty, limit: '3' })}`),
}
