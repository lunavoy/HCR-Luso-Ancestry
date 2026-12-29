import type { Collection, Document, RecordType } from '../types/domain'

/**
 * Espelho de app/backend/app/core/collection_naming.py, só para prévias.
 * O backend é quem grava os nomes.
 */
const aliases: Record<string, RecordType> = {
  batismo: 'batismo', baptism: 'batismo', casamento: 'casamento', marriage: 'casamento',
  obito: 'obito', óbito: 'obito', death: 'obito',
}
export const typePlural: Record<RecordType, string> = { batismo: 'Batismos', casamento: 'Casamentos', obito: 'Óbitos' }
export const recordTypeOrder: RecordType[] = ['batismo', 'casamento', 'obito']

export const canonicalType = (value?: string | null): RecordType | undefined => aliases[(value ?? '').trim().toLowerCase()]

export const locationLabel = (parts: (string | null | undefined)[]) => parts.map(part => part?.trim()).filter(Boolean).join(', ')

export function collectionTitle(type: string | null | undefined, parish = '', municipality = '', district = '') {
  const kind = canonicalType(type)
  const place = locationLabel([parish, municipality, district])
  return `Coleção de ${kind ? typePlural[kind] : 'Registos'}${place ? ` - ${place}` : ''}`
}

export function bookTitle(type: string | null | undefined, start?: number | null, end?: number | null) {
  if (!start && !end) return null
  const from = start || end, to = end || start
  const kind = canonicalType(type)
  return `${kind ? typePlural[kind] : 'Registos'} de ${from === to ? from : `${from}–${to}`}`
}

/** Período coberto pelos livros da coleção (a coleção não guarda datas). */
export function collectionPeriod(collection: Collection, documents: Document[]) {
  const own = documents.filter(document => document.collectionId === collection.id)
  const years = own.flatMap(document => [document.startYear, document.endYear]).filter(year => Number.isFinite(year) && year > 0)
  if (!years.length) return ''
  const min = Math.min(...years), max = Math.max(...years)
  return min === max ? String(min) : `${min}–${max}`
}

export const sortBooksByDate = (documents: Document[]) =>
  [...documents].sort((a, b) => (a.startYear || 0) - (b.startYear || 0) || (a.endYear || 0) - (b.endYear || 0)
    || a.title.localeCompare(b.title, 'pt'))
