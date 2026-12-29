// Cenário de um chunk fundido numa geometria só (um draw call por chunk).
// Paleta "argila branca" da referência: casas claras, telhados cinza-quentes,
// hortas em tons quase brancos. A cor fica nos personagens.

import * as THREE from 'three'
import { GeoBatch, mat, mulberry32, pick, range, type Rng } from './geometry'
import { CENTER, ROAD_HALF, chunkSeed, type ChunkPlan, type HousePlot } from './layout'

export const PALETTE = {
  ground: '#efeeea',
  road: '#fafaf8',
  plaza: '#f7f6f3',
  wall: '#fbfaf8',
  wallShade: '#f0eeea',
  roof: '#e2e0dc',
  roofDark: '#d8d6d2',
  trim: '#e6e3de',
  window: '#c3c8cf',
  door: '#d6cfc4',
  wood: '#e6e1d9',
  soil: '#e8e5df',
  crop: '#eef1e8',
  cropAlt: '#f5f5f0',
  tree: '#f7f7f4',
  treeAlt: '#eef0eb',
  trunk: '#d9d0c4',
  stone: '#e7e5e1',
  awning: ['#d9b4a0', '#a9bccb', '#c8c39c'],
}

const ico = new THREE.IcosahedronGeometry(1, 0)
const octa = new THREE.OctahedronGeometry(1, 0)
const ico1 = new THREE.IcosahedronGeometry(1, 1)
const cyl6 = new THREE.CylinderGeometry(1, 1, 1, 6)
const cone4 = new THREE.ConeGeometry(1, 1, 4)
const cone6 = new THREE.ConeGeometry(1, 1, 6)

export interface PlotState { occupied: boolean; locked: boolean; shop: boolean }
export type ChunkKind = 'village' | 'country' | 'wild'

function tree(b: GeoBatch, rng: Rng, x: number, z: number, scale = 1) {
  const s = scale * range(rng, 0.8, 1.25)
  b.add(cyl6, PALETTE.trunk, mat(x, 0.9 * s, z, 0, 0, 0, 0.18 * s, 1.8 * s, 0.18 * s))
  const color = rng() < 0.5 ? PALETTE.tree : PALETTE.treeAlt
  if (rng() < 0.35) {
    b.add(cone6, color, mat(x, 3.1 * s, z, 0, rng(), 0, 1.3 * s, 3.4 * s, 1.3 * s), { jitter: 0.08 })
  } else {
    b.add(ico1, color, mat(x, 2.7 * s, z, 0, rng() * 3, 0, 1.45 * s, 1.3 * s, 1.45 * s), { jitter: 0.08 })
    if (rng() < 0.6) b.add(ico, color, mat(x + 0.6 * s, 2.2 * s, z + 0.4 * s, 0, rng() * 3, 0, 0.9 * s, 0.85 * s, 0.9 * s), { jitter: 0.08 })
  }
}

function fence(b: GeoBatch, x0: number, z0: number, x1: number, z1: number) {
  const length = Math.hypot(x1 - x0, z1 - z0)
  const angle = Math.atan2(z1 - z0, x1 - x0)
  const posts = Math.max(2, Math.round(length / 2))
  for (let i = 0; i <= posts; i++) {
    const t = i / posts
    b.box(0.12, 0.9, 0.12, PALETTE.wood, x0 + (x1 - x0) * t, 0.45, z0 + (z1 - z0) * t)
  }
  for (const y of [0.4, 0.75]) b.box(length, 0.07, 0.05, PALETTE.wood, (x0 + x1) / 2, y, (z0 + z1) / 2, -angle)
}

function cropField(b: GeoBatch, rng: Rng, x: number, z: number, w: number, d: number) {
  const rows = Math.max(2, Math.floor(w / 1.3))
  const plant = rng() < 0.5 ? 'round' : 'tall'
  for (let r = 0; r < rows; r++) {
    const rx = x - w / 2 + (r + 0.5) * (w / rows)
    b.box(0.7, 0.16, d, PALETTE.soil, rx, 0.08, z)
    const count = Math.floor(d / 1.1)
    for (let i = 0; i < count; i++) {
      const pz = z - d / 2 + (i + 0.5) * (d / count)
      const color = rng() < 0.5 ? PALETTE.crop : PALETTE.cropAlt
      if (plant === 'round') b.add(octa, color, mat(rx, 0.36, pz, 0, rng() * 3, 0, 0.36, 0.24, 0.36), { jitter: 0.12 })
      else b.add(cone4, color, mat(rx, 0.55, pz, 0, rng() * 3, 0, 0.2, 0.8, 0.2), { jitter: 0.1 })
    }
  }
}

