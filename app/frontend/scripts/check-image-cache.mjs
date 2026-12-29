import assert from 'node:assert/strict'
import { indexedDB, IDBObjectStore } from 'fake-indexeddb'
import { createServer } from 'vite'
globalThis.indexedDB = indexedDB
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' })
try {
  const cache = await server.ssrLoadModule('/src/services/imageCache.ts')
  const blob = new Blob(['original image bytes'], { type: 'image/jpeg' })
  const hash = await cache.sha256Hex(blob)
  await cache.cacheImage('local', blob, { origin: 'local', sha256: hash })
  assert.ok((await cache.resolvePageImage({ id: 'local', byteLocation: 'browser', imageUrl: '', sha256: hash })).startsWith('blob:'))
  console.log('PASS local image resolves from committed cache')
  // IDB request succeeds, then transaction aborts: must reject the save.
  const put = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function(...args) {
    const request = put.apply(this,args)
    if (args[0]?.pageId === 'abort') request.addEventListener('success', () => this.transaction.abort())
    return request
  }
  await assert.rejects(() => cache.cacheImage('abort', blob, { origin: 'local' }))
  IDBObjectStore.prototype.put = put
  assert.equal(await cache.getCachedBlob('abort'), null)
  console.log('PASS transaction abort after request success rejects save')
  await cache.cacheImage(`pending:${hash}`, blob, { origin:'local', sha256:hash })
  const recovered = await cache.resolvePageImage({ id:'recovered', byteLocation:'browser', imageUrl:'', sha256:hash })
  assert.ok(recovered.startsWith('blob:'))
  await cache.deleteCachedImage('recovered', hash)
  assert.equal(await cache.getCachedBlob(`pending:${hash}`), null)
  assert.equal(await cache.resolvePageImage({ id:'recovered', byteLocation:'browser', imageUrl:'', sha256:hash }), '')
  console.log('PASS recovery after lost response; explicit removal also removes recovery copy')
  await cache.cacheImage('remote',blob,{origin:'remote',sha256:hash})
  const remote={id:'remote',byteLocation:'remote',imageUrl:'https://unavailable.test/i',sourceUrl:'https://unavailable.test/i',sha256:hash}
  globalThis.fetch=async()=>{throw new Error('offline')}
  assert.ok((await cache.resolvePageImage(remote)).startsWith('blob:'))
  assert.equal(await cache.fetchRemoteIntoCache('remote',remote.sourceUrl,hash),true)
  await cache.deleteCachedImage('remote')
  let fetched=0
  globalThis.fetch=async()=>{fetched++;return new Response(blob)}
  assert.equal(await cache.fetchRemoteIntoCache('remote',remote.sourceUrl,hash),false)
  assert.equal(fetched,0)
  assert.equal(await cache.resolvePageImage(remote),remote.sourceUrl)
  console.log('PASS offline remote display and durable manual opt-out')
  let respond
  globalThis.fetch=()=>new Promise(resolve=>{respond=resolve})
  const pending=cache.fetchRemoteIntoCache('race','https://source.test/image')
  while(!respond) await new Promise(resolve=>setImmediate(resolve))
  await cache.deleteCachedImage('race')
  respond(new Response(blob))
  await pending
  assert.equal(await cache.getCachedBlob('race'),null)
  console.log('PASS in-flight fetch cannot undo manual removal')
  globalThis.fetch=async()=>new Response(blob)
  assert.equal(await cache.fetchRemoteIntoCache('mismatch','https://source.test/image','0'.repeat(64)),false)
  assert.equal(await cache.getCachedBlob('mismatch'),null)
  console.log('PASS remote fingerprint mismatch never enters cache')
} finally { await server.close() }
