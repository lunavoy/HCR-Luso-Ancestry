// Personagens low-poly de época (referência: elenco em pose A), com rosto
// simples (olhos, sobrancelhas, nariz), barba/bigode, casaco com lapelas,
// colete, lenço ao pescoço, vestidos compridos de manga comprida, avental,
// tranças, touca e xaile cruzado.
//
// Cada tipo de figura é UMA geometria. As cores de pele, cabelo e roupa
// vêm por instância (atributos instanciados), assim como as peças
// opcionais (barba, avental, lenço, cabelo solto), que o vertex shader
// esconde quando a pessoa não as usa. A caminhada também é feita na GPU —
// milhares de pessoas custam um draw call por tipo.

import { poseVertex } from './pose'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { GeoBatch, mat, mulberry32, pick, type Rng } from './geometry'

export type FigureKind = 'man' | 'woman' | 'boy' | 'girl' | 'oldMan' | 'oldWoman'
export const FIGURE_KINDS: FigureKind[] = ['man', 'woman', 'boy', 'girl', 'oldMan', 'oldWoman']
export const FIGURE_LABELS: Record<FigureKind, string> = {
  man: 'Homem', woman: 'Mulher', boy: 'Criança (menino)', girl: 'Criança (menina)', oldMan: 'Idoso', oldWoman: 'Idosa',
}

// Partes de cor: 0 fixa, 1 pele, 2 cabelo, 3 cima (casaco/corpete),
// 4 baixo (calças/saia), 5 detalhe (camisa, lenço, avental), 6 colete/xaile.
const SKIN = 1, HAIR = 2, TOP = 3, BOTTOM = 4, ACCENT = 5, VEST = 6
const LEG = 1, ARM = 0.8

// Peças opcionais (iStyle por instância):
// x: 0 sem pelos · 1 bigode · 2 barba e bigode
// y: avental · z: lenço ao pescoço · w: penteado alternativo.
const G_MUSTACHE = 1, G_BEARD = 2, G_APRON = 3, G_SCARF = 5, G_NO_SCARF = 6, G_HAIR_ALT = 7, G_HAIR_MAIN = 8

const box = new THREE.BoxGeometry(1, 1, 1)
const cylinders = new Map<number, THREE.CylinderGeometry>()
const headHigh = new THREE.IcosahedronGeometry(1, 2)
const joint = new THREE.IcosahedronGeometry(1, 1)
const ball = new THREE.IcosahedronGeometry(1, 0)
const spike = new THREE.ConeGeometry(1, 1, 4)
const halfShell = new THREE.SphereGeometry(1, 8, 5, Math.PI, Math.PI)
const ruffle = new THREE.TorusGeometry(1, 0.13, 4, 12)

/** LOD: versão distante com menos lados, sem rosto nem tufos. */
let lite = false
const cyl = (sides: number) => {
  const n = lite ? 4 : sides
  if (!cylinders.has(n)) cylinders.set(n, new THREE.CylinderGeometry(1, 1, 1, n))
  return cylinders.get(n)!
}
const headGeo = () => lite ? ball : headHigh

/** Cilindro cônico: raio em cima/baixo, altura 1 (escalar em y). */
function taper(top: number, bottom: number, sides = 10) {
  return new THREE.CylinderGeometry(top, bottom, 1, lite ? 4 : sides)
}

interface Body {
  /** Escala geral (criança ≈ 0.6). */
  s: number
  /** Escala extra da cabeça (crianças têm cabeça proporcionalmente maior). */
  hs: number
  /** Inclinação do tronco (idosos). */
  stoop: number
}

function upper(body: Body, m: THREE.Matrix4) {
  // Inclina o tronco em torno do quadril.
  if (!body.stoop) return m
  const hip = 0.9 * body.s
  return new THREE.Matrix4().makeTranslation(0, hip, 0)
    .multiply(new THREE.Matrix4().makeRotationX(body.stoop))
    .multiply(new THREE.Matrix4().makeTranslation(0, -hip, 0)).multiply(m)
}

/** Raio e altura do centro da cabeça. */
function headFrame(body: Body) {
  const r = 0.13 * body.s * body.hs
  return { r, hy: 1.6 * body.s + r * 1.05 }
}

// ------------------------------------------------------------- Cabeça

function head(b: GeoBatch, body: Body) {
  const { s } = body
  const { r, hy } = headFrame(body)
  b.add(cyl(6), '#ffffff', upper(body, mat(0, 1.55 * s, 0, 0, 0, 0, 0.055 * s, 0.12 * s, 0.055 * s)), { part: SKIN, jitter: 0.04 })
  b.add(headGeo(), '#ffffff', upper(body, mat(0, hy, 0.005, 0, 0, 0, r, r * 1.18, r * 1.06)), { part: SKIN, jitter: 0.07 })
  // Orelhas.
  if (!lite) for (const side of [-1, 1]) {
    b.add(ball, '#ffffff', upper(body, mat(side * r * 0.98, hy - r * 0.05, -r * 0.05, 0, 0, 0, r * 0.16, r * 0.28, r * 0.2)), { part: SKIN, jitter: 0.05 })
  }
}