function house(b: GeoBatch, rng: Rng, plot: HousePlot, shop: boolean) {
  const { x, z, width: w, depth: d, height: h, facing } = plot
  const ry = facing > 0 ? 0 : Math.PI
  const rot = new THREE.Matrix4().makeRotationY(ry)
  // Coordenadas locais: fachada em +z local.
  const local = (lx: number, ly: number, lz: number) => new THREE.Vector3(lx, ly, lz).applyMatrix4(rot).add(new THREE.Vector3(x, 0, z))
  const boxL = (bw: number, bh: number, bd: number, color: THREE.ColorRepresentation, lx: number, ly: number, lz: number) => {
    const p = local(lx, ly, lz)
    b.box(bw, bh, bd, color, p.x, p.y, p.z, ry)
  }
  boxL(w + 0.3, 0.3, d + 0.3, PALETTE.stone, 0, 0.15, 0)
  boxL(w, h, d, PALETTE.wall, 0, h / 2 + 0.2, 0)
  b.gableRoof(w, d, Math.min(2.4, w * 0.32), pick(rng, [PALETTE.roof, PALETTE.roofDark]), PALETTE.wallShade, x, h + 0.2, z, ry, 0.5)
  // Porta e janelas na fachada.
  const front = d / 2 + 0.04
  const doorX = range(rng, -w / 4, w / 4)
  boxL(1.05, 2.0, 0.12, PALETTE.door, doorX, 1.2, front)
  const windows = w > 6.6 ? [-w / 2 + 1.1, w / 2 - 1.1] : [doorX > 0 ? -w / 2 + 1.2 : w / 2 - 1.2]
  for (const wx of windows) {
    boxL(0.9, 0.95, 0.1, PALETTE.window, wx, 2.0, front)
    boxL(1.1, 0.12, 0.2, PALETTE.trim, wx, 1.46, front)
    if (h > 5) boxL(0.9, 0.95, 0.1, PALETTE.window, wx, 4.3, front)
  }
  // Janela lateral.
  for (const side of [-1, 1]) {
    const p = local(side * (w / 2 + 0.04), 2.0, 0)
    b.box(0.1, 0.9, 0.85, PALETTE.window, p.x, p.y, p.z, ry)
  }
  // Chaminé.
  if (rng() < 0.75) boxL(0.7, 2.2, 0.7, PALETTE.wallShade, w * 0.25, h + 1.4, -d * 0.15)
  // Alpendre com dois pilares.
  if (!shop && rng() < 0.45) {
    boxL(2.6, 0.12, 1.6, PALETTE.roofDark, doorX, 2.65, front + 0.8)
    boxL(0.14, 2.45, 0.14, PALETTE.wood, doorX - 1.15, 1.42, front + 1.5)
    boxL(0.14, 2.45, 0.14, PALETTE.wood, doorX + 1.15, 1.42, front + 1.5)
  }
  if (shop) {
    const color = pick(rng, PALETTE.awning)
    for (let i = 0; i < 5; i++) {
      boxL(w * 0.16, 0.1, 1.5, i % 2 ? PALETTE.wall : color, -w * 0.4 + i * w * 0.2, 2.75, front + 0.75)
    }
    boxL(1.6, 0.45, 0.08, PALETTE.wood, doorX, 3.35, front + 0.02)
    for (let i = 0; i < 3; i++) boxL(0.6, 0.5, 0.6, PALETTE.wood, -w / 2 + 0.6 + i * 0.75, 0.45, front + 1.0)
  }
  // Anexo (barracão) num dos lados.
  if (rng() < 0.3) {
    const side = rng() < 0.5 ? -1 : 1
    boxL(2.4, 2.4, d * 0.7, PALETTE.wallShade, side * (w / 2 + 1.2), 1.4, -d * 0.1)
    boxL(2.8, 0.14, d * 0.75, PALETTE.roofDark, side * (w / 2 + 1.25), 2.68, -d * 0.1)
  }
}

function constructionSite(b: GeoBatch, rng: Rng, plot: HousePlot) {
  // Lote reservado: família existe no acervo, mas ainda não foi desbloqueada.
  const { x, z, width: w, depth: d } = plot
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    b.box(0.14, 1.1, 0.14, PALETTE.wood, x + sx * w / 2, 0.55, z + sz * d / 2)
  }
  b.box(w, 0.08, 0.06, PALETTE.wood, x, 0.9, z - d / 2)
  b.box(w, 0.08, 0.06, PALETTE.wood, x, 0.9, z + d / 2)
  for (let i = 0; i < 4; i++) b.box(2.4, 0.18, 0.3, PALETTE.wood, x + range(rng, -1, 1), 0.1 + i * 0.19, z + range(rng, -0.6, 0.6), rng())
  for (let i = 0; i < 3; i++) b.add(ico, PALETTE.stone, mat(x + range(rng, -w / 3, w / 3), 0.25, z + range(rng, -d / 3, d / 3), 0, rng() * 3, 0, 0.5, 0.35, 0.5))
}

