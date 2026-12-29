import type { Place } from './domain'

/** Ordenação heráldica (texto oficial) e imagens referenciadas na origem, com crédito. */
export interface PlaceHeraldry {
  place_id?: string
  source_url: string
  source_name: string
  kind?: 'freguesia' | 'concelho'
  orago: string
  seat: string
  area_km2: number | null
  arms_image_url: string | null
  arms_blazon: string
  flag_image_url: string | null
  flag_blazon: string
  opinion_date: string | null
  assembly_date: string | null
  publication: string
  publication_date: string | null
  dgal_registry: string
  creation_act: string
  merged_from: string[]
  has_official_arms: boolean
  retrieved_at?: string
  credit: { name: string; url: string }
}

export interface PlaceWikipedia {
  url: string
  title: string
  extract: string
  revision_id: number | null
  language: string
  license: string
  retrieved_at?: string
}

export interface PlaceCollectionSummary {
  id: string
  title: string
  subtitle: string
  book_type: string
  is_private: boolean
  books: number
  pages: number
  period: string
}

export interface PlaceProfile {
  place: Place
  heraldry: PlaceHeraldry | null
  wikipedia: PlaceWikipedia | null
  collections: PlaceCollectionSummary[]
}

export interface AreaProfile { code: string; entries: PlaceProfile[] }

export interface MapHeraldryEntry { place_id: string; name: string; kind: string; status?: string; arms_image_url: string }
export type MapHeraldry = Record<string, MapHeraldryEntry[]>

export interface HeraldryPreview { heraldry: PlaceHeraldry; candidates: Place[] }
