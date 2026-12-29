/** Formas dos níveis territoriais: distrito = pentágono, concelho = losango, freguesia = triângulo. */
export type PlaceLevel = 'distrito' | 'concelho' | 'freguesia'

const SHAPES: Record<PlaceLevel, string> = {
  distrito: '12,2.5 21.5,9.4 17.9,20.5 6.1,20.5 2.5,9.4',
  concelho: '12,2.5 21.5,12 12,21.5 2.5,12',
  freguesia: '12,3 21.5,20.5 2.5,20.5',
}
const NAMES: Record<PlaceLevel, string> = { distrito: 'Distrito', concelho: 'Concelho', freguesia: 'Freguesia' }

/** Nível a partir do `kind` de `places` (atual ou histórico). */
export function placeLevelOf(kind?: string | null): PlaceLevel | undefined {
  if (!kind) return undefined
  if (kind.startsWith('distrito') || kind === 'regiao_atual') return 'distrito'
  if (kind.startsWith('concelho')) return 'concelho'
  if (kind.startsWith('freguesia')) return 'freguesia'
  return undefined
}

export function PlaceLevelIcon({ level, size = 16, title }: { level: PlaceLevel; size?: number; title?: string }) {
  return (
    <svg className={`place-level-icon place-level-${level}`} width={size} height={size} viewBox="0 0 24 24" role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true} aria-label={title}>
      {title && <title>{title || NAMES[level]}</title>}
      <polygon points={SHAPES[level]} fill="currentColor" fillOpacity=".18" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  )
}
