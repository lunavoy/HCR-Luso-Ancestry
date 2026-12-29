// Só desenvolvimento: população FICTÍCIA para as prévias em src/dev. Não é usada pela aplicação.
import { hashString, mulberry32, pick, type Rng } from '../village/geometry'
import { spiralChunk } from '../village/layout'
import type {
  CemeteryInfo, HouseInfo, HousePerson, ManifestChunk, ParishInfo, VillageChunk, VillageHouse, VillageManifest, VillagePerson,
  VillageSource, VillageStats, VillageSummary,
} from '../village/types'

// ---------------------------------------------------------------------------
// Teste de carga: população FICTÍCIA gerada no navegador, para medir o
// desempenho com milhares de personagens. Nada disto vem do acervo nem é
// gravado; a interface identifica o modo como simulação.
// ---------------------------------------------------------------------------

const MALE = ['José', 'Manuel', 'António', 'João', 'Francisco', 'Joaquim', 'Domingos', 'Luís', 'Bernardino', 'Abílio', 'Agostinho', 'Albino', 'Alfredo', 'Armando', 'Custódio', 'Delfim', 'Ernesto', 'Fernando', 'Hermínio', 'Jacinto']
const FEMALE = ['Maria', 'Ana', 'Rosa', 'Teresa', 'Joaquina', 'Rita', 'Emília', 'Albertina', 'Amélia', 'Aurora', 'Belmira', 'Conceição', 'Deolinda', 'Felismina', 'Glória', 'Isabel', 'Laurinda', 'Lucinda', 'Olívia', 'Piedade']
const SURNAMES = ['Carreiro', 'Pereira', 'Teixeira', 'Gonçalves', 'Moura', 'Morais', 'Rodrigues', 'Fernandes', 'Alves', 'Pinto', 'Machado', 'Sousa', 'Correia', 'Lopes', 'Ferreira', 'Barros', 'Carvalho', 'Fontes']

interface DemoWorld { manifest: VillageManifest; chunks: Map<string, VillageChunk> }

function generateDemo(population: number, slotsCenter: number, slotsPerChunk: number, chunkSize: number): DemoWorld {
  const rng: Rng = mulberry32(hashString(`demo:${population}`))
  const houses: VillageHouse[] = []
  let total = 0
  let personSeq = 0
  const make = (sex: 'M' | 'F', birth: number, surname: string, household: string): VillagePerson => {
    const id = `demo-${++personSeq}`
    const death = rng() < 0.6 ? birth + 35 + Math.floor(rng() * 55) : null
    return {
      id, name: `${pick(rng, sex === 'M' ? MALE : FEMALE)} ${surname}`, sex, sex_estimated: false,
      birth_year: birth, death_year: death, end_year: death ?? birth + 80, end_estimated: death === null,
      verified: false, appearances: 0, seed: hashString(id), household, relations: [],
    }
  }
  while (total < population) {
    const index = houses.length
    const household = `demo-h${index}`
    const surname = pick(rng, SURNAMES)
    const founded = 1840 + Math.floor(rng() * 90)
    const father = make('M', founded, surname, household)
    const mother = make('F', founded + Math.floor(rng() * 6) - 2, pick(rng, SURNAMES), household)
    father.relations.push({ id: mother.id, name: mother.name, kind: 'spouse' })
    mother.relations.push({ id: father.id, name: father.name, kind: 'spouse' })
    const members = [father, mother]
    const children = 1 + Math.floor(rng() * 5)
    for (let c = 0; c < children; c++) {
      const child = make(rng() < 0.5 ? 'M' : 'F', founded + 22 + c * 2 + Math.floor(rng() * 3), surname, household)
      child.mother_id = mother.id
      for (const parent of [father, mother]) {
        child.relations.push({ id: parent.id, name: parent.name, kind: 'parent' })
        parent.relations.push({ id: child.id, name: child.name, kind: 'child' })
      }
      for (const sibling of members.slice(2)) {
        child.relations.push({ id: sibling.id, name: sibling.name, kind: 'sibling' })
        sibling.relations.push({ id: child.id, name: child.name, kind: 'sibling' })
      }
      members.push(child)
    }
    total += members.length
    houses.push({ id: household, slot: 0, members, locked_members: 0 })
  }
  const chunks = new Map<string, VillageChunk>()
  const manifestChunks = new Map<string, ManifestChunk>()
  houses.forEach((house, index) => {
    let cx = 0, cz = 0, slot = index
    if (index >= slotsCenter) {
      const rest = index - slotsCenter
      ;[cx, cz] = spiralChunk(1 + Math.floor(rest / slotsPerChunk))
      slot = rest % slotsPerChunk
    }
    house.slot = slot
    const key = `${cx},${cz}`
    if (!chunks.has(key)) chunks.set(key, { cx, cz, houses: [] })
    chunks.get(key)!.houses.push(house)
    const entry = manifestChunks.get(key) ?? { cx, cz, houses: 0, persons: 0, unlocked: 0 }
    entry.houses++
    entry.persons += house.members.length
    entry.unlocked += house.members.length
    manifestChunks.set(key, entry)
  })
  const manifest: VillageManifest = {
    place: { id: `demo-${population}`, name: `Vila de teste · ${population.toLocaleString('pt-PT')} pessoas`, kind: 'simulação', parents: ['Dados fictícios'] },
    chunk_size: chunkSize, slots_center: slotsCenter, slots_per_chunk: slotsPerChunk,
    chunks: [...manifestChunks.values()],
    population: { total, unlocked: total, houses: houses.length },
    year_min: 1840, year_max: 2010,
    progress: {
      confirmed_lines: 0, lines_per_character: 5, character_budget: null, lines_to_next: 0, admin: true,
      tiers: [
        { lines: 0, key: 'home', label: 'Viver em casa com a família', unlocked: true },
        { lines: 10, key: 'walk', label: 'Passear pelas ruas da vila', unlocked: true },
        { lines: 40, key: 'work', label: 'Trabalhar nos campos e nas lojas', unlocked: true },
        { lines: 120, key: 'talk', label: 'Conversar com família e vizinhos', unlocked: true },
        { lines: 300, key: 'mass', label: 'Missa de domingo na igreja', unlocked: true },
      ],
    },
  }
  return { manifest, chunks }
}

