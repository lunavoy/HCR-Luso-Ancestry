// Cenas dos eventos paroquiais na porta da igreja (≈ 9 s).
//
// Batismo: o padre, o bebê no colo da mãe, o pai ao lado, padrinho e madrinha;
//   o padre ergue a mão e a água cai sobre o bebê.
// Casamento: o padre e os nubentes de mãos dadas; no fim, pétalas.
// Óbito: o caixão com duas velas, o padre e as testemunhas, que se inclinam.
// Em todas, 3 figurantes sem nome fazem de testemunhas. Só aparecem com
// nome as pessoas que foram confirmadas no registro (ParishEvent.cast).

import * as THREE from 'three'
import {
  buildBaby, buildFigure, buildPriest, figureColors, FigureBatch, priestColors,
  type FigureColors, type FigureKind,
} from './characters'
import type { ParishEvent } from './types'

export const CEREMONY_SECONDS = 9.5

type Pose = { mode: 0 | 1 | 2; amp: number; freq: number; phase: number }

interface Actor {
  batch: FigureBatch
  label: string | null
  role: string
  from: THREE.Vector2
  to: THREE.Vector2
  /** Quando começa a andar e quanto tempo leva. */
  delay: number
  walk: number
  /** Para onde olha parado (0 = de frente para o largo, π = para a igreja). */
  face: number
  head: number
  pose: (t: number, moving: boolean) => Pose
  /** Inclinação para a frente (luto), em radianos, ao longo do tempo. */
  bow?: (t: number) => number
  pos: THREE.Vector2
  heading: number
}

const hash = (text: string) => {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}
/** «Anna Joaquina d'Almeida · mãe» → «Mãe · Anna Joaquina» (o nome completo fica no título). */
const shortLabel = (label: string | null) => {
  if (!label) return ''
  const [name, role] = label.split(' · ')
  if (!role) return name
  const words = name.split(/\s+/)
  return `${role[0].toUpperCase()}${role.slice(1)} · ${words.slice(0, 2).join(' ')}`
}
const smooth = (k: number) => k * k * (3 - 2 * k)
const clamp01 = (k: number) => Math.max(0, Math.min(1, k))
const STILL: Pose = { mode: 0, amp: 0, freq: 0, phase: 0 }
const WALK = (phase: number): Pose => ({ mode: 0, amp: 0.45, freq: 5.1, phase })
// Modo 1 com frequência 0: braços parados à frente (segurando o bebê).
const HOLD: Pose = { mode: 1, amp: 0, freq: 0, phase: 0 }
const BLESS = (t: number): Pose => ({ mode: 2, amp: 0.9, freq: 2.2, phase: t })
const SPEAK: Pose = { mode: 2, amp: 0.35, freq: 1.6, phase: 0 }
const HEAD: Record<string, number> = { man: 1.95, woman: 1.85, boy: 1.3, girl: 1.3, oldMan: 1.85, oldWoman: 1.75, priest: 1.95 }

const geometryCache = new Map<string, THREE.BufferGeometry>()
function geometryOf(kind: FigureKind | 'priest' | 'baby') {
  if (!geometryCache.has(kind)) {
    geometryCache.set(kind, kind === 'priest' ? buildPriest() : kind === 'baby' ? buildBaby() : buildFigure(kind))
  }
  return geometryCache.get(kind)!
}

/** Lugar da cena: largo em frente à porta da igreja (porta em z≈9). */
const DOOR_Z = 9
const PRIEST = new THREE.Vector2(0, DOOR_Z + 1.3)

export class Ceremony {
  readonly group = new THREE.Group()
  readonly event: ParishEvent
  /** De onde a câmera olha a cena (a partir do alvo, no largo). */
  readonly camera: THREE.Vector3
  private actors: Actor[] = []
  private baby: { batch: FigureBatch; mother: Actor } | null = null
  private drops: THREE.InstancedMesh | null = null
  private petals: THREE.InstancedMesh | null = null
  private tilters: THREE.Object3D[] = []
  private material: THREE.Material
  private labels: HTMLElement
  private labelEls: HTMLElement[] = []
  private tmpMatrix = new THREE.Matrix4()
  private tmpQuat = new THREE.Quaternion()
  private tmpBow = new THREE.Quaternion()
  private tmpVec = new THREE.Vector3()
  private one = new THREE.Vector3(1, 1, 1)
  private up = new THREE.Vector3(0, 1, 0)
  private side = new THREE.Vector3(1, 0, 0)

