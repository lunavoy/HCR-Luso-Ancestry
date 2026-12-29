import { PlaceNavigation, ImageGallery, usePlaceSection } from './PlaceNavigation'
import { BookCoverage, Population, useLocalBooks } from './PlaceResearch'
import { localHistory } from './localHistory'
import { GeographyContextBar } from './GeographyContextBar'
import { Cemeteries } from '../places/Cemeteries'
import './place-profile.css'
import { useEffect, useMemo, useState } from 'react'
import { History, ArrowRight, Church, House, Landmark, Loader2, MapPin, Plus, Save, Search, Tombstone, X } from 'lucide-react'
import { apiDataService } from '../../services/dataService'
import { placeIdentity } from '../../services/placeIdentityService'
import { listCemeteries, type Cemetery } from '../../services/stageService'
import { useAccountAccess } from '../auth/AccountAccess'
import { PlaceIdentityImports, PlaceCollections } from '../places/PlaceIdentity'
import { ParishPatronage } from '../places/ParishPatronage'
import { DocumentHierarchyBrowser } from '../organization/DocumentHierarchyBrowser'
import { GeographyRegistry } from './GeographyRegistry'
import type { PlaceProfile } from '../../types/placeIdentity'
import type { Place, PlaceNameVariantType, PlaceRelationship, PlaceRelationshipType } from '../../types/domain'
import { useGeography } from './context'
import { TerritoryList, TerritoryOverview } from './TerritoryOverview'
import { boundaryEdition, boundarySource } from './territorialBoundaries'
import { kindLabel, yearOf } from './shared'

const relationshipLabel: Record<PlaceRelationshipType, string> = {
  administrative_parent: 'Pertence administrativamente a',
  ecclesiastical_parish: 'Associada à paróquia eclesiástica',
  administrative_successor: 'Sucedeu a / sucessora de',
}

const nameTypeLabel: Record<PlaceNameVariantType, string> = {
  official_name: 'Nome oficial documentado',
  historical_name: 'Nome histórico',
  alternative_name: 'Forma alternativa',
  archive_name: 'Forma usada pelo arquivo',
  orago: 'Orago (santo/título da paróquia)',
}

const eventKindLabel: Record<string, string> = {
  memoria: 'História local',
  criacao: 'Criação / 1.ª referência',
  nome: 'Alteração de nome / grafia',
  admin: 'Alteração administrativa / limites',
  eclesiastica: 'Relação eclesiástica',
  sucessao: 'Extinção / Agregação',
  uniao: 'União de freguesias',
  historica: 'Transição administrativa por verificar',
  restauracao: 'Restauração / desagregação',
  heraldica: 'Heráldica / ordenação legal',
}

interface GeoEvent {
  id: string
  sort: number
  date: string
  kind: keyof typeof eventKindLabel
  title: string
  detail: string
  source?: string | null
}

const DEPENDENT_KINDS = new Set(['aldeia', 'lugar', 'quinta', 'casal', 'sitio', 'toponimo'])
const EMPTY_CEMETERIES: Cemetery[] = []

interface SourceEntry {
  number: number
  url: string
  label: string
  linkText: string
  suffix: string
  related: string[]
}

