// Synthetic browser fixture only: no request reaches the remote database.
import { chromium } from '../.tmp/paleography-qa/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
const user={id:'55555555-5555-5555-5555-555555555555',email:'qa@example.invalid',app_metadata:{workspace_admin:true},user_metadata:{},aud:'authenticated'}
const exp=Math.floor(Date.now()/1000)+3600
const session={user,access_token:`e30.${Buffer.from(JSON.stringify({sub:user.id,exp})).toString('base64url')}.signature`,refresh_token:'test-refresh',token_type:'bearer',expires_at:exp,expires_in:3600}
const places=[{id:'district',name:'Vila Real',kind:'distrito_atual'},{id:'municipality',name:'Valpaços',kind:'concelho_atual',parent_id:'district'},{id:'parish',name:'Tinhela',kind:'freguesia_atual',parent_id:'municipality'}]
let hierarchyReads=0,writes=0,fail=false
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
 const context=await browser.newContext()
 await context.addInitScript(session=>{if(location.origin!=='null')localStorage.setItem('sb-contribution-test-auth-token',JSON.stringify(session))},session)
 await context.route('https://contribution-test.supabase.co/**',route=>route.fulfill({json:{user}}))
 await context.route('**/api/**',route=>{
  const request=route.request(),path=new URL(request.url()).pathname
  let data=[]
  if(path==='/api/auth/config')data={url:'https://contribution-test.supabase.co',publishableKey:'sb_publishable_test'}
  else if(path==='/api/workspace')data={collections:[],documents:[],pages:[]}
  else if(path==='/api/places/organization'){hierarchyReads++;data={places,relationships:[],name_variants:[]}}
  else if(path.startsWith('/api/places/name-variants')||path.startsWith('/api/places/relationships')){
   writes++
   if(fail)return route.fulfill({status:503,json:{detail:'Falha simulada'}})
   data=request.method()==='DELETE'?{deleted:true}:{...request.postDataJSON(),id:path.split('/').length>4?path.split('/').at(-1):'saved'}
  }
  return route.fulfill({json:data})
 })
 const page=await context.newPage(),errors=[]
 page.setDefaultTimeout(5000)
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',dialog=>dialog.accept())
 await page.goto('http://localhost:5173/organization')
 await page.getByLabel('2. Concelho').selectOption('municipality')
 await page.locator('.organization-option-list').getByRole('button',{name:'Tinhela',exact:true}).click()
 const entryReads=hierarchyReads // development StrictMode can replay mount effects
 const details=page.locator('.organization-details')
 await details.getByRole('button',{name:/Adicionar nome/}).click()
 await page.getByLabel('Forma do nome',{exact:true}).fill('Nome sintético')
 await page.getByRole('button',{name:'Guardar nome',exact:true}).click()
 await details.getByText('Nome sintético',{exact:true}).waitFor()
 await details.getByTitle('Editar nome').click()
 await page.getByLabel('Forma do nome',{exact:true}).fill('Nome atualizado')
 await page.getByRole('button',{name:'Guardar nome',exact:true}).click()
 await details.getByText('Nome atualizado',{exact:true}).waitFor()
 fail=true
 await details.getByTitle('Remover nome').click()
 await page.getByText('Falha simulada',{exact:true}).waitFor()
 assert.equal(await details.getByText('Nome atualizado',{exact:true}).count(),1,'failed delete preserves the item')
 fail=false
 await details.getByTitle('Remover nome').click()
 await details.getByText('Nome atualizado',{exact:true}).waitFor({state:'hidden'})
 await details.getByRole('button',{name:'Registrar relação',exact:true}).click()
 await page.getByLabel('Unidade vinculada').selectOption('municipality')
 await page.getByRole('button',{name:'Guardar relação',exact:true}).click()
 await details.getByTitle('Editar relação').waitFor()
 await details.getByTitle('Editar relação').click()
 await page.locator('.organization-relation-form').getByLabel('Notas',{exact:true}).fill('Fonte sintética')
 await page.getByRole('button',{name:'Guardar relação',exact:true}).click()
 await details.getByText('Fonte sintética',{exact:true}).waitFor()
 await details.getByTitle('Remover relação').click()
 await details.getByTitle('Remover relação').waitFor({state:'hidden'})
 assert.equal(hierarchyReads,entryReads,'CRUD never reloads the entire territorial catalog')
 assert.equal(writes,7,'one request per action including the failed delete')
 assert.deepEqual(errors,[])
 console.log('PASS names and links: create/edit/delete update only confirmed items; failure preserves data; no hierarchy reload after entry')
}finally{await browser.close()}
