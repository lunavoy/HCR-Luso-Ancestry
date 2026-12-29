import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useSession } from '../auth/AuthProvider'
import { getContributions, mergeVisits, readPendingVisits, readVisits, saveVisit, storePendingVisits, storeVisits } from '../../services/contributionService'
import type { ContributionSummary, ContributionVisit } from '../../types/contributions'

interface ContributionContextValue {
  visits: ContributionVisit[]
  summary?: ContributionSummary
  loading: boolean
  error?: string
  syncNotice?: string
  refresh: () => Promise<void>
  visit: (entry: Omit<ContributionVisit, 'openedAt'>) => void
}
const Context = createContext<ContributionContextValue | null>(null)
export function useContributions() {
  const context = useContext(Context)
  if (!context) throw new Error('O painel de contribuições precisa de uma sessão autenticada.')
  return context
}
export function ContributionProvider({ children }: { children: ReactNode }) {
  const userId = useSession()!.user.id
  return <UserContributions key={userId} userId={userId}>{children}</UserContributions>
}
function UserContributions({ userId, children }: { userId: string; children: ReactNode }) {
  const [visits, setVisits] = useState(() => readVisits(userId))
  const visitsRef = useRef(visits)
  const [summary, setSummary] = useState<ContributionSummary>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [syncNotice, setSyncNotice] = useState<string>()
  const pending = useRef(new Map<string, ContributionVisit>())
  const active = useRef(true)
  const busy = useRef(false)
  const flush = useCallback(async () => {
    if (!navigator.onLine || busy.current || !pending.current.size) return
    busy.current = true
    try {
      for (const [pageId, entry] of pending.current) {
        try { await saveVisit(entry) }
        catch (error) {
          if ((error as {status?:number}).status === 404) { pending.current.delete(pageId); storePendingVisits(userId, pending.current.keys()); continue }
          throw error
        }
        if (!active.current) return
        if (pending.current.get(pageId) === entry) pending.current.delete(pageId)
        storePendingVisits(userId, pending.current.keys())
      }
      if (active.current) setSyncNotice(undefined)
    } catch {
      if (active.current) setSyncNotice('A retomada está guardada neste navegador. A sincronização com sua conta está indisponível e será tentada novamente.')
    } finally { busy.current = false }
  }, [userId])
  const refresh = useCallback(async () => {
    setLoading(true); setError(undefined)
    try {
      const result = await getContributions()
      if (!active.current) return
      setSummary(result)
      const merged = mergeVisits(visitsRef.current, result.visits)
      visitsRef.current = merged; setVisits(merged); storeVisits(userId,merged)
      if (!result.historyAvailable) setSyncNotice('Histórico guardado neste navegador. A sincronização entre dispositivos ainda não está habilitada.')
    } catch (reason) {
      if (active.current) setError(reason instanceof Error ? reason.message : 'Não foi possível carregar o progresso confirmado.')
    } finally { if (active.current) setLoading(false) }
  }, [userId])
  const visit = useCallback((entry: Omit<ContributionVisit,'openedAt'>) => {
    const next = { ...entry, openedAt: new Date().toISOString() }
    const merged = mergeVisits(visitsRef.current,[next])
    visitsRef.current = merged; setVisits(merged)
    if (!storeVisits(userId,merged)) setSyncNotice('O navegador não permitiu guardar sua posição. Mantenha a conexão para sincronizar com sua conta.')
    pending.current.set(entry.pageId,next)
    storePendingVisits(userId, pending.current.keys())
  }, [userId])
  useEffect(() => {
    active.current = true
    // Retry only visits that never reached the server (e.g. a previous offline
    // session), keeping their actual access times. Synced visits are not resent.
    const unsynced = readPendingVisits(userId)
    for (const entry of visitsRef.current) if (unsynced.has(entry.pageId)) pending.current.set(entry.pageId,entry)
    storePendingVisits(userId, pending.current.keys())
    void flush()
    const timer = window.setInterval(() => { void flush() }, 5000)
    const online = () => { void flush() }
    // Recompute aggregates when the panel opens, rather than scanning the
    // shared collection after every saved line while somebody is editing.
    const saved = () => { setSummary(undefined) }
    window.addEventListener('online',online)
    window.addEventListener('luso:contribution-saved',saved)
    return () => { active.current = false; clearInterval(timer); window.removeEventListener('online',online); window.removeEventListener('luso:contribution-saved',saved) }
  }, [flush,refresh,userId])
  return <Context.Provider value={{ visits, summary, loading, error, syncNotice, refresh, visit }}>{children}</Context.Provider>
}