function sourceUrls(value?: string | null): string[] {
  return Array.from((value ?? '').matchAll(/https?:\/\/[^\s<>"'`]+/giu), ([candidate]) =>
    candidate.replace(/[),.;!?]+$/u, '')).filter(Boolean)
}

function cleanSourceText(value: string): string {
  return value
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/giu, '$1')
    .replace(/https?:\/\/[^\s<>"'`]+/giu, '')
    .replace(/\s+([,.;:!?])/gu, '$1')
    .replace(/\s{2,}/gu, ' ')
    .trim()
}

function normalizedSourceUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

/** Tag de situação da mini ficha: ativa / extinta / unida (ou histórica/por verificar). */
const situacaoLabel = (status?: string | null) =>
  status === 'active' ? 'Ativa'
    : status === 'extinct' ? 'Extinta'
      : status === 'unida' ? 'Unida'
        : status === 'historical' ? 'Histórica' : 'Por verificar'

/** Grupo territorial de uma unidade (distrito / concelho / fregueira / lugar). */
function placeGroup(place: Place): 'distrito' | 'concelho' | 'fregueira' | 'lugar' {
  return ['distrito_atual', 'distrito', 'regiao_atual'].includes(place.kind) ? 'distrito'
    : place.kind.startsWith('concelho') ? 'concelho'
      : place.kind.startsWith('freg') ? 'fregueira'
        : 'lugar'
}

/** Forma por nível: distrito=pentágono, concelho=quadrado, fregueira=triângulo, lugar=bolinha. */
function LevelShape({ group }: { group: 'distrito' | 'concelho' | 'fregueira' | 'lugar' }) {
  const d = {
    distrito: 'M12 1.5 L21.5 8.6 L17.9 21.5 L6.1 21.5 L2.5 8.6 Z',
    concelho: 'M4 4 H20 V20 H4 Z',
    fregueira: 'M12 3 L21 19.5 H3 Z',
    lugar: 'M12 3.5 A8.5 8.5 0 1 0 12.01 3.5 Z',
  }[group]
  return <svg viewBox="0 0 24 24" width="13" height="13" className={`geo-level-shape shape-${group}`} aria-hidden="true"><path d={d} /></svg>
}

/** Código CAOP do nível da unidade; lugares mostram o da freguesia que os contém. */
function unitCode(place: Place): string | null {
  const group = placeGroup(place)
  if (group === 'distrito') return place.distrito_code ?? null
  if (group === 'concelho') return place.concelho_code ?? null
  return place.freguesia_code ?? null
}


/** Ordem fixa dos níveis nas listas de relações territoriais. */
function relRank(place: Place): number {
  const group = placeGroup(place)
  if (group === 'distrito') return 0
  if (group === 'concelho') return 1
  if (group === 'fregueira') return 2
  if (place.kind === 'paroquia' || place.kind === 'igreja') return 4
  if (place.kind === 'cemiterio') return 5
  if (place.kind === 'aldeia') return 3
  return 6
}

/** Rótulo do nível para as listas de relações territoriais. */
function relKindLabel(place: Place): string | null {
  const group = placeGroup(place)
  if (group === 'distrito') return 'Distrito'
  if (group === 'concelho') return 'Concelho'
  if (group === 'fregueira') return 'Freguesia'
  if (place.kind === 'aldeia') return 'Aldeia'
  if (place.kind === 'paroquia' || place.kind === 'igreja') return 'Paróquia / Igreja'
  if (place.kind === 'cemiterio') return 'Cemitério'
  return null
}

function relationPlaces(items: Place[], currentPlaceId?: string): Place[] {
  const unique = new Map(items.map(item => [item.id, item]))
  return [...unique.values()]
    .filter(item => item.id !== currentPlaceId && relKindLabel(item) !== null)
    .sort((a, b) => relRank(a) - relRank(b) || a.name.localeCompare(b.name, 'pt'))
}

function PlaceTypeIcon({ place, size = 15 }: { place: Place; size?: number }) {
  const group = placeGroup(place)
  if (group !== 'lugar') return <LevelShape group={group} />
  if (place.kind === 'paroquia' || place.kind === 'igreja') return <Church size={size} aria-hidden="true" />
  if (place.kind === 'cemiterio') return <Tombstone size={size} aria-hidden="true" />
  if (['aldeia', 'lugar', 'quinta', 'casal', 'sitio', 'toponimo'].includes(place.kind)) {
    return <House size={size} aria-hidden="true" />
  }
  return <LevelShape group={group} />
}

function RelationPlaceIcon({ place }: { place: Place }) {
  return <PlaceTypeIcon place={place} />
}

export function GeographyFicha() {
  const { data, index, selectedId, tab, selectPlace, asOf: referenceYear, focusAtlas, reload, setTab, setRegistrySection } = useGeography()
  const { section, open } = usePlaceSection()
  const asOf = section === 'territorio' ? referenceYear : null
  const [eventFilter, setEventFilter] = useState('')
  const { admin } = useAccountAccess()
  const [profile, setProfile] = useState<{ placeId: string; value?: PlaceProfile; error?: string }>()
  const [cemeteryResult, setCemeteryResult] = useState<{ placeId: string; rows: Cemetery[]; error?: string } | null>(null)
  const [registrationIntent, setRegistrationIntent] = useState<{ kind: 'paroquia' | 'cemiterio'; parent: Place } | null>(null)
  const [editingPlace, setEditingPlace] = useState<Place | null>(null)

  // Formulários de relações e nomes.
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [editingRelation, setEditingRelation] = useState<string | null>(null)
  const [form, setForm] = useState({ relationship_type: 'administrative_parent' as PlaceRelationshipType, target_place_id: '', valid_from_year: '', valid_to_year: '', source_reference: '', notes: '' })
  const [nameFormOpen, setNameFormOpen] = useState(false)
  const [editingNameId, setEditingNameId] = useState<string | null>(null)
  const [nameForm, setNameForm] = useState({ name: '', name_type: 'alternative_name' as PlaceNameVariantType, valid_from: '', valid_to: '', source_reference: '', notes: '' })
  // Catálogo de fichas (estado vazio): pesquisa retrátil + filtro por nível.
  const [catalogQuery, setCatalogQuery] = useState('')
  const [catalogExpanded, setCatalogExpanded] = useState(false)
  const [catalogGroup, setCatalogGroup] = useState<'todos' | 'distrito' | 'concelho' | 'fregueira' | 'lugar' | 'aldeia' | 'paroquia' | 'cemiterio'>('todos')
  const [armsMap, setArmsMap] = useState<Record<string, string>>({})

  const place = tab !== 'catalogo' && selectedId ? index.byId.get(selectedId) : undefined

  // Brasões em lote (mesma fonte do mapa) para as mini fichas do catálogo.
  useEffect(() => {
    if (place) return
    let live = true
    placeIdentity.mapHeraldry()
      .then(map => {
        if (!live) return
        const byPlace: Record<string, string> = {}
        for (const entries of Object.values(map)) {
          for (const entry of entries) byPlace[entry.place_id] = entry.arms_image_url
        }
        setArmsMap(byPlace)
      })
      .catch(() => { /* brasões são opcionais no catálogo */ })
    return () => { live = false }
  }, [place])
  const local = localHistory(place)
  const places = data.places
  const byId = index.byId
  const placeId = place?.id
  const currentCemeteryResult = cemeteryResult?.placeId === place?.id ? cemeteryResult : null
  const cemeteries = currentCemeteryResult?.rows ?? EMPTY_CEMETERIES
  const cemeteriesLoading = Boolean(place && !currentCemeteryResult)
  const cemeteriesError = currentCemeteryResult?.error ?? ''

  useEffect(() => {
    if (!placeId) return
    const controller = new AbortController()
    listCemeteries()
      .then(rows => { if (!controller.signal.aborted) setCemeteryResult({ placeId, rows }) })
      .catch(reason => {
        if (!controller.signal.aborted) setCemeteryResult({
          placeId,
          rows: [],
          error: reason instanceof Error ? reason.message : 'Não foi possível carregar os cemitérios.',
        })
      })
    return () => controller.abort()
  }, [placeId])

  useEffect(() => {
    if (!placeId) return
    const controller = new AbortController()
    placeIdentity.profile(placeId)
      .then(value => { if (!controller.signal.aborted) setProfile({ placeId, value }) })
      .catch(reason => { if (!controller.signal.aborted) setProfile({ placeId, error: reason instanceof Error ? reason.message : 'Ficha indisponível.' }) })
    return () => controller.abort()
  }, [placeId])

  const relationships = useMemo(() => data.relationships
    .filter(row => row.subject_place_id === place?.id || row.target_place_id === place?.id)
    .sort((a, b) => (a.valid_from_year ?? 0) - (b.valid_from_year ?? 0)),
    [data.relationships, place?.id])
  const nameVariants = useMemo(() => (data.name_variants ?? []).filter(row => row.place_id === place?.id),
    [data.name_variants, place?.id])

  const chain = useMemo(() => place ? index.chainAt(place, asOf) : [], [place, index, asOf])

  const events = useMemo<GeoEvent[]>(() => {
    if (!place) return []
    const list: GeoEvent[] = []
    for (const [year, title, detail] of local?.events ?? []) {
      list.push({id: 'local-'+year, sort:year, date:String(year), title, detail, kind:'memoria', source:local?.source})
    }
    const from = yearOf(place.valid_from)
    if (from) list.push({ id: 'from', sort: from, date: place.valid_from!.slice(0, 10), kind: 'criacao', title: 'Início da vigência registada', detail: place.valid_from_precision && place.valid_from_precision !== 'exact' ? 'Data aproximada no cadastro territorial.' : 'Conforme o cadastro territorial.' })
    for (const variant of nameVariants) {
      const y = yearOf(variant.valid_from)
      if (!y) continue
      list.push({ id: `name-${variant.id}`, sort: y, date: variant.valid_from!.slice(0, 10), kind: 'nome', title: `Nome: ${variant.name}`, detail: nameTypeLabel[variant.name_type], source: variant.source_reference })
    }
    for (const rel of relationships) {
      const y = rel.valid_from_year
      if (y == null) continue
      const other = byId.get(rel.subject_place_id === place.id ? rel.target_place_id : rel.subject_place_id)
      const outgoing = rel.subject_place_id === place.id
      const kind = rel.relationship_type === 'administrative_successor'
        ? (place.administrative_status === 'unida' ? 'uniao'
          : place.administrative_status === 'extinct' ? 'sucessao'
            : place.administrative_status === 'historical' ? 'historica' : 'restauracao')
        : rel.relationship_type === 'ecclesiastical_parish' ? 'eclesiastica' : 'admin'
      const relationTitle = !outgoing
        ? ({administrative_parent:'Passou a abranger',ecclesiastical_parish:'Recebeu vínculo eclesiástico',administrative_successor:'Sucessão administrativa de'})[rel.relationship_type]
        : rel.relationship_type === 'administrative_successor'
        && place.administrative_status === 'unida'
        ? 'Unida em'
        : rel.relationship_type === 'administrative_successor'
          && place.administrative_status === 'historical'
          ? 'Sucessora provável de'
          : relationshipLabel[rel.relationship_type]
      list.push({
        id: `rel-${rel.id}`, sort: y, date: String(y), kind,
        title: `${relationTitle}${other ? ` — ${other.name}` : ''}`,
        detail: outgoing
          ? `Registado vínculo com ${other?.name ?? 'outra unidade'} a partir de ${y}${rel.valid_to_year ? ` até ${rel.valid_to_year}` : ''}.`
          : `Relação registada a partir de ${y}.`,
        source: rel.source_reference,
      })
    }
    const to = yearOf(place.valid_to)
    if (to && place.valid_to) {
      const unida = place.administrative_status === 'unida'
      const porVerificar = place.administrative_status === 'historical'
      list.push({
        id: 'to', sort: to, date: place.valid_to.slice(0, 10),
        kind: unida ? 'uniao' : porVerificar ? 'historica' : 'sucessao',
        title: unida ? 'Integrada numa união de freguesias'
          : porVerificar ? 'Transição administrativa por verificar' : 'Extinção / agregação',
        detail: `Vigência terminada em ${to}.`,
      })
    }
    const heraldry = profile?.placeId === place.id ? profile.value?.heraldry : undefined
    if (heraldry) {
      const steps: [string | null | undefined, string][] = [
        [heraldry.opinion_date, 'Parecer da Comissão de Heráldica'],
        [heraldry.assembly_date, 'Aprovação em assembleia'],
        [heraldry.publication_date, heraldry.publication || 'Publicação da ordenação'],
      ]
      for (const [date, label] of steps) {
        const y = yearOf(date)
        if (y) list.push({ id: `her-${label}`, sort: y, date: date!.slice(0, 10), kind: 'heraldica', title: label, detail: 'Ordenação heráldica.' })
      }
    }
    return list.sort((a, b) => a.sort - b.sort)
  }, [place, nameVariants, relationships, byId, profile, local])

  const prof = profile && profile.placeId === place?.id ? profile.value : undefined
  const heraldry = prof?.heraldry
  const sources = useMemo<SourceEntry[]>(() => {
    const entries = new Map<string, Omit<SourceEntry, 'number'>>()
    const add = (value: string | null | undefined, label: string, linkText: string, suffix = '') => {
      if (!value) return
      const url = normalizedSourceUrl(value)
      if (!url) return
      if (entries.has(url)) return
      const hostname = new URL(url).hostname.replace(/^www\./u, '')
      entries.set(url, { url, label, linkText: linkText || hostname, suffix, related: [] })
    }
    const addText = (value?: string | null) => {
      if (!value) return
      const label = cleanSourceText(value)
      for (const candidate of sourceUrls(value)) {
        const url = normalizedSourceUrl(candidate)
        if (!url) continue
        const existing = entries.get(url)
        if (existing) {
          if (label && label !== existing.label && !existing.related.includes(label)) existing.related.push(label)
          continue
        }
        add(url, label ? `${label} · ` : '', '')
      }
    }

    add(local?.source, 'História e cultura · ', 'Freguesia de ' + place?.name)
    add(local?.census?.source, 'Censos · ', 'Município de Valpaços · INE 2011 e 2021')
    const edition = boundaryEdition(asOf)
    if (edition && (place?.distrito_code || place?.concelho_code)) {
      const source = boundarySource(edition)
      add(source.url, 'Limites administrativos · ', source.label)
    }
    if (heraldry?.source_url) {
      add(heraldry.source_url, 'Imagens: ', heraldry.credit.name || heraldry.source_name,
        ' · ordenação publicada em Diário da República')
    }
    if (prof?.wikipedia?.url) add(prof.wikipedia.url, 'Wikipédia: ', prof.wikipedia.title || place?.name || '')
    addText(prof?.wikipedia?.extract)
    addText(heraldry?.publication)
    addText(place?.notes)
    if (place?.parish_details?.source_url) add(place.parish_details.source_url, 'Cadastro eclesiástico · ', place.name)
    for (const variant of nameVariants) {
      addText(variant.source_reference)
      addText(variant.notes)
    }
    for (const relationship of relationships) {
      addText(relationship.source_reference)
      addText(relationship.notes)
    }
    for (const event of events) addText(event.source)

    return [...entries.values()].map((entry, index) => ({ ...entry, number: index + 1 }))
  }, [asOf, events, heraldry, nameVariants, place, prof, relationships, local])

  const successorPlaces = relationships.filter(row => row.relationship_type === 'administrative_successor' && row.subject_place_id === place?.id)
    .map(row => byId.get(row.target_place_id)).filter(Boolean) as Place[]
  const predecessorPlaces = relationships.filter(row => row.relationship_type === 'administrative_successor' && row.target_place_id === place?.id)
    .map(row => byId.get(row.subject_place_id)).filter(Boolean) as Place[]
  const openRegistration = (kind: 'paroquia' | 'cemiterio', localId: string) => {
    const parent = byId.get(localId)
    if (!parent) {
      setError('Não foi possível abrir o cadastro: a unidade selecionada já não está disponível.')
      return
    }
    setRegistrySection(kind === 'paroquia' ? 'paroquias' : 'cemiterios')
    setRegistrationIntent({ kind, parent })
  }
  const openPlaceEditor = () => {
    if (!admin || !place) return
    setRegistrySection(place.kind === 'paroquia' ? 'paroquias' : 'lugares')
    setEditingPlace(place)
  }

  const territorialPlaces = useMemo(() => {
    if (!place) return []
    return places.filter(item => {
      if (item.id === place.id || item.kind === 'cemiterio') return false
      if (asOf == null && (item.valid_to || ['extinct','historical','unida'].includes(item.administrative_status ?? ''))) return false
      if (asOf != null && ((yearOf(item.valid_from) ?? 0) > asOf || (yearOf(item.valid_to) ?? Infinity) < asOf)) return false
      const parentTrail = index.chainAt(item, asOf)
      return parentTrail.some(parent => parent.id === place.id)
        || (item.kind === 'paroquia' && item.parent_id === place.id)
        || item.parish_details?.locality_id === place.id
    })
  }, [place, places, index, asOf])

  const associatedParishIds = new Set(territorialPlaces.filter(item => item.kind === 'paroquia').map(item => item.id))
  const territorialIds = useMemo(() => new Set([place?.id, ...territorialPlaces.map(item => item.id)]), [place, territorialPlaces])
  for (const relation of data.relationships) {
    if (relation.relationship_type !== 'ecclesiastical_parish' || !territorialIds.has(relation.subject_place_id)) continue
    if (asOf != null && ((relation.valid_from_year ?? 0) > asOf || (relation.valid_to_year ?? Infinity) < asOf)) continue
    if (asOf == null && relation.valid_to_year != null) continue
    associatedParishIds.add(relation.target_place_id)
  }
  if (place?.kind === 'paroquia') associatedParishIds.add(place.id)
  const localParishes = [...associatedParishIds].flatMap(id => {
    const parish = byId.get(id)
    return parish?.kind === 'paroquia' ? [parish] : []
  }).sort((a, b) => a.name.localeCompare(b.name, 'pt'))
  const localCemeteries = cemeteries.filter(item => {
    const locality = item.cemetery_details.locality_id
    return locality ? territorialIds.has(locality) || (place?.kind === 'paroquia' && item.parent_id === place.id)
      : associatedParishIds.has(item.parent_id)
  })

  const unionPlaces = useMemo(() => {
    if (!place) return []
    const coMembers = successorPlaces.length
      ? data.relationships
          .filter(row => row.relationship_type === 'administrative_successor'
            && successorPlaces.some(successor => successor.id === row.target_place_id)
            && row.subject_place_id !== place.id)
          .map(row => byId.get(row.subject_place_id))
          .filter((item): item is Place => Boolean(item))
      : []
    const seen = new Set<string>()
    return [...predecessorPlaces, ...successorPlaces, ...coMembers]
      .filter(item => item.id !== place.id && !seen.has(item.id) && seen.add(item.id))
  }, [place, successorPlaces, predecessorPlaces, data.relationships, byId])

  const hierarchyPlaces = chain.filter(item => item.id !== place?.id)
  const documentedLocalityId = place?.parish_details?.locality_id
    ?? cemeteries.find(item => item.id === place?.id)?.cemetery_details.locality_id
  const documentedLocality = documentedLocalityId ? byId.get(documentedLocalityId) : undefined
  const unionMembers = relationPlaces(unionPlaces, place?.id)
  const unionIds = new Set(unionMembers.map(item => item.id))
  const historicPlaces = section !== 'territorio' ? [] : relationPlaces(places.filter(item => {
    if (unionIds.has(item.id) || !item.valid_to || !['distrito', 'concelho', 'freguesia'].includes(item.kind)) return false
    if (!place) return false
    if (placeGroup(place) === 'distrito') return item.distrito_code === place.distrito_code
    if (placeGroup(place) === 'concelho') return item.concelho_code === place.concelho_code
    return index.chainAt(item, asOf).some(parent => parent.id === place.id)
  }), place?.id)

  const renderPlaceRelation = (item: Place) => {
    const locality = item.parish_details?.locality_id ? byId.get(item.parish_details.locality_id) : undefined
    return <li key={item.id} className="geo-relation-place">
      <span className="geo-relation-icon"><RelationPlaceIcon place={item} /></span>
      <div>
        <button type="button" className="text-link" onClick={() => selectPlace(item.id)}>{item.name}</button>
        <small>{[kindLabel[item.kind], locality?.name, item.concelho_name].filter(Boolean).join(' · ')}</small>
      </div>
    </li>
  }

  const targetKind = form.relationship_type === 'ecclesiastical_parish'
    ? 'paroquia'
    : form.relationship_type === 'administrative_successor'
      ? ({ freguesia: 'freguesia_atual', concelho: 'concelho_atual', distrito: 'distrito_atual' } as Record<string, string>)[place?.kind ?? '']
      : place?.kind === 'concelho_atual' || place?.kind === 'concelho'
        ? 'distrito'
        : DEPENDENT_KINDS.has(place?.kind ?? '') || place?.kind === 'aldeia' || place?.kind === 'lugar'
          ? 'freguesia'
          : place?.kind.startsWith('freguesia') ? 'concelho' : undefined
  const targetKinds = targetKind === 'distrito' ? ['distrito', 'distrito_atual', 'regiao_atual']
    : targetKind === 'freguesia' ? ['freguesia', 'freguesia_atual']
      : targetKind ? [targetKind, `${targetKind}_atual`] : []
  const targetOptions = !admin || !formOpen || !targetKinds.length ? [] : places.filter(item => targetKinds.includes(item.kind) && item.id !== place?.id)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt'))

  const saveRelationship = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!place || !form.target_place_id) return
    const from = form.valid_from_year ? Number(form.valid_from_year) : null
    const to = form.valid_to_year ? Number(form.valid_to_year) : null
    if (from !== null && to !== null && to < from) { setError('O ano final não pode ser anterior ao inicial.'); return }
    setSaving(true); setError('')
    try {
      const input = {
        subject_place_id: place.id, target_place_id: form.target_place_id,
        relationship_type: form.relationship_type, valid_from_year: from, valid_to_year: to,
        source_reference: form.source_reference.trim() || null, notes: form.notes.trim() || null,
      }
      if (editingRelation) await apiDataService.updatePlaceRelationship(editingRelation, input)
      else await apiDataService.createPlaceRelationship(input)
      setFormOpen(false); setEditingRelation(null)
      await reload()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível guardar a relação.') }
    finally { setSaving(false) }
  }

  const removeRelationship = async (relationship: PlaceRelationship) => {
    if (!window.confirm('Remover esta relação territorial?')) return
    try { await apiDataService.deletePlaceRelationship(relationship.id); await reload() }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível remover a relação.') }
  }

  const saveNameVariant = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!place || !nameForm.name.trim()) return
    if (nameForm.valid_from && nameForm.valid_to && nameForm.valid_to < nameForm.valid_from) { setError('A data final do nome não pode ser anterior à inicial.'); return }
    setSaving(true); setError('')
    try {
      const input = {
        place_id: place.id, name: nameForm.name.trim(), name_type: nameForm.name_type,
        valid_from: nameForm.valid_from || null, valid_to: nameForm.valid_to || null,
        source_reference: nameForm.source_reference.trim() || null, notes: nameForm.notes.trim() || null,
      }
      if (editingNameId) await apiDataService.updatePlaceNameVariant(editingNameId, input)
      else await apiDataService.createPlaceNameVariant(input)
      setNameFormOpen(false); setEditingNameId(null)
      await reload()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível guardar a forma do nome.') }
    finally { setSaving(false) }
  }

  const openRelationForm = (relationship?: PlaceRelationship) => {
    setEditingRelation(relationship?.id ?? null)
    setForm(relationship ? {
      relationship_type: relationship.relationship_type, target_place_id: relationship.target_place_id,
      valid_from_year: relationship.valid_from_year ? String(relationship.valid_from_year) : '',
      valid_to_year: relationship.valid_to_year ? String(relationship.valid_to_year) : '',
      source_reference: relationship.source_reference ?? '', notes: relationship.notes ?? '',
    } : { relationship_type: 'administrative_parent', target_place_id: '', valid_from_year: '', valid_to_year: '', source_reference: '', notes: '' })
    setFormOpen(true)
  }


  const currentChain = useMemo(() => place ? index.currentChain(place) : [],[place,index])
  const books = useLocalBooks(place, currentChain, territorialIds, prof?.collections.map(c=>c.id) ?? [])
  const [catalogLimit, setCatalogLimit] = useState(60)
  // --- Catálogo de fichas: pesquisa retrátil + pills por nível + lista alfabética ---
  if (!place) {
    const groupOf = (item: Place) => ['aldeia','paroquia','cemiterio'].includes(item.kind) ? item.kind : placeGroup(item)
    const q = catalogQuery.trim().toLocaleLowerCase('pt')
    const catalog = places
      .filter(item => catalogGroup === 'todos' || groupOf(item) === catalogGroup)
      .filter(item => !q || `${item.name} ${(item.aliases ?? []).join(' ')}`.toLocaleLowerCase('pt').includes(q))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt'))
    const groupCounts = (['distrito', 'concelho', 'fregueira', 'aldeia', 'paroquia', 'cemiterio', 'lugar'] as const)
      .map(g => ({ g, n: places.filter(item => groupOf(item) === g).length }))
    const groupLabel: Record<string, string> = { todos: 'Todos', distrito: 'Distritos', concelho: 'Concelhos', fregueira: 'Freguesias', aldeia:'Aldeias', paroquia:'Paróquias', cemiterio:'Cemitérios', lugar:'Outros' }
    const crumbOf = (item: Place) => index.currentChain(item)
      .filter(chainItem => chainItem.id !== item.id).map(chainItem => chainItem.name).slice(-2).join(' › ')
    return (
      <div className="geo-fichas-catalog">
        <header className="geo-fichas-head">
          <div>
            <p className="eyebrow">Registos territoriais</p>
            <h2>Catálogo de locais</h2>
            <p className="geo-fichas-sub">Selecione um cartão para abrir a ficha completa do local.</p>
          </div>
          <button type="button" className="primary-button" onClick={() => setTab('registar')}>
            <Plus size={15} aria-hidden="true" /> Novo local
          </button>
        </header>

        <div className="geo-fichas-toolbar">
          {!catalogExpanded ? (
            <button type="button" className="geo-search-fab" onClick={() => setCatalogExpanded(true)}
              aria-label="Abrir pesquisa de fichas" title="Pesquisar">
              <Search size={15} aria-hidden="true" />
            </button>
          ) : (
            <div className="geo-search-pop geo-search-pop--static" key="catalog-search">
              <div className="geo-mapcard-search">
                <Search size={15} aria-hidden="true" />
                <input
                  autoFocus
                  value={catalogQuery}
                  onChange={event => setCatalogQuery(event.target.value)}
                  placeholder="Pesquisar ficha por nome ou alias"
                  aria-label="Pesquisa de fichas"
                />
                <button type="button" className="geo-search-close" onClick={() => { setCatalogExpanded(false); setCatalogQuery('') }} aria-label="Fechar pesquisa">
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
          <div className="geo-pills" role="group" aria-label="Filtrar fichas por nível">
            <button type="button" className={catalogGroup === 'todos' ? 'is-active' : ''} onClick={() => setCatalogGroup('todos')}>
              Todos <span className="mono">{places.length}</span>
            </button>
            {groupCounts.map(({ g, n }) => (
              <button key={g} type="button" className={catalogGroup === g ? 'is-active' : ''} onClick={() => setCatalogGroup(g)}>
                {groupLabel[g]} <span className="mono">{n}</span>
              </button>
            ))}
          </div>
          <span className="geo-mapcard-count">{catalog.length} {catalog.length === 1 ? 'ficha' : 'fichas'}</span>
        </div>

        <div className="geo-fichas-grid">
          {catalog.slice(0,catalogLimit).map(item => {
            
            const arms = armsMap[item.id]
            const situacao = item.administrative_status ?? 'unknown'
            const location = [
              crumbOf(item),
              item.latitude != null && item.longitude != null ? `${Number(item.latitude).toFixed(3)}, ${Number(item.longitude).toFixed(3)}` : '',
            ].filter(Boolean).join(' · ')
            return (
              <button key={item.id} type="button" className="geo-mini-ficha" onClick={() => selectPlace(item.id)}>
                <span className="geo-mini-top">
                  <PlaceTypeIcon place={item} />
                  <span className="geo-mini-kind">{(kindLabel[item.kind] ?? item.kind).toUpperCase()}</span>
                </span>
                <span className="geo-mini-body">
                  {arms
                    ? <img className="geo-mini-arms" src={arms} alt={`Brasão de ${item.name}`} loading="lazy" />
                    : <span className="geo-mini-arms geo-mini-arms--empty" aria-hidden="true">{item.name.charAt(0).toUpperCase()}</span>}
                  <span className="geo-mini-text">
                    <strong>{item.name}</strong>
                    <small>{location || 'Localização por registar'}</small>
                  </span>
                </span>
                <span className={`geo-mini-tag situacao-${situacao}`}>{situacaoLabel(situacao)}</span>
              </button>
            )
          })}
          {catalog.length > catalogLimit && <button className="secondary-button" onClick={()=>setCatalogLimit(n=>n+60)}>Mostrar mais fichas</button>}
          {catalog.length === 0 && <p className="geo-fichas-empty">Nenhuma ficha encontrada.</p>}
        </div>
      </div>
    )
  }

  const sourceNumbersByUrl = new Map(sources.map(source => [source.url, source.number]))
  const markersFor = (...values: (string | null | undefined)[]) => {
    const numbers = new Set<number>()
    for (const value of values) {
      for (const candidate of sourceUrls(value)) {
        const url = normalizedSourceUrl(candidate)
        const number = url ? sourceNumbersByUrl.get(url) : undefined
        if (number) numbers.add(number)
      }
    }
    if (!numbers.size) return null
    return <span className="geo-source-citations">{[...numbers].map(number =>
      <sup key={number}><a href={`#geo-source-${number}`} aria-label={`Fonte ${number}`}>{number}</a></sup>)}</span>
  }
  const situacao = place.administrative_status ?? 'unknown'
  const effectiveSituacao = situacao
  const periodLabel = place.valid_from || place.valid_to
    ? `${yearOf(place.valid_from) ?? 'Desconhecido'} – ${yearOf(place.valid_to) ?? 'Atual'}`
    : 'Vigência sem datas registadas'
  const coordsLabel = place.latitude != null && place.longitude != null
    ? `${Number(place.latitude).toFixed(4)}, ${Number(place.longitude).toFixed(4)}`
    : '—'

  const detailGroup = placeGroup(place)
  const codes = [place.distrito_code, place.concelho_code, place.freguesia_code].filter(Boolean)
  const eyebrowText = ['historical','extinct','unida'].includes(effectiveSituacao) && !place.kind.endsWith('_atual')
    ? (kindLabel[place.kind] ?? 'Local') + ' · ' + situacaoLabel(effectiveSituacao)
    : detailGroup === 'lugar'
    ? (kindLabel[place.kind] ?? 'Local')
    : place.kind === 'regiao_atual' ? kindLabel[place.kind] : { distrito: 'Distrito', concelho: 'Concelho', fregueira: 'Freguesia' }[detailGroup]

  const currentParents = currentChain.filter(item => item.id !== place.id && !item.valid_to &&
    !['distrito','concelho','freguesia'].includes(item.kind) &&
    !['extinct','unida','historical'].includes(item.administrative_status ?? ''))
  // Nunca usar como caminho de navegação uma unidade civil de outra época.
  for (const [rank, kind, field] of [
    [0,'distrito_atual','distrito_code'],
    [1,'concelho_atual','concelho_code'],
    [2,'freguesia_atual','freguesia_code'],
  ] as const) {
    if (!place[field] || rank >= relRank(place) || currentParents.some(p=>relRank(p)===rank)) continue
    const civil = places.find(p=>p.kind===kind && p[field]===place[field] && !p.valid_to)
    if (civil) currentParents.push(civil)
  }
  currentParents.sort((a,b)=>relRank(a)-relRank(b))
  const ancestors = documentedLocality && !currentParents.some(p=>p.id === documentedLocality.id) && !documentedLocality.valid_to && documentedLocality.id !== place.id
    ? [...currentParents,documentedLocality].sort((a,b)=>relRank(a)-relRank(b)) : currentParents
  const cemetery = cemeteries.find(item => item.id === place.id)
  const orago = local?.patron || heraldry?.orago || nameVariants.find(v=>v.name_type==='orago')?.name
  const description = cleanSourceText(prof?.wikipedia?.extract || place.notes || '')
  const intro = local?.summary || (description.length > 210 ? description.slice(0,207).replace(/\s+\S*$/,'')+'…' : description)
  const descParagraphs = [local?.story, local?.story ? null : prof?.wikipedia?.extract, place.notes].filter((p): p is string => !!p)
  const churchRows = territorialPlaces.filter(item=>item.kind==='igreja')
  const topEvents = events.length > 3 ? [events[0],events[Math.floor(events.length/2)],events[events.length-1]] : events
  const registered = local?.census?.total ?? place.population
  const imageList = [...(local?.photos ?? []),
    ...(heraldry?.arms_image_url ? [{src:heraldry.arms_image_url, title:'Brasão de '+place.name, description:heraldry.arms_blazon}] : []),
    ...(heraldry?.flag_image_url ? [{src:heraldry.flag_image_url, title:'Bandeira de '+place.name, description:heraldry.flag_blazon}] : [])]
  const summary = intro || [place.aliases?.length ? 'Outros nomes · '+place.aliases.join(', ') : null,
    place.parish_details?.jurisdiction, place.valid_from || place.valid_to ? periodLabel : null,
    territorialPlaces.length ? territorialPlaces.length+' locais associados' : null,
    registered != null ? registered.toLocaleString('pt')+' residentes' : null,
  ].filter(Boolean).join(' · ') || [eyebrowText,...ancestors.map(a=>a.name).reverse(),'Portugal'].join(' · ')
  return (
    <div className="geo-ficha-page local-profile">
      <PlaceNavigation place={place} ancestors={ancestors} kind={eyebrowText} arms={heraldry?.arms_image_url}
        cover={local?.photos?.[0]} symbol={<PlaceTypeIcon place={place} size={44}/>} section={section} open={open}
        edit={admin && (place.kind!=='cemiterio'||cemetery) ? openPlaceEditor : undefined}/>
      {error && <p className="form-error" role="alert">{error}</p>}
      {profile?.error && <p role="alert">{profile.error}</p>}
      {section === 'geral' && <div className="local-overview">
        <section className="geo-ficha-section local-intro">
          <h3>Sobre {place.name}</h3>
          <p>{summary}{markersFor(local?.summary ? local.source : prof?.wikipedia?.url)}</p>
          <button className="text-link" onClick={()=>open('historia')}>Conhecer a história <ArrowRight size={15}/></button>
          {topEvents.length > 0 && <ol className="local-milestones">{topEvents.map(e=><li key={e.id}><b>{e.date.slice(0,4)}</b>{e.kind==='heraldica' ? 'Ordenação heráldica' : e.title}</li>)}</ol>}
        </section>
        <section className="geo-ficha-section local-preview">
          <h3>Localização</h3>
          <TerritoryOverview place={place} chain={currentChain} preview/>
          <button className="text-link" onClick={()=>open('territorio')}>Explorar território <ArrowRight size={15}/></button>
        </section>
        <section className="geo-ficha-section local-highlights">
          <h3>Em destaque</h3>
          <button onClick={()=>open('acervo')}>Acervo <b>{books.length ? books.length+' '+(books.length===1?'livro':'livros') : 'Consultar'}</b><ArrowRight size={15}/></button>
          {registered != null && <button onClick={()=>open('populacao')}>Residentes {local?.census?.year}<b>{registered.toLocaleString('pt')}</b><ArrowRight size={15}/></button>}
          {orago && <button onClick={()=>open('cultura')}>Orago <b>{orago}</b><ArrowRight size={15}/></button>}
          {cemetery && <button onClick={()=>open('populacao')}>Sepultamentos <b>Consultar</b><ArrowRight size={15}/></button>}
        </section>
      </div>}
      {section === 'territorio' && <>
        <GeographyContextBar mode="time"/>
          <section className="geo-ficha-section">
            <h3 className="geo-section-title"><MapPin size={15} aria-hidden="true" /> Território</h3>

            {local?.territory && <p>{local.territory}{markersFor(local.source)}</p>}
            <dl className="local-data">
              <div><dt>Situação</dt><dd>{situacaoLabel(cemetery?.cemetery_details.status ?? effectiveSituacao)}</dd></div>
              {(place.valid_from || place.valid_to) && <div><dt>Vigência</dt><dd>{periodLabel}</dd></div>}
              {coordsLabel !== '—' && <div><dt>Coordenadas</dt><dd>{coordsLabel}</dd></div>}
              {(place.area_km2 ?? heraldry?.area_km2) != null && <div><dt>Área</dt><dd>{place.area_km2 ?? heraldry?.area_km2} km²</dd></div>}
              {cemetery?.cemetery_details.area_m2 != null && <div><dt>Área</dt><dd>{cemetery.cemetery_details.area_m2} m²</dd></div>}
              {place.perimeter_km != null && <div><dt>Perímetro</dt><dd>{place.perimeter_km} km</dd></div>}
              {unitCode(place) && <div><dt>Código CAOP</dt><dd>{unitCode(place)}</dd></div>}
            </dl>
            <TerritoryOverview key={place.id} place={place} chain={chain} />

            {place.freguesia_code && <button className="text-link" onClick={()=>{focusAtlas(place.freguesia_code!);setTab('atlas')}}>Abrir no atlas <ArrowRight size={15}/></button>}
          </section>

          {/* RELAÇÕES TERRITORIAIS */}
          <section className="geo-ficha-section">
            <h3 className="geo-section-title"><Church size={15} aria-hidden="true" /> Relações territoriais{markersFor(...relationships.flatMap(relation => [relation.source_reference, relation.notes]))}</h3>
            <div className="geo-territorial-details" key={`${place.id}-${asOf}`}>
              {hierarchyPlaces.length > 0 && (
                <nav aria-label="Unidades que abrangem este local" className="geo-territory-parents">
                  <span>↑ Abrangido por</span>
                  {hierarchyPlaces.map(item => <button className="text-link" key={item.id} type="button"
                    onClick={() => selectPlace(item.id)}>{item.name}</button>)}
                </nav>
              )}
              {documentedLocality && (
                <div className="geo-territory-parents">
                  <span>Localidade registada</span>
                  <button className="text-link" type="button" onClick={() => selectPlace(documentedLocality.id)}>{documentedLocality.name}</button>
                </div>
              )}

              {place.kind !== 'cemiterio' && <h4>↓ Locais abrangidos</h4>}
              {!['cemiterio','igreja'].includes(place.kind) && <details>
                <summary>Igrejas documentadas <span>{churchRows.length || local?.churches?.length || 0}</span></summary>
                {!churchRows.length && local?.churches ? <ul>{local.churches.map(name=><li key={name}>{name}{markersFor(local.source)}</li>)}</ul> : 
                <TerritoryList rows={churchRows} name={item=>item.name} label="Igrejas" render={renderPlaceRelation}/>}</details>}
                  {!['paroquia','cemiterio'].includes(place.kind) && <details open={territorialPlaces.length < 20 && territorialPlaces.some(item => DEPENDENT_KINDS.has(item.kind)) || undefined}>
                    <summary>Aldeias e outros locais <span>{territorialPlaces.filter(item => DEPENDENT_KINDS.has(item.kind)).length}</span></summary>
                    <TerritoryList rows={territorialPlaces.filter(item => DEPENDENT_KINDS.has(item.kind))} label="Aldeias e locais"
                      name={item => item.name} render={renderPlaceRelation} />
                  </details>}
                  {!['paroquia','cemiterio'].includes(place.kind) && <details>
                    <summary>Paróquias eclesiásticas <span>{localParishes.length}</span></summary>
                    <TerritoryList rows={localParishes} label="Paróquias" name={item => item.name} render={renderPlaceRelation} />
                    {admin && (place.kind.startsWith('freguesia') || ['aldeia', 'lugar'].includes(place.kind)) && (
                      <button type="button" className="text-link" onClick={() => openRegistration('paroquia', place.id)}>Adicionar paróquia</button>
                    )}
                  </details>}
                  {place.kind !== 'cemiterio' && <details>
                    <summary>Cemitérios <span>{currentCemeteryResult && !cemeteriesError ? localCemeteries.length : ''}</span></summary>
                    {cemeteriesLoading ? <p className="empty-note" role="status">A carregar cemitérios…</p>
                      : cemeteriesError ? <p className="form-error" role="alert">{cemeteriesError}</p>
                        : <TerritoryList rows={localCemeteries} label="Cemitérios" name={item => item.name} render={item => (
                            <li className="geo-relation-place" key={item.id}>
                              <Tombstone size={15} aria-hidden="true" />
                              <div>
                                <button type="button" className="text-link" onClick={() => selectPlace(item.id)}>{item.name}</button>
                                <small>{[item.locality_name, item.parish_name].filter(Boolean).join(' · ')}</small>
                              </div>
                            </li>
                          )} />}
                    {admin && (['paroquia', 'aldeia', 'lugar'].includes(place.kind) || place.kind.startsWith('freguesia')) && (
                      <button type="button" className="text-link" onClick={() => openRegistration('cemiterio', place.id)}>Adicionar cemitério</button>
                    )}
                  </details>}
              <details>
                <summary>Locais históricos <span>{unionMembers.length + historicPlaces.length}</span></summary>
                {unionMembers.length > 0 && <>
                  <h4>Sucessões e uniões registadas</h4>
                  <TerritoryList rows={unionMembers} label="Sucessões e uniões" name={item => item.name} render={renderPlaceRelation} />
                </>}
                {(historicPlaces.length > 0 || !unionMembers.length) && <>
                  {historicPlaces.length > 0 && <h4>Unidades com vigência terminada</h4>}
                  <TerritoryList rows={historicPlaces} label="Locais históricos" name={item => item.name} render={renderPlaceRelation} />
                </>}
              </details>

              {!!relationships.length && <details><summary>Relações e vigências <span>{relationships.length}</span></summary>
                <ul className="local-list">{relationships.map(r=><li key={r.id}>
                  <span>{byId.get(r.subject_place_id)?.name} → {byId.get(r.target_place_id)?.name}</span>
                  <small>{relationshipLabel[r.relationship_type]} · {r.valid_from_year ?? 'Início incerto'} – {r.valid_to_year ?? 'fim não indicado'}{markersFor(r.source_reference)}</small>
                </li>)}</ul>
              </details>}
            </div>
          </section>

      </>}
      {section === 'historia' && <>
          <section className="geo-ficha-section">
            <h3 className="geo-section-title"><Landmark size={15} aria-hidden="true" /> Histórico{markersFor(local?.source, prof?.wikipedia?.url, prof?.wikipedia?.extract, place.notes, ...nameVariants.flatMap(variant => [variant.source_reference, variant.notes]))}</h3>
            {descParagraphs.map((paragraph, index) => <p key={index} className="geo-ficha-desc">{cleanSourceText(paragraph)}{markersFor(paragraph)}</p>)}

            {!!place.aliases?.length && <p>Outros nomes · {place.aliases.join(', ')}</p>}
            {local?.names && <><h4>Topónimos históricos</h4><ul>{local.names.map(n=><li key={n}>{n}</li>)}</ul></>}
            {cemetery?.cemetery_details.opened_year && <p>Abertura em {cemetery.cemetery_details.opened_year}</p>}
            {cemetery?.cemetery_details.closed_year && <p>Encerramento em {cemetery.cemetery_details.closed_year}</p>}
            {!descParagraphs.length && nameVariants.length === 0 && (
              <p className="empty-note">Sem descrição histórica registada.</p>
            )}
            {nameVariants.length > 0 && (
              <div className="organization-name-variants">
                <h4>Nomes e designações</h4>
                <div className="organization-relationships">
                  {nameVariants.map(variant => <div className="organization-relationship" key={variant.id}>
                    <div><strong>{variant.name}</strong><small>{nameTypeLabel[variant.name_type]}{variant.valid_from || variant.valid_to ? ` · ${variant.valid_from ?? 'início não apurado'} → ${variant.valid_to ?? 'sem data final'}` : ''}</small>
                      {variant.source_reference && <small>Fonte: {cleanSourceText(variant.source_reference)}{markersFor(variant.source_reference)}</small>}
                      {variant.notes && <small>{cleanSourceText(variant.notes)}{markersFor(variant.notes)}</small>}
                    </div>
                  </div>)}
                </div>
              </div>
            )}
          </section>

          {/* ACONTECIMENTOS */}
          <section className="geo-ficha-section">
            <div className="organization-history-heading">
              <h3 className="geo-section-title"><History size={15} aria-hidden="true" /> Linha do tempo{markersFor(...events.map(event => event.source))}</h3>

            {events.length>3 && <select aria-label="Filtrar acontecimentos" value={eventFilter} onChange={e=>setEventFilter(e.target.value)}>
              <option value="">Todos os acontecimentos</option>
              {[...new Set(events.map(e=>e.kind))].map(k=><option value={k} key={k}>{eventKindLabel[k]}</option>)}
            </select>}
            </div>
            {events.length === 0 && <p className="empty-note">Ainda não há eventos datados. Registe relações, nomes ou a vigência da unidade.</p>}
            <ol className="geo-timeline">
              {events.filter(e=>!eventFilter||eventFilter===e.kind).map(event => (
                <li key={event.id} className="geo-event">
                  <span className="geo-event-date mono">{event.date.includes('-') ? event.date.slice(0, 4) : event.date}</span>
                  <div className="geo-event-body">
                    <div className="geo-event-head">
                      <strong>{event.title}</strong>
                    </div>
                    <p>{event.detail}</p>

                    {event.source && <small>{cleanSourceText(event.source)}{markersFor(event.source)}</small>}
                  </div>
                </li>
              ))}
            </ol>
          </section>

        <ImageGallery items={imageList}/>
      </>}
      {section === 'acervo' && <>
        <BookCoverage books={books}/>
        <section className="geo-ficha-section">
          <h3>Onde encontrar os registros</h3>
          <p>Procure pelo distrito, concelho e freguesia, depois escolha o tipo de registro e o livro. Para uma divisão antiga, verifique em Território a paróquia e a vigência antes de pesquisar.</p>
          {prof?.collections.length && admin ? <PlaceCollections profile={prof}/> : null}
            <details open className="geo-ficha-books">
              <summary>Explorar livros do território</summary>
              <DocumentHierarchyBrowser
                initialDistrict={chain.find(item => item.kind.startsWith('distrito') || item.kind === 'regiao_atual')?.name}
                initialMunicipality={chain.find(item => item.kind.startsWith('concelho'))?.name}
                initialParish={chain.find(item => item.kind.startsWith('freguesia'))?.name}
              />
            </details>
          </section>

      </>}
      {section === 'populacao' && <Population place={place} ids={territorialIds} census={local?.census}/>}
      {section === 'cultura' && <section className="geo-ficha-section">
        <h3>Tradições e património</h3>
        {orago && <p><b>Orago</b> · {orago}{markersFor(heraldry?.source_url,local?.source)}</p>}
        {local?.customs && <p>{local.customs}{markersFor(local.source)}</p>}
        {local?.celebrations && <><h4>Calendário festivo</h4>
          <ul className="local-list">{local.celebrations.map(([date,name])=><li key={date}><b>{date}</b>{name}</li>)}</ul></>}
        {!orago && !local?.customs && <p>Ainda não há tradições documentadas para este local.</p>}
        {place.parish_details?.jurisdiction && <p>Jurisdição · {place.parish_details.jurisdiction}</p>}
      </section>}
      {section === 'patronos' && <ParishPatronage placeId={place.id} label={'de '+place.name}/>}
          {/* Administração recolhida no rodapé — só admins */}
          {admin && (
            <details className="geo-manage geo-manage-footer">
              <summary>Administração <small>importar heráldica, Wikipédia e gerir relações</small></summary>
              {profile?.placeId === place.id && profile.value && (
                <PlaceIdentityImports profile={profile.value} admin={admin} onChange={value => setProfile({ placeId: place.id, value })} />
              )}
              {formOpen && <form className="organization-relation-form" onSubmit={saveRelationship}>
                <div className="organization-form-heading"><h3>Nova relação territorial</h3><button className="icon-button bare" type="button" onClick={() => setFormOpen(false)}><X size={17} /></button></div>
                <div className="form-grid">
                  <label><span>Tipo de relação</span><select value={form.relationship_type} onChange={event => setForm({ ...form, relationship_type: event.target.value as PlaceRelationshipType, target_place_id: '' })}>{(['administrative_parent', 'ecclesiastical_parish', 'administrative_successor'] as PlaceRelationshipType[]).map(type => <option key={type} value={type}>{relationshipLabel[type]}</option>)}</select></label>
                  <label><span>Unidade vinculada</span><select required value={form.target_place_id} onChange={event => setForm({ ...form, target_place_id: event.target.value })}><option value="">Escolha…</option>{targetOptions.map(item => <option key={item.id} value={item.id}>{item.name} · {kindLabel[item.kind] ?? item.kind}</option>)}</select></label>
                  <label><span>Desde o ano</span><input type="number" min="1" max="9999" value={form.valid_from_year} onChange={event => setForm({ ...form, valid_from_year: event.target.value })} /></label>
                  <label><span>Até o ano</span><input type="number" min="1" max="9999" value={form.valid_to_year} onChange={event => setForm({ ...form, valid_to_year: event.target.value })} /></label>
                  <label className="full-field"><span>Fonte / referência</span><input value={form.source_reference} onChange={event => setForm({ ...form, source_reference: event.target.value })} /></label>
                  <label className="full-field"><span>Notas</span><textarea rows={2} value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })} /></label>
                </div>
                <div className="dialog-footer"><button className="secondary-button" type="button" onClick={() => setFormOpen(false)}>Cancelar</button><button className="primary-button" type="submit" disabled={saving || !form.target_place_id}>{saving ? <Loader2 className="spin" size={15} /> : <Save size={15} />} Guardar relação</button></div>
              </form>}
              <div className="organization-history-heading">
                <div><h3>Relações e vigências</h3><p>Uma relação sem ano inicial indica que o início ainda não foi apurado.</p></div>
                {!formOpen && targetKinds.length > 0 && <button className="secondary-button" type="button" onClick={() => openRelationForm()}><Plus size={15} /> Registrar relação</button>}
              </div>
              <div className="organization-relationships">
                {relationships.map(relation => {
                  const subject = byId.get(relation.subject_place_id)
                  const target = byId.get(relation.target_place_id)
                  return <div className="organization-relationship" key={relation.id}>
                    <div><strong>{subject?.name ?? 'Unidade'} <ArrowRight size={13} /> {target?.name ?? 'Unidade'}</strong>
                      <small>{relationshipLabel[relation.relationship_type]} · {(relation.valid_from_year ?? 'início por apurar')} – {(relation.valid_to_year ?? 'em vigor / fim por apurar')}</small>
                      {relation.source_reference && <small>Fonte: {cleanSourceText(relation.source_reference)}{markersFor(relation.source_reference)}</small>}
                      {relation.notes && <small>{cleanSourceText(relation.notes)}{markersFor(relation.notes)}</small>}
                    </div>
                    {relation.subject_place_id === place.id && <div className="organization-row-actions">
                      <button className="icon-button bare" type="button" onClick={() => openRelationForm(relation)}>Editar</button>
                      <button className="icon-button bare" type="button" onClick={() => void removeRelationship(relation)}><X size={15} /></button>
                    </div>}
                  </div>
                })}
                {!relationships.length && <p className="empty-note">Nenhum vínculo temporal registado.</p>}
              </div>
              <div className="organization-history-heading">
                <div><h3>Formas de nome</h3><p>Orago, grafias antigas e variantes de arquivo com fonte e vigência.</p></div>
                <button className="secondary-button" type="button" onClick={() => { setEditingNameId(null); setNameForm({ name: '', name_type: 'alternative_name', valid_from: '', valid_to: '', source_reference: '', notes: '' }); setNameFormOpen(true) }}><Plus size={15} /> Adicionar nome</button>
              </div>
              {nameFormOpen && <form className="organization-relation-form" onSubmit={saveNameVariant}>
                <div className="organization-form-heading"><h3>{editingNameId ? 'Editar nome' : 'Nova forma de nome'}</h3><button className="icon-button bare" type="button" onClick={() => setNameFormOpen(false)}><X size={17} /></button></div>
                <div className="form-grid">
                  <label><span>Forma do nome</span><input required maxLength={300} value={nameForm.name} onChange={event => setNameForm({ ...nameForm, name: event.target.value })} /></label>
                  <label><span>Tipo</span><select value={nameForm.name_type} onChange={event => setNameForm({ ...nameForm, name_type: event.target.value as PlaceNameVariantType })}>{Object.entries(nameTypeLabel).map(([type, label]) => <option key={type} value={type}>{label}</option>)}</select></label>
                  <label><span>Válido desde</span><input type="date" value={nameForm.valid_from} onChange={event => setNameForm({ ...nameForm, valid_from: event.target.value })} /></label>
                  <label><span>Válido até</span><input type="date" value={nameForm.valid_to} onChange={event => setNameForm({ ...nameForm, valid_to: event.target.value })} /></label>
                  <label className="full-field"><span>Fonte / referência</span><input value={nameForm.source_reference} onChange={event => setNameForm({ ...nameForm, source_reference: event.target.value })} /></label>
                  <label className="full-field"><span>Notas</span><textarea rows={2} value={nameForm.notes} onChange={event => setNameForm({ ...nameForm, notes: event.target.value })} /></label>
                </div>
                <div className="dialog-footer"><button className="secondary-button" type="button" onClick={() => setNameFormOpen(false)}>Cancelar</button><button className="primary-button" type="submit" disabled={saving || !nameForm.name.trim()}>{saving ? <Loader2 className="spin" size={15} /> : <Save size={15} />} Guardar nome</button></div>
              </form>}
            </details>
          )}
          <section className="geo-side-block geo-side-sources" id="geo-sources">
            <h3 className="geo-side-title">Fontes</h3>
            {sources.length > 0 && <ol>{sources.map(source => (
                  <li className="geo-side-source-item" id={`geo-source-${source.number}`} key={source.url}>
                    <span className="geo-side-source-number">{source.number} · </span>
                    <span>{source.label}<a href={source.url} target="_blank" rel="noreferrer">{source.linkText}</a>{source.suffix}</span>
                    {source.related.map((text, index) => <small className="geo-side-source-related" key={`${source.number}-${index}`}>{text}</small>)}
                  </li>
                ))}</ol>}
            {(local?.photos ?? []).map(photo=><p key={photo.src}>Fotografia · <a href={photo.source} target="_blank" rel="noreferrer">{photo.title}</a> · {photo.author} {photo.year} · <a href={photo.rightsUrl}>{photo.license}</a> · Enquadramento adaptado na capa.</p>)}
            {prof?.wikipedia?.license && <p>Wikipédia · {prof.wikipedia.license}</p>}
            {codes.length > 0 && <p className="geo-side-source-context">Contornos territoriais: CAOP {codes.join(' · ')}</p>}
          </section>
      {registrationIntent && <GeographyRegistry
        key={`${registrationIntent.kind}-${registrationIntent.parent.id}`}
        startNew
        modalOnly
        registrationIntent={registrationIntent}
        onClose={() => setRegistrationIntent(null)}
        onCemeteriesSaved={async rows => { setCemeteryResult({ placeId: place.id, rows }); await reload() }}
      />}

      {editingPlace && cemetery && <Cemeteries admin={admin} modalOnly existing={cemetery} onClose={()=>setEditingPlace(null)} onSaved={reload}/>}
      {editingPlace && !cemetery && <GeographyRegistry
        key={`edit-${editingPlace.id}`}
        modalOnly
        editPlace={editingPlace}
        onClose={() => setEditingPlace(null)}
        onHeraldryChange={(placeId, heraldry) => setProfile(current =>
          current?.placeId === placeId && current.value
            ? { ...current, value: { ...current.value, heraldry } }
            : current)}
      />}
    </div>
  )
}
