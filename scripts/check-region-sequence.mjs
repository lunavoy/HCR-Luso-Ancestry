import { continuationEdges } from '../app/frontend/src/utils/continuationGeometry.ts'
// Browser recovery tests use synthetic accounts and intercepted API responses.
// They never send edits to the remote database.
import { chromium } from '../.tmp/paleography-qa/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { nextStage, percent } from '../app/frontend/src/utils/contributionProgress.ts'

const rectangle=[{x:0,y:0},{x:100,y:0},{x:100,y:50},{x:0,y:50}]
assert.deepEqual(continuationEdges(rectangle,true,false).map(e=>e.dashed),[true,false,false,false])
assert.deepEqual(continuationEdges(rectangle,false,true).map(e=>e.dashed),[false,false,true,false])
assert.deepEqual(continuationEdges(rectangle,true,true).map(e=>e.dashed),[true,false,true,false])
assert.equal(continuationEdges(rectangle.slice(0,3),true,true).length,3)
const origin='http://localhost:5173'
const userId='55555555-5555-5555-5555-555555555555', otherId='66666666-6666-6666-6666-666666666666'
const pageId='11111111-1111-1111-1111-111111111111', bookId='77777777-7777-7777-7777-777777777777', lineId='22222222-2222-2222-2222-222222222222'
const image='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="700"><rect width="1000" height="700" fill="#f5ead0"/><text x="90" y="230" font-family="cursive" font-size="36">Aos vinte dias do mês de janeiro</text></svg>').toString('base64')
const row={id:pageId,document_id:bookId,digital_order:1,original_filename:'exemplo.svg',image_url:image,byte_location:'storage',width_px:1000,height_px:700,status:'annotated',workflow_status:'pending'}
const book={id:bookId,collection_id:'c',title:'Livro de teste da retomada',record_type:'batismo',start_year:1900,end_year:1900,page_ids:[pageId],archival_reference:'TESTE'}
const user=id=>({id,email:`${id}@example.invalid`,app_metadata:{},user_metadata:{},aud:'authenticated',created_at:new Date().toISOString()})
const token=id=>`e30.${Buffer.from(JSON.stringify({sub:id,exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')}.signature`
const session=id=>({access_token:token(id),refresh_token:'test-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:user(id)})
const regionId='88888888-8888-8888-8888-888888888888'
const recordId='99999999-9999-9999-9999-999999999999'
const page3='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',second='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',third='cccccccc-cccc-cccc-cccc-cccccccccccc'
const row3={...row,id:page3,digital_order:3,original_filename:'pagina3.svg'}
const reviews=new Map(), links=new Map(); let failReview=false,activeUser=userId,revision=1,failSave=false,putCount=0,getCount=0
const area=(id,order,y)=>({id,page_id:pageId,type:'region',polygon:[[60,y],[940,y],[940,y+130],[60,y+130]],reading_order:order,region_type:'MainZone',is_verified:false})
let annotations=[area(regionId,1,100),area(second,2,360)]
const thirdRows=[{...area(third,1,100),page_id:page3}]
let page1Done=false,page3Done=false
const guide=()=>({pages:[{pageId,segmented:true,regionsReviewed:page1Done,componentsReviewed:false,signature:'page1'},{pageId:page3,segmented:true,regionsReviewed:page3Done,componentsReviewed:false,signature:'page3'}],allRegionsReviewed:page1Done&&page3Done})
const sequence=()=>{
 const areas=[[regionId,pageId,1],[second,pageId,1],[third,page3,3]].map(([id,pid,num])=>{
  const saved=reviews.get(id),nextId=links.get(id),prevId=[...links].find(([,target])=>target===id)?.[0]
  const target=targetId=>({regionId:targetId,pageId:targetId===third?page3:pageId,pageNumber:targetId===third?3:1})
  return {id,pageId:pid,pageNumber:num,regionType:'MainZone',firstPass:true,signature:id,polygon:(id===third?thirdRows:annotations).find(a=>a.id===id)?.polygon,uncertain:Boolean(saved?.uncertain),reviewed:Boolean(saved?.confirm),previousStatus:prevId?'linked':saved?.previous_status,nextStatus:nextId?'linked':saved?.next_status,previous:prevId?target(prevId):null,next:nextId?target(nextId):null,stale:false}
 });return {available:true,areas,next:areas.find(a=>!a.reviewed&&!a.uncertain)??null}
}
const visits=new Map()
const browser=await chromium.launch({channel:'chrome',headless:true})
const errors=[]
try {
  const context=await browser.newContext({viewport:{width:1500,height:1050},reducedMotion:'reduce'})
  await context.addInitScript(({session})=>{
    if(location.origin==='null')return
    if(!localStorage.getItem('sb-contribution-test-auth-token'))localStorage.setItem('sb-contribution-test-auth-token',JSON.stringify(session))
    localStorage.setItem('luso-theme','light')
  },{session:session(userId)})
  await context.route('https://contribution-test.supabase.co/**',route=>route.fulfill({json:{user:user(activeUser)}}))
  await context.route('**/api/**',async route=>{
    const request=route.request(), path=new URL(request.url()).pathname
    let data=[]
    if(path==='/api/auth/config')data={url:'https://contribution-test.supabase.co',publishableKey:'sb_publishable_test'}
    else if(path==='/api/workspace')data={collections:[],documents:[{...book,page_ids:[pageId,page3]}],pages:[row,row3]}
    else if(path===`/api/region-reviews/documents/${bookId}`)data=sequence()
    else if(path.startsWith('/api/region-reviews/areas/')){
      const id=path.split('/').at(-1),body=request.postDataJSON()
      if(failReview)return route.fulfill({status:503,json:{detail:'Falha simulada na confirmação'}})
      if(body.confirm)assert.equal(sequence().next.id,id)
      reviews.set(id,body)
      if(body.previous_id)links.set(body.previous_id,id)
      if(body.next_id)links.set(id,body.next_id)
      data=sequence()
    }
    else if(path===`/api/region-workflow/documents/${bookId}`)data=guide()
    else if(path===`/api/region-workflow/pages/${pageId}`){page1Done=true;data=guide()}
    else if(path===`/api/region-workflow/pages/${page3}`){page3Done=true;data=guide()}
    else if(path==='/api/contributions')data={stats:{confirmedLines:activeUser===userId?52:0,awaitingSecondReading:2,doubtsMarked:3,pagesContributed:1,geometriesAdjusted:2,wordsWorked:8},pages:[{pageId,linesTotal:10,linesConfirmed:3,recordsTotal:2,recordsValidated:1}],visits:[...visits.values()].filter(v=>v.owner===activeUser),historyAvailable:true}
    else if(path==='/api/contributions/visits'){
      const body=request.postDataJSON()
      visits.set(`${activeUser}:${body.pageId}`,{...body,owner:activeUser});data=body
    }
    else if(path===`/api/pages/${pageId}/annotations`){
      if(request.method()==='GET')getCount++
      if(request.method()==='PUT'){
        putCount++
        assert.equal(request.headers()['if-match'],`"${revision}"`)
        if(failSave)return route.fulfill({status:503,json:{detail:'Falha de rede simulada'}})
        annotations=request.postDataJSON().map(a=>({...a,page_id:pageId}));revision++
      }
      return route.fulfill({json:annotations,headers:{ETag:`"${revision}"`}})
    }
    else if(path===`/api/pages/${page3}/annotations`)return route.fulfill({json:thirdRows,headers:{ETag:'\"third\"'}})
    else if(path===`/api/pages/${page3}`)data=row3
    else if(path===`/api/pages/${pageId}`)data=row
    else if(path===`/api/documents/${bookId}/pages`)data=[row,row3]
    else if(path.endsWith('review-segment-status')||path.endsWith('segment-status'))data={status:'idle',updated_at:null}
    else if(path.endsWith('/workflow'))data={[pageId]:'transcribe'}
    else if(path.endsWith('missing-required'))data={missing:[]}
    return route.fulfill({json:data})
  })
  const page=await context.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',dialog=>dialog.accept())



  await page.goto(origin+`/viewer/${pageId}`)
  await page.getByRole('button',{name:'Pular introdução',exact:true}).click()
  const confirm=page.getByRole('button',{name:'Confirmar área e avançar',exact:true})
  await page.getByLabel('Início da área',{exact:true}).waitFor()
  assert.equal(await confirm.isDisabled(),true)
  await page.getByLabel('Início da área',{exact:true}).selectOption('start')
  await page.getByLabel('Fim da área',{exact:true}).selectOption('end')
  await confirm.click()
  await page.waitForFunction(()=>document.querySelector('.region-task-list button.is-selected small')?.textContent.includes('Área 2'))
  assert.equal(reviews.get(regionId).confirm,true)
  await page.getByLabel('Início da área',{exact:true}).selectOption('start')
  await page.getByLabel('Fim da área',{exact:true}).selectOption('pending')
  assert.equal(await confirm.isDisabled(),true)
  await page.getByRole('button',{name:'Salvar progresso e parar',exact:true}).click()
  await page.getByText('Progresso salvo. Revisão pausada.',{exact:true}).waitFor()
  assert.equal(reviews.get(second).confirm,false)
  await mkdir('.tmp/design-system-qa',{recursive:true})
  await page.screenshot({path:'.tmp/design-system-qa/continuation-pending.png',fullPage:true})
  await page.getByRole('button',{name:'Retomar sequência',exact:true}).click()
  await page.getByLabel('Fim da área',{exact:true}).selectOption('linked')
  await page.getByRole('button',{name:'Escolher próxima parte com recorte',exact:true}).click()
  await page.getByRole('dialog').getByLabel('Imagem dos recortes',{exact:true}).selectOption(page3)
  await page.getByRole('dialog').locator('.record-preview').waitFor()
  await page.getByRole('dialog').getByRole('button',{name:'Imagem 3 · área 1',exact:true}).click()
  await confirm.click()
  await page.waitForURL(`**/viewer/${page3}?tab=flow`)
  await page.getByLabel('Fim da área',{exact:true}).waitFor()
  assert.equal(await page.getByLabel('Início da área',{exact:true}).inputValue(),'linked')
  await page.getByRole('button',{name:'← Vem da imagem 1',exact:true}).waitFor()
  await page.screenshot({path:'.tmp/design-system-qa/continuation-linked.png',fullPage:true})
  await page.getByLabel('Fim da área',{exact:true}).selectOption('end')
  failReview=true
  await confirm.click()
  await page.getByText('Falha simulada na confirmação',{exact:true}).waitFor()
  assert.equal(reviews.has(third),false)
  failReview=false
  await confirm.click()
  await page.getByRole('heading',{name:'Identificar componentes',exact:true}).waitFor()
  assert.equal(reviews.get(third).confirm,true)
  assert.deepEqual(errors,[])
  console.log('PASS sequential area confirmation, explicit start/end, automatic region/page advance, pending draft pause/resume, linked labels and save failure retention')
}finally{await browser.close()}
