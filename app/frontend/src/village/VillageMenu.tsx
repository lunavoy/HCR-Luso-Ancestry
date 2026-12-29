import { Church, HandHeart, Lock, LockOpen, PanelLeftClose, PanelLeftOpen, RotateCcw } from 'lucide-react'
import { DeathIcon } from '../components/ui/DeathIcon'
import { Link } from 'react-router-dom'
import type { VillageFilter } from './VillageEngine'
import type { VillageManifest, VillageSummary } from './types'

interface Props {
  open: boolean
  onToggle(): void
  manifest: VillageManifest | null
  summary: VillageSummary | null
  filter: VillageFilter
  onFilter(filter: VillageFilter): void
  shadows: boolean
  onShadows(on: boolean): void
  onLandmark(type: 'church' | 'cemetery'): void
  onResetView(): void
  onPerson(id: string, name: string): void
}

export function VillageMenu(props: Props) {
  const { open, onToggle, manifest, summary, filter, onFilter } = props
  if (!open) {
    return <button type="button" className="village-menu-toggle secondary-button" onClick={onToggle} aria-expanded="false" aria-controls="village-menu">
      <PanelLeftOpen size={16} /> Painel da vila
    </button>
  }
  const progress = manifest?.progress
  const books = summary?.books
  const setAge = (key: keyof VillageFilter['ages']) => onFilter({ ...filter, ages: { ...filter.ages, [key]: !filter.ages[key] } })
  return (
    <aside className="village-menu" id="village-menu" aria-label="Painel da vila">
      <header>
        <div>
          <p className="eyebrow">Vila</p>
          <h2>{manifest?.place.name ?? '—'}</h2>
          {manifest && manifest.place.parents.length > 0 && <p>{manifest.place.parents.join(' · ')}</p>}
        </div>
        <button type="button" className="icon-button small" onClick={onToggle} aria-expanded="true" aria-controls="village-menu" aria-label="Recolher painel da vila"><PanelLeftClose size={16} /></button>
      </header>

      <section aria-label="Resumo">
        <dl className="village-stat-grid">
          <div><dt>Pessoas</dt><dd>{summary ? summary.persons.toLocaleString('pt-PT') : '—'}</dd></div>
          <div>
            <dt>Livros concluídos</dt><dd>{books ? `${books.percent}%` : '—'}</dd>
            {books && books.total > 0 && <small>{books.pages_completed} de {books.pages_total} páginas · {books.completed} de {books.total} livros</small>}
          </div>
        </dl>
        {books && books.total > 0 && <div className="progress-track" role="progressbar" aria-label="Páginas concluídas" aria-valuemin={0} aria-valuemax={100} aria-valuenow={books.percent}>
          <span style={{ width: `${books.percent}%` }} />
        </div>}
        {progress && !progress.admin && progress.character_budget !== null && <p className="village-muted">
          Faltam {progress.lines_to_next} linhas confirmadas para o próximo morador.
        </p>}
        <Link className="primary-button village-cta" to="/contributions">Corrigir mais registros</Link>
      </section>

      {manifest?.helped && !progress?.admin && <section aria-label="Quem você ajudou a revelar" className="village-helped">
        <h3><HandHeart size={16} aria-hidden="true" /> Quem você ajudou a revelar</h3>
        {manifest.helped.count > 0 ? <>
          <p className="village-muted">{manifest.helped.count === 1 ? 'Uma pessoa desta vila aparece' : `${manifest.helped.count} pessoas desta vila aparecem`} em registros de páginas em que você trabalhou.</p>
          <ul className="village-helped-list">
            {manifest.helped.persons.map(person => <li key={person.id}>
              <button type="button" className="text-link" onClick={() => props.onPerson(person.id, person.name)}>{person.name}</button>
            </li>)}
          </ul>
        </> : <p className="village-muted">Ainda ninguém desta vila. Quando você salvar trabalho numa página, as pessoas dos registros dela ganham o selo «Você ajudou».</p>}
      </section>}

      <section aria-label="Filtros">
        <h3>Filtros</h3>
        <div className="village-chip-row" role="group" aria-label="Idade">
          <button type="button" className="chip" aria-pressed={filter.ages.child} onClick={() => setAge('child')}>Crianças</button>
          <button type="button" className="chip" aria-pressed={filter.ages.adult} onClick={() => setAge('adult')}>Adultos</button>
          <button type="button" className="chip" aria-pressed={filter.ages.elder} onClick={() => setAge('elder')}>Idosos</button>
        </div>
        <div className="segmented village-segmented" role="group" aria-label="Sexo">
          {([['all', 'Todos'], ['F', 'Mulheres'], ['M', 'Homens']] as const).map(([value, label]) =>
            <button key={value} type="button" aria-pressed={filter.sex === value} onClick={() => onFilter({ ...filter, sex: value })}>{label}</button>)}
        </div>
        <label className="village-switch-row">
          <span>Só pessoas de assentos validados</span>
          <button type="button" role="switch" className="switch" aria-checked={filter.verifiedOnly} onClick={() => onFilter({ ...filter, verifiedOnly: !filter.verifiedOnly })} />
        </label>
        {manifest?.helped && <label className="village-switch-row">
          <span>Só quem eu ajudei a revelar</span>
          <button type="button" role="switch" className="switch" aria-checked={Boolean(filter.helpedOnly)} onClick={() => onFilter({ ...filter, helpedOnly: !filter.helpedOnly })} />
        </label>}
        <label className="village-switch-row">
          <span>Sombras</span>
          <button type="button" role="switch" className="switch" aria-checked={props.shadows} onClick={() => props.onShadows(!props.shadows)} />
        </label>
      </section>

      <section aria-label="Lugares">
        <h3>Lugares</h3>
        <div className="village-place-buttons">
          <button type="button" className="secondary-button" onClick={() => props.onLandmark('church')}><Church size={16} /> Igreja</button>
          <button type="button" className="secondary-button" onClick={() => props.onLandmark('cemetery')}><DeathIcon size={16} /> Cemitério</button>
          <button type="button" className="icon-button" onClick={props.onResetView} aria-label="Voltar ao largo" title="Voltar ao largo"><RotateCcw size={16} /></button>
        </div>
      </section>

      {progress && <section aria-label="Interações">
        <h3>Interações</h3>
        <ul className="village-tiers">
          {progress.tiers.map(tier => <li key={tier.key} className={tier.unlocked ? 'is-unlocked' : ''}>
            {tier.unlocked ? <LockOpen size={14} /> : <Lock size={14} />}
            <span>{tier.label}</span>
            {!tier.unlocked && <small>{tier.lines} linhas</small>}
          </li>)}
        </ul>
      </section>}
    </aside>
  )
}
