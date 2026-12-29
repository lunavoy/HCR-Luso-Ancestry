import { requestApi } from './dataService'
import type { SegmentationGeometry, SegmentationItem, SegmentationPageState, SegmentationStage, SegmentationState, SegmentationStatus } from '../types/segmentation'
/** «videira»: na camada Áreas, só a área inteira do registro paroquial e as áreas sem função. */
export type SegmentationView = 'videira' | undefined
const viewQuery=(view:SegmentationView,first=true)=>view?`${first?'?':'&'}view=${view}`:''
export const loadSegmentation = (bookId:string,view?:SegmentationView):Promise<SegmentationState> => requestApi(`/segmentation/documents/${bookId}${viewQuery(view)}`)
export const loadPageSegmentation = (pageId:string,stage?:SegmentationStage,view?:SegmentationView):Promise<SegmentationPageState> => requestApi(`/segmentation/pages/${pageId}${stage?`?stage=${stage}`:''}${viewQuery(view,!stage)}`)
/** isRecord: na camada Áreas, quem decide afirma que a área é um registro paroquial. */
export const decideSegmentation = (pageId:string,id:string,stage:SegmentationStage,status:Exclude<SegmentationStatus,'pending'>,geometry:SegmentationGeometry,isRecord?:boolean):Promise<SegmentationItem> => requestApi(`/segmentation/pages/${pageId}/items/${id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({stage,status,geometry,...(isRecord?{is_record:true}:{})})})
export const confirmAllSegmentation = (pageId:string,stage:SegmentationStage,items:{id:string;geometry:SegmentationGeometry}[],view?:SegmentationView,selectionOnly=false):Promise<SegmentationPageState> => requestApi(`/segmentation/pages/${pageId}/confirm-all${viewQuery(view)}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({stage,items,selection_only:selectionOnly})})
export const completeSegmentation = (bookId:string,stage:SegmentationStage,pageId?:string,view?:SegmentationView):Promise<SegmentationState> => requestApi(`/segmentation/documents/${bookId}/complete${viewQuery(view)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({stage,page_id:pageId??null})})
export const completeSegmentationPage = (bookId:string,stage:SegmentationStage,pageId:string,view?:SegmentationView):Promise<SegmentationPageState> => requestApi(`/segmentation/documents/${bookId}/complete${viewQuery(view)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({stage,page_id:pageId,compact:true})})
export type WordAlignmentRequest = { queued: boolean; already_queued?: boolean; lines: number; skipped?: Record<string, number>; detail?: string }
export type WordAlignmentState = { status: 'idle' | 'running' | 'done' | 'failed'; detail?: string; error?: string; percent?: number | null; result?: { lines: number; aligned: number; words: number; letters_checked?: number; letters?: LetterCheck[] } }
/** Letra do texto corrigido que o leitor de letras leu diferente (só conferência). */
export type LetterCheck = { line_id: string; line: number; index: number; text: string; reader: string; confidence: number; context: string }
/** Pede ao PC com a IA para refazer palavras e sinais pelo texto corrigido da página. */
export const requestWordAlignment = (pageId: string): Promise<WordAlignmentRequest> => requestApi(`/pages/${pageId}/align-words`, { method: 'POST' })
export const wordAlignmentStatus = (pageId: string): Promise<WordAlignmentState> => requestApi(`/pages/${pageId}/align-words`)

export const undoSegmentationBatch = (pageId:string,stage:SegmentationStage,batch_id:string,view?:SegmentationView):Promise<SegmentationPageState> =>
  requestApi(`/segmentation/pages/${pageId}/undo-confirmation${viewQuery(view)}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({stage,batch_id})})
