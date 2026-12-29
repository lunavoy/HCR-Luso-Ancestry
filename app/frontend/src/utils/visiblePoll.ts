/**
 * Consulta repetida ao servidor só enquanto a aba está à vista.
 *
 * `task` faz uma consulta e devolve, em ms, quando fazer a próxima: quem
 * consulta decide (ex.: de perto durante a segmentação, de longe parada).
 * Com a aba escondida nada é pedido; ao voltar, a consulta é feita na hora.
 * Muitas abas abertas e esquecidas não somam carga ao servidor.
 *
 * `now(delay)` antecipa a próxima consulta; `stop()` encerra.
 */
export function pollWhileVisible(task: () => Promise<number>): { stop: () => void; now: (delay?: number) => void } {
  let stopped = false
  let running = false
  let again = false
  let paused = false
  let timer: number | undefined
  const visible = () => window.document.visibilityState !== 'hidden'
  const schedule = (delay: number) => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => { void run() }, delay)
  }
  const run = async () => {
    timer = undefined
    if (stopped) return
    if (!visible()) { paused = true; return }
    // Uma consulta de cada vez: um pedido antecipado durante outra espera por ela.
    if (running) { again = true; return }
    running = true
    let delay = 30000
    try {
      delay = await task()
    } catch {
      // Falha temporária: tenta de novo no intervalo de folga.
    } finally {
      running = false
    }
    if (stopped) return
    if (again) { again = false; schedule(0) } else schedule(delay)
  }
  const onVisibility = () => {
    if (visible() && paused) { paused = false; schedule(0) }
  }
  window.document.addEventListener('visibilitychange', onVisibility)
  schedule(0)
  return {
    stop: () => {
      stopped = true
      window.clearTimeout(timer)
      window.document.removeEventListener('visibilitychange', onVisibility)
    },
    now: (delay = 0) => { if (!stopped) schedule(delay) },
  }
}
