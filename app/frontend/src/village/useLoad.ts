import { useEffect, useState } from 'react'

/** Carrega dados de um painel; refaz quando a chave muda. */
export function useLoad<T>(key: string | null, load: () => Promise<T>) {
  const [state, setState] = useState<{ key: string | null; data: T | null; error: string | null }>({ key: null, data: null, error: null })
  useEffect(() => {
    if (!key) return
    let alive = true
    load().then(data => alive && setState({ key, data, error: null }))
      .catch(err => alive && setState({ key, data: null, error: err instanceof Error ? err.message : 'Não foi possível carregar.' }))
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  const fresh = state.key === key
  return { data: fresh ? state.data : null, error: fresh ? state.error : null, loading: !fresh }
}
