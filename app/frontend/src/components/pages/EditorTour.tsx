import { useCallback, useEffect, useLayoutEffect, useState } from 'react'

/** Passos do tour: cada um aponta um botão marcado com `data-tour`. */
export const EDITOR_TOUR_STEPS = [
  { target: 'select', title: 'Selecionar', key: 'V', text: 'Clique numa marcação para ver e corrigir o que ela diz.' },
  { target: 'pan', title: 'Mover a imagem', key: 'H', text: 'Arraste para andar pela página. A roda do mouse aproxima e afasta.' },
  { target: 'area', title: 'Confirmar por área', key: 'A', text: 'Arraste um retângulo para escolher várias marcações de uma vez.' },
  { target: 'add', title: 'Nova', key: 'P', text: 'Contorne algo que a IA não marcou: um registro, uma linha ou uma palavra.' },
  { target: 'vertices', title: 'Ajustar contorno', key: 'E', text: 'Arraste os pontos da marcação para que ela cubra o texto certo.' },
  { target: 'undo', title: 'Desfazer', key: 'Ctrl Z', text: 'Errou? Volte o último passo.' },
  { target: 'zoom', title: 'Aproximar e afastar', key: '+  −  0', text: 'Use + e − para o zoom e 0 para ver a página inteira.' },
  { target: 'next-page', title: 'Trocar de página', key: '←  →', text: 'Use as setas redondas nos lados da imagem, ou as setas do teclado.' },
  { target: 'save', title: 'Salvar', key: 'Ctrl S', text: 'Quando terminar, salve. O botão mostra quantas alterações há por salvar.' },
] as const

export function useEditorTour() {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return { open, start: () => setOpen(true), close }
}

export function EditorTour({ onClose }: { onClose: () => void }) {
  const [index, setIndex] = useState(0)
  const [box, setBox] = useState<DOMRect | null>(null)
  const step = EDITOR_TOUR_STEPS[index]

  useLayoutEffect(() => {
    const element = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`)
    element?.classList.add('is-tour-target')
    const measure = () => setBox(element ? element.getBoundingClientRect() : null)
    measure()
    window.addEventListener('resize', measure)
    return () => { element?.classList.remove('is-tour-target'); window.removeEventListener('resize', measure) }
  }, [step.target])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
      else if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); if (index < EDITOR_TOUR_STEPS.length - 1) setIndex(index + 1); else onClose() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [index, onClose])

  // O balão fica ao lado do botão; sem alvo visível, centralizado.
  const width = 300
  const style: React.CSSProperties = box
    ? box.left > window.innerWidth / 2
      ? { top: Math.max(12, Math.min(box.top, window.innerHeight - 220)), left: Math.max(12, box.left - width - 14) }
      : { top: Math.max(12, Math.min(box.top, window.innerHeight - 220)), left: Math.min(box.right + 14, window.innerWidth - width - 12) }
    : { top: '30%', left: `calc(50% - ${width / 2}px)` }
  const last = index === EDITOR_TOUR_STEPS.length - 1

  return (
    <div className="editor-tour" role="dialog" aria-modal="false" aria-labelledby="editor-tour-title" style={{ ...style, width }}>
      <span className="editor-tour-step">{index + 1} de {EDITOR_TOUR_STEPS.length}</span>
      <h3 id="editor-tour-title">{step.title} <kbd>{step.key}</kbd></h3>
      <p>{step.text}</p>
      <div className="editor-tour-actions">
        <button className="btn quiet small" type="button" onClick={onClose}>Pular</button>
        {index > 0 && <button className="secondary-button" type="button" onClick={() => setIndex(index - 1)}>Voltar</button>}
        <button className="primary-button" type="button" autoFocus onClick={() => last ? onClose() : setIndex(index + 1)}>{last ? 'Começar' : 'Próximo'}</button>
      </div>
    </div>
  )
}
