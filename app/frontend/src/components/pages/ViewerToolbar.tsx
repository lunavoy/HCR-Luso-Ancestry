import {
  Check, CircleHelp, Contrast, Hand, Layers, LocateFixed, Maximize, MousePointer2, Redo2, Undo2, ZoomIn, ZoomOut,
} from 'lucide-react'
import { useState } from 'react'
import type { AnnotationType } from '../../types/domain'
import { annotationColors, annotationLineOutlineColor } from '../../utils/regionColors'
import { IconButton } from '../ui/IconButton'
import type { PageCanvasHandle } from './PageCanvas'

type Tool = 'select' | 'pan' | 'polygon' | 'vertices' | 'line' | 'word' | 'area' | 'word-box'
export type DrawKind = 'region' | 'subregion' | 'record' | 'component'

const FILTER_TYPES: AnnotationType[] = ['region', 'line', 'word', 'record']
/** Mesmas cores e nomes que a imagem usa: a legenda corresponde ao que se vê. */
const LAYER_LABELS: Record<AnnotationType, string> = { region: 'Áreas', record: 'Registros', line: 'Linhas', word: 'Palavras' }
const LayerSwatch = ({ color }: { color: string }) => <span className="layer-swatch" style={{ borderColor: color, background: `color-mix(in srgb, ${color} 30%, transparent)` }} aria-hidden="true" />

export function ViewerToolbar({
  regionOnly = false, canvas, tool, zoom, canUndo, canRedo, canFocusSelection, onFocusSelection,
  draftPoints, visibleTypes, showLinePolygons = false, onToggleLinePolygons, onTool,
  onToggleType, onUndo, onRedo, contrast = 1, brightness = 1, onContrast, onBrightness, onHelp,
}: {
  regionOnly?: boolean
  canvas: React.RefObject<PageCanvasHandle | null>
  tool: Tool
  zoom: number
  canFocusSelection: boolean
  onFocusSelection: () => void
  canUndo: boolean
  canRedo: boolean
  draftPoints: number
  visibleTypes: Record<AnnotationType, boolean>
  showLinePolygons?: boolean
  onToggleLinePolygons?: () => void
  onTool: (tool: Tool) => void
  onToggleType: (type: AnnotationType) => void
  onUndo: () => void
  onRedo: () => void
  contrast?: number
  brightness?: number
  onContrast?: (value: number) => void
  onBrightness?: (value: number) => void
  onHelp?: () => void
}) {
  const [filterOpen, setFilterOpen] = useState(false)
  const [adjustOpen, setAdjustOpen] = useState(false)
  const layerTypes = FILTER_TYPES.filter(type => !regionOnly || type === 'region' || type === 'record')
  const shownLayers = layerTypes.filter(type => visibleTypes[type]).map(type => LAYER_LABELS[type])
  const hiddenCount = layerTypes.length - shownLayers.length

  return (
    <div className="editor-rail" role="toolbar" aria-label="Ferramentas da imagem" aria-orientation="horizontal">
      <div className="rail-group">
        <IconButton data-tour="select" active={tool === 'select'} label="Selecionar" shortcut="V" onClick={() => onTool('select')}><MousePointer2 size={20} /></IconButton>
        <IconButton data-tour="pan" active={tool === 'pan'} label="Mover a imagem" shortcut="H" onClick={() => onTool('pan')}><Hand size={20} /></IconButton>
        <IconButton disabled={!canFocusSelection} label="Enquadrar item selecionado" onClick={onFocusSelection}><LocateFixed size={19} /></IconButton>
        {draftPoints >= 3 && <IconButton className="rail-finish" label="Concluir contorno" shortcut="Enter" onClick={() => canvas.current?.finishPolygon()}><Check size={20} /></IconButton>}
      </div>

      <div className="rail-group">
        <IconButton data-tour="undo" disabled={!canUndo} label="Desfazer" shortcut="Ctrl Z" onClick={onUndo}><Undo2 size={19} /></IconButton>
        <IconButton disabled={!canRedo} label="Refazer" shortcut="Ctrl ⇧ Z" onClick={onRedo}><Redo2 size={19} /></IconButton>
      </div>

      <div className="rail-group" data-tour="zoom">
        <IconButton label="Reduzir" shortcut="−" onClick={() => canvas.current?.zoomBy(0.85)}><ZoomOut size={19} /></IconButton>
        <button className="rail-zoom" onClick={() => canvas.current?.actualSize()} title="Zoom atual · clique para 100%" type="button">{Math.round(zoom * 100)}%</button>
        <IconButton label="Ampliar" shortcut="+" onClick={() => canvas.current?.zoomBy(1.18)}><ZoomIn size={19} /></IconButton>
        <IconButton label="Ver a página inteira" shortcut="0" onClick={() => canvas.current?.fit('page')}><Maximize size={19} /></IconButton>
      </div>
      <div className="rail-group">
        <div className="rail-popover-anchor">
          <IconButton active={adjustOpen || contrast !== 1 || brightness !== 1} label="Contraste e brilho" onClick={() => setAdjustOpen(open => !open)}><Contrast size={19} /></IconButton>
          {adjustOpen && <>
            <div className="filter-backdrop" onMouseDown={() => setAdjustOpen(false)} />
            <div className="rail-popover image-adjust-popover">
              <p className="filter-title">Ver melhor a imagem</p>
              <label className="adjust-row"><span>Contraste <b>{Math.round(contrast * 100)}%</b></span>
                <input max="200" min="50" step="5" type="range" value={Math.round(contrast * 100)} onChange={event => onContrast?.(Number(event.target.value) / 100)} /></label>
              <label className="adjust-row"><span>Brilho <b>{Math.round(brightness * 100)}%</b></span>
                <input max="200" min="50" step="5" type="range" value={Math.round(brightness * 100)} onChange={event => onBrightness?.(Number(event.target.value) / 100)} /></label>
              <button className="secondary-button" type="button" onClick={() => { onContrast?.(1); onBrightness?.(1) }}>Repor</button>
            </div>
          </>}
        </div>
        {<div className="rail-popover-anchor">
          <IconButton active={filterOpen || hiddenCount > 0} label={hiddenCount ? `Camadas · Mostrando: ${shownLayers.join(', ') || 'nada'}` : 'Camadas'} onClick={() => setFilterOpen(open => !open)}><Layers size={19} /></IconButton>
          {filterOpen && <>
            <div className="filter-backdrop" onMouseDown={() => setFilterOpen(false)} />
            <div className="rail-popover">
              <p className="filter-title">Mostrar na imagem</p>
              {layerTypes.map(type => (
                <label className="filter-option" key={type}><input checked={visibleTypes[type]} onChange={() => onToggleType(type)} type="checkbox" /><LayerSwatch color={annotationColors[type]} />{LAYER_LABELS[type]}{type === 'region' && <small> (cor muda com o tipo)</small>}</label>
              ))}
              {!regionOnly && <label className="filter-option"><input checked={showLinePolygons} onChange={() => onToggleLinePolygons?.()} type="checkbox" /><LayerSwatch color={annotationLineOutlineColor} />Contorno das linhas</label>}
            </div>
          </>}
        </div>}
      </div>

      {onHelp && <div className="rail-group"><IconButton data-tour="help" label="Ajuda e atalhos" shortcut="?" onClick={onHelp}><CircleHelp size={19} /></IconButton></div>}
    </div>
  )
}