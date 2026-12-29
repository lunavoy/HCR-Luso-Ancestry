import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiDataService } from '../../services/dataService'
import { pollWhileVisible } from '../../utils/visiblePoll'
import type { Page, PageWorkflowStage } from '../../types/domain'
const stageLabels: Record<PageWorkflowStage, string> = {
  segment: '1. Segmentar',
  segmenting: 'Segmentando...',
  'segmentation-error': '1. Falha na segmentação',
  transcribe: '2. Transcrever',
  validate: '3. Validar',
  validated: 'Validada',
}

const emptyWorkflow: Record<string, PageWorkflowStage> = {}

export function useDocumentWorkflow(documentId: string | undefined, refreshKey: string) {
  const [workflow, setWorkflow] = useState<{ documentId: string; stages: Record<string, PageWorkflowStage> }>()
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    if (!documentId) return
    let cancelled = false
    // O fluxo do livro custa ~2 s no servidor. Relido a cada gravação (refreshKey)
    // e, para ver o trabalho de outras pessoas, a cada 60 s com a aba à vista
    // (10 s enquanto alguma página segmenta).
    const poller = pollWhileVisible(async () => {
      let segmenting = false
      try {
        const stages = await apiDataService.getDocumentWorkflow(documentId)
        if (!cancelled) {
          setWorkflow({ documentId, stages })
          setLoadFailed(false)
        }
        segmenting = Object.values(stages).includes('segmenting')
      } catch {
        if (!cancelled) setLoadFailed(true)
      }
      return segmenting ? 10000 : 60000
    })
    return () => {
      cancelled = true
      poller.stop()
    }
  }, [documentId, refreshKey])
  return { workflow: workflow && workflow.documentId === documentId ? workflow.stages : emptyWorkflow, loadFailed }
}

export function PageThumbnails({ pages, activePageId, workflow, loadFailed }: {
  pages: Page[]
  activePageId: string
  workflow: Record<string, PageWorkflowStage>
  loadFailed: boolean

}) {
  const navigate = useNavigate()
  const current = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [activePageId])
  return (
    <nav className="thumbnail-list" aria-label="Páginas do livro">
        {pages.map(page => (
          <button ref={page.id === activePageId ? current : undefined} aria-current={page.id === activePageId ? "page" : undefined} title={page.originalFilename} className={`thumbnail-item ${page.id === activePageId ? 'is-active' : ''}`} key={page.id} onClick={() => navigate(`/viewer/${page.id}`)} type="button">
            <div className="thumbnail-image">{page.imageUrl ? <img loading="lazy" src={page.imageUrl} alt="" /> : <span className="no-image">Sem imagem</span>}<span>{String(page.pageNumber).padStart(2, '0')}</span></div>
            <div className="thumbnail-info"><span className={`status-badge status-${workflow[page.id] ? `workflow-${workflow[page.id]}` : 'processing'}`}>
              {stageLabels[workflow[page.id]] ?? (loadFailed ? 'Etapa indisponível' : 'Consultando etapa…')}
            </span></div>
          </button>
        ))}
    </nav>
  )
}
