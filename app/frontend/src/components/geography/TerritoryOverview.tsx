import { useEffect, useMemo, useState } from 'react'
import { geoMercator, geoPath } from 'd3-geo'
import type { Feature, FeatureCollection } from 'geojson'
import { apiDataService } from '../../services/dataService'
import type { Place } from '../../types/domain'
import { useGeography } from './context'
import { geometryFeatures } from './shared'
import { boundaryCode, boundaryEdition, boundaryName, boundarySource, normalizeTerritoryName, placeByBoundary, useBoundaryFiles } from './territorialBoundaries'

const PAGE_SIZE = 12
const WIDTH = 760
const HEIGHT = 420

export function TerritoryList<T>({ rows, label, name, render }: {
  rows: T[]
  label: string
  name: (row: T) => string
  render: (row: T) => React.ReactElement
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const filter = normalizeTerritoryName(query)
  const matches = filter ? rows.filter(row => normalizeTerritoryName(name(row)).includes(filter)) : rows
  const pages = Math.ceil(matches.length / PAGE_SIZE)
  const current = Math.min(page, Math.max(0, pages - 1))
  if (!rows.length) return <p className="empty-note">Sem entradas cadastradas.</p>
  return (
    <>
      {(rows.length > PAGE_SIZE || query) && (
        <input type="search" aria-label={`Buscar em ${label}`} placeholder={`Buscar em ${label.toLocaleLowerCase('pt')}`}
          className="geo-territory-search" value={query}
          onChange={event => { setQuery(event.target.value); setPage(0) }} />
      )}
      {matches.length ? <ul className="geo-territory-list">{matches.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map(render)}</ul>
        : <p className="empty-note">Nenhum resultado.</p>}
      {pages > 1 && (
        <div className="geo-territory-pages">
          <button type="button" className="secondary-button" disabled={!current} onClick={() => setPage(current - 1)}>Anterior</button>
          <span aria-live="polite">{current + 1} de {pages}</span>
          <button type="button" className="secondary-button" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>Seguinte</button>
        </div>
      )}
    </>
  )
}

export function TerritoryOverview({ place, chain, preview = false }: { place: Place; chain: Place[]; preview?: boolean }) {
  const { data, asOf: year, selectPlace, compareCurrent } = useGeography()
  const asOf = preview ? null : year
  const edition = boundaryEdition(asOf)
  const historical = edition === '2012.1'
  const civil = place.kind.startsWith('freguesia')
  const district = ['distrito', 'distrito_atual', 'regiao_atual'].includes(place.kind)
  const municipality = place.kind.startsWith('concelho')
  const local = !district && !municipality && !civil
  const civilAnchor = civil ? place : chain.find(item => item.kind.startsWith('freguesia'))
  const cityCode = place.concelho_code ?? civilAnchor?.concelho_code ?? ''
  const districtCode = cityCode.slice(0, 2) || place.distrito_code || ''
  const administrativeFile = useBoundaryFiles(edition && districtCode
    ? [historical ? 'pre2013/concelhos.geojson' : 'concelhos.geojson'] : [])
  const municipalities = (administrativeFile?.collections[0]?.features ?? [])
    .filter(feature => boundaryCode(feature).startsWith(districtCode)
      || (districtCode === '30' && boundaryCode(feature).startsWith('3'))
      || (districtCode === '20' && boundaryCode(feature).startsWith('4')))
    .sort((a, b) => boundaryName(a).localeCompare(boundaryName(b), 'pt'))
  const [drillDown, setDrillDown] = useState('')
  const scope = district ? drillDown : cityCode
  const comparison = useBoundaryFiles(historical && compareCurrent && districtCode
    ? [scope ? `freguesias/${scope}.geojson` : 'concelhos.geojson'] : [])
  const comparisonFeatures = comparison?.collections[0]?.features.filter(feature => scope
    || municipalities.some(item => boundaryCode(item) === boundaryCode(feature))) ?? []
  const [localGeometry, setLocalGeometry] = useState<Feature[]>([])
  const [localGeometryError, setLocalGeometryError] = useState('')
  useEffect(() => {
    if (!local) return
    let active = true
    apiDataService.getPlaceGeometry(place.id).then(
      geometry => { if (active && geometry) setLocalGeometry(geometryFeatures(geometry, place)) },
      (error: Error) => { if (active) setLocalGeometryError(error.message) },
    )
    return () => { active = false }
  }, [local, place])
  const municipalOutline = municipalities.find(feature => boundaryCode(feature) === scope)
  const parishFiles = useBoundaryFiles(scope && edition
    ? [historical ? `pre2013/${scope.slice(0, 2)}.geojson` : `freguesias/${scope}.geojson`] : [])
  const resolvePlace = useMemo(() => placeByBoundary(data.places, historical), [data.places, historical])
  const parishes = (parishFiles?.collections[0]?.features ?? [])
    .filter(feature => boundaryCode(feature).startsWith(scope))
    .sort((a, b) => boundaryName(a).localeCompare(boundaryName(b), 'pt'))
  const features = scope ? parishes : municipalities
  const linkedIds = new Set<string>()
  if (civilAnchor) {
    linkedIds.add(civilAnchor.id)
    for (const link of data.relationships) {
      if (link.relationship_type !== 'administrative_successor') continue
      if (link.subject_place_id === civilAnchor.id) linkedIds.add(link.target_place_id)
      if (link.target_place_id === civilAnchor.id) linkedIds.add(link.subject_place_id)
    }
  }
  const candidates = parishes.filter(feature => linkedIds.has(resolvePlace(feature)?.id ?? ''))
  const focus: FeatureCollection = {
    type: 'FeatureCollection',
    features: localGeometry.length ? localGeometry : candidates.length ? candidates : municipalOutline ? [municipalOutline] : features,
  }
  const projection = focus.features.length ? geoMercator().fitExtent([[25, 25], [WIDTH - 25, HEIGHT - 25]], focus) : null
  const path = projection ? geoPath(projection) : null
  const longitude = place.longitude ?? place.parish_details?.longitude
  const latitude = place.latitude ?? place.parish_details?.latitude
  const pin = local && projection && longitude != null && latitude != null ? projection([longitude, latitude]) : null
  const [pointed, setPointed] = useState('')
  const source = edition ? boundarySource(edition) : null
  const error = administrativeFile?.error || parishFiles?.error

  const openFeature = (feature: Feature) => {
    if (district && !scope) setDrillDown(boundaryCode(feature))
    else {
      const target = resolvePlace(feature)
      if (target) selectPlace(target.id)
    }
  }

  const renderFeature = (feature: Feature) => {
    const target = resolvePlace(feature)
    return (
      <li key={boundaryCode(feature)}>
        {target ? <button type="button" className="text-link" onClick={() => selectPlace(target.id)}>{boundaryName(feature)}</button>
          : <span>{boundaryName(feature)} <small>· Ficha por associar</small></span>}
        {district && !scope && <button className="text-link geo-territory-drill" type="button"
          aria-label={`Mostrar freguesias de ${boundaryName(feature)}`} onClick={() => setDrillDown(boundaryCode(feature))}>Freguesias →</button>}
      </li>
    )
  }

  if (!source) return <p className="empty-note">Sem carta administrativa disponível para {asOf}.</p>
  if (!districtCode && !localGeometry.length) return <p className="empty-note">Sem vínculo territorial cadastrado.</p>
  return (
    <div className="geo-territory-overview">
      {!preview && district && (
        <label className="geo-territory-select">
          <span>Concelho no mapa</span>
          <select value={scope} onChange={event => { setDrillDown(event.target.value); setPointed('') }}>
            <option value="">Todos os concelhos</option>
            {municipalities.map(feature => <option key={boundaryCode(feature)} value={boundaryCode(feature)}>{boundaryName(feature)}</option>)}
          </select>
        </label>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {comparison?.error && <p className="empty-note" role="status">Limites vigentes indisponíveis para comparação.</p>}
      {localGeometryError && <p className="empty-note" role="status">{localGeometryError}</p>}
      {!error && !path && <p className="empty-note" role="status">
        {(!administrativeFile || (scope && !parishFiles)) ? 'A carregar limites…' : 'Limites indisponíveis neste recorte.'}
      </p>}
      {path && (features.length > 0 || localGeometry.length > 0) && (
        <figure className="geo-territory-map">
          <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="group"
            aria-label={`Mapa de ${localGeometry.length ? place.name : municipalOutline ? boundaryName(municipalOutline) : place.name}`}>
            {features.map(feature => {
              const code = boundaryCode(feature)
              const active = candidates.includes(feature)
              const target = resolvePlace(feature)
              const clickable = !preview && (!!target || (district && !scope))
              return <path key={code} d={path(feature) ?? undefined}
                className={active ? 'is-selected' : undefined} role={clickable ? 'button' : undefined}
                aria-label={boundaryName(feature)} tabIndex={clickable ? 0 : undefined}
                onMouseEnter={() => setPointed(boundaryName(feature))} onMouseLeave={() => setPointed('')}
                onFocus={() => setPointed(boundaryName(feature))} onBlur={() => setPointed('')}
                onClick={() => { if (clickable) openFeature(feature) }}
                onKeyDown={event => {
                  if (clickable && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault()
                    openFeature(feature)
                  }
                }}><title>{boundaryName(feature)}</title></path>
            })}
            {!preview && !scope && features.map(feature => {
              const [x, y] = path.centroid(feature)
              return Number.isFinite(x) && Number.isFinite(y)
                ? <text className="geo-territory-label" x={x} y={y} key={boundaryCode(feature)}>{boundaryName(feature)}</text> : null
            })}
            {municipalOutline && <path className="geo-territory-outline" d={path(municipalOutline) ?? undefined} />}
            {comparisonFeatures.map(feature => <path key={boundaryCode(feature)}
              className="geo-territory-comparison" d={path(feature) ?? undefined} />)}
            {localGeometry.map((feature, index) => <path className="geo-territory-local-geometry" key={index} d={path(feature) ?? undefined} />)}
            {pin && <circle className="geo-minimap-pin" cx={pin[0]} cy={pin[1]} r="5"><title>{place.name}</title></circle>}
          </svg>
          {!preview && <figcaption>
            <span>{pointed || (localGeometry.length ? `Geometria cadastrada de ${place.name}` : scope ? 'Limites de freguesia' : 'Limites de concelho')}{pin && ` · Ponto: ${place.name}`}
              {comparisonFeatures.length > 0 && ' · Traços em cobre: CAOP 2025'}</span>
            <a href={source.url} target="_blank" rel="noreferrer">{source.label}</a>
          </figcaption>}
        </figure>
      )}
      {civil && parishes.length > 0 && !candidates.length && <p className="empty-note">Sem contorno associado a esta freguesia na CAOP {edition}.</p>}
      {!preview && (district || municipality) && features.length > 0 && (
        <div className="geo-territory-directory">
          <h4>{features.length} {scope ? 'freguesias' : 'concelhos'}{district && municipalOutline && ` em ${boundaryName(municipalOutline)}`}</h4>
          <TerritoryList key={scope || districtCode} rows={features} label={scope ? 'Freguesias' : 'Concelhos'}
            name={boundaryName} render={renderFeature} />
        </div>
      )}
    </div>
  )
}