function plotGarden(b: GeoBatch, rng: Rng, plot: HousePlot, size: number) {
  const { x, z, facing, depth } = plot
  const backStart = z - facing * (depth / 2 + 1.5)
  const gardenDepth = Math.min(10, size / 2 - ROAD_HALF - (depth + 3.2))
  const gz = backStart - facing * gardenDepth / 2
  const gw = Math.min(plot.width + 3, 11)
  cropField(b, rng, x, gz, gw - 1.5, gardenDepth - 1.2)
  fence(b, x - gw / 2, backStart, x - gw / 2, backStart - facing * gardenDepth)
  fence(b, x + gw / 2, backStart, x + gw / 2, backStart - facing * gardenDepth)
  fence(b, x - gw / 2, backStart - facing * gardenDepth, x + gw / 2, backStart - facing * gardenDepth)
}

function backyard(b: GeoBatch, rng: Rng, plot: HousePlot) {
  // Quintal sem horta: árvores de fruto, lenha empilhada e uma meda de palha.
  const { x, z, facing, depth } = plot
  const back = z - facing * (depth / 2 + 4)
  for (let i = 0; i < 3; i++) tree(b, rng, x + range(rng, -5, 5), back - facing * range(rng, 0, 6), 0.75)
  b.box(2.2, 0.8, 0.9, PALETTE.wood, x + range(rng, -3, 3), 0.4, back + facing * 1.2, rng())
  b.add(cone6, PALETTE.cropAlt, mat(x + range(rng, -4, 4), 0.9, back - facing * range(rng, 2, 5), 0, rng(), 0, 1.1, 1.8, 1.1), { jitter: 0.1 })
}

function church(b: GeoBatch, ox: number, oz: number) {
  const W = CENTER.church.width, L = CENTER.church.length, H = 7
  const cz = oz + CENTER.church.z
  b.box(W + 1.2, 0.4, L + 1.2, PALETTE.stone, ox, 0.2, cz)
  b.box(W, H, L, PALETTE.wall, ox, H / 2 + 0.4, cz)
  b.gableRoof(W, L, 3.4, PALETTE.roof, PALETTE.wallShade, ox, H + 0.4, cz, 0, 0.6)
  // Torre na fachada (sul).
  const tz = cz + L / 2 - 1.6
  b.box(4.2, 15, 4.2, PALETTE.wall, ox, 7.9, tz)
  b.box(4.8, 0.4, 4.8, PALETTE.trim, ox, 15.5, tz)
  b.box(3.6, 3, 3.6, PALETTE.wallShade, ox, 17.2, tz)
  for (const [dx, dz] of [[0, 1.82], [0, -1.82], [1.82, 0], [-1.82, 0]]) b.box(dz ? 1.2 : 0.1, 1.8, dz ? 0.1 : 1.2, PALETTE.window, ox + dx, 17.3, tz + dz)
  b.add(cone4, PALETTE.roof, mat(ox, 21.6, tz, 0, Math.PI / 4, 0, 3.0, 5.8, 3.0))
  b.box(0.16, 1.6, 0.16, PALETTE.trunk, ox, 25.2, tz)
  b.box(0.9, 0.16, 0.16, PALETTE.trunk, ox, 25.4, tz)
  // Porta em arco e janelas altas.
  const front = cz + L / 2 + 0.05
  b.box(1.8, 3.2, 0.2, PALETTE.door, ox, 2.0, front)
  b.add(cyl6, PALETTE.door, mat(ox, 3.6, front, Math.PI / 2, 0, 0, 0.9, 0.2, 0.9))
  for (let i = 0; i < 4; i++) for (const side of [-1, 1]) {
    b.box(0.12, 2.6, 1.0, PALETTE.window, ox + side * (W / 2 + 0.05), 4.0, cz - L / 2 + 2.5 + i * 3.4)
  }
  // Degraus.
  for (let i = 0; i < 3; i++) b.box(4.2 - i * 0.5, 0.2, 0.7, PALETTE.stone, ox, 0.1 + i * 0.2, front + 1.6 - i * 0.6)
}

