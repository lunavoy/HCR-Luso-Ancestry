import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { DialogBackdrop } from '../ui/DialogBackdrop'

const OUTPUT = 500
const VIEW = 280

/** Enquadramento quadrado da foto: arrastar e aproximar; gera 500 × 500 px. */
export function AvatarCropDialog({ file, busy, onCancel, onConfirm }: {
  file: File
  busy: boolean
  onCancel: () => void
  onConfirm: (image: Blob) => void
}) {
  const [url, setUrl] = useState<string>()
  const [image, setImage] = useState<HTMLImageElement>()
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | undefined>(undefined)

  // O URL nasce e é revogado no mesmo efeito (o StrictMode monta duas vezes).
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file)
    let alive = true
    const img = new Image()
    img.onload = () => { if (alive) { setUrl(objectUrl); setImage(img) } }
    img.onerror = () => { if (alive) setError('Não foi possível abrir esta imagem. Use JPG, PNG ou WebP.') }
    img.src = objectUrl
    return () => { alive = false; URL.revokeObjectURL(objectUrl) }
  }, [file])

  // Escala base: o lado menor da imagem cobre o quadrado.
  const base = image ? VIEW / Math.min(image.naturalWidth, image.naturalHeight) : 1
  const scale = base * zoom
  const width = (image?.naturalWidth ?? 0) * scale
  const height = (image?.naturalHeight ?? 0) * scale
  const clamp = (x: number, y: number) => ({
    x: Math.min(0, Math.max(VIEW - width, x)),
    y: Math.min(0, Math.max(VIEW - height, y)),
  })
  // Centra ao abrir e mantém o quadro coberto ao mudar o zoom.
  useEffect(() => { if (image) setOffset(clamp((VIEW - width) / 2, (VIEW - height) / 2)) }, [image]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setOffset(o => clamp(o.x, o.y)) }, [zoom]) // eslint-disable-line react-hooks/exhaustive-deps

  function down(event: PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y }
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    setOffset(clamp(drag.current.ox + event.clientX - drag.current.x, drag.current.oy + event.clientY - drag.current.y))
  }
  function key(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 20 : 6
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }
    const delta = moves[event.key]
    if (!delta) return
    event.preventDefault()
    setOffset(o => clamp(o.x + delta[0], o.y + delta[1]))
  }
  function confirm() {
    if (!image) return
    const canvas = document.createElement('canvas')
    canvas.width = OUTPUT
    canvas.height = OUTPUT
    const context = canvas.getContext('2d')!
    const sourceSide = VIEW / scale
    context.drawImage(image, -offset.x / scale, -offset.y / scale, sourceSide, sourceSide, 0, 0, OUTPUT, OUTPUT)
    canvas.toBlob(blob => { if (blob) onConfirm(blob) }, 'image/jpeg', 0.92)
  }

  return <DialogBackdrop onDismiss={busy ? undefined : onCancel}>
    <div className="dialog profile-crop-dialog">
      <h2>Enquadrar foto de perfil</h2>
      <p>Arraste a imagem (ou use as setas do teclado) e ajuste o zoom. A foto fica quadrada, com 500 × 500 pixels.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : <>
        <div className="profile-crop-stage" style={{ width: VIEW, height: VIEW }} tabIndex={0} role="application"
          aria-label="Área de enquadramento. Use as setas para mover a foto." onPointerDown={down} onPointerMove={move}
          onPointerUp={() => { drag.current = undefined }} onKeyDown={key}>
          {image && url && <img src={url} alt="" draggable={false} style={{ width, height, transform: `translate(${offset.x}px, ${offset.y}px)` }} />}
          <span className="profile-crop-ring" aria-hidden="true" />
        </div>
        <label className="profile-crop-zoom">Zoom
          <input type="range" min={1} max={3} step={0.01} value={zoom} onChange={event => setZoom(Number(event.target.value))} />
        </label>
      </>}
      <div className="dialog-footer">
        <button className="secondary-button" type="button" disabled={busy} onClick={onCancel}>Cancelar</button>
        <button className="primary-button" type="button" disabled={busy || !image} onClick={confirm}>{busy ? 'Salvando…' : 'Usar esta foto'}</button>
      </div>
    </div>
  </DialogBackdrop>
}
