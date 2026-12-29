// Tarefas antigas mapeadas às três abas (Segmentar, Lapidar, Contextualizar); os ids
// continuam os mesmos para preservar visitas e links já gravados.
export const contributionStages = [
  { id: 'regions', tab: 'Segmentar', label: 'Segmentar · áreas da página', description: 'Conferir se cada bloco de texto (registro, nota de margem, assinatura) tem a sua área desenhada na imagem.' },
  { id: 'lines', tab: 'Lapidar', label: 'Lapidar · linhas e leitura', description: 'Corrigir a leitura da IA palavra por palavra (Videira) ou a linha inteira (Cacho), mantendo a grafia da época.' },
  { id: 'characters', tab: 'Lapidar', label: 'Lapidar · letras difíceis', description: 'Examinar letra por letra as palavras que ninguém conseguiu ler com segurança.' },
  { id: 'validation', tab: 'Contextualizar', label: 'Contextualizar · nomes, datas e lugares', description: 'Marcar no texto validado quem aparece, quando e onde, com a origem de cada informação.' },
  { id: 'completion', tab: 'Segmentar', label: 'Segmentar · fechar a página', description: 'Dar uma última olhada no conjunto e marcar a página como examinada.' },
] as const
export type ContributionStage = typeof contributionStages[number]['id']
export type EditorTab = 'flow' | 'transcription' | 'annotations' | 'page' | 'syntax'
export interface ContributionVisit {
  pageId: string
  documentId: string
  stage: ContributionStage
  tab: EditorTab
  annotationId?: string
  recordId?: string
  openedAt: string
}
export interface ContributionPage {
  pageId: string; linesTotal: number; linesConfirmed: number
  recordsTotal: number; recordsValidated: number
}
export interface ContributionStats {
  confirmedLines: number; awaitingSecondReading: number; doubtsMarked: number; pagesContributed: number
  geometriesAdjusted: number; wordsWorked: number
}
export interface ContributionSummary {
  stats: ContributionStats
  pages: ContributionPage[]
  visits: ContributionVisit[]
  historyAvailable: boolean
}
export function contributionUrl(visit: ContributionVisit): string {
  if (visit.stage === 'validation' && visit.recordId) return `/contextualizar/${visit.recordId}`
  if (visit.stage === 'lines' && visit.recordId) return `/lapidar/${visit.recordId}${visit.annotationId ? `?linha=${visit.annotationId}` : ''}`
  const params = new URLSearchParams({ tab: visit.tab, stage: visit.stage })
  if (visit.stage === 'lines') params.set('review', 'lines')
  if (visit.annotationId) params.set('annotation', visit.annotationId)
  if (visit.stage === 'characters') return `/paleography/${visit.pageId}`
  return `${visit.stage === 'regions' || visit.stage === 'completion' ? '/segmentar' : '/viewer'}/${visit.pageId}?${params}`
}
