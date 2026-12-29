// Motor da Vila 3D (three.js puro, sem framework de cena).
//
// Desempenho:
// - Chunks: só os chunks que caem na área vista pela câmera são pedidos ao
//   servidor e construídos; os que saem da vista (com margem de 1 chunk)
//   são descartados — geometria e moradores. A construção entra numa fila
//   com orçamento de tempo por frame para não travar a navegação.
// - Cenário: cada chunk é UMA geometria fundida (um draw call).
// - Personagens: um InstancedMesh por tipo de figura (6 draw calls no total),
//   com caminhada animada no vertex shader.

import * as THREE from 'three'
import { MapControls } from 'three/examples/jsm/controls/MapControls.js'
import { buildCountryChunk, buildVillageChunk, PALETTE, type ChunkKind, type PlotState } from './buildings'
import { createFigureMaterial, FIGURE_KINDS, FigureBatch, buildFigure, buildBaby, buildToddler, buildPriest, priestColors, figureColors, type FigureColors, type FigureKind } from './characters'
import { Ceremony } from './ceremony'
import { hashString, mulberry32, range, type Rng } from './geometry'
import { CENTER, chunkKey, chunkRing, planChunk, routeBetween, type ChunkPlan, type HousePlot, type Spot } from './layout'
import type { InteractionKey, ParishEvent, VillageChunk, VillageManifest, VillagePerson, VillageSource } from './types'

type Activity = 'home' | 'walk' | 'work' | 'market' | 'talk' | 'mass'

interface Agent {
  person: VillagePerson
  chunk: string
  plot: HousePlot | null
  homeSpot: Spot
  at: Spot
  pos: THREE.Vector3
  heading: number
  path: THREE.Vector2[]
  activity: Activity
  timer: number
  gait: number
  stride: number
  carrier?: Agent
  carried: number
  phase: number
  rng: Rng
  kind: FigureKind | null
  batchIndex: number
  batch: FigureBatch | null
  colors: Partial<Record<FigureKind, FigureColors>>
  partner: Agent | null
  talking: boolean
  lastMassCycle: number
}

interface LoadedChunk {
  key: string
  cx: number
  cz: number
  status: 'loading' | 'queued' | 'ready' | 'cancelled'
  mesh: THREE.Mesh | null
  agents: Agent[]
  plan: ChunkPlan | null
  data: VillageChunk | null
  boxes: PickBox[]
}

export interface EngineStats {
  fps: number
  chunks: number
  loading: number
  residents: number
  visible: number
  drawCalls: number
  triangles: number
  period: string
  sunday: boolean
}

/** O que pode ser clicado na vila. */
export type VillageTarget =
  | { type: 'person'; person: VillagePerson }
  | { type: 'house'; houseId: string; locked: boolean }
  | { type: 'church' }
  | { type: 'cemetery' }

export interface VillageFilter {
  ages: { child: boolean; adult: boolean; elder: boolean }
  sex: 'all' | 'F' | 'M'
  verifiedOnly: boolean
  /** Só moradores revelados pelo trabalho do usuário. */
  helpedOnly?: boolean
}

interface PickBox { box: THREE.Box3; target: Exclude<VillageTarget, { type: 'person' }>; label: string; key: string }

export interface EngineEvents {
  onSelect(target: VillageTarget | null): void
  onStats(stats: EngineStats): void
  onChunkError?(message: string): void
  /** A cena do evento chegou ao fim (fica parada até fechar ou rever). */
  onCeremonyEnd?: () => void
}

const CYCLE_SECONDS = 120
/** Quem mora além desta distância da igreja não atravessa a vila para a missa. */
const MASS_RADIUS = 110
const MAX_VIEW = 230
const BUILD_BUDGET_MS = 7
/** Além desta distância da câmera o morador usa o modelo simplificado. */
const LOD_DISTANCE = 75
const HEAD_HEIGHT: Record<FigureKind, number> = { man: 1.95, woman: 1.85, boy: 1.3, girl: 1.3, oldMan: 1.85, oldWoman: 1.75 }

