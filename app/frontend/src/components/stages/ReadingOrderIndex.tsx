import { useState, type ReactNode } from 'react'
import { GripVertical } from 'lucide-react'
import type { LapidarLine, RecordComponent } from '../../services/stageService'

/**
 * Ordem de leitura do registro: linhas entre áreas da mesma página
 * e cada área (o bloco inteiro, com todas as linhas) dentro da sua página. Não
 * há ordem automática: cada tipo de registro se organiza de um jeito.
 */
export type Ordering = { areas: string[]; lines: Record<string, string[]> }

export interface OrderGroup { key: string; title: string; page: string }

export function orderingOf(lines: { id: string; region_id: string }[], components: RecordComponent[]): Ordering {
  const areas = components.map(component => component.id)
  const byArea: Record<string, string[]> = Object.fromEntries(areas.map(area => [area, []]))
  for (const line of lines) {
    if (!byArea[line.region_id]) { byArea[line.region_id] = []; areas.push(line.region_id) }
    byArea[line.region_id].push(line.id)
  }
  return { areas, lines: byArea }
}

/** Linhas na ordem dada (para mostrar a mudança antes da resposta do servidor). */
export function applyOrdering(lines: LapidarLine[], ordering: Ordering, components: RecordComponent[]): LapidarLine[] {
  const byId = new Map(lines.map(line => [line.id, line]))
  const types = new Map(components.map(component => [component.id, component.region_type]))
  const ordered = ordering.areas.flatMap(area => (ordering.lines[area] ?? []).flatMap(id => {
    const line = byId.get(id)
    byId.delete(id)
    return line ? [{ ...line, region_id: area, region_type: types.get(area) ?? line.region_type }] : []
  }))
  return [...ordered, ...byId.values()]
}

const moveItem = <T,>(list: T[], from: number, to: number) => {
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to > from ? to - 1 : to, 0, item)
  return next
}

/** Move a linha uma posição na área (Alt+↑/↓). */
export function stepLine(ordering: Ordering, lineId: string, delta: number): Ordering | null {
  const area = ordering.areas.find(id => ordering.lines[id]?.includes(lineId))
  if (!area) return null
  const list = ordering.lines[area]
  const from = list.indexOf(lineId), to = from + delta
  if (to < 0 || to >= list.length) return null
  return { ...ordering, lines: { ...ordering.lines, [area]: moveItem(list, from, delta > 0 ? to + 1 : to) } }
}

/** Move o bloco da área uma posição na página (Alt+Shift+↑/↓). */
export function stepArea(ordering: Ordering, areaId: string, delta: number, pageOf: (area: string) => string | null): Ordering | null {
  const from = ordering.areas.indexOf(areaId), to = from + delta
  if (from < 0 || to < 0 || to >= ordering.areas.length || pageOf(ordering.areas[to]) !== pageOf(areaId)) return null
  return { ...ordering, areas: moveItem(ordering.areas, from, delta > 0 ? to + 1 : to) }
}

type Drag = { kind: 'line'; id: string; area: string } | { kind: 'area'; id: string }
type Drop = { kind: 'line'; area: string; index: number } | { kind: 'area'; index: number }

