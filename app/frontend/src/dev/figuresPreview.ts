// Prévia local dos bonecos da vila (só desenvolvimento: figures-preview.html).
// ?far=1 mostra a versão distante (LOD); ?row=N escolhe uma fileira; ?spin=1 gira.
import * as THREE from 'three'
import { buildFigure, buildPriest, createFigureMaterial, FIGURE_KINDS, FigureBatch, figureColors, priestColors, type FigureKind } from '../village/characters'

const params = new URLSearchParams(location.search)
const far = params.get('far') === '1'
const host = document.getElementById('stage')!
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2))
renderer.toneMapping = THREE.NeutralToneMapping
renderer.outputColorSpace = THREE.SRGBColorSpace
renderer.shadowMap.enabled = true
host.appendChild(renderer.domElement)
const scene = new THREE.Scene()
scene.background = new THREE.Color('#ead8c4')
const camera = new THREE.PerspectiveCamera(22, 1, 0.1, 80)
scene.add(new THREE.HemisphereLight('#ffffff', '#cfc6b8', 1.7))
const sun = new THREE.DirectionalLight('#fff7ec', 1.7)
sun.position.set(3, 6, 6)
sun.castShadow = true
scene.add(sun)
const { material } = createFigureMaterial()

type Spec = { kind: FigureKind | 'priest'; seed: number }
const rows: Spec[][] = [
  FIGURE_KINDS.map((kind, i) => ({ kind, seed: 1234 + i * 977 })),
  [...[11, 22, 33, 44, 55].map(seed => ({ kind: 'man' as const, seed })), { kind: 'priest', seed: 1 }],
  [11, 22, 33, 44, 55, 66].map(seed => ({ kind: 'woman' as const, seed })),
]
const pick = params.get('row')
const shown = pick ? [rows[Number(pick)]] : rows
const spin = params.get('spin') === '1'
const batches: { batch: FigureBatch; x: number; z: number }[] = []
shown.forEach((row, r) => row.forEach((spec, i) => {
  const geo = spec.kind === 'priest' ? buildPriest() : buildFigure(spec.kind, far)
  const batch = new FigureBatch(spec.kind === 'priest' ? 'oldMan' : spec.kind, geo, material, 1)
  batch.setColors(0, spec.kind === 'priest' ? priestColors(spec.seed) : figureColors(spec.kind, spec.seed))
  batch.markColorsDirty()
  batch.mesh.count = 1
  scene.add(batch.mesh)
  batches.push({ batch, x: (i - (row.length - 1) / 2) * 1.1, z: -r * 2.2 })
}))
const resize = () => {
  renderer.setSize(innerWidth, innerHeight)
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
}
addEventListener('resize', resize)
resize()
const zoom = Number(params.get('zoom') ?? 1)
if (params.has('d')) {
  // Close: ?x=&y=&d= (centro x, altura do olhar, distância).
  const x = Number(params.get('x') ?? 0), y = Number(params.get('y') ?? 1.5)
  camera.position.set(x, y + 0.1, Number(params.get('d')))
  camera.lookAt(x, y, 0)
} else {
  camera.position.set(0, 1.4 + shown.length * 0.8, (9 + shown.length * 2.5) / zoom)
  camera.lookAt(0, 1 - (shown.length - 1) * 0.4, -(shown.length - 1) * 1.1)
}
const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1)
const loop = (t: number) => {
  requestAnimationFrame(loop)
  for (const { batch, x, z } of batches) {
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), spin ? t / 1500 : Number(params.get('yaw') ?? 0))
    batch.mesh.setMatrixAt(0, m.compose(p.set(x, 0, z), q, one))
    batch.mesh.instanceMatrix.needsUpdate = true
  }
  renderer.render(scene, camera)
}
requestAnimationFrame(loop)
