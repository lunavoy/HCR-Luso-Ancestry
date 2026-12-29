import { ArrowRight, Check, GitCommitHorizontal, Layers3, Loader2, Plus, Save, ScanLine } from 'lucide-react'
import { DocumentSemanticsHelp } from './DocumentSemanticsHelp'
import type { DrawKind } from '../pages/ViewerToolbar'
import type { SegmentProgress } from '../../types/domain'

export function FlowPanel({
  pageNumber,
  segmentedPages,
  bookPageCount,
  recordsWithoutLocalMainText,
  canOrganize,
  onDrawRegion,
  onClassifyRegions,
  hasLines,
  canSave,
  onEditLines,
  onAddLine,
  onSave,
  onSegmentBook,
  onSegmentPage,
  pageSegmentMessage,
  segmentingPage,
  bookQueueMessage,
  queuingBook,
  segmenting,
  segmentProgress,
}: {
  pageNumber: number
  segmentedPages: number
  bookPageCount: number
  recordsWithoutLocalMainText: number
  canOrganize: boolean
  onDrawRegion: (kind: DrawKind) => void
  onClassifyRegions: () => void
  hasLines: boolean
  canSave: boolean
  onEditLines: () => void
  onAddLine: () => void
  onSave: () => void
  onSegmentBook?: () => void
  /** Segmenta só a página aberta, enviando os bytes da cache do navegador (IMP-03). */
  onSegmentPage?: () => void
  pageSegmentMessage?: string
  segmentingPage?: boolean
  bookQueueMessage?: string
  queuingBook: boolean
  segmenting: boolean
  segmentProgress?: SegmentProgress | null
}) {
  const bookSegmented = bookPageCount > 0 && segmentedPages === bookPageCount && !segmenting
  const percent = segmentProgress?.percent

  return (
    <div className="flow-panel" role="region" aria-label="Etapas de organização da página" tabIndex={0}>
      <p className="flow-intro">Organize os registros e revise as linhas desta página.</p>
      <ol className="flow-steps">
        <li className={`flow-step ${bookSegmented ? 'is-done' : 'is-current'}`}>
          <span className="flow-marker">{bookSegmented ? <Check size={14} aria-hidden="true" /> : <ScanLine size={14} aria-hidden="true" />}</span>
          <div className="flow-body">
            <strong>1. Segmentação</strong>
            <p>A IA detecta áreas físicas, linhas e palavras. Essa detecção não identifica, por si só, os limites dos registros.</p>
            <small role="status">{segmentedPages} de {bookPageCount} páginas segmentadas{bookSegmented ? ' · Concluída' : ''}</small>
            {!bookSegmented && onSegmentBook && (
              <button className="secondary-button flow-action flow-action-primary" disabled={queuingBook} onClick={onSegmentBook} type="button">
                {queuingBook ? 'Enfileirando…' : 'Segmentar todas as páginas'}
              </button>
            )}
            {!bookSegmented && onSegmentPage && (
              <button className="secondary-button flow-action" disabled={segmentingPage || segmenting} onClick={onSegmentPage} type="button">
                {segmentingPage ? 'Segmentando…' : 'Segmentar só esta página'}
              </button>
            )}
            {pageSegmentMessage && <p className="flow-feedback" role="status">{pageSegmentMessage}</p>}
            {bookQueueMessage && <p className="flow-feedback" role="status">{bookQueueMessage}</p>}
            {segmentProgress?.status === 'error' && <p className="flow-feedback" role="alert">A segmentação desta página falhou.</p>}
            {segmenting && (
              <div className="segment-progress" role="status">
                <div className="segment-progress-head">
                  <Loader2 className="spin" size={15} aria-hidden="true" />
                  <strong>Página {pageNumber}</strong>
                  {percent != null && <span className="segment-percent">{percent}%</span>}
                </div>
              </div>
            )}
          </div>
        </li>
        <li className={`flow-step ${bookSegmented ? 'is-current' : ''}`}>
          <span className="flow-marker"><Layers3 size={14} aria-hidden="true" /></span>
          <div className="flow-body">
            <strong>2. Registro inteiro, texto principal e detalhes</strong>
            <details className="flow-guidance"><summary>Como organizar os registros?</summary>            <p><b>Primeiro, o registro inteiro.</b> Contorne cada registro separadamente. Essa marcação agrupa o ato, mas não substitui os contornos do texto e dos detalhes.</p>
            <p><b>Texto principal obrigatório.</b> Marque o texto que descreve cada batismo, casamento ou óbito e escolha “Texto principal”. Se continuar em outra página, associe os dois trechos ao mesmo registro.</p>
            <p><b>Componentes adicionais.</b> Marque números, títulos, assinaturas, selos e notas separadamente. Na aba Anotações, escolha a qual registro pertencem. Número de página e título do livro podem ficar sem associação.</p>
            <DocumentSemanticsHelp />
</details>
            {recordsWithoutLocalMainText > 0 && <p className="flow-feedback" role="status">Registros genealógicos sem texto principal vinculado nesta página (confira também as outras páginas): {recordsWithoutLocalMainText}.</p>}
            <div className="flow-line-actions">
              <div className="flow-action-option">
              <button className="secondary-button flow-action flow-action-primary" disabled={!canOrganize} onClick={() => onDrawRegion('record')} type="button">
                Marcar registro inteiro
              </button>
              <small>Contorne um registro por vez, sem juntar atos vizinhos.</small>
              </div>
              <div className="flow-action-option">
              <button className="secondary-button flow-action" disabled={!canOrganize} onClick={() => onDrawRegion('component')} type="button">
                Marcar texto principal ou detalhe
              </button>
              <small>Escolha o registro e o tipo: texto principal, assinatura, número ou selo.</small>
              </div>
              <button className="secondary-button flow-action" disabled={!canOrganize} onClick={onClassifyRegions} type="button">
                Escolher o tipo dos trechos
              </button>
            </div>
          </div>
        </li>
        <li className={`flow-step ${segmenting || !hasLines ? 'is-pending' : ''}`}>
          <span className="flow-marker"><GitCommitHorizontal size={14} aria-hidden="true" /></span>
          <div className="flow-body">
            <strong>3. Organização das linhas</strong>
            <p>Ajuste o traçado preservando linhas e palavras de cada área. O fim de um registro não deve ser unido ao início do seguinte.</p>
            <div className="flow-line-actions">
              <button className="secondary-button flow-action flow-action-primary" disabled={!hasLines || segmenting} onClick={onEditLines} type="button">
                Corrigir linhas
              </button>
              <button className="secondary-button flow-action" disabled={segmenting} onClick={onAddLine} type="button">
                <Plus size={13} aria-hidden="true" /> Adicionar linha
              </button>
              <button className="secondary-button flow-action" disabled={!canSave || segmenting} onClick={onSave} type="button">
                <Save size={13} aria-hidden="true" /> Salvar
              </button>
            </div>
          </div>
        </li>
      </ol>
      <p className="flow-next"><ArrowRight size={14} aria-hidden="true" /> Depois de salvar, abra a aba <strong>Transcrição</strong>.</p>
    </div>
  )
}
