import type { Page } from '../types/domain'

// Cache temporária de imagens no navegador (IMP-02/IMP-03).
// Os bytes ficam em IndexedDB — persistem entre sessões, no computador do
// utilizador — sem limpeza automática pelo aplicativo; o navegador pode removê-los por quota ou limpeza de dados. A exibição usa blob URLs
// resolvidas a partir da cache; o servidor nunca recebe os bytes no registo.

const DB_NAME = 'htr-image-cache'
const STORE = 'images'
const DB_VERSION = 2
const PREFERENCES = 'preferences'

export interface CachedImageRecord {
  pageId: string
  sha256?: string
  mimeType: string
  size: number
  savedAt: string
  origin: 'local' | 'remote'
  blob: Blob
}

export interface CachedImageInfo {
  pageId: string
  sha256?: string
  mimeType: string
  size: number
  savedAt: string
  origin: 'local' | 'remote'
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(PREFERENCES)) db.createObjectStore(PREFERENCES)
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'pageId' })
        }
      }
      request.onsuccess = () => {
        request.result.onversionchange = () => { request.result.close(); dbPromise = null }
        resolve(request.result)
      }
      request.onerror = () => reject(request.error ?? new Error('IndexedDB indisponível'))
      request.onblocked = () => reject(new Error('IndexedDB bloqueada por outra ligação'))
    })
    dbPromise.catch(() => { dbPromise = null })
  }
  return dbPromise
}

function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(db => new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(STORE, mode)
    const request = action(transaction.objectStore(STORE))
    transaction.oncomplete = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Falha na cache de imagens'))
    transaction.onerror = () => reject(transaction.error ?? new Error('Falha na cache de imagens'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Cache de imagens abortada'))
  }))
}

export async function cacheImage(
  pageId: string,
  blob: Blob,
  meta: { sha256?: string; origin: 'local' | 'remote' },
): Promise<void> {
  const record: CachedImageRecord = {
    pageId,
    sha256: meta.sha256,
    mimeType: blob.type || 'application/octet-stream',
    size: blob.size,
    savedAt: new Date().toISOString(),
    origin: meta.origin,
    blob,
  }
  if (meta.origin === 'remote') {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE, PREFERENCES], 'readwrite')
      const check = tx.objectStore(PREFERENCES).get(pageId)
      check.onsuccess = () => { if (!check.result) tx.objectStore(STORE).put(record) }
      tx.oncomplete = () => resolve()
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Falha na cache'))
    })
  } else await run('readwrite', store => store.put(record))
  // O blob pode ter sido substituído — a URL resolvida antiga fica inválida.
  revokeResolved(pageId)
}

export async function getCachedImage(pageId: string): Promise<CachedImageRecord | null> {
  const record = await run('readonly', store => store.get(pageId)) as CachedImageRecord | undefined
  return record ?? null
}

export async function getCachedBlob(pageId: string): Promise<Blob | null> {
  return (await getCachedImage(pageId))?.blob ?? null
}

export async function deleteCachedImage(pageId: string, expectedSha?: string): Promise<void> {
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE, PREFERENCES], 'readwrite')
    tx.objectStore(PREFERENCES).put(true, pageId)
    const lookup = tx.objectStore(STORE).get(pageId)
    lookup.onsuccess = () => {
      const hash = lookup.result?.sha256 || expectedSha
      if (hash) tx.objectStore(STORE).delete(`pending:${hash}`)
      tx.objectStore(STORE).delete(pageId)
    }
    tx.oncomplete = () => resolve()
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Falha ao remover cache'))
  })
  revokeResolved(pageId)
}

export async function listCachedImages(): Promise<CachedImageInfo[]> {
  const records = await run('readonly', store => store.getAll()) as CachedImageRecord[]
  return records.map(({ blob: _blob, ...info }) => info)
}

export async function clearImageCache(): Promise<void> {
  await run('readwrite', store => store.clear())
  for (const pageId of [...resolved.keys()]) revokeResolved(pageId)
}

// ---- Blob URLs resolvidas -------------------------------------------------
// Uma blob URL por página; revogada quando a entrada muda ou é apagada.

const resolved = new Map<string, { version: string; url: string }>()

function revokeResolved(pageId: string): void {
  const entry = resolved.get(pageId)
  if (entry) {
    URL.revokeObjectURL(entry.url)
    resolved.delete(pageId)
  }
}

export async function resolveCachedImageUrl(pageId: string): Promise<string> {
  const record = await getCachedImage(pageId)
  if (!record) {
    revokeResolved(pageId)
    return ''
  }
  const version = `${record.sha256 ?? ''}:${record.blob.size}:${record.savedAt}`
  const current = resolved.get(pageId)
  if (current?.version === version) return current.url
  revokeResolved(pageId)
  const url = URL.createObjectURL(record.blob)
  resolved.set(pageId, { version, url })
  return url
}

export function cachedImageUrlSync(pageId: string): string {
  return resolved.get(pageId)?.url ?? ''
}

export function revokeAllResolvedImageUrls(): void {
  for (const pageId of [...resolved.keys()]) revokeResolved(pageId)
}

// ---- Atalhos por página ----------------------------------------------------

export function pageNeedsBrowserBytes(page: Page): boolean {
  return page.byteLocation === 'browser' || !page.imageUrl
}

export async function resolvePageImage(page: Page): Promise<string> {
  try {
    if (page.byteLocation === 'remote' || pageNeedsBrowserBytes(page)) {
      let cached = await getCachedImage(page.id)
      if (!cached && page.sha256 && pageNeedsBrowserBytes(page)) {
        cached = await getCachedImage(`pending:${page.sha256}`)
        if (cached) await cacheImage(page.id, cached.blob, { origin: 'local', sha256: page.sha256 })
      }
      if (cached && (!page.sha256 || cached.sha256 === page.sha256)) return resolveCachedImageUrl(page.id)
    }
  } catch { /* Cache indisponível não deve impedir acesso aos metadados. */ }
  return pageNeedsBrowserBytes(page) ? '' : (page.sourceUrl || page.imageUrl)
}

export async function hydratePages(pages: Page[]): Promise<Page[]> {
  return Promise.all(pages.map(async page => ({ ...page, imageUrl: await resolvePageImage(page) })))
}

/** IMP-02: garante que a imagem remota fica na cache do navegador. */
export async function fetchRemoteIntoCache(pageId: string, url: string, expectedSha?: string): Promise<boolean> {
  try {
    if (!url || url.startsWith('blob:')) return false
    const db = await openDb()
    const disabled = await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(PREFERENCES, 'readonly')
      const req = tx.objectStore(PREFERENCES).get(pageId)
      tx.oncomplete = () => resolve(Boolean(req.result))
      tx.onabort = tx.onerror = () => reject(tx.error)
    })
    if (disabled) return false
    const cached = await getCachedImage(pageId)
    if (cached && (!expectedSha || cached.sha256 === expectedSha)) return true
    const response = await fetch(url)
    if (!response.ok) return false
    const blob = await response.blob()
    if (!blob.type.toLowerCase().startsWith('image/')) return false
    const sha256 = await sha256Hex(blob)
    if (expectedSha && expectedSha !== sha256) return false
    await cacheImage(pageId, blob, { origin: 'remote', sha256 })
    return true
  } catch {
    return false
  }
}

export async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}