/** Olhos, sobrancelhas, nariz e boca. Crianças têm olhos maiores. */
function face(b: GeoBatch, body: Body, kid = false) {
  if (lite) return
  const { r, hy } = headFrame(body)
  const eye = kid ? 1.25 : 1
  for (const side of [-1, 1]) {
    const x = side * r * 0.36
    b.add(box, '#f3eee6', upper(body, mat(x, hy + r * 0.04, r * 1.01, 0, side * 0.3, 0, r * 0.26 * eye, r * 0.2 * eye, r * 0.14)), { jitter: 0.02 })
    b.add(box, '#2b2119', upper(body, mat(x, hy + r * 0.03, r * 1.07, 0, side * 0.3, 0, r * 0.14 * eye, r * 0.17 * eye, r * 0.08)), { jitter: 0.02 })
    b.add(box, '#ffffff', upper(body, mat(x, hy + r * 0.31, r * 1.015, 0, side * 0.3, side * -0.12, r * 0.34, r * 0.07, r * 0.08)), { part: HAIR, jitter: 0.04 })
  }
  b.add(box, '#ffffff', upper(body, mat(0, hy - r * 0.12, r * 1.07, -0.25, 0, 0, r * 0.14, r * 0.3, r * 0.18)), { part: SKIN, jitter: 0.12 })
  b.add(box, '#9c5a4c', upper(body, mat(0, hy - r * 0.45, r * 1.026, 0, 0, 0, r * 0.24, r * 0.045, r * 0.06)), { jitter: 0.02 })
}

/** Bigode (grupo 1) e barba cheia (grupo 2), na cor do cabelo. */
function facialHair(b: GeoBatch, body: Body) {
  const { r, hy } = headFrame(body)
  b.add(box, '#ffffff', upper(body, mat(0, hy - r * 0.3, r * 0.97, 0, 0, 0, r * 0.5, r * 0.1, r * 0.12)), { part: HAIR, jitter: 0.06, group: G_MUSTACHE })
  b.add(headGeo(), '#ffffff', upper(body, mat(0, hy - r * 0.55, r * 0.38, 0.25, 0, 0, r * 0.86, r * 0.66, r * 0.68)), { part: HAIR, jitter: 0.1, group: G_BEARD })
  for (const side of [-1, 1]) {
    b.add(box, '#ffffff', upper(body, mat(side * r * 0.86, hy - r * 0.2, r * 0.25, 0, 0, side * 0.1, r * 0.2, r * 0.7, r * 0.5)), { part: HAIR, jitter: 0.08, group: G_BEARD })
  }
}

type HairStyle = 'short' | 'messy' | 'bald' | 'bun' | 'braids' | 'bonnet'

function hair(b: GeoBatch, body: Body, style: HairStyle, options: { altLong?: boolean; altMessy?: boolean } = {}) {
  const { r, hy } = headFrame(body)
  const H = (m: THREE.Matrix4, extra: { group?: number; jitter?: number } = {}) =>
    b.add(lite ? ball : joint, '#ffffff', upper(body, m), { part: HAIR, jitter: extra.jitter ?? 0.1, group: extra.group })
  if (style === 'bald') {
    // Coroa de cabelo nas laterais e na nuca (padre, careca).
    H(mat(0, hy - r * 0.02, -r * 0.3, 0, 0, 0, r * 1.07, r * 0.72, r * 0.86))
    return
  }
  // Calota de cabelo + nuca.
  const cap = style === 'bun' || style === 'braids' || style === 'bonnet'
    ? mat(0, hy + r * 0.24, -r * 0.1, -0.18, 0, 0, r * 1.09, r * 0.96, r * 1.12)
    : mat(0, hy + r * 0.32, -r * 0.14, -0.25, 0, 0, r * 1.08, r * 0.88, r * 1.1)
  H(cap)
  H(mat(0, hy - r * 0.12, -r * 0.42, 0, 0, 0, r * 0.98, r * 0.9, r * 0.72))
  if (style === 'short' || style === 'messy') {
    // Tufos desgrenhados (sempre no «messy»; no «short», só em quem tem o penteado alternativo).
    if (!lite && (style === 'messy' || options.altMessy)) {
      const tufts: [number, number, number, number, number][] = [
        [0, 1.0, 0.55, -1.1, 0], [-0.45, 0.92, 0.45, -0.9, 0.5], [0.45, 0.92, 0.42, -0.9, -0.5],
        [-0.2, 1.02, 0.05, -0.4, 0.3], [0.3, 0.98, -0.2, 0.2, -0.3], [-0.7, 0.62, 0.3, -0.5, 1.0], [0.72, 0.6, 0.25, -0.5, -1.0],
      ]
      for (const [x, y, z, rx, rz] of tufts) {
        b.add(spike, '#ffffff', upper(body, mat(x * r, hy + y * r, z * r, rx, 0, rz, r * 0.32, r * 0.55, r * 0.26)),
          { part: HAIR, jitter: 0.14, group: style === 'messy' ? 0 : G_HAIR_ALT })
      }
    }
    return
  }
  if (style === 'bun') {
    H(mat(0, hy + r * 0.3, -r * 1.08, 0, 0.4, 0, r * 0.55, r * 0.55, r * 0.55), { group: options.altLong ? G_HAIR_MAIN : 0 })
    // Trança em coroa sobre a calota.
    b.add(cyl(8), '#ffffff', upper(body, mat(0, hy + r * 0.52, -r * 0.08, -0.42, 0, 0, r * 1.12, r * 0.16, r * 1.14)),
      { part: HAIR, jitter: 0.2, group: options.altLong ? G_HAIR_MAIN : 0 })
    if (options.altLong) {
      // Cabelo solto, comprido, pelas costas e ao lado do rosto.
      b.add(box, '#ffffff', upper(body, mat(0, hy - r * 1.25, -r * 0.62, 0.1, 0, 0, r * 1.9, r * 2.8, r * 0.5)), { part: HAIR, jitter: 0.12, group: G_HAIR_ALT })
      for (const side of [-1, 1]) {
        b.add(box, '#ffffff', upper(body, mat(side * r * 0.92, hy - r * 0.75, -r * 0.05, 0, 0, side * 0.08, r * 0.32, r * 1.9, r * 0.6)), { part: HAIR, jitter: 0.12, group: G_HAIR_ALT })
      }
    }
    return
  }
  if (style === 'braids') {
    for (const side of [-1, 1]) {
      const steps = lite ? 2 : 5
      for (let i = 0; i < steps; i++) {
        const t = i / (steps - 1)
        const x = side * r * (0.9 + 0.25 * t)
        const y = hy - r * (0.45 + 2.5 * t)
        const z = r * (0.05 + 0.85 * t)
        b.add(ball, '#ffffff', upper(body, mat(x, y, z, 0, t, 0, r * 0.24, r * 0.3, r * 0.24)), { part: HAIR, jitter: 0.12 })
      }
      if (!lite) for (const wing of [-1, 1]) {
        // Laço escuro no começo de cada trança.
        b.add(box, '#3b302a', upper(body, mat(side * r * 0.98 + wing * r * 0.16, hy - r * 1.05, r * 0.3, 0, 0, wing * 0.5, r * 0.3, r * 0.2, r * 0.1)), { jitter: 0.04 })
      }
    }
    return
  }
  // Touca branca com babado em volta do rosto e coque grisalho.
  H(mat(0, hy + r * 0.25, -r * 1.05, 0, 0.4, 0, r * 0.5, r * 0.5, r * 0.5))
  b.add(halfShell, '#ffffff', upper(body, mat(0, hy + r * 0.12, -r * 0.05, -0.2, 0, 0, r * 1.22, r * 1.18, r * 1.2)), { part: ACCENT, jitter: 0.06 })
  b.add(ruffle, '#ffffff', upper(body, mat(0, hy + r * 0.12, r * 0.02, -0.2, 0, 0, r * 1.18, r * 1.16, r * 1.0)), { part: ACCENT, jitter: 0.1 })
}

