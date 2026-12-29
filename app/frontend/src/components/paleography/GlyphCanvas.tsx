import { useRef, useState } from 'react'
import { Circle, Group, Image as CanvasImage, Layer, Line, Stage } from 'react-konva'
import type Konva from 'konva'
import { useElementSize } from '../../hooks/useElementSize'
import { useImageElement } from '../../hooks/useImageElement'
import type { Annotation, Page, Point } from '../../types/domain'
import type { Glyph, GlyphGeometry } from '../../types/paleography'
import { insertGlyphVertex, MAX_GLYPH_VERTICES, rectanglePoints, removeGlyphVertex, toPagePoint } from '../../utils/paleographyGeometry'

export type GlyphTool = 'select' | 'rectangle' | 'polygon' | 'vertices' | 'stroke' | 'pan'
interface Props {
  page: Page; line: Annotation; glyphs: Glyph[]; selected?: string
  geometry: GlyphGeometry; onChange: (geometry: GlyphGeometry) => void
  onSelect: (glyph: Glyph) => void; disabled?: boolean
  tool: GlyphTool; onToolChange: (tool: GlyphTool) => void
}
export function GlyphCanvas({ page, line, glyphs, selected, geometry, onChange, onSelect, disabled, tool, onToolChange }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const stage = useRef<Konva.Stage>(null)
  const size = useElementSize(host)
  const { image, error, loading } = useImageElement(page.imageUrl)
  const [showOthers, setShowOthers] = useState(true)
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState<Point>({ x: 24, y: 40 })
  const [draft, setDraft] = useState<Point[]>([])
  const [selectedVertex, setSelectedVertex] = useState<number | null>(null)
  const gesture = useRef<{ start: Point; pointer: Point; offset: Point; path: Point[] } | null>(null)
  const minX = Math.max(0, Math.min(...line.polygon.map(p => p.x)) - 24)
  const minY = Math.max(0, Math.min(...line.polygon.map(p => p.y)) - 24)
  const maxX = Math.min(page.width, Math.max(...line.polygon.map(p => p.x)) + 24)
  const maxY = Math.min(page.height, Math.max(...line.polygon.map(p => p.y)) + 24)
  const fit = Math.min((Math.max(size.width, 100) - 48) / Math.max(1, maxX - minX), 2)
  const scale = Math.max(0.01, fit * zoom)
  const pixels = (points: Point[]) => points.flatMap(p => [p.x * page.width, p.y * page.height])
  const pointer = () => stage.current?.getPointerPosition()
  const normalized = (p: Point) => toPagePoint(p, offset, scale, { x: minX, y: minY }, page.width, page.height)
  const focusCanvas = () => host.current?.focus({ preventScroll: true })
  const start = (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if ('button' in event.evt && event.evt.button !== 0) return
    focusCanvas()
    const p = pointer()
    if (!p || disabled || !image || tool === 'select' || tool === 'vertices') return
    const n = normalized(p)
    if (tool === 'polygon') { setDraft(current => current.length < MAX_GLYPH_VERTICES ? [...current, n] : current); return }
    if (tool === 'stroke' && geometry.points.length < 3) return
    gesture.current = { start: n, pointer: p, offset, path: [n] }
  }
  const move = () => {
    const p = pointer(), current = gesture.current
    if (!p || !current || disabled) return
    if (tool === 'pan') setOffset({ x: current.offset.x + p.x - current.pointer.x, y: current.offset.y + p.y - current.pointer.y })
    if (tool === 'rectangle') setDraft(rectanglePoints(current.start, normalized(p)))
    if (tool === 'stroke') { current.path.push(normalized(p)); setDraft([...current.path]) }
  }
  const finish = () => {
    const current = gesture.current
    if (!current) return
    if (tool === 'rectangle') {
      const p = pointer()
      if (p && Math.hypot(p.x-current.pointer.x, p.y-current.pointer.y) > 3)
        onChange({ kind: 'rectangle', points: rectanglePoints(current.start, normalized(p)), strokes: [] })
    }
    if (tool === 'stroke' && current.path.length > 1)
      onChange({ ...geometry, strokes: [...geometry.strokes, current.path] })
    gesture.current = null; setDraft([])
  }
  const changeTool = (next: GlyphTool) => {
    onToolChange(next); setDraft([]); setSelectedVertex(null); gesture.current = null
  }
  const closePolygon = () => {
    if (disabled || draft.length < 3) return
    onChange({ kind: 'polygon', points: draft, strokes: [] })
    changeTool('vertices')
  }
  const updateVertices = (points: Point[]) => {
    if (!disabled && points !== geometry.points) onChange({ ...geometry, kind: 'polygon', points })
  }
  const removeVertex = (index: number) => {
    const points = removeGlyphVertex(geometry.points, index)
    if (points !== geometry.points) { updateVertices(points); setSelectedVertex(null) }
  }
  const dragVertex = (index: number, node: Konva.Node) => {
    const point = { x: Math.max(0, Math.min(1, node.x()/page.width)), y: Math.max(0, Math.min(1, node.y()/page.height)) }
    node.position({ x: point.x*page.width, y: point.y*page.height })
    updateVertices(geometry.points.map((p, i) => i === index ? point : p))
  }
  function changeZoom(value: number) {
    const next = Math.max(0.5, Math.min(12, value)), ratio = next / zoom
    setOffset(p => ({ x: size.width/2 - (size.width/2-p.x)*ratio, y: size.height/2 - (size.height/2-p.y)*ratio }))
    setZoom(next)
  }
  return <div className="glyph-editor">
    <div className="glyph-tools" role="toolbar" aria-label="Ferramentas de anotação">
      {([['select', 'Selecionar'], ['rectangle', 'Retângulo'], ['polygon', 'Polígono'], ['vertices', 'Editar vértices'], ['stroke', 'Traços'], ['pan', 'Mover']] as const).map(([value, label]) =>
        <button className="btn secondary small" type="button" key={value} disabled={disabled || (value === 'vertices' && geometry.points.length < 3)} aria-pressed={tool === value} onClick={() => changeTool(value)}>{label}</button>)}
      <button className="btn secondary small" type="button" disabled={disabled || tool !== 'polygon' || draft.length < 3} onClick={closePolygon}>Concluir polígono</button>
      {tool === 'polygon' && <><output aria-label="Pontos do novo polígono">{draft.length} pontos</output>
        <button className="btn secondary small" type="button" disabled={disabled || !draft.length} onClick={() => setDraft(points => points.slice(0, -1))}>Desfazer ponto</button>
        <button className="btn secondary small" type="button" disabled={disabled || !draft.length} onClick={() => setDraft([])}>Cancelar polígono</button></>}
      {tool === 'vertices' && <><output aria-label="Quantidade de vértices">{geometry.points.length} vértices</output>
        <button className="btn secondary small" type="button" disabled={disabled || selectedVertex === null || geometry.points.length <= 3} onClick={() => { if (selectedVertex !== null) removeVertex(selectedVertex) }}>Excluir vértice</button></>}
      <button className="btn secondary small" type="button" disabled={disabled || !geometry.strokes.length} onClick={() => onChange({ ...geometry, strokes: geometry.strokes.slice(0, -1) })}>Desfazer traço</button>
      <button className="btn secondary small" type="button" aria-label="Reduzir zoom" onClick={() => changeZoom(zoom / 1.3)}>−</button>
      <span>{Math.round(zoom * 100)}%</span>
      <button className="btn secondary small" type="button" aria-label="Ampliar zoom" onClick={() => changeZoom(zoom * 1.3)}>+</button>
      <button className="btn secondary small" type="button" onClick={() => { setZoom(1); setOffset({ x: 24, y: 40 }) }}>Ajustar</button>
      <label className="glyph-toggle"><input type="checkbox" checked={showOthers} onChange={event => setShowOthers(event.target.checked)} />Outros contornos</label>
    </div>
    <p className="glyph-hint">{tool === 'select' ? 'Clique em um contorno salvo ou escolha o caractere na lista. Para criar outro, use Novo caractere.' : tool === 'rectangle' ? 'Arraste para delimitar o caractere. Use Editar vértices para acrescentar pontos e ajustar o contorno.' : tool === 'polygon' ? 'Desenhe um novo contorno com cliques. Clique no primeiro ponto ou pressione Enter para concluir; Backspace desfaz um ponto e Esc cancela.' : tool === 'vertices' ? 'Arraste vértices · clique num ponto médio verde para adicionar · botão direito num vértice para excluir. Você também pode selecionar um ponto e usar Excluir vértice ou Delete. Mínimo de 3 pontos.' : tool === 'stroke' ? 'Desenhe sobre o caractere ativo, mesmo onde outros se sobrepõem. Os traços ficam separados da imagem.' : 'Arraste para mover a linha ampliada.'}</p>
    <div className="glyph-canvas" ref={host} tabIndex={0} role="group" aria-label="Imagem e contorno do caractere"
      onKeyDown={event => {
        if (disabled) return
        if (tool === 'polygon' && ['Enter', 'Escape', 'Backspace'].includes(event.key)) {
          event.preventDefault()
          if (event.key === 'Enter') closePolygon()
          else if (event.key === 'Escape') setDraft([])
          else setDraft(points => points.slice(0, -1))
        } else if (tool === 'vertices' && selectedVertex !== null && ['Delete', 'Backspace'].includes(event.key)) {
          event.preventDefault(); removeVertex(selectedVertex)
        }
      }} style={{ cursor: tool === 'pan' ? 'grab' : tool === 'select' || tool === 'vertices' ? 'default' : 'crosshair' }}>
      {(loading || error) && <p className="glyph-image-status" role="status">{loading ? 'Carregando imagem original…' : 'Imagem indisponível. Abra a página no navegador que contém o arquivo ou importe a imagem original.'}</p>}
      <Stage ref={stage} width={size.width} height={size.height} onMouseDown={start} onMouseMove={move} onMouseUp={finish}
        onTouchStart={start} onTouchMove={move} onTouchEnd={finish} onMouseLeave={finish}>
        <Layer><Group x={offset.x-minX*scale} y={offset.y-minY*scale} scaleX={scale} scaleY={scale}>
          {image && <CanvasImage image={image} x={minX} y={minY} width={maxX-minX} height={maxY-minY}
            crop={{ x: minX, y: minY, width: maxX-minX, height: maxY-minY }} listening={false} />}
          <Line points={line.polygon.flatMap(p => [p.x, p.y])} closed stroke="#68a8e8" strokeWidth={1/scale} dash={[5/scale, 4/scale]} listening={false} />
          {showOthers && glyphs.filter(g => g.id !== selected).map(g => <Line key={g.id} points={pixels(g.geometry.points)} closed
            stroke={g.status === 'validated' ? '#55b884' : '#e8b754'} fill="#68a8e815" strokeWidth={1.5/scale}
            listening={tool === 'select' && !disabled}
            onMouseDown={e => { e.cancelBubble = true; onSelect(g) }}
            onTouchStart={e => { e.cancelBubble = true; onSelect(g) }} />)}
          {geometry.points.length >= 3 && <Line points={pixels(geometry.points)} closed stroke="#ffc76b" fill="#ffc76b18" strokeWidth={2/scale} listening={false} />}
          {geometry.strokes.map((path, i) => <Line key={i} points={pixels(path)} stroke="#ec74dc" strokeWidth={2/scale} lineCap="round" listening={false} />)}
          {draft.length > 0 && <Line points={pixels(draft)} closed={tool === 'rectangle'} stroke={tool === 'stroke' ? '#ec74dc' : '#ffc76b'} strokeWidth={2/scale} listening={false} />}
          {tool === 'polygon' && draft.map((p, i) => <Circle key={`draft-${i}`} x={p.x*page.width} y={p.y*page.height}
            radius={(i === 0 ? 5.5 : 3.5)/scale} fill={i === 0 ? '#ffc76b' : '#fff'} stroke="#201b12" strokeWidth={1/scale}
            listening={i === 0 && draft.length >= 3 && !disabled}
            onMouseDown={e => { e.cancelBubble = true; if (e.evt.button === 0) closePolygon() }}
            onTouchStart={e => { e.cancelBubble = true; closePolygon() }} />)}
          {tool === 'vertices' && geometry.points.map((p, i) => {
            const next = geometry.points[(i + 1) % geometry.points.length]
            return <Circle key={`mid-${i}`} x={(p.x+next.x)*page.width/2} y={(p.y+next.y)*page.height/2} radius={3.5/scale}
              fill="#ffe600cc" stroke="#00e676" strokeWidth={1/scale} listening={!disabled && geometry.points.length < MAX_GLYPH_VERTICES}
              onMouseDown={e => { e.cancelBubble = true; focusCanvas() }} onTouchStart={e => { e.cancelBubble = true; focusCanvas() }}
              onClick={e => { e.cancelBubble = true; if (e.evt.button === 0) { updateVertices(insertGlyphVertex(geometry.points, i)); setSelectedVertex(i + 1) } }}
              onTap={e => { e.cancelBubble = true; updateVertices(insertGlyphVertex(geometry.points, i)); setSelectedVertex(i + 1) }} />
          })}
          {tool === 'vertices' && geometry.points.map((p, i) => <Circle key={`vertex-${i}`} x={p.x*page.width} y={p.y*page.height} radius={5.5/scale}
            fill={i === selectedVertex ? '#fff' : '#ffe600'} stroke="#201b12" strokeWidth={1.5/scale} draggable={!disabled} listening={!disabled}
            onMouseDown={e => { e.cancelBubble = true; focusCanvas(); setSelectedVertex(i) }}
            onTouchStart={e => { e.cancelBubble = true; focusCanvas(); setSelectedVertex(i) }}
            onContextMenu={e => { e.evt.preventDefault(); e.cancelBubble = true; removeVertex(i) }}
            onDragMove={e => dragVertex(i, e.target)} onDragEnd={e => dragVertex(i, e.target)} />)}
        </Group></Layer>
      </Stage>
    </div>
    <p className="glyph-hint">Azul: linha de origem · amarelo: seleção · rosa: traços manuais. Coordenadas relativas à página original.</p>
  </div>
}
