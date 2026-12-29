export const birthStatusLabels = {
  legitimate: 'Legítimo(a)',
  natural: 'Natural',
  illegitimate: 'Ilegítimo(a)',
  exposed: 'Exposto(a)',
  unknown: 'Incógnito(a)',
  not_stated: 'Não declarado',
} as const

export type HistoricalBirthStatus = keyof typeof birthStatusLabels
