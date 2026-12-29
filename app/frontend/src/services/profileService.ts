import { requestApi } from './dataService'
import { getAuthClient } from './authClient'

export interface LevelProgress {
  current: { id: string; name: string }
  confirmedLines: number
}

/** O próprio perfil: inclui dados privados (e-mail, localidade, preferências). */
export interface OwnProfile {
  userId: string
  handle: string
  displayName: string
  bio: string
  location: string
  email: string | null
  avatarUrl: string | null
  role: string
  admin: boolean
  memberSince: string | null
  preferences: { notifyProgress: boolean }
  progress: LevelProgress
  stats: Record<string, number> | null
}

/** Cartão público de outra pessoa: sem e-mail, localidade ou preferências. */
export interface ContributorCard {
  userId: string
  displayName: string
  handle: string | null
  avatarUrl: string | null
  role: string
  contributions: number | null
  profileVisible?: boolean
  isYou: boolean
}

export type ProfileChanges = Partial<{ displayName: string; handle: string; bio: string; location: string; notifyProgress: boolean }>

export const getProfile = (): Promise<OwnProfile> => requestApi('/profile')

export const updateProfile = (changes: ProfileChanges): Promise<OwnProfile> => requestApi('/profile', {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(changes),
})

/** O servidor recorta ao centro, gera 500 × 500 px em WebP e remove metadados. */
export const uploadAvatar = (image: Blob): Promise<OwnProfile> => requestApi('/profile/avatar', {
  method: 'PUT', headers: { 'content-type': image.type || 'application/octet-stream' }, body: image,
})

export const removeAvatar = (): Promise<OwnProfile> => requestApi('/profile/avatar', { method: 'DELETE' })

export const listBookContributors = (documentId: string): Promise<ContributorCard[]> =>
  requestApi(`/profiles/books/${encodeURIComponent(documentId)}/contributors`)

// A foto exige sessão: busca com o token e guarda um object URL por versão.
const avatarCache = new Map<string, Promise<string | null>>()
export function loadAvatar(url: string): Promise<string | null> {
  let pending = avatarCache.get(url)
  if (!pending) {
    pending = (async () => {
      const client = await getAuthClient()
      const { data: { session } } = await client.auth.getSession()
      if (!session) return null
      const response = await fetch(url, { headers: { Authorization: `Bearer ${session.access_token}` } })
      if (!response.ok) return null
      return URL.createObjectURL(await response.blob())
    })().catch(() => null)
    avatarCache.set(url, pending)
  }
  return pending
}
