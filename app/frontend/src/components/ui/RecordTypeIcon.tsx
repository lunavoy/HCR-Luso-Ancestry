import { Droplets, HeartHandshake } from 'lucide-react'
import { DeathIcon } from './DeathIcon'
import type { RecordType } from '../../types/domain'

/** Ícone e tom de cada tipo de registo — mesma linguagem visual em coleções e livros. */
const icons: Record<RecordType, typeof Droplets> = { batismo: Droplets, casamento: HeartHandshake, obito: DeathIcon }

export function RecordTypeIcon({ type, size = 18 }: { type: RecordType; size?: number }) {
  const Icon = icons[type] ?? Droplets
  return <Icon size={size} aria-hidden="true" />
}

export const recordTypeTone = (type: RecordType) => `record-type-${type}`
