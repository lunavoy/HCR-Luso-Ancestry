import { Bot, Cpu, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getAiStatus, type AiStatus } from '../../services/dataService'
import { pollWhileVisible } from '../../utils/visiblePoll'
import './ai.css'

/** Estado do PC que executa a IA (worker). Consulta a cada 15 s enquanto visível. */
export function useAiStatus(enabled = true) {
  const [status, setStatus] = useState<AiStatus | null>(null)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const poller = pollWhileVisible(async () => {
      try {
        const value = await getAiStatus()
        if (!cancelled) setStatus(value)
      } catch {
        // Sem resposta: mantém o último estado e tenta de novo.
      }
      return 15000
    })
    return () => { cancelled = true; poller.stop() }
  }, [enabled])
  return status
}

/** Uma linha: o PC com a IA está ligado? Quantas tarefas esperam? */
export function AiWorkerStatus({ status }: { status: AiStatus | null }) {
  if (!status) return <p className="ai-status"><span className="ai-dot" /> Verificando o PC com a IA…</p>
  if (status.mode === 'local') return <p className="ai-status is-online"><span className="ai-dot" /> A IA roda neste computador.</p>
  if (!status.available) return <p className="ai-status is-offline"><span className="ai-dot" /> A fila da IA ainda não foi criada no banco (migration 055).</p>
  const queue = status.queued ? ` · ${status.queued} na fila` : ''
  return status.online
    ? <p className="ai-status is-online"><span className="ai-dot" /> PC ligado · {status.workers[0]?.device}{queue}</p>
    : <p className="ai-status is-offline"><span className="ai-dot" /> PC desligado{queue}. Para a IA trabalhar, abra <code>scripts\start-ai-worker.cmd</code> no seu PC.</p>
}

/** Caixa da administração no painel do editor: segmentar a página ou o livro. */
export function AiSegmentBox({ status, pageEmpty, busy, message, onPage, onBook }: {
  status: AiStatus | null
  pageEmpty: boolean
  busy?: boolean
  message?: string
  onPage?: () => void
  onBook?: () => void
}) {
  return (
    <section className="ai-box" aria-label="Segmentação pela IA">
      <header><Sparkles size={16} aria-hidden="true" /><strong>Segmentação pela IA</strong><span className="badge">Administração</span></header>
      <p className="ai-box-hint">{pageEmpty ? 'Esta página ainda não tem contornos. Peça à IA para propor as áreas, linhas e palavras.' : 'A IA já propôs os contornos desta página.'}</p>
      <div className="ai-box-actions">
        {onPage && pageEmpty && <button className="primary-button" type="button" disabled={busy} onClick={onPage}><Bot size={16} /> Segmentar esta página</button>}
        {onBook && <button className="secondary-button" type="button" disabled={busy} onClick={onBook}><Cpu size={16} /> Segmentar o livro inteiro</button>}
      </div>
      {message && <p className="ai-box-message" role="status">{message}</p>}
      <AiWorkerStatus status={status} />
    </section>
  )
}
