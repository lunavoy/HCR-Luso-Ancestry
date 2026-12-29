import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { GeoJSON } from 'geojson'
import { DialogBackdrop } from '../ui/DialogBackdrop'
import { Cemeteries } from '../places/Cemeteries'
import { PlaceHeraldryImport } from '../places/PlaceIdentity'
import { ChevronDown, Church, MapPin, Pencil, Plus, Search, X } from 'lucide-react'
import { apiDataService } from '../../services/dataService'
import { placeIdentity } from '../../services/placeIdentityService'
import type { Cemetery } from '../../services/stageService'
import { useAccountAccess } from '../auth/AccountAccess'
import type { PlaceHeraldry } from '../../types/placeIdentity'
import type { ParishDetails, Place } from '../../types/domain'
import { useGeography } from './context'
import { kindLabel } from './shared'

const DEPENDENT_TYPES: { kind: string; label: string }[] = [
  { kind: 'aldeia', label: 'Aldeia' },
  { kind: 'igreja', label: 'Igreja' },
  { kind: 'lugar', label: 'Lugar' },
  { kind: 'quinta', label: 'Quinta' },
  { kind: 'casal', label: 'Casal' },
  { kind: 'sitio', label: 'Sítio' },
  { kind: 'toponimo', label: 'Topónimo histórico' },
]
const UNIT_TYPES: { kind: string; label: string }[] = [
  { kind: 'freguesia', label: 'Freguesia histórica / extinta' },
  { kind: 'concelho', label: 'Concelho histórico' },
  { kind: 'distrito', label: 'Distrito histórico' },
  { kind: 'outro', label: 'Outro' },
]
const ALL_TYPES = [...DEPENDENT_TYPES, ...UNIT_TYPES]

const STATUS_OPTIONS: { value: NonNullable<Place['administrative_status']>; label: string; hint: string }[] = [
  { value: 'active', label: 'Oficial (CAOP)', hint: 'Exige código CAOP' },
  { value: 'extinct', label: 'Extinta / Agregada', hint: 'Exige vínculo sucessor ou lei' },
  { value: 'unida', label: 'Unida', hint: 'Unidade integrada noutra' },
  { value: 'unknown', label: 'Dependente / não-oficial', hint: 'Aldeias, quintas e topónimos' },
  { value: 'historical', label: 'Histórica', hint: 'Situação legal por verificar' },
]

const PRECISION_OPTIONS = [
  { value: 'exact', label: 'Exata' },
  { value: 'approx', label: 'Aproximada (c.)' },
  { value: 'century', label: 'Século' },
  { value: 'range', label: 'Intervalo' },
] as const

type Precision = NonNullable<Place['valid_from_precision']>

const parishFields = {
  code: 'Código da paróquia', category: 'Categoria', jurisdiction: 'Jurisdição', deanery: 'Arciprestado',
  rite: 'Rito', address: 'Endereço', plus_code: 'Plus Code', source_url: 'URL da fonte',
} as const

interface PlaceForm {
  name: string
  kind: string
  administrativeStatus: NonNullable<Place['administrative_status']>
  parentId: string
  parentName: string
  freguesiaCode: string
  concelhoCode: string
  distritoCode: string
  aliases: string
  validFrom: string
  validFromUnknown: boolean
  validFromPrecision: Precision | ''
  validTo: string
  validToCurrent: boolean
  validToPrecision: Precision | ''
  latitude: string
  longitude: string
  areaKm2: string
  population: string
  notes: string
  source: string
  sourceUrl: string
  parish: Partial<ParishDetails>
  parishLat: string
  parishLng: string
}

const emptyForm: PlaceForm = {
  name: '', kind: 'aldeia', parentId: '', parentName: '',
  administrativeStatus: 'unknown',
  freguesiaCode: '', concelhoCode: '', distritoCode: '',
  aliases: '',
  validFrom: '', validFromUnknown: false, validFromPrecision: '',
  validTo: '', validToCurrent: true, validToPrecision: '',
  latitude: '', longitude: '', areaKm2: '', population: '',
  notes: '', source: '', sourceUrl: '',
  parish: {}, parishLat: '', parishLng: '',
}

function toForm(place: Place | null): PlaceForm {
  if (!place) return emptyForm
  return {
    name: place.name, kind: place.kind,
    administrativeStatus: place.administrative_status ?? 'unknown',
    parentId: place.parent_id ?? '', parentName: place.parent_name ?? '',
    freguesiaCode: place.freguesia_code ?? '',
    concelhoCode: place.concelho_code ?? '',
    distritoCode: place.distrito_code ?? '',
    aliases: (place.aliases ?? []).join(', '),
    validFrom: place.valid_from?.slice(0, 10) ?? '',
    validFromUnknown: !place.valid_from,
    validFromPrecision: place.valid_from_precision ?? '',
    validTo: place.valid_to?.slice(0, 10) ?? '',
    validToCurrent: !place.valid_to,
    validToPrecision: place.valid_to_precision ?? '',
    latitude: place.latitude != null ? String(place.latitude) : '',
    longitude: place.longitude != null ? String(place.longitude) : '',
    areaKm2: place.area_km2 != null ? String(place.area_km2) : '',
    population: place.population != null ? String(place.population) : '',
    notes: place.notes ?? '', source: '', sourceUrl: '',
    parish: place.parish_details ?? {},
    parishLat: place.parish_details?.latitude != null ? String(place.parish_details.latitude) : '',
    parishLng: place.parish_details?.longitude != null ? String(place.parish_details.longitude) : '',
  }
}

