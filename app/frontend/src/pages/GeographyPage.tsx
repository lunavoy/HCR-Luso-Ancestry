import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { LayoutGrid, Landmark, Loader2, Map as MapIcon, MapPin, PenLine } from 'lucide-react'
import { apiDataService } from '../services/dataService'
import type { OrganizationHierarchy } from '../types/domain'
import { GeographyContextBar } from '../components/geography/GeographyContextBar'
import { GeographyAtlas } from '../components/geography/GeographyAtlas'
import { GeographyFicha } from '../components/geography/GeographyFicha'
import { GeographyRegistry } from '../components/geography/GeographyRegistry'
import { GeographyContext, type AtlasFocus, type GeographyContextValue } from '../components/geography/context'
import { buildTerritoryIndex, PRE_REFORMA_YEAR, type GeoTab, type RegistrySection, type TimeMode } from '../components/geography/shared'
import '../components/geography/geography.css'

const TABS: { value: GeoTab; label: string; icon: typeof MapIcon }[] = [
  { value: 'atlas', label: 'Atlas', icon: MapIcon },
  { value: 'catalogo', label: 'Catálogo', icon: LayoutGrid },
  { value: 'ficha', label: 'Ficha', icon: Landmark },
  { value: 'cadastro', label: 'Locais', icon: MapPin },
  { value: 'registar', label: 'Registar', icon: PenLine },
]

const TIME_MODES: TimeMode[] = ['vigente', 'pre2013', 'linha']
const SECTIONS: RegistrySection[] = ['lugares', 'paroquias', 'cemiterios']
const RECENTS_KEY = 'geografia-recentes'

interface RecentPlace { id: string; name: string }

function readRecents(): RecentPlace[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.slice(0, 3) : []
  } catch { return [] }
}

export function GeographyPage() {
  const [params, setParams] = useSearchParams()
  const [data, setData] = useState<OrganizationHierarchy>({ places: [], relationships: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [atlasFocus, setAtlasFocus] = useState<AtlasFocus | null>(null)
  const [recents, setRecents] = useState<RecentPlace[]>(readRecents)

  const tab = (TABS.some(item => item.value === params.get('aba')) ? params.get('aba') : 'atlas') as GeoTab
  const selectedId = params.get('unidade') ?? ''
  const timeMode = (TIME_MODES.includes(params.get('recorte') as TimeMode) ? params.get('recorte') : 'vigente') as TimeMode
  const timelineYear = Math.min(9999, Math.max(1000, Number(params.get('ano')) || 1850))
  const compareCurrent = params.get('comparar') === '1'
  const registrySection = (SECTIONS.includes(params.get('secao') as RegistrySection) ? params.get('secao') : 'lugares') as RegistrySection

  const asOf = timeMode === 'vigente' ? null : timeMode === 'pre2013' ? PRE_REFORMA_YEAR : timelineYear

  const setParam = useCallback((key: string, value: string | null) => {
    setParams(current => {
      const next = new URLSearchParams(current)
      if (value === null || value === '') next.delete(key)
      else next.set(key, value)
      return next
    }, { replace: true })
  }, [setParams])

  const load = useCallback(() => apiDataService.getOrganizationHierarchy()
    .then(hierarchy => {
      setData(hierarchy)
      setError('')
    })
    .catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : 'Não foi possível carregar a geografia.')
    })
    .finally(() => setLoading(false)), [])

  useEffect(() => { void load() }, [load])

  const index = useMemo(() => buildTerritoryIndex(data), [data])

  const selectPlace = useCallback((id: string) => {
    setParams(current => {
      const next = new URLSearchParams(current)
      if (id) next.set('unidade', id)
      else next.delete('unidade')
      if (tab === 'catalogo' || tab === 'ficha') next.set('aba', id ? 'ficha' : 'catalogo')
      next.delete('ficha')
      return next
    }, { replace: tab !== 'ficha' && tab !== 'catalogo' })
    if (!id) return
    const place = index.byId.get(id)
    if (!place) return
    setRecents(current => {
      const next = [{ id: place.id, name: place.name }, ...current.filter(item => item.id !== place.id)].slice(0, 3)
      try { localStorage.setItem(RECENTS_KEY, JSON.stringify(next)) } catch { /* sem storage */ }
      return next
    })
  }, [index, setParams, tab])

  const value = useMemo<GeographyContextValue>(() => ({
    data,
    index,
    tab,
    setTab: next => setParam('aba', next === 'atlas' ? null : next),
    selectedId,
    selectPlace,
    timeMode,
    setTimeMode: mode => setParams(current => {
      const next = new URLSearchParams(current)
      if (mode === 'vigente') next.delete('recorte')
      else next.set('recorte', mode)
      if (mode !== 'linha') next.delete('ano')
      return next
    }, { replace: true }),
    timelineYear,
    setTimelineYear: year => setParam('ano', String(year)),
    asOf,
    compareCurrent,
    setCompareCurrent: on => setParam('comparar', on ? '1' : null),
    registrySection,
    setRegistrySection: section => setParam('secao', section === 'lugares' ? null : section),
    reload: load,
    atlasFocus,
    focusAtlas: code => setAtlasFocus(current => ({ code, nonce: (current?.nonce ?? 0) + 1 })),
    recents,
    focusTimelineYear: year => setParams(current => {
      const next = new URLSearchParams(current)
      next.set('recorte', 'linha')
      next.set('ano', String(year))
      next.delete('aba')
      return next
    }, { replace: true }),
  }), [data, index, tab, selectedId, timeMode, timelineYear, asOf, compareCurrent, registrySection, atlasFocus, selectPlace, recents, setParam, setParams, load])

  const modeNavigation = (
    <nav className="geo-pillnav" role="tablist" aria-label="Modos de Geografia">
      {TABS.map(({ value: tabValue, label }) => (
        <button key={tabValue} type="button" role="tab" aria-selected={tab === tabValue}
          className={tab === tabValue ? 'is-active' : ''}
          onClick={() => value.setTab(tabValue)}>{label}</button>
      ))}
    </nav>
  )
  const notices = <>
    {error && <p className="form-error">{error}</p>}
    {data.migration_pending && <p className="organization-migration-banner">A migração 033 ainda não foi aplicada; datas de relações históricas ficarão indisponíveis.</p>}
    {data.name_variants_pending && <p className="organization-migration-banner">As formas de nomes com tipo, vigência e fonte dependem da migração 035.</p>}
  </>

  return (
    <GeographyContext.Provider value={value}>
      <main className={tab === 'atlas' ? 'geography-page geography-page--atlas' : 'page-shell geography-page'}>
        {tab === 'atlas' ? <GeographyAtlas controls={modeNavigation} notices={notices} /> : <>
        <header className="geo-site-header">
          <a className="geo-brand" href="/geografia" onClick={event => { event.preventDefault(); value.setTab('atlas') }}>
            <span className="geo-brand-name">Geografia</span>
          </a>
          {tab === 'ficha' && selectedId && <GeographyContextBar mode="search" />}
          {modeNavigation}
        </header>

        {tab !== 'ficha' && tab !== 'catalogo' && <GeographyContextBar />}
        {notices}
        {loading && !data.places.length
          ? <div className="empty-state"><Loader2 className="spin" size={20} /><p>A carregar a geografia…</p></div>
          : tab === 'ficha' || tab === 'catalogo' ? (
            <GeographyFicha key={tab === 'catalogo' ? 'catalogo' : selectedId} />
          ) : (
            <GeographyRegistry startNew={tab === 'registar'} />
          )}
        </>}
      </main>
    </GeographyContext.Provider>
  )
}
