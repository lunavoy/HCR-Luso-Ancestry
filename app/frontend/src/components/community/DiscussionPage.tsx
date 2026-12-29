import { ArrowLeft, Bell, BellOff, Check, Flag, MessageCircle, Send, Shield } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { community, type CommunityAuthor, type CommunityCategory, type CommunityReference, type CommunityReply,
  type DiscussionDetail } from '../../services/communityService'
import { useNotifications } from '../ui/Notifications'
import { AuthorStamp, DiscussionState, errorText, ForumError, ReferenceLinks } from './CommunityUI'
import { ForumActionDialog, moderationLabels, type ForumAction } from './ForumActionDialog'
import { ReferencePicker } from './ReferencePicker'

const specialties: Record<string, [string, string]> = {
  paleografia: ['paleography', 'Paleografia'], transcricao: ['transcription', 'Transcrição documental'],
  genealogia: ['genealogy', 'Genealogia'], relacoes: ['social-history', 'Relações sociais e contexto histórico'],
  geografia: ['historical-geography', 'Geografia histórica'], freguesias: ['historical-geography', 'Geografia histórica'],
  fontes: ['historical-research', 'Pesquisa histórica'], batismos: ['baptisms', 'Registros de batismo'],
  casamentos: ['marriages', 'Registros de casamento'], obitos: ['deaths', 'Registros de óbito'],
}

function RelevantResearchers({ specialty }: { specialty?: [string, string] }) {
  const [items, setItems] = useState<CommunityAuthor[]>([])
  useEffect(() => {
    let live = true
    setItems([])
    if (specialty) community.specialists(specialty[0]).then(result => { if (live) setItems(result.items) }).catch(() => {})
    return () => { live = false }
  }, [specialty])
  if (!specialty || !items.length) return null
  return <aside className="forum-specialists forum-surface">
    <h2>Pesquisadores em {specialty[1]}</h2>
    <ul>{items.map(item => <li key={item.userId}><AuthorStamp author={item} /></li>)}</ul>
    <Link to={`/pesquisadores?especialidade=${specialty[0]}`}>Ver todos no diretório</Link>
  </aside>
}

