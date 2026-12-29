// Intercepts account/API data; geographic assets are the real repository files.
// No remote database writes or synthetic historical markers.
import { chromium } from '../.tmp/paleography-qa/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
const user={id:'55555555-5555-5555-5555-555555555555',email:'qa@example.invalid',app_metadata:{workspace_admin:true},user_metadata:{},aud:'authenticated'}
const exp=Math.floor(Date.now()/1000)+3600
const session={user,access_token:`e30.${Buffer.from(JSON.stringify({sub:user.id,exp})).toString('base64url')}.signature`,refresh_token:'test-refresh',token_type:'bearer',expires_at:exp,expires_in:3600}
const data=async file=>JSON.parse(await readFile(new URL(`../app/frontend/public/geo/${file}`,import.meta.url),'utf8'))
const districts=await data('distritos.geojson'),municipalities=await data('concelhos.geojson'),parishes=await data('freguesias/1712.geojson')
const output=new URL('../.tmp/map-qa/',import.meta.url)
await mkdir(output,{recursive:true})
const browser=await chromium.launch({channel:'chrome',headless:true})
let page
try{
 const context=await browser.newContext({viewport:{width:1366,height:900},reducedMotion:'reduce'})
 await context.addInitScript(session=>{
  if(location.origin==='null')return
  localStorage.setItem('sb-contribution-test-auth-token',JSON.stringify(session))
  localStorage.setItem('luso-theme','light')
  // Previous prototype data must have no effect on the new map.
  localStorage.setItem(`genealogy-village:v1:${session.user.id}:houses`,JSON.stringify([{id:'example',name:'Casa da família Ribeiro',latitude:38.711,longitude:-9.129}]))
 },session)
 await context.route('https://contribution-test.supabase.co/**',route=>route.fulfill({json:{user}}))
 const obsolete=[]
 await context.route('**/api/**',route=>{
  const path=new URL(route.request().url()).pathname
  if(path.startsWith('/api/map'))obsolete.push(path)
  const data=path==='/api/auth/config'?{url:'https://contribution-test.supabase.co',publishableKey:'sb_publishable_test'}
   :path==='/api/workspace'?{collections:[],documents:[],pages:[]}:[]
  return route.fulfill({json:data})
 })
 let failParishes=true
 await context.route('**/geo/freguesias/1712.geojson',route=>{
  if(failParishes){failParishes=false;return route.fulfill({status:503,body:'unavailable'})}
  return route.continue()
 })
 page=await context.newPage();page.setDefaultTimeout(7000)
 const errors=[];page.on('pageerror',e=>errors.push(e.message))
 await page.goto('http://localhost:5173/map')
 const list=page.locator('.map-area-list'),canvas=page.locator('.pt-map')
 await canvas.locator('path').waitFor()
 assert.equal(await page.getByRole('combobox').count(),0,'unused layers and simulation controls are removed')
 assert.equal(await page.locator('.village-marker,canvas').count(),0,'no 3D renderer or illustrative markers')
 assert.doesNotMatch(await page.locator('main.map-page').innerText(),/Ribeiro|protótipo|Criar casa|linhas simuladas|Eventos históricos|Acervo documental/)
 await page.screenshot({path:new URL('map-light.png',output).pathname.replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true})
 await list.getByRole('button',{name:'Portugal',exact:true}).click()
 await page.getByRole('searchbox',{name:'Buscar distritos'}).waitFor()
 assert.equal(await list.getByRole('button').count(),districts.features.length)
 await page.getByRole('searchbox').fill('vila real')
 assert.equal(await list.getByRole('button').count(),1)
 const district=canvas.getByRole('button',{name:'Vila Real',exact:true})
 await district.focus();await district.press('Enter')
 await page.getByRole('searchbox',{name:'Buscar concelhos'}).waitFor()
 assert.equal(await list.getByRole('button').count(),municipalities.features.filter(f=>f.properties.distrito==='17').length)
 assert.equal(await list.getByRole('button',{name:'Lisboa',exact:true}).count(),0,'municipalities are restricted to the chosen district')
 await page.getByRole('searchbox').fill('valpacos')
 await list.getByRole('button',{name:'Valpaços',exact:true}).click()
 await page.getByRole('alert').filter({hasText:'Não foi possível carregar os limites'}).waitFor()
 assert.equal(await canvas.count(),0,'a failed geography request must not show old boundaries')
 await page.getByRole('button',{name:'Tentar novamente',exact:true}).click()
 await page.getByRole('searchbox',{name:'Buscar freguesias'}).waitFor()
 await page.waitForFunction(n=>document.querySelectorAll('.map-area-list > button').length===n,parishes.features.length)
 await page.getByRole('searchbox').fill('tinhela')
 const parish=parishes.features.find(f=>f.properties.name.toLowerCase().includes('tinhela'))
 assert.ok(parish,'Tinhela exists in the real geographic asset')
 await list.getByRole('button',{name:parish.properties.name,exact:true}).click()
 await page.locator('.map-selected-locality').getByText(parish.properties.name,{exact:true}).waitFor()
 assert.equal(await canvas.getByRole('button',{name:parish.properties.name,exact:true}).getAttribute('aria-pressed'),'true')
 await page.getByRole('searchbox').fill('nenhuma-localidade-qa')
 await list.getByRole('status').getByText('Nenhuma localidade encontrada.').waitFor()
 await page.getByRole('searchbox').fill('')
 await page.evaluate(()=>document.documentElement.dataset.theme='dark')
 const background=await page.locator('.map-canvas-wrap').evaluate(el=>getComputedStyle(el).backgroundColor)
 assert.equal(background,'rgb(255, 251, 244)','the geographic canvas stays readable in the dark app theme')
 await page.screenshot({path:new URL('map-dark.png',output).pathname.replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true})
 await page.getByRole('navigation',{name:'Navegação do mapa'}).getByRole('button',{name:'Vila Real',exact:true}).click()
 await page.getByRole('searchbox',{name:'Buscar concelhos'}).waitFor()
 await page.getByRole('button',{name:'Voltar um nível',exact:true}).click()
 await page.getByRole('searchbox',{name:'Buscar distritos'}).waitFor()
 assert.equal(await list.getByRole('button').count(),districts.features.length)
 await page.setViewportSize({width:390,height:844})
 await page.screenshot({path:new URL('map-mobile.png',output).pathname.replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true})
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'mobile layout must not scroll horizontally')
 assert.deepEqual(obsolete,[],'disabled statistics layers do not fetch unused metrics')
 assert.deepEqual(errors,[])
 console.log('PASS real geographic drilldown, accent-free search, keyboard navigation, parish selection, breadcrumbs, failure/retry, light/dark/mobile layouts and removal of prototype/layer requests')
}catch(error){if(page)await page.screenshot({path:new URL('map-failure.png',output).pathname.replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true});throw error}
finally{await browser.close()}
