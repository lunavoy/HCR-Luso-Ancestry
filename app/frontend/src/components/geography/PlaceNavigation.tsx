import { useEffect, useState, type ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { BookOpen, ChevronRight, Crown, History, Landmark, LayoutGrid, MapPinned, Maximize2, Pencil, Users, X } from 'lucide-react'
import type { Place } from '../../types/domain'
import { DialogBackdrop } from '../ui/DialogBackdrop'
import { useGeography } from './context'
import type { LocalPhoto } from './localHistory'

const sections = [
  ['geral', 'Visão geral', LayoutGrid], ['historia', 'História', History],
  ['territorio', 'Território', MapPinned], ['acervo', 'Acervo', BookOpen],
  ['populacao', 'População', Users], ['cultura', 'Cultura', Landmark], ['patronos', 'Patronos', Crown],
] as const
type Section = typeof sections[number][0]

export function usePlaceSection() {
  const [params, set] = useSearchParams()
  const { hash } = useLocation()
  const section = hash === '#historical-patronage' ? 'patronos' : hash === '#geo-heraldry' ? 'historia'
    : sections.find(([id]) => id === params.get('ficha'))?.[0] ?? 'geral'
  function open(next: Section) {
    const query = new URLSearchParams(params)
    if (next === 'geral') query.delete('ficha')
    else query.set('ficha', next)
    set(query, { preventScrollReset: true })

  }
  return { section, open }
}

export function PlaceNavigation({ place, ancestors, kind, arms, symbol, cover, edit, section, open }:
  { place: Place; ancestors: Place[]; kind: string; arms?: string | null; symbol: ReactNode; cover?: LocalPhoto; edit?: () => void }
  & ReturnType<typeof usePlaceSection>) {
  const { selectPlace } = useGeography()
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    const nav = document.getElementById('local-nav')
    const active = nav?.querySelector<HTMLButtonElement>('[aria-current]')
    if (nav && active) {
      nav.scrollLeft = active.offsetLeft - (nav.clientWidth-active.offsetWidth)/2
      if (nav.getBoundingClientRect().top <= 61) nav.scrollIntoView({block:'start'})
    }
  }, [section])
  return <>
    <nav className="local-path" aria-label="Hierarquia territorial vigente">
      <button onClick={() => selectPlace('')}>Portugal</button>
      {ancestors.map(item => <button key={item.id} onClick={() => selectPlace(item.id)}><ChevronRight size={14}/>{item.name}</button>)}
      <span aria-current="page"><ChevronRight size={14}/>{place.name}</span>
    </nav>
    <header className="local-cover" data-kind={place.kind}>
      {cover && <img className="local-photo" src={cover.src} alt="" onError={e => {e.currentTarget.hidden = true}}/>}
      {edit && <button className="local-edit" aria-label={'Editar ' + place.name} onClick={edit}><Pencil size={16}/></button>}
      {arms && !broken ? <img className="local-arms" src={arms} alt={'Brasão de ' + place.name} onError={() => setBroken(true)}/> : <div className="local-symbol">{symbol}</div>}
      <h1>{place.name}</h1>
      <strong>{kind}</strong>
      <p>{[...ancestors.map(item => item.name).reverse(), 'Portugal'].join(' · ')}</p>
    </header>
    <nav id="local-nav" aria-label="Conteúdo da ficha">
      {sections.map(([id, label, Icon]) => <button key={id} aria-current={section === id ? 'page' : undefined}
        onClick={() => open(id)}><Icon size={19} strokeWidth={1.8} aria-hidden="true"/>{label}</button>)}
    </nav>
  </>
}

export function ImageGallery({ items }: { items: { src: string; title: string; year?: number; description?: string }[] }) {
  const [active, setActive] = useState<number>()
  const item = active == null ? null : items[active]
  if (!items.length) return null
  return <section className="geo-ficha-section" id="geo-heraldry">
    <h3>Imagens e heráldica</h3>
    <div className="local-gallery">{items.map((image, i) => <button key={image.src} onClick={() => setActive(i)}>
      <img src={image.src} alt=""/><span>{image.title}{image.year ? ' · ' + image.year : ''} <Maximize2 size={15}/></span>
    </button>)}</div>
    {item && <DialogBackdrop onDismiss={() => setActive(undefined)}>
      <div role="dialog" aria-modal="true" aria-labelledby="local-photo-title" className="dialog local-lightbox">
        <header className="dialog-header"><h2 id="local-photo-title">{item.title}{item.year ? ' · ' + item.year : ''}</h2>
          <button className="icon-button bare" aria-label="Fechar" onClick={() => setActive(undefined)}><X size={20}/></button></header>
        <img src={item.src} alt={item.title}/>{item.description && <p>{item.description}</p>}
      </div>
    </DialogBackdrop>}
  </section>
}
