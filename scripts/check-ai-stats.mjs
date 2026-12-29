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
const user=id=>({id,email:`${id}@example.invalid`,app_metadata:{workspace_admin:true},user_metadata:{},aud:'authenticated',created_at:new Date().toISOString()})
const token=id=>`e30.${Buffer.from(JSON.stringify({sub:id,exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')}.signature`
const session=id=>({access_token:token(id),refresh_token:'test-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:user(id)})
let activeUser=userId, revision=1, failSave=false, putCount=0, getCount=0
let annotations=[{id:lineId,page_id:pageId,type:'line',polygon:[[80,170],[900,170],[900,240],[80,240]],reading_order:1,predicted_text:'Aos vinte dias do mês de janeiro',is_verified:false}]
const statsFixture={generated_at:new Date().toISOString(),cache_seconds:60,unavailable_sections:['suggestions'],lines:{total:10,verified:3,human_origin:2,pending:7,confirmed_human:2,awaiting_consensus:1,missing_baseline:0,geometry_changed:2},words:{total:50,verified:0,human_origin:1,pending:50},transcriptions:{total:10,htr:7,human:3,avg_confidence:0.7,models:{kraken:7}},accuracy:{sample_lines:2,corpus_cer:0.2,corpus_wer:0.4,exact_match_rate:0.5,reference_characters:20,reference_words:4},regions:{total:2,verified:0,unclassified:1,linked:1,invalid_polygons:0,complex_polygons:0,geometry_changed:1,by_type:{main_text:1,unclassified:1}},glyphs:{total:1,validated:1,identified_with_current_crop:1,self_validated:1,by_character:{a:1},by_category:{letter:1},by_reading:{identified:1}},consensus:{ordinary_quorum:1,ambiguous_quorum:2,current_versions_with_two_reviewers:0,verified_below_quorum:2,users:[]},training:{eligible_lines:0,exportable_lines:0,missing_storage_or_geometry:0,pages:0,runs:[]},suggestions:null}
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
    else if(path==='/api/stats/dashboard')data=statsFixture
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


  await page.goto(origin+'/stats')
  await page.getByRole('heading',{name:'Estatísticas da IA e das contribuições',exact:true}).waitFor()
  await page.getByRole('heading',{name:'Treinos efetivamente registrados',exact:true}).waitFor()
  await page.getByText(/Leitura parcial/).waitFor()
  await page.getByText(/20.00%/).waitFor()
  await mkdir('.tmp/ai-audit',{recursive:true})
  await page.screenshot({path:'.tmp/ai-audit/stats-desktop.png',fullPage:true})
  const downloadPromise=page.waitForEvent('download')
  await page.getByRole('button',{name:'Baixar relatório JSON',exact:true}).click()
  assert.equal((await downloadPromise).suggestedFilename(),'estatisticas-ia.json')
  await page.setViewportSize({width:390,height:844})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
  await page.screenshot({path:'.tmp/ai-audit/stats-mobile.png',fullPage:true})
  assert.deepEqual(errors,[])
  console.log('PASS AI statistics: all layers, partial data, measured error, JSON export and mobile layout')
}finally{await browser.close()}
