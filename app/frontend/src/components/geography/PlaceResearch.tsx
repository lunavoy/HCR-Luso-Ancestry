import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiDataService, personProfiles } from '../../services/dataService'
import type { Document, PersonProfile, PersonSummary, Place } from '../../types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { recordTypeLabels } from '../../utils/format'
import type { LocalHistory } from './localHistory'
import { ApiVillageSource, listVillagePlaces } from '../../village/source'
import type { VillageStats, VillagePlace } from '../../village/types'
import { Burials } from '../places/Cemeteries'

export function useLocalBooks(place: Place | undefined, chain: Place[], ids: Set<string | undefined>, linked: string[]) {
  const collections = useAppStore(s => s.collections)
  const documents = useAppStore(s => s.documents)
  const matches = new Set(linked)
  if (!place) return []
  for (const collection of collections) {
    if (collection.placeId) {
      if (ids.has(collection.placeId)) matches.add(collection.id)
      continue
    }
    // Para coleções antigas sem identificador, exigir a cadeia civil completa.
    const fields = [collection.district, collection.municipality, collection.parish]
    if (['distrito_atual','regiao_atual','concelho_atual','freguesia_atual'].includes(place.kind) &&
        chain.length === (place.kind.startsWith('freguesia') ? 3 : place.kind.startsWith('concelho') ? 2 : 1) &&
        chain.every((p,i) => p.name.localeCompare(fields[i] ?? '', 'pt', { sensitivity: 'base' }) === 0)) matches.add(collection.id)
  }
  return documents.filter(book => matches.has(book.collectionId)).sort((a,b) => a.startYear - b.startYear)
}

