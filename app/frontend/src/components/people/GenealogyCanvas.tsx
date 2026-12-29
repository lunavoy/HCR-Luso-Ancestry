import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CirclePlus, Focus, LocateFixed, Maximize, Repeat2, UserRound, ZoomIn, ZoomOut } from 'lucide-react'
import { useNotifications } from '../ui/Notifications'
import { personProfiles } from '../../services/dataService'
import { genealogyLinkLabel, type GenealogyBranch, type GenealogyPerson } from '../../services/genealogyService'
import { compactYear, formatLifeYears } from '../../utils/lifeYears'
import { CARD_HEIGHT, CARD_WIDTH, affinityToFocus, currentParentSet, familyConnectionPaths, hasExpandableBranch, relationshipToFocus, type BranchDirection, type GenealogyNode, type TreeBounds } from '../../utils/genealogyTreeLayout'

type Point = { x: number; y: number }
type Size = { width: number; height: number }
type Camera = Point & { scale: number }
const MIN_SCALE = 0.025
const MAX_SCALE = 3

interface TreeCanvasProps {
  embedded?: boolean
  toolbar?: ReactNode
  nodes: GenealogyNode[]
  bounds: TreeBounds
  branches: ReadonlyMap<string, GenealogyBranch>
  expanded: (key: string, direction: BranchDirection) => boolean
  parentSetChoices: ReadonlyMap<string, string>
  pending: ReadonlySet<string>
  canEdit: boolean
  nameOf: (person: GenealogyPerson) => string
  expand: (node: GenealogyNode, direction: BranchDirection) => void
  changeParentSet: (key: string, setId: string) => void
  addRelative: (person: GenealogyPerson) => void
  selectPerson: (node: GenealogyNode) => void
  nextPartner?: () => void
  partnerLabel?: string
}

function pointBetween(points: Point[]) {
  const [left, right = left] = points
  return { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2, distance: Math.hypot(right.x - left.x, right.y - left.y) }
}

function magnify(current: Camera, scale: number, origin: Point, destination = origin): Camera {
  const limit = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
  const ratio = limit / current.scale
  return { x: destination.x + (current.x - origin.x) * ratio, y: destination.y + (current.y - origin.y) * ratio, scale: limit }
}

function initialCamera(size: Size, embedded = false): Camera {
  const widthScale = (size.width - 24) / (CARD_WIDTH * 2 + 34)
  const scale = embedded ? Math.min(.85, Math.max(.55, widthScale), Math.max(.45, (size.height - 50) / (CARD_HEIGHT * 3 + 140)))
    : Math.min(1, Math.max(.65, widthScale))
  return { x: size.width / 2, y: size.height / 2, scale }
}