export function ReadingOrderIndex({ groups, ordering, renderLine, canMove, onReorder, lineClassName, onAreaHover, nonTextAreas }: {
  groups: OrderGroup[]
  ordering: Ordering
  /** Conteúdo de cada linha (número, texto, estado…). */
  renderLine: (id: string, number: number) => ReactNode
  canMove: boolean
  onReorder: (next: Ordering) => void
  lineClassName?: string
  nonTextAreas?: ReadonlySet<string>
  onAreaHover?: (id?: string) => void
}) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const [drop, setDrop] = useState<Drop | null>(null)
  const pageOf = (area: string) => groups.find(group => group.key === area)?.page ?? null
  const title = (area: string) => groups.find(group => group.key === area)?.title ?? 'Área'
  const half = (event: React.DragEvent) => {
    const box = event.currentTarget.getBoundingClientRect()
    return event.clientY > box.top + box.height / 2 ? 1 : 0
  }
  const end = () => { setDrag(null); setDrop(null) }
  const canDropLine = (area: string) => canMove && drag?.kind === 'line' &&
    (drag.area === area || (!nonTextAreas?.has(area) && pageOf(area) !== null && pageOf(area) === pageOf(drag.area)))
  const overLine = (event: React.DragEvent, area: string, index: number) => {
    if (!canDropLine(area)) return
    event.preventDefault()
    event.stopPropagation()
    setDrop({ kind: 'line', area, index })
  }
  const dropLine = (event: React.DragEvent, area: string, index: number) => {
    if (drag?.kind !== 'line' || !canDropLine(area)) return
    event.preventDefault()
    event.stopPropagation()
    const from = ordering.lines[drag.area]
    const sourceIndex = from.indexOf(drag.id)
    if (sourceIndex >= 0 && (drag.area !== area || (index !== sourceIndex && index !== sourceIndex + 1))) {
      const target = [...(ordering.lines[area] ?? [])]
      if (drag.area === area) {
        onReorder({ ...ordering, lines: { ...ordering.lines, [area]: moveItem(from, sourceIndex, index) } })
      } else {
        target.splice(index, 0, drag.id)
        onReorder({ ...ordering, lines: { ...ordering.lines, [drag.area]: from.filter(id => id !== drag.id), [area]: target } })
      }
    }
    end()
  }
  // Bloco: só entre áreas da mesma página (a ordem entre páginas é a das páginas).
  const overArea = (event: React.DragEvent, index: number) => {
    if (drag?.kind !== 'area' || pageOf(ordering.areas[index]) !== pageOf(drag.id)) return
    event.preventDefault()
    setDrop({ kind: 'area', index: index + half(event) })
  }
  let number = 0
  return <div className={`reading-order ${drag ? 'is-dragging' : ''}`} onDragEnd={end}>
    {ordering.areas.map((area, areaIndex) => {
      const lines = ordering.lines[area] ?? []
      if (nonTextAreas?.has(area) && !lines.length) return null
      const blockDrop = drop?.kind === 'area' && (drop.index === areaIndex ? 'is-drop-before' : drop.index === areaIndex + 1 && areaIndex === ordering.areas.length - 1 ? 'is-drop-after' : '')
      return <section key={area} className={`reading-order-block ${blockDrop || ''} ${drag?.kind === 'area' && drag.id === area ? 'is-dragged' : ''}`}
          onDragOver={event => overArea(event, areaIndex)}
          onDrop={event => {
            if (drag?.kind !== 'area' || pageOf(area) !== pageOf(drag.id)) return
            event.preventDefault()
            const from = ordering.areas.indexOf(drag.id)
            const to = areaIndex + half(event)
            if (from >= 0 && to !== from && to !== from + 1)
              onReorder({ ...ordering, areas: moveItem(ordering.areas, from, to) })
            end()
          }}>
          <h3 className={`line-index-group reading-order-title ${drop?.kind === 'line' && drop.area === area && !lines.length ? 'is-drop-after' : ''}`} draggable={canMove}
            title={canMove ? 'Arraste para mover o bloco inteiro (Alt+Shift+↑/↓ move o bloco da linha selecionada)' : undefined}
            tabIndex={onAreaHover ? 0 : undefined}
            onMouseEnter={() => onAreaHover?.(area)} onMouseLeave={() => onAreaHover?.()}
            onFocus={() => onAreaHover?.(area)} onBlur={() => onAreaHover?.()}
            onDragOver={event => overLine(event, area, 0)}
            onDrop={event => dropLine(event, area, 0)}
            onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', title(area)); setDrag({ kind: 'area', id: area }) }}>
            {canMove && <GripVertical size={13} aria-hidden="true" className="reading-order-grip" />}
            <span>{title(area)}</span>
            <small>{lines.length} {lines.length === 1 ? 'linha' : 'linhas'}</small>
          </h3>
          <ul className={lineClassName ?? 'line-index'}>{lines.map((id, index) => {
            number += 1
            const lineDrop = drop?.kind === 'line' && drop.area === area ? (drop.index === index ? 'is-drop-before' : drop.index === index + 1 && index === lines.length - 1 ? 'is-drop-after' : '') : ''
            return <li key={id} className={`reading-order-line ${lineDrop} ${drag?.kind === 'line' && drag.id === id ? 'is-dragged' : ''}`}
              draggable={canMove}
              onDragStart={event => {
                if (!canMove) return
                event.stopPropagation()
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', id)
                setDrag({ kind: 'line', id, area })
              }}
              onDragOver={event => overLine(event, area, index + half(event))}
              onDrop={event => dropLine(event, area, index + half(event))}>
              {canMove && <span className="reading-order-line-grip" draggable title="Arrastar linha para esta ou outra área da página">
                <GripVertical size={13} aria-hidden="true" className="reading-order-grip" />
              </span>}
              {renderLine(id, number)}
            </li>
          })}</ul>
        </section>
    })}
  </div>
}
