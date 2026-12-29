import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { geoCentroid, geoContains, geoMercator, geoPath } from 'd3-geo'
import type { Feature, FeatureCollection, Position } from 'geojson'

export interface AtlasArea {
  key: string
  name: string
  feature: Feature
  context?: boolean
  selected?: boolean
  onSelect?: () => void
}

export interface AtlasPoint {
  ordinal?: number
  caption?: string
  offset?: number
  id: string
  name: string
  coordinates: [number, number]
  onSelect: () => void
}

const projection = geoMercator().scale(10000).translate([0, 0]).precision(0.15)
const drawPath = geoPath(projection).digits(2)
const EARTH_RADIUS_KM = 6371.0088
const PROJECTION_SCALE = 10000
const SCALE_BAR_MAX_WIDTH = 132

function geographicScale(cameraScale: number, focus: Feature[]) {
  if (!focus.length || cameraScale <= 0) return null
  const [, latitude] = geoCentroid({ type: 'FeatureCollection', features: focus })
  if (!Number.isFinite(latitude)) return null

  const kilometersPerPixel = EARTH_RADIUS_KM * Math.cos(latitude * Math.PI / 180)
    / (PROJECTION_SCALE * cameraScale)
  if (!Number.isFinite(kilometersPerPixel) || kilometersPerPixel <= 0) return null
  const maximumDistance = SCALE_BAR_MAX_WIDTH * kilometersPerPixel
  const exponent = Math.floor(Math.log10(maximumDistance))
  for (let power = exponent; power >= -6; power -= 1) {
    const unit = 10 ** power
    for (const factor of [5, 2, 1]) {
      const distance = factor * unit
      const width = distance / kilometersPerPixel
      if (width <= SCALE_BAR_MAX_WIDTH) return { distance, width }
    }
  }
  return null
}

function projectArea(feature: Feature) {
  const geometry = feature.geometry
  let labelFeature = feature
  if (geometry.type === 'MultiPolygon') {
    let largest = 0
    for (const coordinates of geometry.coordinates) {
      const part: Feature = { ...feature, geometry: { type: 'Polygon', coordinates } }
      const area = drawPath.area(part)
      if (area > largest) { largest = area; labelFeature = part }
    }
  }
  const [[left, top], [right, bottom]] = drawPath.bounds(labelFeature)
  const center = drawPath.centroid(labelFeature)
  const contains = (point: [number, number]) => {
    const coordinate = projection.invert?.(point)
    return coordinate && geoContains(labelFeature, coordinate)
  }
  const anchors: [number, number][] = [center]
  if (Number.isFinite(left) && Number.isFinite(top)) {
    for (const y of [0.16, 0.33, 0.5, 0.67, 0.84]) {
      for (const x of [0.16, 0.33, 0.5, 0.67, 0.84]) anchors.push([left + x * (right - left), top + y * (bottom - top)])
    }
  }
  const distance = ([x, y]: [number, number]) => (x - center[0]) ** 2 + (y - center[1]) ** 2
  return {
    path: drawPath(feature) ?? '',
    width: right - left,
    anchors: anchors.filter(contains).sort((a, b) => distance(a) - distance(b)),
    area: drawPath.area(labelFeature),
  }
}

const projected = new WeakMap<Feature, ReturnType<typeof projectArea>>()
function shapeFor(feature: Feature) {
  let shape = projected.get(feature)
  if (!shape) {
    shape = projectArea(feature)
    projected.set(feature, shape)
  }
  return shape
}

function administrativeBorders(areas: AtlasArea[]) {
  const edges = new Map<string, { coordinates: Position[]; areas: AtlasArea[] }>()
  for (const area of areas) {
    if (!/^\d+$/.test(area.key)) continue
    const geometry = area.feature.geometry
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon' ? geometry.coordinates : []
    for (const rings of polygons) {
      for (const ring of rings) {
        for (let i = 1; i < ring.length; i++) {
          const first = ring[i - 1].slice(0, 2).join(',')
          const second = ring[i].slice(0, 2).join(',')
          if (first === second) continue
          const key = first < second ? `${first}|${second}` : `${second}|${first}`
          const edge = edges.get(key)
          if (edge) edge.areas.push(area)
          else edges.set(key, { coordinates: [ring[i - 1], ring[i]], areas: [area] })
        }
      }
    }
  }
  const lines = { internal: [] as Position[][], external: [] as Position[][], selected: [] as Position[][] }
  for (const edge of edges.values()) {
    const [first, second] = edge.areas
    const kind = edge.areas.some(area => area.selected) ? 'selected'
      : !second || first.key.length !== second.key.length || first.context !== second.context ? 'external' : 'internal'
    lines[kind].push(edge.coordinates)
  }
  return Object.entries(lines).map(([kind, coordinates]) => ({
    kind, path: drawPath({ type: 'MultiLineString', coordinates }) ?? '',
  }))
}

