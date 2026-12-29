import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiDataService, requestApi } from '../services/dataService'
import type { Place } from '../types/domain'
import './parishSources.css'

type Period = {id:string;kind:string;first_year:number;last_year:number;available:boolean;note:string}
type Book = {id:string;title:string;kind:string;start:number;end:number;count:number;total:number|null}
const kinds = {baptism:'batismo',marriage:'casamento',death:'obito'}
export function Coverage({admin}:{admin:boolean}) {
  const [query,setQuery] = useState('')
  const [places,setPlaces] = useState<Place[]>([])
  const [place,setPlace] = useState('')
  const [kind,setKind] = useState<keyof typeof kinds>('baptism')
  const [year,setYear] = useState('')
  const [data,setData] = useState<{periods:Period[];books:Book[]}>()
  const [error,setError] = useState('')
  const [revision,reload] = useState(0)
  useEffect(() => {
    let active = true
    const timer = setTimeout(async () => {
      if (query.trim().length < 2 || place) return
      try {
        const results = await Promise.all(['freguesia','freguesia_atual'].map(k => apiDataService.listPlaces(query,k as Place['kind'],20)))
        if (active) setPlaces(results.flat())
      } catch { if (active) setError('Falha ao buscar freguesias.') }
    },300)
    return () => {active=false;clearTimeout(timer)}
  },[query,place])
  useEffect(() => {
    let active = true
    setData(undefined)
    if (place) requestApi('/imports/coverage/'+place).then(d => {if(active)setData(d)})
      .catch(() => {if(active)setError('Falha ao consultar períodos.')})
    return () => {active=false}
  },[place,revision])
  async function save(form?:HTMLFormElement,id?:string) {
    setError('')
    const fields = form && new FormData(form)
    try {
      await requestApi('/imports/coverage'+(id?'/'+id:''),fields ? {
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({place_id:place,kind,first_year:Number(fields.get('start')),last_year:Number(fields.get('end')),
          available:fields.get('state')==='yes',note:fields.get('note')})
      } : {method:'DELETE'})
      form?.reset()
      reload(n => n+1)
    } catch(e) {setError(String(e))}
  }
  const matches = (a:number,b:number) => !year || (a <= +year && +year <= b)
  const periods = data?.periods.filter(p => p.kind===kind && matches(p.first_year,p.last_year)) ?? []
  const books = data?.books.filter(b => b.kind===kinds[kind] && matches(b.start,b.end)) ?? []
  return <details className="source-selection">
    <summary>Livros disponíveis e lacunas por freguesia</summary>
    <div className="period-fields">
      <label>Freguesia<input value={query} placeholder="Ex. Bobadela" onChange={e => {setPlace('');setPlaces([]);setQuery(e.target.value);setError('')}} /></label>
      <label>Tipo<select value={kind} onChange={e => setKind(e.target.value as keyof typeof kinds)}>
        <option value="baptism">Batismos</option><option value="marriage">Casamentos</option><option value="death">Óbitos</option>
      </select></label>
      <label>Ano de pesquisa<input type="number" placeholder="Todos" value={year} onChange={e => setYear(e.target.value)} /></label>
    </div>
    {places.map(p => <button className="secondary-button" key={p.id} onClick={() => {setPlace(p.id);setQuery([p.name,p.concelho_name].filter(Boolean).join(', '));setPlaces([])}}>
      {p.name} · {p.concelho_name} · {p.kind==='freguesia'?'histórica':'atual'}</button>)}
    {data && <>
      {periods.map(p => <p key={p.id}><strong>{p.first_year}–{p.last_year}</strong> · {p.available?'Com documentação':'Sem livros'} {p.note}
        {admin && <button className="chip" onClick={() => {if(window.confirm('Remover este período?'))void save(undefined,p.id)}}>Remover</button>}</p>)}
      {books.map(b => <p key={b.id}><Link to={'/documents/'+b.id}>{b.title}</Link> · {b.count} {b.total ? 'de '+b.total : ''} imagens {b.total && b.count<b.total?'· parcial':''}</p>)}
      {!periods.length && !books.length && <p>Disponibilidade desconhecida. Nenhum período ou livro cadastrado para esta pesquisa.</p>}
      {admin && <form className="period-fields" onSubmit={e => {e.preventDefault();setYear('');void save(e.currentTarget)}}>
        <label>De<input required name="start" type="number" min="1" max="9999"/></label>
        <label>Até<input required name="end" type="number" min="1" max="9999"/></label>
        <label>Disponibilidade<select name="state"><option value="yes">Com documentação</option><option value="no">Sem livros</option></select></label>
        <label>Referência<input name="note" maxLength={300}/></label>
        <button className="primary-button">Adicionar período</button>
      </form>}
    </>}
    {error && <p role="alert">{error}</p>}
  </details>
}