// ------------------------------------------------------------- Braços

/** Braços em pose A suave, manga comprida (com punho opcional) e mão. */
function arms(b: GeoBatch, sleevePart: number, cuff = false) {
  for (const side of [-1, 1]) {
    const arm = { swing: side * ARM, part: sleevePart }
    const forearm = { swing: side * 2, part: sleevePart }
    b.add(lite ? ball : joint, '#ffffff', mat(0, 0.02, 0, 0, 0, 0, 0.079, 0.083, 0.078), arm)
    b.add(taper(0.059, 0.078, 9), '#ffffff', mat(0, 0.17, 0, 0, 0, 0, 1, 0.32, 1), arm)
    b.add(lite ? ball : joint, '#ffffff', mat(0, 0, 0, 0, 0, 0, 0.061, 0.062, 0.061), forearm)
    b.add(taper(0.043, 0.061, 9), '#ffffff', mat(0, 0.14, 0, 0, 0, 0, 1, 0.28, 1), forearm)
    if (cuff) b.add(cyl(8), '#ffffff', mat(0, 0.26, 0, 0, 0, 0, 0.05, 0.05, 0.05), { ...forearm, part: ACCENT })
    b.add(lite ? ball : joint, '#ffffff', mat(0, 0.327, 0, 0, 0, 0, 0.046, 0.069, 0.041), { ...forearm, part: SKIN })
  }
}

function finishBody(b: GeoBatch, body: Body, hoe = false) {
  if (hoe) {
    b.add(cyl(8), '#926138', mat(0, 0.385, 0, 0, 0, 0, 0.021, 1.43, 0.021), { swing: 3 })
    b.add(box, '#484843', mat(0, 1.08, 0.111, 0.08, 0, 0, 0.21, 0.026, 0.25), { swing: 3 })
    b.add(cyl(8), '#55514a', mat(0, 1.08, 0, 0, 0, 0, 0.041, 0.065, 0.041), { swing: 3 })
  }
  const geometry = b.build()!
  const rig = geometry.getAttribute('aRig')
  for (let i = 0; i < rig.count; i++) rig.setZ(i, body.s)
  return geometry
}

// ------------------------------------------------------------- Pernas

function legs(b: GeoBatch, body: Body, kind: 'trousers' | 'breeches' | 'bloomers') {
  const { s } = body
  for (const side of [-1, 1]) {
    const swing = side * LEG
    const o = (part?: number, jitter?: number) => ({ part, swing, jitter })
    const x = side * 0.1 * s
    if (kind === 'trousers') {
      b.add(taper(0.092 * s, 0.081 * s), '#ffffff', mat(x, 0.68 * s, 0, 0, 0, 0, 1, 0.48 * s, 1), o(BOTTOM))
      b.add(taper(0.081 * s, 0.072 * s), '#ffffff', mat(x, 0.33 * s, 0, 0, 0, 0, 1, 0.30 * s, 1), o(BOTTOM))
      b.add(taper(0.074 * s, 0.078 * s), '#3f3128', mat(x, 0.13 * s, 0, 0, 0, 0, 1, 0.16 * s, 1), o(undefined, 0.1))
    } else if (kind === 'breeches') {
      // Calções até ao joelho, canela à mostra e botina.
      b.add(taper(0.1 * s, 0.09 * s), '#ffffff', mat(x, 0.68 * s, 0, 0, 0, 0, 1, 0.46 * s, 1), o(BOTTOM))
      b.add(taper(0.062 * s, 0.052 * s), '#ffffff', mat(x, 0.3 * s, 0, 0, 0, 0, 1, 0.36 * s, 1), o(SKIN, 0.05))
      b.add(taper(0.068 * s, 0.072 * s), '#3f3128', mat(x, 0.1 * s, 0, 0, 0, 0, 1, 0.14 * s, 1), o(undefined, 0.1))
    } else {
      // Ceroulas de linho por baixo do vestido curto (menina).
      b.add(taper(0.085 * s, 0.075 * s), '#ffffff', mat(x, 0.36 * s, 0, 0, 0, 0, 1, 0.36 * s, 1), o(ACCENT, 0.08))
      b.add(taper(0.06 * s, 0.07 * s), '#3f3128', mat(x, 0.11 * s, 0, 0, 0, 0, 1, 0.18 * s, 1), o(undefined, 0.1))
    }
    b.add(lite ? ball : joint, '#33281f', mat(x, 0.049 * s, 0.045 * s, 0, 0, 0, 0.079 * s, 0.055 * s, 0.14 * s), o(undefined, 0.08))
  }
}

