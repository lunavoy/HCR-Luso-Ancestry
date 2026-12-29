import type { Point } from '../types/domain'
// Trace actual polygon segments; never replace a region with its bounding box.
export function continuationEdges(points:Point[],before:boolean,after:boolean) {
 const mids=points.map((p,i)=>(p.y+points[(i+1)%points.length].y)/2)
 const low=Math.min(...mids),high=Math.max(...mids)
 return points.map((p,i)=>({points:[p.x,p.y,points[(i+1)%points.length].x,points[(i+1)%points.length].y],dashed:(before&&mids[i]===low)||(after&&mids[i]===high)}))
}
