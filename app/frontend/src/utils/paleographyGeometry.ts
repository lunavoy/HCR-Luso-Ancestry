import type { Point } from '../types/domain'

export const MAX_GLYPH_VERTICES = 500

export function toPagePoint(pointer: Point, offset: Point, scale: number, origin: Point, width: number, height: number): Point {
  return {
    x: Math.max(0, Math.min(1, ((pointer.x - offset.x) / scale + origin.x) / width)),
    y: Math.max(0, Math.min(1, ((pointer.y - offset.y) / scale + origin.y) / height)),
  }
}
export function rectanglePoints(a: Point, b: Point): Point[] {
  return [{ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, { x: Math.max(a.x, b.x), y: Math.min(a.y, b.y) },
    { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) }, { x: Math.min(a.x, b.x), y: Math.max(a.y, b.y) }]
}

export function insertGlyphVertex(points: Point[], edge: number): Point[] {
  if (points.length < 3 || points.length >= MAX_GLYPH_VERTICES || edge < 0 || edge >= points.length) return points
  const a = points[edge], b = points[(edge + 1) % points.length]
  return [...points.slice(0, edge + 1), { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, ...points.slice(edge + 1)]
}

export function removeGlyphVertex(points: Point[], index: number): Point[] {
  if (points.length <= 3 || index < 0 || index >= points.length) return points
  return points.filter((_, i) => i !== index)
}