// ------------------------------------------------------------- Roupa

/** Tronco de homem (camisa/casaco), com lapelas abertas sobre o colete. */
function jacket(b: GeoBatch, body: Body, options: { vest: boolean; scarf: boolean; long?: boolean; apron?: boolean }) {
  const { s } = body
  const U = (m: THREE.Matrix4) => upper(body, m)
  b.add(taper(0.2 * s, 0.235 * s, 12), '#ffffff', U(mat(0, 1.2 * s, 0, 0, 0, 0, 1, 0.62 * s, 0.74)), { part: TOP })
  b.add(taper(0.13 * s, 0.2 * s, 12), '#ffffff', U(mat(0, 1.53 * s, 0, 0, 0, 0, 1, 0.08 * s, 0.76)), { part: TOP })
  // Barra do casaco um pouco aberta.
  b.add(taper(0.235 * s, 0.25 * s, 12), '#ffffff', U(mat(0, 0.86 * s, 0, 0, 0, 0, 1, 0.1 * s, 0.74)), { part: TOP })
  if (options.vest) {
    b.add(box, '#ffffff', U(mat(0, 1.18 * s, 0.158 * s, -0.04, 0, 0, 0.17 * s, 0.5 * s, 0.04 * s)), { part: VEST, jitter: 0.05 })
    if (!lite) for (let i = 0; i < 4; i++) {
      b.add(box, '#2e241d', U(mat(0, (1.34 - i * 0.1) * s, 0.182 * s, 0, 0, 0, 0.025 * s, 0.025 * s, 0.02 * s)), { jitter: 0.02 })
    }
  } else {
    // Camisa clara à mostra.
    b.add(box, '#ffffff', U(mat(0, 1.3 * s, 0.155 * s, -0.06, 0, 0, 0.12 * s, 0.3 * s, 0.04 * s)), { part: ACCENT, jitter: 0.04 })
    if (!lite) for (let i = 0; i < 3; i++) {
      b.add(box, '#2e241d', U(mat(0.1 * s, (1.25 - i * 0.12) * s, 0.172 * s, 0, 0, 0, 0.028 * s, 0.028 * s, 0.02 * s)), { jitter: 0.02 })
    }
  }
  for (const side of [-1, 1]) {
    // Lapelas em V.
    b.add(box, '#ffffff', U(mat(side * 0.085 * s, 1.36 * s, 0.172 * s, -0.12, 0, side * 0.32, 0.075 * s, 0.3 * s, 0.025 * s)), { part: TOP, jitter: 0.1 })
  }
  // Colarinho / lenço ao pescoço.
  b.add(taper(0.085 * s, 0.12 * s, 12), '#ffffff', U(mat(0, 1.56 * s, 0.01, 0, 0, 0, 1, 0.07 * s, 0.9)), { part: ACCENT, jitter: 0.06 })
  if (options.scarf) {
    b.add(spike, '#ffffff', U(mat(0, 1.44 * s, 0.17 * s, Math.PI - 0.15, Math.PI / 4, 0, 0.07 * s, 0.16 * s, 0.03 * s)), { part: ACCENT, jitter: 0.08 })
  }
  if (options.long) {
    // Abas da sobrecasaca até ao joelho, abertas na frente.
    for (const side of [-1, 1]) {
      b.add(box, '#ffffff', mat(side * 0.13 * s, 0.66 * s, -0.01, 0, 0, side * 0.07, 0.16 * s, 0.56 * s, 0.34 * s), { part: TOP, jitter: 0.08 })
    }
    b.add(box, '#ffffff', mat(0, 0.66 * s, -0.12 * s, 0, 0, 0, 0.26 * s, 0.56 * s, 0.12 * s), { part: TOP, jitter: 0.08 })
  }
  if (options.apron) {
    // Avental de couro (ferreiro, lavrador) com alças — peça opcional.
    const leather = '#5a3a28'
    b.add(box, leather, U(mat(0, 0.86 * s, 0.205 * s, -0.04, 0, 0, 0.36 * s, 0.86 * s, 0.025 * s)), { jitter: 0.14, group: G_APRON })
    for (const side of [-1, 1]) {
      b.add(box, leather, U(mat(side * 0.11 * s, 1.42 * s, 0.13 * s, -0.5, 0, 0, 0.04 * s, 0.3 * s, 0.02 * s)), { jitter: 0.1, group: G_APRON })
    }
    b.add(cyl(8), '#3a2a1e', U(mat(0, 0.97 * s, 0, 0, 0, 0, 0.245 * s, 0.045 * s, 0.245 * s * 0.8)), { jitter: 0.04, group: G_APRON })
  }
}