  constructor(event: ParishEvent, material: THREE.Material, labels: HTMLElement) {
    this.event = event
    this.camera = event.type === 'marriage' ? new THREE.Vector3(4.2, 4.6, 8.5) : event.type === 'death' ? new THREE.Vector3(8, 5.4, 7) : new THREE.Vector3(11, 5.2, 4.5)
    this.material = material
    this.labels = labels
    const seed = hash(event.record_id)
    if (event.type === 'baptism') this.stageBaptism(seed)
    else if (event.type === 'marriage') this.stageMarriage(seed)
    else this.stageDeath(seed)
    this.addExtras(seed)
    this.labels.replaceChildren()
    for (const actor of this.actors) {
      const el = document.createElement('div')
      el.className = 'ceremony-label'
      el.textContent = shortLabel(actor.label)
      el.hidden = !actor.label
      el.title = actor.label ?? ''
      this.labels.appendChild(el)
      this.labelEls.push(el)
    }
  }

  // --------------------------------------------------------------- elenco

  private actor(kind: FigureKind | 'priest', colors: FigureColors, options: Partial<Actor> & { to: THREE.Vector2; role: string }) {
    const batch = new FigureBatch(kind as FigureKind, geometryOf(kind), this.material, 1)
    batch.setColors(0, colors)
    batch.markColorsDirty()
    batch.mesh.count = 1
    this.group.add(batch.mesh)
    const from = options.from ?? options.to
    const actor: Actor = {
      batch, label: null, delay: 0, walk: 0, face: Math.PI, pose: () => STILL, head: HEAD[kind] ?? 1.9,
      ...options, from, pos: from.clone(), heading: options.face ?? Math.PI,
    }
    this.actors.push(actor)
    return actor
  }

  private priest(seed: number, talkFrom: number) {
    const name = this.event.cast?.priest
    this.actor('priest', priestColors(seed), {
      role: 'Padre', label: name ? `${name} · padre` : 'Padre', to: PRIEST, from: new THREE.Vector2(0, DOOR_Z + 0.2),
      walk: 1.2, face: 0, pose: (t, moving) => moving ? WALK(0) : t > talkFrom ? SPEAK : STILL,
    })
  }

  /** Gente da vila que chega pelo largo e fica atrás, de testemunha. */
  private witness(seed: number, slot: number, label: string | null, kindHint?: FigureKind) {
    const kinds: FigureKind[] = ['man', 'woman', 'oldMan', 'oldWoman']
    const kind = kindHint ?? kinds[(seed + slot) % kinds.length]
    // Em arco, do lado esquerdo do largo: não ficam entre a câmera e a cena.
    const x = -2.3 - slot * 0.8 + ((seed >> slot) % 3 - 1) * 0.1
    const z = DOOR_Z + 2.4 + slot * 0.75
    return this.actor(kind, figureColors(kind, seed + slot * 97), {
      role: 'Testemunha', label, to: new THREE.Vector2(x, z), face: Math.PI / 2 + 0.35,
      from: new THREE.Vector2(x - 3, DOOR_Z + 11 + slot), delay: 0.1 * slot, walk: 2.6,
      pose: (_t, moving) => moving ? WALK(slot) : STILL,
    })
  }

