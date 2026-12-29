import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { FIGURE_KINDS, FIGURE_LABELS, FigureBatch, buildFigure, createFigureMaterial, figureColors, type FigureKind } from './characters'

export interface LineupFigure { kind: FigureKind; label: string; seed?: number }
const DEFAULT_FIGURES: LineupFigure[] = FIGURE_KINDS.map((kind, index) => ({ kind, label: FIGURE_LABELS[kind], seed: 1234 + index * 977 }))

/** Vitrine de modelos lado a lado, girando devagar (por omissão, os seis tipos). */
export function CharacterLineup({ figures = DEFAULT_FIGURES, label }: { figures?: LineupFigure[]; label?: string } = {}) {
  const ref = useRef<HTMLDivElement>(null)
  const key = figures.map(f => `${f.kind}:${f.seed ?? 0}`).join('|')

  useEffect(() => {
    const host = ref.current
    if (!host) return
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.toneMapping = THREE.NeutralToneMapping
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.shadowMap.enabled = true
    host.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 50)
    camera.position.set(0, 1.25, 6.4)
    camera.lookAt(0, 0.92, 0)
    scene.add(new THREE.HemisphereLight('#ffffff', '#cfc6b8', 1.6))
    const sun = new THREE.DirectionalLight('#fff7ec', 1.6)
    sun.position.set(3, 6, 5)
    sun.castShadow = true
    sun.shadow.mapSize.set(1024, 1024)
    scene.add(sun)
    const floor = new THREE.Mesh(new THREE.CircleGeometry(6, 48), new THREE.ShadowMaterial({ opacity: 0.12 }))
    floor.rotation.x = -Math.PI / 2
    floor.receiveShadow = true
    scene.add(floor)

    const { material, time } = createFigureMaterial()
    const batches = figures.map(({ kind, seed }, index) => {
      const batch = new FigureBatch(kind, buildFigure(kind), material, 1)
      batch.setColors(0, figureColors(kind, seed ?? 1234 + index * 977))
      batch.markColorsDirty()
      batch.attrs.iAnim.setXYZW(0, index, 0, 0, 0)
      batch.mesh.count = 1
      scene.add(batch.mesh)
      return batch
    })
    const matrix = new THREE.Matrix4()
    const quat = new THREE.Quaternion()
    const pos = new THREE.Vector3()
    const one = new THREE.Vector3(1, 1, 1)
    const up = new THREE.Vector3(0, 1, 0)

    const resize = () => {
      const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight)
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    resize()

    let raf = 0
    const start = performance.now()
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const t = (performance.now() - start) / 1000
      time.value = t
      // Espaçamento = largura visível / quantidade, para alinhar com os rótulos.
      const visibleWidth = 2 * camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect
      const spacing = visibleWidth * 0.94 / batches.length
      batches.forEach((batch, index) => {
        pos.set((index - (batches.length - 1) / 2) * spacing, 0, 0)
        quat.setFromAxisAngle(up, Math.sin(t * 0.6 + index * 0.4) * 0.55)
        matrix.compose(pos, quat, one)
        batch.mesh.setMatrixAt(0, matrix)
        batch.mesh.instanceMatrix.needsUpdate = true
      })
      renderer.render(scene, camera)
    }
    loop()
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      for (const batch of batches) { batch.mesh.geometry.dispose(); batch.geometry.dispose() }
      material.dispose()
      floor.geometry.dispose()
      ;(floor.material as THREE.Material).dispose()
      renderer.dispose()
      renderer.domElement.remove()
    }
    // `key` resume `figures`; recriar a cena só quando os modelos mudam.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return (
    <div className="village-lineup" role="img" aria-label={label ?? figures.map(f => f.label).join(', ')}>
      <div className="village-lineup-stage" ref={ref} />
      <ol className="village-lineup-labels" style={{ gridTemplateColumns: `repeat(${figures.length}, 1fr)` }}>
        {figures.map((figure, index) => <li key={`${figure.kind}-${index}`}>{figure.label}</li>)}
      </ol>
    </div>
  )
}
