/**
 * Função, registro e continuidade escolhidos no editor ficam guardados aqui,
 * junto com os contornos ainda não salvos, e vão para o acervo de uma vez com
 * «Salvar alterações». Cada escolha guarda o valor que o acervo tinha quando
 * foi feita: o servidor confere esse valor antes de gravar (409 se mudou).
 */
export type LabelKind = 'classification' | 'association' | 'continuation'

export interface PendingLabel {
  regionId: string
  kind: LabelKind
  /** Valor escolhido. Na associação, `new:<id>` é um registro novo ainda não criado. */
  value: string | null
  /** Valor do acervo quando a escolha foi feita. */
  expected: string | null
  status: 'confirmed' | 'uncertain'
  /** Confirmação explícita do valor atual: conta como decisão mesmo sem mudar nada. */
  confirm?: boolean
  /** Tipo do registro novo (associação `new:*`), só para o rótulo. */
  newType?: string | null
}

/** Partes da página ou do livro: ficam sem vínculo a um registro (docs/human/algorithms/segmentacao-semantica.md). */
export const LOOSE_PARTS = new Set(['page_number', 'folio_number', 'page_heading', 'page_annotation', 'cover_title', 'book_metadata', 'prefatory_note'])
/** Unidades do próprio livro: o «registro» delas tem o tipo da função. */
export const BOOK_UNITS = new Set(['opening_term', 'closing_term', 'book_index'])

export const isNewRecord = (value?: string | null): value is string => Boolean(value?.startsWith('new:'))
export const newRecordToken = () => `new:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** Acrescenta ou troca a escolha; voltar ao valor do acervo desfaz a escolha. */
export function queueLabel(list: PendingLabel[], entry: PendingLabel): PendingLabel[] {
  const same = (item: PendingLabel) => item.regionId === entry.regionId && item.kind === entry.kind
  const previous = list.find(same)
  let rest = list.filter(item => !same(item))
  const next = { ...entry, expected: previous ? previous.expected : entry.expected }
  // Parte da página ou do livro não pertence a um registro nem continua outra parte.
  if (entry.kind === 'classification' && entry.value && LOOSE_PARTS.has(entry.value))
    rest = rest.filter(item => item.regionId !== entry.regionId || item.kind === 'classification')
  if (!next.confirm && next.status === 'confirmed' && next.value === next.expected) return rest
  return [...rest, next]
}

/** Ordem de gravação: a função antes do registro (o servidor valida o registro pela função). */
export const LABEL_ORDER: Record<LabelKind, number> = { classification: 0, association: 1, continuation: 2 }