function plaza(b: GeoBatch, rng: Rng, ox: number, oz: number, half: number) {
  const { minX, maxX, minZ } = CENTER.plaza
  const depth = half - minZ
  b.box(maxX - minX, 0.06, depth, PALETTE.plaza, ox + (minX + maxX) / 2, 0.03, oz + minZ + depth / 2)
  // Cruzeiro no meio do largo.
  b.box(1.6, 0.5, 1.6, PALETTE.stone, ox, 0.25, oz + 16.5)
  b.box(0.3, 3.2, 0.3, PALETTE.stone, ox, 2.1, oz + 16.5)
  b.box(1.4, 0.26, 0.26, PALETTE.stone, ox, 3.1, oz + 16.5)
  // Poço.
  b.add(cyl6, PALETTE.stone, mat(ox + 7.2, 0.5, oz + 17, 0, 0, 0, 1.1, 1.0, 1.1))
  b.box(0.15, 2.0, 0.15, PALETTE.wood, ox + 6.2, 1.4, oz + 17)
  b.box(0.15, 2.0, 0.15, PALETTE.wood, ox + 8.2, 1.4, oz + 17)
  b.add(cone4, PALETTE.roof, mat(ox + 7.2, 2.7, oz + 17, 0, Math.PI / 4, 0, 1.8, 0.9, 1.8))
  // Bancos e árvores do largo; bosque nas laterais da igreja.
  for (const side of [-1, 1]) {
    b.box(2.2, 0.12, 0.6, PALETTE.wood, ox + side * 8, 0.5, oz + 12.5)
    b.box(0.12, 0.45, 0.5, PALETTE.wood, ox + side * 8 - 0.9, 0.25, oz + 12.5)
    b.box(0.12, 0.45, 0.5, PALETTE.wood, ox + side * 8 + 0.9, 0.25, oz + 12.5)
    for (let i = 0; i < 4; i++) tree(b, rng, ox + side * range(rng, 13, 19.5), oz + range(rng, -6, 18), 0.95)
  }
}

/** Cemitério murado atrás da igreja. Sem lápide por pessoa: só a sinalização do lugar. */
function cemetery(b: GeoBatch, rng: Rng, ox: number, oz: number) {
  const { minX, maxX, minZ, maxZ, wall } = CENTER.cemetery
  const w = maxX - minX, d = maxZ - minZ
  const cx = ox + (minX + maxX) / 2, cz = oz + (minZ + maxZ) / 2
  b.box(w, 0.05, d, PALETTE.soil, cx, 0.025, cz, 0, { jitter: 0.02 })
  // Muros com portão virado para a igreja.
  b.box(w, wall, 0.4, PALETTE.wall, cx, wall / 2, oz + minZ)
  b.box(0.4, wall, d, PALETTE.wall, ox + minX, wall / 2, cz)
  b.box(0.4, wall, d, PALETTE.wall, ox + maxX, wall / 2, cz)
  const gate = 2.4
  const sideW = (w - gate) / 2
  b.box(sideW, wall, 0.4, PALETTE.wall, ox + minX + sideW / 2, wall / 2, oz + maxZ)
  b.box(sideW, wall, 0.4, PALETTE.wall, ox + maxX - sideW / 2, wall / 2, oz + maxZ)
  for (const side of [-1, 1]) b.box(0.6, 2.1, 0.6, PALETTE.wallShade, ox + side * (gate / 2 + 0.3), 1.05, oz + maxZ)
  b.box(gate + 1.2, 0.3, 0.6, PALETTE.wallShade, ox, 2.2, oz + maxZ)
  // Caminho central e cruzeiro.
  b.box(1.6, 0.06, d - 0.6, PALETTE.road, ox, 0.05, cz)
  b.box(0.25, 2.6, 0.25, PALETTE.stone, ox, 1.3, cz - 1)
  b.box(1.1, 0.22, 0.22, PALETTE.stone, ox, 2.1, cz - 1)
  // Algumas cruzes e campas genéricas, apenas para sinalizar o lugar.
  for (const side of [-1, 1]) for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
    if (rng() < 0.3) continue
    const gx = ox + side * (3 + col * 3.1), gz = oz + minZ + 2 + row * 3.1
    b.box(1.0, 0.18, 1.9, PALETTE.stone, gx, 0.09, gz)
    b.box(0.12, 0.9, 0.12, PALETTE.wallShade, gx, 0.6, gz - 0.85)
    b.box(0.5, 0.1, 0.1, PALETTE.wallShade, gx, 0.8, gz - 0.85)
  }
  // Ciprestes junto ao muro.
  for (let i = 0; i < 6; i++) {
    const x = ox + minX + 1.2 + i * (w - 2.4) / 5
    b.add(cone6, PALETTE.treeAlt, mat(x, 2.6, oz + minZ + 1.1, 0, rng(), 0, 0.7, 4.6, 0.7), { jitter: 0.08 })
  }
}

