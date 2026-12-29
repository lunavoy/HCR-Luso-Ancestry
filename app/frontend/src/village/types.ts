import type { BirthEstimate, HistoricalDate } from '../utils/historicalDate'

// Tipos da Vila 3D. Espelham app/backend/app/api/village.py.

export type RelationKind = 'parent' | 'child' | 'spouse' | 'sibling' | 'godparent' | 'godchild'

export interface VillageRelation { id: string; name: string; kind: RelationKind }

export interface VillagePerson {
  id: string
  name: string
  sex: 'M' | 'F' | 'U'
  sex_from_role?: boolean
  sex_estimated: boolean
  birth_year: number | null
  /** Ano estimado para a linha do tempo. */
  birth_estimated?: boolean
  birth_date_detail?: HistoricalDate | null
  death_date_detail?: HistoricalDate | null
  birth_estimate?: BirthEstimate | null
  death_before?: string | null
  death_year: number | null
  /** Óbito documentado ou presunção (nascimento + 80), ver end_estimated. */
  end_year: number | null
  end_estimated: boolean
  verified: boolean
  /** Pessoa de um assento numa página onde você gravou trabalho. */
  helped?: boolean
  appearances: number
  seed: number
  household: string | null
  visitor?: boolean
  mother_id?: string | null
  priest?: boolean
  residence_name?: string | null
  relations: VillageRelation[]
}

export interface VillageHouse {
  id: string
  slot: number
  /** Sobrenome da família (do pai ou da mãe); nunca tirado do nome de um batizado. */
  family?: string | null
  members: VillagePerson[]
  /** Moradores que existem no acervo mas ainda não foram desbloqueados. */
  locked_members: number
}

export interface VillageChunk { cx: number; cz: number; houses: VillageHouse[]; visitors?: VillagePerson[] }

export interface VillageTier { lines: number; key: InteractionKey; label: string; unlocked: boolean }
export type InteractionKey = 'home' | 'walk' | 'work' | 'talk' | 'mass'

export interface VillageProgress {
  confirmed_lines: number
  lines_per_character: number
  character_budget: number | null
  lines_to_next: number
  admin: boolean
  tiers: VillageTier[]
}

export interface ManifestChunk { cx: number; cz: number; houses: number; persons: number; unlocked: number }

export interface VillageManifest {
  place: { id: string; name: string; kind: string | null; parents: string[] }
  chunk_size: number
  slots_center: number
  slots_per_chunk: number
  chunks: ManifestChunk[]
  population: { total: number; unlocked: number; houses: number }
  /** Moradores revelados pelo seu trabalho (ausente no modo de teste de carga). */
  helped?: { count: number; persons: { id: string; name: string; cx: number; cz: number }[] }
  year_min: number | null
  year_max: number | null
  household_change_years?: number[]
  documented_year?: number | null
  progress: VillageProgress
  /** Só no modo de teste de carga: dados fictícios, nunca do acervo. */
}

export interface VillagePlace {
  id: string
  name: string
  kind: string | null
  parent_name: string | null
  /** Freguesia do local (o próprio, ou o ascendente mais próximo). */
  freguesia: string | null
  persons: number
  houses: number
}

export interface VillagePersonEvent {
  year: number | null
  date_detail?: HistoricalDate | null
  label: string
  place: string | null
  record_id: string | null
  verified: boolean
}

/** Data lida do assento; campos ausentes ficam null (nada é inventado). */
export interface VillageDate { year: number | null; month: number | null; day: number | null; hour: number | null; minute: number | null }

export interface ParishEvent {
  record_id: string
  type: 'baptism' | 'marriage' | 'death'
  type_label: string
  label: string
  year: number | null
  date: VillageDate | null
  date_detail?: HistoricalDate | null
  date_text: string | null
  extra_dates: { label: string; date: VillageDate | null; date_detail?: HistoricalDate | null; text: string }[]
  verified: boolean
  book: string | null
  people: { name: string; role: string | null; person_id: string | null }[]
  burial_place: string | null
  /** Elenco confirmado no registro, usado na cena 3D do evento. */
  cast?: EventCast
}

export interface EventCast {
  priest?: string | null
  child?: { name: string | null; person_id: string | null; sex: 'M' | 'F' }
  father?: string | null
  mother?: string | null
  godfather?: string | null
  godmother?: string | null
  spouses?: { name: string | null; person_id: string | null }[]
  witnesses?: string[]
  deceased?: { name: string | null; person_id: string | null }
  informant?: string | null
}

export interface BooksProgress { total: number; completed: number; pages_total: number; pages_completed: number; percent: number }

export interface ParishInfo {
  freguesia: { id: string; name: string | null }
  orago: string | null
  orago_source: 'cadastro' | 'assento' | null
  title: string
  events: ParishEvent[]
  counts: Record<'baptism' | 'marriage' | 'death', number>
  books: BooksProgress
}

export interface BuriedPerson {
  person_id: string | null
  name: string
  birth_year: number | null
  death_year: number | null
  date: VillageDate | null
  burial_place: string | null
  record_id: string | null
  source: string
}

export interface CemeteryInfo { freguesia: { id: string; name: string | null }; title: string; buried: BuriedPerson[] }

export interface HousePerson {
  id: string
  name: string
  sex?: 'M' | 'F' | 'U'
  birth_year: number | null
  death_year: number | null
  end_year: number | null
  end_estimated: boolean
}

export interface HouseInfo {
  id: string
  family: string
  members: HousePerson[]
  locked_members: number
  relatives: (HousePerson & { lives_here: boolean; residence_known?: boolean; links: string[] })[]
}

export interface VillageStatsPerson {
  id: string
  name: string
  sex: 'F' | 'M' | 'U'
  sex_estimated: boolean
  birth_year: number | null
  birth_estimated: boolean
  death_year: number | null
  end_year: number | null
  end_estimated: boolean
  verified: boolean
  household: string | null
  residence_periods?: [number | null, string | null][]
  surname: string | null
  surname_inferred: boolean
}

export interface VillageStatsEvent {
  type: 'baptism' | 'marriage' | 'death'
  year: number | null
  month: number | null
  verified: boolean
  scribe: string | null
  transcribed: boolean
}

/** Estatísticas do local: todas as pessoas documentadas, iguais para qualquer nível. */
export interface VillageStats {
  freguesia: { id: string; name: string | null }
  persons: VillageStatsPerson[]
  families: Record<string, string | null>
  events: VillageStatsEvent[]
  books: BooksProgress
}

export interface VillageSummary {
  persons: number
  lifespans: [number, number | null][]
  events: number
  event_counts: Record<'baptism' | 'marriage' | 'death', number>
  books: BooksProgress
  freguesia: { id: string; name: string | null }
}

export interface VillageSource {
  manifest(): Promise<VillageManifest>
  chunk(cx: number, cz: number, year?: number): Promise<VillageChunk>
  personEvents(personId: string): Promise<VillagePersonEvent[]>
  personHistory?(personId: string): Promise<{ events: VillagePersonEvent[]; historical_evidence?: import('../services/historicalService').HistoricalLink[] }>
  summary(): Promise<VillageSummary>
  stats(): Promise<VillageStats>
  parish(): Promise<ParishInfo>
  cemetery(): Promise<CemeteryInfo>
  house(houseId: string, year?: number): Promise<HouseInfo>
}
