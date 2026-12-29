import { createPortal } from 'react-dom'
import { IconButton } from '../ui/IconButton'
import { regionTypeLabels } from '../../utils/format'
import { ArrowLeft, Check, CheckCheck, ChevronDown, Layers, ListOrdered, ChartNoAxesColumn } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, Ban, BoxSelect, CheckCircle2, Circle, CircleHelp, Plus, RectangleHorizontal, Spline, Trash2, Undo2, Scan, AlignLeft, WholeWord } from 'lucide-react'
import { useSession } from '../auth/AuthProvider'
import { regionColor, annotationColors } from '../../utils/regionColors'
import { DialogBackdrop } from '../ui/DialogBackdrop'
import { undoSegmentationBatch, loadSegmentation, loadPageSegmentation, decideSegmentation, confirmAllSegmentation, completeSegmentation, completeSegmentationPage, type SegmentationView } from '../../services/segmentationService'
import { useAppStore } from '../../stores/useAppStore'
import type { Annotation, Document, Page } from '../../types/domain'
import type { SegmentationGeometry, SegmentationItem, SegmentationPageState, SegmentationStage, SegmentationState } from '../../types/segmentation'
import { addLabels, inPanelStage, itemLabels, sameGeometry, segmentationGeometry, segmentationStages, segmentationWarnings, stageLabels, statusLabels } from '../../utils/segmentation'

function mergePage(previous:SegmentationState|undefined,value:SegmentationPageState){
  if(!previous)return previous
  const affected=(s:SegmentationStage)=>!value.stage||s===value.stage
  const old=previous.items.filter(i=>i.pageId===value.page.id&&affected(i.stage))
  const firstChanged=segmentationStages.findIndex(s=>affected(s)&&JSON.stringify(old.filter(i=>i.stage===s).map(i=>[i.id,i.signature]).sort())!==JSON.stringify(value.items.filter(i=>i.stage===s).map(i=>[i.id,i.signature]).sort()))
  return {...previous,items:[...previous.items.filter(i=>i.pageId!==value.page.id||!affected(i.stage)),...value.items],pages:previous.pages.map(p=>p.id===value.page.id?{...value.page,checked:{...p.checked,...Object.fromEntries(segmentationStages.filter(affected).map(s=>[s,value.page.checked[s]]))}}:p),stages:previous.stages.map((s,i)=>firstChanged>=0&&i>=firstChanged?{...s,completed:false}:s)}
}

export type PanelLevel='videira'|'cacho'|'vinho'

