import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Hand, Maximize, MousePointer2, Minus, Square, Layers, ZoomIn, ZoomOut } from 'lucide-react'
import type { LapidarLine, RecordComponent, StagePage } from '../../services/stageService'
import { toPoints } from '../../services/stageService'
import type { Annotation } from '../../types/domain'
import { polygonArea } from '../../utils/geometry'
import { PageCanvas, type PageCanvasHandle } from '../pages/PageCanvas'
import { IconButton } from '../ui/IconButton'

const noEdit = () => undefined

export function LapidarManuscript({ page, components, lines, selectedId, highlightedArea, onSelect, actions }: {
  actions?: ReactNode
  page?: StagePage
  components: RecordComponent[]
  lines: LapidarLine[]
  selectedId?: string
  highlightedArea?: string
  onSelect: (id: string) => void
}) {
  const canvas = useRef<PageCanvasHandle>(null)
  const [tool, setTool] = useState<'select' | 'pan'>('select')
  const [showBaselines, setShowBaselines] = useState(false)
  const [showPolygons, setShowPolygons] = useState(true)
  const [showAreas, setShowAreas] = useState(false)
  const annotations = useMemo(() => lines.flatMap((line, index): Annotation[] => {
    if (line.page_id !== page?.id) return []
    const polygon = toPoints(line.polygon)
    const baseline = toPoints(line.baseline)
    return polygon.length >= 3 || baseline.length >= 2 ? [{
      id: line.id, pageId: line.page_id, type: 'line', polygon, baseline,
      status: line.validated ? 'verified' : 'pending', readingOrder: index + 1,
    }] : []
  }), [lines, page?.id])
  const { recordPoints, recordPolygons } = useMemo(() => {
    const pageComponents = components.filter(item => item.page_id === page?.id)
    const recordPolygons = pageComponents.filter(item => item.region_type === 'record')
      .map(item => toPoints(item.polygon))
      .filter(polygon => polygonArea(polygon) > 0)
    const recordPoints = recordPolygons.length ? recordPolygons.flat() : [
      ...pageComponents.flatMap(item => toPoints(item.polygon)),
      ...annotations.flatMap(item => [...item.polygon, ...(item.baseline ?? [])]),
    ]
    return { recordPoints, recordPolygons }
  }, [annotations, components, page?.id])

  const areas = components.flatMap((area): Annotation[] => {
    if (area.page_id !== page?.id || area.region_type === 'record') return []
    const polygon = toPoints(area.polygon)
    return polygon.length >= 3 ? [{ id: area.id, pageId: area.page_id, type: 'region', polygon, status: 'pending', readingOrder: 0 }] : []
  })
  const activeArea = areas.find(area => area.id === highlightedArea)

  const fitRecord = () => {
    if (recordPoints.length >= 2) canvas.current?.focusPolygon(recordPoints)
    else canvas.current?.fit('page')
  }

  return <details className="lapidar-manuscript lapidar-section" open>
    <summary><span className="lapidar-manuscript-heading">
      <span>Manuscrito</span>
      <span className="lapidar-manuscript-actions">{actions}</span>
    </span></summary>
    {page?.image_url ? <div className="lapidar-canvas">
      <PageCanvas key={page.id} ref={canvas}
        page={{ id: page.id, imageUrl: page.image_url, width: page.width ?? 0, height: page.height ?? 0, pageNumber: page.number ?? 0 }}
        annotations={[...areas, ...annotations]} selectedId={selectedId}
        visibleTypes={{ region: showAreas, line: showBaselines || showPolygons, word: false, record: false }}
        showBaselines={showBaselines} showLinePolygons={showPolygons} passiveRegions
        regionPreview={activeArea?.polygon}
        initialFocus={recordPoints} sharpPolygons={recordPolygons} tool={tool} rotation={0}
        onSelect={id => { if (id) onSelect(id) }}
        onCreate={noEdit} onUpdatePolygon={noEdit} onDraftChange={noEdit} onZoomChange={noEdit} />
      <div className="editor-rail" role="toolbar" aria-label="Visualizador do manuscrito" aria-orientation="vertical">
        <div className="rail-group">
          <IconButton active={tool === 'select'} aria-pressed={tool === 'select'} label="Selecionar linha" onClick={() => setTool('select')}><MousePointer2 size={18} /></IconButton>
          <IconButton active={tool === 'pan'} aria-pressed={tool === 'pan'} label="Mover imagem" onClick={() => setTool('pan')}><Hand size={18} /></IconButton>
        </div>
        <div className="rail-group">
          <IconButton label="Linhas de base" active={showBaselines} aria-pressed={showBaselines} onClick={() => setShowBaselines(value => !value)}><Minus size={18} /></IconButton>
          <IconButton label="Polígonos das linhas" active={showPolygons} aria-pressed={showPolygons} onClick={() => setShowPolygons(value => !value)}><Square size={18} /></IconButton>
          <IconButton label="Áreas do registro" active={showAreas} aria-pressed={showAreas} onClick={() => setShowAreas(value => !value)}><Layers size={18} /></IconButton>
        </div>
        <div className="rail-group">
          <IconButton label="Ampliar" onClick={() => canvas.current?.zoomBy(1.18)}><ZoomIn size={18} /></IconButton>
          <IconButton label="Reduzir" onClick={() => canvas.current?.zoomBy(0.85)}><ZoomOut size={18} /></IconButton>
          <IconButton label="Enquadrar registro" onClick={fitRecord}><Maximize size={18} /></IconButton>
        </div>
      </div>
    </div> : <p className="stage-empty">Imagem indisponível.</p>}
  </details>
}
