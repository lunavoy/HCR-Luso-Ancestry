import { Search, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { community, referenceLabels, type CommunityReference, type ReferenceKind } from '../../services/communityService'
import { errorText, ForumError } from './CommunityUI'

export function ReferencePicker({ kind, value, onSelect, documentId, recordId, disabled = false }: {
  kind: ReferenceKind
  value?: CommunityReference
  onSelect: (value?: CommunityReference) => void
  documentId?: string
  recordId?: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<CommunityReference[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!open || disabled) return
    let live = true
    setError(''); setItems(undefined)
    const timer = window.setTimeout(() => {
      community.findReferences(kind, query.trim(), documentId, recordId).then(rows => { if (live) setItems(rows) })
        .catch(reason => { if (live) setError(errorText(reason)) })
    }, 180)
    return () => { live = false; window.clearTimeout(timer) }
  }, [open, disabled, kind, query, documentId, recordId, attempt])

  const label = referenceLabels[kind]
  return <div className="forum-reference-picker">
    {value ? <div className="forum-selected-reference">
      <span><strong>{label}</strong><br />{value.label}</span>
      <button disabled={disabled} className="icon-button" aria-label={`Remover ${label.toLowerCase()}`} type="button" onClick={() => onSelect()}><X size={16} aria-hidden="true" /></button>
    </div> : <button disabled={disabled} className="secondary-button" aria-expanded={open && !disabled} type="button" onClick={() => setOpen(current => !current)}>
      <Search size={15} aria-hidden="true" /> {label}
    </button>}
    {open && !value && !disabled && <div className="forum-picker-results">
      <label>Pesquisar {label.toLowerCase()}
        <input value={query} maxLength={120} onChange={event => setQuery(event.target.value)} type="search" />
      </label>
      {error ? <ForumError message={error} retry={() => setAttempt(value => value + 1)} />
        : !items ? <p className="forum-feedback" role="status">Buscando referências…</p>
        : !items.length ? <p className="forum-feedback">Nenhum resultado no acervo compartilhado.</p>
        : <ul>{items.map(item => <li key={`${item.id}:${item.record_id ?? ''}`}>
          <button type="button" onClick={() => { onSelect(item); setOpen(false); setQuery('') }}>
            <strong>{item.label}</strong>{item.context && <span>{item.context}</span>}
          </button>
        </li>)}</ul>}
    </div>}
  </div>
}
