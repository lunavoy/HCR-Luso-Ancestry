import { useCallback, useEffect, useRef, useState } from 'react'
import { getPageDraft, removePageDraft, savePageDraft, type PageDraft } from '../services/pageDrafts'
import type { Annotation, Page } from '../types/domain'

export function usePageRecovery(input: {
  userId?: string; page?: Page; annotations: Annotation[]; ready: boolean
  pendingText?: { lineId: string; text: string }
  baseline: () => string | undefined
  fingerprint: (annotations: Annotation[]) => string
  rebase?: (draft: PageDraft, current: Annotation[]) => Annotation[]
  onRestore: (draft: PageDraft) => void
}) {
  const [candidate,setCandidate] = useState<PageDraft>()
  const [status,setStatus] = useState<'checking'|'clean'|'protected'|'saving'|'unavailable'>('checking')
  const [checked,setChecked] = useState('')
  const [conflict,setConflict] = useState(false)
  const key = `${input.userId}:${input.page?.id}`
  const latest = useRef(input); latest.current = input
  const saveLatest = useCallback(async () => {
    const value = latest.current
    if (!value.ready || !value.userId || !value.page || checked !== `${value.userId}:${value.page.id}` || candidate) return
    const baseline = value.baseline()
    if (!baseline) return
    const annotations = value.pendingText ? value.annotations.map(a => a.id === value.pendingText!.lineId && value.pendingText!.text !== (a.correctedText ?? a.predictedText ?? '')
      ? {...a,correctedText:value.pendingText!.text,status:'in_review' as const} : a) : value.annotations
    const dirty = value.fingerprint(annotations) !== baseline
    try {
      // A transient clean render (mount/blur/teardown) must never erase a
      // previous unsent draft. Deletion requires a server acknowledgement or
      // the explicit discard action below.
      if (!dirty) { setStatus('clean'); return }
      setStatus(previous => previous === 'protected' ? previous : 'saving')
      await savePageDraft({ userId:value.userId,pageId:value.page.id,documentId:value.page.documentId,
        savedAt:new Date().toISOString(),baseFingerprint:baseline,annotations })
      setStatus('protected')
    } catch { setStatus('unavailable') }
  }, [checked,candidate])
  useEffect(() => {
    if (!input.ready || !input.userId || !input.page) return
    let live = true
    setStatus('checking'); setCandidate(undefined); setConflict(false)
    void getPageDraft(input.userId,input.page.id).then(draft => {
      if (!live) return
      if (draft) {
        const value = latest.current
        const same = value.fingerprint(draft.annotations) === value.fingerprint(value.annotations)
        if (!same) {
          setCandidate(draft)
          setConflict(draft.baseFingerprint !== value.fingerprint(value.annotations))
        } else {
          void removePageDraft(draft.userId,draft.pageId).catch(()=>{})
        }
      }
      setChecked(key); setStatus('clean')
    }).catch(() => { if (live) { setChecked(key); setStatus('unavailable') } })
    return () => { live = false }
  }, [key,input.ready])
  useEffect(() => {
    const timer = window.setTimeout(()=>void saveLatest(),350)
    return () => clearTimeout(timer)
  }, [input.annotations,input.pendingText,saveLatest])
  useEffect(() => {
    const flush = () => { void saveLatest() }
    const hidden = () => { if (document.visibilityState === 'hidden') flush() }
    window.addEventListener('pagehide',flush); document.addEventListener('visibilitychange',hidden)
    return () => { flush(); window.removeEventListener('pagehide',flush); document.removeEventListener('visibilitychange',hidden) }
  }, [saveLatest])
  const hasConflict = conflict || Boolean(candidate && candidate.baseFingerprint !== input.fingerprint(input.annotations))
  let rebased: Annotation[] | undefined
  if (candidate && hasConflict && input.rebase) {
    try { rebased = input.rebase(candidate, input.annotations) } catch { /* Mantém a opção de baixar a cópia para conflitos reais. */ }
  }
  const restore = () => {
    if (candidate && (!hasConflict || rebased)) {
      input.onRestore(rebased ? { ...candidate, annotations: rebased } : candidate)
      setCandidate(undefined); setStatus('protected')
    }
  }
  const discard = async () => {
    if (!input.userId || !input.page) return
    try { await removePageDraft(input.userId,input.page.id); setCandidate(undefined); setStatus('clean') }
    catch { setStatus('unavailable') }
  }
  return { candidate: checked === key ? candidate : undefined, conflict:hasConflict && !rebased, status, restore, discard }
}
