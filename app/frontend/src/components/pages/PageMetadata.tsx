import { useEffect, useState } from 'react'
import { FileImage, Hash, Maximize2, RotateCw, ShieldCheck, Trash2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { apiDataService } from '../../services/dataService'
import type { Document, Page, PageWorkflowStatus } from '../../types/domain'
import { formatBytes, formatDate } from '../../utils/format'
import { StatusBadge } from '../ui/StatusBadge'

const workflowLabels: Record<PageWorkflowStatus, string> = { pending: 'Pendente', in_progress: 'Em andamento', completed: 'Concluída' }
const byteLocationLabels = { storage: 'armazenada na aplicação', remote: 'carregada da fonte remota', browser: 'cache temporária do navegador' }

export function PageMetadata({ page, document, periciaHref, onRemoveCachedImage, onWorkflowStatusChange }: {
  page: Page; document?: Document
  /** Perícia (nível Vinho): exame físico em etapa própria, fora da segmentação. */
  periciaHref?: string
  /** IMP-02/03: remove a imagem da cache do navegador (registro e anotações mantidos). */
  onRemoveCachedImage?: () => void
  onWorkflowStatusChange: (status: PageWorkflowStatus) => Promise<void>
}) {
  const [history, setHistory] = useState<{ previous_status: PageWorkflowStatus | null; new_status: PageWorkflowStatus; changed_by: string; changed_at: string }[]>([])
  const [workflowSaving, setWorkflowSaving] = useState(false)
  useEffect(() => { void apiDataService.getPageWorkflowHistory(page.id).then(setHistory).catch(() => setHistory([])) }, [page.id, page.workflowUpdatedAt])
  const updateWorkflow = async (status: PageWorkflowStatus) => {
    setWorkflowSaving(true)
    try { await onWorkflowStatusChange(status); setHistory(await apiDataService.getPageWorkflowHistory(page.id)) }
    finally { setWorkflowSaving(false) }
  }
  return (
    <section className="transcription-panel">
      <h3>Dados da imagem</h3>
      <p>Classificação da folha (frente, verso, capa, papel solto…), conservação e danos são registrados na Perícia.</p>
      {periciaHref && <Link className="secondary-button" to={periciaHref}><ShieldCheck size={15} /> Abrir esta página na Perícia</Link>}
      <dl className="page-metadata">
      <div><dt><FileImage size={14} /> Arquivo</dt><dd>{page.originalFilename}</dd></div>
      <div><dt><Hash size={14} /> Página</dt><dd>{page.pageNumber}</dd></div>
      <div><dt><Maximize2 size={14} /> Dimensões</dt><dd>{page.width} × {page.height} px</dd></div>
      <div><dt><RotateCw size={14} /> Rotação</dt><dd>{page.rotation}°</dd></div>
      <div><dt>Tamanho</dt><dd>{formatBytes(page.fileSize)}</dd></div>
      <div><dt>Importada</dt><dd>{formatDate(page.importedAt)}</dd></div>
      <div><dt>Estado</dt><dd><StatusBadge status={page.status} /></dd></div>
      <div><dt>Estado de trabalho (ORG-03)</dt><dd><select aria-label="Estado de trabalho da página" value={page.workflowStatus} disabled={workflowSaving} onChange={event => void updateWorkflow(event.target.value as PageWorkflowStatus)}><option value="pending">Pendente</option><option value="in_progress">Em andamento</option><option value="completed">Concluída</option></select></dd></div>
      <div><dt>Última alteração</dt><dd>{page.workflowUpdatedAt ? new Date(page.workflowUpdatedAt).toLocaleString('pt-PT') : 'Sem alterações'}</dd></div>
      <div><dt>URL de origem</dt><dd>{page.sourceUrl
        ? <a href={page.sourceUrl} target="_blank" rel="noreferrer">{page.sourceUrl}</a>
        : '—'}</dd></div>
      <div><dt>Entidade detentora</dt><dd>{document?.holder ?? '—'}</dd></div>
      <div><dt>Referência arquivística</dt><dd>{document?.archivalReference || '—'}</dd></div>
      <div><dt>Localização dos bytes da imagem</dt><dd>{page.byteLocation ? byteLocationLabels[page.byteLocation] : 'não informada'}</dd></div>
      </dl>
      {history.length > 0 && <details className="page-workflow-history"><summary>Histórico de estados ({history.length})</summary><ol>{history.map((entry, index) => <li key={`${entry.changed_at}-${index}`}><strong>{workflowLabels[entry.new_status]}</strong> · {new Date(entry.changed_at).toLocaleString('pt-PT')} · utilizador {entry.changed_by}</li>)}</ol></details>}
      {onRemoveCachedImage && (
        <button className="secondary-button" type="button" onClick={onRemoveCachedImage}>
          <Trash2 size={15} /> Remover imagem da cache do navegador
        </button>
      )}
      <small>A remoção só apaga a cópia local; metadados e anotações permanecem.</small>
    </section>
  )
}