export function SegmentationPanel({book,page,annotations,selectedId,stage,onStageChange,onSelect,onNavigate,onEdit,onAdd,onDelete,onSave,ready,saving,revision,drawing,pendingChanges,segmentMessage,onSegmentPage,admin=false,segmentBusy=false,level,classification,chosenFunction,layerSlot,editSlot,onArea,onWordBox,children,itemNumbers,mission,areaSelection}:{
  areaSelection?: string[]
  book:Document;page:Page;annotations:Annotation[];selectedId?:string;stage:SegmentationStage
  onStageChange:(stage:SegmentationStage)=>void;onSelect:(id:string)=>void
  onNavigate:(pageId:string,itemId?:string,stage?:SegmentationStage)=>void;onEdit:()=>void;onAdd:()=>void;onDelete:(id:string)=>void
  onSave:()=>Promise<boolean>;ready:boolean;saving:boolean;revision:number;drawing:boolean
  /** Depois que o PC com a IA refaz as palavras pelo texto corrigido: reler a página. */
  pendingChanges:boolean
  /** Só aparece numa página que ainda não passou pela IA (o livro é segmentado em Coleções). */
  segmentMessage?:string;onSegmentPage?:()=>void;segmentBusy?:boolean
  /** Administração escolhe livremente a camada; colaboradores seguem a ordem do livro. */
  admin?:boolean
  level:PanelLevel
  classification?: ReactNode
  chosenFunction?: string|null
  layerSlot:HTMLElement|null
  editSlot:HTMLElement|null
  onArea:()=>void
  onWordBox:()=>void
  children?:ReactNode
  itemNumbers:Record<string,number>
  /** Missão da Videira: só os itens de um registro, e o passo atual dela. */
  mission?:{regionId:string;step:number;title:string;goal:string;howto:string[];advancing?:boolean;message?:string;onAdvance:()=>void;onExit:()=>void}
}) {
  const userId=useSession()?.user.id
  const [data,setData]=useState<SegmentationState>(),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [receipt,setReceipt]=useState<{id:string|null;count:number}>()
  const [bulk,setBulk]=useState<{pageId:string;stage:SegmentationStage;items:{id:string;geometry:SegmentationGeometry}[];uncertain:boolean;selectionOnly:boolean;excluded:number}>()
  const generation=useRef(0),initialized=useRef('')
  const operation=useRef(false)
  const dataRef=useRef(data);dataRef.current=data
  // Vista da Videira: o servidor devolve só as áreas que ela confere.
  const view:SegmentationView=level==='videira'?'videira':undefined
  useEffect(()=>{setBulk(undefined);setReceipt(undefined)},[page.id,stage])
  const reload=useCallback(async()=>{
    const version=++generation.current
    try {
      const value=await loadSegmentation(book.id,view)
      if(!Array.isArray(value.items)||!Array.isArray(value.pages)||!Array.isArray(value.stages))throw new Error('Não foi possível carregar a segmentação.')
      if(version===generation.current){setData(value);setError('')}
      return value
    }catch(e){if(version===generation.current)setError(e instanceof Error?e.message:'Não foi possível carregar a segmentação.');return undefined}
  },[book.id,view])
  useEffect(()=>{setData(undefined);initialized.current=''},[book.id,userId,view])
  useEffect(()=>{void reload();return()=>{generation.current++}},[reload,userId])
  useEffect(()=>{
    // Explicit actions apply their own response. saveState transitions must
    // not start two competing refreshes while that action is in flight.
    if(!dataRef.current||saving||operation.current)return
    const version=++generation.current
    void loadPageSegmentation(page.id,stage,view).then(value=>{
      if(version!==generation.current)return
      if(!Array.isArray(value.items)||!value.page)throw new Error('Não foi possível atualizar a página.')
      setData(previous=>mergePage(previous,value))
    }).catch(e=>{if(version===generation.current)setError(e instanceof Error?e.message:'Não foi possível atualizar a página.')})
    return()=>{generation.current++}
  },[page.id,revision,stage,view])
  useEffect(()=>{
    if(!data||initialized.current===book.id||mission||admin)return
    initialized.current=book.id
    const allowed=segmentationStages.slice(0,segmentationStages.indexOf(stage)).every(s=>data.stages.find(a=>a.id===s)?.completed)
    if(!allowed||stage==='regions')onStageChange(data.stages.find(s=>!s.completed)?.id??'words')
  },[data,book.id,stage,onStageChange,mission,admin])
  const currentRows=useMemo(()=>annotations.filter(a=>inPanelStage(a,stage,level)),[annotations,stage,level])
  const items=useMemo(()=>{
    if(!data)return []
    const known=new Map(data.items.filter(i=>i.stage===stage).map(i=>[i.id,i]))
    const local=new Map(currentRows.map(a=>[a.id,a]))
    const list=data.items.filter(i=>i.stage===stage&&(i.pageId!==page.id||local.has(i.id))).map(i=>{
      const a=i.pageId===page.id?local.get(i.id):undefined
      return a&&!sameGeometry(segmentationGeometry(a),i.geometry)?{...i,status:'pending' as const,score:0,adjusted:true}:i
    })
    currentRows.forEach(a=>{if(!known.has(a.id))list.push({id:a.id,pageId:page.id,stage,parentId:a.parentId,readingOrder:a.readingOrder,geometry:segmentationGeometry(a),signature:'',status:'pending',adjusted:false})})
    const pageOrder=new Map(data.pages.map((p,i)=>[p.id,i]))
    const rowMap=new Map([...data.items,...list].map(a=>[a.id,a]))
    function path(a:SegmentationItem,seen=new Set<string>()):string{
      if(seen.has(a.id))return ''
      seen.add(a.id);const parent=a.parentId?rowMap.get(a.parentId):undefined
      return `${parent?path(parent,seen):''}${String(a.readingOrder).padStart(9,'0')}:${a.id}/`
    }
    const scoped=mission?(()=>{
      const lineIds=new Set([...data.items,...list].filter(i=>i.stage==='lines'&&i.parentId===mission.regionId).map(i=>i.id))
      annotations.forEach(a=>{if(a.type==='line'&&a.parentId===mission.regionId)lineIds.add(a.id)})
      return list.filter(i=>stage==='regions'?i.id===mission.regionId:stage==='lines'?i.parentId===mission.regionId:Boolean(i.parentId&&lineIds.has(i.parentId)))
    })():list
    return scoped.sort((a,b)=>(pageOrder.get(a.pageId)??0)-(pageOrder.get(b.pageId)??0)||path(a).localeCompare(path(b)))
  },[data,currentRows,page.id,stage,mission,annotations])
  useEffect(()=>{
    if(!data?.stages.some((s,i)=>i>=segmentationStages.indexOf(stage)&&s.completed))return
    const original=data.items.filter(i=>i.stage===stage&&i.pageId===page.id)
    if(original.length!==currentRows.length||currentRows.some(a=>{const old=original.find(i=>i.id===a.id);return !old||!sameGeometry(segmentationGeometry(a),old.geometry)})){
      setData(previous=>previous?{...previous,stages:previous.stages.map((s,i)=>i>=segmentationStages.indexOf(stage)?{...s,completed:false}:s)}:previous)
    }
  },[currentRows,data,page.id,stage])
  const localItems = useMemo(() => items.filter(item => item.pageId === page.id)
    .sort((a, b) => (itemNumbers[a.id] ?? Infinity) - (itemNumbers[b.id] ?? Infinity)),
  [items, itemNumbers, page.id])
  const selected=annotations.find(a=>a.id===selectedId&&inPanelStage(a,stage,level))
  const item=localItems.find(a=>a.id===selectedId),index=localItems.findIndex(a=>a.id===selectedId)

  const pageResolved=localItems.every(a=>a.status!=='pending')
  const allCorrect=pageResolved&&localItems.length>0&&!pendingChanges&&localItems.every(a=>a.status==='confirmed'||a.status==='not_record')
  const stageResolved=Boolean(data)&&!pendingChanges&&pageResolved&&items.every(a=>a.status!=='pending')&&data!.pages.every(p=>p.checked[stage]||items.some(i=>i.pageId===p.id))
  const currentPage=data?.pages.findIndex(p=>p.id===page.id)??-1

  const position=items.findIndex(a=>a.id===selectedId)
  const ordered=position>=0?[...items.slice(position+1),...items.slice(0,position+1)]:[...items.filter(a=>(data?.pages.findIndex(p=>p.id===a.pageId)??-1)>=currentPage),...items.filter(a=>(data?.pages.findIndex(p=>p.id===a.pageId)??-1)<currentPage)]
  const nextPending=ordered.find(a=>a.id!==selectedId&&a.status==='pending')??ordered.find(a=>a.id!==selectedId&&a.status==='uncertain')

  const nextUnchecked=[...(data?.pages.slice(currentPage+1)??[]),...(data?.pages.slice(0,Math.max(0,currentPage))??[])].find(p=>!p.checked[stage]&&!items.some(i=>i.pageId===p.id))
  const hasDestination=Boolean(nextPending||nextUnchecked&&nextUnchecked.id!==page.id)
  const locked=!ready||saving||busy||!data

  // Videira na camada Áreas: só diz se a área é ou não um registro paroquial.
  const recordJudgment=level==='videira'&&stage==='regions'&&!mission
  const statusText=(status:SegmentationItem['status'])=>recordJudgment&&status==='confirmed'?'É registro paroquial':statusLabels[status]
  const warnings=selected&&stage!=='regions'?segmentationWarnings(selected,annotations,page.width,page.height):[]
  useEffect(()=>{
    if(!ready||!data||selected)return
    const next=localItems.find(a=>a.status==='pending')??localItems[0]
    if(next)onSelect(next.id)
  },[ready,data,selected,localItems,onSelect])
  const select=useCallback((target?:SegmentationItem)=>{
    if(!target)return
    if(target.pageId===page.id)onSelect(target.id)
    else onNavigate(target.pageId,target.id)
  },[onNavigate,onSelect,page.id])
  function goToPending(){
    if(locked||drawing||operation.current)return
    if(nextPending)select(nextPending)
    else if(nextUnchecked)onNavigate(nextUnchecked.id)
  }
  const move=useCallback((delta:number)=>{
    const pos=localItems.findIndex(a=>a.id===selectedId)
    const adjacent=localItems[pos+delta]
    if(adjacent)select(adjacent)
    else if(delta>0)goToPending()
  },[localItems,selectedId,select,nextPending,nextUnchecked,locked,drawing])
  async function decide(status:'confirmed'|'uncertain'|'not_record') {
    if(locked||operation.current||(!selected&&!pendingChanges))return
    operation.current=true;generation.current++
    setBusy(true);setError('')
    try{
      if(!await onSave())throw new Error('Não foi possível salvar o contorno. Tente novamente.')
      if(!selected){
        if(pendingChanges){const value=await loadPageSegmentation(page.id,stage,view);setData(previous=>mergePage(previous,value))}
        return
      }
      const fresh=useAppStore.getState().annotationsByPage[page.id]?.find(a=>a.id===selected.id)
      if(!fresh)throw new Error('Este item mudou. Atualize a segmentação.')
      const accepted=await decideSegmentation(page.id,fresh.id,stage,status,segmentationGeometry(fresh),recordJudgment&&status==='confirmed')
      const version=++generation.current
      setData(previous=>previous&&{...previous,items:previous.items.map(row=>row.id===accepted.id
        ? {...row,...accepted,adjusted:accepted.adjusted||Boolean(item?.adjusted)} : row)})
      // O voto isolado não devolve a pontuação coletiva atualizada.
      void loadPageSegmentation(page.id,stage,view).then(value=>{
        if(version===generation.current)setData(previous=>mergePage(previous,value))
      }).catch(()=>{if(version===generation.current)setError('Decisão salva. Não foi possível atualizar o progresso.')})
      setReceipt(undefined)
      // Confirming an item never leaves the image. Only Concluir página does.
      const pos=localItems.findIndex(a=>a.id===fresh.id)
      const ordered=[...localItems.slice(pos+1),...localItems.slice(0,Math.max(0,pos))]
      select(localItems[pos+1]??ordered.find(a=>a.id!==fresh.id&&a.status==='pending'))
    }catch(e){setError(e instanceof Error?e.message:'Não foi possível registrar sua decisão.')}
    finally{operation.current=false;setBusy(false)}
  }
  async function finish(wholeStage:boolean,advance=false){
    if(locked||operation.current)return
    operation.current=true;generation.current++
    setBusy(true);setError('')
    try{
      if(!await onSave())throw new Error('Salve os contornos antes de concluir.')
      if(wholeStage){
        const result=await completeSegmentation(book.id,stage,undefined,view)
        generation.current++;setData(result)
        const next=segmentationStages[segmentationStages.indexOf(stage)+1];if(next){onStageChange(next);onNavigate(result.pages[0].id,undefined,next)}
      }else{
        const result=await completeSegmentationPage(book.id,stage,page.id,view)
        generation.current++;setData(previous=>mergePage(previous,result))
        const nextLayer=segmentationStages[segmentationStages.indexOf(stage)+1]
        if(advance&&nextLayer){onStageChange(nextLayer);return}
        const next=data?.pages[currentPage+1]??nextUnchecked
        if(next&&next.id!==page.id)onNavigate(next.id)
      }
    }catch(e){setError(e instanceof Error?e.message:'Não foi possível concluir.')}
    finally{operation.current=false;setBusy(false)}
  }
  const selectedRows = currentRows.filter(item => areaSelection?.includes(item.id))
  function openBulkConfirmation(selectionOnly = false){
    const rows = selectionOnly ? selectedRows : currentRows
    if(locked||drawing||operation.current||!rows.length)return
    setError('')
    const items = rows.map(a => ({ id: a.id, geometry: segmentationGeometry(a) }))
    const valid = items.filter(({ geometry: { polygon } }) => polygon.length >= 3 ||
      (stage === 'words' && polygon.length === 2 && polygon[0].some((coordinate, index) => coordinate !== polygon[1][index])))
    const excluded = items.length - valid.length
    const eligible = excluded ? valid : items
    const eligibleIds = new Set(eligible.map(item => item.id))
    setBulk({pageId:page.id, stage, items:eligible, selectionOnly, excluded,
      uncertain:localItems.some(item => item.status === 'uncertain' && eligibleIds.has(item.id))})
  }
  async function confirmAll(){
    if(!bulk||!bulk.items.length||locked||drawing||operation.current||bulk.pageId!==page.id||bulk.stage!==stage)return
    operation.current=true;generation.current++
    setBusy(true);setError('')
    try{
      const ids = new Set(bulk.items.map(item => item.id))
      const partial = bulk.selectionOnly || bulk.excluded > 0
      const scope = (annotation: Annotation) => inPanelStage(annotation,stage,level) && (!partial || ids.has(annotation.id))
      const before=useAppStore.getState().annotationsByPage[page.id]?.filter(scope)??[]
      if(before.length!==bulk.items.length||bulk.items.some(item=>{const a=before.find(a=>a.id===item.id);return !a||!sameGeometry(segmentationGeometry(a),item.geometry)}))throw new Error('Os contornos mudaram. Volte à imagem e confira antes de confirmar todas.')
      if(!await onSave())throw new Error('Não foi possível salvar as alterações. Tente novamente.')
      const fresh=useAppStore.getState().annotationsByPage[page.id]?.filter(scope)??[]
      if(fresh.length!==bulk.items.length||fresh.some(a=>!bulk.items.some(item=>item.id===a.id && sameGeometry(segmentationGeometry(a),item.geometry))))throw new Error('As marcações mudaram no salvamento. Volte à imagem e confira novamente.')
      const result=await confirmAllSegmentation(page.id,stage,fresh.map(a=>({id:a.id,geometry:segmentationGeometry(a)})),view,partial)
      generation.current++;setData(previous=>mergePage(previous,result));setBulk(undefined)
      setReceipt({id:result.batchId??null,count:result.confirmedCount??0})
      if(bulk.selectionOnly)onArea()

    }catch(e){setError(e instanceof Error?e.message:'Não foi possível confirmar todas. Tente novamente.')}
    finally{operation.current=false;setBusy(false)}
  }
  const lastArea=useRef<string[]|undefined>(undefined)
  useEffect(()=>{
    if (!areaSelection?.length || locked || drawing || lastArea.current===areaSelection) return
    lastArea.current=areaSelection
    openBulkConfirmation(true)
  },[areaSelection,locked,drawing])
  async function undoBatch(){
    if(!receipt?.id||locked||operation.current)return
    operation.current=true;generation.current++
    setBusy(true);setError('')
    try{
      const value=await undoSegmentationBatch(page.id,stage,receipt.id,view)
      setData(previous=>mergePage(previous,value))
      setReceipt(undefined)
    }catch(e){setError(e instanceof Error?e.message:'Não foi possível desfazer.')}
    finally{operation.current=false;setBusy(false)}
  }
  const actions=useRef({decide,move,locked,drawing});actions.current={decide,move,locked,drawing}
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{
      const value=actions.current,target=event.target as HTMLElement
      if(value.locked||value.drawing||event.altKey||event.ctrlKey||event.metaKey||target.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]')||document.querySelector('[aria-modal="true"]'))return
      if(event.key==='Enter'&&(!target.closest('button')||target.closest('[data-segmentation-confirm]'))){event.preventDefault();event.stopImmediatePropagation();void value.decide('confirmed')}
      if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();event.stopImmediatePropagation();value.move(event.key==='ArrowLeft'?-1:1)}
    }
    document.addEventListener('keydown',key,true);return()=>document.removeEventListener('keydown',key,true)
  },[])
  function itemButton(row:SegmentationItem,position:number){
    const Status=row.status==='confirmed'?CheckCircle2:row.status==='uncertain'?CircleHelp:row.status==='not_record'?Ban:Circle
    // Grade de números, os mesmos da imagem: cabe a página inteira sem rolar.
    const number = itemNumbers[row.id] ?? position + 1
    const name=`${itemLabels[stage]} ${number}`
    return <li key={row.id}><button className={`btn quiet small is-${row.status} ${row.id===selectedId?'is-selected':''}`} type="button" aria-pressed={row.id===selectedId} onClick={()=>select(row)}
      title={`${name} · ${statusText(row.status)}`} aria-label={`${name}, ${statusText(row.status)}`}><span>{number}</span><Status size={16} aria-hidden="true"/></button></li>
  }
  const nextLayer = segmentationStages[segmentationStages.indexOf(stage)+1]
  const color = selected?.type === 'region' ? regionColor(selected.regionType) : selected ? annotationColors[selected.type] : undefined
  const number = item && (itemNumbers[item.id] ?? index+1)
  const layerIcons = { regions:Scan,lines:AlignLeft,words:WholeWord }
  const bookRows = [...(data?.items.filter(i=>i.stage!==stage)??[]),...items]
  const reviewed = bookRows.filter(i=>i.status==='confirmed'||i.status==='not_record').length
  const complete = data?.stages.every(s=>s.completed) && !pendingChanges && reviewed===bookRows.length
  const percent = complete ? 100 : Math.min(99,Math.floor(100*reviewed/Math.max(1,bookRows.length)))
  const metric=(title:string,count:number)=>{
    const ratio=items.length?Math.floor(count*100/items.length):0
    return <div className="segment-metric"><span title={title==='Prontas para treino'?'Consenso de nível 10':undefined}>{title}</span><small>{count} de {items.length}</small>
      <strong>{items.length?ratio+'%':'—'}</strong><progress value={ratio} max={100} aria-label={title}/></div>
  }
  const functionCode=chosenFunction??selected?.regionType??item?.regionType
  const label = itemLabels[stage]
  const priorComplete = segmentationStages.slice(0,segmentationStages.indexOf(stage)).every(id=>data?.stages.find(s=>s.id===id)?.completed)
  const canAdvance = !!nextLayer && (admin || data?.stages.find(s=>s.id===stage)?.completed)
  const cancelBulk = () => setBulk(undefined)
  return <section className="segmentation-panel work-panel" aria-label="Segmentar">
    {bulk && <DialogBackdrop onDismiss={busy?undefined:cancelBulk}>
      <div className="dialog segmentation-bulk-dialog" role="dialog" aria-modal="true">
        <span className="eyebrow">{bulk.selectionOnly?'Por área':'Página toda'} · Página {page.pageNumber}</span>
        <h2>{bulk.items.length ? `Confirmar ${bulk.items.length} ${bulk.items.length===1?label.toLowerCase():stageLabels[stage].toLowerCase()}?` : 'Nenhum contorno completo'}</h2>
        {bulk.excluded > 0 && <p role="status">{bulk.excluded === 1
          ? 'Uma marcação está incompleta e ficará pendente.'
          : `${bulk.excluded} marcações estão incompletas e ficarão pendentes.`}</p>}
        {bulk.uncertain && <small>Inclui itens com dúvida.</small>}
        {error && <div role="alert">{error}</div>}
        <div className="region-introduction-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={cancelBulk}><Undo2 size={14}/> Cancelar</button>
          <button type="button" className="primary-button" disabled={busy||saving||!bulk.items.length} onClick={()=>void confirmAll()}><CheckCheck size={15}/>{busy?'Confirmando…':'Confirmar'}</button>
        </div>
      </div>
    </DialogBackdrop>}
    {mission ? <header className="segmentation-header mission-banner">
      <div><h3>Missão · {mission.step}/6 · {mission.title}</h3><button type="button" className="icon-button" title="Voltar à missão" onClick={mission.onExit}><ArrowRight size={16}/></button></div>
      {mission.message && <span role="alert">{mission.message}</span>}
    </header> : <>
      <details className="segment-book-progress work-section">
        <summary><ChartNoAxesColumn size={17}/> Progresso do livro <strong>{data?percent+'%':'…'}</strong><ChevronDown size={16}/>
          <progress aria-label="Progresso do livro" value={percent} max={100}/></summary>
        <small>{stageLabels[stage]} do livro</small>
        {stage==='regions'&&metric('Função',items.filter(i=>i.regionType&&i.regionType!=='unclassified').length)}
        {metric('Correção',items.filter(i=>i.status==='confirmed'||i.status==='not_record').length)}
        {metric('Prontas para treino',items.filter(i=>(i.score??0)>=10).length)}
      </details>
      {layerSlot&&createPortal(
        <nav className="segmentation-layers work-controls" aria-label="Etapas da segmentação">{segmentationStages.map((s,i)=>{
          const done=data?.stages.find(a=>a.id===s)?.completed && !bookRows.some(row=>row.stage===s&&row.status==='pending')
          const waiting=!admin&&segmentationStages.slice(0,i).some(prev=>!data?.stages.find(a=>a.id===prev)?.completed)
          const Icon=done?CheckCircle2:layerIcons[s]
          const state=s===stage?'Atual':done?'Concluída':'Pendente'
          return <button key={s} className={'btn quiet small '+(s===stage?'is-selected':'')} type="button" disabled={locked||waiting||drawing}
            aria-current={s===stage?'step':undefined} title={stageLabels[s]+' · '+state} onClick={()=>onStageChange(s)}>
            <Icon size={14} aria-label={state}/>{stageLabels[s]}</button>
        })}</nav>,layerSlot)}
    </>}
    <div className="segment-selection work-section" style={{'--item-color':color} as React.CSSProperties}>
      <h3><Layers size={16}/>Organização</h3>
      <div className="segment-current" aria-live="polite">{number?<><span className="layer-swatch" style={{background:color}}/>{label} {number}{stage==='regions'&&functionCode?' · '+(regionTypeLabels[functionCode]??functionCode):''}</>:'Selecione um item'}</div>
      {stage==='regions'&&selected&&classification}
      {recordJudgment&&<button type="button" className="secondary-button" disabled={locked||!selected||drawing} onClick={()=>void decide('not_record')}><Ban size={15}/> Não é registro</button>}
    </div>
    <div className="segment-decisions work-section">
      <h3><CheckCircle2 size={16}/>Confirmação</h3>
      <div className="segmentation-tools" role="group" aria-label="Confirmar">
        <button className="primary-button" data-segmentation-confirm type="button" disabled={locked||!selected||drawing}
          title={recordJudgment?'É registro paroquial (Enter)':'Confirmar apenas este item (Enter)'} onClick={()=>void decide('confirmed')}><Check size={15}/> Única</button>
        <button data-tour="area" className={areaSelection?'primary-button':'secondary-button'} aria-pressed={!!areaSelection} type="button"
          disabled={locked||drawing||!localItems.length} title="Desenhar um retângulo e confirmar os itens dentro dele (A)" onClick={selectedRows.length?()=>openBulkConfirmation(true):onArea}><BoxSelect size={15}/> Área</button>
        <button className="secondary-button" type="button" disabled={locked||drawing||!localItems.length||!!mission}
          title="Confirmar todos os itens desta etapa na página" onClick={()=>openBulkConfirmation()}><CheckCheck size={15}/> Completa</button>
      </div>
      <div className="segmentation-navigation">
        <button className="btn quiet" type="button" disabled={locked||drawing||index<=0} onClick={()=>move(-1)}><ArrowLeft size={15}/>Anterior</button>
        <button className="btn quiet" type="button" disabled={locked||drawing||(!localItems[index+1]&&!hasDestination)} onClick={()=>move(1)}>Próximo<ArrowRight size={15}/></button>
      </div>
      {areaSelection && !bulk && <small role="status">{selectedRows.length?selectedRows.length+' na seleção':'Arraste para selecionar'} · Esc cancela</small>}
      {receipt && <div className="stage-actions" role="status"><span>{receipt.count} {receipt.count===1?'item confirmado':'itens confirmados'}</span>
        {receipt.id&&<button className="btn quiet small" disabled={locked||drawing||pendingChanges} type="button" onClick={()=>void undoBatch()}><Undo2 size={14}/> Desfazer</button>}</div>}
      {error&&!bulk&&<div role="alert" className="stage-notice is-error">{error} {!data&&<button type="button" className="btn quiet small" onClick={()=>void reload()}>Tentar novamente</button>}</div>}
      {busy&&<small role="status">Salvando…</small>}
      {!data&&!error&&<small role="status">Carregando…</small>}
      {allCorrect&&<strong className="record-members-required is-ok" role="status"><CheckCircle2 size={16}/> Página toda correta</strong>}
      {mission?<button className="primary-button" type="button" disabled={locked||!localItems.length||!pageResolved||pendingChanges||drawing||mission.advancing} onClick={mission.onAdvance}>Concluir passo <ArrowRight size={15}/></button>:<>
        {data&&pageResolved&&(!localItems.length?data.pages[currentPage]?.segmented:true)&&<>
          {priorComplete&&stageResolved&&!data.stages.find(s=>s.id===stage)?.completed?
            <button className="primary-button" type="button" disabled={locked||drawing} onClick={()=>void finish(true)}>{nextLayer?'Corrigir '+stageLabels[nextLayer].toLowerCase():'Concluir segmentação'} <ArrowRight size={15}/></button>
          :canAdvance&&allCorrect?
            <button className="primary-button" type="button" disabled={locked||drawing} onClick={()=>priorComplete?void finish(false,true):onStageChange(nextLayer!)}>Corrigir {stageLabels[nextLayer!].toLowerCase()} <ArrowRight size={15}/></button>
          :priorComplete&&!data.pages[currentPage]?.checked[stage]&&<button className="primary-button" type="button" disabled={locked||drawing} onClick={()=>void finish(false)}>Concluir página <ArrowRight size={15}/></button>}
        </>}
      </>}
      {editSlot&&createPortal(<div className="segment-edit work-controls" role="toolbar" aria-label="Editar marcações">
        <IconButton data-tour="vertices" label="Ajustar contorno" shortcut="E" disabled={locked||!selected} onClick={onEdit}><Spline size={18}/></IconButton>
        <IconButton data-tour="add" label={addLabels[stage]} shortcut="P" disabled={locked||!!mission} onClick={onAdd}><Plus size={18}/></IconButton>
        <IconButton label="Marcar dúvida" disabled={locked||!selected||drawing} onClick={()=>void decide('uncertain')}><CircleHelp size={18}/></IconButton>
        {stage!=='regions'&&!mission&&<IconButton label="Retângulo de palavra" shortcut="R" disabled={locked||drawing} onClick={onWordBox}><RectangleHorizontal size={18}/></IconButton>}
        <IconButton data-tour="delete" label="Excluir" shortcut="Delete" disabled={locked||(!selected&&!selectedRows.length)||!!mission&&stage==='regions'} onClick={()=>onDelete(selectedRows[0]?.id??selected!.id)}><Trash2 size={18}/></IconButton>
      </div>,editSlot)}
      {warnings.map(w=><small role="status" key={w}>{w}</small>)}
      {data&&data.pages[currentPage]?.segmented===false&&!localItems.length&&<div>
        {segmentMessage&&<small>{segmentMessage}</small>}
        {onSegmentPage&&<button className="secondary-button" type="button" disabled={segmentBusy||locked} onClick={onSegmentPage}><Scan size={15}/>{segmentBusy?'Segmentando…':'Segmentar página'}</button>}</div>}
      {children}
    </div>
    <div className="work-section"><h3><ListOrdered size={16}/>Itens da página · {localItems.length}</h3>
      <ul className="segmentation-list">{localItems.map(itemButton)}</ul>
    </div>
    <div data-slot="segmentation-rewards" hidden/>
  </section>
}
