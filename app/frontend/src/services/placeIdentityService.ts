import type { AreaProfile, HeraldryPreview, MapHeraldry, PlaceHeraldry, PlaceProfile, PlaceWikipedia } from '../types/placeIdentity'
import { requestApi } from './dataService'

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export const placeIdentity = {
  profile: (placeId: string): Promise<PlaceProfile> => requestApi(`/places/${placeId}/profile`),
  area: (code: string): Promise<AreaProfile> => requestApi(`/map/areas/${code}/profile`),
  mapHeraldry: (): Promise<MapHeraldry> => requestApi('/map/heraldry'),
  resolveHeraldry: (url: string): Promise<HeraldryPreview> => requestApi('/heraldry/resolve', json('POST', { url })),
  saveHeraldry: (placeId: string, url: string): Promise<PlaceHeraldry> => requestApi(`/places/${placeId}/heraldry`, json('PUT', { url })),
  removeHeraldry: (placeId: string): Promise<void> => requestApi(`/places/${placeId}/heraldry`, { method: 'DELETE' }),
  resolveWikipedia: (url: string): Promise<PlaceWikipedia> => requestApi('/wikipedia/resolve', json('POST', { url })),
  saveWikipedia: (placeId: string, url: string): Promise<PlaceWikipedia> => requestApi(`/places/${placeId}/wikipedia`, json('PUT', { url })),
  removeWikipedia: (placeId: string): Promise<void> => requestApi(`/places/${placeId}/wikipedia`, { method: 'DELETE' }),
}