/** Vestido comprido (corpete + saia pregueada), opcionalmente curto (menina). */
function dress(b: GeoBatch, body: Body, options: { short?: boolean; apron?: boolean; fichu?: boolean; shawl?: boolean }) {
  const { s } = body
  const U = (m: THREE.Matrix4) => upper(body, m)
  b.add(taper(0.185 * s, 0.16 * s, 12), '#ffffff', U(mat(0, 1.24 * s, 0, 0, 0, 0, 1, 0.52 * s, 0.74)), { part: TOP })
  b.add(taper(0.12 * s, 0.185 * s, 12), '#ffffff', U(mat(0, 1.53 * s, 0, 0, 0, 0, 1, 0.07 * s, 0.76)), { part: TOP })
  b.add(cyl(8), '#ffffff', mat(0, 0.98 * s, 0, 0, 0, 0, 0.172 * s, 0.05 * s, 0.172 * s * 0.78), { part: TOP, jitter: 0.1 })
  // Saia em sino com pregas (muitos lados + variação de tom por face).
  const top = 0.99, bottom = options.short ? 0.3 : 0.094
  const h = top - bottom
  b.add(taper(0.175 * s, (options.short ? 0.31 : 0.37) * s, 14), '#ffffff', mat(0, (bottom + h / 2) * s, 0, 0, 0, 0, 1, h * s, 0.86), { part: BOTTOM, jitter: 0.12 })
  if (!options.short) for (const side of [-1, 1]) {
    b.add(lite ? ball : joint, '#33281f', mat(side * 0.09 * s, 0.038 * s, 0.086 * s, 0, 0, 0, 0.072 * s, 0.042 * s, 0.132 * s), { swing: side * 1.25, jitter: 0.08 })
  }
  if (options.apron) {
    // Avental de linho com dois bolsos e cós — peça opcional.
    b.add(box, '#ffffff', mat(0, 0.6 * s, 0.25 * s, -0.17, 0, 0, 0.3 * s, 0.76 * s, 0.02 * s), { part: ACCENT, jitter: 0.06, group: G_APRON })
    b.add(cyl(8), '#ffffff', mat(0, 0.985 * s, 0, 0, 0, 0, 0.18 * s, 0.04 * s, 0.18 * s * 0.8), { part: ACCENT, jitter: 0.04, group: G_APRON })
    if (!lite) for (const side of [-1, 1]) {
      b.add(box, '#ffffff', mat(side * 0.075 * s, 0.68 * s, 0.276 * s, -0.17, 0, 0, 0.1 * s, 0.11 * s, 0.015 * s), { part: ACCENT, jitter: 0.2, group: G_APRON })
    }
  }
  if (options.fichu) {
    // Lenço (fichu) sobre os ombros com nó na frente — opcional; sem ele, gola branca.
    b.add(taper(0.13 * s, 0.25 * s, 12), '#ffffff', U(mat(0, 1.46 * s, -0.005, 0, 0, 0, 1, 0.15 * s, 0.8)), { part: VEST, jitter: 0.1, group: G_SCARF })
    b.add(spike, '#ffffff', U(mat(0, 1.33 * s, 0.155 * s, Math.PI - 0.2, Math.PI / 4, 0, 0.11 * s, 0.2 * s, 0.03 * s)), { part: VEST, jitter: 0.08, group: G_SCARF })
    b.add(taper(0.08 * s, 0.115 * s, 12), '#ffffff', U(mat(0, 1.56 * s, 0.005, 0, 0, 0, 1, 0.06 * s, 0.9)), { part: ACCENT, jitter: 0.04, group: G_NO_SCARF })
  }
  if (options.shawl) {
    // Xaile cruzado no peito (idosa).
    b.add(taper(0.14 * s, 0.29 * s, 12), '#ffffff', U(mat(0, 1.42 * s, -0.01, 0, 0, 0, 1, 0.24 * s, 0.82)), { part: VEST, jitter: 0.12 })
    for (const side of [-1, 1]) {
      b.add(box, '#ffffff', U(mat(side * 0.035 * s, 1.18 * s, 0.155 * s, -0.06, 0, side * 0.55, 0.1 * s, 0.4 * s, 0.03 * s)), { part: VEST, jitter: 0.1 })
    }
  }
}

// ------------------------------------------------------------- Montagem

export function buildFigure(kind: FigureKind, far = false): THREE.BufferGeometry {
  lite = far
  try { return buildFigureParts(kind) } finally { lite = false }
}

function buildFigureParts(kind: FigureKind): THREE.BufferGeometry {
  const b = new GeoBatch(mulberry32(kind.length * 7919 + kind.charCodeAt(0)), true)
  const child = kind === 'boy' || kind === 'girl'
  const old = kind === 'oldMan' || kind === 'oldWoman'
  const body: Body = { s: child ? 0.6 : old ? 0.96 : 1, hs: child ? 1.32 : 1, stoop: kind === 'oldMan' ? 0.07 : kind === 'oldWoman' ? 0.1 : 0 }
  switch (kind) {
    case 'man':
      legs(b, body, 'trousers'); jacket(b, body, { vest: true, scarf: true, apron: true }); arms(b, TOP)
      head(b, body); face(b, body); facialHair(b, body); hair(b, body, 'short', { altMessy: true }); break
    case 'boy':
      legs(b, body, 'breeches'); jacket(b, body, { vest: false, scarf: false }); arms(b, TOP)
      head(b, body); face(b, body, true); hair(b, body, 'messy'); break
    case 'oldMan':
      legs(b, body, 'trousers'); jacket(b, body, { vest: true, scarf: true, long: true }); arms(b, TOP)
      head(b, body); face(b, body); facialHair(b, body); hair(b, body, 'short'); break
    case 'woman':
      dress(b, body, { apron: true, fichu: true }); arms(b, TOP, true)
      head(b, body); face(b, body); hair(b, body, 'bun', { altLong: true }); break
    case 'girl':
      legs(b, body, 'bloomers'); dress(b, body, { short: true }); arms(b, TOP)
      head(b, body); face(b, body, true); hair(b, body, 'braids'); break
    case 'oldWoman':
      dress(b, body, { shawl: true }); arms(b, TOP)
      head(b, body); face(b, body); hair(b, body, 'bonnet'); break
  }
  return finishBody(b, body, !child)
}