function useTreeCamera(viewport: RefObject<HTMLDivElement | null>, embedded: boolean) {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, scale: 1 })
  const liveSize = useRef<Size>(size)
  const liveCamera = useRef<Camera>(camera)
  const frame = useRef(0)
  const pointers = useRef(new Map<number, Point>())
  const gesture = useRef<{ center: ReturnType<typeof pointBetween>; camera: Camera } | null>(null)

  const update = useCallback((next: Camera) => {
    liveCamera.current = next
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      setCamera(liveCamera.current)
    })
  }, [])

  useEffect(() => {
    const area = viewport.current
    if (!area) return
    const observer = new ResizeObserver(([measurement]) => {
      const { width, height } = measurement.contentRect
      if (!width || !height) return
      const previous = liveSize.current
      const current = liveCamera.current
      liveSize.current = { width, height }
      setSize(liveSize.current)
      update(previous.width ? {
        ...current, x: current.x + (width - previous.width) / 2, y: current.y + (height - previous.height) / 2,
      } : initialCamera(liveSize.current, embedded))
    })
    observer.observe(area)
    function onWheel(event: WheelEvent) {
      if (!area || (embedded && !event.ctrlKey && !event.metaKey) || (event.target instanceof Element && event.target.closest('select'))) return
      event.preventDefault()
      const box = area.getBoundingClientRect()
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? box.height : 1
      const current = liveCamera.current
      update(magnify(current, current.scale * Math.exp(-event.deltaY * units * 0.0015), {
        x: event.clientX - box.left, y: event.clientY - box.top,
      }))
    }
    area.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      observer.disconnect()
      area.removeEventListener('wheel', onWheel)
      cancelAnimationFrame(frame.current)
      frame.current = 0
    }
  }, [update, viewport, embedded])

  function pointerPosition(event: PointerEvent<HTMLDivElement>): Point {
    const box = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }

  function restartGesture() {
    const inputs = [...pointers.current.values()]
    gesture.current = inputs.length ? { center: pointBetween(inputs), camera: liveCamera.current } : null
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest('button, a, select, input, textarea'))) return
    event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, pointerPosition(event))
    restartGesture()
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId) || !gesture.current) return
    pointers.current.set(event.pointerId, pointerPosition(event))
    const position = pointBetween([...pointers.current.values()])
    const base = gesture.current
    const ratio = base.center.distance > 1 ? position.distance / base.center.distance : 1
    update(magnify(base.camera, base.camera.scale * ratio, base.center, position))
  }

  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    if (pointers.current.delete(event.pointerId)) restartGesture()
  }

  function zoom(multiplier: number) {
    const { width, height } = liveSize.current
    const current = liveCamera.current
    update(magnify(current, current.scale * multiplier, { x: width / 2, y: height / 2 }))
  }

  function center() {
    update(initialCamera(liveSize.current, embedded))
  }

  function fit(bounds: TreeBounds) {
    const { width, height } = liveSize.current
    const scale = Math.max(MIN_SCALE, Math.min(1, (width - 40) / (bounds.right - bounds.left), (height - 56) / (bounds.bottom - bounds.top)))
    update({ scale, x: width / 2 - (bounds.left + bounds.right) / 2 * scale, y: height / 2 - (bounds.top + bounds.bottom) / 2 * scale })
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return
    if (event.key === '+' || event.key === '=') zoom(1.25)
    else if (event.key === '-') zoom(0.8)
    else if (event.key === 'Home') center()
    else {
      const delta = { ArrowLeft: { x: 48, y: 0 }, ArrowRight: { x: -48, y: 0 }, ArrowUp: { x: 0, y: 48 }, ArrowDown: { x: 0, y: -48 } }[event.key]
      if (!delta) return
      update({ ...liveCamera.current, x: liveCamera.current.x + delta.x, y: liveCamera.current.y + delta.y })
    }
    event.preventDefault()
  }

  return { camera, size, pointerDown, pointerMove, pointerUp, zoom, center, fit, keyboard }
}

