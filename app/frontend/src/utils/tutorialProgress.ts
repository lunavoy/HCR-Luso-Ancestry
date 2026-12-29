import { readMark } from '../components/ui/Notifications'

export const tutorialProgressKey = (userId: string) => `luso-tutorial:v2:${userId}`

export function readTutorialStep(userId: string, max: number) {
  const step = Number(readMark(tutorialProgressKey(userId)))
  return Number.isInteger(step) ? Math.max(0, Math.min(max, step)) : 0
}
