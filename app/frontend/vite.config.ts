import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Porta do backend: 8000 por padrão; HTR_API_PORT permite uma segunda instância
// (ex.: verificar uma sessão sem derrubar o servidor de outra).
const api = `http://127.0.0.1:${process.env.HTR_API_PORT ?? '8000'}`

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // F: can miss native filesystem events on Windows. Polling keeps imported
    // design-system files and lazy screens in sync with the running preview.
    watch: { usePolling: true, interval: 300 },
    proxy: {
      '^/($|\\?)': api,
      '/api': api,
      '/site': api,
      '/recognize': api,
      '/detect-layout': api,
    },
  },
})