const GenealogyCard = memo(function GenealogyCard({ node, branch, preview, openUp, openDown, openSide, pending, canEdit, name, parentSetId, expand, parentSet, add, selectPerson, nextPartner, partnerLabel }: {
  node: GenealogyNode
  branch?: GenealogyBranch
  preview?: GenealogyBranch['parent_sets']
  openUp: boolean
  openDown: boolean
  openSide: boolean
  pending: boolean
  canEdit: boolean
  name: string
  parentSetId?: string
  expand: (node: GenealogyNode, direction: BranchDirection) => void
  parentSet: (key: string, id: string) => void
  add: (person: GenealogyPerson) => void
  selectPerson: (node: GenealogyNode) => void
  nextPartner?: () => void
  partnerLabel?: string
}) {
  const { notify } = useNotifications()
  const person = node.person
  const [arms, setArms] = useState<string>()
  useEffect(() => {
    let active = true
    personProfiles.load(person.id).then(profile => {
      if (active && profile.birth_location?.arms_image_url) setArms(profile.birth_location.arms_image_url)
    }).catch(() => {})
    return () => { active = false }
  }, [person.id])
  const publicId = person.public_id
  const birth = compactYear(person.birth_date_detail, person.birth_date) ?? compactYear(person.birth_estimate?.detail)
  const death = compactYear(person.death_date_detail, person.death_date)
  const parentSets = branch?.parent_sets ?? []
  const current = currentParentSet(branch, parentSetId)
  const role = affinityToFocus(node) ?? (node.parent && !node.focusDirection && node.branchDirection !== 'lateral'
    ? node.depth === 1 ? relationshipToFocus(node, node.branchDirection === 'ancestors' ? 'ancestors' : 'descendants') : node.branchDirection === 'ancestors' ? 'Ascendente deste ramo' : 'Descendente deste ramo'
    : relationshipToFocus(node, node.focusDirection ?? 'ancestors'))
  const relation = [role, node.via && node.branchDirection !== 'lateral' && node.via.type !== 'unknown'
    && genealogyLinkLabel(node.via.type)].filter(Boolean).join(' · ')

  async function copyId() {
    if (!publicId) return
    try {
      await navigator.clipboard.writeText(publicId)
      notify({ title: 'ID copiado.', tone: 'success' })
    } catch {
      notify({ title: 'Não foi possível copiar o ID.', tone: 'error' })
    }
  }

  return <div className={`genealogy-node ${node.depth === 0 ? 'is-root' : ''}`} data-sex={person.sex ?? undefined}
    style={{ left: node.x - CARD_WIDTH / 2, top: node.y - CARD_HEIGHT / 2, width: CARD_WIDTH, height: CARD_HEIGHT }}>
    {hasExpandableBranch(node, 'ancestors', branch, preview, parentSetId) &&
      <button className="genealogy-node-expand icon-button" type="button" aria-expanded={openUp} disabled={pending}
        aria-label={`${openUp ? 'Recolher' : 'Expandir'} ascendentes de ${name}`} onClick={() => expand(node, 'ancestors')}>
        {openUp ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
      </button>}
    {hasExpandableBranch(node, 'descendants', branch) &&
      <button className="genealogy-node-expand icon-button is-bottom" type="button" aria-expanded={openDown} disabled={pending}
        aria-label={`${openDown ? 'Recolher' : 'Expandir'} descendentes de ${name}`} onClick={() => expand(node, 'descendants')}>
        {openDown ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>}
    {hasExpandableBranch(node, 'lateral', branch) && <button className="genealogy-node-expand icon-button is-side" type="button" aria-expanded={openSide} disabled={pending}
      aria-label={`${openSide ? 'Recolher' : 'Expandir'} cônjuges e irmãos de ${name}`}
      onClick={() => expand(node, 'lateral')}>{openSide ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}</button>}
    <button type="button" className="genealogy-node-body" onClick={() => selectPerson(node)} title={`Abrir resumo de ${name}`}>
      <span className={`genealogy-node-avatar${arms ? ' has-arms' : ''}`}>
        {arms ? <img src={arms} alt={`Brasão do local de nascimento de ${name}`} loading="lazy" decoding="async" />
          : person.thumbnail_url ? <img src={person.thumbnail_url} alt="" loading="lazy" decoding="async" />
            : <UserRound size={27} aria-hidden="true" />}
      </span>
      <span className="genealogy-node-name">{name}</span>
      <span className="genealogy-node-dates">
        <span>{formatLifeYears(birth, death, person.deceased !== false)}</span>
      </span>
    </button>
    <div className="genealogy-node-actions">
      {nextPartner && <button type="button" className="icon-button" onClick={nextPartner}
        aria-label="Mostrar outro cônjuge" title={partnerLabel ? `Mostrar outro cônjuge · Atual: ${partnerLabel}` : 'Mostrar outro cônjuge'}>
        <Repeat2 size={14} aria-hidden="true" />
      </button>}
      {publicId && <button type="button" className="quiet-button genealogy-node-id" title={`Copiar ID público ${publicId}`}
        aria-label={`Copiar ID público ${publicId} de ${name}`} onClick={() => void copyId()}>{publicId}</button>}
      {node.depth > 0 && <Link to={`/pessoas/${publicId || person.id}/arvore`} className="icon-button" title="Centralizar esta pessoa" aria-label={`Centralizar a árvore em ${name}`}><Focus size={14} aria-hidden="true" /></Link>}
      {canEdit && <button type="button" className="icon-button" title="Vincular parente" aria-label={`Vincular parente a ${name}`} onClick={() => add(person)}><CirclePlus size={14} aria-hidden="true" /></button>}
    </div>
    {parentSets.length > 1 && <select className="genealogy-parent-set" value={current?.id}
      aria-label={`Conjunto de pais de ${name}`} onChange={event => parentSet(node.key, event.target.value)}>
      {parentSets.map(set => <option key={set.id} value={set.id}>{set.label} {set.primary ? '· principal' : ''}</option>)}
    </select>}
    {relation && <span className="genealogy-node-relation">{relation}</span>}
  </div>
})

export function GenealogyCanvas({ embedded = false, toolbar, nodes, bounds, branches, expanded, parentSetChoices, pending, canEdit, nameOf, expand, changeParentSet, addRelative, selectPerson, nextPartner, partnerLabel }: TreeCanvasProps) {
  const viewport = useRef<HTMLDivElement>(null)
  const scene = useTreeCamera(viewport, embedded)
  const { x, y, scale } = scene.camera
  const buffer = 90
  const visible = { left: (-x - buffer) / scale, right: (scene.size.width - x + buffer) / scale, top: (-y - buffer) / scale, bottom: (scene.size.height - y + buffer) / scale }
  const inView = (left: number, right: number, top: number, bottom: number) => left < visible.right && right > visible.left && top < visible.bottom && bottom > visible.top
  const visibleNodes: GenealogyNode[] = []
  const connectionPaths = familyConnectionPaths(nodes, branches, inView)
  const points: string[] = []
  for (const node of nodes) {
    if (inView(node.x - CARD_WIDTH / 2, node.x + CARD_WIDTH / 2, node.y - CARD_HEIGHT / 2, node.y + CARD_HEIGHT / 2)) {
      visibleNodes.push(node)
      if (scale < .28) points.push(`M${node.x - 30},${node.y}h60`)
    }

  }

  return <div className="genealogy-viewport" ref={viewport} tabIndex={0} role="region" aria-label="Árvore genealógica interativa"
    onPointerDown={scene.pointerDown} onPointerMove={scene.pointerMove} onPointerUp={scene.pointerUp} onPointerCancel={scene.pointerUp}
    onLostPointerCapture={scene.pointerUp} onKeyDown={scene.keyboard}>
    <div className="genealogy-world" style={{ transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})` }}>
      <svg className="genealogy-connections" width="1" height="1" aria-hidden="true">
        <path d={connectionPaths.join(' ')} vectorEffect="non-scaling-stroke" />
        <path d={points.join(' ')} className="genealogy-distant-nodes" vectorEffect="non-scaling-stroke" />
      </svg>
      {scale >= .28 && visibleNodes.map(node => <GenealogyCard key={node.key} node={node} branch={branches.get(node.person.id)}
        preview={node.parent && branches.get(node.parent.person.id)?.ancestor_preview?.[node.person.id]}
        openUp={expanded(node.key, 'ancestors')} openDown={expanded(node.key, 'descendants')} openSide={expanded(node.key, 'lateral')} pending={pending.has(node.person.id)} canEdit={canEdit} name={nameOf(node.person)} parentSetId={parentSetChoices.get(node.key)}
        expand={expand} parentSet={changeParentSet} add={addRelative} selectPerson={selectPerson}
        nextPartner={node.parent ? undefined : nextPartner} partnerLabel={partnerLabel} />)}
    </div>
    <div className="genealogy-map-toolbar">{toolbar}</div>
    <div className="genealogy-canvas-controls" role="group" aria-label="Navegação da árvore">
      <button type="button" className="icon-button" onClick={() => scene.zoom(1.25)} disabled={scale >= MAX_SCALE} title="Ampliar" aria-label="Ampliar"><ZoomIn size={18} aria-hidden="true" /></button>
      <button type="button" className="icon-button" onClick={() => scene.zoom(.8)} disabled={scale <= MIN_SCALE} title="Reduzir" aria-label="Reduzir"><ZoomOut size={18} aria-hidden="true" /></button>
      <button type="button" className="icon-button" onClick={scene.center} title="Centralizar pessoa principal" aria-label="Centralizar pessoa principal"><LocateFixed size={18} aria-hidden="true" /></button>
      <button type="button" className="icon-button" onClick={() => scene.fit(bounds)} title="Enquadrar ramos abertos" aria-label="Enquadrar ramos abertos"><Maximize size={18} aria-hidden="true" /></button>
    </div>
  </div>
}
