import { useState } from 'react'
import type { Document } from '../../types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { apiDataService } from '../../services/dataService'
import { bookTitle } from '../../utils/collectionNaming'
import '../../pages/collections.css'

const fields = [
  ['record_type', 'Tipo de livro'], ['parish', 'Paróquia'],
  ['municipality', 'Concelho'], ['district', 'Distrito'], ['start_year', 'Ano inicial'],
  ['end_year', 'Ano final'], ['book_number', 'Número do livro'], ['unit_code', 'Unidade arquivística'],
  ['conservation_state', 'Estado de conservação'], ['holder', 'Entidade detentora'], ['notes', 'Notas'],
] as const
export function DocumentMetadataEditor({ document }: { document: Document }) {
  const collection = useAppStore(state => state.collections.find(c => c.id === document.collectionId))
  const addDocument = useAppStore(state => state.addDocument)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [form, setForm] = useState<Record<string, string>>({})
  const begin = () => {
    const location = document.parish || document.municipality || document.district ? document : collection
    setForm({ title: document.title, record_type: document.recordType || collection?.recordType || '',
      parish: location?.parish || '', municipality: location?.municipality || '',
      district: location?.district || '',
      start_year: String(document.startYear || collection?.startYear || ''), end_year: String(document.endYear || collection?.endYear || ''),
      book_number: document.bookNumber || '', unit_code: document.unitCode || '', conservation_state: document.conservationState || '',
      holder: document.holder || '', notes: document.notes || '' })
    setError(''); setOpen(true)
  }
  return <section>
    <button className="secondary-button" onClick={begin} type="button">Editar metadados do livro</button>
    {open && <form className="section-block" onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('')
      try {
        const updated = await apiDataService.saveDocumentMetadata(document.id, { ...form,
          start_year: form.start_year ? Number(form.start_year) : null,
          end_year: form.end_year ? Number(form.end_year) : null })
        addDocument(updated); setOpen(false)
      } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível salvar.') }
      finally { setBusy(false) }
    }}>
      <div className="form-grid">{fields.map(([key, label], index) => <label key={key}><span>{label}</span>
        <input disabled={busy} required={index < 4} type={key.endsWith('_year') ? 'number' : 'text'}
          min={key.endsWith('_year') ? 1 : undefined} max={key.endsWith('_year') ? 9999 : undefined}
          value={form[key] ?? ''} onChange={event => setForm(current => ({ ...current, [key]: event.target.value }))} />
      </label>)}</div>
      <div className="naming-preview" aria-live="polite"><span className="eyebrow">Nome do livro</span>
        <strong>{bookTitle(form.record_type, form.start_year ? Number(form.start_year) : null, form.end_year ? Number(form.end_year) : null) ?? 'Informe o ano'}</strong>
        <small>Calculado a partir do tipo e do período; não é editado à mão.</small></div>
      <p>Informe pelo menos um dos anos do período. Os demais campos após o período são opcionais.</p>
      {error && <p className="error-text" role="alert">{error}</p>}
      <button className="primary-button" disabled={busy} type="submit">{busy ? 'Salvando…' : 'Salvar metadados'}</button>
      <button className="secondary-button" disabled={busy} onClick={() => setOpen(false)} type="button">Cancelar</button>
    </form>}
  </section>
}
