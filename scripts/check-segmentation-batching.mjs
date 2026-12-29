import { continuationEdges } from '../app/frontend/src/utils/continuationGeometry.ts'
import { reconcileDeletion } from '../app/frontend/src/utils/annotationConflict.ts'
import { contourInside, segmentationWarnings } from '../app/frontend/src/utils/segmentation.ts'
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
assert.equal(contourInside([{x:0,y:0},{x:100,y:0},{x:100,y:50},{x:0,y:50}],rectangle),true)
assert.equal(contourInside([{x:-1,y:0},{x:100,y:0},{x:100,y:50},{x:-1,y:50}],rectangle),false)
assert.equal(segmentationWarnings({id:'child',type:'region',parentId:'missing',polygon:rectangle},[],100,50)[0],'Esta parte precisa ficar dentro de uma região')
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
let bookSequenceReads=0,documentRecordReads=0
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
const word1='dddddddd-dddd-dddd-dddd-dddddddddddd',word2='eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',line3='ffffffff-ffff-ffff-ffff-ffffffffffff'
annotations.push({id:lineId,page_id:pageId,type:'line',parent_id:regionId,polygon:[[80,140],[900,140],[900,200],[80,200]],baseline:[[80,185],[900,185]],reading_order:1,is_verified:false},{id:word1,page_id:pageId,type:'word',parent_id:lineId,polygon:[[80,145],[200,145],[200,195],[80,195]],reading_order:1,is_verified:false},{id:word2,page_id:pageId,type:'word',parent_id:lineId,polygon:[[220,145],[340,145],[340,195],[220,195]],reading_order:2,is_verified:false})
thirdRows.push({id:line3,page_id:page3,type:'line',parent_id:third,polygon:[[80,140],[900,140],[900,200],[80,200]],baseline:[[80,185],[900,185]],reading_order:1,is_verified:false})
const stageOf=a=>a.type==='line'?'lines':a.type==='word'?'words':'regions'
const shape=a=>({polygon:a.polygon,baseline:a.type==='line'?a.baseline??[]:[],parent_id:a.parent_id??null})
const descriptor=a=>({id:a.id,pageId:a.page_id,stage:stageOf(a),parentId:a.parent_id,readingOrder:a.reading_order,signature:JSON.stringify(shape(a)),geometry:shape(a),adjusted:Boolean(a.original_polygon&&JSON.stringify(a.original_polygon)!==JSON.stringify(a.polygon)),status:decisionsByItem.get(a.id)??'pending'})
const segState=()=>({pages:[{id:pageId,number:1,segmented:true,checked:Object.fromEntries(['regions','lines','words'].map(s=>[s,checkedPages.has(pageId+s)]))},{id:page3,number:3,segmented:true,checked:Object.fromEntries(['regions','lines','words'].map(s=>[s,checkedPages.has(page3+s)]))}],items:[...annotations,...thirdRows].map(descriptor),stages:['regions','lines','words'].map(id=>({id,total:[...annotations,...thirdRows].filter(a=>stageOf(a)===id).length,resolved:[...annotations,...thirdRows].filter(a=>stageOf(a)===id&&decisionsByItem.has(a.id)).length,completed:completeStages.has(id)}))})
const visits=new Map()
let completeStages=new Set(),checkedPages=new Set(),decisionsByItem=new Map(),decisionsPosted=[],failComplete=false,pageReads=0,completionCalls=0
const putStages=[]
let duringSave
let holdRead=false,releaseRead,readStarted
const browser=await chromium.launch({channel:'chrome',headless:true})
const errors=[]
let debugPage
try {
  const context=await browser.newContext({viewport:{width:1366,height:768},reducedMotion:'reduce'})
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
    else if(path===`/api/segmentation/documents/${bookId}`)data=segState()
    else if(path===`/api/segmentation/pages/${pageId}`||path===`/api/segmentation/pages/${page3}`){pageReads++;const pid=path.split('/').at(-1),state=segState(),stage=new URL(request.url()).searchParams.get('stage');data={page:state.pages.find(p=>p.id===pid),items:state.items.filter(a=>a.pageId===pid&&(!stage||a.stage===stage)),...(stage?{stage}:{})}}
    else if(path===`/api/segmentation/documents/${bookId}/complete`){completionCalls++;if(failComplete)return route.fulfill({status:503,json:{detail:'Falha simulada ao concluir a página'}});const body=request.postDataJSON();if(body.page_id)checkedPages.add(body.page_id+body.stage);else completeStages.add(body.stage);const state=segState();data=body.compact?{page:state.pages.find(p=>p.id===body.page_id),items:state.items.filter(a=>a.pageId===body.page_id&&a.stage===body.stage),stage:body.stage}:state}
    else if(path.startsWith('/api/segmentation/pages/')){const id=path.split('/').at(-1),body=request.postDataJSON();assert.ok(['confirmed','uncertain'].includes(body.status));decisionsPosted.push(body);decisionsByItem.set(id,body.status);data=descriptor([...annotations,...thirdRows].find(a=>a.id===id))}
    else if(path===`/api/region-reviews/documents/${bookId}`){bookSequenceReads++;data=sequence()}
    else if(path===`/api/documents/${bookId}/records`){documentRecordReads++;data=[]}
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
        assert.ok(['regions','lines','words'].includes(request.headers()['x-segmentation-stage']))
        putStages.push(request.headers()['x-segmentation-stage'])
        annotations=request.postDataJSON().map(a=>({...a,page_id:pageId,original_polygon:annotations.find(old=>old.id===a.id)?.original_polygon??annotations.find(old=>old.id===a.id)?.polygon??a.polygon}));revision++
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
  debugPage=page
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',dialog=>dialog.accept())

  await page.goto(origin+`/viewer/${pageId}?tab=flow`)
  const panel=page.getByRole('region',{name:'Segmentar',exact:true})
  const intro=page.getByRole('dialog')
  await intro.getByRole('button',{name:'Próximo',exact:true}).click()
  await intro.getByRole('button',{name:'Próximo',exact:true}).click()
  await intro.getByRole('button',{name:'Não mostrar novamente',exact:true}).click()
  await intro.getByRole('button',{name:'Começar',exact:true}).click()
  await page.waitForTimeout(100)
  assert.equal(bookSequenceReads,1,'initial continuity sequence loads once')
  assert.equal(documentRecordReads,0,'mapping must not fetch the hidden documentary record catalog')
  const confirm=()=>panel.getByRole('button',{name:/^Confirmar Enter$/}).click()
  const local=()=>page.evaluate(async ({pageId,storePath})=>{
    const {useAppStore}=await import(storePath)
    return useAppStore.getState().annotationsByPage[pageId]
  },{pageId,storePath})
  async function fit(){await page.getByText('Vista',{exact:true}).click();await page.getByRole('button',{name:'Ajustar à tela',exact:true}).click();await page.getByText('Vista',{exact:true}).click()}
  async function transform(){
    const b=await page.locator('.page-canvas').boundingBox(),s=Math.min((b.width-52)/1000,(b.height-52)/700)
    return {s,x:b.x+Math.max(24,(b.width-1000*s)/2),y:b.y+Math.max(24,(b.height-700*s)/2)}
  }
  async function erase(){await panel.getByRole('button',{name:'Excluir',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Sim, excluir',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'})}
  await fit()
  let t=await transform()
  await panel.getByRole('button',{name:'Ajustar contorno',exact:true}).click()
  const selected=()=>page.evaluate(async storePath=>{const {useAppStore}=await import(storePath);return useAppStore.getState().selectedAnnotationId},storePath)
  await page.mouse.click(t.x+500*t.s,t.y+410*t.s)
  assert.equal(await selected(),regionId,'clicking another region must not steal vertex-editing focus')
  await page.mouse.dblclick(t.x+500*t.s,t.y+410*t.s)
  assert.equal(await selected(),regionId,'double-clicking another region must not switch the editor')
  await page.mouse.click(t.x+500*t.s,t.y+410*t.s,{button:'right'})
  assert.equal(await page.locator('.canvas-context-menu').count(),0,'other regions cannot open their context menu while editing')
  await page.mouse.click(t.x+980*t.s,t.y+600*t.s)
  assert.equal(await selected(),regionId,'empty image space must not clear editing focus')
  // A later sibling overlaps the selected region's handles. It must stay
  // behind the editor and must not receive any of the following drags.
  await page.evaluate(async ({pageId,storePath,second})=>{
    const {useAppStore}=await import(storePath)
    useAppStore.getState().mutateAnnotations(pageId,rows=>rows.map(a=>a.id===second?{...a,polygon:[{x:40,y:80},{x:960,y:80},{x:960,y:250},{x:40,y:250}]}:a))
  },{pageId,storePath,second})
  for(const [from,to] of [[[60,100],[70,110]],[[940,100],[930,105]],[[940,230],[925,225]]]){
    await fit();t=await transform()
    await page.mouse.move(t.x+from[0]*t.s,t.y+from[1]*t.s);await page.mouse.down();await page.mouse.move(t.x+to[0]*t.s,t.y+to[1]*t.s,{steps:6});await page.mouse.up()
  }
  await page.waitForTimeout(700) // exceed the former autosave delay
  assert.equal(putCount,0,'moving several vertices must not send any geometry PUT')
  assert.equal(bookSequenceReads,1,'local vertex edits must not reload the book sequence')
  const edited=(await local()).find(a=>a.id===regionId)
  assert.equal(await selected(),regionId)
  assert.deepEqual((await local()).find(a=>a.id===second).polygon,[{x:40,y:80},{x:960,y:80},{x:960,y:250},{x:40,y:250}],'only the chosen region receives overlapping vertex drags')
  assert.equal(edited.polygon.filter((p,i)=>Math.abs(p.x-annotations.find(a=>a.id===regionId).polygon[i][0])>2).length,3)
  assert.notDeepEqual(edited.polygon.map(p=>[p.x,p.y]),annotations.find(a=>a.id===regionId).polygon)
  await panel.getByRole('button',{name:'Adicionar região',exact:true}).click()
  for(const [px,py] of [[200,130],[280,130],[280,190],[200,190]])await page.mouse.click(t.x+px*t.s,t.y+py*t.s)
  await page.keyboard.press('Enter')
  const added=(await local()).find(a=>a.type==='region'&&![regionId,second].includes(a.id))
  assert.ok(added)
  assert.equal(added.parentId,undefined,'drawing inside a selected region does not create a sub-region')
  assert.equal(added.recordId,undefined,'mapping does not assign documentary meaning')
  await panel.locator('.segmentation-list').getByRole('button',{name:/^Região 2/}).click()
  await erase()
  await page.waitForTimeout(500)
  assert.equal(putCount,0,'creation and exclusion also stay local until Confirmar')
  assert.equal(annotations.some(a=>a.id===second),true,'server copy is unchanged before confirmation')
  assert.equal((await local()).some(a=>a.id===second),false,'deleted contour immediately disappears locally')
  await panel.locator('.segmentation-list').getByRole('button',{name:/^Região 1/}).click()
  assert.equal(putCount,0,'navigation between local items must not save')
  await panel.getByRole('button',{name:'Ir para a próxima pendência',exact:true}).click()
  await panel.getByText('Região 2 de 2',{exact:true}).waitFor()
  await panel.getByRole('button',{name:'Ir para a próxima pendência',exact:true}).click()
  const leave=page.getByRole('dialog')
  await leave.getByRole('button',{name:'Cancelar',exact:true}).click()
  assert.ok(page.url().includes(pageId),'pending-item jump respects the unsaved-draft guard')
  assert.equal(putCount,0,'jumping to a pending item never silently saves')
  assert.notDeepEqual((await local()).find(a=>a.id===regionId).polygon.map(p=>[p.x,p.y]),annotations.find(a=>a.id===regionId).polygon)
  await panel.locator('.segmentation-list').getByRole('button',{name:/^Região 1/}).click()
  const readsBefore=pageReads
  // Multiple events in the same browser turn must enter only one operation.
  await panel.locator('[data-segmentation-confirm]').evaluate(button=>{button.click();button.click();button.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))})
  await panel.getByText('Região 2 de 2',{exact:true}).waitFor()
  assert.equal(pageReads-readsBefore,1,'one scoped refresh after changed geometry, not two save-state refreshes')
  assert.equal(putCount,1,'Confirmar sends the complete geometry batch exactly once')
  await page.waitForTimeout(100)
  assert.equal(bookSequenceReads,2,'adding/deleting regions refreshes continuity once after success')
  assert.equal(documentRecordReads,0,'a segmentation save must not refresh hidden documentary records')
  assert.equal(decisionsPosted.length,1)
  assert.equal(annotations.some(a=>a.id===second),false)
  assert.equal(annotations.some(a=>a.id===added.id),true)
  assert.ok(Math.abs(annotations.find(a=>a.id===regionId).polygon[0][0]-70)<=2)

  // A failed batch retains the draft and does not record a vote or advance.
  await fit();t=await transform()
  await panel.getByRole('button',{name:'Ajustar contorno',exact:true}).click()
  await page.mouse.move(t.x+200*t.s,t.y+130*t.s);await page.mouse.down();await page.mouse.move(t.x+190*t.s,t.y+125*t.s,{steps:5});await page.mouse.up()
  await page.waitForTimeout(500)
  assert.equal(putCount,1)
  failSave=true
  const sequenceReadsBeforeFailure=bookSequenceReads
  await confirm()
  await panel.locator('[role="alert"]').waitFor()
  assert.equal(putCount,2)
  assert.equal(bookSequenceReads,sequenceReadsBeforeFailure,'failed geometry save must not refetch the book')
  assert.equal(decisionsPosted.length,1,'no vote after failed saving')
  assert.equal(page.url().includes(pageId),true)
  failSave=false
  await confirm()
  await panel.getByText('Confirmado',{exact:true}).waitFor()
  assert.ok(page.url().includes(pageId),'confirming the last region must keep the current image')
  assert.equal(putCount,3)
  assert.equal(decisionsPosted.length,2)
  await page.waitForTimeout(100)
  assert.equal(bookSequenceReads,sequenceReadsBeforeFailure,'a successful vertex-only save must not refetch the book sequence')

  // Delete the last regions: Confirmar must still work with no selected item.
  await page.goto(origin+`/viewer/${pageId}?tab=flow&segment=regions`)
  await panel.getByText('Região 1 de 2',{exact:true}).waitFor()
  await erase()
  await erase()
  assert.ok(page.url().includes(pageId),'deleting all regions must keep the current image')
  assert.equal((await local()).filter(a=>a.type==='region').length,0)
  assert.equal(putCount,3)
  assert.equal(await panel.getByRole('button',{name:/^Confirmar Enter$/}).isEnabled(),true,'empty selection must allow committing deletions')
  const beforeVotes=decisionsPosted.length
  await confirm()
  await panel.getByText('Nenhuma região nesta página. Adicione uma ou clique em Concluir página.',{exact:true}).waitFor()
  await page.waitForFunction(()=>document.querySelector('[data-segmentation-confirm]').disabled)
  assert.ok(page.url().includes(pageId),'committing the last deletion must not advance')
  assert.equal(putCount,4)
  assert.equal(annotations.filter(a=>a.type==='region').length,0)
  assert.equal(annotations.some(a=>a.id===lineId),true)
  assert.equal(decisionsPosted.length,beforeVotes,'do not fabricate a decision for an excluded item')
  failComplete=true
  await panel.getByRole('button',{name:'Concluir página',exact:true}).click()
  await panel.locator('[role="alert"]').waitFor()
  assert.ok(page.url().includes(pageId),'failed page completion never advances')
  assert.equal(checkedPages.has(pageId+'regions'),false)
  failComplete=false
  const callsBefore=completionCalls
  await panel.getByRole('button',{name:'Concluir página',exact:true}).evaluate(button=>{button.click();button.click()})
  await page.waitForURL('**/viewer/'+page3+'?*')
  assert.equal(completionCalls-callsBefore,1,'rapid repeated page clicks do not send duplicate completions')
  assert.equal(checkedPages.has(pageId+'regions'),true)
  assert.equal(putCount,4,'concluding an already saved page does not resend geometry')
  assert.deepEqual(errors,[])
  console.log('PASS batched edits; no inferred sub-region; failed saves retain draft; deleting all regions stays on image; only successful Concluir página advances')
}catch(error){console.log({url:debugPage?.url(),body:await debugPage?.locator('body').innerText(),putCount,errors});throw error}finally{await browser.close()}

