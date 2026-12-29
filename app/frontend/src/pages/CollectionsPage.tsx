import { DialogBackdrop } from '../components/ui/DialogBackdrop'
import { Archive, ChevronDown, ChevronRight, Lock, MapPin, Plus, ScrollText, Search, X } from 'lucide-react'
import { PlaceLevelIcon, type PlaceLevel } from '../components/ui/PlaceLevelIcon'
import { EmptyState } from '../components/ui/EmptyState'
import { AcervoNavigation } from '../components/layout/AcervoNavigation'
import { useAccountAccess } from '../components/auth/AccountAccess'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiDataService } from '../services/dataService'
import { useAppStore } from '../stores/useAppStore'
import type { Collection, Place, RecordType } from '../types/domain'
import { collectionPeriod, collectionTitle, recordTypeOrder, typePlural } from '../utils/collectionNaming'
import './collections.css'
import { RecordTypeIcon, recordTypeTone } from '../components/ui/RecordTypeIcon'

const uniqueSorted = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt'))

export function CollectionsPage() {
  const { admin } = useAccountAccess()
  const collections = useAppStore(state => state.collections)
  const documents = useAppStore(state => state.documents)
  const workspaceStatus = useAppStore(state => state.workspaceStatus)
  const [query, setQuery] = useState('')
  const [recordType, setRecordType] = useState<'all' | RecordType>('all')
  const [district, setDistrict] = useState('')
  const [municipality, setMunicipality] = useState('')
  const [parish, setParish] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  // Filtra por tipo OU por localidade: trocar de modo limpa o filtro do outro.
  const [filterBy, setFilterBy] = useState<'type' | 'place'>('type')
  const chooseFilterBy = (next: 'type' | 'place') => {
    setFilterBy(next)
    if (next === 'type') { setDistrict(''); setMunicipality(''); setParish('') } else setRecordType('all')
  }

  // Local em cascata: distrito → concelho → freguesia.
  const districts = useMemo(() => uniqueSorted(collections.map(c => c.district)), [collections])
  const municipalities = useMemo(() => uniqueSorted(collections.filter(c => !district || c.district === district).map(c => c.municipality)), [collections, district])
  const parishes = useMemo(() => uniqueSorted(collections.filter(c => (!district || c.district === district)
    && (!municipality || c.municipality === municipality)).map(c => c.parish)), [collections, district, municipality])

  const visible = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('pt')
    return collections.filter(c => (recordType === 'all' || c.recordType === recordType)
      && (!district || c.district === district) && (!municipality || c.municipality === municipality)
      && (!parish || c.parish === parish)
      && (!q || [c.title, c.subtitle, c.parish, c.municipality, c.district].some(value => value.toLocaleLowerCase('pt').includes(q))))
      .sort((a, b) => a.title.localeCompare(b.title, 'pt'))
  }, [collections, district, municipality, parish, query, recordType])
  const groups = recordTypeOrder.map(type => ({ type, items: visible.filter(c => c.recordType === type) })).filter(group => group.items.length)
  const filtered = recordType !== 'all' || district || municipality || parish || query.trim()

  return (
    <main className="page-shell collections-page">
      <AcervoNavigation />
      <section className="page-heading heading-with-action">
        <div>
          <p className="eyebrow">Acervo documental</p>
          <h1>Coleções</h1>
          <p>Cada coleção reúne os livros de um tipo de registro de uma freguesia. Abra uma coleção para ver os livros por data.</p>
        </div>
        {admin && <button className="primary-button" onClick={() => setDialogOpen(true)} type="button"><Plus size={17} /> Nova coleção</button>}
      </section>

      <div className="filter-bar collection-filters">
        <div className="segmented filter-mode" role="group" aria-label="Filtrar por">
          <button type="button" aria-pressed={filterBy === 'type'} onClick={() => chooseFilterBy('type')}><ScrollText size={15} aria-hidden="true" /> Tipo</button>
          <button type="button" aria-pressed={filterBy === 'place'} onClick={() => chooseFilterBy('place')}><MapPin size={15} aria-hidden="true" /> Localidade</button>
        </div>
        {filterBy === 'type' ? <div className="chip-group" role="group" aria-label="Tipo de registro">
          <button className="chip" type="button" aria-pressed={recordType === 'all'} onClick={() => setRecordType('all')}>Todos <span className="chip-count">{collections.length}</span></button>
          {recordTypeOrder.map(type => <button className={`chip ${recordTypeTone(type)}`} type="button" key={type} aria-pressed={recordType === type} onClick={() => setRecordType(type)}>
            <RecordTypeIcon type={type} size={15} />{typePlural[type]} <span className="chip-count">{collections.filter(c => c.recordType === type).length}</span></button>)}
        </div> : <div className="location-filters" role="group" aria-label="Localidade">
          <LevelSelect level="distrito" label="Distrito" all="Distritos" value={district} options={districts}
            onChange={v => { setDistrict(v); setMunicipality(''); setParish('') }} />
          <LevelSelect level="concelho" label="Concelho" all="Concelhos" value={municipality} options={municipalities}
            onChange={v => { setMunicipality(v); setParish('') }} />
          <LevelSelect level="freguesia" label="Freguesia" all="Freguesias" value={parish} options={parishes} onChange={setParish} />
        </div>}
        <label className="search-field"><Search size={17} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Pesquisar coleção ou paróquia" /></label>
        {filtered && <button className="secondary-button" type="button" onClick={() => { setRecordType('all'); setDistrict(''); setMunicipality(''); setParish(''); setQuery('') }}><X size={15} /> Limpar</button>}
        <span className="filter-count">{visible.length} {visible.length === 1 ? 'coleção' : 'coleções'}</span>
      </div>

      {groups.map(group => (
        <section className="collection-group" key={group.type} aria-labelledby={`group-${group.type}`}>
          <h2 id={`group-${group.type}`} className={recordTypeTone(group.type)}><span className="type-mark"><RecordTypeIcon type={group.type} size={16} /></span>{typePlural[group.type]} <span className="badge">{group.items.length}</span></h2>
          <div className="data-table collection-table">
            <div className="table-header"><span>Coleção</span><span>Local</span><span>Livros</span><span>Páginas</span><span /></div>
            {group.items.map(collection => <CollectionRow key={collection.id} collection={collection} period={collectionPeriod(collection, documents)} />)}
          </div>
        </section>
      ))}
      {workspaceStatus === 'ready' && visible.length === 0 && (
        <EmptyState icon={<Archive size={22} />} title={collections.length ? 'Nenhuma coleção corresponde aos filtros' : 'Ainda não há coleções'}
          description={collections.length ? 'Limpe a pesquisa ou os filtros.' : 'As coleções são criadas ao importar o primeiro livro de uma freguesia.'} />
      )}
      {dialogOpen && <CreateCollectionDialog onClose={() => setDialogOpen(false)} />}
    </main>
  )
}

