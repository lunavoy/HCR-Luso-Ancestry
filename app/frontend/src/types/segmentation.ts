export type SegmentationStage = 'regions' | 'lines' | 'words'
/** not_record: a área não é um registro paroquial (só na camada Áreas). */
export type SegmentationStatus = 'pending' | 'confirmed' | 'uncertain' | 'not_record'
export interface SegmentationGeometry { polygon: number[][]; baseline: number[][]; parent_id: string | null }
export interface SegmentationItem {
  id: string; pageId: string; stage: SegmentationStage; parentId?: string
  readingOrder: number; signature: string; geometry: SegmentationGeometry
  /** Camada Áreas: função da área (record = área inteira do registro paroquial). */
  regionType?: string | null
  score?:number; status: SegmentationStatus; adjusted: boolean
}
export interface SegmentationState {
  items: SegmentationItem[]
  pages: {id:string;number:number;segmented:boolean;checked:Record<SegmentationStage,boolean>}[]
  stages: {id:SegmentationStage;total:number;resolved:number;completed:boolean}[]
}
export interface SegmentationPageState {
  batchId?:string|null; confirmedCount?:number
  items: SegmentationItem[]
  page: SegmentationState['pages'][number]
  stage?: SegmentationStage
}
