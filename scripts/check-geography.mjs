// Executar com node scripts/check-design-system.mjs --geography e o Vite na porta 5173.
import assert from 'node:assert/strict'
import path from 'node:path'

const kinds = ['distrito_atual','concelho_atual','freguesia_atual','aldeia','paroquia','cemiterio']
const names = ['Vila Real','Valpaços','Santa Valha','Aldeia do Vale','Paróquia de Santa Eulália','Cemitério da Aldeia do Vale']
const places = names.map((name,i) => ({
  name, id:String(i+1), kind:kinds[i], parent_id:i ? String(i) : null,
  distrito_code:'17', concelho_code:i ? '1712' : null, freguesia_code:i>=2?'171220':null,
  administrative_status:'active',
}))
export async function checkGeography({contextFor,app,output,userId}) {
  for (const [theme,width] of [['light',1440],['dark',390],['dark',1440],['light',390]]) {
    const context = await contextFor('admin',theme)
    const page = await context.newPage()
    page.setDefaultTimeout(12000)
    await page.setViewportSize({width,height:940})
    await page.route('**/api/**',route=>{
      const p = new URL(route.request().url()).pathname
      const json = p==='/api/places/organization' ? {places, relationships:[]}
        : p==='/api/places/cemeteries' ? [{...places[5],cemetery_details:{locality_id:'4',status:'active'}}]
        : p.endsWith('/profile') ? {place:places.find(x=>x.id===p.split('/')[3]),collections:[],heraldry:null,wikipedia:null}
        : p==='/api/map/heraldry' ? {}
        : p==='/api/village/places' ? {villages:[{id:'4',name:names[3],parent_name:names[2]}]}
        : p==='/api/village/4/stats' ? {persons:[{id:userId,name:'Ana Teste',birth_year:1840,sex:'F',surname:'Teste',household:'h'}],families:{h:'Teste'}}
        : p==='/api/persons' ? [{id:userId,birth_place_id:'3',name:'Ana Teste',birth_year:1840,death_year:1900},{id:'other',name:'Outro local',birth_place_id:'1'}]
        : p==='/api/workspace' ? {pages:[],collections:[{id:'c',title:'Teste',place_id:'3',district:'Vila Real',municipality:'Valpaços',parish:'Santa Valha',record_type:'batismo'}],
          documents:[1850,1852].map(year=>({id:String(year),collection_id:'c',title:'Livro '+year,record_type:'batismo',start_year:year,end_year:year,page_ids:[]}))}
        : undefined
      return json===undefined ? route.fallback() : route.fulfill({json})
    })
    await page.goto(app+'/geografia?aba=ficha&unidade=3',{waitUntil:'domcontentloaded'})
    const nav=page.locator('#local-nav')
    const check = async label=>{
      await page.getByRole('heading',{name:label}).first().waitFor().catch(async e=>{console.log(page.url(),(await page.locator('body').innerText()).slice(0,800));throw e})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,theme+' '+width+' '+label)
    }
    const visit = async (label,title)=>{
      await nav.getByRole('button',{name:label,exact:true}).click()
      await check(title)
    }
    await check('Sobre Santa Valha')
    await page.locator('.local-preview svg[role="group"]').waitFor()
    await page.screenshot({path:path.join(output,'place-'+theme+'-'+width+'.png')})
    await visit('História','Linha do tempo')
    await page.locator('.local-gallery button').first().click()
    await page.getByRole('dialog').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({state:'detached'})
    await visit('Acervo','Cobertura documental')
    assert.equal(await page.locator('.local-track span').count(),2)
    await visit('População','Nascimentos documentados')
    await page.getByText('1 pessoa identificada',{exact:true}).waitFor()
    await check('Sobrenomes sem inferência')
    await page.getByText('Analisar os perfis desta página').click()
    await check('Vínculos familiares')
    await visit('Cultura','Calendário festivo')
    await visit('Patronos','Patronos de Santa Valha')
    await visit('Território','Relações territoriais')
    await page.getByRole('button',{name:'Pré-2013'}).click()
    assert.equal(await page.locator('.local-path button').count(),3)
    await page.locator('.local-path button').first().click()
    await check('Catálogo de locais')
    const mode = name => page.getByRole('tab',{name,exact:true})
    await mode('Ficha').click()
    await mode('Catálogo').click()
    await check('Catálogo de locais')
    for (const name of names) {
      await page.locator('.geo-mini-ficha').filter({has:page.locator('.geo-mini-text strong').filter({hasText:new RegExp('^'+name+'$')})}).first().click()
      await check('Sobre '+name)
      if(name===names[5]) await visit('População','Sepultamentos documentados')
      assert.equal(await mode('Ficha').getAttribute('aria-selected'),'true')
      await mode('Catálogo').click()
      await check('Catálogo de locais')
    }
    console.log('PASS',theme,width,'seis tipos, sete abas, galeria, cobertura, população e hierarquia')
    await context.close()
  }
}
