import { ArrowLeft, Send } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAccount } from '../auth/AccountAccess'
import { useNotifications } from '../ui/Notifications'
import { community, type CommunityCategory, type CommunityReference, type ReferenceKind } from '../../services/communityService'
import { errorText, ForumError } from './CommunityUI'
import { ReferencePicker } from './ReferencePicker'

const kinds: ReferenceKind[] = ['document', 'page', 'record', 'place', 'person', 'relationship', 'researcher']
export const referenceKind = (value: string | null): ReferenceKind | undefined => kinds.find(kind => kind === value)
type References = Partial<Record<ReferenceKind, CommunityReference>>

export function CommunityComposer() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { notify } = useNotifications()
  const { admin, contributionsPaused } = useAccount()
  const [categories, setCategories] = useState<CommunityCategory[]>()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [category, setCategory] = useState(params.get('categoria') ?? '')
  const [tags, setTags] = useState('')
  const [references, setReferences] = useState<References>({})
  const [referenceLoading, setReferenceLoading] = useState(false)
  const [referenceError, setReferenceError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const request = useRef(crypto.randomUUID())
  const initialKind = referenceKind(params.get('referencia'))
  const initialId = params.get('id')

  useEffect(() => {
    let live = true
    setLoadError('')
    community.categories().then(rows => { if (live) setCategories(rows) })
      .catch(reason => { if (live) setLoadError(errorText(reason)) })
    return () => { live = false }
  }, [attempt])

  useEffect(() => {
    if (!initialKind || !initialId) return
    let live = true
    setReferenceLoading(true); setReferenceError('')
    community.getReference(initialKind, initialId).then(async reference => {
      const parent = reference.document_id && reference.kind !== 'document'
        ? await community.getReference('document', reference.document_id) : undefined
      if (live) setReferences(current => ({ ...current, document: parent ?? current.document, [reference.kind]: reference }))
    }).catch(reason => { if (live) setReferenceError(errorText(reason)) })
      .finally(() => { if (live) setReferenceLoading(false) })
    return () => { live = false }
  }, [initialKind, initialId])

  function choose(kind: ReferenceKind, value?: CommunityReference) {
    setReferences(current => {
      const next = { ...current, [kind]: value }
      if (kind === 'document' && value?.id !== current.document?.id) {
        delete next.page; delete next.record; delete next.relationship
      }
      if (kind === 'record' && value?.id !== current.record?.id) delete next.relationship
      return next
    })
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || referenceLoading) return
    const labels = [...new Set(tags.split(',').map(tag => tag.trim().toLowerCase()).filter(Boolean))]
    if (title.trim().length < 4 || body.trim().length < 10) {
      setError('Preencha o título e dê mais detalhes sobre sua discussão.'); return
    }
    if (labels.length > 6 || labels.some(tag => tag.length > 30)) {
      setError('Use até seis tags com no máximo 30 caracteres cada.'); return
    }
    setBusy(true); setError('')
    try {
      const links = Object.fromEntries(Object.entries(references).flatMap(([kind, ref]) => ref ? [[`${kind}_id`, ref.id]] : []))
      const { id } = await community.create({ title, body, category_key: category, tags: labels, request_id: request.current, ...links })
      notify({ title: 'Discussão publicada', tone: 'success' })
      navigate(`/comunidade/${id}`, { replace: true })
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }

  return <div className="forum-page forum-narrow">
    <Link className="forum-back" to="/comunidade"><ArrowLeft size={17} aria-hidden="true" /> Comunidade</Link>
    <header className="forum-page-heading"><h1>Criar discussão</h1><p>Compartilhe uma descoberta ou peça ajuda com sua pesquisa.</p></header>
    {contributionsPaused && !admin ? <p className="forum-feedback">Suas contribuições estão pausadas.</p>
      : loadError ? <ForumError message={loadError} retry={() => setAttempt(value => value + 1)} />
      : !categories ? <p role="status" className="forum-feedback">Carregando categorias…</p>
      : <form className="forum-form forum-surface" onSubmit={publish}>
        <fieldset disabled={busy}>
          <label>Título<input required minLength={4} maxLength={160} value={title} onChange={event => setTitle(event.target.value)} /></label>
          <label>Categoria<select required value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">Selecione uma categoria</option>
            {categories.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
          </select></label>
          <label>Descrição<textarea required minLength={10} maxLength={12000} rows={8} value={body} onChange={event => setBody(event.target.value)} /></label>
          <label>Tags <span>Opcional. Separe por vírgulas.</span>
            <input maxLength={185} value={tags} onChange={event => setTags(event.target.value)} />
          </label>
          <div className="forum-references-field">
            <h2>Referências</h2>
            <p>Vincule uma fonte do acervo compartilhado ou um perfil à discussão.</p>
            {referenceLoading && <p role="status">Carregando referência…</p>}
            {referenceError && <ForumError message={referenceError} />}
            <div className="forum-pickers">
              {kinds.filter(kind => (kind !== 'page' && kind !== 'record' || references.document || references[kind]) &&
                (kind !== 'relationship' || references.record || references[kind])).map(kind =>
                <ReferencePicker key={kind} kind={kind} value={references[kind]} onSelect={value => choose(kind, value)}
                  documentId={kind === 'page' || kind === 'record' ? references.document?.id : undefined}
                  recordId={kind === 'relationship' ? references.record?.id : undefined} disabled={referenceLoading} />)}
            </div>
          </div>
          {error && <ForumError message={error} />}
          <div className="forum-form-actions">
            <Link className="secondary-button" to="/comunidade">Cancelar</Link>
            <button className="primary-button" disabled={busy || referenceLoading} type="submit"><Send size={16} aria-hidden="true" /> {busy ? 'Publicando…' : 'Publicar discussão'}</button>
          </div>
        </fieldset>
      </form>}
  </div>
}