export class VillageEngine {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera: THREE.PerspectiveCamera
  private controls: MapControls
  private sun: THREE.DirectionalLight
  private chunkMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })
  private figureMaterial: THREE.MeshLambertMaterial
  private figureTime: { value: number }
  /** Chave `${tipo}|${lod}` — lod 0 perto (detalhado, com sombra), 1 longe. */
  private batches = new Map<string, FigureBatch>()
  private bubbles: THREE.InstancedMesh
  private ring: THREE.Group
  private raf = 0
  private clock = new THREE.Clock()
  private elapsed = 0
  private simClock = 0
  private resizeObserver: ResizeObserver

  private source: VillageSource | null = null
  private manifest: VillageManifest | null = null
  private villageChunks = new Set<string>()
  private villageRing = 0
  private loaded = new Map<string, LoadedChunk>()
  private buildQueue: LoadedChunk[] = []
  private agents = new Map<string, Agent>()
  private visible: Agent[] = []
  private dirty = true
  private generation = 0
  private chunkTimer = 0
  private year = 1900
  private tiers = new Set<InteractionKey>(['home'])
  private selectedId: string | null = null
  private selectedBox: string | null = null
  private highlight: THREE.LineSegments
  private filter: VillageFilter = { ages: { child: true, adult: true, elder: true }, sex: 'all', verifiedOnly: false }
  private staged = new Set<string>()
  private centerPlan: ChunkPlan | null = null
  private labelEl: HTMLElement | null = null
  private hoverEl: HTMLElement | null = null
  private pointerDown: { x: number; y: number } | null = null
  private hoverAt = 0
  private focusTween: { from: THREE.Vector3; to: THREE.Vector3; t: number } | null = null
  private frames = 0
  private statsTimer = 0
  private disposed = false
  /** Cena do evento na porta da igreja (batismo, casamento ou óbito). */
  private ceremony: Ceremony | null = null
  private ceremonyStart = 0
  private ceremonyEnded = false
  private ceremonyLabels: HTMLElement

  private tmpMatrix = new THREE.Matrix4()
  private tmpQuat = new THREE.Quaternion()
  private tmpVec = new THREE.Vector3()
  private tmpScale = new THREE.Vector3(1, 1, 1)
  private up = new THREE.Vector3(0, 1, 0)
  private raycaster = new THREE.Raycaster()
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)

  private container: HTMLElement
  private events: EngineEvents

  constructor(container: HTMLElement, events: EngineEvents) {
    this.container = container
    this.events = events
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.toneMapping = THREE.NeutralToneMapping
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.domElement.className = 'village-canvas'
    container.appendChild(this.renderer.domElement)

    const background = new THREE.Color('#eceeef')
    this.scene.background = background
    this.scene.fog = new THREE.Fog(background, 170, 360)

    this.camera = new THREE.PerspectiveCamera(36, 1, 1, 900)
    this.camera.position.set(58, 66, 84)
    this.controls = new MapControls(this.camera, this.renderer.domElement)
    this.controls.target.set(0, 0, 8)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.screenSpacePanning = false
    this.controls.minDistance = 12
    this.controls.maxDistance = 260
    this.controls.minPolarAngle = 0.35
    this.controls.maxPolarAngle = 1.12
    this.controls.addEventListener('change', () => this.clampTarget())

    this.scene.add(new THREE.HemisphereLight('#ffffff', '#c3c8d0', 1.5))
    this.sun = new THREE.DirectionalLight('#fffaf2', 1.65)
    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(2048, 2048)
    const sc = this.sun.shadow.camera
    sc.left = -70; sc.right = 70; sc.top = 70; sc.bottom = -70; sc.near = 10; sc.far = 260
    this.sun.shadow.bias = -0.0004
    this.sun.shadow.normalBias = 0.03
    this.scene.add(this.sun, this.sun.target)

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(5000, 5000), new THREE.MeshLambertMaterial({ color: PALETTE.ground }))
    ground.rotation.x = -Math.PI / 2
    ground.receiveShadow = true
    this.scene.add(ground)

    const figure = createFigureMaterial()
    this.figureMaterial = figure.material
    this.figureTime = figure.time
    for (const kind of FIGURE_KINDS) {
      for (const lod of [0, 1]) {
        const batch = new FigureBatch(kind, buildFigure(kind, lod === 1), this.figureMaterial, 64)
        batch.mesh.castShadow = lod === 0
        this.batches.set(`${kind}|${lod}`, batch)
        this.scene.add(batch.mesh)
      }
    }

    for (const model of ['baby', 'toddler', 'priest'] as const) {
      const batch = new FigureBatch(model === 'priest' ? 'man' : 'boy', model === 'baby' ? buildBaby() : model === 'toddler' ? buildToddler() : buildPriest(), this.figureMaterial, 16)
      this.batches.set(model, batch)
      this.scene.add(batch.mesh)
    }
    this.bubbles = this.createBubbles()
    this.scene.add(this.bubbles)
    this.ring = this.createRing()
    this.scene.add(this.ring)
    this.highlight = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: '#C8922E', transparent: true, opacity: 0.95, depthTest: false }))
    this.highlight.renderOrder = 3
    this.highlight.visible = false
    this.scene.add(this.highlight)

    this.ceremonyLabels = document.createElement('div')
    this.ceremonyLabels.className = 'ceremony-labels'
    container.appendChild(this.ceremonyLabels)

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)
    this.resize()
    const canvas = this.renderer.domElement
    canvas.addEventListener('pointerdown', this.onPointerDown)
    canvas.addEventListener('pointerup', this.onPointerUp)
    canvas.addEventListener('pointermove', this.onPointerMove)
    canvas.addEventListener('pointerleave', this.onPointerLeave)
    this.loop()
  }

  // ------------------------------------------------------------ API pública

  setOverlay(label: HTMLElement | null, hover: HTMLElement | null) {
    this.labelEl = label
    this.hoverEl = hover
  }

  setVillage(source: VillageSource, manifest: VillageManifest) {
    this.clearChunks()
    this.generation++
    this.source = source
    this.manifest = manifest
    this.villageChunks = new Set(manifest.chunks.map(c => chunkKey(c.cx, c.cz)))
    this.villageRing = Math.max(1, ...manifest.chunks.map(c => chunkRing(c.cx, c.cz)))
    this.centerPlan = planChunk(manifest.place.id, 0, 0, manifest.chunk_size, manifest.slots_center, manifest.slots_per_chunk)
    this.selectedId = null
    this.controls.target.set(0, 0, 8)
    this.camera.position.set(58, 66, 84)
    this.chunkTimer = 0
  }

  setYear(year: number) {
    if (year === this.year) return
    const previous = this.householdYear(this.year)
    this.year = year
    if (this.householdYear(year) !== previous) {
      this.generation++
      this.clearChunks()
      this.chunkTimer = 0
    }
    this.dirty = true
  }

  private householdYear(year: number) {
    const changes = this.manifest?.household_change_years
    if (!changes?.length) return undefined
    return changes.findLast(change => change <= year) ?? Math.max(1, changes[0] - 1)
  }

  setTiers(keys: InteractionKey[]) {
    this.tiers = new Set(keys)
  }

  setShadows(enabled: boolean) {
    this.renderer.shadowMap.enabled = enabled
    this.sun.castShadow = enabled
    this.scene.traverse(object => {
      if ((object as THREE.Mesh).isMesh) {
        const material = (object as THREE.Mesh).material as THREE.Material | THREE.Material[]
        for (const m of Array.isArray(material) ? material : [material]) m.needsUpdate = true
      }
    })
  }

  select(personId: string | null, focus = false) {
    this.selectedId = personId
    this.selectedBox = null
    const agent = personId ? this.agents.get(personId) : undefined
    this.events.onSelect(agent ? { type: 'person', person: agent.person } : null)
    if (agent && focus) this.focusOn(agent.pos)
  }

  private selectBox(pick: PickBox | null) {
    this.selectedId = null
    this.selectedBox = pick?.key ?? null
    this.events.onSelect(pick?.target ?? null)
  }

  /** Igreja ou cemitério a partir da interface (centra a câmera). */
  selectLandmark(type: 'church' | 'cemetery') {
    const center = this.loaded.get(chunkKey(0, 0))
    const pick = center?.boxes.find(b => b.target.type === type)
    if (pick) this.selectBox(pick)
    else { this.selectedId = null; this.selectedBox = type; this.events.onSelect({ type }) }
    const z = type === 'church' ? 4 : (CENTER.cemetery.minZ + CENTER.cemetery.maxZ) / 2
    this.focusOn(new THREE.Vector3(0, 0, z))
  }

  clearSelection() {
    this.selectedId = null
    this.selectedBox = null
    this.events.onSelect(null)
  }

  setFilter(filter: VillageFilter) {
    this.filter = filter
    this.dirty = true
  }

  /**
   * "Ver o evento acontecer": as pessoas do assento que já moram na vila
   * (e estão vivas no ano) vão ao largo da igreja; a câmera vai junto.
   */
  stageEvent(personIds: string[]) {
    this.staged = new Set(personIds)
    this.rebuildInstances()
    const church = this.centerPlan?.church
    if (church) {
      let i = 0
      for (const id of personIds) {
        const agent = this.agents.get(id)
        if (!agent || !agent.kind) continue
        if (agent.partner) { agent.partner.partner = null; agent.partner = null; agent.talking = false }
        const p = church.plaza[(i++ * 3) % church.plaza.length].clone()
        this.go(agent, { road: church.door.road, via: [church.door.road, p], face: Math.PI }, 'mass', 60)
      }
    }
    this.focusOn(new THREE.Vector3(0, 0, 12))
  }

  clearStage() {
    this.staged.clear()
  }

  /** Encena o evento na porta da igreja (≈ 9 s) e aproxima a câmera. */
  playCeremony(event: ParishEvent) {
    this.stopCeremony()
    this.ceremony = new Ceremony(event, this.figureMaterial, this.ceremonyLabels)
    this.scene.add(this.ceremony.group)
    this.ceremonyStart = this.elapsed
    this.ceremonyEnded = false
    this.clearSelection()
    // Câmera baixa, de lado: vê o padre (de frente para o largo) e a família (de frente para ele).
    const target = new THREE.Vector3(0, 0.9, 11.6)
    this.focusTween = null
    this.controls.target.copy(target)
    this.camera.position.copy(target).add(this.ceremony.camera)
    this.controls.update()
  }

  /** Recomeça a cena atual do início. */
  replayCeremony() {
    if (this.ceremony) this.playCeremony(this.ceremony.event)
  }

  stopCeremony() {
    this.ceremony?.dispose()
    this.ceremony = null
  }


  isLoaded(personId: string) {
    const agent = this.agents.get(personId)
    return !!agent && agent.kind !== null
  }

  resetView() {
    this.focusOn(new THREE.Vector3(0, 0, 8))
  }

  dispose() {
    this.disposed = true
    cancelAnimationFrame(this.raf)
    this.resizeObserver.disconnect()
    const canvas = this.renderer.domElement
    canvas.removeEventListener('pointerdown', this.onPointerDown)
    canvas.removeEventListener('pointerup', this.onPointerUp)
    canvas.removeEventListener('pointermove', this.onPointerMove)
    canvas.removeEventListener('pointerleave', this.onPointerLeave)
    this.stopCeremony()
    this.ceremonyLabels.remove()
    this.clearChunks()
    this.controls.dispose()
    this.scene.traverse(object => {
      const mesh = object as THREE.Mesh
      if (mesh.geometry) mesh.geometry.dispose()
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined
      if (material) for (const m of Array.isArray(material) ? material : [material]) {
        ;(m as THREE.MeshBasicMaterial).map?.dispose()
        m.dispose()
      }
    })
    this.renderer.dispose()
    canvas.remove()
  }

  // ------------------------------------------------------------- Chunks

  private clearChunks() {
    for (const entry of this.loaded.values()) this.unloadChunk(entry)
    this.loaded.clear()
    this.buildQueue = []
    this.agents.clear()
    this.visible = []
    this.dirty = true
  }

  private chunkKind(cx: number, cz: number): ChunkKind | null {
    const ring = chunkRing(cx, cz)
    if (ring <= this.villageRing) return 'village'
    if (ring <= this.villageRing + 2) return 'country'
    if (ring <= this.villageRing + 5) return 'wild'
    return null
  }

  private groundPoint(ndcX: number, ndcY: number): THREE.Vector3 | null {
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera)
    const hit = new THREE.Vector3()
    return this.raycaster.ray.intersectPlane(this.groundPlane, hit)
  }

  /** Chunks que interceptam a área do chão vista pela câmera. */
  private updateChunks() {
    if (!this.manifest || !this.source) return
    const S = this.manifest.chunk_size
    const target = this.controls.target
    let minX = target.x, maxX = target.x, minZ = target.z, maxZ = target.z
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 1], [0, -1]]) {
      let p = this.groundPoint(x, y)
      if (!p || p.distanceTo(target) > MAX_VIEW) {
        // Raio acima do horizonte ou longe demais: limita pelo alcance máximo.
        this.raycaster.setFromCamera(new THREE.Vector2(x, y), this.camera)
        const dir = this.raycaster.ray.direction.clone().setY(0).normalize()
        p = target.clone().addScaledVector(dir, MAX_VIEW)
      }
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z)
    }
    const toChunk = (v: number) => Math.floor((v + S / 2) / S)
    const desired: { key: string; cx: number; cz: number; d: number }[] = []
    for (let cx = toChunk(minX); cx <= toChunk(maxX); cx++) {
      for (let cz = toChunk(minZ); cz <= toChunk(maxZ); cz++) {
        if (!this.chunkKind(cx, cz)) continue
        const d = Math.hypot(cx * S - target.x, cz * S - target.z)
        if (d > MAX_VIEW + S) continue
        desired.push({ key: chunkKey(cx, cz), cx, cz, d })
      }
    }
    desired.sort((a, b) => a.d - b.d)
    const keep = new Set<string>()
    for (const chunk of desired.slice(0, 90)) {
      keep.add(chunk.key)
      if (!this.loaded.has(chunk.key)) this.requestChunk(chunk.cx, chunk.cz)
    }
    // Histerese: só descarta o que está a mais de 1 chunk da área desejada.
    for (const entry of this.loaded.values()) {
      if (keep.has(entry.key)) continue
      let near = false
      for (let dx = -1; dx <= 1 && !near; dx++) for (let dz = -1; dz <= 1 && !near; dz++) {
        near = keep.has(chunkKey(entry.cx + dx, entry.cz + dz))
      }
      if (!near) {
        this.unloadChunk(entry)
        this.loaded.delete(entry.key)
      }
    }
    this.buildQueue.sort((a, b) =>
      Math.hypot(a.cx * S - target.x, a.cz * S - target.z) - Math.hypot(b.cx * S - target.x, b.cz * S - target.z))
  }

  private requestChunk(cx: number, cz: number) {
    const key = chunkKey(cx, cz)
    const entry: LoadedChunk = { key, cx, cz, status: 'loading', mesh: null, agents: [], plan: null, data: null, boxes: [] }
    this.loaded.set(key, entry)
    const kind = this.chunkKind(cx, cz)
    if (kind !== 'village' || !this.villageChunks.has(key)) {
      entry.status = 'queued'
      this.buildQueue.push(entry)
      return
    }
    const generation = this.generation
    this.source!.chunk(cx, cz, this.householdYear(this.year)).then(data => {
      if (entry.status === 'cancelled' || generation !== this.generation) return
      entry.data = data
      entry.status = 'queued'
      this.buildQueue.push(entry)
    }).catch(error => {
      if (entry.status === 'cancelled') return
      this.loaded.delete(key)
      this.events.onChunkError?.(error instanceof Error ? error.message : 'Falha ao carregar parte da vila.')
    })
  }

  private processBuildQueue() {
    const start = performance.now()
    while (this.buildQueue.length && performance.now() - start < BUILD_BUDGET_MS) {
      const entry = this.buildQueue.shift()!
      if (entry.status !== 'queued') continue
      this.buildChunk(entry)
    }
  }

  private buildChunk(entry: LoadedChunk) {
    const manifest = this.manifest!
    const S = manifest.chunk_size
    const placeId = manifest.place.id
    const kind = this.chunkKind(entry.cx, entry.cz)
    let geometry: THREE.BufferGeometry | null = null
    if (kind === 'village') {
      const plan = planChunk(placeId, entry.cx, entry.cz, S, manifest.slots_center, manifest.slots_per_chunk)
      entry.plan = plan
      const data = entry.data
      const states = new Map<number, PlotState>()
      for (const house of data?.houses ?? []) {
        states.set(house.slot, {
          occupied: house.members.length > 0,
          locked: house.members.length === 0 && house.locked_members > 0,
          shop: hashString(house.id) % 6 === 0,
        })
        const plot = plan.plots[house.slot]
        if (!plot) continue
        house.members.forEach((person, index) => this.addAgent(entry, plot, { ...person, household: house.id }, index))
        const locked = house.members.length === 0
        const top = locked ? 1.4 : plot.height + 0.2 + Math.min(2.4, plot.width * 0.32) + 0.3
        entry.boxes.push({
          key: `house:${house.id}`, target: { type: 'house', houseId: house.id, locked },
          label: locked ? 'Casa por desbloquear' : (() => {
            // O sobrenome vem do servidor (pais); batizados só têm o nome dado.
            if (house.family) return `Casa da família ${house.family}`
            return house.members.length === 1 ? `Casa de ${house.members[0].name}` : 'Casa'
          })(),
          box: new THREE.Box3(new THREE.Vector3(plot.x - plot.width / 2 - 0.3, 0, plot.z - plot.depth / 2 - 0.3),
            new THREE.Vector3(plot.x + plot.width / 2 + 0.3, top, plot.z + plot.depth / 2 + 0.3)),
        })
      }
      if (plan.center) {
        if (plan.church) {
          const church = plan.church
          data?.visitors?.forEach((person, index) => {
            const spot = church.plaza[index % church.plaza.length] ?? church.door.road
            const offset = spot.clone().add(new THREE.Vector2((index % 3) * 0.8, Math.floor(index / 3) % 3 * 0.8))
            this.addAgentAt(entry, null, person, { ...church.door, via: [church.door.road, offset] }, offset, 0)
          })
        }
        const c = CENTER.churchBox, g = CENTER.cemetery
        entry.boxes.push({
          key: 'church', target: { type: 'church' }, label: 'Igreja paroquial',
          box: new THREE.Box3(new THREE.Vector3(plan.ox + c.minX, 0, plan.oz + c.minZ), new THREE.Vector3(plan.ox + c.maxX, c.height, plan.oz + c.maxZ)),
        }, {
          key: 'cemetery', target: { type: 'cemetery' }, label: 'Cemitério',
          box: new THREE.Box3(new THREE.Vector3(plan.ox + g.minX, 0, plan.oz + g.minZ), new THREE.Vector3(plan.ox + g.maxX, 2.4, plan.oz + g.maxZ)),
        })
      }
      geometry = buildVillageChunk(plan, states)
    } else if (kind) {
      geometry = buildCountryChunk(placeId, entry.cx, entry.cz, S, kind)
    }
    if (geometry) {
      const mesh = new THREE.Mesh(geometry, this.chunkMaterial)
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      this.scene.add(mesh)
      entry.mesh = mesh
    }
    entry.status = 'ready'
    this.dirty = true
  }

  private unloadChunk(entry: LoadedChunk) {
    entry.status = 'cancelled'
    if (entry.mesh) {
      this.scene.remove(entry.mesh)
      entry.mesh.geometry.dispose()
      entry.mesh = null
    }
    for (const agent of entry.agents) {
      if (agent.partner) agent.partner.partner = null
      this.agents.delete(agent.person.id)
    }
    entry.agents = []
    entry.boxes = []
    this.dirty = true
  }

  // ------------------------------------------------------- Moradores

  private addAgent(entry: LoadedChunk, plot: HousePlot, person: VillagePerson, index: number) {
    const rng = mulberry32(person.seed || hashString(person.id))
    const door = plot.door.via[plot.door.via.length - 1]
    const col = (index % 4) - 1.5, row = Math.floor(index / 4)
    const offset = new THREE.Vector2(door.x + col * 1.25 + range(rng, -0.25, 0.25), door.y + plot.facing * (0.9 + row * 1.3 + range(rng, 0, 0.4)))
    const homeSpot: Spot = { road: plot.door.road, via: [...plot.door.via, offset], face: plot.door.face }
    this.addAgentAt(entry, plot, person, homeSpot, offset, plot.facing > 0 ? 0 : Math.PI)
  }

  private addAgentAt(entry: LoadedChunk, plot: HousePlot | null, person: VillagePerson, homeSpot: Spot, offset: THREE.Vector2, heading: number) {
    const rng = mulberry32(person.seed || hashString(person.id))
    const agent: Agent = {
      person, chunk: entry.key, plot, homeSpot, at: homeSpot,
      pos: new THREE.Vector3(offset.x, 0, offset.y), heading,
      path: [], activity: 'home', timer: range(rng, 0, 6), gait: 0, stride: 0, carried: 0, phase: rng() * Math.PI * 2, rng,
      kind: null, batchIndex: -1, batch: null, colors: {}, partner: null, talking: false, lastMassCycle: -1,
    }
    entry.agents.push(agent)
    this.agents.set(person.id, agent)
  }

  private figureFor(person: VillagePerson): FigureKind | null {
    const birth = person.birth_year
    const end = person.death_year ?? person.end_year
    if (birth !== null && this.year < birth) return null
    if (end !== null && this.year > end) return null
    if (person.death_year !== null && this.year >= person.death_year) return null
    const age = person.priest || birth === null ? 35 : this.year - birth
    const female = person.sex === 'F'
    const f = this.filter
    if (!this.staged.has(person.id)) {
      if (f.sex !== 'all' && person.sex !== f.sex) return null
      if (f.verifiedOnly && !person.verified) return null
      if (f.helpedOnly && !person.helped) return null
      if (!(age < 14 ? f.ages.child : age >= 60 ? f.ages.elder : f.ages.adult)) return null
    }
    if (person.priest) return 'man'
    if (age < 14) return female ? 'girl' : 'boy'
    if (age >= 60) return female ? 'oldWoman' : 'oldMan'
    return female ? 'woman' : 'man'
  }

  /** Reagrupa os moradores visíveis por tipo de figura (ano mudou, chunk entrou/saiu). */
  private rebuildInstances() {
    this.dirty = false
    const groups = new Map<string, Agent[]>([...this.batches.keys()].map(key => [key, []]))
    this.visible = []
    const eye = this.camera.position
    for (const agent of this.agents.values()) {
      agent.kind = this.figureFor(agent.person)
      agent.carrier = undefined
      agent.carried = 0
    }
    for (const agent of this.agents.values()) {
      agent.batchIndex = -1
      agent.batch = null
      if (!agent.kind) {
        if (agent.partner) { agent.partner.partner = null; agent.partner = null }
        continue
      }
      const far = Math.hypot(agent.pos.x - eye.x, eye.y, agent.pos.z - eye.z) > LOD_DISTANCE
      const age = this.age(agent)
      const mother = age < 3 && agent.person.mother_id ? this.agents.get(agent.person.mother_id) : undefined
      if (mother?.kind && this.age(mother) >= 14 && mother.carried < 2) {
        agent.carrier = mother
        mother.carried++
      }
      const model = agent.person.priest ? 'priest' : age < 1 ? 'baby' : agent.carrier ? 'toddler' : `${agent.kind}|${far ? 1 : 0}`
      groups.get(model)!.push(agent)
      this.visible.push(agent)
    }
    for (const [key, list] of groups) {
      const batch = this.batches.get(key)!
      const kind = batch.kind
      const old = batch.ensure(list.length, this.figureMaterial)
      if (old) {
        this.scene.remove(old)
        this.scene.add(batch.mesh)
        batch.mesh.castShadow = this.sun.castShadow && key.endsWith('|0')
      }
      list.forEach((agent, index) => {
        agent.batchIndex = index
        agent.batch = batch
        const colors = agent.colors[kind] ?? (agent.colors[kind] = key === 'priest' ? priestColors(agent.person.seed) : figureColors(kind, agent.person.seed))
        batch.setColors(index, colors)
      })
      batch.mesh.count = list.length
      batch.markColorsDirty()
    }
  }

  private dayPhase() {
    return (this.simClock % CYCLE_SECONDS) / CYCLE_SECONDS
  }

  private cycleIndex() {
    return Math.floor(this.simClock / CYCLE_SECONDS)
  }

  private isSunday() {
    return this.tiers.has('mass') && this.cycleIndex() % 4 === 3
  }

  private age(agent: Agent) {
    return agent.person.birth_year === null ? 35 : this.year - agent.person.birth_year
  }

  private speed(agent: Agent) {
    const kind = agent.kind
    if (kind === 'oldMan' || kind === 'oldWoman') return 0.78
    if (kind === 'boy' || kind === 'girl') return this.age(agent) < 3 ? 0.6 : 0.94
    return agent.carried ? 0.86 : 1.12
  }

  private go(agent: Agent, to: Spot, activity: Activity, timer: number) {
    agent.path = routeBetween(agent.at, to, this.manifest!.chunk_size)
    agent.at = to
    agent.activity = activity
    agent.timer = timer
  }

  private roadSpot(x: number, z: number): Spot {
    const p = new THREE.Vector2(x, z)
    return { road: p, via: [p], face: 0 }
  }

  private decide(agent: Agent) {
    const S = this.manifest!.chunk_size
    const phase = this.dayPhase()
    const rng = agent.rng
    const age = this.age(agent)
    const atHome = agent.at === agent.homeSpot

    if (agent.partner && !agent.talking) return // à espera de quem vem conversar

    // Domingo: missa no largo da igreja.
    const cycle = this.cycleIndex()
    const nearChurch = Math.hypot(agent.homeSpot.road.x, agent.homeSpot.road.y) < MASS_RADIUS
    if (this.isSunday() && nearChurch && phase > 0.12 && phase < 0.55 && agent.lastMassCycle !== cycle && this.centerPlan?.church) {
      agent.lastMassCycle = cycle
      const plaza = this.centerPlan.church.plaza
      const spot = plaza[Math.floor(rng() * plaza.length)].clone().add(new THREE.Vector2(range(rng, -0.4, 0.4), range(rng, -0.4, 0.4)))
      const door = this.centerPlan.church.door
      this.go(agent, { road: door.road, via: [door.road, spot], face: Math.PI }, 'mass', (0.6 - phase) * CYCLE_SECONDS)
      return
    }

    const night = phase < 0.1 || phase > 0.86
    if (night || !(this.tiers.has('walk') || this.tiers.has('work') || this.tiers.has('talk'))) {
      if (!atHome) { this.go(agent, agent.homeSpot, 'home', range(rng, 4, 10)); return }
      agent.activity = 'home'
      agent.timer = range(rng, 4, 12)
      agent.heading += range(rng, -0.8, 0.8)
      return
    }

    const options: [Activity, number][] = [['home', 2]]
    if (this.tiers.has('walk')) options.push(['walk', age < 14 ? 4 : 2.5])
    if (!agent.carried && !agent.person.priest && agent.plot && this.tiers.has('work') && age >= 14 && age < 70) options.push(['work', 4])
    if (this.tiers.has('talk')) options.push(['talk', 2.5])
    let roll = rng() * options.reduce((sum, [, w]) => sum + w, 0)
    let choice: Activity = 'home'
    for (const [option, weight] of options) { roll -= weight; if (roll <= 0) { choice = option; break } }

    if (choice === 'work') {
      const shopWork = rng() < 0.2 && this.centerPlan?.church && Math.hypot(agent.pos.x, agent.pos.z) < MASS_RADIUS
      if (shopWork) {
        // Vai ao largo (feira / comércio).
        const plaza = this.centerPlan!.church!.plaza
        const p = plaza[Math.floor(rng() * plaza.length)]
        this.go(agent, { road: this.centerPlan!.church!.door.road, via: [this.centerPlan!.church!.door.road, p.clone()], face: rng() * 6 }, 'market', range(rng, 6, 12))
      } else if (agent.plot) {
        this.go(agent, agent.plot.garden, 'work', range(rng, 25, 45))
      }
      return
    }
    if (choice === 'talk' && atHome) {
      const partner = this.findPartner(agent)
      if (partner) {
        const me = agent.pos
        const side = new THREE.Vector2(Math.sin(agent.heading), Math.cos(agent.heading)).multiplyScalar(1.0)
        const meet = new THREE.Vector2(me.x + side.x, me.z + side.y)
        agent.partner = partner
        partner.partner = agent
        agent.talking = false
        agent.activity = 'talk'
        agent.timer = 30
        this.go(partner, { road: agent.at.road, via: [...agent.at.via.slice(0, -1), meet], face: 0 }, 'talk', 30)
        return
      }
    }
    if (choice === 'walk') {
      const ox = Math.round(agent.pos.x / S) * S, oz = Math.round(agent.pos.z / S) * S
      // Passeio quase sempre pela rua de casa, às vezes até ao chunk vizinho.
      const dx = rng() < 0.8 ? 0 : (rng() < 0.5 ? -1 : 1)
      const roadZ = rng() < 0.75 ? agent.homeSpot.road.y : oz + (rng() < 0.5 ? -S / 2 : S / 2)
      const x = ox + dx * S + range(rng, -S / 2, S / 2)
      if (chunkRing(Math.round(x / S), Math.round(roadZ / S)) <= this.villageRing + 1) {
        this.go(agent, this.roadSpot(x, roadZ), 'walk', range(rng, 6, 16))
        return
      }
    }
    if (!atHome) { this.go(agent, agent.homeSpot, 'home', range(rng, 10, 25)); return }
    agent.activity = 'home'
    agent.timer = range(rng, 8, 20)
  }

  private findPartner(agent: Agent): Agent | null {
    const chunk = this.loaded.get(agent.chunk)
    if (!chunk) return null
    const relations = new Set(agent.person.relations.map(r => r.id))
    const candidates = chunk.agents.filter(other => other !== agent && other.kind && !other.carrier && this.age(other) >= 3 && !other.partner
      && other.activity === 'home' && other.path.length === 0)
    if (!candidates.length) return null
    const family = candidates.filter(other => relations.has(other.person.id) ||
      (agent.person.household !== null && other.person.household === agent.person.household))
    const pool = family.length && agent.rng() < 0.6 ? family : candidates
    return pool[Math.floor(agent.rng() * pool.length)]
  }

  private stepAgent(agent: Agent, dt: number) {
    if (agent.path.length) {
      const next = agent.path[0]
      const dx = next.x - agent.pos.x, dz = next.y - agent.pos.z
      const dist = Math.hypot(dx, dz)
      const step = this.speed(agent) * dt
      if (dist <= step) {
        agent.pos.x = next.x
        agent.pos.z = next.y
        agent.path.shift()
        if (!agent.path.length) this.arrive(agent)
      } else {
        agent.pos.x += (dx / dist) * step
        agent.pos.z += (dz / dist) * step
        agent.heading = turnTowards(agent.heading, Math.atan2(dx, dz), dt * 3.5)
      }
      return
    }
    if (agent.activity === 'work' || agent.activity === 'mass' || agent.at === agent.homeSpot) {
      agent.heading = turnTowards(agent.heading, agent.at.face, dt * 3.5)
    }
    if (agent.talking && agent.partner) {
      const p = agent.partner.pos
      agent.heading = turnTowards(agent.heading, Math.atan2(p.x - agent.pos.x, p.z - agent.pos.z), dt * 3.5)
    }
    agent.timer -= dt
    if (agent.timer <= 0) {
      if (agent.partner) {
        const partner = agent.partner
        agent.partner = null
        partner.partner = null
        agent.talking = false
        partner.talking = false
        partner.timer = Math.min(partner.timer, 0.5)
      }
      this.decide(agent)
    }
  }

  private arrive(agent: Agent) {
    if (agent.activity === 'talk' && agent.partner) {
      const t = range(agent.rng, 9, 15)
      agent.talking = true
      agent.partner.talking = true
      agent.timer = t
      agent.partner.timer = t + 0.5
    }
  }

  // --------------------------------------------------------- Render

  private bob(agent: Agent) {
    return agent.stride * 0.019 * Math.cos(agent.phase + agent.gait) ** 2
      + (agent.carried ? 0.009 * Math.sin(this.elapsed * 1.65 + agent.phase) : 0)
  }

  private writeInstances() {
    const carried = new Map<string, number>()
    const t = this.elapsed
    let bubbleCount = 0
    const bubbleCap = this.bubbles.instanceMatrix.count
    for (const agent of this.visible) {
      const batch = agent.batch!
      const carrier = agent.carrier
      const baby = batch === this.batches.get('baby')
      if (carrier || baby) {
        let y = 0.13
        if (carrier) {
          const slot = carried.get(carrier.person.id) ?? 0
          carried.set(carrier.person.id, slot + 1)
          const side = carrier.carried === 1 ? 0 : (slot ? -0.218 : 0.218)
          const h = agent.heading = carrier.heading
          const scale = carrier.kind === 'oldWoman' ? 0.96 : 1
          const front = (baby ? 0.30 : 0.275) * scale
          agent.pos.set(carrier.pos.x + Math.sin(h)*front + Math.cos(h)*side,
            0, carrier.pos.z + Math.cos(h)*front - Math.sin(h)*side)
          y = (baby ? 1.18 : 1.145)*scale + this.bob(carrier)
        }
        this.tmpQuat.setFromAxisAngle(this.up, agent.heading)
        this.tmpVec.set(agent.pos.x, y, agent.pos.z)
        this.tmpMatrix.compose(this.tmpVec, this.tmpQuat, this.tmpScale)
        batch.mesh.setMatrixAt(agent.batchIndex, this.tmpMatrix)
        continue
      }
      const walking = agent.path.length > 0
      const working = !walking && agent.activity === 'work' && !agent.person.priest && this.age(agent) >= 14
      const talking = !walking && agent.talking
      const market = !walking && agent.activity === 'market'
      const child = agent.kind === 'girl' || agent.kind === 'boy'
      const elderly = agent.kind === 'oldMan' || agent.kind === 'oldWoman'
      const mode = agent.carried ? (agent.carried === 2 ? 4 : 1) : working ? 3 : talking ? 2 : market ? 5 : 0
      const freq = mode === 3 ? 2.05 : mode === 2 || mode === 5 ? 1.85 : 0
      const amp = mode === 2 ? 0.39 : agent.stride * (child ? 0.44 : elderly || agent.carried ? 0.32 : 0.39)
      batch.attrs.iAnim.setXYZW(agent.batchIndex, agent.phase + (freq ? 0 : agent.gait), amp, freq, mode)
      this.tmpQuat.setFromAxisAngle(this.up, agent.heading)
      this.tmpVec.set(agent.pos.x, this.bob(agent), agent.pos.z)
      const size = child ? THREE.MathUtils.clamp(0.64 + this.age(agent)*0.052, 0.7, 1.32) : 1
      this.tmpMatrix.compose(this.tmpVec, this.tmpQuat, this.tmpScale.setScalar(size))
      this.tmpScale.setScalar(1)
      batch.mesh.setMatrixAt(agent.batchIndex, this.tmpMatrix)
      if (talking && bubbleCount < bubbleCap && Math.sin(t * 1.3 + agent.phase) > 0.2) {
        this.tmpVec.set(agent.pos.x, HEAD_HEIGHT[agent.kind!] + 0.45, agent.pos.z)
        this.tmpMatrix.compose(this.tmpVec, this.camera.quaternion, this.tmpScale)
        this.bubbles.setMatrixAt(bubbleCount++, this.tmpMatrix)
      }
    }
    for (const batch of this.batches.values()) {
      batch.mesh.instanceMatrix.needsUpdate = true
      batch.attrs.iAnim.needsUpdate = true
    }
    this.bubbles.count = bubbleCount
    this.bubbles.instanceMatrix.needsUpdate = true
  }

  private findBox(key: string | null): PickBox | undefined {
    if (!key) return undefined
    for (const chunk of this.loaded.values()) {
      const hit = chunk.boxes.find(b => b.key === key)
      if (hit) return hit
    }
    return undefined
  }

  private updateSelection() {
    const box = this.findBox(this.selectedBox)
    this.highlight.visible = !!box
    if (box) {
      box.box.getCenter(this.highlight.position)
      box.box.getSize(this.highlight.scale)
      const material = this.highlight.material as THREE.LineBasicMaterial
      material.opacity = 0.65 + Math.sin(this.elapsed * 3) * 0.3
    }
    const agent = this.selectedId ? this.agents.get(this.selectedId) : undefined
    const shown = !!agent && agent.kind !== null
    this.ring.visible = shown
    if (shown) {
      this.ring.position.set(agent.pos.x, 0.06, agent.pos.z)
      const pulse = 1 + Math.sin(this.elapsed * 3) * 0.08
      this.ring.children[1].scale.setScalar(pulse * 1.25)
    }
    if (this.labelEl) {
      if (shown) {
        const screen = this.toScreen(agent.pos.x, HEAD_HEIGHT[agent.kind!] + 0.35, agent.pos.z)
        if (screen) {
          this.labelEl.style.transform = `translate(${screen.x}px, ${screen.y}px) translate(-50%, -100%)`
          this.labelEl.hidden = false
          return
        }
      }
      this.labelEl.hidden = true
    }
  }

  private toScreen(x: number, y: number, z: number) {
    const v = this.tmpVec.set(x, y, z).project(this.camera)
    if (v.z > 1) return null
    const rect = this.renderer.domElement
    return { x: (v.x + 1) / 2 * rect.clientWidth, y: (1 - v.y) / 2 * rect.clientHeight }
  }

  private pick(clientX: number, clientY: number): Agent | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    const px = clientX - rect.left, py = clientY - rect.top
    let best: Agent | null = null
    let bestD = 18 * 18
    for (const agent of this.visible) {
      for (const h of [0.5, HEAD_HEIGHT[agent.kind!] - 0.4]) {
        const s = this.toScreen(agent.pos.x, h, agent.pos.z)
        if (!s) continue
        const d = (s.x - px) ** 2 + (s.y - py) ** 2
        if (d < bestD) { bestD = d; best = agent }
      }
    }
    return best
  }

  /** Construção sob o cursor: raio contra as caixas dos chunks carregados. */
  /** Morador ou construção sob o cursor; o que estiver mais perto da câmera vence. */
  private pickAny(clientX: number, clientY: number): { agent: Agent | null; box: PickBox | null } {
    const agent = this.pick(clientX, clientY)
    const hit = this.pickBoxHit(clientX, clientY)
    if (agent && hit) {
      const agentDistance = this.camera.position.distanceTo(this.tmpVec.set(agent.pos.x, 1, agent.pos.z))
      if (agentDistance > hit.distance + 0.5) return { agent: null, box: hit.pick }
    }
    return agent ? { agent, box: null } : { agent: null, box: hit?.pick ?? null }
  }

  private pickBoxHit(clientX: number, clientY: number): { pick: PickBox; distance: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
    this.raycaster.setFromCamera(ndc, this.camera)
    const hit = new THREE.Vector3()
    let best: PickBox | null = null
    let bestD = Infinity
    for (const chunk of this.loaded.values()) {
      for (const pick of chunk.boxes) {
        if (!this.raycaster.ray.intersectBox(pick.box, hit)) continue
        const d = hit.distanceToSquared(this.raycaster.ray.origin)
        if (d < bestD) { bestD = d; best = pick }
      }
    }
    return best ? { pick: best, distance: Math.sqrt(bestD) } : null
  }

  private onPointerDown = (event: PointerEvent) => {
    this.pointerDown = { x: event.clientX, y: event.clientY }
    this.focusTween = null
  }

  private onPointerUp = (event: PointerEvent) => {
    const down = this.pointerDown
    this.pointerDown = null
    if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) return
    const { agent, box } = this.pickAny(event.clientX, event.clientY)
    if (agent) { this.select(agent.person.id); return }
    if (box) this.selectBox(box)
    else this.clearSelection()
  }

  private onPointerMove = (event: PointerEvent) => {
    const now = performance.now()
    if (event.buttons || now - this.hoverAt < 60) return
    this.hoverAt = now
    const { agent, box } = this.pickAny(event.clientX, event.clientY)
    this.renderer.domElement.style.cursor = agent || box ? 'pointer' : ''
    if (this.hoverEl) {
      const label = agent && agent.person.id !== this.selectedId ? agent.person.name + (agent.person.visitor ? ' · Visitante' : '')
        : box && box.key !== this.selectedBox ? box.label : null
      if (label) {
        const rect = this.renderer.domElement.getBoundingClientRect()
        this.hoverEl.textContent = label
        this.hoverEl.style.transform = `translate(${event.clientX - rect.left + 14}px, ${event.clientY - rect.top + 10}px)`
        this.hoverEl.hidden = false
      } else this.hoverEl.hidden = true
    }
  }

  private onPointerLeave = () => {
    if (this.hoverEl) this.hoverEl.hidden = true
  }

  private focusOn(point: THREE.Vector3) {
    this.focusTween = { from: this.controls.target.clone(), to: new THREE.Vector3(point.x, 0, point.z), t: 0 }
  }

  private clampTarget() {
    if (!this.manifest) return
    const limit = (this.villageRing + 2) * this.manifest.chunk_size
    const target = this.controls.target
    const cx = THREE.MathUtils.clamp(target.x, -limit, limit)
    const cz = THREE.MathUtils.clamp(target.z, -limit, limit)
    if (cx !== target.x || cz !== target.z) {
      this.camera.position.x += cx - target.x
      this.camera.position.z += cz - target.z
      target.x = cx
      target.z = cz
    }
  }

  private resize() {
    const width = Math.max(1, this.container.clientWidth)
    const height = Math.max(1, this.container.clientHeight)
    this.renderer.setSize(width, height, false)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
  }

  private createBubbles() {
    const canvas = document.createElement('canvas')
    canvas.width = 128; canvas.height = 80
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.strokeStyle = 'rgba(60,60,70,0.25)'
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.roundRect(4, 4, 120, 56, 22)
    ctx.moveTo(54, 58); ctx.lineTo(64, 76); ctx.lineTo(74, 58)
    ctx.fill(); ctx.stroke()
    ctx.fillStyle = '#3a4150'
    for (const x of [42, 64, 86]) { ctx.beginPath(); ctx.arc(x, 32, 6, 0, Math.PI * 2); ctx.fill() }
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.62, 0.39),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, fog: false }), 256)
    mesh.count = 0
    mesh.frustumCulled = false
    mesh.renderOrder = 2
    return mesh
  }

  private createRing() {
    const group = new THREE.Group()
    const inner = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.55, 40),
      new THREE.MeshBasicMaterial({ color: '#3fb6ff', transparent: true, opacity: 0.9, depthWrite: false }))
    const outer = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.68, 40),
      new THREE.MeshBasicMaterial({ color: '#3fb6ff', transparent: true, opacity: 0.45, depthWrite: false }))
    for (const ring of [inner, outer]) ring.rotation.x = -Math.PI / 2
    group.add(inner, outer)
    group.visible = false
    group.renderOrder = 1
    return group
  }

  private loop = () => {
    if (this.disposed) return
    this.raf = requestAnimationFrame(this.loop)
    const dt = Math.min(this.clock.getDelta(), 0.1)
    this.elapsed += dt
    this.simClock += dt
    this.figureTime.value = this.elapsed

    if (this.focusTween) {
      const tween = this.focusTween
      tween.t = Math.min(1, tween.t + dt / 0.7)
      const k = 1 - Math.pow(1 - tween.t, 3)
      const next = tween.from.clone().lerp(tween.to, k)
      const delta = next.clone().sub(this.controls.target)
      this.controls.target.add(delta)
      this.camera.position.add(delta)
      if (tween.t >= 1) this.focusTween = null
    }
    this.controls.update()

    this.chunkTimer -= dt
    if (this.chunkTimer <= 0) {
      this.chunkTimer = 0.25
      this.updateChunks()
      this.dirty = true
    }
    this.processBuildQueue()
    if (this.dirty) this.rebuildInstances()
    for (const agent of this.visible) {
      if (agent.carrier || agent.batch === this.batches.get('baby')) continue
      this.stepAgent(agent, dt)
      const child = agent.kind === 'girl' || agent.kind === 'boy'
      const elderly = agent.kind === 'oldMan' || agent.kind === 'oldWoman'
      agent.stride = THREE.MathUtils.damp(agent.stride, agent.path.length ? 1 : 0, 8, dt)
      agent.gait += dt * (child ? 5.85 : elderly ? 4.0 : agent.carried ? 4.35 : 5.1) * agent.stride
    }
    this.writeInstances()
    this.updateSelection()
    if (this.ceremony) {
      const running = this.ceremony.update(this.elapsed - this.ceremonyStart, p => this.toScreen(p.x, p.y, p.z))
      if (!running && !this.ceremonyEnded) { this.ceremonyEnded = true; this.events.onCeremonyEnd?.() }
    }

    // Sombra segue o alvo da câmera (encaixada na grade para não tremer).
    const target = this.controls.target
    const snap = 2
    const sx = Math.round(target.x / snap) * snap, sz = Math.round(target.z / snap) * snap
    this.sun.position.set(sx + 60, 110, sz + 45)
    this.sun.target.position.set(sx, 0, sz)

    this.renderer.render(this.scene, this.camera)

    this.frames++
    this.statsTimer += dt
    if (this.statsTimer >= 0.5) {
      const phase = this.dayPhase()
      this.events.onStats({
        fps: Math.round(this.frames / this.statsTimer),
        chunks: [...this.loaded.values()].filter(c => c.status === 'ready').length,
        loading: [...this.loaded.values()].filter(c => c.status === 'loading' || c.status === 'queued').length,
        residents: this.agents.size,
        visible: this.visible.length,
        drawCalls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        period: phase < 0.1 || phase > 0.86 ? 'Noite' : phase < 0.35 ? 'Manhã' : phase < 0.65 ? 'Tarde' : 'Fim de tarde',
        sunday: this.isSunday(),
      })
      this.frames = 0
      this.statsTimer = 0
    }
  }
}

function turnTowards(current: number, target: number, maxStep: number) {
  let diff = target - current
  while (diff > Math.PI) diff -= Math.PI * 2
  while (diff < -Math.PI) diff += Math.PI * 2
  return current + THREE.MathUtils.clamp(diff, -maxStep, maxStep)
}