export class DemoVillageSource implements VillageSource {
  private world: DemoWorld
  constructor(population: number) {
    this.world = generateDemo(population, 0, 6, 48)
  }
  async manifest() { return this.world.manifest }
  async chunk(cx: number, cz: number) {
    // Latência artificial pequena: exercita o carregamento assíncrono.
    await new Promise(resolve => setTimeout(resolve, 30))
    return this.world.chunks.get(`${cx},${cz}`) ?? { cx, cz, houses: [] }
  }
  async personEvents() { return [] }

  private allPeople() {
    return [...this.world.chunks.values()].flatMap(chunk => chunk.houses.flatMap(house => house.members))
  }

  async summary(): Promise<VillageSummary> {
    const people = this.allPeople()
    return {
      persons: people.length,
      lifespans: people.filter(p => p.birth_year).map(p => [p.birth_year!, p.death_year ?? p.end_year]),
      events: 0, event_counts: { baptism: 0, marriage: 0, death: 0 },
      books: { total: 0, completed: 0, pages_total: 0, pages_completed: 0, percent: 0 },
      freguesia: { id: 'demo', name: 'Vila de teste' },
    }
  }

  async stats(): Promise<VillageStats> {
    return { freguesia: { id: 'demo', name: 'Vila de teste' }, persons: [], families: {}, events: [],
      books: { total: 0, completed: 0, pages_total: 0, pages_completed: 0, percent: 0 } }
  }

  async parish(): Promise<ParishInfo> {
    return {
      freguesia: { id: 'demo', name: 'Vila de teste' }, orago: null, orago_source: null,
      title: 'Freguesia de teste (dados fictícios)', events: [],
      counts: { baptism: 0, marriage: 0, death: 0 },
      books: { total: 0, completed: 0, pages_total: 0, pages_completed: 0, percent: 0 },
    }
  }

  async cemetery(): Promise<CemeteryInfo> {
    const buried = this.allPeople().filter(p => p.death_year).map(p => ({
      person_id: p.id, name: p.name, birth_year: p.birth_year, death_year: p.death_year, date: null,
      burial_place: null, record_id: null, source: 'dados fictícios',
    })).sort((a, b) => (a.death_year ?? 0) - (b.death_year ?? 0))
    return { freguesia: { id: 'demo', name: 'Vila de teste' }, title: 'Cemitério da vila de teste', buried }
  }

  async house(houseId: string): Promise<HouseInfo> {
    const house = [...this.world.chunks.values()].flatMap(c => c.houses).find(h => h.id === houseId)
    const pick = (p: VillagePerson): HousePerson => ({ id: p.id, name: p.name, sex: p.sex, birth_year: p.birth_year,
      death_year: p.death_year, end_year: p.end_year, end_estimated: p.end_estimated })
    const members = house?.members ?? []
    const surname = members[0]?.name.split(' ').at(-1) ?? ''
    return { id: houseId, family: `Família ${surname}`, members: members.map(pick), locked_members: 0, relatives: [] }
  }
}
