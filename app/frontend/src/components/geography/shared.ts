import { geoArea } from 'd3-geo'
import type { Feature, GeoJSON, Geometry, Position } from 'geojson'
import type { OrganizationHierarchy, Place, PlaceRelationship } from '../../types/domain'

export type TimeMode = 'vigente' | 'pre2013' | 'linha'
export type GeoTab = 'atlas' | 'catalogo' | 'ficha' | 'cadastro' | 'registar'
export type RegistrySection = 'lugares' | 'paroquias' | 'cemiterios'

export const PRE_REFORMA_YEAR = 2012

export const kindLabel: Record<string, string> = {
  regiao_atual: 'Região autónoma', distrito_atual: 'Distrito atual', distrito: 'Distrito histórico',
  concelho_atual: 'Concelho atual', concelho: 'Concelho histórico',
  freguesia_atual: 'Freguesia atual', freguesia: 'Freguesia histórica',
  paroquia: 'Paróquia eclesiástica', aldeia: 'Aldeia', lugar: 'Lugar',
  quinta: 'Quinta', casal: 'Casal', sitio: 'Sítio', toponimo: 'Topónimo histórico',
  igreja: 'Igreja', cemiterio: 'Cemitério', outro: 'Outro',
}

export const statusLabel: Record<string, string> = {
  active: 'Em vigor', extinct: 'Extinta por lei', unida: 'Unida',
  historical: 'Histórica', unknown: 'Situação por verificar',
}

/** Badge do breadcrumb/painel: oficial CAOP, extinta/agregada ou dependente. */
export function unitBadge(place: Place): 'caop' | 'unida' | 'extinta' | 'historica' | 'dependente' | null {
  if (place.kind.endsWith('_atual')) return 'caop'
  if (['distrito', 'concelho', 'freguesia'].includes(place.kind)
    && place.administrative_status === 'unida') return 'unida'
  if (['distrito', 'concelho', 'freguesia'].includes(place.kind)
    && place.administrative_status === 'historical') return 'historica'
  if (['distrito', 'concelho', 'freguesia'].includes(place.kind)
    && (place.administrative_status === 'extinct' || place.valid_to)) return 'extinta'
  if (place.kind === 'paroquia' || place.kind === 'cemiterio') return null
  if (place.parent_id || place.freguesia_code || place.concelho_code || place.distrito_code) return 'dependente'
  return null
}

export const badgeLabel: Record<string, string> = {
  caop: 'CAOP', unida: 'Unida', extinta: 'Extinta', historica: 'Situação por verificar',
   dependente: 'Dependente',
}

function orientPolygon(rings: Position[][]): Position[][] {
  return rings.map((ring, index) => {
    // D3 uses clockwise exteriors for polygons smaller than a hemisphere.
    const clockwise = geoArea({ type: 'Polygon', coordinates: [ring] }) <= 2 * Math.PI
    return clockwise === (index === 0) ? ring : [...ring].reverse()
  })
}

function orientGeometry(geometry: Geometry): Geometry {
  if (geometry.type === 'Polygon') return { ...geometry, coordinates: orientPolygon(geometry.coordinates) }
  if (geometry.type === 'MultiPolygon') return { ...geometry, coordinates: geometry.coordinates.map(orientPolygon) }
  if (geometry.type === 'GeometryCollection') return { ...geometry, geometries: geometry.geometries.map(orientGeometry) }
  return geometry
}

export function geometryFeatures(geojson: GeoJSON, place: Place): Feature[] {
   const features: Feature[] = geojson.type === 'FeatureCollection'
     ? geojson.features
     : geojson.type === 'Feature'
       ? [geojson]
       : [{ type: 'Feature', geometry: geojson, properties: {} }]
   return features.map((feature, index) => ({
     ...feature,
     geometry: feature.geometry && orientGeometry(feature.geometry),
     properties: {
       ...(feature.properties ?? {}),
       code: place.freguesia_code ?? place.concelho_code ?? place.distrito_code ?? '',
       name: place.name,
       place_id: place.id,
       geometry_index: index,
     },
   }))
}

export function yearOf(value?: string | null): number | null {
  if (!value) return null
  const match = value.trim().match(/(\d{3,4})/)
  return match ? Number(match[1]) : null
}

/** Relações "pertence a" vigentes num dado ano (recorte histórico). */
export function periodParentLinks(data: OrganizationHierarchy, year: number): PlaceRelationship[] {
  return data.relationships.filter(row => row.relationship_type === 'administrative_parent'
    && row.valid_from_year != null && row.valid_from_year <= year
    && (row.valid_to_year == null || row.valid_to_year >= year))
}