// Paletas: lã e linho em tons terrosos, verde musgo, azul ardósia,
// carvão, mostarda e branco cru (como nas referências).
const SKINS = ['#f1d2bc', '#e8bf9f', '#d9a984', '#c58c66', '#9a6a4c', '#6e4733', '#f5dcc8']
const HAIRS = ['#3b2a20', '#55392a', '#2a211d', '#7a4a2c', '#a5683a', '#c89a5a', '#1f1b1a', '#8c5a34', '#d8b35e']
const GREYS = ['#d7d5d2', '#bfbcb8', '#e8e6e3', '#a9a6a2']
const COATS = ['#5c4434', '#4a3a2e', '#7a6048', '#3f4653', '#2f3e5c', '#55624a', '#a08466', '#6a5a46']
const TROUSERS = ['#2f3a35', '#4a4038', '#3a3e47', '#5c5146', '#2d3442', '#41483a', '#6b4a36']
const VESTS = ['#c08a32', '#4b3a2c', '#3a3633', '#6b5a3a', '#7b4a3a', '#55624a']
const DRESSES = ['#3d4b66', '#2f5a7a', '#505763', '#6b3a34', '#6b7444', '#7a8a5a', '#5b3e3a', '#36404d', '#6b5845']
const BODICES = ['#2d3340', '#3b3f46', '#4a3a33', '#2f4a5e', '#3e4a3c', '#5a4030']
const LINENS = ['#ece7dc', '#ddd5c4', '#d2c8b4', '#f1ede4']
const SHAWLS = ['#e4dccb', '#cfc4ae', '#3a3634', '#4a4d58', '#8a7d6a', '#5a4038']
const CHILD_COATS = ['#2f3e5c', '#3f4653', '#55624a', '#5c4434']
const CHILD_DRESSES = ['#7a8a5a', '#6b7444', '#2f5a7a', '#6b3a34', '#8a7a5a']

export interface FigureColors {
  skin: THREE.Color; hair: THREE.Color; top: THREE.Color; bottom: THREE.Color; accent: THREE.Color
  /** Colete, lenço ou xaile. */
  vest?: THREE.Color
  /** Peças opcionais: x pelos (0/1/2), y avental, z lenço, w penteado alternativo. */
  style?: THREE.Vector4
}

/** Cores e peças estáveis por pessoa (semente = hash do id). */
export function figureColors(kind: FigureKind, seed: number): FigureColors {
  const rng: Rng = mulberry32(seed)
  const c = (hex: string) => new THREE.Color(hex)
  const chance = (p: number) => rng() < p ? 1 : 0
  const skin = c(pick(rng, SKINS))
  switch (kind) {
    case 'man': {
      const beard = rng()
      return {
        skin, hair: c(pick(rng, HAIRS)), top: c(pick(rng, COATS)), bottom: c(pick(rng, TROUSERS)),
        accent: c(pick(rng, LINENS)), vest: c(pick(rng, VESTS)),
        style: new THREE.Vector4(beard < 0.3 ? 0 : beard < 0.6 ? 1 : 2, chance(0.15), 0, chance(0.5)),
      }
    }
    case 'oldMan':
      return {
        skin, hair: c(pick(rng, GREYS)), top: c(pick(rng, COATS)), bottom: c(pick(rng, TROUSERS)),
        accent: c(pick(rng, LINENS)), vest: c(pick(rng, VESTS)),
        style: new THREE.Vector4(rng() < 0.7 ? 2 : 1, 0, 0, 0),
      }
    case 'boy':
      return {
        skin, hair: c(pick(rng, HAIRS)), top: c(pick(rng, CHILD_COATS)), bottom: c(pick(rng, ['#6b4a36', '#5c5146', '#4a4038'])),
        accent: c(pick(rng, LINENS)), vest: c(pick(rng, VESTS)), style: new THREE.Vector4(),
      }
    case 'girl': {
      const dressColor = c(pick(rng, CHILD_DRESSES))
      return {
        skin, hair: c(pick(rng, HAIRS)), top: dressColor, bottom: dressColor.clone(),
        accent: c(pick(rng, LINENS)), vest: c(pick(rng, LINENS)), style: new THREE.Vector4(),
      }
    }
    case 'woman': {
      const skirt = c(pick(rng, DRESSES))
      const top = rng() < 0.6 ? skirt.clone() : c(pick(rng, BODICES))
      return {
        skin, hair: c(pick(rng, HAIRS)), top, bottom: skirt, accent: c(pick(rng, LINENS)), vest: c(pick(rng, SHAWLS)),
        style: new THREE.Vector4(0, chance(0.6), chance(0.7), chance(0.3)),
      }
    }
    case 'oldWoman': {
      const dressColor = c(pick(rng, ['#3e4a46', '#36404d', '#3d3a3a', '#4a4038']))
      return {
        skin, hair: c(pick(rng, GREYS)), top: dressColor, bottom: dressColor.clone(),
        accent: c(pick(rng, LINENS)), vest: c(pick(rng, ['#8a7d6a', '#9a8e7a', '#5a5048', '#3a3634'])),
        style: new THREE.Vector4(),
      }
    }
  }
}

