import { useEffect, useState } from 'react'
import type { Annotation, Page } from '../../types/domain'
import { apiDataService } from '../../services/dataService'
import { annotationDisplayLabel } from '../../utils/format'

export function RegionContinuation({ annotation, pages, local, onChange }: {
  annotation: Annotation; pages: Page[]; local: Annotation[]
  onChange: (previous: Annotation | null) => void
}) {
  const [imageId, setImageId] = useState(annotation.pageId)
  const [parts, setParts] = useState<Annotation[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    let cancelled = false
    setError('')
    if (imageId === annotation.pageId) { setParts(local); setLoading(false); return }
    setParts([]); setLoading(true)
    apiDataService.listAnnotations(imageId).then(rows => { if (!cancelled) setParts(rows) })
      .catch(() => { if (!cancelled) setError('Não foi possível carregar os trechos. Escolha a imagem novamente.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [imageId, annotation.pageId, local])
  const options = parts.filter(p => p.id !== annotation.id && p.type === annotation.type &&
    p.regionType === annotation.regionType && (p.recordId || p.type === 'record'))
  return <fieldset className="transcription-field">
    <legend>Este trecho continua outro?</legend>
    <p>Use para o mesmo texto principal ou a mesma nota que começou em outro lugar. Os contornos ficam separados, mas pertencem ao mesmo registro.</p>
    <label>Onde está a parte anterior?<select value={imageId} onChange={e => setImageId(e.target.value)}>
      {pages.map(p => <option value={p.id} key={p.id}>Imagem {p.pageNumber}{p.id === annotation.pageId ? ' — esta imagem, inclusive a outra página do livro aberto' : ''}</option>)}
    </select></label>
    {loading ? <p>Carregando trechos…</p> : <label>Escolha a parte anterior<select value={annotation.continuesRegionId ?? ''} onChange={e => onChange(options.find(p => p.id === e.target.value) ?? null)}>
      <option value="">Não é continuação</option>
      {annotation.continuesRegionId && !options.some(p => p.id === annotation.continuesRegionId) && <option value={annotation.continuesRegionId}>Parte anterior já vinculada</option>}
      {options.map(p => <option key={p.id} value={p.id}>{annotationDisplayLabel(p)} · trecho {p.readingOrder} · {p.id.slice(0, 8)}</option>)}
    </select></label>}
    {error && <p role="alert">{error}</p>}
    <small>Escolher uma parte confirma que é o mesmo registro. Não cria outro batismo. Retirar a continuação mantém a associação ao registro.</small>
  </fieldset>
}
