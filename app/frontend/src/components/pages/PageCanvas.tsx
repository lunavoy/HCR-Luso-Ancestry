import { continuationEdges } from '../../utils/continuationGeometry'
import type { RegionReviewArea, ContinuationTarget } from '../../services/regionSequence'
import Konva from 'konva'
import type { KonvaEventObject } from 'konva/lib/Node'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Circle, Group, Image as KonvaImage, Label, Layer, Line, Rect, Stage, Tag, Text } from 'react-konva'
import { useElementSize } from '../../hooks/useElementSize'
import { useImageElement } from '../../hooks/useImageElement'
import type { Annotation, AnnotationType, Page, Point } from '../../types/domain'
import { annotationDisplayLabel, recordPagesLabel, recordTagTitle } from '../../utils/format'
import { clamp, flattenPoints, pointInPolygon, polygonArea, polygonBounds } from '../../utils/geometry'
import { annotationColors, annotationFocusColor, annotationLineOutlineColor, annotationLineOutlineFocusColor, annotationDangerColor, contrastingText, regionColor } from '../../utils/regionColors'

export interface PageCanvasHandle {
  fit: (mode: 'page' | 'width') => void
  actualSize: () => void
  center: () => void
  zoomBy: (factor: number) => void
  zoomPercent: (percent: number) => void
  resetView: () => void
  finishPolygon: () => void
  cancelPolygon: () => void
  commitEdits: () => void
  /** Enquadra um contorno (ex.: o registro da missão da Videira). */
  focusPolygon: (points: Point[]) => void
}

const SELECTION_COLOR = annotationFocusColor
const BASELINE_COLOR = annotationColors.line

// Interpolação Catmull-Rom: suaviza a baseline para exibição sem alterar os
// pontos de controle armazenados (que seguem sendo os vértices editáveis).
function smoothCurve(points: Point[], samplesPerSegment = 8): Point[] {
  if (points.length < 3) return points
  const out: Point[] = [points[0]]
  const at = (index: number) => points[Math.max(0, Math.min(points.length - 1, index))]
  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = at(index - 1), p1 = at(index), p2 = at(index + 1), p3 = at(index + 2)
    for (let step = 1; step <= samplesPerSegment; step += 1) {
      const t = step / samplesPerSegment, t2 = t * t, t3 = t2 * t
      out.push({
        x: 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y: 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      })
    }
  }
  return out
}

function groupTransform(rotation: number, width: number, height: number) {
  if (rotation === 90) return { x: height, y: 0, rotation }
  if (rotation === 180) return { x: width, y: height, rotation }
  if (rotation === 270) return { x: 0, y: width, rotation }
  return { x: 0, y: 0, rotation: 0 }
}

