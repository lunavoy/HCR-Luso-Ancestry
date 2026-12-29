// Theme and entry motion use the same preference and timings as the guide/app.
(() => {
  const root = document.documentElement
  const button = document.querySelector('[data-theme-toggle]')
  const labels = { pt: ['Ativar tema escuro', 'Ativar tema claro'], en: ['Use dark theme', 'Use light theme'], es: ['Activar tema oscuro', 'Activar tema claro'] }
  const locale = new URLSearchParams(location.search).get('lang') || 'pt'
  const update = () => {
    const dark = root.dataset.theme === 'dark'
    button?.setAttribute('aria-label', (labels[locale] || labels.pt)[Number(dark)])
    button?.setAttribute('title', (labels[locale] || labels.pt)[Number(dark)])
    button?.setAttribute('aria-pressed', String(dark))
    const themeMeta = document.querySelector('meta[name="theme-color"]')
    themeMeta?.setAttribute('content', dark ? '#080F1C' : '#F5EFE3')
  }
  button?.addEventListener('click', () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark'
    try { localStorage.setItem('luso-theme', root.dataset.theme) } catch {}
    update()
  })
  update()
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        entry.target.classList.add('luso-enter')
        setTimeout(() => entry.target.classList.remove('luso-enter'), 1400)
        observer.unobserve(entry.target)
      }
    }, { threshold: .08 })
    document.querySelectorAll('.hero-copy, .section > .section-heading, .steps, .resources-inner, .community-inner, .interest-inner').forEach(element => observer.observe(element))
  }
})()
