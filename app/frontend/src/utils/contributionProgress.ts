import type { Page } from '../types/domain'
import type { ContributionPage, ContributionStage, ContributionVisit } from '../types/contributions'
export const percent = (done: number,total: number) => total > 0 ? Math.min(100,Math.max(0,Math.round(done/total*100))) : 0
export function nextStage(page: Page, progress?: ContributionPage): ContributionStage | undefined {
  if (page.workflowStatus==='completed' && progress && progress.linesConfirmed===progress.linesTotal && progress.recordsValidated===progress.recordsTotal) return undefined
  if (page.status === 'error' || !progress || progress.linesTotal === 0) return 'regions'
  if (progress.linesConfirmed < progress.linesTotal) return 'lines'
  if (progress.recordsTotal === 0) return 'regions'
  if (progress.recordsValidated < progress.recordsTotal) return 'validation'
  return page.workflowStatus === 'completed' ? undefined : 'completion'
}
/** Próxima tarefa sugerida. Com um livro escolhido, as páginas dele vêm primeiro, em ordem. */
export function nextContribution(pages: Page[], progress: ContributionPage[], visits: ContributionVisit[], admin: boolean, bookId?: string | null): ContributionVisit | undefined {
  const byPage = new Map(progress.map(p=>[p.pageId,p]))
  const visited = new Map(visits.map((v,index)=>[v.pageId,index]))
  const chosen = (page: Page) => bookId && page.documentId === bookId ? 0 : 1
  const available = pages.filter(p=>p.status !== 'processing')
    .sort((a,b)=>chosen(a)-chosen(b) || (bookId && chosen(a) === 0 ? a.pageNumber-b.pageNumber : 0) || (visited.get(a.id) ?? 999999)-(visited.get(b.id) ?? 999999) || a.documentId.localeCompare(b.documentId) || a.pageNumber-b.pageNumber)
  for (const page of available) {
    const stage = nextStage(page,byPage.get(page.id))
    if (!stage) continue
    if (!admin && stage === 'validation') continue
    return {pageId:page.id,documentId:page.documentId,stage,tab:stage==='regions'?'flow':stage==='validation'?'syntax':stage==='completion'?'page':'transcription',openedAt:''}
  }
  return undefined
}
