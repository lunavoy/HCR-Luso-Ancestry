import { useCallback, useMemo, useState } from 'react'
import type { Point } from '../../types/domain'
import '../../pages/mission.css'

/** Recorte de um contorno da página, ampliado (usa a imagem original). */
export function PolygonCrop({ src, polygon, maxHeight = 260, className = '', size }: { src: string; polygon: Point[]; maxHeight?: number; className?: string; size?: { w: number; h: number } }) {
  // As coordenadas do contorno seguem as dimensões registradas da página, não as do arquivo servido.
  const [loaded, setLoaded] = useState<{ w: number; h: number }>()
  const natural = size?.w && size?.h ? (loaded ? size : undefined) : loaded
  const box = useMemo(() => {
    const xs = polygon.map(p => p.x), ys = polygon.map(p => p.y)
    const pad = 6
    return { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, w: Math.max(...xs) - Math.min(...xs) + pad * 2, h: Math.max(...ys) - Math.min(...ys) + pad * 2 }
  }, [polygon])
  const [width, setWidth] = useState(0)
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(node)
  }, [])
  const scale = width && box.w ? Math.min(width / box.w, maxHeight / box.h) : 0
  return <div ref={ref} className={`mission-crop ${className}`} style={{ height: scale ? box.h * scale : 80 }}>
    <img src={src} alt="" onLoad={event => setLoaded({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })}
      style={natural && scale ? { width: natural.w * scale, height: natural.h * scale, left: (width - box.w * scale) / 2 - box.x * scale, top: -box.y * scale } : { opacity: 0 }} />
  </div>
}
