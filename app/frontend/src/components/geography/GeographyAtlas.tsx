import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowUpRight, Church, House, Landmark, MapPin, PanelRightClose, PanelRightOpen, Search, Tombstone, X } from 'lucide-react'
import { apiDataService } from '../../services/dataService'
import { placeIdentity } from '../../services/placeIdentityService'
import type { PlaceProfile } from '../../types/placeIdentity'
import type { Feature } from 'geojson'
import type { Place } from '../../types/domain'
import { AtlasMap, type AtlasArea, type AtlasPoint } from './AtlasMap'
import { useGeography } from './context'
import { PlaceLevelIcon, placeLevelOf } from '../ui/PlaceLevelIcon'
import { boundaryCode, boundaryEdition, boundaryName, boundarySource, normalizeTerritoryName, placeByBoundary, useBoundaryFiles } from './territorialBoundaries'
import { geometryFeatures, kindLabel, unitBadge, badgeLabel, yearOf, type TerritoryIndex } from './shared'

const regions = {
  continente: 'Continente',
  acores: 'Açores',
  madeira: 'Madeira',
} as const

type MapRegion = keyof typeof regions
type Boundary = { code: string; name: string }
type AtlasView = {
  region: MapRegion
  district?: Boundary
  municipality?: Boundary
  parish?: Boundary & { edition?: '2012.1' | '2025' }
}

const OVERVIEW: AtlasView = { region: 'continente' }
const EMPTY_FEATURES: Feature[] = []

function containIcon(kind: string) {
  if (kind === 'cemiterio') return Tombstone
  if (kind === 'paroquia' || kind === 'igreja') return Church
  if (['aldeia', 'lugar', 'quinta', 'casal', 'sitio', 'toponimo'].includes(kind)) return House
  return MapPin
}

function regionOf(code: string): MapRegion {
  if (/^3[0-2]/.test(code)) return 'madeira'
  if (/^(20|4[1-9])/.test(code)) return 'acores'
  return 'continente'
}

function inDistrict(code: string, districtCode: string) {
  if (districtCode === '20' || districtCode === '30') return regionOf(code) === regionOf(districtCode)
  return code.startsWith(districtCode)
}

function mapName(feature: Feature) {
  const name = boundaryName(feature)
  return name === name.toLocaleUpperCase('pt')
    ? name.toLocaleLowerCase('pt').replace(/\p{L}+/gu, (word, offset: number) =>
      offset > 0 && /^(de|da|das|do|dos|e|em)$/.test(word) ? word : word[0].toLocaleUpperCase('pt') + word.slice(1))
    : name
}

function viewOfPlace(place: Place | undefined, index: TerritoryIndex): AtlasView {
  if (!place) return OVERVIEW
  const chain = index.currentChain(place)
  const district = chain.find(item => placeLevelOf(item.kind) === 'distrito')
  const municipality = chain.find(item => placeLevelOf(item.kind) === 'concelho')
  const parish = chain.find(item => placeLevelOf(item.kind) === 'freguesia')
  const municipalityCode = place.concelho_code ?? municipality?.concelho_code ?? parish?.freguesia_code?.slice(0, 4)
  const districtCode = municipalityCode?.slice(0, 2) ?? place.distrito_code ?? district?.distrito_code
  if (!districtCode) return OVERVIEW
  return {
    region: regionOf(districtCode),
    district: { code: districtCode, name: district?.name ?? '' },
    municipality: municipalityCode ? { code: municipalityCode, name: municipality?.name ?? '' } : undefined,
    parish: parish?.freguesia_code ? { code: parish.freguesia_code, name: parish.name } : undefined,
  }
}

const vigenciaLabel = (place: Place) => {
  const from = yearOf(place.valid_from)
  const to = yearOf(place.valid_to)
  if (from && to) return `${from} – ${to}`
  if (from) return `${from} – Atual`
  if (to) return `Desconhecido – ${to}`
  return 'Vigência sem datas registadas'
}

