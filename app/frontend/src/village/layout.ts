// Planta determinística da vila. A espiral e os lotes seguem as mesmas
// regras de app/backend/app/api/village.py (spiral_chunk / _slot_of).
//
// Cada chunk tem lado S. As ruas correm nas bordas dos chunks (grade), as
// casas ficam viradas para a rua de cima (fila 0) ou de baixo (fila 1).
// O chunk (0,0) é o centro: igreja, largo e 4 lotes.

import * as THREE from 'three'
import { hashString, mulberry32, range, type Rng } from './geometry'

export const ROAD_HALF = 2.4

export function spiralChunk(index: number): [number, number] {
  if (index <= 0) return [0, 0]
  let ring = 1
  while (index > 4 * ring * (ring + 1)) ring++
  const k = index - 1 - 4 * ring * (ring - 1)
  const side = Math.floor(k / (2 * ring))
  const step = k % (2 * ring)
  if (side === 0) return [ring, -ring + 1 + step]
  if (side === 1) return [ring - 1 - step, ring]
  if (side === 2) return [-ring, ring - 1 - step]
  return [-ring + 1 + step, -ring]
}

export const chunkKey = (cx: number, cz: number) => `${cx},${cz}`
export const chunkRing = (cx: number, cz: number) => Math.max(Math.abs(cx), Math.abs(cz))

/** Ponto de destino com o caminho de acesso a partir da rua. */
export interface Spot {
  /** Ponto na linha central da rua em frente. */
  road: THREE.Vector2
  /** Caminho rua → destino (o último ponto é o destino). */
  via: THREE.Vector2[]
  /** Direção para onde o personagem olha ao chegar (radianos, eixo Y). */
  face: number
}

export interface HousePlot {
  slot: number
  /** Centro do lote no mundo. */
  x: number
  z: number
  /** +1: fachada virada para +z (rua de baixo); −1: para −z. */
  facing: 1 | -1
  width: number
  depth: number
  height: number
  door: Spot
  garden: Spot
}

export interface ChunkPlan {
  cx: number
  cz: number
  ox: number
  oz: number
  size: number
  center: boolean
  plots: HousePlot[]
  church?: { door: Spot; plaza: THREE.Vector2[] }
  rng: Rng
}

/**
 * Chunk central: igreja virada para sul (largo e rua), cemitério murado
 * atrás dela (norte). Medidas em metros a partir do centro do chunk.
 */
export const CENTER = {
  church: { width: 9, length: 17, z: 0.5 },
  /** Caixa da igreja para clique (inclui torre e degraus). */
  churchBox: { minX: -4.8, maxX: 4.8, minZ: -8, maxZ: 10.8, height: 25.5 },
  cemetery: { minX: -13, maxX: 13, minZ: -21, maxZ: -10.5, wall: 1.0 },
  plaza: { minX: -10, maxX: 10, minZ: 10.6 },
}

const v2 = (x: number, z: number) => new THREE.Vector2(x, z)

export function chunkSeed(placeId: string, cx: number, cz: number) {
  return hashString(`${placeId}:${cx}:${cz}`)
}

/** Lotes do chunk. O sorteio de tamanhos usa a semente do chunk. */
export function planChunk(placeId: string, cx: number, cz: number, size: number, slotsCenter: number, slotsPerChunk: number): ChunkPlan {
  const rng = mulberry32(chunkSeed(placeId, cx, cz))
  const ox = cx * size, oz = cz * size
  const half = size / 2
  const inner = half - ROAD_HALF
  const center = cx === 0 && cz === 0
  const plots: HousePlot[] = []

  const makePlot = (slot: number, px: number, row: 0 | 1, colWidth: number): HousePlot => {
    const facing: 1 | -1 = row === 0 ? -1 : 1
    const roadZ = oz + facing * half
    const width = range(rng, 5.6, Math.min(8.4, colWidth - 4))
    const depth = range(rng, 4.6, 6.2)
    const height = rng() < 0.22 ? range(rng, 5.4, 6.2) : range(rng, 3.1, 3.8)
    const frontEdge = oz + facing * (inner - 1.6)
    const houseZ = frontEdge - facing * depth / 2
    const doorPoint = v2(px, frontEdge + facing * 0.7)
    const sideX = px + (width / 2 + 1.1) * (rng() < 0.5 ? -1 : 1)
    const backZ = houseZ - facing * (depth / 2 + 3.6)
    return {
      slot, x: px, z: houseZ, facing, width, depth, height,
      door: { road: v2(px, roadZ), via: [v2(px, roadZ), doorPoint], face: facing > 0 ? 0 : Math.PI },
      garden: {
        road: v2(px, roadZ),
        via: [v2(px, roadZ), v2(sideX, frontEdge + facing * 0.7), v2(sideX, backZ), v2(px + range(rng, -2, 2), backZ - facing * range(rng, 0.5, 3.5))],
        face: facing > 0 ? Math.PI : 0,
      },
    }
  }

  if (center) {
    // Sem casas: igreja, largo e cemitério. (slotsCenter = 0 no backend.)
    void slotsCenter
    const roadZ = oz + half
    const plaza: THREE.Vector2[] = []
    for (let row = 0; row < 4; row++) for (let col = -3; col <= 3; col++) plaza.push(v2(ox + col * 1.5, oz + 12.6 + row * 1.9))
    return {
      cx, cz, ox, oz, size, center, plots, rng,
      church: { door: { road: v2(ox, roadZ), via: [v2(ox, roadZ), v2(ox, oz + 11.4)], face: Math.PI }, plaza },
    }
  }

  const cols = Math.ceil(slotsPerChunk / 2)
  const colWidth = (2 * inner) / cols
  for (let slot = 0; slot < slotsPerChunk; slot++) {
    const col = slot % cols
    const row = slot < cols ? 0 : 1
    plots.push(makePlot(slot, ox - inner + colWidth * (col + 0.5), row as 0 | 1, colWidth))
  }
  return { cx, cz, ox, oz, size, center, plots, rng }
}

/** Caminho pelas ruas: sai pelo acesso de A, segue a grade e entra em B. */
export function routeBetween(from: Spot, to: Spot, size: number): THREE.Vector2[] {
  const path: THREE.Vector2[] = []
  for (let i = from.via.length - 2; i >= 0; i--) path.push(from.via[i].clone())
  const a = from.road, b = to.road
  if (Math.abs(a.y - b.y) > 0.1) {
    const vx = (Math.round((a.x + b.x) / 2 / size - 0.5) + 0.5) * size
    path.push(v2(vx, a.y), v2(vx, b.y))
  }
  for (const point of to.via) path.push(point.clone())
  return path
}
