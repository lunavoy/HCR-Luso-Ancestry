// npm install --prefix .tmp/paleography-qa --save-exact @electric-sql/pglite@0.5.17
// node scripts/check-paleography-db.mjs .tmp/paleography-qa/node_modules/@electric-sql/pglite/dist/index.js
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const { PGlite } = await import(pathToFileURL(process.argv[2]).href)
const db = new PGlite()
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.images(id uuid primary key, sha256 text);
    create table public.face_captures(id uuid primary key, image_id uuid references images(id));
    create table public.regions(id uuid primary key, capture_id uuid references face_captures(id));
    create table public.lines(id uuid primary key, region_id uuid references regions(id), polygon jsonb);
    create table public.words(id uuid primary key, line_id uuid references lines(id) on delete cascade);
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, allowed_mime_types text[]);
    grant select on public.images, public.face_captures, public.regions, public.lines, public.words to service_role;
  `)
  await db.exec(await readFile(new URL('../supabase/migrations/040_paleography.sql', import.meta.url), 'utf8'))
  const page = '11111111-1111-1111-1111-111111111111', line = '22222222-2222-2222-2222-222222222222'
  const word = '33333333-3333-3333-3333-333333333333', id = '44444444-4444-4444-4444-444444444444'
  const actor = '55555555-5555-5555-5555-555555555555'
  const linePolygon = [[0, 0], [100, 0], [100, 100], [0, 100]]
  await db.query('insert into images values ($1, $2)', [page, 'a'.repeat(64)])
  await db.query('insert into face_captures values ($1, $1)', [page])
  await db.query('insert into regions values ($1, $1)', [page])
  await db.query('insert into lines values ($1,$2,$3)', [line, page, linePolygon])
  await db.query('insert into words values ($1, $2)', [word, line])
  const geometry = { kind: 'rectangle', points: [{ x: .1, y: .1 }, { x: .2, y: .1 }, { x: .2, y: .2 }, { x: .1, y: .2 }], strokes: [] }
  const label = { character: '', unicode: [], reading: 'unknown', category: 'unknown', variant: '', position: 'unknown', legibility: 'unknown', notes: '' }
  const payload = { id, page_id: page, line_id: line, word_id: word, source_sha256: 'a'.repeat(64), image_width: 100, image_height: 100,
    source_snapshot: { line_id: line, line_polygon: linePolygon, transcriptions: [{ text: 'HTR hypothesis', source: 'htr' }] }, geometry, label }
  const call = async (operation, body, revision = null) => (await db.query('select public.save_paleographic_annotation($1,$2,$3,$4) as revision', [operation, body, actor, revision])).rows[0].revision
  const state = async () => (await db.query('select * from glyphs where id=$1', [id])).rows[0]
  await db.exec('set role service_role')
  await assert.rejects(() => call('create', { ...payload, source_sha256: 'c'.repeat(64) }), /Origem alterada/)
  assert.equal(await call('create', payload), 1)
  assert.equal((await state()).line_id, line)
  await assert.rejects(() => call('validate', { id }, 1), /Recorte original/)
  assert.equal((await state()).revision, 1)
  assert.equal(await call('update', { id, geometry, label: { ...label, character: 'ſ', unicode: ['U+017F'], reading: 'identified' }, word_id: word }, 1), 2)
  await assert.rejects(() => call('update', { id, geometry, label }, 1), /desatualizada/)
  const crop = { kind: 'original', storage_path: 'p/g/original.png', sha256: 'b'.repeat(64), width: 10, height: 10, pixel_bounds: [10,10,20,20] }
  assert.equal(await call('process', { id, images: [crop] }, 2), 3)
  assert.equal(await call('validate', { id }, 3), 4)
  assert.equal((await state()).status, 'validated')
  await assert.rejects(() => db.query('update glyph_revision_history set changed_by=$1 where glyph_id=$2', [actor, id]), /permission denied/)
  await db.exec('reset role')
  await db.query('update lines set polygon=$1 where id=$2', [[[0,0],[99,0],[99,99],[0,99]], line])
  await db.exec('set role service_role')
  await assert.rejects(() => call('validate', { id }, 4), /Origem alterada/)
  assert.equal((await state()).revision, 4)
  await db.exec('reset role')
  await db.query('update lines set polygon=$1 where id=$2', [linePolygon, line])
  await db.exec('set role service_role')
  console.log('PASS create, update, process, validate and optimistic revisions with backend role')
  const changed = { ...geometry, points: geometry.points.map(p => ({ x: p.x+.1, y: p.y })) }
  await call('update', { id, geometry: changed, label, word_id: null }, 4)
  assert.equal((await state()).status, 'draft')
  assert.equal((await db.query('select count(*)::int n from glyph_images where is_current')).rows[0].n, 0)
  assert.equal((await db.query('select count(*)::int n from glyph_images')).rows[0].n, 1)
  console.log('PASS geometry edits invalidate crops and validation while preserving old files')
  await assert.rejects(() => call('update', { id, geometry, label: { ...label, reading: 'identified' } }, 5))
  assert.equal((await state()).revision, 5)
  assert.equal((await db.query('select count(*)::int n from glyph_revision_history')).rows[0].n, 5)
  console.log('PASS constraint failure rolls back complete aggregate and history')
  await db.exec('reset role')
  await db.query('delete from lines where id=$1', [line])
  assert.equal((await state()).line_id, null)
  assert.equal((await state()).source_snapshot.line_id, line)
  assert.equal((await db.query('select count(*)::int n from glyph_annotations')).rows[0].n, 1)
  console.log('PASS line removal preserves glyph identity, geometry, crops and source snapshot')
  await db.exec('set role service_role')
  await call('delete', { id }, 5)
  assert.ok((await state()).deleted_at)
  assert.equal((await db.query('select count(*)::int n from glyph_revision_history')).rows[0].n, 6)
  await db.exec('reset role')
  const rights = (await db.query("select has_function_privilege('anon','public.save_paleographic_annotation(text,jsonb,uuid,integer)','execute') anon, has_function_privilege('authenticated','public.save_paleographic_annotation(text,jsonb,uuid,integer)','execute') authenticated")).rows[0]
  assert.deepEqual(rights, { anon: false, authenticated: false })
  assert.equal((await db.query('select public from storage.buckets where id=\'paleography\'')).rows[0].public, false)
  await db.exec('set role authenticated')
  await assert.rejects(() => db.query('select * from glyphs'), /permission denied/)
  console.log('PASS soft deletion, audit, private bucket and rejection of direct client access')
} finally { await db.close() }