const yearPart = (value: string) => value ? value.slice(0, 4) : ''
function validityPreview(form: PlaceForm): string {
  const from = form.validFromUnknown ? '' : yearPart(form.validFrom)
  const to = form.validToCurrent ? '' : yearPart(form.validTo)
  if (from && to) return `${from} – ${to}`
  if (from) return `${from} – Atual`
  if (to) return `Desconhecido – ${to}`
  return 'Vigência desconhecida'
}

interface RegistrationIntent {
  kind: 'paroquia' | 'cemiterio'
  parent: Place
}

interface GeographyRegistryProps {
  startNew?: boolean
  modalOnly?: boolean
  editPlace?: Place
  registrationIntent?: RegistrationIntent
  onClose?: () => void
  onCemeteriesSaved?: (rows: Cemetery[]) => void | Promise<void>
  onHeraldryChange?: (placeId: string, heraldry: PlaceHeraldry | null) => void
}

export function GeographyRegistry({
  startNew = false,
  modalOnly = false,
  editPlace,
  registrationIntent,
  onClose,
  onCemeteriesSaved,
  onHeraldryChange,
}: GeographyRegistryProps) {
  const { data, registrySection, setRegistrySection, reload, index } = useGeography()
  const { admin } = useAccountAccess()
  const navigate = useNavigate()
  const location = useLocation()
  const { state } = location
  const parishTab = registrySection === 'paroquias'
  const cemeteryTab = registrySection === 'cemiterios'
  const [routeRegistration] = useState(() => {
    if (!startNew || registrationIntent) return null
    const params = new URLSearchParams(location.search)
    const kind = params.get('tipo')
    const localId = params.get('local')
    if ((kind !== 'paroquia' && kind !== 'cemiterio') || !localId) return null
    const parent = index.byId.get(localId)
    return parent ? { kind, parent } : null
  })
  const initialRegistration = registrationIntent ?? routeRegistration
  const parishLocality = initialRegistration?.kind === 'paroquia'
    && ['aldeia', 'lugar'].includes(initialRegistration.parent.kind) ? initialRegistration.parent : undefined
  const civilAnchor = (place: Place) => {
    let ancestor: Place | undefined = place
    for (let depth = 0; ancestor && depth < 8; depth++) {
      if (ancestor.kind.startsWith('freguesia')) return ancestor
      ancestor = ancestor.parent_id ? index.byId.get(ancestor.parent_id) : undefined
    }
    return undefined
  }
  const editParent = editPlace?.parent_id ? index.byId.get(editPlace.parent_id) : undefined
  const effectiveEditParent = editPlace?.kind === 'paroquia' ? editParent
    : editPlace ? index.currentChain(editPlace).slice(-2)[0] : undefined
  const initialParentResult = effectiveEditParent ?? editParent
  const registration = (state as { contextPlaceRegistration?: { name: string; returnTo: string; draft: unknown } } | null)?.contextPlaceRegistration
  useEffect(() => {
    if (!routeRegistration) return
    const params = new URLSearchParams(location.search)
    if (!params.has('tipo') && !params.has('local')) return
    params.delete('tipo')
    params.delete('local')
    const query = params.toString()
    navigate({ pathname: location.pathname, search: query ? `?${query}` : '' }, { replace: true, state })
  }, [routeRegistration, location.pathname, location.search, navigate, state])
  const [createdPlace, setCreatedPlace] = useState<Place>()
  const [showReturn, setShowReturn] = useState(false)
  const backToRecord = (place?: Place) => {
    if (!registration) return
    navigate(registration.returnTo, { state: { contextPlace: { draft: registration.draft, place } } })
  }
  const [places, setPlaces] = useState<Place[]>([])
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [editing, setEditing] = useState<Place | 'new' | null>(editPlace ?? (registration || startNew ? 'new' : null))
  const [viewing, setViewing] = useState<Place | null>(null)
  const [form, setForm] = useState<PlaceForm>(() => {
    if (editPlace) return {
      ...toForm(editPlace),
      parentId: effectiveEditParent?.id ?? editPlace.parent_id ?? '',
      parentName: effectiveEditParent?.name ?? editPlace.parent_name ?? editParent?.name ?? '',
    }
    if (registration) return { ...emptyForm, name: registration.name.slice(0, 160) }
    if (!startNew) return emptyForm
    const parent = parishLocality ? civilAnchor(parishLocality)
      : initialRegistration?.kind === 'paroquia' ? initialRegistration.parent : undefined
    return {
      ...emptyForm,
      kind: initialRegistration?.kind === 'paroquia' || parishTab ? 'paroquia' : emptyForm.kind,
      parentId: parent?.id ?? '',
      parentName: parent?.name ?? '',
      freguesiaCode: parent?.freguesia_code ?? '',
      concelhoCode: parent?.concelho_code ?? '',
      distritoCode: parent?.distrito_code ?? '',
      parish: { locality_id: parishLocality?.id },
    }
  })
  const [saving, setSaving] = useState(false)
  const [parentChanged, setParentChanged] = useState(false)
  const [municipalHeraldry, setMunicipalHeraldry] = useState<{
    placeId: string
    value: PlaceHeraldry | null
    loading: boolean
    error?: string
  }>()
  const [geojsonText, setGeojsonText] = useState('')
  const [geometryLoadError, setGeometryLoadError] = useState('')
  const [originalGeometry, setOriginalGeometry] = useState(false)
  const [merging, setMerging] = useState(false)
  const [mergeMessage, setMergeMessage] = useState('')
  const [parentResults, setParentResults] = useState<Place[]>(() => initialParentResult
    ? [initialParentResult]
    : initialRegistration?.kind === 'paroquia' ? [initialRegistration.parent] : [])
  const [parentOpen, setParentOpen] = useState(false)
  const [duplicates, setDuplicates] = useState<Place[]>([])
  const parentBoxRef = useRef<HTMLDivElement>(null)
  const geometryPlaceId = editing === 'new' ? '' : editing?.id ?? ''
  const heraldryPlace = editing !== 'new' && editing?.kind.startsWith('concelho') ? editing : null

  useEffect(() => {
    if (!geometryPlaceId) {
      setGeojsonText('')
      setGeometryLoadError('')
      setOriginalGeometry(false)
      return
    }
    let live = true
    setGeojsonText('')
    setGeometryLoadError('')
    setOriginalGeometry(false)
    void apiDataService.getPlaceGeometry(geometryPlaceId)
      .then(geojson => {
        if (!live) return
        setGeojsonText(geojson ? JSON.stringify(geojson, null, 2) : '')
        setOriginalGeometry(geojson != null)
      })
      .catch(reason => {
        if (live) setGeometryLoadError(reason instanceof Error ? reason.message : 'GeoJSON indisponível.')
      })
    return () => { live = false }
  }, [geometryPlaceId])

  useEffect(() => {
    if (!heraldryPlace) {
      setMunicipalHeraldry(undefined)
      return
    }
    let live = true
    setMunicipalHeraldry({ placeId: heraldryPlace.id, value: null, loading: true })
    void placeIdentity.profile(heraldryPlace.id)
      .then(profile => {
        if (live) setMunicipalHeraldry({ placeId: heraldryPlace.id, value: profile.heraldry, loading: false })
      })
      .catch(reason => {
        if (live) setMunicipalHeraldry({
          placeId: heraldryPlace.id,
          value: null,
          loading: false,
          error: reason instanceof Error ? reason.message : 'Não foi possível carregar a heráldica do concelho.',
        })
      })
    return () => { live = false }
  }, [heraldryPlace?.id])
  const closeEditor = () => {
    setEditing(null)
    if (modalOnly) onClose?.()
  }

  const load = (q: string, k: string) => {
    setLoading(true)
    apiDataService.listPlaces(q, k)
      .then(setPlaces)
      .catch(err => setError(err instanceof Error ? err.message : 'Falha ao carregar lugares.'))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    const timer = window.setTimeout(() => load(query, parishTab || cemeteryTab ? '' : kind), query ? 300 : 0)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, kind, parishTab, cemeteryTab])

  // autocomplete do lugar-pai
  useEffect(() => {
    if (!parentOpen || editing === null) return
    if (!form.parentName.trim()) { setParentResults([]); return }
    let live = true
    const timer = window.setTimeout(() => {
      const search = form.kind === 'paroquia'
        ? Promise.all(['freguesia', 'freguesia_atual'].map(type => apiDataService.listPlaces(form.parentName, type, 12))).then(groups => groups.flat())
        : apiDataService.listPlaces(form.parentName, '', 12)
      void search.then(rows => {
        if (live) setParentResults(rows.filter(row => row.id !== (editing === 'new' ? '' : editing.id)))
      }).catch(reason => { if (live) setSaveError((reason as Error).message) })
    }, 250)
    return () => { live = false; window.clearTimeout(timer) }
  }, [form.parentName, form.kind, parentOpen, editing])

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (!parentBoxRef.current?.contains(event.target as Node)) setParentOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [])

  // Aviso de duplicidade por nome canónico ou alias.
  useEffect(() => {
    const name = form.name.trim()
    if (editing === null || name.length < 3) { setDuplicates([]); return }
    let live = true
    const timer = window.setTimeout(() => {
      void apiDataService.listPlaces(name, '', 20).then(rows => {
        if (!live) return
        const folded = name.toLocaleLowerCase('pt')
        setDuplicates(rows.filter(row => row.id !== (editing === 'new' ? '' : editing.id)
          && (row.name.toLocaleLowerCase('pt') === folded
            || (row.aliases ?? []).some(alias => alias.toLocaleLowerCase('pt') === folded))))
      }).catch(() => { if (live) setDuplicates([]) })
    }, 350)
    return () => { live = false; window.clearTimeout(timer) }
  }, [form.name, editing])

  const openEditor = (place: Place | 'new') => {
    setEditing(place)
    const effectiveParent = place === 'new' ? undefined : place.kind === 'paroquia'
      ? index.byId.get(place.parent_id ?? '') : index.currentChain(place).slice(-2)[0]
    setForm(place === 'new'
      ? { ...emptyForm, kind: parishTab ? 'paroquia' : cemeteryTab ? 'cemiterio' : emptyForm.kind }
      : { ...toForm(place), parentId: effectiveParent?.id ?? place.parent_id ?? '',
        parentName: effectiveParent?.name ?? place.parent_name ?? '' })
    setParentChanged(false)
    setSaveError('')
    setParentResults([])
    setParentOpen(false)
    setDuplicates([])
  }

  const parentPlace = useMemo(() => parentResults.find(row => row.id === form.parentId), [parentResults, form.parentId])
  const inheritedCodes = parentPlace
    ? [parentPlace.freguesia_code, parentPlace.concelho_code, parentPlace.distrito_code].filter(Boolean).join(' · ')
    : ''
  const codesEditable = form.administrativeStatus === 'active' || form.administrativeStatus === 'extinct'
  const isParish = form.kind === 'paroquia'
  const mergeTarget = editing !== 'new' && editing?.kind === 'freguesia_atual' ? editing : null
  const mergePredecessors = mergeTarget
    ? data.relationships.filter(link => link.target_place_id === mergeTarget.id
      && link.relationship_type === 'administrative_successor'
      && link.valid_from_year != null && link.valid_from_year >= 2013)
      .map(link => index.byId.get(link.subject_place_id))
      .filter((place): place is Place => place?.kind === 'freguesia')
    : []
  const formTypeOptions = isParish || ALL_TYPES.some(type => type.kind === form.kind)
    ? ALL_TYPES
    : [...ALL_TYPES, { kind: form.kind, label: kindLabel[form.kind] ?? form.kind }]

  const mergeBoundaries = async () => {
    if (!mergeTarget || merging) return
    setMerging(true)
    setSaveError('')
    setMergeMessage('')
    try {
      const geojson = await apiDataService.mergePlaceBoundaries(mergeTarget.id)
      setGeojsonText(JSON.stringify(geojson, null, 2))
      setOriginalGeometry(true)
      setMergeMessage('Contornos unidos e guardados. As freguesias históricas e os seus vínculos foram preservados.')
      await reload()
      load(query, parishTab || cemeteryTab ? '' : kind)
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : 'Não foi possível unir os contornos.')
    } finally {
      setMerging(false)
    }
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!form.name.trim()) return
    const parish = isParish
    const parseCoord = (value: string) => value.trim() ? Number(value.replace(',', '.')) : undefined
    const latitude = parish ? parseCoord(form.parishLat) : parseCoord(form.latitude)
    const longitude = parish ? parseCoord(form.parishLng) : parseCoord(form.longitude)
    if ((latitude === undefined) !== (longitude === undefined)
      || (latitude !== undefined && (!Number.isFinite(latitude) || Math.abs(latitude) > 90))
      || (longitude !== undefined && (!Number.isFinite(longitude) || Math.abs(longitude) > 180))) {
      setSaveError('Coordenadas inválidas: preencha latitude e longitude em graus decimais.')
      return
    }
    if (parish && (!form.parentId || (latitude === undefined) !== (longitude === undefined))) {
      setSaveError('Selecione a freguesia civil e, se informar coordenadas, preencha latitude e longitude válidas.')
      return
    }
    let geojson: GeoJSON | null | undefined
    if (geojsonText.trim()) {
      try {
        geojson = JSON.parse(geojsonText) as GeoJSON
      } catch {
        setSaveError('O GeoJSON não contém JSON válido.')
        return
      }
    } else if (originalGeometry) {
      geojson = null
    }
    setSaving(true)
    setSaveError('')
    const sourceBits = [form.source.trim(), form.sourceUrl.trim()].filter(Boolean).join(' ')
    const notes = [form.notes.trim(), sourceBits ? `Fonte: ${sourceBits}` : ''].filter(Boolean).join('\n') || null
    const payload = {
      name: form.name.trim(),
      kind: form.kind,
      administrative_status: form.administrativeStatus,
      parent_id: editing === 'new' || parentChanged
        ? form.parentId || null
        : editing?.parent_id ?? null,
      freguesia_code: form.freguesiaCode.trim() || null,
      concelho_code: form.concelhoCode.trim() || null,
      distrito_code: form.distritoCode.trim() || null,
      aliases: form.aliases.split(',').map(a => a.trim()).filter(Boolean),
      valid_from: form.validFromUnknown ? null : form.validFrom || null,
      valid_to: form.validToCurrent ? null : form.validTo || null,
      valid_from_precision: form.validFrom && !form.validFromUnknown ? form.validFromPrecision || null : null,
      valid_to_precision: form.validTo && !form.validToCurrent ? form.validToPrecision || null : null,
      latitude: parish ? undefined : latitude ?? null,
      longitude: parish ? undefined : longitude ?? null,
      area_km2: parish ? undefined : (form.areaKm2.trim() ? Number(form.areaKm2.replace(',', '.')) : null),
      population: parish ? undefined : (form.population.trim() ? Math.round(Number(form.population.replace(/\./g, '').replace(',', '.'))) : null),
      notes,
      geojson,
      parish_details: parish ? { ...form.parish, code: form.parish.code?.trim() ?? '', latitude, longitude,
        source_url: form.parish.source_url?.trim() || undefined } : undefined,
    }
    try {
      if (editing === 'new') {
        const place = await apiDataService.createPlace(payload)
        if (registration) {
          setCreatedPlace(place)
          setShowReturn(true)
        }
      }
      else if (editing) await apiDataService.updatePlace(editing.id, payload)
      closeEditor()
      if (!modalOnly) load(query, parishTab || cemeteryTab ? '' : kind)
      void reload()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Falha ao guardar o lugar.')
    } finally {
      setSaving(false)
    }
  }

  const validity = (place: Place) => {
    const from = place.valid_from?.slice(0, 10)
    const to = place.valid_to?.slice(0, 10)
    if (!from && !to) return '—'
    return `${from ?? '…'} → ${to ?? 'atual'}`
  }

  const containingParentName = (place: Place) =>
    index.currentChain(place).slice(-2)[0]?.name ?? place.parent_name ?? '—'

  const registryPills = (
    <nav className="geo-registry-pills" aria-label="Cadastro de locais">
      <button type="button" className={!parishTab && !cemeteryTab ? 'is-active' : ''} onClick={() => setRegistrySection('lugares')}><MapPin size={15} /> Lugares</button>
      <button type="button" className={parishTab ? 'is-active' : ''} onClick={() => setRegistrySection('paroquias')}><Church size={15} /> Paróquias</button>
      <button type="button" className={cemeteryTab ? 'is-active' : ''} onClick={() => setRegistrySection('cemiterios')}>Cemitérios</button>
    </nav>
  )

  if (cemeteryTab) {
    return <div className={`geo-registry${modalOnly ? ' geo-registry--modal-only' : ''}`}>
      {!modalOnly && <div className="geo-registry-head">{registryPills}</div>}
      <Cemeteries admin={admin}
        initialParish={initialRegistration?.kind === 'cemiterio' && initialRegistration.parent.kind === 'paroquia'
          ? { id: initialRegistration.parent.id, name: initialRegistration.parent.name }
          : undefined}
        initialLocality={initialRegistration?.kind === 'cemiterio' && initialRegistration.parent.kind !== 'paroquia'
          ? initialRegistration.parent : undefined}
        modalOnly={modalOnly}
        onClose={onClose}
        onSaved={onCemeteriesSaved} />
    </div>
  }

  const visible = places.filter(place => place.kind !== 'cemiterio' && parishTab === (place.kind === 'paroquia'))

  return (
    <div className={`geo-registry${modalOnly ? ' geo-registry--modal-only' : ''}`}>
      {registration && <button className="text-link" type="button" onClick={() => backToRecord(createdPlace)}>Voltar ao documento</button>}
      {registration && createdPlace && showReturn && <DialogBackdrop onDismiss={() => setShowReturn(false)}>
        <section className="dialog confirm" role="dialog" aria-modal="true" aria-labelledby="place-return-title">
          <h2 id="place-return-title">Lugar cadastrado</h2>
          <p>Quer voltar ao documento com {createdPlace.name} selecionado?</p>
          <div className="stage-actions">
            <button className="primary-button" type="button" onClick={() => backToRecord(createdPlace)}>Sim, voltar</button>
            <button className="secondary-button" type="button" onClick={() => setShowReturn(false)}>Agora não</button>
          </div>
        </section>
      </DialogBackdrop>}

      <div className="geo-registry-head">
        {registryPills}
        <div className="geo-registry-tools">
          <label className="search-field"><Search size={17} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder={parishTab ? 'Pesquisar nome ou código da paróquia' : 'Pesquisar lugar, aldeia ou alias…'} /></label>
          {!parishTab && <label className="select-field"><select value={kind} onChange={event => setKind(event.target.value)} aria-label="Filtrar por tipo"><option value="">Todos os tipos</option>{ALL_TYPES.map(t => <option key={t.kind} value={t.kind}>{t.label}</option>)}{['freguesia_atual', 'concelho_atual', 'distrito_atual', 'regiao_atual'].map(k => <option key={k} value={k}>{kindLabel[k]}</option>)}</select><ChevronDown size={14} /></label>}
          <span className="filter-count">{visible.length} {parishTab ? 'paróquias' : 'locais'}</span>
          {admin && <button className="primary-button" type="button" onClick={() => openEditor('new')}><Plus size={16} /> Novo lugar</button>}
        </div>
      </div>

      {error && <p className="form-error">{error}</p>}

      <div className="data-table">
        <div className="table-header places-header"><span>{parishTab ? 'Paróquia' : 'Local'}</span><span>{parishTab ? 'Freguesia' : 'Contido em'}</span><span>{parishTab ? 'Código' : 'CAOP'}</span><span>{parishTab ? 'Coordenadas' : 'Vigência'}</span><span /></div>
        {visible.map(place => (
          <div className="table-row places-row geo-row-click" key={place.id} role="button" tabIndex={0}
            onClick={() => setViewing(place)}
            onKeyDown={event => { if (event.key === 'Enter') setViewing(place) }}>
            <div>
              <strong>{place.name}</strong>
              <small>{place.parish_details?.category ?? kindLabel[place.kind] ?? place.kind}{place.aliases?.length ? ` · também: ${place.aliases.join(', ')}` : ''}{place.latitude != null ? ' · com pin' : ''}</small>
            </div>
            <div><small>{containingParentName(place)}</small></div>
            <div><small className="mono">{parishTab ? place.parish_details?.code ?? '—' : [place.freguesia_code, place.concelho_code, place.distrito_code].filter(Boolean).join(' · ') || '—'}</small></div>
            <div><small>{parishTab ? (place.parish_details?.latitude != null ? `${place.parish_details.latitude}, ${place.parish_details.longitude}` : '—') : validity(place)}</small></div>
            <div onClick={event => event.stopPropagation()}>
              {admin && <button className="icon-button bare" onClick={() => openEditor(place)} title="Editar local" type="button"><Pencil size={15} /></button>}
            </div>
          </div>
        ))}
        {!loading && !visible.length && (
          <div className="empty-state"><p>{parishTab ? 'Nenhuma paróquia encontrada.' : 'Nenhum local encontrado.'}</p></div>
        )}
        {loading && <div className="empty-state"><p>A pesquisar…</p></div>}
      </div>

      {viewing && (
        <aside className="geo-drawer" aria-label={`Local ${viewing.name}`}>
          <div className="geo-drawer-head">
            <div className="geo-drawer-arms"><MapPin size={22} aria-hidden="true" /></div>
            <div className="geo-drawer-title">
              <span className="eyebrow">{kindLabel[viewing.kind] ?? viewing.kind}</span>
              <h3>{viewing.name}</h3>
              <p className="mono">{validity(viewing)}</p>
            </div>
            <button className="icon-button bare" type="button" onClick={() => setViewing(null)} aria-label="Fechar"><X size={18} /></button>
          </div>
          <dl className="geo-drawer-facts">
            <div><dt>Contido em</dt><dd>{containingParentName(viewing)}</dd></div>
            <div><dt>CAOP</dt><dd className="mono">{[viewing.freguesia_code, viewing.concelho_code, viewing.distrito_code].filter(Boolean).join(' · ') || '—'}</dd></div>
            {viewing.aliases?.length ? <div><dt>Também conhecido como</dt><dd>{viewing.aliases.join(', ')}</dd></div> : null}
            {viewing.notes ? <div><dt>Notas</dt><dd>{viewing.notes}</dd></div> : null}
          </dl>
          <div className="geo-drawer-actions">
            <button className="secondary-button" type="button" onClick={() => { navigate('/geografia?aba=ficha&unidade=' + viewing.id) }}>Abrir ficha</button>
            {admin && <button className="primary-button" type="button" onClick={() => { const place = viewing; setViewing(null); openEditor(place) }}><Pencil size={15} /> Editar</button>}
          </div>
        </aside>
      )}

      {editing !== null && (
        <DialogBackdrop onDismiss={closeEditor} className="dialog-backdrop" role="presentation" onMouseDown={event => event.target === event.currentTarget && closeEditor()}>
          <form className="dialog geo-place-dialog" onSubmit={save}>
            <div className="dialog-header">
              <div><h2>{editing === 'new' ? (isParish ? 'Cadastrar paróquia' : 'Novo lugar / local dependente') : `Editar ${form.name}`}</h2></div>
              <button className="icon-button bare" onClick={closeEditor} type="button"><X size={19} /></button>
            </div>

            {/* Bloco A — Identidade e classificação */}
            <fieldset className="geo-form-block">
              <legend>A · Identidade e classificação</legend>
              <div className="form-grid">
                <label className="full-field"><span>Nome canónico</span><input required value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} placeholder="Ex.: Monte de Arcas, Carreira, Quinta do Casal" /></label>
                <div className="full-field">
                  <span className="geo-field-label">Tipo de lugar</span>
                  <div className="geo-pills" role="radiogroup" aria-label="Tipo de lugar">
                    {formTypeOptions.map(t => (
                      <button key={t.kind} type="button" role="radio" aria-checked={form.kind === t.kind}
                        className={form.kind === t.kind ? 'is-active' : ''}
                        onClick={() => setForm({ ...form, kind: t.kind })}>{t.label}</button>
                    ))}
                    {isParish && <button type="button" role="radio" aria-checked className="is-active">Paróquia eclesiástica</button>}
                  </div>
                </div>
                <div className="full-field">
                  <span className="geo-field-label">Situação administrativa</span>
                  <div className="geo-pills" role="radiogroup" aria-label="Situação administrativa">
                    {STATUS_OPTIONS.map(option => (
                      <button key={option.value} type="button" role="radio" aria-checked={form.administrativeStatus === option.value}
                        className={form.administrativeStatus === option.value ? 'is-active' : ''}
                        title={option.hint}
                        onClick={() => setForm({ ...form, administrativeStatus: option.value })}>{option.label}</button>
                    ))}
                  </div>
                </div>
                <label className="full-field"><span>Nomes alternativos / aliases</span><input value={form.aliases} onChange={event => setForm({ ...form, aliases: event.target.value })} placeholder="Ex.: Carreyra, Santiago de Carreira, variantes de OCR — separados por vírgula" /></label>
              </div>
              {duplicates.length > 0 && (
                <p className="geo-duplicate" role="alert">
                  Já existe{duplicates.length > 1 ? 'em' : ''} {duplicates.slice(0, 3).map((row, i) => (
                    <span key={row.id}>{i > 0 && ', '}<button type="button" className="text-link" onClick={() => { openEditor(row) }}>{row.name}</button></span>
                  ))} — quer editar em vez de criar?
                </p>
              )}
            </fieldset>

            {/* Bloco B — Hierarquia */}
            <fieldset className="geo-form-block">
              <legend>B · Hierarquia — “Contido em”</legend>
              <div className="form-grid">
                <div className="full-field" ref={parentBoxRef} style={{ position: 'relative' }}>
                  <label htmlFor="place-parent">{isParish ? 'Freguesia civil' : 'Âncora territorial pai'}</label>
                  <input
                    id="place-parent"
                    value={form.parentName}
                    onChange={event => {
                      setParentChanged(true)
                      setForm({ ...form, parentName: event.target.value, parentId: '',
                        parish: { ...form.parish, locality_id: undefined } })
                      setParentOpen(true)
                    }}
                    onFocus={() => setParentOpen(true)}
                    placeholder={isParish ? 'Buscar freguesia…' : 'Freguesia vigente ou histórica…'}
                    autoComplete="off"
                  />
                  {parentOpen && parentResults.length > 0 && (
                    <div className="parent-suggest">
                      {parentResults.map(row => (
                        <button key={row.id} onClick={() => {
                          setForm({ ...form, parentId: row.id, parentName: row.name,
                            freguesiaCode: row.freguesia_code ?? form.freguesiaCode,
                            concelhoCode: row.concelho_code ?? form.concelhoCode,
                            distritoCode: row.distrito_code ?? form.distritoCode })
                          setParentChanged(true)
                          setParentOpen(false)
                        }} type="button">
                          {row.name} <small>{[row.concelho_name, row.distrito_name, kindLabel[row.kind] ?? row.kind].filter(Boolean).join(' · ')}</small>
                        </button>
                      ))}
                    </div>
                  )}
                  {form.parentId && <small>Vinculado a: {form.parentName}{inheritedCodes ? ` · dentro da área de ${inheritedCodes}` : ''}</small>}
                  {editing !== 'new' && !parentChanged && form.parentId !== editing?.parent_id && (
                    <small>O vínculo histórico original a {editing?.parent_name ?? editParent?.name ?? 'uma unidade anterior'} será preservado; esta ficha aparece atualmente sob {form.parentName}.</small>
                  )}
                </div>
                {isParish && form.parentId && (
                  <label><span>Aldeia ou lugar da paróquia (opcional)</span>
                    <select value={form.parish.locality_id ?? ''} onChange={event =>
                      setForm({ ...form, parish: { ...form.parish, locality_id: event.target.value || undefined } })}>
                      <option value="">Sem aldeia ou lugar indicado</option>
                      {data.places.filter(item => ['aldeia', 'lugar'].includes(item.kind) && civilAnchor(item)?.id === form.parentId)
                        .sort((a, b) => a.name.localeCompare(b.name, 'pt'))
                        .map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
                    </select>
                  </label>
                )}
                {codesEditable ? <>
                  <label><span>Cód. freguesia (CAOP)</span><input value={form.freguesiaCode} onChange={event => setForm({ ...form, freguesiaCode: event.target.value })} placeholder="Ex.: 171235" /></label>
                  <label><span>Cód. concelho (CAOP)</span><input value={form.concelhoCode} onChange={event => setForm({ ...form, concelhoCode: event.target.value })} placeholder="Ex.: 1712" /></label>
                  <label><span>Cód. distrito (CAOP)</span><input value={form.distritoCode} onChange={event => setForm({ ...form, distritoCode: event.target.value })} placeholder="Ex.: 17" /></label>
                </> : inheritedCodes ? <p className="geo-inherited-codes">Códigos CAOP herdados do pai: <span className="mono">{inheritedCodes}</span></p> : null}
              </div>
            </fieldset>

            {/* Bloco C — Vigência temporal */}
            <fieldset className="geo-form-block">
              <legend>C · Vigência temporal</legend>
              <div className="form-grid">
                <label><span>Início / primeira menção</span><input type="date" disabled={form.validFromUnknown} value={form.validFrom} onChange={event => setForm({ ...form, validFrom: event.target.value })} /></label>
                <label className="geo-check"><input type="checkbox" checked={form.validFromUnknown} onChange={event => setForm({ ...form, validFromUnknown: event.target.checked })} /> Desconhecida</label>
                <label><span>Precisão do início</span><select disabled={!form.validFrom || form.validFromUnknown} value={form.validFromPrecision} onChange={event => setForm({ ...form, validFromPrecision: event.target.value as Precision })}><option value="">Exata</option>{PRECISION_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
                <label><span>Fim / extinção</span><input type="date" disabled={form.validToCurrent} value={form.validTo} onChange={event => setForm({ ...form, validTo: event.target.value })} /></label>
                <label className="geo-check"><input type="checkbox" checked={form.validToCurrent} onChange={event => setForm({ ...form, validToCurrent: event.target.checked })} /> Atual (vigente)</label>
                <label><span>Precisão do fim</span><select disabled={!form.validTo || form.validToCurrent} value={form.validToPrecision} onChange={event => setForm({ ...form, validToPrecision: event.target.value as Precision })}><option value="">Exata</option>{PRECISION_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
              </div>
              <p className="geo-preview">Pré-visualização: <strong>{validityPreview(form)}</strong></p>
            </fieldset>

            {/* Bloco D — Localização e contexto */}
            <fieldset className="geo-form-block">
              <legend>D · Localização no mapa e contexto (opcional)</legend>
              {isParish ? <div className="form-grid">
                {Object.entries(parishFields).map(([key, label]) => {
                  const field = key as keyof typeof parishFields
                  return <label key={field}><span>{label}</span><input
                    required={field === 'code'} type={field === 'source_url' ? 'url' : 'text'}
                    value={(form.parish[field] as string) ?? ''}
                    onChange={event => setForm({ ...form, parish: { ...form.parish, [field]: event.target.value } })} /></label>
                })}
                <label><span>Latitude</span><input inputMode="decimal" value={form.parishLat} onChange={event => setForm({ ...form, parishLat: event.target.value })} placeholder="Ex.: 41.7256" /></label>
                <label><span>Longitude</span><input inputMode="decimal" value={form.parishLng} onChange={event => setForm({ ...form, parishLng: event.target.value })} placeholder="Ex.: -7.3068" /></label>
              </div> : <div className="form-grid">
                <label><span>Latitude (pin no mapa)</span><input inputMode="decimal" value={form.latitude} onChange={event => setForm({ ...form, latitude: event.target.value })} placeholder="Opcional — graus decimais" /></label>
                <label><span>Longitude (pin no mapa)</span><input inputMode="decimal" value={form.longitude} onChange={event => setForm({ ...form, longitude: event.target.value })} placeholder="Opcional — graus decimais" /></label>
                <label><span>Área (km²)</span><input inputMode="decimal" value={form.areaKm2} onChange={event => setForm({ ...form, areaKm2: event.target.value })} placeholder="Opcional" /></label>
                <label><span>População</span><input inputMode="numeric" value={form.population} onChange={event => setForm({ ...form, population: event.target.value })} placeholder="Opcional — habitantes" /></label>
                <p className="geo-field-hint full-field">Sem coordenadas exatas, o local fica listado na freguesia pai sem pin no mapa.</p>
              </div>}
              <div className="form-grid">
                <label className="full-field"><span>Resumo / notas de pesquisa</span><textarea rows={2} value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })} placeholder="Contexto geográfico ou histórico…" /></label>
                <label><span>Fonte / referência</span><input value={form.source} onChange={event => setForm({ ...form, source: event.target.value })} placeholder="Ex.: Wikipédia, Memórias Paroquiais de 1758" /></label>
                <label><span>URL da fonte</span><input type="url" value={form.sourceUrl} onChange={event => setForm({ ...form, sourceUrl: event.target.value })} placeholder="https://…" /></label>
              </div>
            </fieldset>

            {admin && heraldryPlace && (
              <fieldset className="geo-form-block">
                <legend>Heráldica do concelho</legend>
                {municipalHeraldry?.placeId === heraldryPlace.id && municipalHeraldry.loading
                  && <p className="geo-field-hint">A carregar heráldica existente…</p>}
                {municipalHeraldry?.placeId === heraldryPlace.id && municipalHeraldry.error
                  && <p className="form-error" role="alert">{municipalHeraldry.error}</p>}
                <PlaceHeraldryImport
                  place={heraldryPlace}
                  current={municipalHeraldry?.placeId === heraldryPlace.id ? municipalHeraldry.value : null}
                  admin={admin}
                  onChange={value => {
                    setMunicipalHeraldry({ placeId: heraldryPlace.id, value, loading: false })
                    onHeraldryChange?.(heraldryPlace.id, value)
                  }}
                />
              </fieldset>
            )}

            <fieldset className="geo-form-block">
              <legend>E · Geometria GeoJSON (opcional)</legend>
              <p className="geo-field-hint">Aceita geometria, Feature ou FeatureCollection em longitude/latitude WGS84. Use para aldeias, igrejas e contornos históricos.</p>
              {geometryLoadError && <p className="form-error" role="alert">{geometryLoadError}</p>}
              <label className="full-field"><span>Importar ficheiro GeoJSON</span><input type="file" accept=".geojson,.json,application/geo+json,application/json"
                onChange={event => {
                  const file = event.currentTarget.files?.[0]
                  if (!file) return
                  void file.text().then(text => {
                    try {
                      const parsed: unknown = JSON.parse(text)
                      if (!parsed || typeof parsed !== 'object' || !('type' in parsed)) {
                        throw new Error('O ficheiro não contém um objeto GeoJSON.')
                      }
                      setGeojsonText(JSON.stringify(parsed, null, 2))
                      setGeometryLoadError('')
                    } catch (reason) {
                      setGeometryLoadError(reason instanceof Error ? reason.message : 'O ficheiro GeoJSON é inválido.')
                    }
                  }).catch(reason => setGeometryLoadError(reason instanceof Error ? reason.message : 'Não foi possível ler o ficheiro GeoJSON.'))
                }} /></label>
              <label className="full-field"><span>GeoJSON</span><textarea rows={5} value={geojsonText}
                onChange={event => { setGeojsonText(event.target.value); setGeometryLoadError('') }}
                placeholder='{"type":"Polygon","coordinates":[...]}' /></label>
              {mergeMessage && <p role="status">{mergeMessage}</p>}
              {mergePredecessors.length > 0 && (
                <div className="geo-merge-boundaries">
                  <p>{mergePredecessors.length} freguesias históricas ligadas por sucessão pós-2013. Importe os seus contornos antes de unir.</p>
                  <button className="secondary-button" type="button" disabled={merging} onClick={() => void mergeBoundaries()}>
                    {merging ? 'A unir…' : 'Unir Contornos'}
                  </button>
                </div>
              )}
            </fieldset>

            {saveError && <p className="form-error" role="alert">{saveError}</p>}
            <div className="dialog-footer">
            <button className="secondary-button" onClick={closeEditor} type="button">Cancelar</button>
              <button className="primary-button" disabled={saving} type="submit">{saving ? 'Salvando…' : isParish ? 'Guardar paróquia' : 'Guardar lugar'}</button>
            </div>
          </form>
        </DialogBackdrop>
      )}
    </div>
  )
}
