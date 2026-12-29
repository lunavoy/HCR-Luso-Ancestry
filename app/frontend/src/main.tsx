import { purge } from './utils/gedcom'
import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router-dom'
import './styles/application.css'
import './styles/segmentation.css'
import { router } from './App'
import { AuthProvider } from './components/auth/AuthProvider'

purge()
window.addEventListener('pageshow', purge)
window.setInterval(purge, 60_000)

// Depois de uma publicação, uma aba aberta pode pedir arquivos da versão anterior.
// Recarrega uma vez (no máximo a cada 30 s) para buscar a versão nova, em vez de ficar em branco.
window.addEventListener('vite:preloadError', event => {
  const key = 'luso-reload-after-deploy'
  let last = 0
  try { last = Number(sessionStorage.getItem(key) ?? 0) } catch { /* sem armazenamento */ }
  if (Date.now() - last < 30_000) return
  try { sessionStorage.setItem(key, String(Date.now())) } catch { /* sem armazenamento */ }
  event.preventDefault()
  window.location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={<div className="route-loading">Preparando o espaço de trabalho…</div>}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </Suspense>
  </StrictMode>,
)
