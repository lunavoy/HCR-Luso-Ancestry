import type { Annotation } from '../types/domain'

export interface PageDraft {
  userId: string; pageId: string; documentId: string
  savedAt: string; baseFingerprint: string
  annotations: Annotation[]
}
const DB = 'luso-work-recovery'
let connection: Promise<IDBDatabase> | undefined
function open(): Promise<IDBDatabase> {
  connection ??= new Promise((resolve,reject) => {
    const request = indexedDB.open(DB,1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('drafts',{keyPath:['userId','pageId']})
      store.createIndex('userId','userId')
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Armazenamento local bloqueado por outra aba.'))
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); connection = undefined }
      resolve(request.result)
    }
  })
  return connection.catch(error => { connection = undefined; throw error })
}
const queues = new Map<string,Promise<unknown>>()
async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  return new Promise((resolve,reject) => {
    const transaction = db.transaction('drafts',mode)
    const request = action(transaction.objectStore('drafts'))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onerror = transaction.onabort = () => reject(transaction.error || request.error || new Error('Falha ao guardar o rascunho.'))
  })
}
function serialize<T>(userId: string,pageId: string,action:()=>Promise<T>): Promise<T> {
  const key = `${userId}:${pageId}`
  const operation = (queues.get(key) ?? Promise.resolve()).catch(()=>{}).then(action)
  queues.set(key,operation)
  void operation.finally(() => { if (queues.get(key) === operation) queues.delete(key) }).catch(()=>{})
  return operation
}
export const getPageDraft = (userId: string,pageId: string) => serialize(userId,pageId,() => run('readonly',s=>s.get([userId,pageId]))) as Promise<PageDraft | undefined>
export const savePageDraft = (draft: PageDraft) => serialize(draft.userId,draft.pageId,() => run('readwrite',s=>s.put(draft)))
export const removePageDraft = (userId: string,pageId: string) => serialize(userId,pageId,() => run('readwrite',s=>s.delete([userId,pageId])))
export const listPageDrafts = (userId: string) => run('readonly',s=>s.index('userId').getAll(userId)) as Promise<PageDraft[]>
export function downloadDraft(draft: PageDraft) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(draft,null,2)],{type:'application/json'}))
  const link = document.createElement('a')
  link.href = url; link.download = `rascunho-${draft.pageId}.json`; link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