/** Lista de um nível territorial, identificada pela forma (pentágono, losango, triângulo). */
function LevelSelect({ level, label, all, value, options, onChange }: {
  level: PlaceLevel; label: string; all: string; value: string; options: string[]; onChange(value: string): void
}) {
  return (
    <label className="select-field compact level-select" title={label}>
      <PlaceLevelIcon level={level} size={15} />
      <select aria-label={label} value={value} onChange={e => onChange(e.target.value)}>
        <option value="">{all}</option>
        {options.map(v => <option key={v}>{v}</option>)}
      </select>
      <ChevronDown size={14} />
    </label>
  )
}

function CollectionRow({ collection, period }: { collection: Collection; period: string }) {
  const books = collection.documentIds.length
  return (
    <Link className="table-row" to={`/collections/${collection.id}`}>
      <div className="collection-cell"><span className={`row-icon type-mark ${recordTypeTone(collection.recordType)}`}><RecordTypeIcon type={collection.recordType} /></span><div><strong>{collection.title}</strong><small>{collection.subtitle || '—'}</small></div></div>
      <div><strong>{collection.parish}</strong><small>{[collection.municipality, collection.district].filter(Boolean).join(', ')}</small></div>
      <div><strong>{books} {books === 1 ? 'livro' : 'livros'}</strong><small>{period || 'Sem período'}</small></div>
      <div><strong>{collection.pageCount}</strong><small>imagens</small></div>
      <span className="row-actions">{collection.isPrivate && <span className="badge" title="Visível só para administradores"><Lock size={12} /> Privada</span>}<ChevronRight size={16} aria-hidden="true" /></span>
    </Link>
  )
}

