import { useEffect, useState } from 'react'
import { loadAvatar } from '../../services/profileService'

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  const letters = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] ?? '?').slice(0, 2)
  return letters.toUpperCase()
}

/**
 * Avatar do design system (17): foto circular com recorte central ou, sem foto,
 * iniciais — nunca uma imagem quebrada. A função vai em texto ao lado, não em cor.
 */
export function Avatar({ name, url, size = 'medium', decorative = true }: {
  name: string
  url: string | null
  size?: 'small' | 'medium' | 'large' | 'xl'
  /** Decorativo quando o nome já está escrito ao lado. */
  decorative?: boolean
}) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    setSrc(null)
    if (url) void loadAvatar(url).then(value => { if (alive) setSrc(value) })
    return () => { alive = false }
  }, [url])
  const className = `avatar ${size === 'medium' ? '' : size} ${src ? 'photo' : ''}`.trim()
  const label = decorative ? undefined : `Foto de ${name}`
  return <span className={className} role={decorative ? undefined : 'img'} aria-label={label} aria-hidden={decorative || undefined}>
    {src ? <img src={src} alt="" /> : initials(name)}
  </span>
}