function fitCamera(features: Feature[], width: number, height: number, focused: boolean) {
  const collection: FeatureCollection = { type: 'FeatureCollection', features }
  const [[left, top], [right, bottom]] = drawPath.bounds(collection)
  if (!Number.isFinite(left) || right <= left || bottom <= top) return null
  const margin = Math.min(focused ? 68 : 30, width * 0.14, height * 0.15)
  const scale = Math.min((width - 2 * margin) / (right - left), (height - 2 * margin) / (bottom - top))
  return { x: width / 2 - (left + right) * scale / 2, y: height / 2 - (top + bottom) * scale / 2, scale }
}

export function AtlasMap({ areas, focus, points, detailFocus, label, status, error }: {
  areas: AtlasArea[]
  focus: Feature[]
  points: AtlasPoint[]
  detailFocus: boolean
  label: string
  status?: string
  error?: string
}) {
  const stage = useRef<HTMLDivElement>(null)
  const tooltip = useRef<HTMLDivElement>(null)
  const tooltipTarget = useRef<Element | null>(null)
  const tooltipDimensions = useRef({ width: 0, height: 0 })
  const [size, setSize] = useState({ width: 720, height: 480 })
  useEffect(() => {
    const element = stage.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) setSize({ width, height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const nextCamera = useMemo(() => fitCamera(focus, size.width, size.height, detailFocus), [focus, size, detailFocus])
  const [lastCamera, setLastCamera] = useState(nextCamera)
  useEffect(() => { if (nextCamera) setLastCamera(nextCamera) }, [nextCamera])
  const camera = nextCamera ?? lastCamera
  const scale = useMemo(() => camera ? geographicScale(camera.scale, focus) : null, [camera, focus])
  const scaleLabel = scale
    ? `${new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 3 }).format(scale.distance)} km`
    : null
  const shapes = useMemo(() => areas.map(area => ({ ...area, ...shapeFor(area.feature) })), [areas])
  const borders = useMemo(() => administrativeBorders(areas), [areas])
  const labels = useMemo(() => {
    const accepted = new Map<string, { x: number; y: number; text: string; width: number; name: string; onSelect?: () => void }>()
    if (!camera) return accepted
    const candidates = shapes.filter(shape => !shape.context)
      .sort((a, b) => Number(!!b.selected) - Number(!!a.selected) || a.area - b.area)
    const fits = (key: string, x: number, y: number, width: number) =>
      x - width / 2 >= 3 && x + width / 2 <= size.width - 3 && y >= 8 && y <= size.height - 8
      && [...accepted].every(([otherKey, other]) => otherKey === key || Math.abs(other.y - y) >= 12
        || Math.abs(other.x - x) >= (other.width + width) / 2)
    const measure = (text: string) => text.length * 5.25 + 5
    const names = new Map<string, string>()
    // Reserve space for the smaller territories first, then expand the names that fit.
    for (const shape of candidates) {
      const name = shape.name.replace(/^União das freguesias de\s+/iu, '')
      names.set(shape.key, name)
      const text = name.length > 6 ? `${name.slice(0, 5).trimEnd()}…` : name
      const width = measure(text)
      for (const [px, py] of shape.anchors) {
        const x = px * camera.scale + camera.x
        const y = py * camera.scale + camera.y
        if (!fits(shape.key, x, y, width)) continue
        accepted.set(shape.key, { x, y, text, width, name: shape.name, onSelect: shape.onSelect })
        break
      }
    }
    for (const shape of candidates) {
      const item = accepted.get(shape.key)
      const name = names.get(shape.key)
      if (!item || !name) continue
      const maxLength = Math.min(name.length, Math.floor(Math.min(155, shape.width * camera.scale + 14) / 5.25))
      for (let length = maxLength; length > item.text.length; length--) {
        const text = length === name.length ? name : `${name.slice(0, length - 1).trimEnd()}…`
        const width = measure(text)
        if (!fits(shape.key, item.x, item.y, width)) continue
        accepted.set(shape.key, { ...item, text, width })
        break
      }
    }
    return accepted
  }, [camera, shapes, size])

  function hideTooltip() {
    if (tooltip.current) tooltip.current.hidden = true
    tooltipTarget.current = null
  }

  useEffect(hideTooltip, [shapes, camera])

  function positionTooltip(target: Element, clientX: number, clientY: number) {
    const element = tooltip.current
    const rect = stage.current?.getBoundingClientRect()
    const name = target.getAttribute('data-map-tip')
    if (!element || !rect || !name) { hideTooltip(); return }
    if (tooltipTarget.current !== target || element.hidden) {
      element.textContent = name
      element.hidden = false
      tooltipTarget.current = target
      tooltipDimensions.current = { width: element.offsetWidth, height: element.offsetHeight }
    }
    const { width, height } = tooltipDimensions.current
    const x = Math.max(6, Math.min(clientX - rect.left + 12, rect.width - width - 6))
    const y = Math.max(6, Math.min(clientY - rect.top + 12, rect.height - height - 6))
    element.style.transform = `translate(${x}px, ${y}px)`
  }

  function followPointer(event: PointerEvent<SVGSVGElement>) {
    const target = event.target instanceof Element ? event.target.closest('[data-map-tip]') : null
    if (!target || event.pointerType === 'touch') { hideTooltip(); return }
    positionTooltip(target, event.clientX, event.clientY)
  }

  return (
    <div className="geo-map-stage" ref={stage}>
      {camera && <svg className="geo-pt-map" viewBox={`0 0 ${size.width} ${size.height}`} role="group" aria-label={label}
        onPointerMove={followPointer} onPointerLeave={hideTooltip} onBlur={hideTooltip}
        onFocus={event => {
          if (!(event.target instanceof Element)) return
          const bounds = event.target.getBoundingClientRect()
          positionTooltip(event.target, bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
        }}>
        <g className="geo-map-camera" style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` }}>
          {shapes.map(shape => (
            <path key={shape.key} d={shape.path}
              className={`geo-pt-feature${shape.context ? ' is-context' : ''}${shape.selected ? ' is-selected' : ''}${shape.key.startsWith('local-') ? ' is-local' : ''}`}
              vectorEffect="non-scaling-stroke" role={shape.onSelect ? 'button' : undefined}
              tabIndex={shape.onSelect ? 0 : undefined} aria-label={shape.onSelect ? shape.name : undefined}
              aria-hidden={shape.onSelect ? undefined : true} data-map-code={shape.key}
              data-map-tip={labels.get(shape.key)?.text === shape.name ? undefined : shape.name}
              onClick={shape.onSelect} onKeyDown={event => {
                if (shape.onSelect && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); shape.onSelect() }
              }} />
          ))}
          {borders.map(border => (
            <path key={border.kind} d={border.path} className={`geo-map-border is-${border.kind}`}
              vectorEffect="non-scaling-stroke" aria-hidden="true" />
          ))}
        </g>
        <g className="geo-map-labels" aria-hidden="true">
          {[...labels].map(([key, item]) => (
            <text key={key} className={item.onSelect ? 'is-clickable' : undefined} data-map-for={key}
              data-map-tip={item.text === item.name ? undefined : item.name}
              style={{ transform: `translate(${item.x}px, ${item.y}px)` }} onClick={item.onSelect}>{item.text}</text>
          ))}
        </g>
        {points.map(point => {
          const position = projection(point.coordinates)
          if (!position) return null
          const x = position[0] * camera.scale + camera.x + (point.offset ?? 0)
          const y = position[1] * camera.scale + camera.y
          return (
            <g key={point.id} className="geo-pin" role="button" tabIndex={0}
              aria-label={point.name} data-map-tip={point.name} style={{ transform: `translate(${x}px, ${y}px)` }}
              onClick={point.onSelect} onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); point.onSelect() }
              }}>
              <circle r={point.ordinal ? 13 : 5} />
              {point.ordinal && <text dy="0.35em">{point.ordinal}</text>}
              {point.caption && <text className="atlas-caption" y="29">{point.caption}</text>}
            </g>
          )
        })}
      </svg>}
      {!camera && status && <p className="geo-map-loading" role="status">{status}</p>}
      {camera && status && <p className="geo-map-status" role="status">{status}</p>}
      {error && <p className="geo-map-status" role="alert">{error}</p>}
      {scale && scaleLabel && (
        <div className="geo-map-scale" role="img" aria-label={`Escala do mapa: ${scaleLabel}`}>
          <span key={scaleLabel} className="geo-map-scale-label">{scaleLabel}</span>
          <span className="geo-map-scale-bar" style={{ width: `${scale.width}px` }} aria-hidden="true" />
        </div>
      )}
      <div className="geo-map-tooltip" ref={tooltip} role="tooltip" hidden />
    </div>
  )
}