const statusPill = (place: Place) => place.administrative_status === 'unida' ? 'Unida'
  : place.administrative_status === 'historical' ? 'Por verificar'
    : place.administrative_status === 'extinct' || place.valid_to ? 'Extinta' : 'Ativa'

export function GeographyAtlas({ controls, notices }: { controls: ReactNode; notices: ReactNode }) {
  const { data, index, selectedId, selectPlace, asOf, timeMode, setTimeMode, setTab } = useGeography()
  const [navigation, setNavigation] = useState<{ id: string; view: AtlasView }>()
  const [sidePanelOpen, setSidePanelOpen] = useState(true)
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const searchRef = useRef<HTMLDivElement>(null)
  const [profile, setProfile] = useState<{ placeId: string; value?: PlaceProfile }>()
  const [localGeometry, setLocalGeometry] = useState<{ id: string; features: Feature[] }>()

  const selected = index.byId.get(selectedId)
  const externalView = useMemo(() => viewOfPlace(selected, index), [selected, index])
  const view = navigation?.id === selectedId ? navigation.view : externalView
  const { region, district, municipality, parish } = view
  const edition = boundaryEdition(asOf)
  const historical = edition === '2012.1'
  const source = edition ? boundarySource(edition) : null
  const prefix = historical ? 'pre2013/' : ''
  const districtFile = useBoundaryFiles(edition ? [`${prefix}distritos/${region}.geojson`] : [])
  const municipalityFile = useBoundaryFiles(edition && district ? [`${prefix}concelhos/${district.code}.geojson`] : [])
  const parishFile = useBoundaryFiles(edition && municipality
    ? [historical ? `pre2013/${municipality.code.slice(0, 2)}.geojson` : `freguesias/${municipality.code}.geojson`] : [])
  const districts = districtFile?.collections[0]?.features ?? EMPTY_FEATURES
  const allMunicipalities = municipalityFile?.collections[0]?.features ?? EMPTY_FEATURES
  const allParishes = parishFile?.collections[0]?.features ?? EMPTY_FEATURES
  const municipalities = useMemo(() => district
    ? allMunicipalities.filter(feature => inDistrict(boundaryCode(feature), district.code))
    : EMPTY_FEATURES, [allMunicipalities, district])
  const parishes = useMemo(() => municipality
    ? allParishes.filter(feature => boundaryCode(feature).startsWith(municipality.code))
    : EMPTY_FEATURES, [allParishes, municipality])

  const resolvePlace = useMemo(() => placeByBoundary(data.places, historical), [data.places, historical])
  const districtBoundaries = useMemo(() => district
    ? districts.filter(feature => inDistrict(boundaryCode(feature), district.code)) : EMPTY_FEATURES, [districts, district])
  const municipalBoundary = municipalities.find(feature => boundaryCode(feature) === municipality?.code)
  const activeParishes = useMemo(() => {
    if (!parish) return EMPTY_FEATURES
    // A ficha selecionada pode corresponder a vários polígonos na outra edição.
    const ids = new Set([selectedId])
    for (const link of data.relationships) {
      if (link.relationship_type !== 'administrative_successor') continue
      if (historical && link.target_place_id === selectedId) ids.add(link.subject_place_id)
      if (!historical && link.subject_place_id === selectedId) ids.add(link.target_place_id)
    }
    return parishes.filter(feature => ids.has(resolvePlace(feature)?.id ?? '')
      || (parish.edition === edition && boundaryCode(feature) === parish.code))
  }, [parish, selectedId, data.relationships, historical, parishes, edition, resolvePlace])

  const navigate = useCallback((next: AtlasView, place?: Place) => {
    const id = place?.id ?? ''
    setNavigation({ id, view: next })
    if (id !== selectedId) selectPlace(id)
  }, [selectedId, selectPlace])

  // É possível navegar pelos limites oficiais enquanto as fichas são carregadas.
  const pendingBoundary = parish
    ? parish.edition === edition ? parishes.find(feature => boundaryCode(feature) === parish.code) : undefined
    : municipality ? municipalBoundary
      : districts.find(feature => boundaryCode(feature) === district?.code)
  useEffect(() => {
    if (selectedId || navigation?.id !== '' || !pendingBoundary) return
    const place = resolvePlace(pendingBoundary)
    if (place) navigate(view, place)
  }, [selectedId, navigation, pendingBoundary, resolvePlace, navigate, view])

  function focusPlace(place: Place) {
    setQuery('')
    setSearchOpen(false)
    navigate(viewOfPlace(place, index), place)
  }

  const openBoundary = useCallback((feature: Feature) => {
    const code = boundaryCode(feature)
    const name = mapName(feature)
    const place = resolvePlace(feature)
    if (code.length === 2) {
      navigate({ region: regionOf(code), district: { code, name } }, place)
    } else if (code.length === 4) {
      const parent = districts.find(item => boundaryCode(item) === code.slice(0, 2))
      navigate({ region: regionOf(code),
        district: parent ? { code: boundaryCode(parent), name: mapName(parent) }
          : { code: code.slice(0, 2), name: district?.name ?? '' },
        municipality: { code, name },
      }, place)
    } else {
      navigate({ ...view, parish: { code, name, edition: edition ?? undefined } }, place)
    }
  }, [resolvePlace, navigate, districts, district, view, edition])

  const backLabel = parish ? 'Freguesias' : municipality ? 'Concelhos' : district ? 'Distritos' : ''
  function goBack() {
    if (parish && municipality) {
      navigate({ region, district, municipality }, municipalBoundary ? resolvePlace(municipalBoundary) : undefined)
    } else if (municipality && district) {
      navigate({ region, district }, districtBoundaries.length === 1 ? resolvePlace(districtBoundaries[0]) : undefined)
    } else navigate({ region })
  }

  const localPlace = selected && !placeLevelOf(selected.kind) ? selected : undefined
  useEffect(() => {
    if (!localPlace) return
    let active = true
    void apiDataService.getPlaceGeometry(localPlace.id).then(
      geometry => { if (active) setLocalGeometry({ id: localPlace.id, features: geometry ? geometryFeatures(geometry, localPlace) : [] }) },
      () => { if (active) setLocalGeometry({ id: localPlace.id, features: [] }) },
    )
    return () => { active = false }
  }, [localPlace])
  const localFeatures = localGeometry && localGeometry.id === localPlace?.id ? localGeometry.features : EMPTY_FEATURES

  const focus = useMemo(() => {
    if (localFeatures.length) return localFeatures
    if (activeParishes.length) return activeParishes
    if (municipalBoundary) return [municipalBoundary]
    if (parishes.length) return parishes
    if (municipality && !municipalityFile) return EMPTY_FEATURES
    if (districtBoundaries.length) return districtBoundaries
    if (district && !districtFile) return EMPTY_FEATURES
    return districts
  }, [localFeatures, activeParishes, municipalBoundary, parishes, municipality, municipalityFile, district, districtFile, districtBoundaries, districts])

  // As fronteiras externas continuam no palco enquanto se carregam as subdivisões.
  const mapAreas = useMemo<AtlasArea[]>(() => [
    ...districts.filter(feature => !municipalities.some(child => boundaryCode(child).startsWith(boundaryCode(feature)))).map(feature => ({
      feature, key: boundaryCode(feature), name: mapName(feature),
      context: !!district && !districtBoundaries.includes(feature),
      selected: districtBoundaries.includes(feature) && !municipalities.length,
      onSelect: !districtBoundaries.includes(feature) ? () => openBoundary(feature) : undefined,
    })),
    ...municipalities.filter(feature => !parishes.length || feature !== municipalBoundary).map(feature => ({
      feature, key: boundaryCode(feature), name: mapName(feature),
      context: !!municipality && feature !== municipalBoundary,
      selected: feature === municipalBoundary && !parishes.length,
      onSelect: feature !== municipalBoundary ? () => openBoundary(feature) : undefined,
    })),
    ...parishes.map(feature => ({
      feature, key: boundaryCode(feature), name: mapName(feature),
      selected: activeParishes.includes(feature), onSelect: () => openBoundary(feature),
    })),
    ...localFeatures.map((feature, idx) => ({
      feature, key: `local-${idx}`, name: localPlace?.name ?? '', selected: true,
    })),
  ], [districts, district, districtBoundaries, municipalities, municipality, municipalBoundary,
    parishes, activeParishes, localFeatures, localPlace?.name, openBoundary])

  const pointMap = useMemo(() => {
    const byMunicipality = new Map<string, { place: Place; coordinates: [number, number] }[]>()
    for (const place of data.places) {
      if (placeLevelOf(place.kind)) continue
      const code = place.concelho_code ?? place.freguesia_code?.slice(0, 4)
      const longitude = place.longitude ?? place.parish_details?.longitude
      const latitude = place.latitude ?? place.parish_details?.latitude
      if (!code || longitude == null || latitude == null) continue
      const list = byMunicipality.get(code) ?? []
      list.push({ place, coordinates: [longitude, latitude] })
      byMunicipality.set(code, list)
    }
    return byMunicipality
  }, [data.places])
  const points: AtlasPoint[] = (municipality ? pointMap.get(municipality.code) ?? [] : [])
    .map(({ place, coordinates }) => ({ id: place.id, name: place.name, coordinates, onSelect: () => focusPlace(place) }))

  useEffect(() => {
    function closeSearch(event: MouseEvent) {
      if (!searchRef.current?.contains(event.target as Node)) setSearchOpen(false)
    }
    window.addEventListener('mousedown', closeSearch)
    return () => window.removeEventListener('mousedown', closeSearch)
  }, [])

  const searchIndex = useMemo(() => {
    const aliases = new Map<string, string>()
    for (const row of data.name_variants ?? []) aliases.set(row.place_id, `${aliases.get(row.place_id) ?? ''} ${row.name}`)
    return data.places.map(place => ({
      place,
      text: normalizeTerritoryName([
        place.name, ...(place.aliases ?? []), aliases.get(place.id),
        place.freguesia_code, place.concelho_code, place.distrito_code,
      ].filter(Boolean).join(' ')),
    }))
  }, [data.places, data.name_variants])
  const matches = useMemo(() => {
    const normalized = normalizeTerritoryName(query)
    if (normalized.length < 2) return []
    return searchIndex.filter(item => item.text.includes(normalized))
      .sort((a, b) => Number(normalizeTerritoryName(b.place.name) === normalized) - Number(normalizeTerritoryName(a.place.name) === normalized)
        || (a.place.name.length - b.place.name.length))
      .slice(0, 10).map(item => item.place)
  }, [query, searchIndex])

  const panelPlace = selected
  const panelPlaceId = panelPlace?.id
  useEffect(() => {
    if (!panelPlaceId) return
    let active = true
    void placeIdentity.profile(panelPlaceId).then(
      value => { if (active) setProfile({ placeId: panelPlaceId, value }) },
      () => { if (active) setProfile({ placeId: panelPlaceId }) },
    )
    return () => { active = false }
  }, [panelPlaceId])
  const prof = panelPlace && profile?.placeId === panelPlace.id ? profile.value : undefined
  const heraldry = prof?.heraldry ?? null
  const wikipedia = prof?.wikipedia ?? null
  const panelChain = useMemo(() => panelPlace ? index.chainAt(panelPlace, asOf) : [], [index, panelPlace, asOf])
  const panelContains = useMemo(() => {
    if (!panelPlace) return []
    const level = placeLevelOf(panelPlace.kind)
    const boundaries = level === 'concelho' ? parishes : level === 'distrito' ? municipalities : null
    if (!boundaries) return index.childrenOf(panelPlace, asOf).slice(0, 8)
    return boundaries.map(resolvePlace).filter((place): place is Place => !!place)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt')).slice(0, 8)
  }, [index, panelPlace, asOf, parishes, municipalities, resolvePlace])
  const panelDistrict = panelChain.find(item => placeLevelOf(item.kind) === 'distrito')
  const concelho = panelChain.find(item => placeLevelOf(item.kind) === 'concelho')
  const aliases = panelPlace?.aliases ?? []
  const badge = panelPlace ? unitBadge(panelPlace) : null
  const showBadge = badge && !['caop', 'unida', 'extinta', 'historica'].includes(badge) ? badge : null
  const districtName = districtBoundaries.length === 1 ? mapName(districtBoundaries[0]) : district?.name
  const municipalName = municipalBoundary ? mapName(municipalBoundary) : municipality?.name
  const levelLabel = municipality ? `Freguesias de ${municipalName || municipality.code}`
    : district ? `Concelhos de ${districtName || regions[region]}` : `Mapa de ${regions[region]}`
  const currentError = districtFile?.error || municipalityFile?.error || parishFile?.error
  const status = !edition ? `Sem carta administrativa disponível para ${asOf}.`
    : currentError ? undefined
      : !districtFile || (district && !municipalityFile) || (municipality && !parishFile)
        ? 'A carregar limites…'
        : municipality && !parishes.length ? 'Sem limites de freguesia neste recorte.' : undefined

  return (
    <div className={`geo-atlas-new${sidePanelOpen ? '' : ' geo-atlas-new--panel-collapsed'}`}>
      <div className="geo-map-shell">
        <div className="geo-atlas-toolbar">
          <div className="geo-atlas-modes">{controls}</div>
          <div className="geo-mapcard-search" ref={searchRef}>
            <Search size={15} aria-hidden="true" />
            <input value={query} onChange={event => { setQuery(event.target.value); setSearchOpen(true) }}
              onFocus={() => setSearchOpen(true)} onKeyDown={event => { if (event.key === 'Escape') setSearchOpen(false) }}
              placeholder="Pesquisar nome ou código CAOP" aria-label="Pesquisa territorial" />
            {query && <button type="button" className="geo-search-close"
              onClick={() => { setQuery(''); setSearchOpen(false) }} aria-label="Limpar pesquisa"><X size={14} /></button>}
            {searchOpen && matches.length > 0 && <div className="geo-search-results" aria-label="Resultados de pesquisa">
              {matches.map(place => (
                <button key={place.id} type="button" onClick={() => focusPlace(place)}>
                  <span className="geo-search-name">{place.name}</span>
                  <span className="geo-search-meta">
                    {kindLabel[place.kind] ?? place.kind}
                    {index.currentChain(place).slice(-3, -1).map(item => ` · ${item.name}`)}
                  </span>
                </button>
              ))}
            </div>}
          </div>
          <div className="geo-time-modes" role="group" aria-label="Recorte temporal">
            <button type="button" aria-pressed={timeMode === 'vigente'} className={timeMode === 'vigente' ? 'is-active' : ''}
              onClick={() => setTimeMode('vigente')}>Vigente</button>
            <button type="button" aria-pressed={timeMode === 'pre2013'} className={timeMode === 'pre2013' ? 'is-active' : ''}
              onClick={() => setTimeMode('pre2013')}>Pré-2013</button>
          </div>
          <button type="button" className="geo-atlas-panel-button"
            aria-controls="geo-sidepanel" aria-expanded={sidePanelOpen}
            aria-label={sidePanelOpen ? 'Recolher painel lateral' : 'Expandir painel lateral'}
            onClick={() => setSidePanelOpen(open => !open)}>
            {sidePanelOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
          </button>
          <div className="geo-region-modes" role="group" aria-label="Região do mapa">
            {(Object.keys(regions) as MapRegion[]).map(key => (
              <button key={key} type="button" aria-pressed={region === key} className={region === key ? 'is-active' : ''}
                onClick={() => navigate({ region: key })}>{regions[key]}</button>
            ))}
          </div>
          {backLabel && <button type="button" className="geo-atlas-back" onClick={goBack}>
            <ArrowLeft size={14} aria-hidden="true" /> {backLabel}
          </button>}
          {notices}
        </div>
        <AtlasMap key={region} areas={mapAreas} focus={focus} points={points} detailFocus={!!district}
          label={levelLabel} status={status} error={currentError} />
        <div className="geo-atlas-caption">
          <span>{[
            regions[region],
            districtName && districtName !== regions[region] && (region === 'continente' ? `Distrito de ${districtName}` : districtName),
            municipalName && `Concelho de ${municipalName}`,
            parish && activeParishes.map(mapName).join(', '),
          ].filter(Boolean).join(' › ')}</span>
          {source && <a href={source.url} target="_blank" rel="noreferrer">{source.label}</a>}
        </div>
      </div>

      {/* Painel lateral de detalhe */}
      <aside id="geo-sidepanel" className="geo-sidepanel" aria-hidden={!sidePanelOpen}>
        {panelPlace ? (
          <div className="geo-sidepanel-inner">
            <div className="geo-sidepanel-head">
              <ArmsOrInitial place={panelPlace} imageUrl={heraldry?.arms_image_url ?? null} />
              <div className="geo-sidepanel-title">
                <p className="eyebrow">{kindLabel[panelPlace.kind] ?? panelPlace.kind}</p>
                <h2>{panelPlace.name}</h2>
                {heraldry?.orago && <p className="geo-sidepanel-orago">Orago: {heraldry.orago}</p>}
                {aliases.length > 0 && <p className="geo-sidepanel-alias">também: {aliases.join(', ')}</p>}
              </div>
            </div>
            <div className="geo-sidepanel-badges">
              <p className="geo-sidepanel-period">Período: {vigenciaLabel(panelPlace)}</p>
              <span className="geo-pill">{statusPill(panelPlace)}</span>
              {showBadge && <span className={`geo-badge badge-${showBadge}`}>{badgeLabel[showBadge]}</span>}
            </div>
            <div className="geo-sidepanel-body">
              <section>
                <p className="eyebrow geo-sidepanel-label">Onde está contido</p>
                <div className="geo-sidepanel-rows">
                  <div className="geo-sidepanel-row"><span>Distrito</span><strong>{panelDistrict?.name ?? 'Não encontrado'}</strong></div>
                  <div className="geo-sidepanel-row"><span>Concelho</span><strong>{concelho?.name ?? 'Não encontrado'}</strong></div>
                </div>
              </section>
              <section>
                <p className="eyebrow geo-sidepanel-label">Contém</p>
                {panelContains.length > 0 ? (
                  <div className="geo-sidepanel-chips">
                    {panelContains.map(item => {
                      const ChipIcon = containIcon(item.kind)
                      return (
                        <button key={item.id} type="button" className="geo-chip" onClick={() => focusPlace(item)}>
                          <ChipIcon size={12} aria-hidden="true" /> {item.name}
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <p className="geo-sidepanel-empty-note">Não encontrado</p>
                )}
              </section>
              <section>
                <p className="eyebrow geo-sidepanel-label">Descrição rápida</p>
                <p className="geo-sidepanel-desc">
                  {wikipedia?.extract ?? panelPlace.notes ?? 'Não encontrado'}
                </p>
              </section>
              <button type="button" className="geo-sidepanel-cta" onClick={() => setTab('ficha')}>
                Abrir ficha completa <ArrowUpRight size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : (
          <div className="geo-sidepanel-empty">
            <Landmark size={28} aria-hidden="true" />
            <p>Selecione um concelho ou freguesia no mapa para ver a ficha resumida.</p>
          </div>
        )}
      </aside>
    </div>
  )
}

function ArmsOrInitial({ place, imageUrl }: { place: Place; imageUrl: string | null }) {
  if (imageUrl) {
    return (
      <img className="geo-sidepanel-arms" src={imageUrl} alt={`Brasão de ${place.name}`} loading="lazy"
        onError={event => { (event.target as HTMLImageElement).style.display = 'none' }} />
    )
  }
  const level = placeLevelOf(place.kind)
  return level ? <PlaceLevelIcon level={level} size={40} /> : <MapPin size={32} aria-hidden="true" />
}