function roads(b: GeoBatch, ox: number, oz: number, size: number) {
  const half = size / 2
  // Meia-largura de rua em cada borda; os vizinhos completam a outra metade.
  b.box(size, 0.04, ROAD_HALF, PALETTE.road, ox, 0.02, oz - half + ROAD_HALF / 2, 0, { jitter: 0.01 })
  b.box(size, 0.04, ROAD_HALF, PALETTE.road, ox, 0.02, oz + half - ROAD_HALF / 2, 0, { jitter: 0.01 })
  b.box(ROAD_HALF, 0.04, size, PALETTE.road, ox - half + ROAD_HALF / 2, 0.021, oz, 0, { jitter: 0.01 })
  b.box(ROAD_HALF, 0.04, size, PALETTE.road, ox + half - ROAD_HALF / 2, 0.021, oz, 0, { jitter: 0.01 })
}

export function buildVillageChunk(plan: ChunkPlan, plots: Map<number, PlotState>): THREE.BufferGeometry | null {
  const b = new GeoBatch(plan.rng)
  const { ox, oz, size } = plan
  const half = size / 2
  roads(b, ox, oz, size)
  if (plan.center) {
    church(b, ox, oz)
    plaza(b, plan.rng, ox, oz, half)
    cemetery(b, plan.rng, ox, oz)
  }
  for (const plot of plan.plots) {
    const state = plots.get(plot.slot)
    if (state?.occupied) {
      house(b, plan.rng, plot, state.shop)
      if (plan.rng() < 0.65) plotGarden(b, plan.rng, plot, size)
      else backyard(b, plan.rng, plot)
    } else if (state?.locked) {
      constructionSite(b, plan.rng, plot)
    } else {
      // Lote livre: pomar ou campo.
      if (plan.rng() < 0.5) {
        for (let i = 0; i < 5; i++) tree(b, plan.rng, plot.x + range(plan.rng, -5, 5), plot.z + range(plan.rng, -4, 6) * -plot.facing, 0.9)
      } else {
        cropField(b, plan.rng, plot.x, plot.z - plot.facing * 4, 9, 12)
      }
    }
  }
  // Árvores nas esquinas.
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    if (plan.rng() < 0.55) tree(b, plan.rng, ox + sx * (half - ROAD_HALF - 1.4), oz + sz * (half - ROAD_HALF - 1.4) * 0.15, 0.8)
  }
  return b.build()
}

/** Campo aberto em volta da vila: lavouras, muros e bosques. */
export function buildCountryChunk(placeId: string, cx: number, cz: number, size: number, kind: ChunkKind): THREE.BufferGeometry | null {
  const rng = mulberry32(chunkSeed(placeId, cx, cz) ^ 0x9e3779b9)
  const b = new GeoBatch(rng)
  const ox = cx * size, oz = cz * size
  const half = size / 2
  if (kind === 'country') {
    const fields = 1 + Math.floor(rng() * 3)
    for (let i = 0; i < fields; i++) {
      const w = range(rng, 10, 18), d = range(rng, 10, 18)
      const fx = ox + range(rng, -half + w / 2 + 2, half - w / 2 - 2)
      const fz = oz + range(rng, -half + d / 2 + 2, half - d / 2 - 2)
      cropField(b, rng, fx, fz, w, d)
      fence(b, fx - w / 2 - 0.5, fz - d / 2 - 0.5, fx + w / 2 + 0.5, fz - d / 2 - 0.5)
      fence(b, fx - w / 2 - 0.5, fz + d / 2 + 0.5, fx + w / 2 + 0.5, fz + d / 2 + 0.5)
    }
  }
  const trees = kind === 'wild' ? 10 + Math.floor(rng() * 10) : 4 + Math.floor(rng() * 6)
  for (let i = 0; i < trees; i++) tree(b, rng, ox + range(rng, -half, half), oz + range(rng, -half, half), range(rng, 0.8, 1.3))
  if (rng() < 0.4) {
    for (let i = 0; i < 6; i++) b.add(ico, PALETTE.stone, mat(ox + range(rng, -half, half), 0.3, oz + range(rng, -half, half), 0, rng() * 3, 0, range(rng, 0.5, 1.2), range(rng, 0.3, 0.7), range(rng, 0.5, 1.2)))
  }
  return b.build()
}
