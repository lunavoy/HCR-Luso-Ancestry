import { useEffect, useRef, useState, type FormEvent } from 'react'
import { geoIdentity, geoPath } from 'd3-geo'
import { Link } from 'react-router-dom'
import { apiDataService } from '../../services/dataService'
import { BirthPlaceField } from '../stages/BirthPlaceField'
import { getCemeteryBurials, getCemeteryParishForPlace, listCemeteries, saveCemetery, type Cemetery, type CemeteryDetails } from '../../services/stageService'
import { formatHistoricalDate } from '../../utils/historicalDate'
import { DialogBackdrop } from '../ui/DialogBackdrop'

const statuses = { active: 'Atual', extinct: 'Extinto', unknown: 'Situação desconhecida' }
type Choice = { id: string; name: string }

function CemeteryForm({ cemetery, rows, initialParish, initialLocality, onClose, onSaved }: {
  cemetery?: Cemetery; rows: Cemetery[]; initialParish?: Choice; initialLocality?: Choice
  onClose: () => void; onSaved: () => Promise<void>
}) {
  const details = cemetery?.cemetery_details
  const [parish, setParish] = useState<Choice | undefined>(cemetery
    ? { id: cemetery.parent_id, name: cemetery.parish_name ?? 'Paróquia cadastrada' }
    : initialParish)
  const [locality, setLocality] = useState<Choice | undefined>(details?.locality_id ? { id: details.locality_id, name: cemetery?.locality_name ?? 'Lugar cadastrado' } : initialLocality)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [geojsonText, setGeojsonText] = useState(() => details?.perimeter?.length
      ? JSON.stringify({ type: 'Polygon', coordinates: [details.perimeter] }, null, 2)
      : '')
  const geometryTouched = useRef(false)
  const [parishes, setParishes] = useState<Choice[]>()
  const localityId = locality?.id
  const cemeteryParentId = cemetery?.parent_id
  const cemeteryParishName = cemetery?.parish_name
  const initialParishId = initialParish?.id
  const initialParishName = initialParish?.name
  const standardName = locality ? `Cemitério de ${locality.name.split(',')[0].trim()}` : ''
  useEffect(() => {
    if (!cemetery) return
    let active = true
    void apiDataService.getPlaceGeometry(cemetery.id).then(geojson => {
      if (active && geojson && !geometryTouched.current) {
        setGeojsonText(JSON.stringify(geojson, null, 2))
      }
    }).catch((reason: Error) => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [cemetery?.id])
  useEffect(() => {
    setParishes(undefined)
    setError('')
    if (!localityId) {
      setParish(cemeteryParentId
        ? { id: cemeteryParentId, name: cemeteryParishName ?? 'Paróquia cadastrada' }
        : initialParishId && initialParishName ? { id: initialParishId, name: initialParishName } : undefined)
      return
    }
    let active = true
    setParish(undefined)
    void getCemeteryParishForPlace(localityId).then(result => {
      if (active) {
        setParishes(result.parishes)
        const preferredParishId = cemeteryParentId ?? initialParishId
        const preferredParish = result.parishes.find(item => item.id === preferredParishId)
        setParish(preferredParish ?? (initialParishId ? undefined : result.parish ?? undefined))
        if (initialParishId && initialParishName && !preferredParish) {
          setError(`A localidade selecionada não está associada à paróquia ${initialParishName}.`)
        }
      }
    }).catch((reason: Error) => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [localityId, cemeteryParentId, cemeteryParishName, initialParishId, initialParishName])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!parish || !locality || busy) return
    const form = new FormData(event.currentTarget)
    const get = (name: string) => String(form.get(name) ?? '').trim()
    const number = (name: string) => get(name) ? Number(get(name)) : undefined
    setBusy(true)
    setError('')
    try {
      const geojson = geojsonText.trim() ? JSON.parse(geojsonText) : undefined
      const geometry = geojson?.type === 'Feature' ? geojson.geometry : geojson
      const perimeter = geometry?.type === 'Polygon' && geometry.coordinates?.length === 1
        ? geometry.coordinates[0] : undefined
      await saveCemetery({
        official_name: get('official_name') || undefined, parish_id: parish.id, locality_id: locality.id,
        status: get('status') as CemeteryDetails['status'], successor_id: get('successor') || undefined,
        opened_year: number('opened'), closed_year: number('closed'), area_m2: number('area'),
        perimeter, geojson, notes: get('notes'),
      }, cemetery?.id)
      await onSaved()
      onClose()
    } catch (reason) {
      setError(reason instanceof SyntaxError ? 'O perímetro não está em formato GeoJSON válido.' : (reason as Error).message)
    } finally { setBusy(false) }
  }

  return <form className="stage-card" onSubmit={submit}>
    <h2>{cemetery ? 'Editar cemitério' : 'Cadastrar cemitério'}</h2>
    <div className="form-grid">
      <BirthPlaceField label="Selecionar local" value={locality} onChoose={setLocality} />
      <label>Nome padrão<input readOnly aria-live="polite" value={standardName || 'Selecione o local'} /></label>
      <label>Outro nome oficial<input name="official_name" maxLength={200} defaultValue={details?.official_name ?? (cemetery?.name && standardName && cemetery.name !== standardName ? cemetery.name : '')} /></label>
      <label>Situação<select name="status" defaultValue={details?.status ?? 'unknown'}>
        {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      {parishes && parishes.length > 1 ? <label>Paróquia<select value={parish?.id ?? ''}
        onChange={event => setParish(parishes.find(item => item.id === event.target.value))}>
        <option value="">Selecione a paróquia</option>
        {parishes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label> : <div>Paróquia: {parish?.name ?? (parishes?.length === 0 ? 'Nenhuma paróquia vinculada ao local.' : '')}
        {parishes?.length === 0 && localityId && (
          <Link to={`/geografia?aba=registar&secao=paroquias&tipo=paroquia&local=${encodeURIComponent(localityId)}`}>Cadastrar paróquia</Link>
        )}
      </div>}
      <label>Ano de abertura<input name="opened" type="number" min={1} max={9999} defaultValue={details?.opened_year} /></label>
      <label>Ano de encerramento<input name="closed" type="number" min={1} max={9999} defaultValue={details?.closed_year} /></label>
      <label>Área (m²)<input name="area" type="number" min="0.01" step="any" defaultValue={details?.area_m2} /></label>
      <label>Cemitério sucessor<select name="successor" defaultValue={details?.successor_id ?? ''}>
        <option value="">Sem sucessor identificado</option>
        {rows.filter(row => row.id !== cemetery?.id).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></label>
      <label>Histórico e referências<textarea name="notes" maxLength={4000} defaultValue={cemetery?.notes} /></label>
      <label>Importar GeoJSON<input type="file" accept=".geojson,.json,application/geo+json,application/json"
        onChange={event => {
          const file = event.currentTarget.files?.[0]
          if (!file) return
          void file.text().then(text => {
            try {
              const parsed: unknown = JSON.parse(text)
              if (!parsed || typeof parsed !== 'object' || !('type' in parsed)) {
                throw new Error('O ficheiro não contém um objeto GeoJSON.')
              }
              geometryTouched.current = true
              setGeojsonText(JSON.stringify(parsed, null, 2))
              setError('')
            } catch (reason) {
              setError(reason instanceof Error ? reason.message : 'O ficheiro GeoJSON é inválido.')
            }
          }).catch(reason => setError(reason instanceof Error ? reason.message : 'Não foi possível ler o ficheiro GeoJSON.'))
        }} /></label>
      <label>Geometria do cemitério (GeoJSON)<textarea name="geojson" rows={5} value={geojsonText}
        onChange={event => { geometryTouched.current = true; setGeojsonText(event.target.value) }}
        placeholder='{"type":"Polygon","coordinates":[...]}' /></label>
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="stage-actions">
      <button className="primary-button" disabled={!parish || !locality || busy}>Salvar cemitério</button>
      <button className="secondary-button" type="button" disabled={busy} onClick={onClose}>Cancelar</button>
    </div>
  </form>
}

export function Burials({ id }: { id: string }) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof getCemeteryBurials>>>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void getCemeteryBurials(id).then(value => { if (active) setRows(value) })
      .catch((reason: Error) => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [id])
  if (error) return <p role="alert">{error}</p>
  if (!rows) return <p role="status">Carregando sepultamentos…</p>
  if (!rows.length) return <p>Nenhum sepultamento validado neste cemitério.</p>
  return <ul>{rows.map(row => <li key={row.record_id}>
    <Link to={row.person_id ? `/pessoas/${row.person_id}` : `/contextualizar/${row.record_id}`}>{row.name}</Link>
    {row.date_detail && <> · {formatHistoricalDate(row.date_detail)}</>}
    {row.person_id && <> · <Link to={`/contextualizar/${row.record_id}`}>Assento</Link></>}
  </li>)}</ul>
}

interface CemeteriesProps {
  admin: boolean
  existing?: Cemetery
  initialParish?: Choice
  initialLocality?: Choice
  modalOnly?: boolean
  onClose?: () => void
  onSaved?: (rows: Cemetery[]) => void | Promise<void>
}

export function Cemeteries({ existing, admin, initialParish, initialLocality, modalOnly = false, onClose, onSaved }: CemeteriesProps) {
  const [rows, setRows] = useState<Cemetery[]>()
  const [editing, setEditing] = useState<Cemetery | 'new' | undefined>(() => admin ? existing ?? (initialParish || initialLocality ? 'new' : undefined) : undefined)
  const [expanded, setExpanded] = useState<string>()
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void listCemeteries().then(value => { if (active) setRows(value) })
      .catch((reason: Error) => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [])
  const close = () => {
    setEditing(undefined)
    onClose?.()
  }
  const refresh = async () => {
    const value = await listCemeteries()
    setRows(value)
    await onSaved?.(value)
  }

  if (modalOnly) {
    if (!editing) return null
    return <DialogBackdrop onDismiss={close} onMouseDown={event => event.target === event.currentTarget && close()}>
      <div className="dialog geo-cemetery-dialog">
        {error && <p role="alert">{error}</p>}
        <CemeteryForm key={existing?.id ?? "new"} cemetery={existing} initialParish={initialParish} initialLocality={initialLocality} rows={rows ?? []}
          onClose={close} onSaved={refresh} />
      </div>
    </DialogBackdrop>
  }

  return <section aria-label="Cemitérios">
    <div className="filter-bar">
      <label>Pesquisar cemitério<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      {admin && rows && <button className="primary-button" type="button" onClick={() => setEditing('new')}>Novo cemitério</button>}
    </div>
    {editing && <CemeteryForm key={editing === 'new' ? 'new' : editing.id} cemetery={editing === 'new' ? undefined : editing}
      initialParish={editing === 'new' ? initialParish : undefined}
      initialLocality={editing === 'new' ? initialLocality : undefined}
      rows={rows ?? []} onClose={() => setEditing(undefined)} onSaved={refresh} />}
    {error ? <p role="alert">{error}</p> : !rows && <p role="status">Carregando cemitérios…</p>}
    {rows?.length === 0 && <p>Nenhum cemitério cadastrado.</p>}
    {rows?.filter(row => [row.name, row.parish_name, row.locality_name].join(' ').toLocaleLowerCase('pt').includes(query.trim().toLocaleLowerCase('pt'))).map(row => {
      const details = row.cemetery_details
      const successor = rows.find(item => item.id === details.successor_id)
      const ring = details.perimeter ?? []
      const polygon = { type: 'Polygon' as const, coordinates: [ring] }
      const bounds = ring.length ? geoPath().bounds(polygon) : null
      const path = bounds ? geoPath(geoIdentity().reflectY(true).fitExtent([[8, 8], [232, 112]], polygon))(polygon) : null
      const mapUrl = bounds && `https://www.openstreetmap.org/#map=18/${(bounds[0][1] + bounds[1][1]) / 2}/${(bounds[0][0] + bounds[1][0]) / 2}`
      return <article className="stage-card" key={row.id}>
        <h2><Link to={'/geografia?aba=ficha&unidade='+row.id}>{row.name}</Link></h2>
        <p>{[row.parish_name, row.locality_name, statuses[details.status]].filter(Boolean).join(' · ')}</p>
        {details.opened_year && <p>Aberto em {details.opened_year}</p>}
        {details.closed_year && <p>Encerrado em {details.closed_year}</p>}
        {details.area_m2 && <p>{details.area_m2.toLocaleString('pt')} m²</p>}
        {successor && <p>Cemitério sucessor: {successor.name}</p>}
        {row.notes && <p>{row.notes}</p>}
        {path && <div><svg width="240" height="120" viewBox="0 0 240 120" role="img" aria-label="Perímetro do cemitério">
          <path d={path} fill="var(--luso-color-info-bg)" stroke="currentColor" />
        </svg>{mapUrl && <a href={mapUrl} target="_blank" rel="noreferrer">Ver localização no mapa</a>}</div>}
        <div className="stage-actions">
          <button type="button" className="secondary-button" aria-expanded={expanded === row.id}
            onClick={() => setExpanded(expanded === row.id ? undefined : row.id)}>Sepultados</button>
          {admin && <button type="button" className="secondary-button" onClick={() => setEditing(row)}>Editar</button>}
        </div>
        {expanded === row.id && <Burials key={row.id} id={row.id} />}
      </article>
    })}
  </section>
}
