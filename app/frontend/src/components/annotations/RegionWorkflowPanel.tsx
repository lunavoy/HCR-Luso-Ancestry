import { RegionIntro } from './RegionIntro'
import { RegionSequenceReview } from './RegionSequenceReview'
import type { RegionSequence } from '../../services/regionSequence'
import { useEffect, useRef, useState } from 'react'
import type { Annotation, Document } from '../../types/domain'
import type { DrawKind } from '../pages/ViewerToolbar'
import { regionTypeLabels, recordTagTitle } from '../../utils/format'
import { requestApi } from '../../services/dataService'
import { useSession } from '../auth/AuthProvider'
import { visibleInRegionPass } from '../../utils/regionWorkflow'

type Facts = { person: boolean; date: boolean; place: boolean; place_source?:'text'|'book_metadata'; place_value?:string }
function editableFacts(value:Record<string,Facts>):Record<string,Facts> {
  return Object.fromEntries(Object.entries(value).filter(([,facts])=>facts&&typeof facts==='object').map(([id,facts])=>[id,{person:facts.person===true,date:facts.date===true,place:facts.place===true,...(facts.place_source?{place_source:facts.place_source==='book_metadata'?'book_metadata' as const:'text' as const}:{}),...(typeof facts.place_value==='string'?{place_value:facts.place_value}:{})}]))
}
type Guide = { pages: {pageId: string; segmented: boolean; regionsReviewed: boolean; componentsReviewed: boolean; signature: string; eventFacts?:Record<string,Facts>}[]; allRegionsReviewed: boolean }
const EVENTS = ['baptism','marriage','death','baptism_record','marriage_record','death_record']
export function RegionWorkflowPanel({documentId, pageId, annotations, selectedId, ready, segmenting, segmentMessage,
  onSelect, onPatch, onDraw, onEdit, onSave, onNavigate, onSegmentBook, onSegmentPage, onCreateEvent, recordOptions, onPhaseChange, allowIntroduction = true, sequence, reloadSequence, book, onDelete, onCreateMainTextRecord, imageSize,
}: {
  onCreateMainTextRecord:(annotation:Annotation)=>void
  imageSize?:{width:number;height:number}
  book?:Document; onDelete:(id:string)=>void
  sequence?:RegionSequence; reloadSequence:()=>Promise<RegionSequence|undefined>
  onPhaseChange: (phase: 1 | 2) => void; allowIntroduction?: boolean
  documentId: string; pageId: string; annotations: Annotation[]; selectedId?: string; ready: boolean; segmenting: boolean; segmentMessage?: string
  onSelect: (id: string) => void; onPatch: (id: string, patch: Partial<Annotation>) => void
  onDraw: (kind: DrawKind) => void; onEdit: () => void; onSave: () => Promise<boolean>; onNavigate: (id: string, regionId?:string) => void
  onSegmentBook?: () => void; onSegmentPage?: () => void; onCreateEvent: (annotation: Annotation, eventType: string) => void
  recordOptions: {id: string; recordType: string; displayLabel?: string; recordLabel?: string}[]
}) {
  const userId = useSession()?.user.id
  const introKey = `luso-region-intro:v2:${userId}:${documentId}`
  const [introStep, setIntroStep] = useState<0 | 1 | null>(() => {
    if (!allowIntroduction) return null
    try { return localStorage.getItem(introKey) === 'seen' ? null : 0 } catch { return 0 }
  })
  const finishIntroduction = () => {
    try { localStorage.setItem(introKey, 'seen') } catch { /* Help remains available. */ }
    setIntroStep(null)
  }
  const [guide, setGuide] = useState<Guide>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [phaseChoice, setPhaseChoice] = useState<1|2>()
  const [empty, setEmpty] = useState(false)
  const [newEventType, setNewEventType] = useState('baptism')
  const [facts, setFacts] = useState<Record<string,Facts>>({})
  const [factsProtected,setFactsProtected]=useState(false)
  const factsKey=`luso-region-facts:v1:${userId}:${documentId}:${pageId}`
  const contextStamp=JSON.stringify([book?.parish,book?.municipality,book?.district])
  useEffect(() => {
    let active = true
    setGuide(undefined); setError(''); setFacts({}); setEmpty(false)
    requestApi(`/region-workflow/documents/${documentId}`).then((value: Guide) => {
      if (active && Array.isArray(value?.pages)) {
        setGuide(value)
        const page=value.pages.find(p=>p.pageId===pageId)
        let restored=page?.eventFacts??{}
        try { const draft=JSON.parse(localStorage.getItem(factsKey)??'null');if(draft?.signature===page?.signature&&draft?.context===contextStamp&&draft.facts&&typeof draft.facts==='object')restored=draft.facts } catch { /* Ignore malformed local draft. */ }
        setFacts(editableFacts(restored))
      }
    }).catch(e => {if (active) setError(e.message)})
    return () => {active = false}
  }, [documentId, pageId, segmenting, factsKey, contextStamp])
  const phase = phaseChoice === 1 ? 1 : guide?.allRegionsReviewed ? 2 : 1
  const current = guide?.pages.find(p => p.pageId === pageId)
  useEffect(() => { onPhaseChange(phase) }, [phase, onPhaseChange])
  useEffect(()=>{
    if(phase!==2||!current?.signature)return
    try {localStorage.setItem(factsKey,JSON.stringify({signature:current.signature,context:contextStamp,facts}));setFactsProtected(true)}catch{setFactsProtected(false)}
  },[facts,phase,current?.signature,factsKey,contextStamp])
  const allRegions = annotations.filter(a => a.type === 'region' || a.type === 'record')
  const regions = allRegions.filter(a => visibleInRegionPass(a, phase, allRegions))
  const factsGeometryStamp=JSON.stringify(allRegions.map(a=>({id:a.id,type:a.type,polygon:a.polygon,regionType:a.type==='record'?'record':a.regionType,recordId:a.recordId,parentId:a.parentId})).sort((a,b)=>a.id.localeCompare(b.id)))
  const checkedGeometry=useRef<string|undefined>(undefined)
  useEffect(()=>{
    if(!ready)return
    if(checkedGeometry.current!==undefined&&checkedGeometry.current!==factsGeometryStamp){setFacts({});setFactsProtected(false);try{localStorage.removeItem(factsKey)}catch{/* No storage available. */}}
    checkedGeometry.current=factsGeometryStamp
  },[factsGeometryStamp,ready,factsKey])
  const selected = regions.find(a => a.id === selectedId)
  const eventIds = [...new Set(regions.filter(a => EVENTS.includes(a.recordType ?? recordOptions.find(r=>r.id===a.recordId)?.recordType ?? '')).map(a=>a.recordId ?? (a.type==='record'?a.id:undefined)).filter((id): id is string => Boolean(id)))]
  const reviewed = guide?.pages.filter(p=>p.regionsReviewed).length ?? 0
  const complex = regions.filter(a=>a.polygon.length>4).length
  const classify = (value: string) => {if(selected) onPatch(selected.id,{regionType:value,status:'in_review'})}
  async function refresh() {
    setError('')
    try { const value: Guide = await requestApi(`/region-workflow/documents/${documentId}`); if (!Array.isArray(value?.pages)) throw new Error('Não foi possível carregar o progresso das áreas.'); setGuide(value); return value }
    catch(e) {setError(e instanceof Error?e.message:'Falha ao carregar o fluxo.'); return undefined}
  }
  async function confirm() {
    setBusy(true); setError('')
    try {
      if (!await onSave()) return
      const latest = await refresh()
      const snapshot = latest?.pages.find(p=>p.pageId===pageId)
      if (!snapshot) return
      const result: Guide = await requestApi(`/region-workflow/pages/${pageId}`, {method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({phase,empty_page:empty,event_facts:phase===2?facts:{},expected_signature:snapshot.signature})})
      setGuide(result)
      const next = result.pages.find(p=>p.pageId!==pageId && !(phase===1?p.regionsReviewed:p.componentsReviewed))
      if(next) onNavigate(next.pageId)
      else if(phase===1) setPhaseChoice(2)
    } catch(e) {setError(e instanceof Error?e.message:'Não foi possível confirmar esta etapa.')}
    finally {setBusy(false)}
  }
  return <section className="region-workflow" aria-label="Etapas das áreas">
    {introStep !== null && <RegionIntro book={book} onDone={finishIntroduction}/>}
    <header className="region-compact-header"><h2>{phase === 1 ? 'Revisar áreas' : 'Identificar componentes'}</h2><button className="btn quiet small" type="button" onClick={()=>setIntroStep(0)}>Como funciona</button></header>
    {!current?.segmented && <section className="region-ai-step"><strong>1. Segmentar pela IA</strong>
      {onSegmentBook && <button className="secondary-button" disabled={segmenting} onClick={onSegmentBook} type="button">Segmentar o livro pela IA</button>}
      {onSegmentPage && <button className="secondary-button" disabled={segmenting} onClick={onSegmentPage} type="button">Segmentar esta página pela IA</button>}
      {!onSegmentBook&&!onSegmentPage&&<p>Aguardando segmentação pelo administrador.</p>}
    </section>}
    {segmentMessage&&<p role="status">{segmentMessage}</p>}
    <nav className="region-phase-tabs" aria-label="Etapa de revisão"><button className={`btn quiet small ${phase===1?'is-selected':''}`} onClick={()=>setPhaseChoice(1)} type="button">2. Áreas</button><button className={`btn quiet small ${phase===2?'is-selected':''}`} disabled={!guide?.allRegionsReviewed} onClick={()=>setPhaseChoice(2)} type="button">3. Componentes</button></nav>
    <p role="status">{guide ? `${reviewed} de ${guide.pages.length} páginas revisadas.` : 'Progresso indisponível.'}</p>
    <p className="region-current-task">{phase===1?'Selecione uma área para ajustar e classificar.':'Vincule o texto principal e os detalhes ao registro.'}</p>
    {phase===1&&imageSize&&imageSize.width>0&&imageSize.height>0&&regions.some(a=>{const xs=a.polygon.map(p=>p.x),ys=a.polygon.map(p=>p.y);return (Math.max(...xs)-Math.min(...xs))*(Math.max(...ys)-Math.min(...ys))>imageSize.width*imageSize.height*.85})&&<p className="region-guidance-note">Um contorno ocupa quase toda a imagem. Confira se há vários registros e separe cada um. Não há quantidade fixa por página.</p>}
    {complex>0&&<p className="region-guidance-note">{complex} contorno(s) com mais de 4 vértices. Confira se pode simplificar sem cortar conteúdo.</p>}
    <div className="region-task-list">{regions.map((a,i)=><button key={a.id} type="button" className={`btn quiet small ${a.id===selectedId?'is-selected':''}`} onClick={()=>onSelect(a.id)}><span>{a.type==='record'?recordTagTitle(a):(regionTypeLabels[a.regionType??'']??a.regionType??'Sem classificação')}</span><small>Área {i+1} · {a.polygon.length} vértices</small></button>)}</div>
    {!regions.length&&<p>Nenhuma área geral visível. Marque uma área ausente ou aguarde a segmentação.</p>}
    {selected&&<section className="region-selected-task"><h3>Área selecionada</h3><button className="secondary-button" onClick={onEdit} type="button">Ajustar contorno</button><button className="btn quiet small" type="button" onClick={()=>onDelete(selected.id)}>Excluir área</button>
      {phase===1&&selected.type==='region'&&!selected.recordId&&<button className="secondary-button" type="button" onClick={()=>onCreateEvent(selected,book?.recordType==='casamento'?'marriage':book?.recordType==='obito'?'death':'baptism')}>Classificar como Registro de {book?.recordType==='casamento'?'Casamento':book?.recordType==='obito'?'Óbito':'Batismo'}</button>}
      {selected.type==='region'&&<label>Tipo desta área<select aria-label="Tipo desta área" value={selected.regionType??'unclassified'} onChange={e=>classify(e.target.value)}>{!Object.hasOwn(regionTypeLabels,selected.regionType??'unclassified')&&<option value={selected.regionType}>{selected.regionType}</option>}{Object.entries(regionTypeLabels).filter(([key])=>phase===2 || visibleInRegionPass({...selected,regionType:key,parentId:undefined},1)).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>}
      {phase===2&&<>{selected.type==='region'&&<label>Tipo do novo evento<select value={newEventType} onChange={e=>setNewEventType(e.target.value)}><option value="baptism">Batismo</option><option value="marriage">Casamento</option><option value="death">Óbito</option></select></label>}
      {selected.type==='region'&&<button className="secondary-button" onClick={()=>onCreateEvent(selected,newEventType)} type="button">Esta área representa um novo evento</button>}
      {selected.type==='region'&&<label>Registro ao qual pertence<select aria-label="Registro ao qual pertence" value={selected.recordId??''} onChange={e=>onPatch(selected.id,{recordId:e.target.value||undefined,status:'in_review'})}><option value="">Sem vínculo documental</option>{recordOptions.map(r=><option key={r.id} value={r.id}>{r.displayLabel??`${r.recordType} · ${r.recordLabel??r.id.slice(0,8)}`}</option>)}</select></label>}
      {selected.type==='record'&&<p>Agora marque seu texto principal e associe os componentes a este registro.</p>}</>}
    </section>}
    {phase===1&&selected?.type==='region'&&!selected.recordId&&<button className="secondary-button" type="button" onClick={()=>onCreateMainTextRecord(selected)}>Este contorno é só o parágrafo principal</button>}
    {phase===1&&<RegionSequenceReview areaIds={regions.map(a=>a.id)} sequence={sequence} selected={selected} pageId={pageId} onSelect={onSelect} onNavigate={onNavigate} onSave={onSave} reload={reloadSequence} onPageDone={confirm} onStop={()=>{}} ready={ready&&!segmenting&&!busy}/>}
    <div className="region-task-actions"><button className="secondary-button" disabled={!ready||busy||segmenting} onClick={()=>onDraw('region')} type="button">Acrescentar Área</button>{phase===2&&<><button className="secondary-button" disabled={!ready||busy||segmenting} onClick={()=>onDraw('subregion')} type="button">Acrescentar Sub-área</button><small>Escolha o tipo (parágrafo principal, anotação lateral, assinatura…) e o registro ao qual pertence.</small></>}</div>
    {phase===2&&eventIds.map(id=><fieldset key={id} className="region-event-facts"><legend>{recordOptions.find(r=>r.id===id)?.displayLabel??`Evento ${id.slice(0,8)}`}</legend><p>Conferi no parágrafo principal:</p>
      {([['person','Nome da pessoa'],['date','Data do evento']] as const).map(([key,label])=><label key={key}><input type="checkbox" checked={facts[id]?.[key]??false} onChange={e=>setFacts(previous=>({...previous,[id]:{...(previous[id]??{person:false,date:false,place:false}),[key]:e.target.checked}}))}/>{label}</label>)}
      <label>Origem do local<select aria-label="Origem do local" value={facts[id]?.place_source??'text'} onChange={e=>setFacts(previous=>({...previous,[id]:{...(previous[id]??{person:false,date:false,place:false}),place:false,place_source:e.target.value as 'text'|'book_metadata',place_value:e.target.value==='book_metadata'?book?.parish?.trim():undefined}}))}><option value="text">Texto do registro</option><option value="book_metadata" disabled={!book?.parish}>Metadados do livro{book?.parish?` — ${book.parish}`:' — paróquia não cadastrada'}</option></select></label>
      <label><input type="checkbox" checked={facts[id]?.place??false} onChange={e=>setFacts(previous=>({...previous,[id]:{...(previous[id]??{person:false,date:false,place:false}),place:e.target.checked}}))}/>{facts[id]?.place_source==='book_metadata'?`Confirmo a paróquia do livro (${book?.parish}) como contexto deste evento`:'Local do evento conferido no texto'}</label>
    </fieldset>)}
    {phase===2&&<><p>Informação ausente ou ilegível? Salve como pendente.</p>{Object.keys(facts).length>0&&<small role="status">{factsProtected?'Conferências parciais guardadas neste navegador; são enviadas ao confirmar os componentes.':'Não foi possível proteger as conferências neste navegador.'}</small>}</>}
    {!regions.length&&<label><input type="checkbox" checked={empty} onChange={e=>setEmpty(e.target.checked)}/>Conferi: não há áreas gerais nesta página.</label>}
    {error&&<p className="auth-error" role="alert">{error}</p>}
    <div className="region-task-actions"><button className="secondary-button" disabled={!ready||busy||segmenting} onClick={()=>void onSave()} type="button">Salvar rascunho</button>{(phase===2||!regions.length||(sequence?.available&&!sequence.areas.some(a=>a.pageId===pageId&&a.firstPass&&!a.reviewed)))&&<button className="primary-button" disabled={!ready||busy||segmenting||!guide||!current?.segmented||(phase===1&&!sequence?.available)} onClick={()=>void confirm()} type="button">{busy?'Confirmando…':phase===1?'Concluir página':'Confirmar componentes e continuar'}</button>}<button className="btn quiet small" disabled={busy} onClick={()=>void refresh()} type="button">Atualizar progresso</button></div>
    {current?.componentsReviewed&&<p role="status">Componentes desta página conferidos.</p>}
  </section>
}
