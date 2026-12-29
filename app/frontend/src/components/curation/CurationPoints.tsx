import { useCallback, useEffect, useRef, useState } from 'react'
import { findCurationItem, getCurationPage, type CurationPage } from '../../services/curationService'

// A nota de Segmentar mede o contorno. A leitura tem validação própria.
export function CurationPoints({ pageId, selectedId, refreshKey, dirty }: {
  pageId:string; selectedId?:string|null; refreshKey?:unknown; dirty:boolean
}) {
  const [data, setData] = useState<CurationPage>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const request = useRef(0)
  const load = useCallback(() => {
    // Só a resposta do pedido mais recente vale (troca de página, gravações seguidas).
    const version = ++request.current
    setLoading(true)
    getCurationPage(pageId).then(value => { if (version === request.current) { setData(value); setError('') } })
      .catch((reason: Error) => { if (version === request.current) setError(reason.message) })
      .finally(() => { if (version === request.current) setLoading(false) })
  }, [pageId])
  // Os pontos antigos ficam à vista enquanto os novos chegam; só a troca de página os apaga.
  useEffect(() => { setData(undefined) }, [pageId])
  useEffect(() => { load() }, [load, refreshKey])

  const found = data && findCurationItem(data, selectedId)
  if (error) return <small role="alert">{error}</small>
  if (loading || !data) return <small role="status">Calculando…</small>
  if (!found) return <small>{dirty?'Salve o contorno':'Selecione um item'}</small>
  const score = dirty ? 0 : Math.min(10, found.item.geometry_weight)
  return <span role="status" className={score===10?'badge success':'badge'}>
    {score===10?'Pronta para o treino':dirty?'Salvar alterações':'Falta confirmar o contorno'} · {score}/10
  </span>
}
