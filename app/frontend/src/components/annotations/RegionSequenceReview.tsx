import { RecordPreview } from './RecordPreview'
import { DialogBackdrop } from '../ui/DialogBackdrop'
import { useEffect, useState } from 'react'
import type { Annotation } from '../../types/domain'
import { saveRegionReview, type RegionSequence } from '../../services/regionSequence'
import { regionTypeLabels } from '../../utils/format'
export function RegionSequenceReview({sequence,selected,pageId,onSelect,onNavigate,onSave,reload,onPageDone,onStop,ready,areaIds}:{sequence?:RegionSequence;selected?:Annotation;pageId:string;onSelect:(id:string)=>void;onNavigate:(pageId:string,regionId?:string)=>void;onSave:()=>Promise<boolean>;reload:()=>Promise<RegionSequence|undefined>;onPageDone:()=>Promise<void>;onStop:()=>void;ready:boolean;areaIds:string[]}) {
 const area=sequence?.areas.find(a=>a.id===selected?.id)
 const [previous,setPrevious]=useState(''),[next,setNext]=useState(''),[previousId,setPreviousId]=useState(''),[nextId,setNextId]=useState('')
 const [continuationOpen,setContinuationOpen]=useState(false)
 const [picker,setPicker]=useState<'previous'|'next'>(),[pickerPage,setPickerPage]=useState(''),[pickerOffset,setPickerOffset]=useState(0)
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[paused,setPaused]=useState(false)
 useEffect(()=>{setPrevious(area?.previousStatus??'');setNext(area?.nextStatus??'');setPreviousId(area?.previous?.regionId??'');setNextId(area?.next?.regionId??'');setError('')},[area?.id,area?.previous?.regionId,area?.next?.regionId])
 useEffect(()=>{if(!paused&&!selected&&sequence?.next?.pageId===pageId&&areaIds.includes(sequence.next.id))onSelect(sequence.next.id)},[sequence,selected,pageId,onSelect,paused,areaIds])
 const candidates=sequence?.areas.filter(a=>a.id!==area?.id&&a.regionType===(selected?.type==='record'?'record':selected?.regionType)&&(!a.recordId||!selected?.recordId||a.recordId===selected.recordId))??[]
 async function save(confirm:boolean,stop=false,uncertain=false){
  if(!selected)return
  setBusy(true);setError('')
  try {
   if(!await onSave())return false
   const latest=await reload(),fresh=latest?.areas.find(a=>a.id===selected.id)
   if(!fresh)throw new Error('Atualize a sequência antes de confirmar.')
   if(confirm&&(!previous||!next))throw new Error('Indique onde a área começa e onde termina.')
   const result=await saveRegionReview(selected.id,{expected_signature:fresh.signature,previous_status:previous==='linked'&&!previousId?'pending':previous||'pending',next_status:next==='linked'&&!nextId?'pending':next||'pending',previous_id:previous==='linked'?previousId||null:null,next_id:next==='linked'?nextId||null:null,confirm,...(uncertain?{uncertain:true}:{})})
   await reload()
   if(stop){setPaused(true);onStop();return}
   if(confirm||uncertain){
    const pendingHere=result.areas.find(a=>a.firstPass&&!a.reviewed&&!a.uncertain&&a.pageId===pageId)
    if(pendingHere)onSelect(pendingHere.id)
    else if(uncertain||result.areas.some(a=>a.pageId===pageId&&a.firstPass&&a.uncertain)){
      if(result.next)onNavigate(result.next.pageId,result.next.id)
      else setPaused(true)
    } else await onPageDone()
   }
   return true
  }catch(e){setError(e instanceof Error?e.message:'Não foi possível confirmar.')}
  finally{setBusy(false)}
 }
 if(!sequence?.available)return <p role="status">A confirmação individual aguarda ativação pelo administrador (migração 043).</p>
 if(paused)return <div><p role="status">Progresso salvo. Revisão pausada.</p>{sequence.areas.some(a=>a.uncertain)&&<><p>As áreas incertas continuam pendentes, sem contar como validadas.</p><button className="secondary-button" type="button" onClick={()=>{const pending=sequence.areas.find(a=>a.uncertain);if(pending){setPaused(false);if(pending.pageId===pageId)onSelect(pending.id);else onNavigate(pending.pageId,pending.id)}}}>Rever áreas incertas</button></>}<button className="primary-button" type="button" onClick={()=>{setPaused(false);if(sequence.next){if(sequence.next.pageId===pageId)onSelect(sequence.next.id);else onNavigate(sequence.next.pageId,sequence.next.id)}}}>Retomar sequência</button></div>
 if(!area&&sequence.next?.pageId===pageId&&!areaIds.includes(sequence.next.id))return <div><p role="status">A sequência precisa ser atualizada para refletir as marcações desta página.</p><button className="secondary-button" type="button" disabled={busy||!ready} onClick={()=>void(async()=>{setBusy(true);try{await reload()}finally{setBusy(false)}})()}>Atualizar sequência</button></div>
 if(!area&&!sequence.next&&sequence.areas.some(a=>a.uncertain))return <div><p role="status">As demais áreas foram percorridas. As incertas ainda precisam de revisão.</p><button className="secondary-button" type="button" onClick={()=>{const pending=sequence.areas.find(a=>a.uncertain)!;if(pending.pageId===pageId)onSelect(pending.id);else onNavigate(pending.pageId,pending.id)}}>Rever áreas incertas</button></div>
 if(!area)return <button className="primary-button" type="button" disabled={!sequence.next} onClick={()=>{if(sequence.next){if(sequence.next.pageId===pageId)onSelect(sequence.next.id);else onNavigate(sequence.next.pageId,sequence.next.id)}}}>Ir à próxima área pendente</button>
 const active=sequence.next?.id===area.id||(!sequence.next&&Boolean(area.uncertain))
 const done=sequence.areas.filter(a=>a.firstPass&&a.reviewed).length,total=sequence.areas.filter(a=>a.firstPass).length
 const navigateTarget=async(id:string)=>{const target=sequence.areas.find(a=>a.id===id);if(target&&await save(false))onNavigate(target.pageId,id)}
 return <section className="region-sequence-review" aria-label="Confirmação individual da área">
 {picker&&<DialogBackdrop onDismiss={()=>setPicker(undefined)}><div className="dialog continuation-picker"><h2>Escolha a {picker==='next'?'próxima parte':'parte anterior'}</h2><label>Imagem<select aria-label="Imagem dos recortes" value={pickerPage} onChange={e=>{setPickerPage(e.target.value);setPickerOffset(0)}}><option value="">Todas as imagens compatíveis</option>{[...new Map(candidates.map(a=>[a.pageId,a.pageNumber])).entries()].map(([id,num])=><option key={id} value={id}>Imagem {num}</option>)}</select></label><div className="continuation-crop-grid">{candidates.filter(a=>!pickerPage||a.pageId===pickerPage).slice(pickerOffset,pickerOffset+6).map(a=><button className="secondary-button" type="button" key={a.id} onClick={()=>{if(picker==='next')setNextId(a.id);else setPreviousId(a.id);setPicker(undefined)}}><RecordPreview preview={{pageId:a.pageId,polygon:a.polygon}}/><span>Imagem {a.pageNumber} · área {(sequence.areas.filter(other=>other.pageId===a.pageId).findIndex(other=>other.id===a.id))+1}</span></button>)}</div><p>Escolha pela evidência do conteúdo, não apenas pela proximidade. Sem imagem disponível, os identificadores permanecem acessíveis.</p><div className="region-task-actions"><button className="btn quiet small" disabled={pickerOffset===0} type="button" onClick={()=>setPickerOffset(Math.max(0,pickerOffset-6))}>Recortes anteriores</button><button className="btn quiet small" disabled={candidates.filter(a=>!pickerPage||a.pageId===pickerPage).length<=pickerOffset+6} type="button" onClick={()=>setPickerOffset(pickerOffset+6)}>Mais recortes</button><button className="secondary-button" type="button" onClick={()=>setPicker(undefined)}>Cancelar</button></div></div></DialogBackdrop>}

 {continuationOpen&&<DialogBackdrop onDismiss={()=>setContinuationOpen(false)}><div className="dialog"><h2>Sinalizar continuação de área</h2><p>Escolha o sentido. Depois, selecione a área correspondente. Não precisa desenhar outro polígono sobre a parte já marcada.</p><div className="region-task-actions"><button className="secondary-button" type="button" onClick={()=>{setPrevious('start');setPreviousId('');setNext('linked');setContinuationOpen(false)}}>Começa aqui e continua em outra parte</button><button className="secondary-button" type="button" onClick={()=>{setPrevious('linked');setNext('end');setNextId('');setContinuationOpen(false)}}>Vem de outra parte e termina aqui</button><button className="secondary-button" type="button" onClick={()=>{setPrevious('linked');setNext('linked');setContinuationOpen(false)}}>Vem de outra parte e continua adiante</button><button className="btn quiet small" type="button" onClick={()=>setContinuationOpen(false)}>Cancelar</button></div></div></DialogBackdrop>}
 <button className="secondary-button" type="button" onClick={()=>setContinuationOpen(true)}>Sinalizar continuação de área</button>
 <p role="status">{done} de {total} áreas confirmadas no livro. {sequence.areas.filter(a=>a.uncertain).length} incertas.</p>
 {area.stale&&<p role="alert">Esta área mudou e precisa ser conferida novamente.</p>}
 <label>Esta área começa…<select aria-label="Início da área" value={previous} onChange={e=>{setPrevious(e.target.value);setPreviousId('')}}><option value="">Escolha</option><option value="start">Aqui</option><option value="linked">Em outra parte já identificada</option><option value="pending">Em outra parte ainda não identificada</option></select></label>
 {previous==='linked'&&<label>Parte anterior<select aria-label="Parte anterior" value={previousId} onChange={e=>setPreviousId(e.target.value)}><option value="">Escolha a parte</option>{candidates.map(a=><option key={a.id} value={a.id}>Imagem {a.pageNumber} · {regionTypeLabels[a.regionType??'']??a.regionType} · área {(sequence?.areas.filter(other=>other.pageId===a.pageId).findIndex(other=>other.id===a.id)??0)+1}</option>)}</select></label>}
 {previous==='linked'&&candidates.length>0&&<button className="btn quiet small" type="button" onClick={()=>{setPickerPage('');setPickerOffset(0);setPicker('previous')}}>Escolher parte anterior com recorte</button>}
 <label>Esta área termina…<select aria-label="Fim da área" value={next} onChange={e=>{setNext(e.target.value);setNextId('')}}><option value="">Escolha</option><option value="end">Aqui</option><option value="linked">Em outra parte já identificada</option><option value="pending">Em outra parte ainda não identificada</option></select></label>
 {next==='linked'&&<label>Próxima parte<select aria-label="Próxima parte" value={nextId} onChange={e=>setNextId(e.target.value)}><option value="">Escolha a parte</option>{candidates.map(a=><option key={a.id} value={a.id}>Imagem {a.pageNumber} · {regionTypeLabels[a.regionType??'']??a.regionType} · área {(sequence?.areas.filter(other=>other.pageId===a.pageId).findIndex(other=>other.id===a.id)??0)+1}</option>)}</select></label>}
 {next==='linked'&&candidates.length>0&&<button className="btn quiet small" type="button" onClick={()=>{setPickerPage('');setPickerOffset(0);setPicker('next')}}>Escolher próxima parte com recorte</button>}
 {(previous==='linked'||next==='linked')&&!candidates.length&&<p role="status">Nenhuma parte do mesmo tipo foi encontrada. Classifique a outra área no livro antes de vinculá-la, ou salve esta continuação como pendente.</p>}
 {(previous==='linked'&&!previousId||next==='linked'&&!nextId)&&<button className="btn quiet small" type="button" onClick={()=>{if(previous==='linked'&&!previousId)setPrevious('pending');if(next==='linked'&&!nextId)setNext('pending')}}>Ainda não encontrei a outra parte</button>}
 <div className="region-continuation-links">{previousId&&<button type="button" className="btn quiet small" onClick={()=>navigateTarget(previousId)}>← Ver parte anterior</button>}{nextId&&<button type="button" className="btn quiet small" onClick={()=>navigateTarget(nextId)}>Ver próxima parte →</button>}</div>
 {(previous==='pending'||next==='pending')&&<p>Continuação pendente de vínculo. Salve o progresso; essa área ainda não contará como concluída.</p>}
 {!active&&<p>Visualização desta área. Retome a próxima pendente para continuar a confirmação em ordem.</p>}
 {error&&<p className="form-error" role="alert">{error}</p>}
 <div className="region-task-actions"><button className="primary-button" type="button" disabled={!ready||busy||!active||(selected?.type==='record'?!selected.recordType||selected.recordType==='other':!selected?.regionType||['unclassified','other'].includes(selected.regionType))||!previous||!next||previous==='pending'||next==='pending'||(previous==='linked'&&!previousId)||(next==='linked'&&!nextId)} onClick={()=>void save(true)}>Confirmar área e avançar</button><button className="secondary-button" type="button" disabled={!ready||busy||!active} onClick={()=>void save(false,false,true)}>Marcar como incerto e continuar</button><button className="secondary-button" type="button" disabled={!ready||busy} onClick={()=>void save(false,true)}>Salvar progresso e parar</button></div>
 </section>
}
