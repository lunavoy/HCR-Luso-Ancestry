// Regression: a linked component must remain visible even when the semantic
// record ID differs from every physical fragment ID (or is on another page).
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' })
try {
  const { AnnotationTree } = await server.ssrLoadModule('/src/components/annotations/AnnotationTree.tsx')
  const base = { pageId: 'page', polygon: [], readingOrder: 1, status: 'pending' }
  const annotations = [
    { ...base, id: 'fragment-a', type: 'record', recordId: 'unit' },
    { ...base, id: 'fragment-b', type: 'record', recordId: 'unit' },
    { ...base, id: 'independent-note', type: 'region', recordId: 'unit', regionType: 'marginal_note' },
    { ...base, id: 'line', type: 'line', parentId: 'independent-note', recordId: 'unit', correctedText: 'Nota preservada' },
    { ...base, id: 'unassigned', type: 'region' },
    { ...base, id: 'other-page-component', type: 'region', recordId: 'remote-unit', regionType: 'signature' },
  ]
  const before = structuredClone(annotations)
  const html = renderToStaticMarkup(createElement(AnnotationTree, { annotations, onSelect() {} }))
  assert.ok(html.includes('Nota preservada'), 'linked independent region and its lines must stay visible')
  assert.ok(html.includes('fragment-a') && html.includes('fragment-b'), 'each physical fragment must be shown')
  assert.ok(html.includes('Unidade documental: remote-unit'), 'cross-page link must not hide the component')
  assert.ok(html.includes('Sem vínculo documental confirmado'), 'unassigned regions must remain visible')
  assert.deepEqual(annotations, before, 'presentation must preserve physical data and links')
  console.log('Document semantics: physical tree regression passed.')
} finally {
  await server.close()
}