  private stageBaptism(seed: number) {
    const cast = this.event.cast ?? {}
    this.priest(seed, 3.2)
    // A mãe já está diante do padre com o bebê no colo.
    const mother = this.actor('woman', figureColors('woman', hash(cast.mother ?? 'mãe') + seed), {
      role: 'Mãe', label: cast.mother ? `${cast.mother} · mãe` : 'Mãe', to: new THREE.Vector2(0.3, DOOR_Z + 2.3),
      pose: () => HOLD,
    })
    const babyBatch = new FigureBatch('boy', geometryOf('baby'), this.material, 1)
    const blanket = cast.child?.sex === 'F' ? '#f3e2e6' : '#e3ebf3'
    babyBatch.setColors(0, { ...figureColors('girl', seed), accent: new THREE.Color(blanket) })
    babyBatch.markColorsDirty()
    babyBatch.mesh.count = 1
    this.group.add(babyBatch.mesh)
    this.baby = { batch: babyBatch, mother }
    this.actor('man', figureColors('man', hash(cast.father ?? 'pai') + seed), {
      role: 'Pai', label: cast.father ? `${cast.father} · pai` : 'Pai', to: new THREE.Vector2(-0.5, DOOR_Z + 2.45),
      from: new THREE.Vector2(-2, DOOR_Z + 9), walk: 2.2, pose: (_t, moving) => moving ? WALK(1) : STILL,
    })
    if (cast.godfather) this.actor('man', figureColors('man', hash(cast.godfather)), {
      role: 'Padrinho', label: `${cast.godfather} · padrinho`, to: new THREE.Vector2(-1.2, DOOR_Z + 2.75),
      from: new THREE.Vector2(-2.6, DOOR_Z + 9), delay: 0.2, walk: 2.3, pose: (_t, moving) => moving ? WALK(2) : STILL,
    })
    if (cast.godmother) this.actor('woman', figureColors('woman', hash(cast.godmother)), {
      role: 'Madrinha', label: `${cast.godmother} · madrinha`, to: new THREE.Vector2(-1.85, DOOR_Z + 3.1),
      from: new THREE.Vector2(-3.4, DOOR_Z + 9.5), delay: 0.35, walk: 2.3, pose: (_t, moving) => moving ? WALK(3) : STILL,
    })
    // O padre ergue a mão sobre o bebê enquanto a água cai.
    const priest = this.actors[0]
    priest.pose = (t, moving) => moving ? WALK(0) : t > 4.2 && t < 6.6 ? BLESS(t) : t > 3 ? SPEAK : STILL
    for (let i = 0; i < 3; i++) this.witness(seed, i, null)
    this.drops = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.035, 0),
      new THREE.MeshBasicMaterial({ color: '#7fb6e6', transparent: true, opacity: 0.9 }), 10)
    this.drops.count = 0
    this.group.add(this.drops)
    // Pia batismal de pedra ao lado do padre.
    const stone = new THREE.MeshLambertMaterial({ color: '#cfc8bb', flatShading: true })
    const basin = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.22, 0.28, 8), stone)
    basin.position.set(-0.9, 0.95, DOOR_Z + 1.6)
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.18, 0.82, 8), stone)
    foot.position.set(-0.9, 0.41, DOOR_Z + 1.6)
    const water = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.27, 0.02, 8), new THREE.MeshLambertMaterial({ color: '#8fbfe6' }))
    water.position.set(-0.9, 1.08, DOOR_Z + 1.6)
    for (const mesh of [basin, foot, water]) { mesh.castShadow = true; this.group.add(mesh) }
  }

  private stageMarriage(seed: number) {
    const cast = this.event.cast ?? {}
    const [a, b] = cast.spouses ?? []
    this.priest(seed, 2.8)
    // Os dois chegam juntos, de mãos dadas, pela nave do largo.
    const hands = (phase: number) => (t: number, moving: boolean): Pose =>
      moving ? { mode: 0, amp: 0.12, freq: 3, phase } : { mode: 0, amp: 0.06, freq: 1.2, phase: phase + t * 0 }
    this.actor('man', figureColors('man', hash(a?.name ?? 'noivo') + seed), {
      role: 'Noivo', label: a?.name ? `${a.name} · noivo` : 'Noivo', to: new THREE.Vector2(-0.27, DOOR_Z + 2.3),
      from: new THREE.Vector2(-0.27, DOOR_Z + 10), walk: 3, pose: hands(0),
    })
    this.actor('woman', figureColors('woman', hash(b?.name ?? 'noiva') + seed), {
      role: 'Noiva', label: b?.name ? `${b.name} · noiva` : 'Noiva', to: new THREE.Vector2(0.27, DOOR_Z + 2.3),
      from: new THREE.Vector2(0.27, DOOR_Z + 10), walk: 3, pose: hands(Math.PI),
    })
    // Mãos dadas: um ponto de pele entre as mãos de dentro.
    const skin = new THREE.Mesh(new THREE.IcosahedronGeometry(0.06, 0), new THREE.MeshLambertMaterial({ color: '#e2b796', flatShading: true }))
    skin.userData.follow = [this.actors[1], this.actors[2]]
    this.tilters.push(skin)
    this.group.add(skin)
    const named = cast.witnesses ?? []
    for (let i = 0; i < 3; i++) this.witness(seed, i, named[i] ? `${named[i]} · testemunha` : null)
    this.petals = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.14, 0.1),
      new THREE.MeshBasicMaterial({ color: '#e98aa3', side: THREE.DoubleSide }), 40)
    this.petals.count = 0
    this.group.add(this.petals)
  }

  private stageDeath(seed: number) {
    const cast = this.event.cast ?? {}
    this.priest(seed, 3)
    // Caixão sobre dois cavaletes, com cruz na tampa e duas velas.
    const wood = new THREE.MeshLambertMaterial({ color: '#4a3326', flatShading: true })
    const coffin = new THREE.Group()
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.42, 0.6), wood)
    body.position.y = 0.86
    const lid = new THREE.Mesh(new THREE.BoxGeometry(1.95, 0.08, 0.66), new THREE.MeshLambertMaterial({ color: '#3a271c', flatShading: true }))
    lid.position.y = 1.11
    const gold = new THREE.MeshLambertMaterial({ color: '#c8a24a' })
    const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.02, 0.07), gold)
    crossV.position.set(0.15, 1.16, 0)
    const crossH = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.02, 0.3), gold)
    crossH.position.set(0.28, 1.16, 0)
    coffin.add(body, lid, crossV, crossH)
    for (const x of [-0.7, 0.7]) {
      const trestle = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.65, 0.55), wood)
      trestle.position.set(x, 0.33, 0)
      coffin.add(trestle)
    }
    for (const x of [-1.25, 1.25]) {
      const candle = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.9, 6), new THREE.MeshLambertMaterial({ color: '#efe8d6' }))
      candle.position.set(x, 0.45, 0)
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.1, 6), new THREE.MeshBasicMaterial({ color: '#ffb347' }))
      flame.position.set(x, 0.96, 0)
      flame.userData.flame = true
      coffin.add(candle, flame)
    }
    coffin.position.set(0, 0, DOOR_Z + 2.3)
    coffin.traverse(o => { (o as THREE.Mesh).castShadow = true })
    this.group.add(coffin)
    this.tilters.push(coffin)
    const deceased = cast.deceased?.name
    if (deceased) {
      const tag = new THREE.Object3D()
      tag.position.set(0, 1.5, DOOR_Z + 2.3)
      tag.userData.label = `${deceased} †`
      this.tilters.push(tag)
    }
    const mourn = (t: number) => t > 6 && t < 8.4 ? Math.sin(Math.PI * clamp01((t - 6) / 2.4)) * 0.28 : 0
    if (cast.informant) {
      const informant = this.actor('man', figureColors('man', hash(cast.informant)), {
        role: 'Declarante', label: `${cast.informant} · declarante`, to: new THREE.Vector2(-1.2, DOOR_Z + 3.3),
        from: new THREE.Vector2(-3, DOOR_Z + 11), walk: 2.6, face: Math.PI - 0.5, pose: (_t, moving) => moving ? WALK(4) : STILL,
      })
      informant.bow = mourn
    }
    for (let i = 0; i < 3; i++) this.witness(seed, i, null, (['oldWoman', 'man', 'woman'] as FigureKind[])[i]).bow = mourn
  }

  /** Etiqueta do falecido (sem boneco). */
  private addExtras(_seed: number) {
    const tag = this.tilters.find(o => o.userData.label)
    if (tag) {
      const fake = this.actor('man', figureColors('man', 1), { role: 'Falecido', label: tag.userData.label, to: new THREE.Vector2(0, DOOR_Z + 2.3) })
      fake.batch.mesh.visible = false
      fake.head = 0.9
    }
  }

  // --------------------------------------------------------------- animação

  /** t = segundos desde o início. Devolve false quando a cena terminou. */
  update(t: number, project: (p: THREE.Vector3) => { x: number; y: number } | null): boolean {
    for (const actor of this.actors) {
      const k = actor.walk ? clamp01((t - actor.delay) / actor.walk) : 1
      const moving = k > 0 && k < 1
      actor.pos.lerpVectors(actor.from, actor.to, smooth(k))
      if (moving) {
        const dx = actor.to.x - actor.from.x, dz = actor.to.y - actor.from.y
        actor.heading = Math.atan2(dx, dz)
      } else {
        // Vira devagar para o lado certo ao chegar.
        let diff = actor.face - actor.heading
        diff = Math.atan2(Math.sin(diff), Math.cos(diff))
        actor.heading += diff * 0.15
      }
      const pose = actor.pose(t, moving)
      actor.batch.attrs.iAnim.setXYZW(0, pose.phase, pose.amp, pose.freq, pose.mode)
      actor.batch.attrs.iAnim.needsUpdate = true
      const bob = moving ? Math.abs(Math.sin(t * pose.freq + pose.phase)) * 0.022 : 0
      this.tmpQuat.setFromAxisAngle(this.up, actor.heading)
      const bow = actor.bow?.(t) ?? 0
      if (bow) this.tmpQuat.multiply(this.tmpBow.setFromAxisAngle(this.side, bow))
      this.tmpMatrix.compose(this.tmpVec.set(actor.pos.x, bob, actor.pos.y), this.tmpQuat, this.one)
      actor.batch.mesh.setMatrixAt(0, this.tmpMatrix)
      actor.batch.mesh.instanceMatrix.needsUpdate = true
    }
    if (this.baby) {
      // No colo da mãe: à frente do peito, na altura das mãos.
      const mother = this.baby.mother
      const local = new THREE.Vector3(0, 1.18, 0.30).applyAxisAngle(this.up, mother.heading)
      this.tmpQuat.setFromAxisAngle(this.up, mother.heading)
      this.tmpMatrix.compose(this.tmpVec.set(mother.pos.x + local.x, local.y, mother.pos.y + local.z), this.tmpQuat, this.one)
      this.baby.batch.mesh.setMatrixAt(0, this.tmpMatrix)
      this.baby.batch.mesh.instanceMatrix.needsUpdate = true
      if (this.drops) {
        // Água: da mão erguida do padre até a cabeça do bebê, entre 4,6 s e 6,4 s.
        const start = new THREE.Vector3(PRIEST.x + 0.28, 1.75, PRIEST.y + 0.45)
        const end = new THREE.Vector3(mother.pos.x + local.x + 0.12, 1.2, mother.pos.y + local.z)
        let count = 0
        for (let i = 0; i < 10; i++) {
          const f = (t - 4.6 - i * 0.16) / 0.55
          if (t < 4.6 || t > 6.6 || f < 0 || f > 1) continue
          this.tmpVec.lerpVectors(start, end, f)
          this.tmpVec.y -= Math.sin(f * Math.PI) * -0.05
          this.tmpMatrix.compose(this.tmpVec, this.tmpQuat.identity(), this.one)
          this.drops.setMatrixAt(count++, this.tmpMatrix)
        }
        this.drops.count = count
        this.drops.instanceMatrix.needsUpdate = true
      }
    }
    for (const object of this.tilters) {
      if (object.userData.follow) {
        const [a, b] = object.userData.follow as Actor[]
        object.position.set((a.pos.x + b.pos.x) / 2, 0.83, (a.pos.y + b.pos.y) / 2 + 0.02)
      }
      object.traverse(o => { if (o.userData.flame) o.scale.setScalar(1 + Math.sin(t * 13 + o.position.x) * 0.15) })
    }
    if (this.petals) {
      // Pétalas sobre os noivos no fim.
      let count = 0
      if (t > 6.8) {
        for (let i = 0; i < 40; i++) {
          const life = ((t - 6.8) * 0.55 + i * 0.037) % 1
          const angle = i * 2.399
          this.tmpVec.set(Math.cos(angle) * (0.4 + (i % 7) * 0.12), 3 - life * 2.8, DOOR_Z + 2.3 + Math.sin(angle) * (0.4 + (i % 5) * 0.12))
          this.tmpQuat.setFromEuler(new THREE.Euler(t * 2 + i, i, t + i * 0.5))
          this.tmpMatrix.compose(this.tmpVec, this.tmpQuat, this.one)
          this.petals.setMatrixAt(count++, this.tmpMatrix)
        }
      }
      this.petals.count = count
      this.petals.instanceMatrix.needsUpdate = true
    }
    // Nomes sobre as cabeças.
    this.actors.forEach((actor, index) => {
      const el = this.labelEls[index]
      if (!el || !actor.label) return
      // Alturas alternadas para os nomes de quem está lado a lado não se sobreporem.
      const screen = project(new THREE.Vector3(actor.pos.x, actor.head + 0.3 + (index % 3) * 0.32, actor.pos.y))
      el.hidden = !screen || t < actor.delay + actor.walk * 0.6
      if (screen) el.style.transform = `translate(${screen.x}px, ${screen.y}px) translate(-50%, -100%)`
    })
    return t < CEREMONY_SECONDS
  }

  dispose() {
    this.group.traverse(object => {
      const mesh = object as THREE.Mesh
      if (mesh.geometry && ![...geometryCache.values()].includes(mesh.geometry)) mesh.geometry.dispose()
      const material = mesh.material as THREE.Material | undefined
      if (material && material !== this.material) material.dispose()
    })
    this.group.removeFromParent()
    this.labels.replaceChildren()
  }
}
