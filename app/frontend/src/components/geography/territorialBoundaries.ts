import { useEffect, useMemo, useState } from 'react'
import type { Feature, FeatureCollection } from 'geojson'
import type { Place } from '../../types/domain'
import { loadPortugalGeometry } from '../../utils/portugalGeography'
import { PRE_REFORMA_YEAR } from './shared'

const DGT = 'https://www.dgterritorio.gov.pt/atividades/cartografia/cartografia-tematica/caop'

export function boundaryEdition(year: number | null) {
  if (year === PRE_REFORMA_YEAR) return '2012.1'
  if (year === null || year === 2025) return '2025'
  return null
}

export function boundarySource(edition: '2012.1' | '2025') {
  return { url: DGT, label: `DGT · CAOP ${edition}` }
}

export const boundaryCode = (feature: Feature) => String(feature.properties?.code ?? '')
export const boundaryName = (feature: Feature) => String(feature.properties?.name ?? '')

export function normalizeTerritoryName(name: string) {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt').trim()
}

export function placeByBoundary(places: Place[], historical: boolean) {
  const byCode = new Map<string, Place[]>()
  const byMunicipalName = new Map<string, Place[]>()
  for (const place of places) {
    const code = place.kind.startsWith('freguesia') ? place.freguesia_code
      : place.kind.startsWith('concelho') ? place.concelho_code
        : ['distrito', 'distrito_atual', 'regiao_atual'].includes(place.kind) ? place.distrito_code : null
    if (!code) continue
    const entries = byCode.get(code) ?? []
    entries.push(place)
    byCode.set(code, entries)
    if (historical && place.kind === 'freguesia_atual') {
      const key = `${place.concelho_code}:${normalizeTerritoryName(place.name)}`
      const matches = byMunicipalName.get(key) ?? []
      matches.push(place)
      byMunicipalName.set(key, matches)
    }
  }
  return (feature: Feature) => {
    const code = boundaryCode(feature)
    const candidates = byCode.get(code) ?? []
    const current = candidates.find(place => place.kind.endsWith('_atual'))
    if (!historical || code.length < 6) return current
    const documented = candidates.find(place => place.kind === 'freguesia' && place.notes?.includes('Cont_AAd_CAOP20121'))
    if (documented) return documented
    const name = normalizeTerritoryName(boundaryName(feature))
    const matching = candidates.filter(place => normalizeTerritoryName(place.name) === name)
    const municipalMatches = byMunicipalName.get(`${code.slice(0, 4)}:${name}`) ?? []
    return matching.find(place => place.kind === 'freguesia' && place.valid_to?.startsWith('2013'))
      ?? matching.find(place => place.kind === 'freguesia_atual')
      ?? (municipalMatches.length === 1 ? municipalMatches[0] : undefined)
  }
}

export function useBoundaryFiles(files: string[]) {
  const key = files.join('|')
  const [result, setResult] = useState<{ key: string; collections: FeatureCollection[]; error?: string }>()
  useEffect(() => {
    if (!key) return
    let active = true
    Promise.all(key.split('|').map(loadPortugalGeometry)).then(
      collections => { if (active) setResult({ key, collections }) },
      (error: Error) => { if (active) setResult({ key, collections: [], error: error.message }) },
    )
    return () => { active = false }
  }, [key])
  return useMemo(() => result?.key === key ? result : undefined, [result, key])
}
