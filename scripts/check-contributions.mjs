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
const book={id:bookId,collection_id:'c',title:'Livro de teste da retomada',record_type:'batismo',start_year:1900,end_year:1900,page_ids:[pageId],archival_reference:'TESTE'}
const user=id=>({id,email:`${id}@example.invalid`,app_metadata:{},user_metadata:{},aud:'authenticated',created_at:new Date().toISOString()})
const token=id=>`e30.${Buffer.from(JSON.stringify({sub:id,exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')}.signature`
const session=id=>({access_token:token(id),refresh_token:'test-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:user(id)})
let activeUser=userId, revision=1, failSave=false, putCount=0, getCount=0
let annotations=[{id:lineId,page_id:pageId,type:'line',polygon:[[80,170],[900,170],[900,240],[80,240]],reading_order:1,predicted_text:'Aos vinte dias do mês de janeiro',is_verified:false}]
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
  await page.goto(origin+'/contributions')
  await page.getByRole('heading',{name:'Minha próxima contribuição',exact:true}).waitFor()
  await page.getByText('52 linhas confirmadas · 52% do próximo marco.',{exact:true}).waitFor()
  assert.equal(await page.getByRole('link',{name:'Próxima contribuição',exact:true}).count(),1)
  assert.equal(await page.getByText('Nenhuma página acessada por esta conta ainda.',{exact:true}).count(),1)
  assert.equal(await page.getByRole('link',{name:'Treino HTR',exact:true}).count(),0)
  await mkdir('.tmp/design-system-qa',{recursive:true})
  await page.screenshot({path:'.tmp/design-system-qa/contributions.png',fullPage:true})
  await page.getByRole('link',{name:'Começar esta contribuição',exact:true}).click()
  await page.locator('.confirm-text').waitFor()
  const text='Texto completo que não pode ser perdido, com vírgula e ponto.'
  await page.locator('.confirm-text').fill(text)
  await page.getByText('Rascunho protegido · envio pendente',{exact:true}).waitFor({timeout:12000})
  await page.waitForFunction(async()=>{
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('luso-work-recovery',1);r.onsuccess=()=>resolve(r.result);r.onerror=reject})
    return await new Promise(resolve=>{const tx=db.transaction('drafts','readonly');const r=tx.objectStore('drafts').getAll();r.onsuccess=()=>resolve(r.result.some(d=>d.annotations.some(a=>a.correctedText?.includes('não pode ser perdido'))))})
  })
  assert.equal(putCount,0,'local draft must not trigger remote writes')
  const snapshot=()=>page.evaluate(async()=>{
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('luso-work-recovery',1);r.onsuccess=()=>resolve(r.result);r.onerror=reject})
    return await new Promise(resolve=>{const r=db.transaction('drafts','readonly').objectStore('drafts').getAll();r.onsuccess=()=>resolve(r.result.map(d=>({user:d.userId,text:d.annotations.map(a=>a.correctedText),base:d.baseFingerprint})))})
  })
  assert.equal((await snapshot())[0].text[0],text)
  await page.reload()
  try { await page.getByRole('button',{name:'Restaurar rascunho',exact:true}).waitFor({timeout:12000}) }
  catch(error) { console.log('RECOVERY FAILURE',getCount,await snapshot(),await page.locator('.confirm-text').inputValue(),await page.locator('body').innerText());await page.screenshot({path:'.tmp/design-system-qa/recovery-failure.png',fullPage:true});throw error }
  await page.screenshot({path:'.tmp/design-system-qa/recovery.png',fullPage:true})
  await page.getByRole('button',{name:'Restaurar rascunho',exact:true}).click()
  await page.getByText('Mais ações',{exact:true}).click()
  await page.getByRole('button',{name:'Correção rápida de linhas',exact:true}).click()
  await page.locator('.confirm-text').waitFor()
  assert.equal(await page.locator('.confirm-text').inputValue(),text)
  failSave=true
  await page.getByRole('button',{name:'Salvar agora',exact:true}).click()
  await page.getByText(/Não foi possível confirmar o salvamento/).first().waitFor()
  failSave=false
  await page.getByRole('button',{name:'Salvar agora',exact:true}).click()
  await page.waitForFunction(()=>!document.body.innerText.includes('Alterações pendentes')&&document.body.innerText.includes('Tudo guardado'))
  await page.getByRole('button',{name:'Voltar ao editor'}).click()
  await page.getByText('Mais ações',{exact:true}).click()
  await page.getByRole('link',{name:'Minhas contribuições',exact:true}).click()
  await page.getByRole('link',{name:'Retomar minha tarefa',exact:true}).waitFor()
  const resume=await page.getByRole('link',{name:'Retomar minha tarefa',exact:true}).getAttribute('href')
  assert.ok(resume.includes('annotation='+lineId))
  assert.ok(resume.includes('review=lines'))
  console.log('PASS personal dashboard, true resume, buffered unconfirmed text, reload recovery, failed save retention and manual save with If-Match')

  // Create a second local draft, then change the server before recovery.
  await page.getByRole('link',{name:'Retomar minha tarefa',exact:true}).click()
  await page.locator('.confirm-text').fill('Minha versão local com nova leitura.')
  await page.waitForTimeout(900)
  annotations=annotations.map(a=>({...a,corrected_text:'Outra leitura no servidor.'}));revision++
  await page.reload()
  await page.getByText('A página no servidor mudou desde este rascunho.',{exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'Restaurar rascunho',exact:true}).count(),0)
  const downloadEvent=page.waitForEvent('download')
  await page.getByRole('button',{name:'Baixar cópia local',exact:true}).click()
  assert.ok((await downloadEvent).suggestedFilename().endsWith('.json'))
  await page.screenshot({path:'.tmp/design-system-qa/recovery-conflict.png',fullPage:true})
  activeUser=otherId
  await page.evaluate(session=>localStorage.setItem('sb-contribution-test-auth-token',JSON.stringify(session)),session(otherId))
  await page.goto(origin+'/contributions')
  await page.getByRole('heading',{name:'Minha próxima contribuição',exact:true}).waitFor()
  await page.getByText('Nenhuma página acessada por esta conta ainda.',{exact:true}).waitFor()
  await page.goto(origin+`/viewer/${pageId}?review=lines`)
  await page.locator('.confirm-text').waitFor()
  assert.equal(await page.getByRole('button',{name:'Restaurar rascunho',exact:true}).count(),0)
  assert.equal(await page.locator('.confirm-text').inputValue(),'Outra leitura no servidor.')
  assert.deepEqual(errors,[])
  console.log('PASS remote-change conflict prevents overwrite, export preserves local copy, and a second account never sees the first account’s history or draft')
  const p={status:'annotated',workflowStatus:'pending'}
  assert.equal(nextStage(p,{linesTotal:10,linesConfirmed:9,recordsTotal:1,recordsValidated:1}),'lines')
  assert.equal(nextStage(p,{linesTotal:10,linesConfirmed:10,recordsTotal:1,recordsValidated:0}),'validation')
  assert.equal(nextStage(p,{linesTotal:10,linesConfirmed:10,recordsTotal:1,recordsValidated:1}),'completion')
  assert.equal(nextStage({...p,workflowStatus:'completed'},{linesTotal:10,linesConfirmed:10,recordsTotal:1,recordsValidated:1}),undefined)
  assert.equal(percent(52,100),52)
  console.log('PASS reviewed transcription, validated data and editorial completion stay independent')
}finally{await browser.close()}
