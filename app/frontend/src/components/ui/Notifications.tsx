import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { X } from 'lucide-react'

export interface Notice {
  id: string
  title: string
  body?: string
  tone?: 'success' | 'warning' | 'error' | 'info'
  /** Nível alcançado (videira, cacho, vinho): mostra o ícone do nível. */
  level?: string
  action?: { label: string; to: string }
}

interface NotificationContext { notify: (notice: Omit<Notice, 'id'> & { id?: string }) => void }
const Context = createContext<NotificationContext>({ notify: () => {} })

export const useNotifications = () => useContext(Context)

/** Avisos discretos no canto da tela. Cada aviso tem um id: repetir o mesmo id não duplica. */
export function NotificationProvider({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<Notice[]>([])
  const timers = useRef(new Map<string, number>())
  const dismiss = useCallback((id: string) => {
    setNotices(list => list.filter(n => n.id !== id))
    window.clearTimeout(timers.current.get(id))
    timers.current.delete(id)
  }, [])
  const notify = useCallback((notice: Omit<Notice, 'id'> & { id?: string }) => {
    const id = notice.id ?? `${Date.now()}-${Math.random()}`
    setNotices(list => [...list.filter(n => n.id !== id), { ...notice, id }].slice(-3))
    window.clearTimeout(timers.current.get(id))
    timers.current.set(id, window.setTimeout(() => dismiss(id), 3240))
  }, [dismiss])
  const value = useMemo(() => ({ notify }), [notify])
  return <Context.Provider value={value}>
    {children}
    <div className="notice-stack" role="status" aria-live="polite">
      {notices.map(notice => <article className="notice-card" data-tone={notice.tone} key={notice.id}>
        {notice.level && <span className="workspace-level-icon large" data-level={notice.level} aria-hidden="true" />}
        <div>
          <strong>{notice.title}</strong>
          {notice.body && <p>{notice.body}</p>}
          {notice.action && <Link className="notice-action" to={notice.action.to} onClick={() => dismiss(notice.id)}>{notice.action.label}</Link>}
        </div>
        <button type="button" className="notice-close" aria-label="Fechar aviso" onClick={() => dismiss(notice.id)}><X size={16} aria-hidden="true" /></button>
      </article>)}
    </div>
  </Context.Provider>
}

/** Preferência «Avisos de progresso» do perfil, espelhada neste navegador. */
export const notifyProgressKey = (userId: string) => `luso-notify-progress:${userId}`
export const progressNoticesEnabled = (userId: string) => readMark(notifyProgressKey(userId)) !== 'off'

/** Lê/grava um valor por usuário no navegador sem quebrar quando o armazenamento está bloqueado. */
export function readMark(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}
export function writeMark(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* armazenamento indisponível */ }
}