/** Admin: só tipo + freguesia. O nome é calculado no backend. */
function CreateCollectionDialog({ onClose }: { onClose: () => void }) {
  const addCollection = useAppStore(state => state.addCollection)
  const [recordType, setRecordType] = useState<RecordType>('batismo')
  const [place, setPlace] = useState<Place | null>(null)
  const [subtitle, setSubtitle] = useState('')
  const [placeQuery, setPlaceQuery] = useState('')
  const [placeResults, setPlaceResults] = useState<Place[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (place) return
    const q = placeQuery.trim()
    if (q.length < 2) { setPlaceResults([]); return }
    const handle = setTimeout(() => {
      Promise.all([apiDataService.listPlaces(q, 'freguesia_atual', 20), apiDataService.listPlaces(q, 'freguesia', 20)])
        .then(([current, historic]) => setPlaceResults([...current, ...historic].sort((a, b) => a.name.localeCompare(b.name, 'pt')).slice(0, 20)))
        .catch(() => setPlaceResults([]))
    }, 200)
    return () => clearTimeout(handle)
  }, [placeQuery, place])

  const municipality = place?.concelho_name || place?.parent_name || ''
  const preview = collectionTitle(recordType, place?.name ?? 'Freguesia', place ? municipality : 'Concelho', place ? place.distrito_name ?? '' : 'Distrito')

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!place) return
    setSaving(true); setError('')
    try {
      addCollection(await apiDataService.createCollection({ recordType, placeId: place.id, subtitle: subtitle.trim() }))
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível criar a coleção.')
    } finally { setSaving(false) }
  }

  return (
    <DialogBackdrop onDismiss={onClose} className="dialog-backdrop" role="presentation">
      <form className="dialog collection-dialog" onSubmit={submit} aria-labelledby="new-collection-title">
        <div className="dialog-header"><div><span className="eyebrow">Acervo documental</span><h2 id="new-collection-title">Nova coleção</h2></div><button className="icon-button bare" onClick={onClose} type="button" aria-label="Fechar"><X size={19} /></button></div>
        <div className="form-grid">
          <label><span>Tipo de registro</span><select value={recordType} onChange={e => setRecordType(e.target.value as RecordType)}>{recordTypeOrder.map(type => <option key={type} value={type}>{typePlural[type]}</option>)}</select></label>
          <div className="full-field place-picker" ref={boxRef}>
            <span>Freguesia</span>
            {place ? (
              <div className="place-suggested"><MapPin size={15} /><span><strong>{place.name}</strong> · {[municipality, place.distrito_name].filter(Boolean).join(', ')}</span>
                <button className="icon-button bare" type="button" title="Escolher outra freguesia" onClick={() => { setPlace(null); setPlaceQuery('') }}><X size={14} /></button></div>
            ) : (
              <>
                <input type="search" value={placeQuery} onChange={e => setPlaceQuery(e.target.value)} placeholder="Pesquisar freguesia (ex.: Santa Valha)…" autoComplete="off" required />
                {placeResults.length > 0 && <ul className="place-results">{placeResults.map(item => <li key={item.id}><button type="button" onClick={() => { setPlace(item); setPlaceResults([]) }}><strong>{item.name}</strong><small>{[item.concelho_name || item.parent_name, item.distrito_name].filter(Boolean).join(' · ')}</small></button></li>)}</ul>}
              </>
            )}
          </div>
          <label className="full-field"><span>Subtítulo <small>(opcional)</small></span><input value={subtitle} onChange={e => setSubtitle(e.target.value)} maxLength={300} placeholder="Ex.: Paróquia de Nossa Senhora da Assunção" /></label>
          <div className="full-field naming-preview" aria-live="polite"><span className="eyebrow">Nome da coleção</span><strong>{preview}</strong><small>Calculado a partir do tipo e da freguesia. Depois de criada, um administrador pode ajustá-lo.</small></div>
        </div>
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="dialog-footer"><button className="secondary-button" onClick={onClose} type="button">Cancelar</button><button className="primary-button" disabled={saving || !place} type="submit">{saving ? 'Criando…' : 'Criar coleção'}</button></div>
      </form>
    </DialogBackdrop>
  )
}
