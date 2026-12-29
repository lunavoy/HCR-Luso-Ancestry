import { DialogBackdrop } from '../components/ui/DialogBackdrop'
import { ArrowLeft, ExternalLink, FileImage, Import, Lock, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { bookSegmentation, SegmentationBadge, SegmentationFilter, type SegmentationFilterValue } from '../components/ui/SegmentationFilter'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { apiDataService } from '../services/dataService'
import { useAppStore } from '../stores/useAppStore'
import type { Collection, CreateDocumentInput, Scribe } from '../types/domain'
import { StatusBadge } from '../components/ui/StatusBadge'
import { useAccountAccess } from '../components/auth/AccountAccess'
import { bookTitle, collectionPeriod, collectionTitle, sortBooksByDate, typePlural } from '../utils/collectionNaming'
import './collections.css'
import { RecordTypeIcon, recordTypeTone } from '../components/ui/RecordTypeIcon'

function ScribePicker({ selected, scribes, disabled, onChange }: {
  selected: string[]
  scribes: Scribe[]
  disabled?: boolean
  onChange: (ids: string[]) => void
}) {
  const names = scribes.filter(s => selected.includes(s.id)).map(s => s.name)
  return (
    <details className="scribe-picker">
      <summary className={names.length ? '' : 'is-empty'}>
        {names.length ? names.join(' · ') : 'Escribas: por identificar…'}
      </summary>
      <div className="scribe-picker-list">
        {scribes.map(scribe => (
          <label key={scribe.id} className="scribe-option">
            <input
              type="checkbox"
              checked={selected.includes(scribe.id)}
              disabled={disabled}
              onChange={event => onChange(
                event.target.checked
                  ? [...selected, scribe.id]
                  : selected.filter(id => id !== scribe.id),
              )}
            />
            <span>{scribe.name}</span>
          </label>
        ))}
        {!scribes.length && <small>Cadastre padres na página Padres primeiro.</small>}
      </div>
    </details>
  )
}

export function CollectionDetailPage() {
  const { collectionId } = useParams()
  const collection = useAppStore(state => state.collections.find(item => item.id === collectionId))
  const allDocuments = useAppStore(state => state.documents)
  const pages = useAppStore(state => state.pages)
  const addDocument = useAppStore(state => state.addDocument)
  const workspaceStatus = useAppStore(state => state.workspaceStatus)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [segFilter, setSegFilter] = useState<SegmentationFilterValue>('any')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const { admin } = useAccountAccess()
  const [adminOpen, setAdminOpen] = useState(false)
  const [form, setForm] = useState<CreateDocumentInput>({
    collectionId: collectionId ?? '',
    recordType: 'batismo',
    startYear: 1900,
    endYear: 1900,
    archivalReference: '',
    sourceUrl: '',
    scribeId: null,
    scribeIds: [],
  })
  const [scribes, setScribes] = useState<Scribe[]>([])
  const [assigningScribe, setAssigningScribe] = useState('')

  useEffect(() => {
    apiDataService.listScribes().then(setScribes).catch(() => setScribes([]))
  }, [])
  const documents = useMemo(
    () => sortBooksByDate(allDocuments.filter(document => document.collectionId === collectionId)),
    [allDocuments, collectionId],
  )

  if (!collection) return <main className="page-shell"><h1>{workspaceStatus === 'loading' || workspaceStatus === 'idle' ? 'Carregando coleção…' : 'Coleção não encontrada'}</h1></main>

  const openDialog = () => {
    const last = documents.at(-1)?.endYear
    setForm(current => ({ ...current, collectionId: collection.id, recordType: collection.recordType, startYear: last ? last + 1 : current.startYear, endYear: last ? last + 1 : current.endYear }))
    setError('')
    setDialogOpen(true)
  }

  const updateForm = <K extends keyof CreateDocumentInput>(key: K, value: CreateDocumentInput[K]) =>
    setForm(current => ({ ...current, [key]: value }))

  const createDocument = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    setSaving(true)
    try {
      const document = await apiDataService.createDocument(form)
      addDocument(document)
      setDialogOpen(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível cadastrar o livro.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="page-shell">
      <Link className="back-link" to="/collections"><ArrowLeft size={15} /> Coleções</Link>
      <section className="detail-hero">
        <div className={`detail-symbol type-mark ${recordTypeTone(collection.recordType)}`}><RecordTypeIcon type={collection.recordType} size={27} /></div>
        <div className="detail-title">
          <p className="eyebrow">{typePlural[collection.recordType] ?? 'Coleção'}{collection.isPrivate && <> · <Lock size={12} aria-hidden="true" /> Privada</>}</p>
          <h1>{collection.title}</h1>
          {collection.subtitle && <p className="collection-subtitle">{collection.subtitle}</p>}
          <div className="metadata-line"><span>{collection.parish}</span><span>{collection.municipality}</span><span>{collection.district}</span>{collectionPeriod(collection, allDocuments) && <span>{collectionPeriod(collection, allDocuments)}</span>}{collection.sourceUrl && <a href={collection.sourceUrl} target="_blank" rel="noreferrer">Fonte digital <ExternalLink size={13} /></a>}</div>
          {collection.notes && <p>{collection.notes}</p>}
        </div>
        <div className="detail-actions">
          {admin && <button className="secondary-button" onClick={() => setAdminOpen(true)} type="button"><Pencil size={16} /> Gerir coleção</button>}
          <Link className="secondary-button" to="/import-url"><Import size={16} /> Importar livro</Link>
          <button className="primary-button" onClick={openDialog} type="button"><Plus size={16} /> Novo livro</button>
        </div>
      </section>
      <section className="section-block">
        <div className="section-heading"><div><h2>Livros</h2><p>{documents.length ? `${documents.length} ${documents.length === 1 ? 'livro' : 'livros'}, do mais antigo ao mais recente.` : 'Importe um livro desta freguesia para começar.'}</p></div></div>
        <SegmentationFilter value={segFilter} onChange={setSegFilter} />
        <div className="book-grid">
          {documents.filter(document => segFilter === 'any' || bookSegmentation(pages, document.id).state === segFilter).map(document => {
            const documentPages = pages.filter(page => page.documentId === document.id)
            return (
              <article className="book-card" key={document.id}>
                <div className="book-spine"><span>{document.startYear || '—'}</span></div>
                <div className="book-card-content">
                  <div className="book-card-top"><StatusBadge status={document.status} /><SegmentationBadge {...bookSegmentation(pages, document.id)} /></div>
                  <h3>{document.title}</h3>
                  <details className="scribe-field"><summary>Escribas{document.scribes?.length ? ` (${document.scribes.length})` : ''}</summary>
                    <ScribePicker
                      selected={(document.scribes?.length
                        ? document.scribes.map(s => s.id)
                        : document.scribeId ? [document.scribeId] : [])}
                      scribes={scribes}
                      disabled={assigningScribe === document.id}
                      onChange={async ids => {
                        setAssigningScribe(document.id)
                        try {
                          await apiDataService.updateDocument(document.id, { scribeIds: ids })
                          const attached = scribes.filter(s => ids.includes(s.id))
                            .map((s, i) => ({ id: s.id, name: s.name, is_primary: i === 0 }))
                          useAppStore.setState(state => ({ documents: state.documents.map(item => item.id === document.id
                            ? { ...item, scribeId: ids[0] ?? null, scribes: attached }
                            : item) }))
                        } catch { /* mantém valor anterior */ }
                        setAssigningScribe('')
                      }}
                    />
                    <small>{document.scribes?.length
                      ? document.scribes.map(s => s.name).join(' · ')
                      : 'Um livro pode ter mais de um padre — marque todos que assinam nele.'}</small>
                  </details>
                  <div className="book-metrics"><span><FileImage size={15} /> {documentPages.length} páginas</span><strong>{documentPages.length ? Math.round(documentPages.filter(page => page.workflowStatus === 'completed').length / documentPages.length * 100) : 0}% concluído</strong></div>
                  <progress className="book-progress" value={documentPages.filter(page => page.workflowStatus === 'completed').length} max={documentPages.length || 1} aria-label="Percentagem de páginas concluídas" />
                  <div className="book-actions"><Link className="secondary-button" to={`/documents/${document.id}`}>Abrir livro</Link>{documentPages[0] ? <Link className="icon-button always-visible" to={`/viewer/${documentPages[0].id}`} title="Abrir no editor"><ExternalLink size={16} /></Link> : <Link className="icon-button always-visible" to={`/import/${document.id}`} title="Importar imagens"><Import size={16} /></Link>}</div>
                </div>
              </article>
            )
          })}
        </div>
      </section>
      {dialogOpen && (
        <DialogBackdrop onDismiss={() => setDialogOpen(false)} className="dialog-backdrop" onMouseDown={event => event.target === event.currentTarget && setDialogOpen(false)} role="presentation">
          <form className="dialog" onSubmit={createDocument}>
            <div className="dialog-header"><div><p className="eyebrow">{collection.title}</p><h2>Novo livro</h2></div><button className="icon-button bare" onClick={() => setDialogOpen(false)} type="button"><X size={18} /></button></div>
            <div className="form-grid">
              {([['bookNumber', 'Número do livro'], ['conservationState', 'Estado de conservação'], ['notes', 'Notas'], ['holder', 'Entidade detentora'], ['unitCode', 'Unidade arquivística']] as const).map(([key, label]) => <label key={key}><span>{label}</span><input value={form[key] ?? ''} onChange={event => updateForm(key, event.target.value)} /></label>)}
              <div className="field-pair"><label><span>Ano inicial</span><input type="number" value={form.startYear} onChange={event => updateForm('startYear', Number(event.target.value))} /></label><label><span>Ano final</span><input type="number" value={form.endYear} onChange={event => updateForm('endYear', Number(event.target.value))} /></label></div>
              <div className="full-field naming-preview" aria-live="polite"><span className="eyebrow">Nome do livro</span><strong>{bookTitle(collection.recordType, form.startYear, form.endYear) ?? 'Informe o ano'}</strong><small>Calculado a partir do tipo da coleção e do período.</small></div>
              <label><span>Referência arquivística</span><input required value={form.archivalReference} onChange={event => updateForm('archivalReference', event.target.value)} placeholder="PT/ADVRL/PRQ/…" /></label>
              <div className="full-field"><span className="field-caption">Escribas / párocos (opcional — marque todos que escrevem no livro)</span>
                <ScribePicker selected={form.scribeIds ?? (form.scribeId ? [form.scribeId] : [])} scribes={scribes}
                  onChange={ids => setForm(current => ({ ...current, scribeIds: ids, scribeId: ids[0] ?? null }))} />
              </div>
              <label className="full-field"><span>URL da fonte</span><input type="url" value={form.sourceUrl} onChange={event => updateForm('sourceUrl', event.target.value)} placeholder="https://…" /></label>
            </div>
            {error && <p className="error-text">{error}</p>}
            <div className="dialog-footer"><button className="secondary-button" onClick={() => setDialogOpen(false)} type="button">Cancelar</button><button className="primary-button" disabled={saving} type="submit">{saving ? 'A cadastrar…' : 'Cadastrar livro'}</button></div>
          </form>
        </DialogBackdrop>
      )}
      {adminOpen && <CollectionAdminDialog collection={collection} bookCount={documents.length} onClose={() => setAdminOpen(false)} />}
    </main>
  )
}

/** Somente administradores: nome, subtítulo, privacidade e exclusão. */
function CollectionAdminDialog({ collection, bookCount, onClose }: { collection: Collection; bookCount: number; onClose: () => void }) {
  const navigate = useNavigate()
  const updateCollection = useAppStore(state => state.updateCollection)
  const removeCollection = useAppStore(state => state.removeCollection)
  const automatic = collectionTitle(collection.recordType, collection.parish, collection.municipality, collection.district)
  const [title, setTitle] = useState(collection.title)
  const [subtitle, setSubtitle] = useState(collection.subtitle)
  const [isPrivate, setIsPrivate] = useState(collection.isPrivate)
  const [confirmText, setConfirmText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await action() } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível concluir.') } finally { setBusy(false) }
  }
  const save = (event: React.FormEvent) => {
    event.preventDefault()
    void run(async () => {
      updateCollection(await apiDataService.updateCollection(collection.id, {
        ...(title.trim() !== collection.title ? { title: title.trim() } : {}),
        subtitle: subtitle.trim(), isPrivate,
      }))
      onClose()
    })
  }
  return (
    <DialogBackdrop onDismiss={() => { if (!busy) onClose() }} className="dialog-backdrop" role="presentation">
      <form className="dialog collection-dialog collection-admin" onSubmit={save} aria-labelledby="collection-admin-title">
        <div className="dialog-header"><div><span className="eyebrow">Administração</span><h2 id="collection-admin-title">Gerir coleção</h2></div><button className="icon-button bare" onClick={onClose} type="button" aria-label="Fechar"><X size={19} /></button></div>
        <label><span>Nome da coleção</span><input value={title} onChange={e => setTitle(e.target.value)} minLength={3} maxLength={300} required />
          <small>{collection.titleLocked ? 'Nome definido manualmente — não é recalculado nas importações.' : 'Nome calculado do tipo e da freguesia. Ao editar, ele deixa de ser recalculado.'}</small></label>
        {collection.titleLocked && <button className="secondary-button" type="button" disabled={busy} onClick={() => void run(async () => {
          const saved = await apiDataService.updateCollection(collection.id, { resetTitle: true })
          updateCollection(saved); setTitle(saved.title)
        })}>Voltar ao nome automático ({automatic})</button>}
        <label><span>Subtítulo</span><input value={subtitle} onChange={e => setSubtitle(e.target.value)} maxLength={300} placeholder="Ex.: Paróquia de Nossa Senhora da Assunção" /></label>
        <div className="switch-row">
          <div><strong>Coleção privada</strong><p>Livros e páginas ficam visíveis só para administradores.</p></div>
          <button className="switch" type="button" role="switch" aria-checked={isPrivate} aria-label="Coleção privada" onClick={() => setIsPrivate(value => !value)} />
        </div>
        <div className="danger-zone">
          <strong>Excluir coleção</strong>
          <p>Apaga a coleção e {bookCount} {bookCount === 1 ? 'livro' : 'livros'}, com todas as páginas, áreas, linhas, registros e anotações. Não pode ser desfeito.</p>
          <label><span>Para confirmar, escreva <strong>EXCLUIR</strong></span><input value={confirmText} onChange={e => setConfirmText(e.target.value)} autoComplete="off" /></label>
          <button className="btn danger" type="button" disabled={busy || confirmText !== 'EXCLUIR'} onClick={() => void run(async () => {
            await apiDataService.deleteCollection(collection.id)
            removeCollection(collection.id)
            navigate('/collections')
          })}><Trash2 size={15} /> Excluir definitivamente</button>
        </div>
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="dialog-footer"><button className="secondary-button" onClick={onClose} type="button" disabled={busy}>Cancelar</button><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Salvando…' : 'Salvar'}</button></div>
      </form>
    </DialogBackdrop>
  )
}
