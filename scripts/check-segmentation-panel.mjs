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
let completeStages=new Set(),checkedPages=new Set(),decisionsByItem=new Map(),decisionsPosted=[]
let bulkRequests=[],failBulk=false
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
    else if(path===`/api/segmentation/pages/${pageId}`||path===`/api/segmentation/pages/${page3}`){const pid=path.split('/').at(-1),state=segState(),stage=new URL(request.url()).searchParams.get('stage');data={page:state.pages.find(p=>p.id===pid),items:state.items.filter(a=>a.pageId===pid&&(!stage||a.stage===stage)),...(stage?{stage}:{})}}
    else if(path===`/api/segmentation/documents/${bookId}/complete`){const body=request.postDataJSON();if(body.page_id)checkedPages.add(body.page_id+body.stage);else completeStages.add(body.stage);const state=segState();data=body.compact?{page:state.pages.find(p=>p.id===body.page_id),items:state.items.filter(a=>a.pageId===body.page_id&&a.stage===body.stage),stage:body.stage}:state}
    else if(path.endsWith('/confirm-all')){
      const pid=path.split('/').at(-2),body=request.postDataJSON(),visible=[...annotations,...thirdRows].filter(a=>a.page_id===pid&&stageOf(a)===body.stage)
      bulkRequests.push(body)
      assert.deepEqual(body.items.map(a=>a.id).sort(),visible.map(a=>a.id).sort())
      for(const item of body.items)assert.deepEqual(item.geometry,shape(visible.find(a=>a.id===item.id)))
      if(failBulk)return route.fulfill({status:503,json:{detail:'Falha simulada na confirmação em massa'}})
      body.items.forEach(item=>decisionsByItem.set(item.id,'confirmed'))
      const state=segState();data={page:state.pages.find(p=>p.id===pid),items:state.items.filter(a=>a.pageId===pid&&a.stage===body.stage),stage:body.stage}
    }
    else if(path.startsWith('/api/segmentation/pages/')){const id=path.split('/').at(-1),body=request.postDataJSON();assert.ok(['confirmed','uncertain'].includes(body.status));decisionsPosted.push(body);decisionsByItem.set(id,body.status);data=descriptor([...annotations,...thirdRows].find(a=>a.id===id))}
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
  async function learn(title){
    await intro.getByRole('heading',{name:title,exact:true}).waitFor()
    if(title==='Bem-vindo à etapa Regiões'){
      assert.match(await intro.innerText(),/bloco de palavras que fazem sentido em conjunto/)
      assert.match(await intro.innerText(),/sem dividir em sub-regiões/)
    }
    await intro.getByRole('button',{name:'Próximo',exact:true}).click()
    await intro.getByRole('button',{name:'Voltar',exact:true}).click()
    await intro.getByRole('button',{name:'Próximo',exact:true}).click()
    await intro.getByRole('button',{name:'Próximo',exact:true}).click()
    if(title==='Bem-vindo à etapa Regiões')assert.match(await intro.innerText(),/Não deixe palavras soltas sem uma região/)
    await intro.getByRole('button',{name:'Não mostrar novamente',exact:true}).click()
    await intro.getByRole('button',{name:'Começar',exact:true}).click()
  }
  async function actionsVisible(){
    for(const name of [/^Confirmar Enter$/,/^Ajustar contorno$/,/^Adicionar /,/^Excluir$/,/^Não tenho certeza$/]){
      const box=await panel.locator('.segmentation-actions').getByRole('button',{name}).boundingBox()
      assert.ok(box&&box.y>=0&&box.y+box.height<=page.viewportSize().height,`action ${name} must remain visible`)
    }
    for(const name of ['Confirmar todas da imagem','Concluir página','Concluir etapa']){
      const box=await panel.getByRole('button',{name,exact:true}).boundingBox()
      assert.ok(box&&box.y>=0&&box.y+box.height<=page.viewportSize().height,`action ${name} must remain visible`)
    }
  }
  await learn('Bem-vindo à etapa Regiões')
  await actionsVisible()
  assert.equal(await page.getByLabel('Tipo desta área').count(),0)
  assert.equal(await page.getByText('Nome da pessoa',{exact:true}).count(),0)
  assert.equal(await panel.getByRole('button',{name:'Concluir etapa',exact:true}).isDisabled(),true)
  const pending=()=>panel.getByRole('button',{name:'Ir para a próxima pendência',exact:true})
  // Skip two pending items without deciding them, then recover them directly
  // from the last image. Navigation must never record a vote or geometry PUT.
  await pending().click()
  await panel.getByText('Região 2 de 2',{exact:true}).waitFor()
  await pending().click()
  await page.waitForURL('**/viewer/'+page3+'?*')
  assert.ok(page.url().includes('annotation='+third))
  await panel.getByText('Região 1 de 1',{exact:true}).waitFor()
  assert.equal(decisionsPosted.length,0)
  assert.equal(putStages.length,0)
  await panel.getByRole('button',{name:/^Confirmar Enter$/}).click()
  await panel.getByText('Confirmado',{exact:true}).waitFor()
  assert.ok(page.url().includes(page3),'Confirmar still does not change the image')
  await panel.getByText('2 itens para revisar · Página 1 · Região 1',{exact:true}).waitFor()
  await pending().click()
  await page.waitForURL('**/viewer/'+pageId+'?*')
  assert.ok(page.url().includes('annotation='+regionId),'jump selects the actual pending annotation')
  await panel.getByText('Região 1 de 2',{exact:true}).waitFor()
  await panel.getByRole('button',{name:/^Confirmar Enter$/}).click()
  await panel.getByText('Região 2 de 2',{exact:true}).waitFor()
  await panel.getByRole('button',{name:'Não tenho certeza',exact:true}).click()
  await panel.getByText('Incerto',{exact:true}).waitFor()
  assert.ok(page.url().includes(pageId),'the last decision stays on the current image')
  assert.equal(await panel.getByRole('button',{name:/^Próximo/}).isDisabled(),true)
  await page.locator('body').press('ArrowRight')
  assert.ok(page.url().includes(pageId),'item shortcuts never cross the page boundary')
  await panel.getByRole('button',{name:'Concluir página',exact:true}).click()
  await page.waitForURL('**/viewer/'+page3+'?*')
  await panel.getByText('Região 1 de 1',{exact:true}).waitFor({timeout:6000})
  await panel.getByText('Confirmado',{exact:true}).waitFor({timeout:6000}).catch(async error=>{console.log({url:page.url(),decisionsPosted,panel:await panel.innerText(),errors});throw error})
  assert.equal(await pending().count(),0,'confirmed and uncertain items are not offered as pending')
  await panel.getByRole('button',{name:'Ir para página não concluída',exact:true}).waitFor({state:'hidden'})
  assert.equal(await panel.getByRole('button',{name:'Concluir etapa',exact:true}).isDisabled(),true,'each page must be explicitly concluded')
  await panel.getByRole('button',{name:'Concluir página',exact:true}).click()
  await panel.getByRole('button',{name:'Concluir etapa',exact:true}).click()
  await learn('Bem-vindo à etapa Linhas')
  await panel.getByText('Linha 1 de 1',{exact:true}).waitFor()
  await actionsVisible()
  assert.equal(await panel.locator('details').getAttribute('open'),null,'line list starts collapsed')
  await panel.getByRole('button',{name:/^Confirmar Enter$/}).click()
  await panel.getByText('Confirmado',{exact:true}).waitFor()
  assert.ok(page.url().includes(pageId))
  await panel.getByRole('button',{name:'Concluir página',exact:true}).click()
  await page.waitForURL('**/viewer/'+page3+'?*')
  await panel.getByRole('button',{name:'Não tenho certeza',exact:true}).click()
  await panel.getByText('Incerto',{exact:true}).waitFor()
  await panel.getByRole('button',{name:'Concluir página',exact:true}).click()
  await panel.getByRole('button',{name:'Concluir etapa',exact:true}).click()
  await learn('Bem-vindo à etapa Palavras')
  await panel.getByText('Palavra 1 de 2',{exact:true}).waitFor()
  await page.setViewportSize({width:1280,height:720})
  await actionsVisible()
  await mkdir('.tmp/segmentation-qa',{recursive:true})
  await page.screenshot({path:'.tmp/segmentation-qa/words.png'})
  await page.locator('body').press('ArrowRight')
  await panel.getByText('Palavra 2 de 2',{exact:true}).waitFor()
  await page.locator('body').press('ArrowLeft')
  await panel.getByText('Palavra 1 de 2',{exact:true}).waitFor()
  await page.waitForFunction(()=>{const b=document.querySelector('[data-segmentation-confirm]');return b&&!b.disabled})
  await page.locator('body').press('Enter')
  await panel.getByText('Palavra 2 de 2',{exact:true}).waitFor()
  await page.waitForFunction(()=>{const b=document.querySelector('[data-segmentation-confirm]');return b&&!b.disabled})
  await page.locator('body').press('Enter')
  await panel.getByText('Confirmado',{exact:true}).waitFor({timeout:6000}).catch(async error=>{console.log({url:page.url(),decisionsPosted,panel:await panel.innerText(),errors});throw error})
  assert.equal(await panel.getByRole('button',{name:'Concluir etapa',exact:true}).isDisabled(),true,'empty page must be checked')
  await panel.getByRole('button',{name:'Concluir página',exact:true}).click()
  await page.waitForURL('**/viewer/'+page3+'?*')
  await panel.getByText('Nenhuma palavra nesta página. Adicione uma ou clique em Concluir página.',{exact:true}).waitFor()
  await panel.getByRole('button',{name:'Concluir página',exact:true}).click()
  await panel.getByRole('button',{name:'Concluir etapa',exact:true}).click()
  await panel.getByRole('heading',{name:'Segmentação concluída',exact:true}).waitFor()
  assert.equal(decisionsPosted.length,7)
  assert.equal(putStages.length,0,'unchanged contours do not need a geometry save')
  assert.equal(annotations.some(a=>a.is_verified),false,'geometry review must never verify transcription')
  await panel.getByRole('button',{name:'Rever contornos',exact:true}).click()
  assert.equal(await panel.getByRole('button',{name:'Confirmar todas da imagem',exact:true}).isDisabled(),true,'empty layers cannot be bulk confirmed')
  decisionsByItem.set(word2,'uncertain')
  await page.goto(origin+`/viewer/${pageId}?tab=flow&segment=words`)
  await panel.getByRole('button',{name:'Rever contornos',exact:true}).click()
  await panel.getByText('Palavra 1 de 2',{exact:true}).waitFor()
  await page.evaluate(async ({pageId,word1,storePath})=>{
    const {useAppStore}=await import(storePath)
    useAppStore.getState().mutateAnnotations(pageId,rows=>rows.map(a=>a.id===word1?{...a,polygon:a.polygon.map((p,i)=>i===0?{x:p.x+2,y:p.y}:p)}:a))
  },{pageId,word1,storePath})
  const all=()=>panel.getByRole('button',{name:'Confirmar todas da imagem',exact:true})
  const modal=()=>page.getByRole('dialog',{name:'Confirmar todas da imagem?',exact:true})
  await all().click()
  assert.match(await modal().innerText(),/confirmando 2 palavras desta imagem/)
  assert.match(await modal().innerText(),/marcações Incerto/)
  await page.screenshot({path:'.tmp/segmentation-qa/bulk-confirmation.png'})
  await modal().getByRole('button',{name:'Voltar à imagem',exact:true}).click()
  assert.equal(putCount,0,'cancelling bulk confirmation never saves the draft')
  assert.equal(bulkRequests.length,0)
  failSave=true
  await all().click()
  await modal().getByRole('button',{name:'Sim, conferi tudo',exact:true}).click()
  await modal().getByRole('alert').waitFor()
  assert.equal(bulkRequests.length,0,'failed geometry save must not confirm any item')
  failSave=false;failBulk=true
  await modal().getByRole('button',{name:'Sim, conferi tudo',exact:true}).evaluate(button=>{button.click();button.click()})
  await modal().getByText('Falha simulada na confirmação em massa',{exact:true}).waitFor()
  assert.equal(bulkRequests.length,1,'rapid repeated clicks send one batch')
  assert.equal(putStages.length,1,'all pending geometry uses one successful PUT')
  failBulk=false
  await modal().getByRole('button',{name:'Sim, conferi tudo',exact:true}).click()
  await modal().waitFor({state:'hidden'})
  assert.equal(bulkRequests.length,2)
  assert.equal(putStages.length,1,'retrying decisions does not resend saved geometry')
  assert.equal(decisionsByItem.get(word2),'confirmed')
  assert.ok(page.url().includes(pageId),'bulk confirmation does not change the image')
  for(const label of ['Linhas','Regiões']){
    await panel.getByRole('navigation',{name:'Etapas da segmentação'}).getByRole('button',{name:new RegExp(label)}).click()
    await panel.getByRole('heading',{name:label,exact:true}).waitFor()
    if(label==='Linhas'){
      const writesBefore=putStages.length
      const newLines=[]
      for(const surface of [panel,page.locator('.viewer-toolbar')]){
        await page.getByText('Vista',{exact:true}).click()
        await page.getByRole('button',{name:'Ajustar à tela',exact:true}).click()
        await page.getByText('Vista',{exact:true}).click()
        const box=await page.locator('.page-canvas').boundingBox(),scale=Math.min((box.width-52)/1000,(box.height-52)/700)
        const x=box.x+Math.max(24,(box.width-1000*scale)/2),y=box.y+Math.max(24,(box.height-700*scale)/2)
        const before=await page.evaluate(async ({pageId,storePath})=>{const {useAppStore}=await import(storePath);return useAppStore.getState().annotationsByPage[pageId].filter(a=>a.type==='line').map(a=>a.id)},{pageId,storePath})
        await surface.getByRole('button',{name:'Adicionar linha',exact:true}).click()
        await page.getByText('Clique no início e no fim da base do texto. O contorno é criado automaticamente.',{exact:true}).waitFor()
        await page.mouse.click(x+100*scale,y+205*scale)
        await page.getByText('Agora clique no fim da base do texto.',{exact:true}).waitFor()
        assert.equal(await all().isDisabled(),true,'half-drawn baselines cannot be bulk confirmed')
        await page.mouse.click(x+800*scale,y+215*scale)
        const added=await page.evaluate(async ({pageId,storePath,before})=>{const {useAppStore}=await import(storePath);return useAppStore.getState().annotationsByPage[pageId].filter(a=>a.type==='line'&&!before.includes(a.id))},{pageId,storePath,before})
        assert.equal(added.length,1,'two baseline clicks create one line without Enter or drawing a polygon')
        assert.equal(added[0].baseline.length,2)
        assert.equal(added[0].polygon.length,4,'the contour is generated automatically')
        assert.ok(Math.abs(added[0].baseline[0].x-100)<2&&Math.abs(added[0].baseline[1].x-800)<2)
        assert.ok(Math.min(...added[0].polygon.map(p=>p.y))<205&&Math.max(...added[0].polygon.map(p=>p.y))>215)
        assert.equal(added[0].parentId,regionId)
        newLines.push(added[0].id)
      }
      await panel.locator('details').evaluate(el=>{el.open=true})
      await panel.locator('.segmentation-list').getByRole('button',{name:/^Linha 1/}).click()
      await panel.getByRole('button',{name:'Ajustar contorno',exact:true}).click()
      await page.getByText('Vista',{exact:true}).click();await page.getByRole('button',{name:'Ajustar à tela',exact:true}).click();await page.getByText('Vista',{exact:true}).click()
      const box=await page.locator('.page-canvas').boundingBox(),s=Math.min((box.width-52)/1000,(box.height-52)/700),x=box.x+Math.max(24,(box.width-1000*s)/2),y=box.y+Math.max(24,(box.height-700*s)/2)
      await page.mouse.click(x+500*s,y+211*s)
      const editingId=await page.evaluate(async storePath=>{const {useAppStore}=await import(storePath);return useAppStore.getState().selectedAnnotationId},storePath)
      assert.equal(editingId,lineId,'overlapping baselines cannot steal the selected line')
      await page.mouse.move(x+80*s,y+185*s);await page.mouse.down();await page.mouse.move(x+95*s,y+190*s,{steps:6});await page.mouse.up()
      const changedLine=await page.evaluate(async ({pageId,storePath,lineId})=>{const {useAppStore}=await import(storePath);return useAppStore.getState().annotationsByPage[pageId].find(a=>a.id===lineId)},{pageId,storePath,lineId})
      assert.ok(Math.abs(changedLine.baseline[0].x-95)<2,'selected baseline handles remain editable')
      await page.keyboard.press('v')
      await page.mouse.click(x+500*s,y+211*s)
      const switched=await page.evaluate(async storePath=>{const {useAppStore}=await import(storePath);return useAppStore.getState().selectedAnnotationId},storePath)
      assert.equal(switched,newLines.at(-1),'Selecionar explicitly releases the focus lock')
      assert.equal(putStages.length,writesBefore,'new lines stay in the draft until confirmation')
    }
    await all().click()
    await modal().getByRole('button',{name:'Sim, conferi tudo',exact:true}).click()
    await modal().waitFor({state:'hidden'})
  }
  assert.deepEqual(bulkRequests.map(a=>a.stage),['words','words','lines','regions'])
  assert.deepEqual(putStages,['words','lines'],'line creation is saved in one batch by the active layer')
  assert.equal(decisionsPosted.length,7,'bulk confirmation never loops over the individual endpoint')
  assert.equal(decisionsByItem.get(line3),'uncertain','another image is untouched')
  assert.deepEqual(errors,[])
  console.log('PASS three passes, two-click line creation from sidebar/toolbar with automatic contours, pending navigation, bulk confirmation, cancel/failure/retry and no automatic image change')
}catch(error){console.log({url:debugPage?.url(),body:await debugPage?.locator('body').innerText(),decisionsPosted,errors});throw error}finally{await browser.close()}




