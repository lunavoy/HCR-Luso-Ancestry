import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, ChevronsLeft, ChevronsRight, History } from 'lucide-react'
import { useGeography } from './context'
import { periodParentLinks, unitBadge, badgeLabel } from './shared'
import { PlaceLevelIcon } from '../ui/PlaceLevelIcon'
import type { Place } from '../../types/domain'

const isDistrict = (place: Place) => ['distrito_atual', 'distrito', 'regiao_atual'].includes(place.kind)
const isConcelho = (place: Place) => place.kind.startsWith('concelho')
const isCurrentFreguesia = (place: Place) => place.kind === 'freguesia_atual'
const isHistoricalFreguesia = (place: Place) => place.kind === 'freguesia'

export function GeographyTree() {
  const { data, index, asOf, selectedId, selectPlace } = useGeography()
  const [open, setOpen] = useState(true)
  const [districtId, setDistrictId] = useState('')
  const [concelhoId, setConcelhoId] = useState('')
  const [showHistorical, setShowHistorical] = useState(false)

  const places = data.places
  const districts = useMemo(() => places.filter(isDistrict).sort((a, b) => a.name.localeCompare(b.name, 'pt')), [places])

  // Filhos vigentes no ano de recorte (null = estrutura atual via parent_id).
  // Sem relações datadas no banco, cai para a estrutura atual em vez de esvaziar a árvore.
  const links = useMemo(() => {
    if (asOf == null) return null
    const dated = periodParentLinks(data, asOf)
    return dated.length ? dated : null
  }, [data, asOf])

  const concelhos = useMemo(() => {
    const parent = districtId ? index.byId.get(districtId) : undefined
    const ids = parent ? new Set(index.childrenOf(parent, asOf).map(place => place.id)) : null
    return places.filter(place => isConcelho(place) && place.kind === 'concelho_atual'
      && (ids ? ids.has(place.id) : !districtId || place.parent_id === districtId))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt'))
  }, [places, districtId, index, asOf])

  const freguesias = useMemo(() => {
    const parent = concelhoId ? index.byId.get(concelhoId) : undefined
    const ids = parent ? new Set(index.childrenOf(parent, asOf).map(place => place.id)) : null
    return places.filter(place => isCurrentFreguesia(place)
      && (ids ? ids.has(place.id) : !concelhoId || place.parent_id === concelhoId))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt'))
  }, [places, concelhoId, index, asOf])

  const concelho = concelhoId ? index.byId.get(concelhoId) : undefined
  // Freguesias extintas/históricas que pertenciam a este concelho — só sob demanda.
  const historicalFreguesias = useMemo(() => {
    if (!concelho) return []
    return places.filter(place => isHistoricalFreguesia(place) && (
      (links ? links.some(row => row.subject_place_id === place.id && row.target_place_id === concelho.id)
        : (place.concelho_code && place.concelho_code === concelho.concelho_code) || place.parent_id === concelho.id)
    )).sort((a, b) => a.name.localeCompare(b.name, 'pt'))
  }, [places, concelho, links])

  const selected = selectedId ? index.byId.get(selectedId) : undefined

  // Ao selecionar uma unidade (mapa, ficha, busca), sincroniza distrito/concelho da árvore.
  useEffect(() => {
    if (!selectedId) return
    const place = index.byId.get(selectedId)
    if (!place) return
    const chain = index.chainAt(place, asOf)
    const district = chain.find(isDistrict)
    const concelhoItem = chain.find(isConcelho)
    if (district && district.id !== districtId) { setDistrictId(district.id); setConcelhoId('') }
    if (concelhoItem && concelhoItem.id !== concelhoId) setConcelhoId(concelhoItem.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, asOf])

  const choose = (place: Place) => {
    if (isDistrict(place)) { setDistrictId(place.id); setConcelhoId('') }
    else if (isConcelho(place)) setConcelhoId(place.id)
    selectPlace(place.id)
  }

  if (!open) {
    return (
      <button type="button" className="geo-tree-toggle" onClick={() => setOpen(true)}
        aria-label="Mostrar árvore territorial" title="Mostrar árvore territorial">
        <ChevronsRight size={16} aria-hidden="true" />
      </button>
    )
  }

  const optionButton = (place: Place, level: 'distrito' | 'concelho' | 'freguesia') => {
    const badge = unitBadge(place)
    const showBadge = badge !== 'caop' ? badge : null
    return (
      <button key={place.id} type="button" className={selectedId === place.id ? 'is-selected' : ''}
        onClick={() => choose(place)}>
        <PlaceLevelIcon level={level} size={14} />
        <span>{place.name}</span>
        {showBadge && <em className={`geo-badge badge-${showBadge}`}>{badgeLabel[showBadge]}</em>}
        <ChevronRight size={14} aria-hidden="true" />
      </button>
    )
  }

  return (
    <aside className="geo-tree" aria-label="Árvore territorial">
      <div className="geo-tree-head">
        <strong>Território</strong>
        <button type="button" className="icon-button bare" onClick={() => setOpen(false)}
          aria-label="Recolher árvore territorial" title="Recolher">
          <ChevronsLeft size={16} aria-hidden="true" />
        </button>
      </div>
      <label className="geo-tree-field">
        <span className="place-level-label"><PlaceLevelIcon level="distrito" /> Distrito</span>
        <select value={districtId} onChange={event => { setDistrictId(event.target.value); setConcelhoId(''); setShowHistorical(false) }}>
          <option value="">Escolha…</option>
          {districts.map(place => <option key={place.id} value={place.id}>{place.name}</option>)}
        </select>
      </label>
      <label className="geo-tree-field">
        <span className="place-level-label"><PlaceLevelIcon level="concelho" /> Concelho</span>
        <select value={concelhoId} disabled={!districtId} onChange={event => { setConcelhoId(event.target.value); setShowHistorical(false) }}>
          <option value="">Escolha o concelho…</option>
          {concelhos.map(place => <option key={place.id} value={place.id}>{place.name}</option>)}
        </select>
      </label>
      {concelhoId && (
        <div className="geo-tree-level">
          <div className="geo-tree-level-head">
            <span className="place-level-label"><PlaceLevelIcon level="freguesia" /> Freguesias{asOf != null ? ` · ${asOf}` : ''}</span>
            <small>{freguesias.length}</small>
          </div>
          <div className="geo-tree-options">{freguesias.map(place => optionButton(place, 'freguesia'))}
            {!freguesias.length && <small className="geo-tree-empty">Sem freguesias neste recorte.</small>}
          </div>
          <button type="button" className={`geo-tree-historical${showHistorical ? ' is-active' : ''}`}
            onClick={() => setShowHistorical(value => !value)} aria-expanded={showHistorical}>
            <History size={13} aria-hidden="true" /> Incluir históricas/extintas{historicalFreguesias.length ? ` (${historicalFreguesias.length})` : ''}
          </button>
          {showHistorical && (
            <div className="geo-tree-options geo-tree-historical-list">
              {historicalFreguesias.map(place => optionButton(place, 'freguesia'))}
              {!historicalFreguesias.length && <small className="geo-tree-empty">Nenhuma freguesia histórica documentada neste concelho.</small>}
            </div>
          )}
        </div>
      )}
      <p className="geo-tree-note">{selected ? 'Unidade selecionada — abra a ficha ou veja no mapa.' : 'Escolha distrito e concelho para navegar.'}</p>
    </aside>
  )
}
