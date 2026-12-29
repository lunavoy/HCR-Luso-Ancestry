import type { Glyph, GlyphGeometry, GlyphRevision, PaleographicLabel } from '../types/paleography'
import { requestApi } from './dataService'
import { getCachedImage } from './imageCache'

const root = '/paleography'
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
export const paleography = {
  async listPage(pageId: string): Promise<Glyph[]> {
    const result: Glyph[] = []
    for (let offset = 0; ; offset += 100) {
      const batch = await requestApi(`${root}/pages/${pageId}/glyphs?offset=${offset}`) as Glyph[]
      result.push(...batch)
      if (batch.length < 100) return result
    }
  },
  create: (lineId: string, wordId: string | null, sha256: string, geometry: GlyphGeometry, label: PaleographicLabel): Promise<Glyph> =>
    requestApi(`${root}/annotations`, json('POST', { line_id: lineId, word_id: wordId, source_sha256: sha256, geometry, label })),
  update: (glyph: Glyph, wordId: string | null, geometry: GlyphGeometry, label: PaleographicLabel): Promise<Glyph> =>
    requestApi(`${root}/annotations/${glyph.id}`, json('PATCH', { expected_revision: glyph.revision, word_id: wordId, geometry, label })),
  async process(glyph: Glyph): Promise<Glyph> {
    const form = new FormData()
    form.set('expected_revision', String(glyph.revision))
    const cached = await getCachedImage(glyph.page_id).catch(() => undefined)
    if (cached && cached.sha256 === glyph.source_sha256) form.set('file', cached.blob, 'original')
    return requestApi(`${root}/glyphs/${glyph.id}/process`, { method: 'POST', body: form })
  },
  validate: (glyph: Glyph): Promise<Glyph> => requestApi(`${root}/glyphs/${glyph.id}/validate`, json('POST', { expected_revision: glyph.revision })),
  remove: (glyph: Glyph): Promise<void> => requestApi(`${root}/annotations/${glyph.id}?expected_revision=${glyph.revision}`, { method: 'DELETE' }),
  history: (glyph: Glyph): Promise<GlyphRevision[]> => requestApi(`${root}/annotations/${glyph.id}/history`),
}
