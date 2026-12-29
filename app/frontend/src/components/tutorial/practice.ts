// Treino guiado do tutorial. Usa a página 2 do Livro de Batismos de Tinhela
// (1903) — assento n.º 1, batismo de José Maria — com respostas já revistas
// por humanos. Tudo acontece no navegador: nada é gravado no acervo.
import type { FigureKind } from '../../village/characters'

export type Point = [number, number]

/** Áreas desenhadas sobre `/tutorial/pagina.webp` (760 × 1101 px). Os assentos
 * começam na coluna do texto (x≈150): a margem fica de fora para o exercício. */
export const PAGE = { src: '/tutorial/pagina.webp', width: 760, height: 1101 }

export interface PracticeArea { id: string; label: string; polygon: Point[] }

export const AREAS: PracticeArea[] = [
  { id: 'note', label: 'Termo de abertura do livro', polygon: [[75, 87], [95, 358], [703, 309], [693, 98]] },
  { id: 'number', label: 'Número da página', polygon: [[656, 19], [590, 87], [712, 90], [706, 33]] },
  { id: 'record1', label: 'Texto principal do assento n.º 1', polygon: [[150, 341], [152, 940], [740, 928], [730, 326]] },
  { id: 'record2', label: 'Texto principal do assento n.º 2', polygon: [[152, 949], [154, 1078], [738, 1061], [739, 934]] },
]

/** Nota de margem «N.º 1 / José Maria»: fica de fora das áreas acima de propósito. */
export const MARGIN: { label: string; box: [number, number, number, number] } = {
  label: 'Anotação de margem «N.º 1 — José Maria»',
  box: [40, 336, 150, 425],
}

export const CORRECTION = {
  image: '/tutorial/linha-data.webp',
  prediction: 'Mes decenore dix de mes de janvir de anne de mil novecentere',
  answer: 'Aos dezenove dias do mez de janeiro do anno de mil novecentos e',
}

export const DOUBT = {
  image: '/tutorial/linha-duvida.webp',
  answer: 'sei serem os proprios. E para constar lavrei em duplicado',
}

export type PracticeLabel = 'baptized_name' | 'father_name' | 'mother_name' | 'godfather_name' | 'date'

export const LABELS: { value: PracticeLabel; label: string }[] = [
  { value: 'baptized_name', label: 'Nome da pessoa batizada' },
  { value: 'father_name', label: 'Pai' },
  { value: 'mother_name', label: 'Mãe' },
  { value: 'godfather_name', label: 'Padrinho' },
  { value: 'date', label: 'Data' },
]

/** Trechos do mesmo assento (a grafia original é mantida). */
export const SNIPPETS: { id: string; text: string; image: string; answer: PracticeLabel; hint: string }[] = [
  { id: 'baptized', text: 'José Maria', image: '/tutorial/linha-nome.webp', answer: 'baptized_name', hint: 'Vem logo depois de «a quem dei o nome de».' },
  { id: 'father', text: 'Antonio Lucas Rodrigues', image: '/tutorial/linha-pai.webp', answer: 'father_name', hint: 'O texto diz «filho legítimo de…»: o primeiro nome é o do pai.' },
  { id: 'mother', text: "Anna Joaquina d'Almeida", image: '/tutorial/linha-mae.webp', answer: 'mother_name', hint: 'Depois do pai, o assento cita a mãe: «e de Anna Joaquina…».' },
  { id: 'date', text: 'dezenove dias do mez de janeiro', image: CORRECTION.image, answer: 'date', hint: 'Dia e mês em que o batismo aconteceu.' },
  { id: 'godfather', text: 'José Maria Rodrigues', image: '/tutorial/linha-padrinho.webp', answer: 'godfather_name', hint: 'O texto diz «Foi padrinho José Maria Rodrigues».' },
]

/** A família do assento, como aparece na Vila dos antepassados. */
export const FAMILY: { kind: FigureKind; label: string; seed: number }[] = [
  { kind: 'man', label: 'Antonio Lucas Rodrigues · pai', seed: 4101 },
  { kind: 'boy', label: 'José Maria · batizado em 19/01/1903', seed: 4103 },
  { kind: 'woman', label: "Anna Joaquina d'Almeida · mãe", seed: 4107 },
  { kind: 'man', label: 'José Maria Rodrigues · padrinho', seed: 4111 },
  { kind: 'woman', label: 'Archangela do Nascimento Rodrigues · madrinha', seed: 4119 },
]

/** Minúsculas, sem acentos nem pontuação, espaços únicos. */
export function normalize(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
}

function distance(a: string[], b: string[]) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const current = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = current
    }
  }
  return row[b.length]
}

/** Compara palavra a palavra; devolve as palavras esperadas que ainda faltam. */
export function compareReading(typed: string, expected: string) {
  const got = normalize(typed).split(' ').filter(Boolean)
  const want = normalize(expected).split(' ')
  const errors = distance(got, want)
  const missing = want.filter((word, index) => got[index] !== word)
  // «mês»/«ano» em vez de «mez»/«anno»: a pessoa atualizou a grafia da época.
  const modernized = got.includes('ano') || (got.includes('mes') && got.includes('janeiro'))
  // Atualizar a grafia é o erro que o treino quer corrigir: não conta como «quase certo».
  return { errors, correct: errors === 0, close: errors <= 2 && !modernized, missing, modernized }
}

export function pointInBox([x, y]: Point, [x0, y0, x1, y1]: [number, number, number, number]) {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1
}

export function pointInPolygon([x, y]: Point, polygon: Point[]) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