/**
 * Material único para todos os personagens: Lambert com sombreamento
 * plano, cor por parte vinda da instância, peças opcionais escondidas por
 * instância e balanço de pernas/braços calculado na GPU a partir de
 * iAnim = (fase, amplitude, frequência, modo).
 */
export function createFigureMaterial(): { material: THREE.MeshLambertMaterial; time: { value: number } } {
  const time = { value: 0 }
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })
  material.onBeforeCompile = shader => {
    shader.uniforms.uTime = time
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec4 aRig;
attribute vec3 iSkin;
attribute vec3 iHair;
attribute vec3 iTop;
attribute vec3 iBottom;
attribute vec3 iAccent;
attribute vec4 iVest;
attribute vec4 iAnim;
uniform float uTime;`)
      .replace('#include <begin_vertex>', `${poseVertex}
float aVar = aRig.w;
if ( aVar > 0.5 ) {
  // Estilo empacotado em iVest.w = pelos + 3·avental + 6·lenço + 12·penteado.
  float packed = floor( iVest.w + 0.5 );
  vec4 iStyle = vec4( mod( packed, 3.0 ), mod( floor( packed / 3.0 ), 2.0 ), mod( floor( packed / 6.0 ), 2.0 ), floor( packed / 12.0 ) );
  bool show = true;
  if ( aVar < 1.5 ) show = iStyle.x > 0.5;
  else if ( aVar < 2.5 ) show = iStyle.x > 1.5;
  else if ( aVar < 3.5 ) show = iStyle.y > 0.5;
  else if ( aVar < 4.5 ) show = iStyle.y < 0.5;
  else if ( aVar < 5.5 ) show = iStyle.z > 0.5;
  else if ( aVar < 6.5 ) show = iStyle.z < 0.5;
  else if ( aVar < 7.5 ) show = iStyle.w > 0.5;
  else show = iStyle.w < 0.5;
  // Peça não usada: o triângulo colapsa num ponto dentro do corpo.
  if ( !show ) transformed = vec3( 0.0, 1.1, 0.0 );
}`)
      .replace('#include <color_vertex>', `#include <color_vertex>
int rigPart = int( aRig.x + 0.5 );
if ( rigPart == 1 ) vColor.rgb *= iSkin;
else if ( rigPart == 2 ) vColor.rgb *= iHair;
else if ( rigPart == 3 ) vColor.rgb *= iTop;
else if ( rigPart == 4 ) vColor.rgb *= iBottom;
else if ( rigPart == 5 ) vColor.rgb *= iAccent;
else if ( rigPart == 6 ) vColor.rgb *= iVest.rgb;`)
  }
  material.customProgramCacheKey = () => 'luso-village-figure-v3'
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
  depth.onBeforeCompile = material.onBeforeCompile
  material.userData.poseDepth = depth
  material.addEventListener('dispose', () => depth.dispose())
  return { material, time }
}

type FigureAttr = 'iSkin' | 'iHair' | 'iTop' | 'iBottom' | 'iAccent' | 'iVest' | 'iAnim'

/** InstancedMesh de um tipo de figura com os atributos por instância. */
export class FigureBatch {
  mesh: THREE.InstancedMesh
  readonly attrs: Record<FigureAttr, THREE.InstancedBufferAttribute>
  capacity: number

  readonly kind: FigureKind
  readonly geometry: THREE.BufferGeometry

  constructor(kind: FigureKind, geometry: THREE.BufferGeometry, material: THREE.Material, capacity = 64) {
    this.kind = kind
    this.geometry = geometry
    this.capacity = capacity
    this.attrs = this.makeAttrs(capacity)
    this.mesh = this.makeMesh(material)
  }

  private makeAttrs(capacity: number): Record<FigureAttr, THREE.InstancedBufferAttribute> {
    const vec3 = () => new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3)
    return {
      iSkin: vec3(), iHair: vec3(), iTop: vec3(), iBottom: vec3(), iAccent: vec3(),
      // Cor do colete/xaile + estilo empacotado (o WebGL só garante 16 atributos).
      iVest: new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4).fill(1), 4),
      iAnim: new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4),
    }
  }

  private makeMesh(material: THREE.Material) {
    const geometry = this.geometry.clone()
    for (const [name, attr] of Object.entries(this.attrs)) {
      attr.setUsage(name === 'iAnim' ? THREE.DynamicDrawUsage : THREE.StaticDrawUsage)
      geometry.setAttribute(name, attr)
    }
    const mesh = new THREE.InstancedMesh(geometry, material, this.capacity)
    mesh.customDepthMaterial = material.userData.poseDepth
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    mesh.count = 0
    mesh.frustumCulled = false
    mesh.castShadow = true
    mesh.receiveShadow = true
    return mesh
  }

  /** Garante espaço para n instâncias; recria o mesh se precisar crescer. */
  ensure(n: number, material: THREE.Material): THREE.InstancedMesh | null {
    if (n <= this.capacity) return null
    let capacity = this.capacity
    while (capacity < n) capacity *= 2
    const old = this.mesh
    this.capacity = capacity
    Object.assign(this.attrs, this.makeAttrs(capacity))
    this.mesh = this.makeMesh(material)
    old.geometry.dispose()
    old.dispose()
    return old
  }

  setColors(index: number, colors: FigureColors) {
    this.attrs.iSkin.setXYZ(index, colors.skin.r, colors.skin.g, colors.skin.b)
    this.attrs.iHair.setXYZ(index, colors.hair.r, colors.hair.g, colors.hair.b)
    this.attrs.iTop.setXYZ(index, colors.top.r, colors.top.g, colors.top.b)
    this.attrs.iBottom.setXYZ(index, colors.bottom.r, colors.bottom.g, colors.bottom.b)
    this.attrs.iAccent.setXYZ(index, colors.accent.r, colors.accent.g, colors.accent.b)
    const vest = colors.vest ?? colors.top
    const style = colors.style
    const packed = style ? Math.round(style.x) + 3 * Math.round(style.y) + 6 * Math.round(style.z) + 12 * Math.round(style.w) : 0
    this.attrs.iVest.setXYZW(index, vest.r, vest.g, vest.b, packed)
  }

  markColorsDirty() {
    for (const name of ['iSkin', 'iHair', 'iTop', 'iBottom', 'iAccent', 'iVest'] as const) this.attrs[name].needsUpdate = true
  }
}

// ------------------------------------------------------------------ Cenas
// Figuras só das cenas de batismo, casamento e óbito (ceremony.ts): usam o
// mesmo material e as mesmas partes de cor.

/** Padre: batina comprida, estola branca sobre o peito, cabelo em coroa. */
export function buildPriest(): THREE.BufferGeometry {
  const b = new GeoBatch(mulberry32(7741), true)
  const body: Body = { s: 1, hs: 1, stoop: 0 }
  dress(b, body, {})
  arms(b, TOP, true)
  head(b, body); face(b, body); hair(b, body, 'bald')
  for (const side of [-1, 1]) {
    b.add(box, '#ffffff', mat(side * 0.075, 1.02, 0.2, -0.12, 0, 0, 0.06, 0.9, 0.02), { part: ACCENT, jitter: 0.03 })
  }
  b.add(box, '#ffffff', mat(0, 1.56, 0.12, 0, 0, 0, 0.12, 0.05, 0.03), { part: ACCENT, jitter: 0.03 })
  return finishBody(b, body)
}

/** Bebê enfaixado na manta de batismo, deitado ao longo do eixo x. */
export function buildBaby(): THREE.BufferGeometry {
  const b = new GeoBatch(mulberry32(4421), true)
  b.add(headHigh, '#ffffff', mat(-0.02, 0, 0, 0, 0, 0, 0.2, 0.1, 0.11), { part: ACCENT, jitter: 0.05 })
  b.add(headHigh, '#ffffff', mat(0.13, 0.03, 0, 0, 0, 0, 0.13, 0.09, 0.1), { part: ACCENT, jitter: 0.05 })
  b.add(headHigh, '#ffffff', mat(0.2, 0.05, 0.048, 0, 0, 0, 0.065, 0.065, 0.065), { part: SKIN, jitter: 0.05 })
  b.add(headHigh, '#ffffff', mat(0.22, 0.091, 0.037, 0, 0, 0, 0.06, 0.04, 0.065), { part: HAIR, jitter: 0.05 })
  for (const side of [-1, 1]) {
    b.add(ball, '#392921', mat(0.204 + side * 0.022, 0.057, 0.109, 0, 0, 0, 0.007, 0.005, 0.005))
    b.add(headHigh, '#ffffff', mat(0.094, 0.055 + side * 0.039, 0.088, 0, 0, 0, 0.026, 0.022, 0.021), { part: SKIN })
  }
  return b.build()!
}

/** Cores fixas do padre (batina preta, estola branca). */
export function priestColors(seed: number): FigureColors {
  const base = figureColors('oldMan', seed)
  return {
    ...base, top: new THREE.Color('#1f1d22'), bottom: new THREE.Color('#18171b'), accent: new THREE.Color('#efe9dc'),
    vest: new THREE.Color('#1f1d22'), style: new THREE.Vector4(),
  }
}


/** Criança sentada, com o assento na origem e os joelhos dobrados. */
export function buildToddler(): THREE.BufferGeometry {
  const b = new GeoBatch(mulberry32(8057), true)
  const body = { s: 0.39, hs: 2, stoop: 0 }
  const cap = new GeoBatch(mulberry32(908), true)
  head(cap, body)
  face(cap, body, true)
  hair(cap, body, 'short')
  const top = cap.build()!.translate(0, -0.35, 0)
  b.add(taper(0.083, 0.109, 12), '#ffffff', mat(0, 0.14, 0, 0, 0, 0, 1, 0.26, 0.84), { part: TOP })
  b.add(joint, '#ffffff', mat(0, 0.037, 0, 0, 0, 0, 0.11, 0.067, 0.09), { part: BOTTOM })
  for (const side of [-1, 1]) {
    const x = side * 0.062
    b.add(joint, '#ffffff', mat(x, 0.04, 0.084, 0, 0, 0, 0.051, 0.054, 0.115), { part: BOTTOM })
    b.add(joint, '#ffffff', mat(x, -0.038, 0.158, 0, 0, 0, 0.037, 0.102, 0.039), { part: ACCENT })
    b.add(joint, '#493629', mat(x, -0.129, 0.18, 0, 0, 0, 0.041, 0.034, 0.063))
    b.add(joint, '#ffffff', mat(side*0.092, 0.166, 0.044, -0.54, 0, 0, 0.041, 0.111, 0.043), { part: TOP })
    b.add(joint, '#ffffff', mat(side*0.078, 0.087, 0.105, 0, 0, 0, 0.033, 0.035, 0.036), { part: SKIN })
  }
  return mergeGeometries([b.build()!, top])
}
