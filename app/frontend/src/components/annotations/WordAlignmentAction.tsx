import { useEffect, useRef, useState } from 'react'
import { requestWordAlignment, wordAlignmentStatus, type LetterCheck } from '../../services/segmentationService'
import { pollWhileVisible } from '../../utils/visiblePoll'

/**
 * Refaz os contornos de palavras e sinais da página a partir do texto já
 * corrigido. O PC com a IA localiza cada palavra, «e», vírgula e ponto do
 * texto na imagem. Palavras já trabalhadas por pessoas ficam como estão.
 */
export function WordAlignmentAction({ pageId, disabled, onDone }: { pageId: string; disabled: boolean; onDone: () => Promise<void> | void }) {
  const [message, setMessage] = useState('')
  const [running, setRunning] = useState(false)
  const [letters, setLetters] = useState<LetterCheck[] | null>(null)
  const poll = useRef<{ stop: () => void } | null>(null)
  useEffect(() => () => poll.current?.stop(), [])
  useEffect(() => { poll.current?.stop(); setRunning(false); setMessage(''); setLetters(null) }, [pageId])

  const watch = () => {
    poll.current?.stop()
    poll.current = pollWhileVisible(async () => {
      const state = await wordAlignmentStatus(pageId)
      if (state.status === 'running') { setMessage(state.detail || 'O PC com a IA está localizando as palavras…'); return 2500 }
      poll.current?.stop()
      setRunning(false)
      if (state.status === 'done') {
        const words = state.result?.words ?? 0
        const checked = state.result?.letters_checked ?? 0
        const found = state.result?.letters ?? []
        setLetters(checked ? found : null)
        const lettersNote = checked ? ` Letras conferidas em ${checked} ${checked === 1 ? 'linha' : 'linhas'}: ${found.length ? `${found.length} para olhar de novo.` : 'nenhuma divergência.'}` : ''
        setMessage((words ? `Pronto: ${words} palavras e sinais refeitos pelo texto corrigido.` : 'Nenhuma palavra precisou ser refeita.') + lettersNote)
        await onDone()
      } else if (state.status === 'failed') setMessage(state.error || 'Não foi possível refazer as palavras.')
      return 60000
    })
  }

  const start = async () => {
    setRunning(true)
    setMessage('Enviando o pedido…')
    setLetters(null)
    try {
      const result = await requestWordAlignment(pageId)
      if (!result.queued) {
        setRunning(false)
        setMessage(result.detail || 'Nenhuma linha com texto corrigido e palavras ainda automáticas.')
        return
      }
      setMessage(`${result.lines} ${result.lines === 1 ? 'linha' : 'linhas'} na fila do PC com a IA…`)
      watch()
    } catch (error) {
      setRunning(false)
      setMessage(error instanceof Error ? error.message : 'Não foi possível pedir o ajuste das palavras.')
    }
  }

  return (
    <div className="word-alignment-action">
      <button className="btn quiet small" type="button" disabled={disabled || running} onClick={() => void start()}
        title="Usa o texto corrigido para desenhar o contorno de cada palavra e sinal e relê cada letra com o leitor de letras. Palavras já ajustadas por pessoas não mudam.">
        {running ? 'Refazendo palavras…' : 'Refazer palavras e conferir letras'}
      </button>
      {message && <small role="status">{message}</small>}
      {letters && letters.length > 0 && <ul className="letter-checks" aria-label="Letras para conferir">
        {letters.map(item => (
          <li key={`${item.line_id}-${item.index}`}>
            Linha {item.line}: «{item.context}» — o texto diz <b>{item.text}</b>, o leitor de letras viu <b>{item.reader}</b> ({Math.round(item.confidence * 100)}%)
          </li>
        ))}
      </ul>}
    </div>
  )
}
