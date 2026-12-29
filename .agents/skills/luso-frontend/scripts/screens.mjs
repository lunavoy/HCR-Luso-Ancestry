import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

export async function scan({ contextFor, app, web, output, docId, pageId, userId }) {
  const source = await readFile('app/frontend/src/App.tsx', 'utf8')
  const params = { documentId: docId, pageId, userId, collectionId: 'c', stage: 'lapidar', recordId: 'r', personId: userId, discussionId: userId }
  const routes = [...source.matchAll(/\bpath:\s*(?:['"]([^'"]+)['"]|(\w+))/g)].map(([, path, key]) =>
    key === 'PAUSED_TUTORIAL_PATH' ? 'tutorial/pausado' : path ?? key)
  assert(routes.includes('collections') && routes.includes('minha-arvore'))
  const results = []
  for (const theme of ['light', 'dark']) {
    const sessions = await Promise.all([false, true].map(auth => contextFor('admin', theme, auth)))
    const queue = process.argv.includes('--family') ? ['minha-arvore','pessoas/:personId','pessoas/:personId/arvore'] : [...routes.filter(r => r !== '*'), 'site']
    async function visit() {
      while (queue.length) {
        const route = queue.shift()
        const page = await sessions[+!['login','cadastro','arvore-publica','site'].includes(route)].newPage()
        const entry = { theme, route, errors: [] }
        results.push(entry)
        page.on('pageerror', e => entry.errors.push(e.message))
        try {
          const path = route.replace(/:(\w+)/g, (_, key) => params[key] ?? ':' + key)
          await page.goto(route === 'site' ? web : app + '/' + path.replace(/^\//,''), {waitUntil:'domcontentloaded'})
          await page.waitForSelector('main, h1, h2, [role="alert"], .hero, .workspace-shell, #root > *', {timeout:6000})
          for (const width of [1440,390]) {
            await page.setViewportSize({width,height:900})
            await page.waitForTimeout(width === 390 ? 180 : 550)
            entry[width] = await page.evaluate(() => ({
              path: location.pathname, theme: document.documentElement.dataset.theme,
              heading: document.querySelector('h1')?.innerText,
              alert: document.querySelector('[role=alert]')?.innerText.slice(0,120),
              overflow: document.documentElement.scrollWidth - innerWidth,
              crash: document.body.innerText.includes('Unexpected Application Error!'),
              errorText: document.body.innerText.includes('Unexpected Application Error!') ? document.body.innerText.slice(0,250) : undefined
            }))
            await page.screenshot({path:output+'/'+route.replace(/\W/g,'_')+'-'+theme+'-'+width+'.png',timeout:6000})
            if (route === 'pessoas/:personId') {
              const chart = page.locator('.family-timeline')
              await chart.screenshot({path:output+'/timeline-'+theme+'-'+width+'.png',timeout:5000})
              const bar = chart.locator('.family-timeline-bar').first()
              assert(await bar.evaluate(el => {
                const style = getComputedStyle(el)
                return style.getPropertyValue('--person-female').trim() !== '' &&
                  style.getPropertyValue('--bar-ink').trim() === style.getPropertyValue('--person-female').trim()
              }, undefined, {timeout:3000}), 'cor da faixa do perfil')
            }
          }
        } catch(e) { entry.errors.push(e.message.slice(0,200)) }
        finally { await page.close() }
      }
    }
    await Promise.all(Array.from({length:4},visit))
    await Promise.all(sessions.map(s => s.close()))
    await writeFile(output+(process.argv.includes('--family') ? '/family.json' : '/screens.json'), JSON.stringify(results,null,2))
    console.log(theme, results.length, 'visitas acumuladas')
  }
  if (results.some(r => r.errors.length || [390,1440].some(w => r[w]?.overflow > 0 || r[w]?.crash || r[w]?.alert || r[w]?.theme !== r.theme))) process.exitCode = 1
}
