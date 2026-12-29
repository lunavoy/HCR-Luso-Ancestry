import { useEffect } from 'react'
import { useSession } from '../auth/AuthProvider'
import { useAccount } from '../auth/AccountAccess'
import { progressNoticesEnabled, readMark, useNotifications, writeMark } from '../ui/Notifications'
import { useContributions } from './ContributionProvider'

/** Mesmo valor do backend (village.LINES_PER_CHARACTER). */
const LINES_PER_RESIDENT = 5
const LEVEL_NAMES: Record<string, string> = { videira: 'Videira', cacho: 'Cacho', vinho: 'Vinho' }

/**
 * Avisa conquistas reais: novo morador liberado na vila (a cada 5 linhas
 * confirmadas pelo servidor) e mudança de nível feita pela administração.
 * A primeira leitura só guarda a referência — nada é anunciado retroativamente.
 */
export function ProgressNotices() {
  const userId = useSession()?.user.id
  const { level, admin } = useAccount()
  const { summary } = useContributions()
  const { notify } = useNotifications()
  const confirmed = summary?.stats.confirmedLines

  useEffect(() => {
    if (!userId || admin || confirmed === undefined) return
    const key = `luso-residents:${userId}`
    const residents = Math.floor(confirmed / LINES_PER_RESIDENT)
    const previous = readMark(key)
    writeMark(key, String(residents))
    if (previous === null || residents <= Number(previous) || !progressNoticesEnabled(userId)) return
    const gained = residents - Number(previous)
    notify({
      id: 'residents',
      title: gained === 1 ? 'Um novo morador chegou à vila!' : `${gained} novos moradores chegaram à vila!`,
      body: `Suas ${confirmed} linhas confirmadas revelaram mais pessoas dos livros.`,
      action: { label: 'Visitar a Vila dos antepassados', to: '/village' },
    })
  }, [admin, confirmed, notify, userId])

  useEffect(() => {
    if (!userId || admin) return
    const key = `luso-level:${userId}`
    const previous = readMark(key)
    writeMark(key, level)
    if (previous === null || previous === level || !progressNoticesEnabled(userId)) return
    notify({
      id: 'level',
      level,
      title: `Você agora está no nível ${LEVEL_NAMES[level] ?? level}!`,
      body: 'Novas ferramentas foram liberadas para a sua conta. Veja o que mudou no tutorial.',
      action: { label: 'Rever os níveis', to: '/tutorial' },
    })
  }, [admin, level, notify, userId])

  return null
}
