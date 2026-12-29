import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

export type Rng = () => number

/** PRNG determinístico — a mesma semente gera sempre a mesma vila. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function hashString(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

export const pick = <T,>(rng: Rng, list: readonly T[]): T => list[Math.floor(rng() * list.length) % list.length]
export const range = (rng: Rng, min: number, max: number) => min + rng() * (max - min)

const tmpEuler = new THREE.Euler()
const tmpQuat = new THREE.Quaternion()
const tmpPos = new THREE.Vector3()
const tmpScale = new THREE.Vector3()

export function mat(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  tmpEuler.set(rx, ry, rz)
  tmpQuat.setFromEuler(tmpEuler)
  return new THREE.Matrix4().compose(tmpPos.set(x, y, z), tmpQuat, tmpScale.set(sx, sy, sz))
}

export interface PartOptions {
  /** Variação de tom por face (aspecto low-poly). */
  jitter?: number
  /** Personagens: 0 cor fixa, 1 pele, 2 cabelo, 3 parte de cima, 4 parte de baixo, 5 detalhe. */
  part?: number
  /** Personagens: sinal/intensidade do balanço ao andar (pernas ±1, braços ±0.8). */
  swing?: number
  /** Personagens: altura do pivô do balanço (quadril ou ombro). */
  pivot?: number
  /** Personagens: peça opcional ligada/desligada por instância (barba, avental…), ver characters.ts. */
  group?: number
}

const sharedPrimitives = {
  box: new THREE.BoxGeometry(1, 1, 1),
}

/**
 * Acumula primitivas já transformadas, com cor por vértice, e funde tudo
 * numa única BufferGeometry: um chunk inteiro vira um draw call.
 */
export class GeoBatch {
  private parts: THREE.BufferGeometry[] = []
  private rng: Rng
  private rig: boolean
  constructor(rng: Rng, rig = false) {
    this.rng = rng
    this.rig = rig
  }

  add(source: THREE.BufferGeometry, color: THREE.ColorRepresentation, matrix: THREE.Matrix4, options: PartOptions = {}) {
    const geometry = source.index ? source.toNonIndexed() : source.clone()
    geometry.deleteAttribute('uv')
    geometry.applyMatrix4(matrix)
    geometry.computeVertexNormals()
    const count = geometry.getAttribute('position').count
    const base = new THREE.Color(color)
    const colors = new Float32Array(count * 3)
    const jitter = options.jitter ?? 0.06
    for (let i = 0; i < count; i += 3) {
      const f = 1 + (this.rng() - 0.5) * jitter
      for (let v = 0; v < 3 && i + v < count; v++) {
        colors[(i + v) * 3] = base.r * f
        colors[(i + v) * 3 + 1] = base.g * f
        colors[(i + v) * 3 + 2] = base.b * f
      }
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    if (this.rig) {
      // aRig = (parte de cor, balanço, pivô, peça opcional).
      const rig = new Float32Array(count * 4)
      for (let i = 0; i < count; i++) {
        rig[i * 4] = options.part ?? 0
        rig[i * 4 + 1] = options.swing ?? 0
        rig[i * 4 + 2] = options.pivot ?? 0
        rig[i * 4 + 3] = options.group ?? 0
      }
      geometry.setAttribute('aRig', new THREE.BufferAttribute(rig, 4))
    }
    this.parts.push(geometry)
  }

  box(w: number, h: number, d: number, color: THREE.ColorRepresentation, x: number, y: number, z: number, ry = 0, options?: PartOptions) {
    this.add(sharedPrimitives.box, color, mat(x, y, z, 0, ry, 0, w, h, d), options)
  }

  /** Telhado de duas águas sobre uma caixa w×d com topo das paredes em y. */
  gableRoof(w: number, d: number, rise: number, color: THREE.ColorRepresentation, wall: THREE.ColorRepresentation,
    x: number, y: number, z: number, ry: number, overhang = 0.45) {
    const rot = new THREE.Matrix4().makeRotationY(ry)
    const place = (m: THREE.Matrix4) => new THREE.Matrix4().makeTranslation(x, 0, z).multiply(rot).multiply(m)
    const half = w / 2
    const slope = Math.atan2(rise, half)
    const length = Math.hypot(half, rise) + overhang
    // Empena (triângulo) nas duas pontas.
    this.add(prism(w, rise, d), wall, place(mat(0, y, 0)), { jitter: 0.03 })
    for (const side of [-1, 1]) {
      const cx = side * (half / 2 + overhang * 0.35)
      this.add(sharedPrimitives.box, color,
        place(mat(cx, y + rise / 2 + 0.06, 0, 0, 0, -side * slope, length, 0.14, d + overhang * 2)), { jitter: 0.05 })
    }
  }

  get size() { return this.parts.length }

  build(): THREE.BufferGeometry | null {
    if (!this.parts.length) return null
    const merged = mergeGeometries(this.parts, false)
    for (const part of this.parts) part.dispose()
    this.parts = []
    merged?.computeBoundingSphere()
    return merged
  }
}

/** Prisma triangular: base w (x) no y=0, cume em y=h, profundidade d (z). */
export function prism(w: number, h: number, d: number): THREE.BufferGeometry {
  const x = w / 2, z = d / 2
  const v = [
    [-x, 0, -z], [x, 0, -z], [0, h, -z],
    [-x, 0, z], [x, 0, z], [0, h, z],
  ]
  const faces = [
    [0, 2, 1], [3, 4, 5],
    [0, 3, 5], [0, 5, 2],
    [1, 2, 5], [1, 5, 4],
    [0, 1, 4], [0, 4, 3],
  ]
  const positions: number[] = []
  for (const face of faces) for (const index of face) positions.push(...v[index])
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  return geometry
}
