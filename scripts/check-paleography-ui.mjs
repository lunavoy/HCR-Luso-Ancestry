// Automated local UI test with isolated synthetic data; never contacts the remote database.
// npm install --prefix .tmp/paleography-qa --save-exact playwright@1.65.1
// With Vite running: node scripts/check-paleography-ui.mjs
import { chromium } from '../.tmp/paleography-qa/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { insertGlyphVertex, MAX_GLYPH_VERTICES, rectanglePoints, removeGlyphVertex, toPagePoint } from '../app/frontend/src/utils/paleographyGeometry.ts'

for (const scale of [.1, .5, 1, 4, 12]) {
  const offset = { x: -35, y: 47 }, origin = { x: 120, y: 80 }, point = { x: .4, y: .6 }
  const p = { x: (point.x*1000-origin.x)*scale+offset.x, y: (point.y*800-origin.y)*scale+offset.y }
  const result = toPagePoint(p, offset, scale, origin, 1000, 800)
  assert.ok(Math.abs(result.x-point.x) < 1e-12 && Math.abs(result.y-point.y) < 1e-12)
}
assert.deepEqual(rectanglePoints({ x: .6, y: .8 }, { x: .1, y: .2 })[0], { x: .1, y: .2 })
const corners = rectanglePoints({ x: .1, y: .2 }, { x: .6, y: .8 })
const added = insertGlyphVertex(corners, 3)
assert.equal(added.length, 5)
assert.deepEqual(added[4], { x: .1, y: .5 }) // The closing edge also accepts points.
assert.deepEqual(removeGlyphVertex(added, 4), corners)
const triangle = removeGlyphVertex(corners, 0)
assert.equal(removeGlyphVertex(triangle, 0), triangle)
assert.equal(corners.length, 4) // Geometry edits never mutate stored annotations.
const limit = Array.from({ length: MAX_GLYPH_VERTICES }, () => ({ x: .1, y: .1 }))
assert.equal(insertGlyphVertex(limit, 0), limit)
console.log('PASS page coordinates remain invariant under zoom and translation')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, hasTouch: true })
  const userId = '55555555-5555-5555-5555-555555555555'
  const pageId = '11111111-1111-1111-1111-111111111111', docId = '77777777-7777-7777-7777-777777777777'
  const lineId = '22222222-2222-2222-2222-222222222222'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="500"><rect width="1000" height="500" fill="#f2e6c9"/><text x="100" y="230" font-size="50" font-family="cursive" font-style="italic" fill="#51402d">Aos vinte dias do mês de janeiro</text></svg>`
  const imageUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  const row = { id: pageId, document_id: docId, digital_order: 1, original_filename: 'linha-sintetica.svg',
    image_url: imageUrl, byte_location: 'storage', sha256: 'a'.repeat(64), width_px: 1000, height_px: 500 }
  const document = { id: docId, collection_id: 'c', title: 'Livro de teste paleográfico', record_type: 'batismo', page_ids: [pageId] }
  const user = { id: userId, email: 'paleography-test@example.invalid', app_metadata: {}, user_metadata: {}, aud: 'authenticated', created_at: new Date().toISOString() }
  const token = `e30.${Buffer.from(JSON.stringify({ sub: userId, exp: Math.floor(Date.now()/1000)+3600 })).toString('base64url')}.signature`
  await context.addInitScript(({ token, user }) => localStorage.setItem('sb-paleography-test-auth-token', JSON.stringify({
    access_token: token, refresh_token: 'test-refresh', expires_in: 3600, expires_at: Math.floor(Date.now()/1000)+3600, token_type: 'bearer', user,
  })), { token, user })
  await context.route('https://paleography-test.supabase.co/**', route => route.fulfill({ json: { user } }))
  const page = await context.newPage()
  const errors = [], calls = []
  page.on('pageerror', error => errors.push(error.message))
  let glyph
  const savedGlyphs = new Map()
  await context.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    calls.push([request.method(), path])
    if (path === '/api/auth/config') return route.fulfill({ json: { url: 'https://paleography-test.supabase.co', publishableKey: 'sb_publishable_test' } })
    if (path === '/api/workspace') return route.fulfill({ json: { documents: [document], collections: [], pages: [row] } })
    if (path === `/api/pages/${pageId}`) return route.fulfill({ json: row })
    if (path === `/api/documents/${docId}/pages`) return route.fulfill({ json: [row] })
    if (path === `/api/pages/${pageId}/annotations`) return route.fulfill({ json: [{ id: lineId, type: 'line', page_id: pageId,
      polygon: [[90,170], [880,170], [880,240], [90,240]], reading_order: 1, predicted_text: 'Aos vinte dias do mês de janeiro' }] })
    if (path === `/api/paleography/pages/${pageId}/glyphs`) return route.fulfill({ json: [...savedGlyphs.values()] })
    if (path === '/api/paleography/annotations' && request.method() === 'POST') {
      const body = request.postDataJSON()
      assert.equal(body.source_sha256, row.sha256)
      assert.equal(body.line_id, lineId)
      assert.ok(['a', 's'].includes(body.label.character))
      assert.ok(body.geometry.points.every(p => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1))
      assert.ok(body.geometry.strokes.length > 0)
      glyph = { ...body, id: `44444444-4444-4444-4444-${String(savedGlyphs.size+1).padStart(12, '0')}`, page_id: pageId, created_by: userId, revision: 1,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(), status: 'draft', images: [],
        source_snapshot: { document_id: docId, line_id: lineId, transcriptions: [{ id: 't', text: 'Aos vinte…', source: 'htr', model_name: 'modelo-teste' }] } }
      savedGlyphs.set(glyph.id, glyph)
      return route.fulfill({ status: 201, json: glyph })
    }
    if (path.endsWith('/process')) {
      glyph = savedGlyphs.get(path.split('/').at(-2))
      glyph = { ...glyph, revision: glyph.revision+1, images: [{ id: 'crop', kind: 'original', url: imageUrl }] }
      savedGlyphs.set(glyph.id, glyph)
      return route.fulfill({ json: glyph })
    }
    if (path.endsWith('/validate')) {
      glyph = savedGlyphs.get(path.split('/').at(-2))
      assert.equal(request.postDataJSON().expected_revision, glyph.revision)
      glyph = { ...glyph, revision: glyph.revision+1, status: 'validated' }
      savedGlyphs.set(glyph.id, glyph)
      return route.fulfill({ json: glyph })
    }
    if (path.endsWith('/history')) {
      const entry = savedGlyphs.get(path.split('/').at(-2))
      return route.fulfill({ json: [{ revision: entry.revision, operation: 'validate', changed_by: userId, changed_at: entry.updated_at, snapshot: { glyph: entry, label: entry.label } }] })
    }
    if (request.method() === 'DELETE') { savedGlyphs.delete(path.split('/').at(-1)); glyph = undefined; return route.fulfill({ status: 204 }) }
    return route.fulfill({ status: 404, json: { detail: `Unexpected test request: ${path}` } })
  })
  await page.goto(`http://127.0.0.1:5173/paleography/${pageId}`)
  await page.getByRole('heading', { name: 'Verificação de caracteres' }).waitFor()
  await page.getByRole('heading', { name: 'Identificação paleográfica' }).waitFor()
  const canvas = page.locator('.glyph-canvas canvas')
  await canvas.waitFor()
  await page.waitForFunction(() => !document.querySelector('.glyph-image-status'))
  let rect = await canvas.boundingBox()
  await page.mouse.move(rect.x+80, rect.y+65); await page.mouse.down(); await page.mouse.move(rect.x+130, rect.y+115, { steps: 10 }); await page.mouse.up()
  await page.getByRole('button', { name: 'Traços', exact: true }).click()
  await canvas.scrollIntoViewIfNeeded(); rect = await canvas.boundingBox()
  await page.mouse.move(rect.x+95, rect.y+75); await page.mouse.down(); await page.mouse.move(rect.x+110, rect.y+105, { steps: 8 }); await page.mouse.up()
  await page.getByLabel('Estado da leitura').selectOption('identified')
  await page.getByLabel('Caractere ou sequência').fill('a')
  await page.getByLabel('Categoria').selectOption('letter')
  await page.getByLabel('Variante gráfica').fill('Cursiva 01')
  await page.getByRole('button', { name: 'Salvar anotação', exact: true }).click()
  await page.getByText('Anotação salva. Confira a evidência visual antes de validar.').waitFor()
  await page.getByRole('button', { name: 'Validar identificação', exact: true }).click()
  await page.getByText('Revisão humana validada.').waitFor()
  // Regression: a validated rectangle must not intercept a new, fully contained glyph.
  const firstValidated = structuredClone(glyph)
  await page.getByRole('button', { name: 'Traços', exact: true }).click()
  await page.getByRole('button', { name: 'Novo caractere', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: 'Retângulo', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByLabel('Caractere ou sequência').inputValue(), '')
  await canvas.scrollIntoViewIfNeeded(); rect = await canvas.boundingBox()
  await page.mouse.move(rect.x+90, rect.y+75); await page.mouse.down(); await page.mouse.move(rect.x+120, rect.y+105, { steps: 8 }); await page.mouse.up()
  assert.equal(await page.getByLabel('Caractere ou sequência').inputValue(), '')
  assert.equal(await page.getByRole('heading', { name: 'Alterações não salvas' }).count(), 0)
  await page.getByRole('button', { name: 'Traços', exact: true }).click()
  await canvas.scrollIntoViewIfNeeded(); rect = await canvas.boundingBox()
  await page.mouse.move(rect.x+98, rect.y+82); await page.mouse.down(); await page.mouse.move(rect.x+110, rect.y+98, { steps: 8 }); await page.mouse.up()
  assert.equal(await page.getByRole('heading', { name: 'Alterações não salvas' }).count(), 0)
  // A rectangle becomes an editable polygon without losing its auxiliary strokes.
  await page.getByRole('button', { name: 'Editar vértices', exact: true }).click()
  assert.equal(await page.getByLabel('Quantidade de vértices').textContent(), '4 vértices')
  await canvas.scrollIntoViewIfNeeded(); rect = await canvas.boundingBox()
  await page.mouse.click(rect.x+105, rect.y+75) // midpoint of the top edge
  assert.equal(await page.getByLabel('Quantidade de vértices').textContent(), '5 vértices')
  await page.mouse.move(rect.x+105, rect.y+75); await page.mouse.down(); await page.mouse.move(rect.x+105, rect.y+66, { steps: 6 }); await page.mouse.up()
  await page.mouse.click(rect.x+105, rect.y+66, { button: 'right' })
  assert.equal(await page.getByLabel('Quantidade de vértices').textContent(), '4 vértices')
  await page.touchscreen.tap(rect.x+90, rect.y+90) // midpoint on closing edge, touch adds exactly one
  assert.equal(await page.getByLabel('Quantidade de vértices').textContent(), '5 vértices')
  await page.getByLabel('Estado da leitura').selectOption('identified')
  await page.getByLabel('Caractere ou sequência').fill('s')
  await page.getByLabel('Categoria').selectOption('letter')
  await page.getByLabel('Variante gráfica').fill('Sobreposto 02')
  await page.getByRole('button', { name: 'Salvar anotação', exact: true }).click()
  await page.getByText('Anotação salva. Confira a evidência visual antes de validar.').waitFor()
  assert.equal(savedGlyphs.size, 2)
  assert.notEqual(glyph.id, firstValidated.id)
  assert.deepEqual(savedGlyphs.get(firstValidated.id), firstValidated)
  assert.ok(glyph.geometry.points.every(p => p.x > firstValidated.geometry.points[0].x && p.x < firstValidated.geometry.points[2].x
    && p.y > firstValidated.geometry.points[0].y && p.y < firstValidated.geometry.points[2].y))
  assert.equal(glyph.geometry.strokes.length, 1)
  assert.equal(glyph.geometry.kind, 'polygon')
  assert.equal(glyph.geometry.points.length, 5)
  const secondSaved = structuredClone(glyph)
  // Loading another annotation then returning preserves every added vertex.
  await page.locator('.glyph-list-item').filter({ hasText: 'Cursiva 01' }).click()
  await page.locator('.glyph-list-item').filter({ hasText: 'Sobreposto 02' }).click()
  await page.getByRole('button', { name: 'Editar vértices', exact: true }).click()
  assert.equal(await page.getByLabel('Quantidade de vértices').textContent(), '5 vértices')
  assert.deepEqual(savedGlyphs.get(secondSaved.id), secondSaved)
  console.log('PASS midpoint insertion, drag, right-click removal, touch insertion and saved polygon with more than four vertices')
  // Drawing polygons across both saved glyphs also must not select either one.
  await page.getByRole('button', { name: 'Novo caractere', exact: true }).click()
  await page.getByRole('button', { name: 'Polígono', exact: true }).click()
  await canvas.scrollIntoViewIfNeeded(); rect = await canvas.boundingBox()
  for (const [x,y] of [[95,80], [105,76], [115,82], [112,99], [97,98]]) await page.mouse.click(rect.x+x, rect.y+y)
  assert.equal(await page.getByLabel('Pontos do novo polígono').textContent(), '5 pontos')
  await page.mouse.click(rect.x+95, rect.y+80) // same completion gesture as the document viewer
  assert.equal(await page.getByLabel('Quantidade de vértices').textContent(), '5 vértices')
  assert.equal(await page.getByRole('heading', { name: 'Alterações não salvas' }).count(), 0)
  await page.getByRole('button', { name: 'Novo caractere', exact: true }).click()
  await page.getByRole('button', { name: 'Descartar e continuar', exact: true }).click()
  await page.getByRole('button', { name: 'Selecionar', exact: true }).click()
  await canvas.scrollIntoViewIfNeeded(); rect = await canvas.boundingBox()
  await page.mouse.click(rect.x+85, rect.y+70)
  assert.equal(await page.getByLabel('Variante gráfica').inputValue(), 'Cursiva 01')
  assert.equal(await page.getByRole('button', { name: 'Validar identificação', exact: true }).isDisabled(), true)
  await page.getByLabel('Outros contornos').uncheck()
  assert.equal(await page.getByLabel('Outros contornos').isChecked(), false)
  await page.getByLabel('Outros contornos').check()
  console.log('PASS overlapping rectangle, polygon and strokes create independent glyphs and preserve the validated character')
  await mkdir('.tmp/paleography-qa/results', { recursive: true })
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: '.tmp/paleography-qa/results/workbench.png', fullPage: true })
  await page.getByRole('button', { name: 'Ver procedência e histórico' }).click()
  await page.getByRole('heading', { name: 'Procedência e revisões' }).waitFor()
  await page.getByRole('button', { name: 'Fechar', exact: true }).click()
  await page.getByRole('button', { name: 'Excluir anotação', exact: true }).click()
  await page.getByRole('button', { name: 'Excluir', exact: true }).click()
  await page.getByText('Anotação excluída da lista ativa.').waitFor()
  // Polygon and navigation guards are exercised independently of persistence.
  await page.getByRole('button', { name: 'Polígono', exact: true }).click()
  await canvas.scrollIntoViewIfNeeded()
  rect = await canvas.boundingBox()
  for (const [x,y] of [[160,60], [200,60], [210,110], [170,100]]) await page.mouse.click(rect.x+x, rect.y+y)
  await page.keyboard.press('Enter')
  assert.equal(await page.getByLabel('Quantidade de vértices').textContent(), '4 vértices')
  await canvas.scrollIntoViewIfNeeded(); rect = await canvas.boundingBox()
  await page.mouse.click(rect.x+160, rect.y+60, { button: 'right' })
  assert.equal(await page.getByLabel('Quantidade de vértices').textContent(), '3 vértices')
  await page.mouse.click(rect.x+200, rect.y+60, { button: 'right' })
  assert.equal(await page.getByLabel('Quantidade de vértices').textContent(), '3 vértices')
  assert.equal(await page.getByRole('button', { name: 'Excluir vértice', exact: true }).isDisabled(), true)
  // New polygon drawing supports undo and cancel, and never edits the existing contour.
  await page.getByRole('button', { name: 'Polígono', exact: true }).click()
  await canvas.scrollIntoViewIfNeeded(); rect = await canvas.boundingBox()
  await page.mouse.click(rect.x+240, rect.y+60); await page.mouse.click(rect.x+270, rect.y+60)
  await page.keyboard.press('Backspace')
  assert.equal(await page.getByLabel('Pontos do novo polígono').textContent(), '1 pontos')
  await page.keyboard.press('Escape')
  assert.equal(await page.getByLabel('Pontos do novo polígono').textContent(), '0 pontos')
  await page.getByRole('button', { name: 'Editar vértices', exact: true }).click()
  assert.equal(await page.getByLabel('Quantidade de vértices').textContent(), '3 vértices')
  console.log('PASS free polygon creation, first-point/Enter completion, undo/cancel and minimum three vertices')
  await page.getByRole('button', { name: 'Novo caractere', exact: true }).click()
  await page.getByRole('heading', { name: 'Alterações não salvas' }).waitFor()
  await page.getByRole('button', { name: 'Continuar editando', exact: true }).click()
  await page.getByRole('button', { name: 'Ampliar zoom', exact: true }).click()
  await page.setViewportSize({ width: 720, height: 1000 })
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: '.tmp/paleography-qa/results/mobile.png', fullPage: true })
  assert.equal(errors.length, 0, errors.join('\n'))
  assert.ok(calls.some(([method,path]) => method === 'POST' && path.endsWith('/validate')))
  console.log('PASS contributor navigation, rectangle, strokes, crop, validation, history, deletion, polygon, unsaved changes and narrow viewport')
} finally { await browser.close() }
