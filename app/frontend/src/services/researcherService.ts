import { useEffect, useState } from 'react'
import { requestApi, type WorkspaceLevel } from './dataService'

export interface Specialty {
  key: string
  label: string
  evidenceCount: number
  primary: boolean
}

export interface Achievement {
  key: string
  family: string
  title: string
  description: string
  target: number
  current: number
  earnedAt: string | null
  featured: boolean
  unit: string
}

export interface ResearcherAccuracy {
  rate: number | null
  samples: number
  from: string | null
  to: string | null
  method: string
  series: { month: string; rate: number; samples: number }[]
  categories: { key: string; rate: number; samples: number }[]
}

export interface ResearcherSummary {
  accuracy: ResearcherAccuracy | null
  participation: { activeDays: number; windowDays: number; series: { date: string; count: number }[] } | null
  nextMilestone: Achievement | null
}

export interface ResearcherSettings {
  visibility: 'public' | 'private'
  showBio: boolean
  showContributions: boolean
  showProgress: boolean
  interests: string[]
  primarySpecialtyKey: string | null
  featuredAchievementKeys: string[]
}

export interface ResearcherCard {
  userId: string
  displayName: string
  handle: string | null
  avatarUrl: string | null
  level: WorkspaceLevel
  primarySpecialty: Specialty | null
  specialties: Specialty[]
}

export interface ResearcherProfile extends ResearcherCard, Omit<ResearcherSummary, 'nextMilestone'> {
  bio: string | null
  memberSince: string | null
  isYou: boolean
  following: boolean
  followers: number
  interests: string[]
  metrics: { key: string; label: string; count: number }[]
  achievements: Achievement[]
  nextMilestones: Achievement[]
  patronages: Patronage[]
  community: { discussions: number; helpfulAnswers: number; solvedQuestions: number } | null
  settings: ResearcherSettings | null
}

export interface Patronage {
  placeId: string
  placeName: string
  earnedAt: string
  criteria: string | Record<string, unknown>
  contributions: Record<string, unknown>
}

export interface ResearcherDirectory {
  items: ResearcherCard[]
  total: number
  specialties: { key: string; label: string }[]
}

export const researcherPath = '/researchers'

export function useResearcherData<T>(path: string) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>()
  useEffect(() => {
    let active = true
    void requestApi(path).then((data: T) => {
      if (active) setResult({ path, data })
    }).catch((error: Error) => {
      if (active) setResult({ path, error: error.message })
    })
    return () => { active = false }
  }, [path, attempt])
  const refresh = () => { setResult(undefined); setAttempt(attempt => attempt + 1) }
  const current = result?.path === path ? result : undefined
  return { data: current?.data, error: current?.error, loading: !current, refresh }
}

export function updateResearcherSettings(settings: ResearcherSettings): Promise<ResearcherProfile> {
  return requestApi(`${researcherPath}/me`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(settings),
  })
}

export function followResearcher(userId: string, follow: boolean): Promise<{ following: boolean; followers: number }> {
  return requestApi(`${researcherPath}/${encodeURIComponent(userId)}/follow`, { method: follow ? 'PUT' : 'DELETE' })
}