export interface TerritoryIndex {
  byId: Map<string, Place>
  /** Cadeia atual (vigente) de unidades que contêm `place`, do topo à folha. */
  currentChain(place: Place): Place[]
  /** Cadeia no ano `asOf` quando definido; senão a atual. */
  chainAt(place: Place, asOf: number | null): Place[]
  /** Filhos diretos de `place` no recorte temporal. */
  childrenOf(place: Place, asOf: number | null): Place[]
  /** Lugares dependentes (aldeias, lugares, topónimos) contidos na unidade. */
  dependentsOf(place: Place): Place[]
}

export function buildTerritoryIndex(data: OrganizationHierarchy): TerritoryIndex {
  const byId = new Map(data.places.map(place => [place.id, place]))
  const places = data.places

  const civilByCode = new Map<string, Place>()
  const successorsBySubject = new Map<string, PlaceRelationship[]>()
  for (const place of places) {
    const code = place.kind === 'freguesia_atual' ? place.freguesia_code
      : place.kind === 'concelho_atual' ? place.concelho_code
        : ['distrito_atual', 'regiao_atual'].includes(place.kind) ? place.distrito_code : null
    if (code) civilByCode.set(code, place)
  }
  for (const link of data.relationships) {
    if (link.relationship_type !== 'administrative_successor') continue
    const rows = successorsBySubject.get(link.subject_place_id) ?? []
    rows.push(link)
    successorsBySubject.set(link.subject_place_id, rows)
  }

  const isDependent = (place: Place) =>
    !['distrito', 'concelho', 'freguesia', 'regiao_atual', 'distrito_atual',
      'concelho_atual', 'freguesia_atual'].includes(place.kind)

  const successorOf = (place: Place, year: number | null): Place | undefined => {
    if (place.kind !== 'freguesia') return undefined
    const link = successorsBySubject.get(place.id)?.find(row => row.valid_from_year != null && row.valid_from_year >= 2013
      && (year == null || (row.valid_from_year <= year
        && (row.valid_to_year == null || row.valid_to_year >= year))))
    const successor = link ? byId.get(link.target_place_id) : undefined
    return successor?.kind === 'freguesia_atual' ? successor : undefined
  }

  const parentAt = (place: Place, links: Map<string, PlaceRelationship> | null, year: number | null): Place | undefined => {
    const link = links?.get(place.id)
    if (link) return byId.get(link.target_place_id)
    if (place.parent_id) {
      const parent = byId.get(place.parent_id)
      return parent && isDependent(place) ? successorOf(parent, year) ?? parent : parent
    }
    // Unidade histórica sem parent_id: resolve pelo código CAOP da unidade atual que a contém.
    const codes = place.kind.startsWith('freguesia') ? [place.concelho_code, place.distrito_code]
      : place.kind.startsWith('concelho') ? [place.distrito_code]
        : ['distrito', 'distrito_atual', 'regiao_atual'].includes(place.kind) ? []
          : [place.freguesia_code, place.concelho_code, place.distrito_code]
    for (const code of codes) {
      const owner = code ? civilByCode.get(code) : undefined
      if (owner) return owner
    }
    return undefined
  }

  const chain = (place: Place, links: Map<string, PlaceRelationship> | null, year: number | null): Place[] => {
    const trail: Place[] = []
    const seen = new Set<string>([place.id])
    let current: Place | undefined = place
    while (current && trail.length < 6) {
      trail.unshift(current)
      const parent = parentAt(current, links, year)
      if (!parent || seen.has(parent.id)) break
      seen.add(parent.id)
      current = parent
    }
    return trail
  }

  const linksCache = new Map<number, Map<string, PlaceRelationship>>()
  const linksFor = (asOf: number | null) => {
    if (asOf == null) return null
    if (!linksCache.has(asOf)) {
      const links = periodParentLinks(data, asOf)
      linksCache.set(asOf, new Map(links.map(link => [link.subject_place_id, link])))
    }
    return linksCache.get(asOf) ?? null
  }

  return {
    byId,
    currentChain: place => chain(place, null, null),
    chainAt: (place, asOf) => chain(place, linksFor(asOf), asOf),
    childrenOf(place, asOf) {
      const links = linksFor(asOf)
      return places.filter(item => parentAt(item, links, asOf)?.id === place.id
        || (!links && item.parent_id === place.id))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt'))
    },
    dependentsOf(place) {
      return places.filter(item => item.id !== place.id
        && !item.kind.endsWith('_atual') && !['distrito', 'concelho', 'freguesia', 'paroquia', 'cemiterio', 'regiao_atual', 'outro'].includes(item.kind)
        && (item.parent_id === place.id
          || parentAt(item, null, null)?.id === place.id
          || (place.kind.endsWith('_atual') && item.freguesia_code && item.freguesia_code === place.freguesia_code)
          || (!place.kind.endsWith('_atual') && item.parent_id === place.id))).sort((a, b) => a.name.localeCompare(b.name, 'pt'))
    },
  }
}
