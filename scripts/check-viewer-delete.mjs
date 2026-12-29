import { continuationEdges } from '../app/frontend/src/utils/continuationGeometry.ts'
import { reconcileDeletion } from '../app/frontend/src/utils/annotationConflict.ts'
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
const a={id:'a',polygon:rectangle},b={id:'b',polygon:rectangle},c={id:'c',polygon:rectangle}
const changed={...b,readingOrder:9},fingerprint=JSON.stringify
assert.deepEqual(reconcileDeletion([a,b],[a,b],[changed,c],['a'],fingerprint),[changed,c])
assert.deepEqual(reconcileDeletion([a,b],[a,changed],[a,b,c],['a'],fingerprint),[a,changed,c])
assert.throws(()=>reconcileDeletion([a,b],[a,b],[{...a,readingOrder:2},b],['a'],fingerprint),/também mudou/)
assert.throws(()=>reconcileDeletion([a,b],[a,changed],[a,{...b,readingOrder:3}],['a'],fingerprint),/também mudou/)
const origin='http://localhost:5173'
const viewerSource=await (await fetch(origin+'/src/pages/ViewerPage.tsx')).text()
const storePath=viewerSource.match(/from\s+["']([^"']*stores\/useAppStore[^"']*)["']/)[1]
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
const reviews=new Map(), links=new Map(); let failReview=false,activeUser=userId,revision=1,failSave=false,putCount=0,getCount=0,saveDelay=0,partialFailure=false,conflictNext=false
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
let duringSave
let holdRead=false,releaseRead,readStarted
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
      if(request.method()==='GET'&&holdRead){
        holdRead=false
        const snapshot=structuredClone(annotations),etag=`"${revision}"`
        await new Promise(resolve=>{releaseRead=resolve;readStarted()})
        return route.fulfill({json:snapshot,headers:{ETag:etag}})
      }
      if(request.method()==='PUT'){
        putCount++
        if(partialFailure){
          partialFailure=false
          annotations=[{...annotations.find(a=>a.id===second),reading_order:9},area('remote-addition',3,550)]
          revision++
          return route.fulfill({status:500,json:{detail:'Falha simulada após remoção parcial'}})
        }
        if(conflictNext){
          conflictNext=false
          annotations=annotations.map(a=>a.id===regionId?{...a,polygon:[[65,100],[945,100],[945,230],[65,230]]}:a)
          revision++
        }
        if(request.headers()['if-match']!==`"${revision}"`)return route.fulfill({status:412,json:{detail:'A página mudou no servidor desde sua leitura.'}})
        assert.equal(request.headers()['if-match'],`"${revision}"`)
        if(saveDelay)await new Promise(resolve=>setTimeout(resolve,saveDelay))
        if(duringSave){const callback=duringSave;duringSave=undefined;await callback()}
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




  await page.goto(origin+`/viewer/${pageId}?tab=annotations`)
  await page.locator('.annotation-panel').waitFor()
  await page.getByRole('button',{name:'Selecionar área para excluir',exact:true}).click()
  const box=await page.locator('.page-canvas').boundingBox()
  const scale=Math.min((box.width-52)/1000,(box.height-52)/700)
  const px=Math.max(24,(box.width-1000*scale)/2),py=Math.max(24,(box.height-700*scale)/2)
  const x=box.x+px+500*scale,y=box.y+py+165*scale
  await page.mouse.move(x-40,y-15);await page.mouse.down();await page.mouse.move(x+40,y+15,{steps:8});await page.mouse.up()
  await page.locator('.area-selection-bar').waitFor()
  const trash=page.getByRole('button',{name:'Excluir anotação',exact:true})
  const deletion=page.getByRole('dialog',{name:'Excluir esta marcação?',exact:true})
  const confirm=()=>deletion.getByRole('button',{name:'Sim, excluir',exact:true}).click()
  const saved=()=>page.locator('.save-state-saved').waitFor()
  assert.equal(await trash.isEnabled(),true,'trash must recognize rectangular selection even without selectedId')
  await trash.click()
  await deletion.waitFor()
  assert.equal(putCount,0,'opening confirmation must not save or delete')
  assert.equal(await page.locator('.tree-select').count(),2)
  await deletion.getByRole('button',{name:'Cancelar',exact:true}).click()

  assert.equal(annotations.length,2,'cancel preserves all regions')
  assert.equal(putCount,0)
  await trash.click()
  saveDelay=200
  await confirm()
  await deletion.getByRole('button',{name:'Excluindo…',exact:true}).waitFor()
  assert.equal(await page.locator('.tree-select').count(),2,'keep regions visible until server accepts deletion')
  await deletion.waitFor({state:'hidden'})
  await saved()
  saveDelay=0
  assert.equal(putCount,1,'confirmation saves automatically exactly once')
  assert.equal(annotations.some(a=>a.id===regionId),false)
  assert.equal(annotations.some(a=>a.id===second),true)
  await page.reload()
  await page.locator('.annotation-panel').waitFor()
  assert.equal(annotations.length,1)
  const canvas=await page.locator('.page-canvas').boundingBox()
  const s=Math.min((canvas.width-52)/1000,(canvas.height-52)/700)
  const bx=canvas.x+Math.max(24,(canvas.width-1000*s)/2)+500*s
  const by=canvas.y+Math.max(24,(canvas.height-700*s)/2)+425*s
  await page.getByRole('button',{name:'Selecionar',exact:true}).click()
  await page.mouse.click(bx,by)
  assert.equal(await trash.isEnabled(),true)
  await page.getByRole('button',{name:'Selecionar área para excluir',exact:true}).click()
  assert.equal(await trash.isEnabled(),false,'area mode must not delete an older clicked annotation')
  await page.getByRole('button',{name:'Selecionar',exact:true}).click()
  await trash.click()
  await deletion.waitFor()
  await page.keyboard.press('Escape')
  assert.equal(putCount,1,'Escape cancels without changing server')
  await page.keyboard.press('Delete')
  await deletion.waitFor()
  failSave=true
  await confirm()
  await deletion.getByRole('alert').waitFor()
  assert.equal(annotations.length,1,'failed deletion must leave persisted region intact')
  assert.equal(await page.locator('.tree-select').count(),1,'failed deletion must also leave local region intact')
  failSave=false
  await deletion.getByRole('button',{name:'Tentar excluir novamente',exact:true}).click()
  await deletion.waitFor({state:'hidden'})
  await saved()
  assert.equal(annotations.length,0,'retry saves deletion without manual Save')
  assert.equal(await trash.isEnabled(),false,'a removed selectedId must not keep trash enabled')
  await page.keyboard.press('Control+z')
  await page.locator('.tree-select').click()
  await trash.click()
  await confirm()
  await deletion.waitFor({state:'hidden'})
  await saved()
  assert.equal(annotations.length,0,'single clicked region can also be deleted and saved')
  await page.reload()
  await page.locator('.annotation-panel').waitFor()
  assert.equal(await page.locator('.tree-select').count(),0,'deleted regions stay deleted on reload')
  assert.equal(await page.locator('.save-state-dirty').count(),0,'no pending deletion after reload')

  // Reproduce production: a failed request changed the database, so retry
  // sees a stale ETag. Do not resurrect removed regions or overwrite others.
  annotations=[area(regionId,1,100),area(second,2,360)];revision++
  await page.reload()
  await page.locator('.tree-select').first().click()
  await trash.click()
  partialFailure=true
  await confirm()
  await deletion.getByRole('alert').waitFor()
  const beforeRetry=putCount
  await deletion.getByRole('button',{name:'Tentar excluir novamente',exact:true}).click()
  await deletion.waitFor({state:'hidden'})
  await saved()
  assert.equal(putCount,beforeRetry+1,'already completed deletion needs no replacement PUT after fresh GET')
  assert.equal(annotations.some(a=>a.id===regionId),false)
  assert.equal(annotations.find(a=>a.id===second).reading_order,9,'preserve server edits to another region')
  assert.equal(annotations.some(a=>a.id==='remote-addition'),true,'preserve regions added on server')
  assert.equal(await page.locator('.tree-select').count(),2)

  annotations=[area(regionId,1,100),area(second,2,360)];revision++
  await page.reload()
  await page.locator('.tree-select').first().click()
  await trash.click()
  conflictNext=true
  const beforeConflict=putCount
  await confirm()
  await deletion.getByRole('alert').filter({hasText:'também mudou no servidor'}).waitFor()
  assert.equal(putCount,beforeConflict+1,'do not overwrite or blindly retry a changed deletion target')
  assert.equal(annotations.find(a=>a.id===regionId).polygon[0][0],65)
  assert.equal(await page.locator('.tree-select').count(),2,'conflict preserves local annotations too')
  await deletion.getByRole('button',{name:'Cancelar',exact:true}).click()

  annotations=[area(regionId,1,100),area(second,2,360)];revision++
  await page.reload()
  await page.locator('.tree-select').first().click()
  duringSave=()=>page.evaluate(async ({pageId,second,storePath})=>{
    const {useAppStore}=await import(storePath)
    useAppStore.getState().updateAnnotation(pageId,second,{readingOrder:99})
  },{pageId,second,storePath})
  await trash.click()
  await confirm()
  await deletion.waitFor({state:'hidden'})
  assert.equal(annotations.some(a=>a.id===regionId),false,'server accepted deletion')
  assert.equal(await page.locator('.tree-select').count(),1,'confirmed deletion must disappear even if another annotation changed during PUT')
  const current=await page.evaluate(async ({pageId,storePath})=>{
    const {useAppStore}=await import(storePath)
    return useAppStore.getState().annotationsByPage[pageId]
  },{pageId,storePath})
  assert.equal(current.some(a=>a.id===regionId),false)
  assert.equal(current.find(a=>a.id===second).readingOrder,99,'preserve the concurrent edit')

  annotations=[area(regionId,1,100),area(second,2,360)];revision++
  await page.reload()
  await page.locator('.tree-select').first().click()
  holdRead=true
  const started=new Promise(resolve=>{readStarted=resolve})
  const delayedLoad=page.evaluate(async ({pageId,storePath})=>{
    const {useAppStore}=await import(storePath)
    await useAppStore.getState().loadAnnotations(pageId,{force:true})
  },{pageId,storePath})
  await started
  await trash.click()
  await confirm()
  await deletion.waitFor({state:'hidden'})
  await saved()
  releaseRead()
  await delayedLoad
  assert.equal(await page.locator('.tree-select').count(),1,'late GET must not resurrect a deleted polygon')
  await page.locator('.tree-select').click()
  const writesBefore=putCount
  await trash.click()
  await confirm()
  await deletion.waitFor({state:'hidden'})
  await saved()
  assert.equal(putCount,writesBefore+1,'late GET must not replace the new ETag with its older revision')

  assert.deepEqual(errors,[])
  console.log('PASS confirmation/autosave, 500→412 recovery, conflicts, concurrent edits, stale GET/ETag protection, undo and reload')
}finally{await browser.close()}
