// Browser recovery tests use synthetic accounts and intercepted API responses.
// They never send edits to the remote database.
import { chromium } from '../.tmp/paleography-qa/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { nextStage, percent } from '../app/frontend/src/utils/contributionProgress.ts'

const origin='http://localhost:5173'
const userId='55555555-5555-5555-5555-555555555555', otherId='66666666-6666-6666-6666-666666666666'
const pageId='11111111-1111-1111-1111-111111111111', bookId='77777777-7777-7777-7777-777777777777', lineId='22222222-2222-2222-2222-222222222222'
const image='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="700"><rect width="1000" height="700" fill="#f5ead0"/><text x="90" y="230" font-family="cursive" font-size="36">Aos vinte dias do mês de janeiro</text></svg>').toString('base64')
const row={id:pageId,document_id:bookId,digital_order:1,original_filename:'exemplo.svg',image_url:image,byte_location:'storage',width_px:1000,height_px:700,status:'annotated',workflow_status:'pending'}
const book={id:bookId,collection_id:'c',title:'Livro de Batismos de Tinhela — 1903',record_type:'batismo',start_year:1903,end_year:1903,metadata:{parish:'Tinhela',municipality:'Valpaços',district:'Vila Real'},page_ids:[pageId],archival_reference:'TESTE'}
const user=id=>({id,email:`${id}@example.invalid`,app_metadata:{},user_metadata:{},aud:'authenticated',created_at:new Date().toISOString()})
const token=id=>`e30.${Buffer.from(JSON.stringify({sub:id,exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')}.signature`
const session=id=>({access_token:token(id),refresh_token:'test-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:user(id)})
const regionId='88888888-8888-8888-8888-888888888888'
const recordId='99999999-9999-9999-9999-999999999999'
let postedFacts
let areaConfirmed=false
const regionSequence=()=>({available:true,areas:[{id:regionId,pageId,pageNumber:1,regionType:'MainZone',firstPass:true,reviewed:areaConfirmed,signature:'area-v1',previousStatus:areaConfirmed?'start':undefined,nextStatus:areaConfirmed?'end':undefined,previous:null,next:null,stale:false}],next:areaConfirmed?null:{id:regionId,pageId}})
let regionsReviewed=false,componentsReviewed=false
const guide=()=>({pages:[{pageId,segmented:true,regionsReviewed,componentsReviewed,signature:'regions-v1'}],allRegionsReviewed:regionsReviewed})
let activeUser=userId, revision=1, failSave=false, putCount=0, getCount=0
let annotations=[{id:regionId,page_id:pageId,type:'region',polygon:[[60,120],[940,120],[940,300],[60,300]],reading_order:1,region_type:'unclassified',is_verified:false},{id:lineId,page_id:pageId,type:'line',polygon:[[80,170],[900,170],[900,240],[80,240]],reading_order:1,predicted_text:'Aos vinte dias do mês de janeiro',is_verified:false}]
annotations.push(...['page_number','record_number','seal'].map((region_type,i)=>({id:`component-${i}`,page_id:pageId,type:'region',polygon:[[10+i*90,10],[80+i*90,10],[80+i*90,60],[10+i*90,60]],reading_order:10+i,region_type,is_verified:false})))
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
    else if(path==='/api/workspace')data={collections:[],documents:[book],pages:[row]}
    else if(path===`/api/region-reviews/documents/${bookId}`)data=regionSequence()
    else if(path===`/api/region-reviews/areas/${regionId}`){areaConfirmed=true;data=regionSequence()}
    else if(path===`/api/region-workflow/documents/${bookId}`)data=guide()
    else if(path===`/api/region-workflow/pages/${pageId}`){const body=request.postDataJSON();if(body.phase===1)regionsReviewed=true;else {const values=Object.values(body.event_facts);if(!values.length||values.some(f=>!f.person||!f.date||!f.place))return route.fulfill({status:422,json:{detail:'Confira nome, data e local antes de concluir.'}});postedFacts=body.event_facts;componentsReviewed=true;}data=guide()}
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
    else if(path===`/api/pages/${pageId}`)data=row
    else if(path===`/api/documents/${bookId}/pages`)data=[row]
    else if(path.endsWith('review-segment-status')||path.endsWith('segment-status'))data={status:'idle',updated_at:null}
    else if(path.endsWith('/workflow'))data={[pageId]:'transcribe'}
    else if(path.endsWith('missing-required'))data={missing:[]}
    return route.fulfill({json:data})
  })
  const page=await context.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',dialog=>dialog.accept())



  await page.goto(origin+`/viewer/${pageId}`)
  await page.getByRole('heading',{name:'Bem-vindo à segmentação da IA',exact:true}).waitFor()
  await page.getByText('Livro de Batismos de Tinhela — 1903 · 1903 · Tinhela, Valpaços, Vila Real',{exact:true}).waitFor()
  assert.equal(putCount,0,'reading instructions must not confirm or save annotations')
  await page.getByRole('button',{name:'Próximo →',exact:true}).click()
  await page.getByRole('img',{name:/Exemplo didático: registro de batismo/}).waitFor()
  await mkdir('.tmp/novice-qa',{recursive:true})
  await page.screenshot({path:'.tmp/novice-qa/example-record.png',fullPage:true})
  await page.getByRole('button',{name:'Próximo →',exact:true}).click()
  await page.getByRole('img',{name:/Contorno correto inclui todo/}).waitFor()
  await page.setViewportSize({width:390,height:844})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
  await page.getByRole('button',{name:'Próximo →',exact:true}).click()
  await page.getByRole('heading',{name:'Sinalize as continuações',exact:true}).waitFor()
  await page.getByRole('button',{name:'Voltar',exact:true}).click()
  await page.getByRole('heading',{name:'Confira o contorno da região',exact:true}).waitFor()
  await page.getByRole('button',{name:'Próximo →',exact:true}).click()
  await page.getByRole('button',{name:'Começar a revisão',exact:true}).click()
  await page.setViewportSize({width:1500,height:1050})
  await page.getByRole('button',{name:'Excluir área',exact:true}).waitFor()
  await page.getByRole('button',{name:'Excluir área',exact:true}).click()
  await page.getByRole('button',{name:'Cancelar',exact:true}).click()
  assert.equal(annotations.some(a=>a.id===regionId),true)
  await page.getByRole('button',{name:'Excluir área',exact:true}).click()
  await page.getByRole('button',{name:'Sim, excluir',exact:true}).click()
  await page.getByRole('dialog',{name:'Excluir esta marcação?',exact:true}).waitFor({state:'hidden'})
  await page.locator('.save-state-saved').waitFor()
  assert.equal(annotations.some(a=>a.id===regionId),false,'sidebar deletion is saved automatically')
  await page.keyboard.press('Control+z')
  await page.getByRole('button',{name:'Classificar como Registro de Batismo',exact:true}).click()
  assert.equal(await page.getByRole('button',{name:'Confirmar área e avançar',exact:true}).isDisabled(),true)
  await page.getByRole('button',{name:'Sinalizar continuação de região',exact:true}).click()
  await page.getByRole('button',{name:'Começa aqui e continua em outra parte',exact:true}).click()
  await page.getByText(/Nenhuma parte do mesmo tipo foi encontrada/).waitFor()
  await page.getByRole('button',{name:'Ainda não encontrei a outra parte',exact:true}).click()
  assert.equal(await page.getByRole('button',{name:'Confirmar área e avançar',exact:true}).isDisabled(),true)
  await page.getByLabel('Fim da área',{exact:true}).selectOption('end')
  await page.getByRole('button',{name:'Confirmar área e avançar',exact:true}).click()
  await page.getByRole('heading',{name:'Identificar componentes',exact:true}).waitFor()
  assert.equal(annotations.find(a=>a.id===regionId).type,'record')
  assert.equal(componentsReviewed,false,'geometry approval must not validate event data')
  await page.getByRole('button',{name:'Acrescentar Sub-Região',exact:true}).click()
  const box=await page.locator('.page-canvas').boundingBox()
  for(const [x,y] of [[0.3,0.44],[0.7,0.44],[0.7,0.56],[0.3,0.56]])await page.mouse.click(box.x+box.width*x,box.y+box.height*y)
  await page.keyboard.press('Enter')
  try { await page.getByRole('heading',{name:'Dentro de qual trecho está esta parte?',exact:true}).waitFor({timeout:5000}) } catch(e) {await page.screenshot({path:'.tmp/novice-qa/draw-failure.png',fullPage:true});console.log(await page.locator('body').innerText());throw e}
  await page.locator('.dialog .type-options button').first().click()
  await page.getByRole('dialog').getByRole('button',{name:'Salvar',exact:true}).click()
  await page.waitForFunction(()=>document.body.innerText.includes('Salvo'))
  assert.ok(annotations.some(a=>a.region_type==='main_text'&&a.record_id===regionId))
  await page.getByRole('button',{name:'Confirmar componentes e continuar',exact:true}).click()
  await page.getByText('Confira nome, data e local antes de concluir.',{exact:true}).waitFor()
  await page.getByLabel('Nome da pessoa',{exact:true}).check()
  await page.getByLabel('Data do evento',{exact:true}).check()
  await page.reload()
  await page.getByLabel('Origem do local',{exact:true}).waitFor()
  assert.equal(await page.getByLabel('Nome da pessoa',{exact:true}).isChecked(),true,'partial source checks must survive reloading on the same snapshot')
  assert.equal(await page.getByLabel('Data do evento',{exact:true}).isChecked(),true)
  await page.getByLabel('Origem do local',{exact:true}).focus()
  await page.keyboard.press('l')
  assert.equal(await page.locator('.page-canvas').evaluate(el=>el.classList.contains('is-drawing')),false,'typing in a select must not activate the line tool')
  await page.locator('.region-task-list button').filter({hasText:'Texto principal'}).click()
  await page.getByRole('button',{name:'Ajustar contorno',exact:true}).click()
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.getByLabel('Nome da pessoa',{exact:true}).isChecked(),false,'geometry changes reopen source checks')
  await page.getByLabel('Nome da pessoa',{exact:true}).check()
  await page.getByLabel('Data do evento',{exact:true}).check()
  await page.getByLabel('Origem do local',{exact:true}).selectOption('book_metadata')
  assert.equal(await page.getByLabel('Confirmo a paróquia do livro (Tinhela) como contexto deste evento',{exact:true}).isChecked(),false)
  await page.getByLabel('Confirmo a paróquia do livro (Tinhela) como contexto deste evento',{exact:true}).check()
  await page.getByLabel('Origem do local',{exact:true}).selectOption('text')
  assert.equal(await page.getByLabel('Local do evento conferido no texto',{exact:true}).isChecked(),false,'changing provenance must require a fresh confirmation')
  await page.getByLabel('Origem do local',{exact:true}).selectOption('book_metadata')
  await page.getByLabel('Confirmo a paróquia do livro (Tinhela) como contexto deste evento',{exact:true}).check()
  await page.getByRole('button',{name:'Confirmar componentes e continuar',exact:true}).click()
  await page.getByText('Componentes desta página conferidos.',{exact:true}).waitFor()
  assert.equal(postedFacts[regionId].place_source,'book_metadata')
  assert.equal(postedFacts[regionId].place_value,'Tinhela')
  await page.screenshot({path:'.tmp/novice-qa/place-provenance.png',fullPage:true})
  assert.deepEqual(errors,[])
  console.log('PASS novice Tinhela 1903: guided examples, mobile/back navigation, deletion/cancel/undo, named classification, missing continuation, real component drawing, mandatory facts and explicit book-place provenance')
}finally{await browser.close()}
