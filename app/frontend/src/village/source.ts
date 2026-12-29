import { requestApi } from '../services/dataService'
import type { HistoricalLink } from '../services/historicalService'
import type {
  CemeteryInfo, HouseInfo, ParishInfo, VillageChunk, VillageManifest, VillagePersonEvent, VillagePlace, VillageProgress,
  VillageSource, VillageStats, VillageSummary,
} from './types'

export async function listVillagePlaces(): Promise<{ villages: VillagePlace[]; unplaced_persons: number; progress: VillageProgress }> {
  return await requestApi('/village/places') as { villages: VillagePlace[]; unplaced_persons: number; progress: VillageProgress }
}

/** Dados reais do acervo. Chunks pedidos sob demanda, com cache LRU. */
export class ApiVillageSource implements VillageSource {
  private cache = new Map<string, Promise<VillageChunk>>()
  readonly placeId: string
  private maxCached: number
  constructor(placeId: string, maxCached = 96) {
    this.placeId = placeId
    this.maxCached = maxCached
  }

  manifest() {
    return requestApi(`/village/${encodeURIComponent(this.placeId)}/manifest`) as Promise<VillageManifest>
  }

  chunk(cx: number, cz: number, year?: number) {
    const key = `${cx},${cz},${year ?? ''}`
    const hit = this.cache.get(key)
    if (hit) {
      this.cache.delete(key)
      this.cache.set(key, hit)
      return hit
    }
    const query = year === undefined ? '' : `?year=${year}`
    const request = (requestApi(`/village/${encodeURIComponent(this.placeId)}/chunk/${cx}/${cz}${query}`) as Promise<VillageChunk>)
      .catch(error => { this.cache.delete(key); throw error })
    this.cache.set(key, request)
    while (this.cache.size > this.maxCached) this.cache.delete(this.cache.keys().next().value!)
    return request
  }

  async personEvents(personId: string) {
    return (await this.personHistory(personId)).events
  }

  personHistory(personId: string): Promise<{ events: VillagePersonEvent[]; historical_evidence?: HistoricalLink[] }> {
    return requestApi(`/village/${encodeURIComponent(this.placeId)}/person/${encodeURIComponent(personId)}`)
  }

  summary() { return requestApi(`/village/${encodeURIComponent(this.placeId)}/summary`) as Promise<VillageSummary> }
  stats() { return requestApi(`/village/${encodeURIComponent(this.placeId)}/stats`) as Promise<VillageStats> }
  parish() { return requestApi(`/village/${encodeURIComponent(this.placeId)}/parish`) as Promise<ParishInfo> }
  cemetery() { return requestApi(`/village/${encodeURIComponent(this.placeId)}/cemetery`) as Promise<CemeteryInfo> }
  house(houseId: string, year?: number) {
    const query = new URLSearchParams({ id: houseId })
    if (year !== undefined) query.set('year', String(year))
    return requestApi(`/village/${encodeURIComponent(this.placeId)}/house?${query}`) as Promise<HouseInfo>
  }
}
