// Local visual/interaction regression checks. API traffic uses isolated fixtures.
import { chromium } from '../.tmp/paleography-qa/node_modules/playwright/index.mjs'
import { readFile, mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)))
const output = path.join(root, '.tmp/design-system-qa')
await mkdir(output, { recursive: true })
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (url.pathname === '/reference.html') {
    response.setHeader('content-type', 'text/html')
    return response.end('<html><head><link rel="stylesheet" href="/reference/tokens.css"><link rel="stylesheet" href="/reference/styles.base.css"><link rel="stylesheet" href="/reference/styles.css"></head><body><button class="btn" id="primary">Primary</button><button class="btn secondary" id="secondary">Secondary</button><input class="field" placeholder="Field"></body></html>')
  }
  const file = path.resolve(root, url.pathname.startsWith('/reference/') ? 'design-system/upstream/' + url.pathname.slice(11) : 'site/' + (url.pathname.slice(1) || 'index.html'))
  if (!file.startsWith(root + path.sep)) { response.writeHead(403); return response.end() }
  try {
    const types = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.svg': 'image/svg+xml', '.webp': 'image/webp' }
    response.setHeader('content-type', types[path.extname(file)] || 'application/octet-stream')
    response.end(await readFile(file))
  } catch { response.writeHead(404); response.end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []
const app = 'http://localhost:5173'
const web = 'http://127.0.0.1:' + server.address().port
const userId = '55555555-5555-5555-5555-555555555555'
const pageId = '11111111-1111-1111-1111-111111111111'
const docId = '77777777-7777-7777-7777-777777777777'
const imageUrl = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="700"><rect width="1000" height="700" fill="#f2e6c9"/><text x="100" y="230" font-size="40" font-family="cursive">Aos vinte dias do mês de janeiro</text></svg>').toString('base64')
const pageRow = { id: pageId, document_id: docId, digital_order: 1, original_filename: 'manuscrito.svg', image_url: imageUrl, byte_location: 'storage', sha256: 'a'.repeat(64), width_px: 1000, height_px: 700 }
const collection = { id: 'c', title: 'Batismos de Tinhela · 1890–1910', record_type: 'batismo', start_date: '1890-01-01', end_date: '1910-12-31', parish: 'Tinhela', municipality: 'Valpaços', district: 'Vila Real', document_ids: [docId], updated_at: '2026-11-23' }
const document = { id: docId, collection_id: 'c', title: 'Livro de batismos de 1895', record_type: 'batismo', start_year: 1895, end_year: 1895, page_ids: [pageId], archival_reference: 'PT/ADVRL/PRQ/001' }
async function contextFor(role, theme, signedIn = true) {
  const person = { id: userId, name: 'Ana Teste', sex: 'feminino', birth_date: '1850-01-01', death_date: '1910-01-01', deceased: true }
  const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, reducedMotion: 'reduce' })
  const user = { id: userId, email: 'design-test@example.invalid', app_metadata: role === 'admin' ? { workspace_admin: true } : {}, user_metadata: {}, aud: 'authenticated', created_at: new Date().toISOString() }
  const token = `e30.${Buffer.from(JSON.stringify({ sub: userId, exp: Math.floor(Date.now()/1000)+3600 })).toString('base64url')}.signature`
  await context.addInitScript(({ theme, token, user, signedIn }) => {
    // Playwright also initializes about:blank/opaque frames, which have no storage.
    if (location.origin === 'null') return
    localStorage.setItem('luso-theme', theme)
    if (signedIn) localStorage.setItem('sb-design-test-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test-refresh', expires_in: 3600, expires_at: Math.floor(Date.now()/1000)+3600, token_type: 'bearer', user }))
  }, { theme, token, user, signedIn })
  await context.route('https://design-test.supabase.co/**', route => route.fulfill({ json: { user } }))
  await context.route('**/api/**', route => {
    const p = new URL(route.request().url()).pathname
    let data = []
    if (p === '/api/auth/config') data = { url: 'https://design-test.supabase.co', publishableKey: 'sb_publishable_test' }
    else if (p === '/api/contributions') data = { stats: { confirmedLines: 3, awaitingSecondReading: 1, doubtsMarked: 1, pagesContributed: 1, geometriesAdjusted: 2, wordsWorked: 4 }, pages: [{ pageId, linesTotal: 10, linesConfirmed: 3, recordsTotal: 2, recordsValidated: 0 }], visits: [], historyAvailable: true }
    else if (p === '/api/account') data = { admin: role === 'admin', level: role === 'admin' ? 'vinho' : 'videira', tutorialCompleted: true, contributionsPaused: false }
    else if (p === '/api/contributions/visits') data = route.request().postDataJSON()
    else if (p === '/api/workspace') data = { documents: [document], collections: [collection], pages: [pageRow] }
    else if (p === '/api/family/links') data = {
      people: [{ code: 'TEST0001', root: true, mine: true, name: 'Ana Teste', sex: 'feminino', consent: [], authorized: [] }],
      archives: [], links: [], synced: true,
    }
    else if (p === '/api/genealogy/people/' + userId) data = {
      person, parent_sets: [], children: [], partners: [], social: [], birth_status: [], inferred_parent_marriage: null,
    }
    else if (p === '/api/persons/' + userId) data = {
      ...person, events: [], appearances: [], timeline: [], name_parts: [], vital_source_ids: [], other_events: [],
      family: { parents: [], grandparents: [], siblings: [], partners: [], children: [] },
    }
    else if (['/api/contextualizar/records/r', '/api/lapidar/records/r'].includes(p)) data = {
      record: { id: 'r', document_id: docId, record_type: 'baptism' }, document, pages: [], lines: [], areas: [],
      components: [], me: { level: 'vinho', can: {} },
      summary: { total: 0, with_text: 0, validated: 0, first_pending: null, ready_for_context: false, main_text_without_lines: [] },
      can_order: true, ready: false, pending: [], main_text_without_lines: [], mentions: [], hypotheses: [],
      fields: [], allowed_fields: [], persons: [], content: {}, level: 'vinho', regions: [], sections: [],
    }
    else if (p === `/api/pages/${pageId}`) data = pageRow
    else if (p === '/api/records/r') data = { record: { id: 'r', document_id: docId, record_type: 'baptism', is_verified: false }, document: { id: docId, title: document.title }, page_ids: [pageId], pages: [{ id: pageId, page_number: 1 }], mentions: [], content: {}, transcription: { sections: [], full_text: '' } }
    else if (p === `/api/documents/${docId}/pages`) data = [pageRow]
    else if (p.endsWith('/missing-required')) data = { missing: [] }
    else if (p === '/api/places/organization') data = { places: [], relationships: [] }
    else if (p === '/api/imports/quota') data = { is_admin: true, can_import: true, books: [] }
    else if (p === '/api/map/stats') data = { distritos: {}, concelhos: {}, freguesias: {}, total: { documents: 1, pages: 1, done: 0 } }
    else if (p === '/api/map/person-stats') data = { distritos: {}, concelhos: {}, freguesias: {} }
    else if (p === '/api/training/reservation') data = null
    else if (p === '/api/admin/users') data = { users: [], hasNext: false }
    else if (p === '/api/admin/training-interest') data = { entries: [], hasNext: false }
    else if (p === '/api/stats/dashboard') data = { lines: { total: 10, verified: 3, pending: 7, human_origin: 3 }, words: { total: 40, verified: 10, pending: 30 }, transcriptions: { human: 3, htr: 10, avg_confidence: .8 }, accuracy: { sample_lines: 0 }, suggestions: { total: 0, pending: 0, accepted: 0, rejected: 0 } }
    return route.fulfill({ json: data })
  })
  context.on('page', page => page.on('pageerror', e => errors.push(e.stack || e.message)))
  return context
}
const properties = ['height','paddingLeft','paddingRight','borderRadius','backgroundColor','color','fontSize','fontWeight','transitionDuration','transitionTimingFunction','boxShadow']
async function style(locator) { return locator.evaluate((el, props) => { const s = getComputedStyle(el); return Object.fromEntries(props.map(p => [p,s[p]])) }, properties) }
if (process.argv.includes('--geography')) {
  try {
    const { checkGeography } = await import('./check-geography.mjs')
    await checkGeography({ contextFor, app, output, userId })
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    server.close()
  }
} else if (process.argv.includes('--screens')) {
  try {
    const { scan } = await import('../.agents/skills/luso-frontend/scripts/screens.mjs')
    await scan({ contextFor, app, web, output, docId, pageId, userId })
  } finally {
    await browser.close()
    server.close()
  }
} else try {
  for (const theme of ['light','dark']) {
    const context = await contextFor('admin', theme)
    const page = await context.newPage()
    await page.goto(app + '/collections')
    try { await page.getByRole('heading', { name: 'Coleções', exact: true }).waitFor({ timeout: 12000 }) }
    catch (error) { console.log('INITIAL PAGE', page.url(), (await page.content()).slice(0,2000), errors); await page.screenshot({ path: path.join(output,'failure.png') }); throw error }
    const reference = await context.newPage()
    await reference.goto(web + '/reference.html')
    await reference.evaluate(theme => document.documentElement.dataset.theme = theme, theme)
    const primary = page.getByRole('button', { name: 'Nova coleção' })
    assert.deepEqual(await style(primary), await style(reference.locator('#primary')), `${theme}: primary DS geometry/colors/motion`)

    await primary.hover(); await reference.locator('#primary').hover()
    assert.deepEqual(await style(primary), await style(reference.locator('#primary')), `${theme}: hover`)
    await page.screenshot({ path: path.join(output, `collections-${theme}.png`), fullPage: true })
    await primary.click()
    await page.getByRole('heading', { name: 'Nova coleção', exact: true }).waitFor()
    assert.deepEqual(await style(page.getByRole('button', { name: 'Cancelar', exact: true })), await style(reference.locator('#secondary')), `${theme}: secondary DS geometry/colors/motion`)
    const input = page.locator('.dialog input').first()
    await input.focus(); await reference.locator('.field').focus()
    const inputStyle = await input.evaluate(el => { const s = getComputedStyle(el); return [s.backgroundColor,s.borderColor,s.borderRadius,s.boxShadow] })
    const refStyle = await reference.locator('.field').evaluate(el => { const s = getComputedStyle(el); return [s.backgroundColor,s.borderColor,s.borderRadius,s.boxShadow] })
    assert.deepEqual(inputStyle, refStyle, `${theme}: focused field`)
    await page.screenshot({ path: path.join(output, `dialog-${theme}.png`), fullPage: true })
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click()
    await primary.click()
    await page.locator('[role="dialog"]').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('[role="dialog"]').waitFor({ state: 'detached' })
    assert.equal(await primary.evaluate(el => document.activeElement === el), true, 'dialog restores focus')
    await primary.evaluate(el => el.disabled = true)
    await reference.locator('#primary').evaluate(el => el.disabled = true)
    assert.deepEqual(await style(primary), await style(reference.locator('#primary')), `${theme}: disabled button`)
    await primary.evaluate(el => el.disabled = false)
    await reference.locator('#primary').evaluate(el => el.disabled = false)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await reference.emulateMedia({ reducedMotion: 'no-preference' })
    assert.deepEqual(await primary.evaluate(el => { const s=getComputedStyle(el); return [s.transitionDuration,s.transitionTimingFunction] }), await reference.locator('#primary').evaluate(el => { const s=getComputedStyle(el); return [s.transitionDuration,s.transitionTimingFunction] }), `${theme}: full motion timings`)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await reference.emulateMedia({ reducedMotion: 'reduce' })
    for (const route of ['/workspace','/documents','/collections/c',`/documents/${docId}`,`/import/${docId}`,'/import-url','/line-review','/validation','/paleography',`/paleography/${pageId}`,'/places','/organization','/scribes','/pessoas','/map','/records/r','/stats','/training','/admin','/models','/experiments','/settings',`/viewer/${pageId}`]) {
      await page.goto(app + route, {waitUntil:'domcontentloaded'})
      try { await page.locator('.workspace-shell').waitFor({ timeout: 10000 }) }
      catch (error) { console.log('ROUTE FAILURE',route,await page.locator('body').innerText(), errors); throw error }
      await page.waitForTimeout(220)
      assert.equal(await page.getByText('Unexpected Application Error!').count(), 0, `${route}: renders`)
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
      if (['/workspace','/documents','/paleography','/stats',`/viewer/${pageId}`].includes(route)) await page.screenshot({ path: path.join(output, `${route.split('/')[1]}-${theme}.png`), fullPage: true })
    }
    await page.goto(app + '/collections')
    await page.getByRole('heading', { name: 'Coleções', exact: true }).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'application mobile overflow')
    await page.screenshot({ path: path.join(output, `application-mobile-${theme}.png`), fullPage: true })
    await context.close()
    console.log(`PASS ${theme}: canonical controls, disabled/focus/motion states, dialog keyboard behavior, 23 application routes and mobile layout`)
  }
  const contributor = await contextFor('contributor', 'light')
  const memberPage = await contributor.newPage()
  await memberPage.goto(app + '/documents')
  await memberPage.getByRole('heading', { name: 'Escolha um livro para participar' }).waitFor()
  await memberPage.getByRole('button', { name: 'Expandir painel' }).click()
  await memberPage.locator('.app-sidebar').waitFor()
  assert.equal(await memberPage.locator('.app-sidebar a[href="/training"]').count(), 0)
  await memberPage.locator('.app-sidebar').getByRole('button', { name: 'Recolher painel' }).click()
  await memberPage.locator('.app-sidebar').waitFor({ state: 'detached' })
  await contributor.close()
  const anonymous = await contextFor('contributor', 'light', false)
  const login = await anonymous.newPage()
  await login.goto(app + '/login')
  await login.locator('.auth-card').waitFor()
  await login.screenshot({ path: path.join(output, 'login.png'), fullPage: true })
  await anonymous.close()
  for (const theme of ['light','dark']) {
    const context = await contextFor('admin', theme, false)
    const page = await context.newPage()
    await page.goto(web)
    await page.locator('.hero').waitFor()
    const reference = await context.newPage()
    await reference.goto(web + '/reference.html')
    await reference.evaluate(theme => document.documentElement.dataset.theme = theme, theme)
    assert.deepEqual(await style(page.locator('.hero .button').first()), await style(reference.locator('#primary')), `${theme}: website button matches DS`)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await page.screenshot({ path: path.join(output, `website-${theme}.png`), fullPage: true })
    await page.locator('[data-theme-toggle]').click()
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme === 'dark' ? 'light' : 'dark')
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'website mobile overflow')
    await page.screenshot({ path: path.join(output, `website-mobile-${theme}.png`), fullPage: true })
    await context.close()
  }
  assert.deepEqual(errors, [])
  console.log('PASS contributor menu, collapsed navigation, login, website desktop/mobile and theme switching; no runtime errors')
} finally {
  await browser.close()
  server.close()
}
