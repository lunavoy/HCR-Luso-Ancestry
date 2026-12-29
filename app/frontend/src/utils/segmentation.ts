import type { Annotation, Point } from '../types/domain'
import type { SegmentationGeometry, SegmentationStage } from '../types/segmentation'
import { pointInPolygon, polygonBounds } from './geometry.ts'
export const segmentationStages:SegmentationStage[]=['regions','lines','words']
export const stageLabels={regions:'Áreas',lines:'Linhas',words:'Palavras'}
export const itemLabels={regions:'Área',lines:'Linha',words:'Palavra'}
export const addLabels={regions:'Adicionar área',lines:'Adicionar linha',words:'Adicionar palavra'}
export const statusLabels={pending:'Para revisar',confirmed:'Confirmado',uncertain:'Incerto',not_record:'Não é registro paroquial'}
export const stageInstructions={regions:'Delimite blocos de palavras que façam sentido em conjunto.',lines:'Confira se cada faixa cobre uma linha inteira, de ponta a ponta.',words:'Confira se cada palavra tem seu próprio contorno.'}
export const inSegmentationStage=(a:Annotation,stage:SegmentationStage)=>stage==='regions'?a.type==='region'||a.type==='record':a.type===(stage==='lines'?'line':'word')
/** Área inteira do registro paroquial (função «record») ou área ainda sem função. */
export const RECORD_AREA_TYPES=new Set(['','unclassified','record'])
export const isRecordArea=(a:Annotation)=>a.type==='record'||RECORD_AREA_TYPES.has(a.regionType??'')
/**
 * O que cada nível vê na camada: a Videira, nas Áreas, só a área inteira do
 * registro paroquial e as áreas sem função; sub-áreas e partes da página ficam
 * para o Cacho (o servidor aplica o mesmo filtro, `view=videira`).
 */
export const inPanelStage=(a:Annotation,stage:SegmentationStage,level?:string)=>inSegmentationStage(a,stage)&&(stage!=='regions'||level!=='videira'||isRecordArea(a))
export function segmentationGeometry(a:Annotation):SegmentationGeometry {
  const points=(value:Point[]=[])=>value.map(p=>[p.x,p.y])
  return {polygon:points(a.polygon),baseline:a.type==='line'?points(a.baseline):[],parent_id:a.parentId??null}
}
export const sameGeometry=(a:SegmentationGeometry,b:SegmentationGeometry)=>a.parent_id===b.parent_id&&(['polygon','baseline'] as const).every(key=>a[key].length===b[key].length&&a[key].every((p,i)=>p.every((n,j)=>Math.abs(n-b[key][i][j])<.000001)))
const onEdge=(p:Point,a:Point,b:Point)=>Math.abs((b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x))<.01&&p.x>=Math.min(a.x,b.x)-.01&&p.x<=Math.max(a.x,b.x)+.01&&p.y>=Math.min(a.y,b.y)-.01&&p.y<=Math.max(a.y,b.y)+.01
const inside=(p:Point,poly:Point[])=>pointInPolygon(p,poly)||poly.some((a,i)=>onEdge(p,a,poly[(i+1)%poly.length]))
const crosses=(a:Point,b:Point,c:Point,d:Point)=>{
  const cross=(p:Point,q:Point,r:Point)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x)
  return cross(a,b,c)*cross(a,b,d)<-.000001&&cross(c,d,a)*cross(c,d,b)<-.000001
}
export function contourInside(child:Point[],parent:Point[]) {
  return child.length>=3&&parent.length>=3&&child.every((p,i)=>{
    const next=child[(i+1)%child.length]
    return [0,.25,.5,.75,1].every(t=>inside({x:p.x+(next.x-p.x)*t,y:p.y+(next.y-p.y)*t},parent))&&!parent.some((a,j)=>crosses(p,next,a,parent[(j+1)%parent.length]))
  })
}
export function segmentationWarnings(a:Annotation,all:Annotation[],width:number,height:number):string[] {
  const warnings:string[]=[]
  if((a.type==='region'||a.type==='record')&&a.parentId){
    const parent=all.find(p=>p.id===a.parentId&&(p.type==='region'||p.type==='record'))
    if(!parent||!contourInside(a.polygon,parent.polygon))warnings.push('Esta parte precisa ficar dentro de uma área')
  }
  if(a.type==='line'&&a.polygon.length>=3){
    if(a.polygon.some(p=>p.x<0||p.y<0||p.x>width||p.y>height)||all.some(p=>p.type==='region'&&['margin','MarginZone'].includes(p.regionType??'')&&a.polygon.some(v=>inside(v,p.polygon))))warnings.push('Esta linha invade a margem. Confira o contorno.')
    const box=polygonBounds(a.polygon)
    if(all.some(other=>{
      if(other.id===a.id||other.type!=='line'||other.polygon.length<3)return false
      const b=polygonBounds(other.polygon),w=Math.max(0,Math.min(box.x+box.width,b.x+b.width)-Math.max(box.x,b.x)),h=Math.max(0,Math.min(box.y+box.height,b.y+b.height)-Math.max(box.y,b.y))
      return w*h>Math.min(box.width*box.height,b.width*b.height)*.2&&(a.polygon.some(p=>inside(p,other.polygon))||other.polygon.some(p=>inside(p,a.polygon))||a.polygon.some((p,i)=>other.polygon.some((q,j)=>crosses(p,a.polygon[(i+1)%a.polygon.length],q,other.polygon[(j+1)%other.polygon.length]))))
    }))warnings.push('Esta linha se sobrepõe a outra. Confira os contornos.')
  }
  return warnings
}