export const PageCanvas = forwardRef<PageCanvasHandle, {
  immediateGeometry?: boolean
  /** Número de cada item como aparece no painel lateral (senão, a ordem de leitura). */
  itemNumbers?: Record<string, number>
  continuationAreas?: RegionReviewArea[]
  linkedRecordContinuationsOnly?: boolean
  onContinuationNavigate?: (target:ContinuationTarget) => void
  page: Pick<Page, 'id' | 'imageUrl' | 'width' | 'height' | 'pageNumber'>
  initialFocus?: Point[]
  sharpPolygons?: Point[][]
  annotations: Annotation[]
  selectedId?: string
  tool: 'select' | 'pan' | 'polygon' | 'vertices' | 'line' | 'word' | 'area' | 'word-box'
  visibleTypes: Record<AnnotationType, boolean>
  rotation: number
  onSelect: (id?: string) => void
  onCreate: (polygon: Point[]) => void
  onCreateLine?: (start: Point, end: Point) => void
  onUpdatePolygon: (id: string, polygon: Point[]) => void
  onUpdateBaseline?: (id: string, baseline: Point[]) => void
  showLinePolygons?: boolean
  showBaselines?: boolean
  regionPreview?: Point[]
  passiveRegions?: boolean
  onZoomChange: (zoom: number) => void
  onDraftChange: (count: number) => void
  onEditVertices?: (id: string) => void
  onDeleteAnnotation?: (id: string) => void
  onAreaSelect?: (ids: string[]) => void
  areaSelectedIds?: ReadonlySet<string>
  onImageError?: () => void
  draftLabel?: string
  /** IMP-04: ajustes visuais (CSS filters nativos do Konva; nunca tocam nos bytes). */
  contrast?: number
  brightness?: number
}>(({ immediateGeometry = false, itemNumbers, continuationAreas = [], linkedRecordContinuationsOnly = false, onContinuationNavigate, page, initialFocus, sharpPolygons, annotations, selectedId, tool, visibleTypes, rotation, onSelect, onCreate, onUpdatePolygon, onZoomChange, onDraftChange, onEditVertices, onDeleteAnnotation, onAreaSelect, areaSelectedIds, onUpdateBaseline, showLinePolygons = true, showBaselines = true, regionPreview, passiveRegions = false, onCreateLine, onImageError, draftLabel, contrast = 1, brightness = 1 }, ref) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<Konva.Stage>(null)
  const groupRef = useRef<Konva.Group>(null)
  const imageNodeRef = useRef<Konva.Image>(null)
  const blurImageRef = useRef<Konva.Image>(null)
  const cachedImageRef = useRef<HTMLImageElement | null>(null)
  const size = useElementSize(containerRef)
  const { image, error, loading } = useImageElement(page.imageUrl)
  const continuationLabel = (target: ContinuationTarget, previous: boolean) => {
    const areaNumber = target.pageId === page.id ? itemNumbers?.[target.regionId] : undefined
    const part = areaNumber ? `área ${areaNumber}` : `página ${target.pageNumber}`
    return previous ? `← Vem da ${part}` : `Continua na ${part} →`
  }
  const selectedContinuation = continuationAreas.find(area => area.id === selectedId)
  // Imagens DigitArq são armazenadas como referências remotas e podem não
  // ter width_px/height_px no banco. A imagem carregada (incluindo a blob URL
  // da cache do navegador) é a fonte confiável para a geometria do canvas.
  const imageWidth = page.width > 0 ? page.width : (image?.naturalWidth ?? 0)
  const imageHeight = page.height > 0 ? page.height : (image?.naturalHeight ?? 0)
  const blurOutside = Boolean(sharpPolygons?.length)
  const imageErrorNotified = useRef('')
  useEffect(() => {
    // URL assinada expirada → avisa uma vez por fonte para o pai buscar uma nova.
    if (error && onImageError && imageErrorNotified.current !== page.imageUrl) {
      imageErrorNotified.current = page.imageUrl
      onImageError()
    }
  }, [error, onImageError, page.imageUrl])
  const [scale, setScale] = useState(0.5)
  const [fitScale, setFitScale] = useState(0)
  const [position, setPosition] = useState({ x: 40, y: 40 })
  const [draft, setDraft] = useState<Point[]>([])
  const [lineDraft, setLineDraft] = useState<Point[]>([])
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; id: string; choices: Annotation[] } | null>(null)
  const [vertexDrafts, setVertexDrafts] = useState<Record<string, Point[]>>({})
  const [baselineDrafts, setBaselineDrafts] = useState<Record<string, Point[]>>({})
  const [areaDrag, setAreaDrag] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null)
  const [hovered, setHovered] = useState<string>()
  const [areaHits, setAreaHits] = useState<ReadonlySet<string>>(new Set())
  const hasFitRef = useRef('')
  const rotatedWidth = rotation % 180 === 0 ? imageWidth : imageHeight
  const rotatedHeight = rotation % 180 === 0 ? imageHeight : imageWidth
  const transform = groupTransform(rotation, imageWidth, imageHeight)
  // Editing owns canvas input until the user explicitly changes tools/items.
  // Draw it last too, so overlapping contours cannot cover its handles.
  const editingId = tool === 'vertices' && annotations.some(a => a.id === selectedId && visibleTypes[a.type]) ? selectedId : undefined
  const displayedAnnotations = annotations.filter(a => visibleTypes[a.type])
    .sort((a,b) => Number(a.id === editingId) - Number(b.id === editingId))

  const applyScale = useCallback((nextScale: number, nextPosition: { x: number; y: number }) => {
    const clampedScale = clamp(nextScale, 0.08, 8)
    setScale(clampedScale)
    setPosition(nextPosition)
    onZoomChange(clampedScale)
  }, [onZoomChange])

  const fit = useCallback((mode: 'page' | 'width') => {
    if (!size.width || !size.height) return
    const padding = 52
    const nextScale = mode === 'width'
      ? (size.width - padding) / rotatedWidth
      : Math.min((size.width - padding) / rotatedWidth, (size.height - padding) / rotatedHeight)
    const safeScale = clamp(nextScale, 0.08, 4)
    setFitScale(safeScale)
    applyScale(safeScale, {
      x: Math.max(24, (size.width - rotatedWidth * safeScale) / 2),
      y: Math.max(24, (size.height - rotatedHeight * safeScale) / 2),
    })
  }, [applyScale, rotatedHeight, rotatedWidth, size.height, size.width])

  const focusPolygon = useCallback((points: Point[]) => {
    if (!size.width || !size.height || points.length < 2) return
    if (rotation) { fit('page'); return }
    const box = polygonBounds(points)
    const padding = 60
    const nextScale = clamp(Math.min((size.width - padding) / Math.max(1, box.width), (size.height - padding) / Math.max(1, box.height)), 0.08, 4)
    applyScale(nextScale, {
      x: (size.width - box.width * nextScale) / 2 - box.x * nextScale,
      y: (size.height - box.height * nextScale) / 2 - box.y * nextScale,
    })
  }, [applyScale, fit, rotation, size.height, size.width])

  const center = useCallback(() => setPosition({
    x: (size.width - rotatedWidth * scale) / 2,
    y: (size.height - rotatedHeight * scale) / 2,
  }), [rotatedHeight, rotatedWidth, scale, size.height, size.width])

  const zoomAt = useCallback((factor: number, pointer?: Point) => {
    const anchor = pointer ?? { x: size.width / 2, y: size.height / 2 }
    const nextScale = clamp(scale * factor, 0.08, 8)
    const imagePoint = { x: (anchor.x - position.x) / scale, y: (anchor.y - position.y) / scale }
    applyScale(nextScale, { x: anchor.x - imagePoint.x * nextScale, y: anchor.y - imagePoint.y * nextScale })
  }, [applyScale, position.x, position.y, scale, size.height, size.width])

  const zoomPercent = useCallback((percent: number) => {
    const nextScale = clamp(percent / 100, 0.08, 8)
    applyScale(nextScale, {
      x: (size.width - rotatedWidth * nextScale) / 2,
      y: (size.height - rotatedHeight * nextScale) / 2,
    })
  }, [applyScale, rotatedHeight, rotatedWidth, size.height, size.width])

  const resetView = useCallback(() => applyScale(1, {
    x: (size.width - rotatedWidth) / 2,
    y: (size.height - rotatedHeight) / 2,
  }), [applyScale, rotatedHeight, rotatedWidth, size.height, size.width])

  // IMP-04: contraste/brilho via CSS filters nativos do canvas (Konva).
  useEffect(() => {
    const node = imageNodeRef.current
    if (!node || !image) return
    const filters: string[] = []
    if (contrast !== 1) filters.push(`contrast(${contrast})`)
    if (brightness !== 1) filters.push(`brightness(${brightness})`)
    node.filters(filters)
    if (filters.length) {
      if (!node.isCached() || cachedImageRef.current !== image) {
        node.cache()
        cachedImageRef.current = image
      }
    } else {
      cachedImageRef.current = null
      if (node.isCached()) node.clearCache()
    }
    node.getLayer()?.batchDraw()
  }, [image, blurOutside, contrast, brightness])

  useEffect(() => {
    const blurred = blurImageRef.current
    const longestSide = Math.max(imageWidth, imageHeight)
    if (!blurred || !image || !longestSide) return

    // Limita a cópia desfocada e mantém a resolução original na área nítida.
    const ratio = Math.min(1, 1600 / longestSide)
    blurred.cache({ pixelRatio: ratio, hitCanvasPixelRatio: ratio })
    blurred.filters([`blur(${longestSide / 100}px)`])
    return () => { blurred.clearCache() }
  }, [image, imageWidth, imageHeight, blurOutside])

  const finishPolygon = useCallback(() => {
    if (draft.length < 3) return
    onCreate(draft.map(point => ({ x: Math.round(point.x), y: Math.round(point.y) })))
    setDraft([])
    onDraftChange(0)
  }, [draft, onCreate, onDraftChange])

  useImperativeHandle(ref, () => ({
    fit,
    focusPolygon,
    center,
    zoomBy: factor => zoomAt(factor),
    zoomPercent,
    resetView,
    actualSize: () => applyScale(1, { x: (size.width - rotatedWidth) / 2, y: 32 }),
    finishPolygon,
    cancelPolygon: () => { setDraft([]); setLineDraft([]); setVertexDrafts({}); setAreaDrag(null); setAreaHits(new Set()); onDraftChange(0) },
    commitEdits: () => {Object.entries(vertexDrafts).forEach(([id,polygon])=>onUpdatePolygon(id,polygon));setVertexDrafts({})},
  }), [applyScale, center, fit, focusPolygon, finishPolygon, onDraftChange, resetView, rotatedWidth, size.width, zoomAt, zoomPercent,vertexDrafts,onUpdatePolygon])

  useEffect(() => {
    if (!size.width || !size.height || !image) return
    const fitKey = initialFocus?.length || itemNumbers
      ? `${page.id}-${rotation}-${size.width}x${size.height}`
      : `${page.id}-${rotation}`
    if (hasFitRef.current === fitKey) return
    hasFitRef.current = fitKey
    fit('page')
    if (initialFocus?.length) focusPolygon(initialFocus)
  }, [fit, focusPolygon, image, initialFocus, itemNumbers, page.id, rotation, size.width, size.height])

  useEffect(() => {
    setDraft([])
    setLineDraft([])
    setContextMenu(null)
    setAreaDrag(null)
    setAreaHits(new Set())
    onDraftChange(0)
  }, [onDraftChange, page.id, tool])

  useEffect(() => {
    setVertexDrafts({})
    setBaselineDrafts({})
  }, [page.id])

  const pointerInImage = (): Point | undefined => {
    const stage = stageRef.current
    const group = groupRef.current
    const pointer = stage?.getPointerPosition()
    if (!pointer || !group) return undefined
    return group.getAbsoluteTransform().copy().invert().point(pointer)
  }

  const draftPolygonFor = (annotation: Annotation) => vertexDrafts[annotation.id] ?? annotation.polygon

  const areasAtPointer = (hit: Annotation) => {
    if (tool !== 'select' || (hit.type !== 'region' && hit.type !== 'record')) return [hit]
    const point = pointerInImage()
    if (!point) return [hit]

    // O desenho no canvas não decide qual área recebe o clique.
    return displayedAnnotations
      .filter(annotation => annotation.type === 'region' || annotation.type === 'record')
      .map(annotation => ({ annotation, polygon: draftPolygonFor(annotation) }))
      .filter(({ annotation, polygon }) => annotation.id === hit.id || pointInPolygon(point, polygon))
      .map(({ annotation, polygon }) => ({ annotation, area: polygonArea(polygon) }))
      .sort((a, b) => a.area - b.area || a.annotation.id.localeCompare(b.annotation.id))
      .map(({ annotation }) => annotation)
  }

  const handleStageClick = (event: KonvaEventObject<MouseEvent>) => {
    if (tool === 'line') {
      const point = pointerInImage()
      if (!point || point.x < 0 || point.y < 0 || point.x > imageWidth || point.y > imageHeight) return
      if (lineDraft.length === 0) {
        setLineDraft([point])
        onDraftChange(1)
      } else {
        const start = lineDraft[0]
        // Dois cliques quase no mesmo lugar não formam linha.
        if (Math.hypot(point.x - start.x, point.y - start.y) > 8) {
          onCreateLine?.(start, point)
        }
        setLineDraft([])
        onDraftChange(0)
      }
      return
    }
    if (tool === 'polygon' || tool === 'word') {
      const point = pointerInImage()
      if (!point || point.x < 0 || point.y < 0 || point.x > imageWidth || point.y > imageHeight) return
      const next = [...draft, point]
      setDraft(next)
      onDraftChange(next.length)
      return
    }
    if (event.target === event.target.getStage() && tool === 'select') onSelect(undefined)
  }

  const handleContextMenu = (event: KonvaEventObject<MouseEvent>, annotation: Annotation) => {
    if (!onEditVertices && !onDeleteAnnotation) return
    event.evt.preventDefault()
    event.cancelBubble = true
    if (editingId && annotation.id !== editingId) return
    const container = containerRef.current?.getBoundingClientRect()
    if (!container) return
    const choices = areasAtPointer(annotation)
    const target = choices.find(choice => choice.id === selectedId) ?? choices[0]
    onSelect(target.id)
    setContextMenu({
      x: event.evt.clientX - container.left,
      y: event.evt.clientY - container.top,
      id: target.id,
      choices,
    })
  }

  const handleWheel = (event: KonvaEventObject<WheelEvent>) => {
    event.evt.preventDefault()
    const pointer = stageRef.current?.getPointerPosition()
    if (!pointer) return
    zoomAt(event.evt.deltaY > 0 ? 0.9 : 1.1, pointer)
  }

  const updateDraftVertex = (annotation: Annotation, index: number, point: Point) => {
    setVertexDrafts(previous => ({
      ...previous,
      [annotation.id]: (previous[annotation.id] ?? annotation.polygon)
        .map((vertex, vertexIndex) => vertexIndex === index ? point : vertex),
    }))
  }

  const insertDraftVertex = (annotation: Annotation, edgeIndex: number) => {
    const polygon = draftPolygonFor(annotation)
    const a = polygon[edgeIndex]
    const b = polygon[(edgeIndex + 1) % polygon.length]
    const midpoint = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) }
    if(immediateGeometry){onUpdatePolygon(annotation.id,[...polygon.slice(0,edgeIndex+1),midpoint,...polygon.slice(edgeIndex+1)]);return}
    setVertexDrafts(previous => ({
      ...previous,
      [annotation.id]: [...polygon.slice(0, edgeIndex + 1), midpoint, ...polygon.slice(edgeIndex + 1)],
    }))
  }

  const removeDraftVertex = (annotation: Annotation, index: number) => {
    const polygon = draftPolygonFor(annotation)
    if (polygon.length <= 3) return
    if(immediateGeometry){onUpdatePolygon(annotation.id,polygon.filter((_,i)=>i!==index));return}
    setVertexDrafts(previous => ({
      ...previous,
      [annotation.id]: polygon.filter((_, vertexIndex) => vertexIndex !== index),
    }))
  }

  const confirmVertexDrafts = () => {
    Object.entries(vertexDrafts).forEach(([id, polygon]) => onUpdatePolygon(id, polygon))
    setVertexDrafts({})
  }

  // Baseline (a linha de base tracejada): polilinha aberta de 2+ pontos.
  // O draft local dá preview durante o arraste; no dragEnd o ponto é
  // commitado via onUpdateBaseline (autosave persiste).
  const baselineFor = (annotation: Annotation): Point[] =>
    baselineDrafts[annotation.id] ?? annotation.baseline ?? []

  const baselineWith = (annotation: Annotation, index: number, point: Point): Point[] =>
    baselineFor(annotation).map((vertex, vertexIndex) =>
      vertexIndex === index ? point : vertex)

  const updateBaselinePoint = (annotation: Annotation, index: number, point: Point) => {
    setBaselineDrafts(previous => ({
      ...previous,
      [annotation.id]: baselineWith(annotation, index, point),
    }))
  }

  const insertBaselinePoint = (annotation: Annotation, edgeIndex: number) => {
    const baseline = baselineFor(annotation)
    const a = baseline[edgeIndex]
    const b = baseline[edgeIndex + 1]
    if (!a || !b) return
    const midpoint = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) }
    setBaselineDrafts(previous => ({
      ...previous,
      [annotation.id]: [...baseline.slice(0, edgeIndex + 1), midpoint, ...baseline.slice(edgeIndex + 1)],
    }))
  }

  // Seleção por área: arrastar um retângulo ilustra as anotações cuja
  // moldura fica dentro da área. O pai decide o que fazer com os ids.
  const areaRect = (drag: { x1: number; y1: number; x2: number; y2: number }) => ({
    x: Math.min(drag.x1, drag.x2),
    y: Math.min(drag.y1, drag.y2),
    width: Math.abs(drag.x2 - drag.x1),
    height: Math.abs(drag.y2 - drag.y1),
  })

  const areaHitsFor = (rect: { x: number; y: number; width: number; height: number }): Set<string> => {
    const hits = new Set<string>()
    for (const annotation of annotations) {
      if (!visibleTypes[annotation.type] || !annotation.polygon?.length) continue
      const bounds = polygonBounds(annotation.polygon)
      if (bounds.x >= rect.x && bounds.x + bounds.width <= rect.x + rect.width
          && bounds.y >= rect.y && bounds.y + bounds.height <= rect.y + rect.height) {
        hits.add(annotation.id)
      }
    }
    return hits
  }

  const endAreaDrag = () => {
    if (!areaDrag) return
    const end = pointerInImage()
    const rect = areaRect(end ? { ...areaDrag, x2: end.x, y2: end.y } : areaDrag)
    setAreaDrag(null)
    setAreaHits(new Set())
    if (tool === 'word-box') {
      const x1 = Math.round(clamp(rect.x, 0, imageWidth))
      const y1 = Math.round(clamp(rect.y, 0, imageHeight))
      const x2 = Math.round(clamp(rect.x + rect.width, 0, imageWidth))
      const y2 = Math.round(clamp(rect.y + rect.height, 0, imageHeight))
      if (x2 - x1 >= 2 && y2 - y1 >= 2) {
        onCreate([{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }])
      }
      return
    }
    const hits = areaHitsFor(rect)
    if (rect.width > 12 || rect.height > 12) onAreaSelect?.([...hits])
  }

  const removeBaselinePoint = (annotation: Annotation, index: number) => {
    const baseline = baselineFor(annotation)
    if (baseline.length <= 2) return
    const next = baseline.filter((_, vertexIndex) => vertexIndex !== index)
    setBaselineDrafts(previous => ({ ...previous, [annotation.id]: next }))
    onUpdateBaseline?.(annotation.id, next)
  }

  // IMP-04: arraste livre quando a imagem excede a área visível — na
  // ferramenta de seleção, se o zoom passar do ajuste inicial, o stage
  // inteiro vira pan (cliques continuam a selecionar; só o arraste move).
  const pannable = tool === 'pan' || (tool === 'select' && fitScale > 0 && scale > fitScale * 1.02)

  return (
    <div className={`page-canvas ${pannable ? 'is-panning' : ''} ${tool === 'polygon' || tool === 'line' || tool === 'word' || tool === 'area' || tool === 'word-box' ? 'is-drawing' : ''}`} ref={containerRef}
      onPointerLeave={() => { if (areaDrag) { setAreaDrag(null); setAreaHits(new Set()) } }}>
      {error && <div className="canvas-error">Não foi possível carregar a imagem desta página. Verifique a conexão ou o formato do arquivo.</div>}
      {loading && !error && <div className="canvas-loading" role="status" aria-label="Carregando imagem"><span /></div>}
      <Stage
        draggable={pannable}
        height={size.height}
        onClick={handleStageClick}
        onPointerDown={event => {
          if ((tool !== 'area' && tool !== 'word-box') || event.evt.button !== 0) return
          const point = pointerInImage()
          if (!point || (tool === 'word-box' &&
              (point.x < 0 || point.y < 0 || point.x > imageWidth || point.y > imageHeight))) return
          setAreaDrag({ x1: point.x, y1: point.y, x2: point.x, y2: point.y })
          setAreaHits(new Set())
        }}
        onPointerMove={() => {
          if (!areaDrag) return
          const point = pointerInImage()
          if (!point) return
          const next = { ...areaDrag, x2: point.x, y2: point.y }
          setAreaDrag(next)
          if (tool === 'area') {
            const rect = areaRect(next)
            setAreaHits(rect.width > 4 || rect.height > 4 ? areaHitsFor(rect) : new Set())
          }
        }}
        onPointerUp={endAreaDrag}
        onPointerCancel={() => { setAreaDrag(null); setAreaHits(new Set()) }}
        onDragEnd={event => {
          if (event.target === stageRef.current) {
            setPosition({ x: event.target.x(), y: event.target.y() })
          }
        }}
        onWheel={handleWheel}
        ref={stageRef}
        scaleX={scale}
        scaleY={scale}
        width={size.width}
        x={position.x}
        y={position.y}
      >
        <Layer>
          <Group {...transform} ref={groupRef}>
            {image && (blurOutside ? <>
              <KonvaImage ref={blurImageRef} height={imageHeight} image={image} width={imageWidth} listening={false} />
              {sharpPolygons?.map((polygon, index) => (
                <Group key={index} listening={false} clipFunc={context => {
                  const [start, ...rest] = polygon
                  context.moveTo(start.x, start.y)
                  for (const point of rest) context.lineTo(point.x, point.y)
                  context.closePath()
                }}>
                  <KonvaImage ref={index === 0 ? imageNodeRef : undefined} height={imageHeight} image={image} width={imageWidth} />
                </Group>
              ))}
            </> : <KonvaImage ref={imageNodeRef} height={imageHeight} image={image} width={imageWidth} />)}
            {regionPreview && regionPreview.length >= 3 && <Line closed listening={false} points={flattenPoints(regionPreview)}
              fill={`${SELECTION_COLOR}33`} stroke={SELECTION_COLOR} strokeWidth={3 / scale} />}
            {displayedAnnotations.map(annotation => {
              const selected = annotation.id === selectedId
              const color = annotation.type === 'region'
                ? regionColor(annotation.regionType)
                : annotationColors[annotation.type]
              const displayPolygon = draftPolygonFor(annotation)
              const hasVisibleLinePolygon = showLinePolygons && displayPolygon.length >= 3
              const areaHit = areaHits.has(annotation.id) || Boolean(areaSelectedIds?.has(annotation.id))
              const editingVertices = selected && tool === 'vertices'
              const baselinePoints = baselineFor(annotation)
              const continuation=continuationAreas.find(a=>a.id===annotation.id)
              const showPending = !linkedRecordContinuationsOnly || (annotation.type !== 'record' && annotation.regionType !== 'record')
              const before=Boolean(continuation?.previous || continuation?.previousDeclared || (showPending && continuation?.previousStatus==='pending'))
              const after=Boolean(continuation?.next || (showPending && continuation?.nextStatus==='pending'))
              const fragmented=(annotation.type==='region'||annotation.type==='record')&&(before||after)
              const outlineColor=areaHit ? annotationDangerColor : annotation.type==='line' ? (selected ? annotationLineOutlineFocusColor : annotationLineOutlineColor) : selected && !itemNumbers ? SELECTION_COLOR : color
              return (
                <Group key={annotation.id} listening={(!editingId || selected) && !(passiveRegions && annotation.type === 'region')}>
                  {(annotation.type !== 'line' || hasVisibleLinePolygon) && (
                  <Line
                    closed
                    fill={`${outlineColor}${areaHit ? '18' : selected ? '10' : '06'}`}
                    hitStrokeWidth={annotation.type === 'word' ? 22 / scale : 14 / scale}
                    listening={tool !== 'area'}
                    onMouseEnter={() => { if (annotation.type==='region'||annotation.type==='record') setHovered(annotation.id) }}
                    onMouseLeave={() => setHovered(undefined)}
                    onClick={event => {
                      if (event.evt.button === 0 && (tool === 'select' || tool === 'vertices')) {
                        event.cancelBubble = true
                        onSelect((areasAtPointer(annotation).find(item => !passiveRegions || item.type !== 'region') ?? annotation).id)
                      }
                    }}
                    onContextMenu={event => handleContextMenu(event, annotation)}
                    onDblClick={event => {
                      if (event.evt.button === 0 && tool === 'select' && onEditVertices) {
                        event.cancelBubble = true
                        onEditVertices(areasAtPointer(annotation)[0].id)
                      }
                    }}
                    points={flattenPoints(displayPolygon)}
                    stroke={fragmented ? undefined : outlineColor}
                    strokeWidth={(areaHit ? 3 : selected ? 2.5 : annotation.type === 'word' ? 1.8 : 1.5) / scale}
                  />
                  )}
                  {fragmented && continuationEdges(displayPolygon,before,after).map((edge,index)=><Line key={`edge-${index}`} points={edge.points} stroke={outlineColor} strokeWidth={(selected?2.5:1.5)/scale} dash={edge.dashed?[8/scale,5/scale]:undefined} listening={false}/>)}
                  {fragmented && (()=>{const bounds=polygonBounds(displayPolygon);return <>{[
                    {show:before,target:continuation?.previous,text:continuation?.previous?continuationLabel(continuation.previous, true):'← Origem pendente',y:bounds.y-46/scale},
                    {show:after,target:continuation?.next,text:continuation?.next?continuationLabel(continuation.next, false):'Continuação pendente →',y:bounds.y+bounds.height+3/scale},
                  ].filter(link=>link.show).map((link,index)=><Label key={`continuation-${index}`} x={bounds.x} y={link.y} onClick={event=>{event.cancelBubble=true;if(link.target)onContinuationNavigate?.(link.target)}} onTap={event=>{event.cancelBubble=true;if(link.target)onContinuationNavigate?.(link.target)}}><Tag fill={color}/><Text text={link.text} fill={contrastingText(color)} fontSize={11/scale} padding={4/scale} textDecoration={link.target?'underline':undefined}/></Label>)}</>})()}
                  {showBaselines && annotation.type === 'line' && baselinePoints.length >= 2 && (
                    <Line
                      hitStrokeWidth={hasVisibleLinePolygon ? 0 : 20 / scale}
                      listening={tool !== 'area' && (!passiveRegions || !hasVisibleLinePolygon)}
                      onClick={event => {
                        if (!hasVisibleLinePolygon && (tool === 'select' || tool === 'vertices')) {
                          event.cancelBubble = true
                          onSelect(annotation.id)
                        }
                      }}
                      onContextMenu={event => {
                        if (!showLinePolygons) handleContextMenu(event, annotation)
                      }}
                      onDblClick={event => {
                        if (!showLinePolygons && tool === 'select' && onEditVertices) {
                          event.cancelBubble = true
                          onEditVertices(annotation.id)
                        }
                      }}
                      points={flattenPoints(smoothCurve(baselinePoints))}
                      stroke={selected ? SELECTION_COLOR : BASELINE_COLOR}
                      strokeWidth={(selected ? 3.5 : 3) / scale}
                    />
                  )}
                  {editingVertices && annotation.type === 'line' && baselinePoints.length >= 2 && (
                    <>
                      {baselinePoints.map((point, index) => (
                        <Circle
                          draggable
                          fill={BASELINE_COLOR}
                          key={`${annotation.id}-bl-${index}`}
                          onContextMenu={event => {
                            event.evt.preventDefault()
                            event.cancelBubble = true
                            removeBaselinePoint(annotation, index)
                          }}
                          onDragMove={event => updateBaselinePoint(annotation, index, { x: Math.round(event.target.x()), y: Math.round(event.target.y()) })}
                          onDragEnd={event => {
                            const point = { x: Math.round(event.target.x()), y: Math.round(event.target.y()) }
                            const baseline = baselineWith(annotation, index, point)
                            setBaselineDrafts(previous => ({ ...previous, [annotation.id]: baseline }))
                            if (baseline.length >= 2) onUpdateBaseline?.(annotation.id, baseline)
                          }}
                          radius={5 / scale}
                          stroke="#201b12"
                          strokeWidth={1.5 / scale}
                          x={point.x}
                          y={point.y}
                        />
                      ))}
                      {baselinePoints.slice(0, -1).map((point, index) => {
                        const next = baselinePoints[index + 1]
                        return (
                          <Circle
                            fill={`${BASELINE_COLOR}88`}
                            key={`${annotation.id}-bl-mid-${index}`}
                            onClick={event => {
                              event.cancelBubble = true
                              insertBaselinePoint(annotation, index)
                            }}
                            radius={3.5 / scale}
                            stroke={SELECTION_COLOR}
                            strokeWidth={1 / scale}
                            x={(point.x + next.x) / 2}
                            y={(point.y + next.y) / 2}
                          />
                        )
                      })}
                    </>
                  )}
                  {(annotation.type === 'region' || annotation.type === 'record') && scale > 0.1 && (() => {
                    const bounds = polygonBounds(displayPolygon)
                    const isRecord = annotation.type === 'record'
                    const number = itemNumbers?.[annotation.id]
                    const title = `${number ? `${number} · ` : ''}${isRecord ? recordTagTitle(annotation) : annotationDisplayLabel(annotation)}`
                    const subtitle = isRecord
                      ? (recordPagesLabel(annotation) ?? `página ${page.pageNumber}`)
                      : undefined
                    const label = number && !selected && hovered !== annotation.id ? String(number) : subtitle ? `${title}\n${subtitle}` : title
                    const longest = Math.max(...label.split('\n').map(part => part.length))
                    const tagWidth = longest * 5.6 / scale
                    return (
                      <Label
                        listening={false}
                        x={Math.max(0, bounds.x + bounds.width / 2 - tagWidth / 2)}
                        y={Math.max(0, bounds.y - 24 / scale)}
                      >
                        <Tag fill={itemNumbers ? color : selected ? SELECTION_COLOR : color} cornerRadius={3 / scale} />
                        <Text fill={contrastingText(itemNumbers ? color : selected ? SELECTION_COLOR : color)} fontFamily="Inter, sans-serif" fontSize={10 / scale} padding={3 / scale} text={label} />
                      </Label>
                    )
                  })()}
                  {selected && annotation.type !== 'region' && annotation.type !== 'record' && (
                    <Label x={displayPolygon[0]?.x} y={(displayPolygon[0]?.y ?? 0) - 22 / scale}>
                      <Tag fill={itemNumbers ? color : selected ? SELECTION_COLOR : color} cornerRadius={3 / scale} />
                      <Text fill={contrastingText(SELECTION_COLOR)} fontFamily="Inter, sans-serif" fontSize={11 / scale} padding={4 / scale} text={`${annotationDisplayLabel(annotation)} ${itemNumbers?.[annotation.id] ?? annotation.readingOrder}`} />
                    </Label>
                  )}
                  {editingVertices && (annotation.type !== 'line' || showLinePolygons) && displayPolygon.map((point, index) => (
                    <Circle
                      draggable
                      fill={SELECTION_COLOR}
                      key={`${annotation.id}-${index}`}
                      onContextMenu={event => {
                        event.evt.preventDefault()
                        event.cancelBubble = true
                        removeDraftVertex(annotation, index)
                      }}
                      onDragMove={event => updateDraftVertex(annotation, index, { x: Math.round(event.target.x()), y: Math.round(event.target.y()) })}
                      onDragEnd={event => {
                        const point={x:Math.round(event.target.x()),y:Math.round(event.target.y())}
                        if(immediateGeometry){onUpdatePolygon(annotation.id,draftPolygonFor(annotation).map((p,i)=>i===index?point:p));setVertexDrafts(previous=>{const next={...previous};delete next[annotation.id];return next})}
                        else updateDraftVertex(annotation,index,point)
                      }}
                      radius={5.5 / scale}
                      stroke="#201b12"
                      strokeWidth={1.5 / scale}
                      x={point.x}
                      y={point.y}
                    />
                  ))}
                  {editingVertices && (annotation.type !== 'line' || showLinePolygons) && displayPolygon.map((point, index) => {
                    const next = displayPolygon[(index + 1) % displayPolygon.length]
                    return (
                      <Circle
                        fill={`${SELECTION_COLOR}cc`}
                        key={`${annotation.id}-mid-${index}`}
                        onClick={event => {
                          event.cancelBubble = true
                          insertDraftVertex(annotation, index)
                        }}
                        radius={3.5 / scale}
                        stroke={SELECTION_COLOR}
                        strokeWidth={1 / scale}
                        x={(point.x + next.x) / 2}
                        y={(point.y + next.y) / 2}
                      />
                    )
                  })}
                </Group>
              )
            })}
            {lineDraft.length > 0 && (
              <Group>
                {lineDraft.length === 2 && (
                  <Line
                    points={flattenPoints(lineDraft)}
                    stroke={BASELINE_COLOR}
                    strokeWidth={3 / scale}
                  />
                )}
                {lineDraft.map((point, index) => (
                  <Circle
                    fill={index === 0 ? BASELINE_COLOR : '#fff'}
                    key={`line-draft-${index}`}
                    radius={5 / scale}
                    stroke={BASELINE_COLOR}
                    strokeWidth={1.5 / scale}
                    x={point.x}
                    y={point.y}
                  />
                ))}
              </Group>
            )}
            {areaDrag && (() => {
              const rect = areaRect(areaDrag)
              const outline = tool === 'word-box' ? annotationColors.word : annotationDangerColor
              return (
                <Rect
                  dash={[8 / scale, 5 / scale]}
                  fill={`${outline}1f`}
                  height={rect.height}
                  listening={false}
                  stroke={outline}
                  strokeWidth={2 / scale}
                  width={rect.width}
                  x={rect.x}
                  y={rect.y}
                />
              )
            })()}
            {draft.length > 0 && (
              <Group>
                <Line closed={draft.length >= 3} dash={[8 / scale, 5 / scale]} fill={`${SELECTION_COLOR}1b`} points={flattenPoints(draft)} stroke={SELECTION_COLOR} strokeWidth={2 / scale} />
                {draft.map((point, index) => (
                  <Circle
                    fill={index === 0 && draft.length >= 3 ? SELECTION_COLOR : '#fff'}
                    key={`${point.x}-${point.y}-${index}`}
                    onClick={event => {
                      event.cancelBubble = true
                      if (index === 0 && draft.length >= 3) finishPolygon()
                    }}
                    radius={(index === 0 ? 6 : 4) / scale}
                    stroke={SELECTION_COLOR}
                    strokeWidth={1.5 / scale}
                    x={point.x}
                    y={point.y}
                  />
                ))}
              </Group>
            )}
          </Group>
        </Layer>
      </Stage>
      {(selectedContinuation?.previous || selectedContinuation?.next) && <nav className="canvas-continuation-links" aria-label="Navegar entre partes">
        {[selectedContinuation.previous, selectedContinuation.next].map((target, index) => target &&
          <button key={target.regionId} className="btn quiet small" type="button" onClick={() => onContinuationNavigate?.(target)}>
            {continuationLabel(target, index === 0)}
          </button>)}
      </nav>}
      {(tool === 'polygon' || tool === 'word') && <div className="canvas-instruction">{draft.length < 3 ? (draftLabel ?? 'Desenhe o polígono — Enter conclui') : 'Clique no primeiro ponto ou pressione Enter para concluir'}</div>}
      {tool === 'line' && <div className="canvas-instruction">{lineDraft.length ? 'Agora clique no fim da base do texto.' : 'Marque o início e o fim da linha'}</div>}
      {tool === 'word-box' && <div className="canvas-instruction">Contorne a palavra</div>}
      {tool === 'area' && <div className="canvas-instruction">Desenhe um retângulo</div>}
      {tool === 'vertices' && selectedId && (
        <div className="canvas-instruction vertex-hint">{immediateGeometry?'Arraste os pontos · V para selecionar':'Arraste vértices · clique num ponto médio para adicionar · botão direito num vértice para excluir. Para trocar de item, use Selecionar (V).'}</div>
      )}
      {!immediateGeometry && Object.keys(vertexDrafts).length > 0 && (
        <div className="canvas-vertex-bar">
          <span>{Object.keys(vertexDrafts).length === 1 ? 'Edição de vértices pendente' : `${Object.keys(vertexDrafts).length} edições de vértices pendentes`}</span>
          <button className="btn small" onClick={confirmVertexDrafts} type="button">Confirmar</button>
          <button className="is-danger btn danger small" onClick={() => setVertexDrafts({})} type="button">Descartar</button>
        </div>
      )}
      {contextMenu && (
        <>
          <div className="canvas-context-backdrop" onMouseDown={() => setContextMenu(null)} />
          <div
            className="canvas-context-menu"
            onMouseDown={event => event.stopPropagation()}
            style={{
              left: clamp(contextMenu.x, 0, Math.max(0, size.width - 220)),
              top: clamp(contextMenu.y, 0, size.height / 2),
            }}
          >
            {contextMenu.choices.length > 1 && (
              <div className="canvas-overlap-choices" role="group" aria-label="Áreas sobrepostas">
                <strong>Áreas sobrepostas</strong>
                {contextMenu.choices.map(choice => (
                  <button
                    key={choice.id}
                    aria-pressed={contextMenu.id === choice.id}
                    onClick={() => {
                      onSelect(choice.id)
                      setContextMenu(null)
                    }}
                    type="button"
                  >
                    {itemNumbers?.[choice.id] ? `${itemNumbers[choice.id]} · ` : ''}
                    {annotationDisplayLabel(choice)}
                  </button>
                ))}
              </div>
            )}
            <button
              onClick={() => { onEditVertices?.(contextMenu.id); setContextMenu(null) }}
              type="button"
            >Editar vértices</button>
            <button
              className="is-danger btn danger small"
              onClick={() => { onDeleteAnnotation?.(contextMenu.id); setContextMenu(null) }}
              type="button"
            >Excluir</button>
          </div>
        </>
      )}
    </div>
  )
})

PageCanvas.displayName = 'PageCanvas'