export function DiscussionPage({ id }: { id: string }) {
  const [detail, setDetail] = useState<DiscussionDetail>()
  const [categories, setCategories] = useState<CommunityCategory[]>([])
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [action, setAction] = useState<ForumAction>()
  const [comment, setComment] = useState<CommunityReply>()
  const [body, setBody] = useState('')
  const [reference, setReference] = useState<CommunityReference>()
  const request = useRef(crypto.randomUUID())
  const editor = useRef<HTMLTextAreaElement>(null)
  const { notify } = useNotifications()
  const navigate = useNavigate()
  const { hash } = useLocation()
  const focus = /^#resposta-([0-9a-f-]{36})$/i.exec(hash)?.[1]

  useEffect(() => {
    let live = true
    setError('')
    community.discussion(id, 0, focus).then(data => { if (live) setDetail(data) })
      .catch(reason => { if (live) setError(errorText(reason)) })
    return () => { live = false }
  }, [id, attempt, focus])

  const canModerate = detail?.can_moderate
  useEffect(() => {
    if (!canModerate) return
    let live = true
    community.categories().then(items => { if (live) setCategories(items) }).catch(() => {})
    return () => { live = false }
  }, [canModerate])

  useEffect(() => {
    if (hash && detail) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'center' })
  }, [detail, hash])

  function refresh() { setAttempt(count => count + 1) }

  async function mutate<T>(run: () => Promise<T>, done: (result: T) => void) {
    if (busy) return
    setBusy(true); setActionError('')
    try { done(await run()) }
    catch (failure) { setActionError(errorText(failure)) }
    finally { setBusy(false) }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (body.trim().length < 2) { setActionError('Escreva uma resposta ou comentário.'); return }
    void mutate(() => community.reply(id, { body, parent_id: comment?.id, record_id: reference?.id, request_id: request.current }), posted => {
      notify({ title: comment ? 'Comentário publicado' : 'Resposta publicada', tone: 'success' })
      setBody(''); setComment(undefined); setReference(undefined); request.current = crypto.randomUUID()
      navigate(`#resposta-${posted.id}`, { replace: true })
    })
  }

  const discussion = detail?.discussion
  const solutionId = detail?.solution?.id
  const placeId = discussion?.references.find(ref => ref.kind === 'place')?.id

  function renderReply(reply: CommunityReply, isSolution = false) {
    const isComment = !!reply.parent_id
    const canSolve = !!discussion && detail?.can_solve && !isComment && !reply.hidden &&
      (isSolution || (reply.author && reply.author.userId !== detail.you && reply.author.userId !== discussion.author?.userId))
    return <article key={reply.id} id={`resposta-${reply.id}`} className={`forum-reply forum-surface${isComment ? ' forum-comment' : ''}${isSolution ? ' is-solution' : ''}`}>
      {isSolution && <span className="forum-state" data-status="answered"><Check size={15} aria-hidden="true" /> Solução aceita</span>}
      {reply.hidden && <span className="forum-state">Conteúdo oculto</span>}
      {isComment && <Link className="forum-comment-context" to={`#resposta-${reply.parent_id}`}>Comentário à resposta</Link>}
      <AuthorStamp author={reply.author} posted={reply.created_at} placeId={placeId} />
      <p className="forum-body">{reply.body}</p>
      {reply.reference && <ReferenceLinks references={[reply.reference]} />}
      <div className="forum-inline-actions">
        {detail?.can_reply && !isComment && !reply.hidden && <button type="button" onClick={() => { setComment(reply); editor.current?.focus() }}><MessageCircle size={16} aria-hidden="true" /> Comentar</button>}
        {canSolve && <button disabled={busy} type="button" onClick={() => void mutate(() => community.solve(id, isSolution ? null : reply.id), refresh)}>
          <Check size={16} aria-hidden="true" /> {isSolution ? 'Remover solução' : 'Marcar como solução'}
        </button>}
        {!reply.hidden && !discussion?.hidden_at && <button type="button" onClick={() => setAction({ kind: 'report', replyId: reply.id })}><Flag size={15} aria-hidden="true" /> Denunciar</button>}
        {canModerate && <button type="button" onClick={() => setAction({ kind: 'moderate', action: reply.hidden_at ? 'restore' : 'hide', replyId: reply.id })}>
          <Shield size={15} aria-hidden="true" /> {reply.hidden_at ? 'Restaurar' : 'Ocultar'}
        </button>}
      </div>
    </article>
  }

  return <div className="forum-page">
    <Link className="forum-back" to="/comunidade"><ArrowLeft size={17} aria-hidden="true" /> Comunidade</Link>
    {error ? <ForumError message={error} retry={refresh} />
      : !detail || !discussion ? <p className="forum-feedback" role="status">Carregando discussão…</p>
      : <div className="forum-thread-layout">
        <div className="forum-thread-content">
          <article className="forum-original forum-surface">
            <div className="forum-row-heading"><span className="forum-category">{discussion.category_name}</span><DiscussionState discussion={discussion} /></div>
            <h1>{discussion.title}</h1>
            <AuthorStamp author={discussion.author} posted={discussion.created_at} placeId={placeId} />
            <p className="forum-body">{discussion.body}</p>
            <ReferenceLinks references={discussion.references} />
            {discussion.tags.length > 0 && <ul className="forum-tags" aria-label="Tags">{discussion.tags.map(tag => <li key={tag}><Link to={`/comunidade?q=${encodeURIComponent(tag)}`}>{tag}</Link></li>)}</ul>}
            <div className="forum-inline-actions">
              {!discussion.hidden_at && <>
                <button type="button" disabled={busy} aria-pressed={detail.following} onClick={() => void mutate(
                  () => community.follow(id, !detail.following), () => {
                    setDetail(current => current && { ...current, following: !detail.following })
                    notify({ title: detail.following ? 'Você deixou de acompanhar a discussão' : 'Você está acompanhando a discussão', tone: 'success' })
                  })}>{detail.following ? <BellOff size={16} aria-hidden="true" /> : <Bell size={16} aria-hidden="true" />}
                  {detail.following ? 'Deixar de acompanhar' : 'Acompanhar discussão'}</button>
                <button type="button" onClick={() => setAction({ kind: 'report' })}><Flag size={15} aria-hidden="true" /> Denunciar</button>
              </>}
              {canModerate && <div className="forum-mod-tools" aria-label="Moderação">
                {([discussion.hidden_at ? 'restore' : 'hide', discussion.closed_at ? 'open' : 'close', 'categorize'] as const)
                  .filter(value => value !== 'categorize' || categories.length > 0)
                  .map(value => <button type="button" key={value} onClick={() => setAction({ kind: 'moderate', action: value })}>{moderationLabels[value]}</button>)}
              </div>}
            </div>
          </article>
          {actionError && <ForumError message={actionError} />}
          <section aria-labelledby="replies-title" className="forum-replies">
            <h2 id="replies-title">{discussion.reply_count} {discussion.reply_count === 1 ? 'resposta' : 'respostas'}</h2>
            {detail.solution && renderReply(detail.solution, true)}
            {detail.focused_reply && renderReply(detail.focused_reply)}
            {detail.replies.filter(reply => reply.id !== solutionId).map(reply => renderReply(reply))}
            {!detail.replies.length && <p className="forum-feedback">Esta discussão ainda está sem resposta.</p>}
            {detail.has_more && <button type="button" className="secondary-button" disabled={busy}
              onClick={() => void mutate(async () => {
                const next = await community.discussion(id, detail.replies.length)
                const replies = [...detail.replies, ...next.replies]
                const focusedReply = detail.focused_reply
                setDetail({ ...next, replies, focused_reply: replies.some(reply => reply.id === focusedReply?.id) ? null : focusedReply })
              }, () => {})}>Carregar mais respostas</button>}
          </section>
          {detail.can_reply ? <form onSubmit={send} className="forum-form forum-surface">
            <h2>{comment ? 'Comentar resposta' : 'Responder discussão'}</h2>
            <fieldset disabled={busy}>
              {comment && <div className="forum-comment-target">
                <p>Em resposta a {comment.author?.displayName || 'Conta removida'}.</p>
                <button type="button" className="secondary-button" onClick={() => setComment(undefined)}>Responder à discussão</button>
              </div>}
              <label>{comment ? 'Seu comentário' : 'Sua resposta'}<textarea ref={editor} rows={5} minLength={2} maxLength={8000}
                required value={body} onChange={event => setBody(event.target.value)} /></label>
              <div className="forum-form-actions">
                <ReferencePicker kind="record" value={reference} onSelect={setReference} />
                <button className="primary-button" type="submit"><Send size={16} aria-hidden="true" /> {busy ? 'Enviando…' : comment ? 'Publicar comentário' : 'Publicar resposta'}</button>
              </div>
            </fieldset>
          </form> : discussion.closed_at && <p className="forum-feedback">Esta discussão foi encerrada.</p>}
        </div>
        <RelevantResearchers specialty={specialties[discussion.category_key]} />
      </div>}
    {action && <ForumActionDialog id={id} selection={action} categories={categories} onClose={() => setAction(undefined)}
      onSaved={() => { if (action.kind === 'moderate') refresh(); setAction(undefined) }} />}
  </div>
}
