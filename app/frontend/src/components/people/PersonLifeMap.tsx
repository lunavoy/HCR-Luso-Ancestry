import { useMemo } from 'react'
import { geoCentroid } from 'd3-geo'
import type { Feature } from 'geojson'
import type { PersonLifeEvent } from '../../types/domain'
import { AtlasMap, type AtlasPoint } from '../geography/AtlasMap'
import { boundaryCode, boundaryName, normalizeTerritoryName, useBoundaryFiles } from '../geography/territorialBoundaries'
import '../geography/geography.css'

function territory(event: PersonLifeEvent) {
  const l = event.location
  if (!l) return
  const code = l.freguesia_code || l.concelho_code || l.distrito_code
  if (!code) return
  const historic = !l.kind.endsWith('_atual') && (event.year ?? 0) < 2013
  const district = code.slice(0,2)
  const region = /^(20|4)/.test(code) ? 'acores' : /^3/.test(code) ? 'madeira' : 'continente'
  const file = code.length === 6 ? historic ? `pre2013/${district}.geojson` : `freguesias/${code.slice(0,4)}.geojson`
    : code.length === 4 ? `concelhos/${district}.geojson` : `distritos/${region}.geojson`
  return {code,file,name:l.freguesia_name || l.name}
}

export function PersonLifeMap({events, active, onSelect}: {
  events: PersonLifeEvent[]; active:number; onSelect(event:PersonLifeEvent):void
}) {
  const files = useMemo(() => [...new Set(events.flatMap(e => territory(e)?.file ?? []))], [events])
  const data = useBoundaryFiles(files)
  const model = useMemo(() => {
    const features = new Map<string, Feature>()
    const focus: Feature[] = []
    const points: AtlasPoint[] = []
    const names = new Map<string,string>()
    const approximate: string[] = []
    const all = data?.collections ?? []
    events.forEach((event,i) => {
      if (active >= 0 && i !== active) return
      const l = event.location
      if (!l) return
      const target = territory(event)
      const candidates = target && all[files.indexOf(target.file)]?.features
      const feature = target && candidates && (
        candidates.find(f => boundaryCode(f).slice(0,4) === target.code.slice(0,4)
          && normalizeTerritoryName(boundaryName(f)) === normalizeTerritoryName(target.name))
        ?? candidates.find(f => boundaryCode(f) === target.code))
      const exact = l.longitude != null && l.latitude != null
      if (!feature && !exact) return
      const coordinates: [number,number] = exact ? [l.longitude!,l.latitude!] : geoCentroid(feature!)
      if (feature) {
        features.set(boundaryCode(feature),feature)
        focus.push(feature)
      } else {
        const [x,y] = coordinates
        focus.push({type:'Feature',properties:{},geometry:{type:'MultiPoint',coordinates:[[x-.025,y-.02],[x+.025,y+.02]]}})
      }
      if (!exact && l.freguesia_name && l.name !== l.freguesia_name) approximate.push(l.name+' · posição aproximada em '+l.freguesia_name)
      const key = coordinates.join(',')
      names.set(event.id,key)
      points.push({id:event.id,ordinal:i+1,caption:l.name,coordinates,
        name:`${i+1}. ${event.label} · ${l.label}`,onSelect:()=>onSelect(event)})
    })
    for (const point of points) {
      const same = points.filter(p => names.get(p.id) === names.get(point.id))
      point.offset = (same.indexOf(point)-(same.length-1)/2)*30
      if (same.length > 1 && same[0] !== point) point.caption = undefined
    }
    const areas = new Map(features)
    for (const collection of all) for (const f of collection.features) {
      if (!areas.has(boundaryCode(f))) areas.set(boundaryCode(f),f)
    }
    return {points,focus,approximate,areas:[...areas].map(([key,feature])=>({
      key,feature,name:boundaryName(feature),context:true,selected:features.has(key)
    }))}
  },[data,files,events,active,onSelect])
  if (!model.points.length && (!files.length || data)) return <p className="person-life-empty">{data?.error || 'Sem localização disponível para o mapa.'}</p>
  return <div className="life-atlas">
    <AtlasMap areas={model.areas} points={model.points} focus={model.focus} detailFocus
      label="Locais dos eventos" status={!data && files.length ? 'Carregando mapa…' : undefined} />
    {!!model.approximate.length && <small>{[...new Set(model.approximate)].join(' · ')}</small>}
  </div>
}
