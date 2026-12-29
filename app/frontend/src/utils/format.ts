import { PERICIA_PREFIX } from './periciaLabels'
import type { Annotation, AnnotationType, ProcessingStatus, RecordType, VerificationStatus } from '../types/domain'

export const recordTypeLabels: Record<RecordType, string> = {
  batismo: 'Batismos',
  casamento: 'Casamentos',
  obito: 'Óbitos',
}

export const processingStatusLabels: Record<ProcessingStatus, string> = {
  imported: 'Importada',
  processing: 'Processando',
  annotated: 'Anotada',
  reviewed: 'Revisada',
  error: 'Com erro',
}

export const verificationStatusLabels: Record<VerificationStatus, string> = {
  pending: 'Pendente',
  in_review: 'Em revisão',
  verified: 'Verificada',
}

export const annotationTypeLabels: Record<AnnotationType, string> = {
  record: 'Registro paroquial',
  region: 'Área',
  line: 'Linha',
  word: 'Palavra',
}

export const regionTypeLabels: Record<string, string> = {
  // Vocabulário legado (region_types legada)
  MainZone: 'Corpo do texto',
  MarginTextZone: 'Nota à margem',
  RunningTitleZone: 'Título corrente',
  TitlePageZone: 'Folha de título',
  NumberingZone: 'Numeração',
  StampZone: 'Carimbo',
  SealZone: 'Selo',
  GraphicZone: 'Imagem/desenho',
  DropCapitalZone: 'Capital ornamentada',
  QuireMarksZone: 'Reclamos',
  TableZone: 'Tabela/índice',
  // Papéis semânticos de áreas físicas independentes. main_text é obrigatório
  // em registros genealógicos; os demais componentes não são unidos a ele.
  page_number: 'Número da página',
  prefatory_note: 'Nota prefacial',
  seal: 'Selo',
  stamp: 'Carimbo',
  // Área inteira do registro paroquial: contém as sub-áreas. O tipo (batismo,
  // casamento ou óbito) vem dos metadados do livro e não se repete aqui.
  record: 'Registro paroquial',
  main_text: 'Parágrafo principal',
  record_number: 'Número do registro',
  heading: 'Título do registro',
  marginal_note: 'Nota marginal',
  annotation: 'Anotação do registro',
  date_annotation: 'Anotação de data',
  folio_number: 'Número do fólio',
  page_heading: 'Cabeçalho da página',
  page_annotation: 'Anotação da página',
  cover_title: 'Título da capa',
  opening_term: 'Termo de abertura',
  closing_term: 'Termo de encerramento',
  book_index: 'Índice do livro',
  book_metadata: 'Metadados do livro',
  header: 'Cabeçalho',
  footer: 'Rodapé',
  margin_note: 'Anotação lateral',
  signature: 'Assinatura',
  unclassified: 'Área sem classificação',
}

export const lineTypeLabels: Record<string, string> = {
  DefaultLine: 'Linha comum',
  HeadingLine: 'Título',
  InterlinearLine: 'Entrelinha',
  SignatureLine: 'Assinatura',
  DropCapitalLine: 'Capital',
}

export const recordTypeOntologyLabels: Record<string, string> = {
  baptism: 'Batismo', marriage: 'Casamento', death: 'Óbito',
  opening_term: 'Termo de abertura', closing_term: 'Termo de encerramento', book_index: 'Índice do livro',
  term: 'Termo (legado)', index: 'Índice (legado)', other: 'Registro',
}

export function annotationDisplayLabel(annotation: Annotation): string {
  if (annotation.type === 'region') {
    const key = annotation.regionType?.trim()
    // Marcas da Perícia reutilizam o canvas, mas não são áreas documentais.
    if (key?.startsWith(PERICIA_PREFIX)) return annotation.displayLabel ?? 'Marca física'
    return (key && regionTypeLabels[key]) || key || 'Área'
  }
  if (annotation.type === 'line' && annotation.lineType && annotation.lineType !== 'DefaultLine') {
    return lineTypeLabels[annotation.lineType] ?? annotation.lineType
  }
  if (annotation.type === 'record') return recordTagTitle(annotation)
  return annotationTypeLabels[annotation.type]
}

/** Tamanho legível. Imagens remotas (IMP-01) não guardam bytes no servidor: 0 vira «não registrado». */
export const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'tamanho não registrado'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString('pt-BR')} KB`
  return `${(bytes / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`
}

export const formatDate = (date: string) =>
  new Intl.DateTimeFormat('pt-PT', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(date))

/** Registros paroquiais: o tipo (batismo, casamento, óbito) é metadado do livro. */
export const PARISH_RECORD_TYPES = new Set(['baptism', 'marriage', 'death', 'other', 'baptism_record', 'marriage_record', 'death_record'])

/** Nome de quem o registro trata, tirado do rótulo «Batismo de José, data, local». */
export function recordPersonName(label?: string | null): string | undefined {
  if (!label) return undefined
  const cut = label.indexOf(',')
  const title = (cut > 0 ? label.slice(0, cut) : label).trim()
  const name = title.replace(/^(Batismo|Casamento|Óbito)(\s+de\s+)?/i, '').trim()
  return name || undefined
}

// Título curto do registro para etiquetas na imagem e nos painéis. Registro
// paroquial não repete o tipo do livro («Batismo»): mostra «Registro
// paroquial» e, quando já se sabe, o nome de quem ele trata. Termo de
// abertura, de encerramento e índice levam o próprio nome.
export function recordTagTitle(annotation: Annotation): string {
  const type = annotation.recordType ?? 'other'
  if (!PARISH_RECORD_TYPES.has(type)) return recordTypeOntologyLabels[type] ?? 'Registro'
  const name = recordPersonName(annotation.displayLabel) ?? annotation.recordLabel ?? undefined
  return name ? `Registro paroquial · ${name}` : 'Registro paroquial'
}

// Subtítulo de página para a etiqueta do registro: «página 2» ou
// «páginas 2, 3» quando o assento atravessa capturas.
export function recordPagesLabel(annotation: Annotation): string | undefined {
  const numbers = [...new Set(
    (annotation.recordPages ?? [])
      .map(fragment => fragment.pageNumber)
      .filter((value): value is number => value != null),
  )].sort((a, b) => a - b)
  if (!numbers.length) return undefined
  return numbers.length === 1 ? `página ${numbers[0]}` : `páginas ${numbers.join(', ')}`
}
