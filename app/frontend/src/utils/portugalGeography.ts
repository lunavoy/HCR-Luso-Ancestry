import type { FeatureCollection } from 'geojson'

const geometryRequests = new Map<string, Promise<FeatureCollection>>()

export function loadPortugalGeometry(file: string): Promise<FeatureCollection> {
  let request = geometryRequests.get(file)
  if (!request) {
    request = fetch(`/geo/${file}`).then(async response => {
      if (!response.ok) throw new Error('Não foi possível carregar os limites deste território.')
      const geometry = await response.json() as FeatureCollection
      if (geometry.type !== 'FeatureCollection' || !Array.isArray(geometry.features)) {
        throw new Error('Os limites deste território estão indisponíveis.')
      }
      return geometry
    }).catch(error => {
      geometryRequests.delete(file)
      throw error
    })
    geometryRequests.set(file, request)
  }
  return request
}
