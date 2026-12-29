import { requestApi } from './dataService'
export interface ContinuationTarget {regionId:string;pageId:string;pageNumber:number}
export interface RegionReviewArea {id:string;pageId:string;pageNumber:number;regionType?:string;recordId?:string;firstPass:boolean;uncertain?:boolean;polygon?:unknown;reviewed:boolean;signature:string;previousStatus?:'start'|'linked'|'pending';nextStatus?:'end'|'linked'|'pending';previous:ContinuationTarget|null;next:ContinuationTarget|null;previousDeclared?:boolean;stale:boolean}
export interface RegionSequence {available:boolean;areas:RegionReviewArea[];next:RegionReviewArea|null}
export type ContinuationSide = 'previous' | 'next'
export interface ContinuationEdit { area: RegionReviewArea; side: ContinuationSide; target: RegionReviewArea | null }
export const continuationTarget = (area: RegionReviewArea): ContinuationTarget => ({
  regionId: area.id, pageId: area.pageId, pageNumber: area.pageNumber,
})
export const getRegionSequence=(id:string):Promise<RegionSequence>=>requestApi(`/region-reviews/documents/${id}`)
export const saveRegionReview=(id:string,payload:unknown):Promise<RegionSequence>=>requestApi(`/region-reviews/areas/${id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
