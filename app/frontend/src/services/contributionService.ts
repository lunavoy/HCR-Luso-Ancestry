import { requestApi } from './dataService'
import type { ContributionSummary, ContributionVisit } from '../types/contributions'

const prefix = 'luso-contributions:v1:'
export function readVisits(userId: string): ContributionVisit[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(prefix + userId) || '[]')
    return Array.isArray(value) ? value.filter(v => v && typeof v.pageId === 'string' && typeof v.openedAt === 'string').slice(0, 20) : []
  } catch { return [] }
}
export function mergeVisits(local: ContributionVisit[], remote: ContributionVisit[]): ContributionVisit[] {
  const entries = new Map<string, ContributionVisit>()
  for (const visit of [...local, ...remote]) {
    if (!Number.isFinite(Date.parse(visit.openedAt))) continue
    const normalized = {...visit,openedAt:new Date(visit.openedAt).toISOString()}
    const previous = entries.get(visit.pageId)
    if (!previous || normalized.openedAt > previous.openedAt) entries.set(visit.pageId, normalized)
  }
  return [...entries.values()].sort((a,b) => b.openedAt.localeCompare(a.openedAt)).slice(0,20)
}
export function storeVisits(userId: string, visits: ContributionVisit[]): boolean {
  try { localStorage.setItem(prefix + userId, JSON.stringify(visits)); return true } catch { return false }
}
// Visitas ainda não confirmadas pelo servidor. Só elas são reenviadas ao
// abrir o app; as já sincronizadas não geram novos PUTs a cada sessão.
const pendingPrefix = 'luso-contributions-pending:v1:'
export function readPendingVisits(userId: string): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(pendingPrefix + userId) || '[]')
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [])
  } catch { return new Set() }
}
export function storePendingVisits(userId: string, pageIds: Iterable<string>) {
  try { localStorage.setItem(pendingPrefix + userId, JSON.stringify([...pageIds])) } catch { /* armazenamento indisponível */ }
}
export async function getContributions(): Promise<ContributionSummary> {
  const result = await requestApi('/contributions') as ContributionSummary
  if (!result || !result.stats || !Array.isArray(result.pages) || !Array.isArray(result.visits)) throw new Error('O servidor não devolveu um resumo de contribuições válido. Tente novamente.')
  return result
}
export const saveVisit = (visit: ContributionVisit) => requestApi('/contributions/visits', {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(visit),
}) as Promise<ContributionVisit>
export const invalidateContributions = () => window.dispatchEvent(new Event('luso:contribution-saved'))
