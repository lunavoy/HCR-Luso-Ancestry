import { useEffect, useState } from 'react'

export function useImageElement(source: string) {
  const [state, setState] = useState<{ source: string; image?: HTMLImageElement; error: boolean; loading: boolean }>({
    source: '',
    error: false,
    loading: false,
  })

  useEffect(() => {
    if (!source) {
      // Sem URL (imagem só na cache do navegador e ausente): trata como erro
      // para o canvas mostrar o estado "indisponível" em vez de carregar a página.
      setState({ source, error: true, loading: false })
      return
    }
    setState({ source, loading: true, error: false })
    const nextImage = new Image()
    nextImage.onload = () => setState({ source, image: nextImage, error: false, loading: false })
    nextImage.onerror = () => setState({ source, error: true, loading: false })
    nextImage.src = source
    return () => {
      nextImage.onload = null
      nextImage.onerror = null
    }
  }, [source])

  return state.source === source
    ? { image: state.image, error: state.error, loading: state.loading }
    : { image: undefined, error: false, loading: Boolean(source) }
}