export function BookCoverage({ books }: { books: Document[] }) {
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(20)
  const dated = books.filter(b => b.startYear > 0 && b.endYear >= b.startYear)
  const start = Math.min(...dated.map(b => b.startYear))
  const end = Math.max(...dated.map(b => b.endYear))
  const span = end - start + 1
  const visible = books.filter(b => !filter || b.recordType === filter)
  return <section className="geo-ficha-section">
    <h3>Cobertura documental</h3>
    {!books.length ? <p>Sem livros associados a este recorte. Consulte também a paróquia responsável pelos registros na época.</p> : <>
      {dated.length > 0 && <>
        <p>Os segmentos mostram os anos indicados nos livros. Os espaços sem cobertura podem corresponder a livros ainda não catalogados.</p>
        <div className="local-axis"><span>{start}</span>{span > 2 && <span>{Math.floor((start+end)/2)}</span>}{end !== start && <span>{end}</span>}</div>
        {(['batismo','casamento','obito'] as const).map(type => {
          const group = dated.filter(b => b.recordType === type)
          const ranges: number[][] = []
          for (const b of group) {
            const last = ranges.at(-1)
            if (last && b.startYear <= last[1] + 1) last[1] = Math.max(last[1], b.endYear)
            else ranges.push([b.startYear,b.endYear])
          }
          return <div className="local-coverage" key={type}>
            <strong>{recordTypeLabels[type]}</strong>
            <div className="local-track" aria-hidden="true">{ranges.map(([a,b]) =>
              <span key={a} style={{left:(a-start)*100/span+'%',width:(b-a+1)*100/span+'%'}}/>)}</div>
            <small>{ranges.map(([a,b]) => a === b ? a : a+'–'+b).join(', ') || 'Sem intervalo documentado'}</small>
          </div>
        })}
      </>}
      <label>Filtrar livros <select value={filter} onChange={e => {setFilter(e.target.value); setLimit(20)}}>
        <option value="">Todos ({books.length})</option>
        {[...new Set(books.map(b=>b.recordType))].map(t => <option key={t} value={t}>{recordTypeLabels[t]}</option>)}
      </select></label>
      <ul className="local-list">{visible.slice(0,limit).map(b => <li key={b.id}>
        <Link to={'/documents/'+b.id}>{b.title}</Link>
        <small>{[b.archivalReference,b.holder,b.startYear > 0 && b.endYear >= b.startYear ? b.startYear+'–'+b.endYear : 'Período incompleto'].filter(Boolean).join(' · ')}</small>
        {/^https?:\/\//i.test(b.sourceUrl) && <a href={b.sourceUrl} target="_blank" rel="noreferrer">Arquivo de origem ↗</a>}
      </li>)}</ul>
      {limit < visible.length && <button className="secondary-button" onClick={()=>setLimit(limit+20)}>Mais livros</button>}
    </>}
  </section>
}

function Ranking({ label, values }: { label: string; values: (string | undefined | null)[] }) {
  const counts = new Map<string,number>()
  for (const v of values) if (v?.trim()) counts.set(v.trim(),(counts.get(v.trim()) ?? 0)+1)
  if (!counts.size) return null
  return <div><h4>{label}</h4><ul className="local-list">{[...counts].sort((a,b)=>b[1]-a[1]).slice(0,8)
    .map(([key,n]) => <li key={key}>{key} <strong>{n}</strong></li>)}</ul></div>
}

// Residência e naturalidade são universos diferentes. A mesma pessoa pode ter vivido em vários lugares.
function DocumentedResidents({ ids, place }: { ids: Set<string | undefined>; place: Place }) {
  const [places,setPlaces] = useState<VillagePlace[]>()
  const [chosen,setChosen] = useState('')
  const [data,setData] = useState<VillageStats>()
  const [error,setError] = useState('')
  const [year,setYear] = useState('')
  useEffect(()=>{
    let live = true
    listVillagePlaces().then(result=>{
      if (!live) return
      const rows = result.villages.filter(item=>ids.has(item.id))
      setPlaces(rows)
      setChosen(rows.find(item=>item.id===place.id)?.id ?? rows[0]?.id ?? '')
    }).catch(()=>{ if(live) setError('Não foi possível consultar as localidades com moradores documentados.') })
    return ()=>{live=false}
  },[ids,place.id])
  useEffect(()=>{
    if (!chosen) return
    let live = true
    setError('')
    new ApiVillageSource(chosen).stats().then(stats=>{if(live) setData(stats)})
      .catch(()=>{if(live) setError('Não foi possível carregar as estatísticas desta localidade.')})
    return ()=>{live=false}
  },[chosen])
  const residents = (data?.persons ?? []).filter(person=>{
    if(!year) return true
    const y=Number(year)
    const home=person.residence_periods?.findLast(([start])=>start==null || start<=y)?.[1] ?? (person.residence_periods ? null : person.household)
    return home && person.birth_year!=null && person.birth_year<=y && (person.death_year ?? person.end_year ?? Infinity) > y
  })
  const ages = residents.flatMap(p=>p.birth_year && !p.birth_estimated && (year || p.death_year) && (Number(year)||p.death_year!) >= p.birth_year ? [(Number(year)||p.death_year!)-p.birth_year] : [])
  if(places?.length===0) return null
  return <section className="geo-ficha-section">
    <h3>Moradores nos registros paroquiais</h3>
    {places && <div className="local-actions">
      <label>Localidade <select value={chosen} onChange={e=>{setChosen(e.target.value);setData(undefined);setYear('')}}>
        {places.map(p=><option key={p.id} value={p.id}>{p.name} · {p.parent_name}</option>)}
      </select></label>
      <label>Ano de referência <input placeholder="Todos" type="number" min="1" max={new Date().getFullYear()} value={year} onChange={e=>setYear(e.target.value)}/></label>
    </div>}
    {error ? <p role="alert">{error}</p> : !data ? <p role="status">A consultar moradores…</p> : <>
      <p>{residents.length} pessoas associadas à localidade por residência{year ? ' provável em '+year : ' ao longo do tempo'}. A contagem depende dos livros analisados e pode incluir datas estimadas.</p>
      {!!ages.length && <p>Idade média aproximada {year ? 'em '+year : 'ao falecer'} · {(ages.reduce((a,b)=>a+b,0)/ages.length).toLocaleString('pt',{maximumFractionDigits:1})} anos ({ages.length} com anos documentados).</p>}
      <div className="local-ranks">
        <Ranking label="Sexo nos registros" values={residents.map(p=>p.sex_estimated || p.sex==='U' ? 'Indeterminado' : p.sex==='M' ? 'Masculino' : 'Feminino')}/>
        <Ranking label="Sobrenomes sem inferência" values={residents.map(p=>p.surname_inferred ? null : p.surname)}/>
        <Ranking label="Grupos familiares por residência" values={residents.map(p=>{
          const house=year && p.residence_periods ? p.residence_periods.findLast(([from])=>from==null || from<=Number(year))?.[1] : p.household
          return house ? data.families[house] : null
        })}/>
      </div>
      <p>As contagens por família representam pessoas por nome de casa. Casas com o mesmo nome podem ter origens diferentes.</p>
      <details><summary>Consultar moradores ({residents.length})</summary>
        <ul className="local-list">{residents.map(p=><li key={p.id}><Link to={'/pessoas/'+p.id}>{p.name || 'Nome por identificar'}</Link>
          <small>{p.birth_estimated?'c. ':''}{p.birth_year ?? '?'} – {p.death_year ?? '?'}</small></li>)}</ul>
      </details>
    </>}
  </section>
}

export function Population({place, ids, census}: {place:Place; ids:Set<string | undefined>; census?:LocalHistory['census']}) {
  const [rows,setRows] = useState<PersonSummary[]>()
  const [error,setError] = useState('')
  const [query,setQuery] = useState('')
  const [page,setPage] = useState(0)
  const [details,setDetails] = useState<PersonProfile[]>([])
  const [busy,setBusy] = useState(false)
  const [failed,setFailed] = useState(false)
  const burial = place.kind === 'cemiterio'
  useEffect(()=>{
    if (burial) return
    let live = true
    apiDataService.listPersons().then(data=>{if(live) setRows(data)}).catch(()=>{if(live) setError('Não foi possível consultar as pessoas do acervo.')})
    return ()=>{live=false}
  },[burial])
  const born = useMemo(()=>rows?.filter(p=>p.birth_place_id && ids.has(p.birth_place_id)) ?? [],[rows,ids])
  const filtered = born.filter(p=>!query || p.name?.toLocaleLowerCase('pt').includes(query.toLocaleLowerCase('pt')))
  const shown = filtered.slice(page*10,page*10+10)
  const ages = born.flatMap(p => p.birth_year && p.death_year && p.death_year >= p.birth_year ? [p.death_year-p.birth_year] : [])
  const current = details.filter(d=>shown.some(p=>p.id===d.id))
  async function analyze() {
    setBusy(true)
    const result = await Promise.allSettled(shown.filter(p=>!current.some(d=>d.id===p.id)).map(p=>personProfiles.load(p.id)))
    setFailed(result.some(r=>r.status==='rejected'))
    setDetails(old=>old.concat(result.flatMap(r=>r.status==='fulfilled' ? [r.value] : [])))
    setBusy(false)
  }
  if (burial) return <section className="geo-ficha-section"><h3>Sepultamentos documentados</h3><Burials id={place.id}/></section>
  return <>
    {(census || place.population != null) && <section className="geo-ficha-section">
      <h3>{census ? 'Censos de '+census.year : 'População registada · ano não informado'}</h3>
      <p><b>{(census?.total ?? place.population)?.toLocaleString('pt')}</b> residentes. {census?.note}</p>
    </section>}
    <DocumentedResidents place={place} ids={ids}/>
    <section className="geo-ficha-section"><h3>Nascimentos documentados</h3>
      <p>Perfis do acervo com local de nascimento vinculado a este território. Uma aparição num livro, por si só, não indica nascimento aqui.</p>
      {error ? <p role="alert">{error}</p> : !rows ? <p role="status">A consultar os registros…</p> : <>
        <strong>{born.length} {born.length === 1 ? 'pessoa identificada' : 'pessoas identificadas'}</strong>
        {!born.length && <p>Os perfis consultados ainda não têm um vínculo explícito de nascimento com este local.</p>}
        {!!ages.length && <p>Idade média aproximada ao falecer · {(ages.reduce((a,b)=>a+b,0)/ages.length).toFixed(1)} anos, pela diferença entre os anos de nascimento e óbito de {ages.length} pessoas.</p>}
        {!!born.length && <>
          <input type="search" aria-label="Pesquisar pessoas" placeholder="Pesquisar por nome" value={query} onChange={e=>{setQuery(e.target.value);setPage(0)}}/>
          <ul className="local-list">{shown.map(p=><li key={p.id}><Link to={'/pessoas/'+p.id}>{p.name || 'Nome desconhecido'}</Link>
            <small>{p.birth_year ?? 'Sem ano'} · {p.birth_place_name}</small></li>)}</ul>
          {!shown.length && <p>Nenhuma pessoa encontrada.</p>}
          {filtered.length>10 && <div className="local-actions"><button className="secondary-button" disabled={!page} onClick={()=>setPage(page-1)}>Anterior</button>
            {page+1} / {Math.ceil(filtered.length/10)}<button className="secondary-button" disabled={(page+1)*10>=filtered.length} onClick={()=>setPage(page+1)}>Seguinte</button></div>}
          {shown.length>current.length && <button className="secondary-button" disabled={busy} onClick={analyze}>{busy?'A consultar perfis…':'Analisar os perfis desta página'}</button>}
          {failed && <p role="alert">Alguns perfis ficaram indisponíveis.</p>}
          {!!current.length && <>
            <p>Amostra desta página · {current.length} perfis. Os sobrenomes não comprovam parentesco.</p>
            <div className="local-ranks">
              <Ranking label="Sexo documentado" values={current.map(p=>p.sex_from_role ? 'Inferido pelo papel' : p.sex || 'Sem indicação')}/>
              <Ranking label="Sobrenomes" values={current.flatMap(p=>[...new Set(p.name_parts?.filter(n=>n.name_kind==='surname').map(n=>n.written) ?? [])])}/>
              <Ranking label="Profissões" values={current.map(p=>p.occupation)}/>
            </div>
            <h4>Vínculos familiares</h4>
            {current.map(p=><p key={p.id}><Link to={'/pessoas/'+p.id+'/arvore'}>{p.name}</Link> · {p.family?.partners?.length ?? 0} cônjuges · {p.family?.children?.length ?? 0} filhos identificados</p>)}
          </>}
        </>}
      </>}
    </section>
  </>
}
