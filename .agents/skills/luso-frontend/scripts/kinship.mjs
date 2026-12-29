import assert from 'node:assert/strict'
import { layoutFamilyMap, familyConnectionPaths, CARD_WIDTH, CARD_HEIGHT } from '../../../../app/frontend/src/utils/genealogyTreeLayout.ts'

// Filho de dois primos. Os dois ramos chegam ao mesmo casal de bisavós.
const branches = new Map()
for (const [id,...parents] of [['filho','ana','rui'],['ana','bia'],['rui','ivo'],['bia','eva','joao'],['ivo','eva','joao'],['eva'],['joao']]) {
  branches.set(id,{person:{id}, children:[], partners:[], parent_sets:parents.length ? [{
    id:'p',primary:true,parents:parents.map(p=>({person:{id:p},type:'parent',relationship_id:p+'-'+id}))
  }] : []})
}
for (const [a,b] of [['ana','rui'],['rui','ana']]) {
  branches.get(a).partners.push({person:{id:b},type:'marriage',relationship_id:'uniao'})
  branches.get(a).children.push({person:{id:'filho'},type:'child',relationship_id:a+'-filho'})
}
for (const root of ['filho','ana']) {
  const {nodes} = layoutFamilyMap({id:root},branches,(key,dir)=>dir==='ancestors' && !key.includes('/descendants/')||root==='ana'&&dir==='descendants',new Map())
  assert.equal(new Set(nodes.map(n=>n.key)).size,nodes.length)
  for (const id of branches.keys()) assert.equal(nodes.filter(n=>n.person.id===id).length,['eva','joao'].includes(id)?2:1,id)
  for (const [i,a] of nodes.entries()) for (const b of nodes.slice(i+1)) {
    assert(Math.abs(a.x-b.x)>=CARD_WIDTH || Math.abs(a.y-b.y)>=CARD_HEIGHT,a.key+' / '+b.key)
  }
  const paths = familyConnectionPaths(nodes,branches)
  assert(paths.length && paths.every(p=>! /NaN|Infinity/.test(p)))
  console.log(root,nodes.length,'cartões sem sobreposição,',paths.length,'traçados')
}
