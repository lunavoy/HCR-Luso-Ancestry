import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { useAccount } from '../auth/AccountAccess'
import { LEVEL_NAMES, STAGE_GUIDE, STAGES, guideLevel, stageHref, type StageId } from '../../services/stageService'
import '../../styles/stages.css'

export interface StageTarget { pageId?: string | null; recordId?: string | null }

export function StageNavigation({ stage, target, blocked }: {
  stage?: StageId
  target?: StageTarget
  blocked?: Partial<Record<StageId, string>>
}) {
  return (
    <nav className="stage-tabs" aria-label="Etapas do trabalho">
      {STAGES.map((item, index) => {
        const href = stageHref(item.id, { recordId: target?.recordId, pageId: target?.pageId })
        const reason = blocked?.[item.id]
        return <Link key={item.id} to={href} className={`stage-tab ${item.id === stage ? 'is-active' : ''} ${reason ? 'is-blocked' : ''}`}
          aria-current={item.id === stage ? 'page' : undefined} title={reason ?? item.question}>
          <span className="stage-tab-index" aria-hidden="true">{index + 1}</span>
          <span>{item.label}</span>
          {reason && <span className="stage-tab-lock">· bloqueada<span className="visually-hidden">: {reason}</span></span>}
        </Link>
      })}
    </nav>
  )
}

export function StageHeaderNavigation(props: Parameters<typeof StageNavigation>[0]) {
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null)
  useEffect(() => setHeaderSlot(document.getElementById('workspace-stage-navigation')), [])
  return headerSlot ? createPortal(<StageNavigation {...props} />, headerSlot) : null
}

/**
 * Cabeçalho das três etapas (abas de primeiro nível): identifica etapa, livro,
 * página ou registro, nível com ícone e nome, progresso na unidade certa e a
 * orientação do nível. Abrir uma aba nunca grava voto.
 */
export function StageTabs({ stage, book, unit, progress, target, blocked, action, tools, compact = false }: {
  stage: StageId
  book?: { id: string; title: string | null } | null
  unit?: string | null
  progress?: { done: number; total: number; label: string } | null
  target: StageTarget
  /** Contextualizar bloqueado: a aba continua acessível e mostra o motivo. */
  blocked?: Partial<Record<StageId, string>>
  compact?: boolean
  action?: ReactNode
  tools?: ReactNode
}) {
  const { level, admin } = useAccount()
  const effective = admin ? 'admin' as const : level
  const guide = STAGE_GUIDE[stage][guideLevel(effective)]
  return (
    <header className={`stage-header ${compact ? 'is-compact' : ''}`}>
      <StageHeaderNavigation stage={stage} target={target} blocked={blocked} />
      <div className="stage-header-row">
        <div className="stage-identity">
          <Link className="stage-queue-link" to={`/etapas/${stage}${book ? `?book=${encodeURIComponent(book.id)}` : ''}`}>
            <ArrowLeft size={15} aria-hidden="true" /> Lista da etapa
          </Link>
          {book && <Link className="stage-book" to={`/documents/${book.id}`} title="Abrir o livro">{book.title ?? 'Livro'}</Link>}
          {unit && <strong className="stage-unit">{unit}</strong>}
          {progress && progress.total > 0 && <span className="stage-progress">
            <progress value={progress.done} max={progress.total} aria-label={progress.label} />
            <span>{progress.done} de {progress.total} {progress.label}</span>
          </span>}
        </div>
        <div className="stage-identity-actions">{tools}{action ?? <span className="workspace-level stage-level" data-level={level}>
            <span className="workspace-level-icon" data-level={level} aria-hidden="true" />
            {LEVEL_NAMES[effective]}
          </span>}
        </div>
      </div>
      {!compact && <p className="stage-guide"><span className="stage-guide-actions">{guide.actions.join(' · ')}</span> {guide.message}</p>}
    </header>
  )
}

/** Símbolo + texto do estado (não depender só da cor). */
export function StatusMark({ status, label }: { status: 'validated' | 'doubt' | 'pending' | 'empty' | 'recheck' | 'mine'; label?: string }) {
  const symbol = { validated: '✓', doubt: '?', pending: '○', empty: '–', recheck: '!', mine: '•' }[status]
  const text = label ?? { validated: 'validada', doubt: 'com dúvida', pending: 'pendente', empty: 'sem leitura', recheck: 'reconferir', mine: 'sua decisão' }[status]
  return <span className={`status-mark is-${status}`}><span aria-hidden="true">{symbol}</span> {text}</span>
}
