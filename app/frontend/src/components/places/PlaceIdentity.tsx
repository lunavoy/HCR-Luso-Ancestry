import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Archive, BookOpen, ExternalLink, Flag, Landmark, Loader2, RefreshCw, Shield, Trash2 } from 'lucide-react'
import { placeIdentity } from '../../services/placeIdentityService'
import type { Place } from '../../types/domain'
import type { HeraldryPreview, PlaceHeraldry, PlaceProfile, PlaceWikipedia } from '../../types/placeIdentity'
import './placeIdentity.css'

const kindLabel: Record<string, string> = {
  freguesia_atual: 'Freguesia atual', freguesia: 'Freguesia histórica',
  concelho_atual: 'Concelho atual', concelho: 'Concelho histórico',
}
const statusLabel: Record<string, string> = { active: 'Em vigor', extinct: 'Extinta', historical: 'Histórica', unknown: 'Situação por verificar' }
const ptDate = (value?: string | null) => value ? new Date(`${value}T00:00:00`).toLocaleDateString('pt-PT') : ''
const year = (value?: string | null) => value ? value.slice(0, 4) : ''
const message = (error: unknown) => error instanceof Error ? error.message : 'Não foi possível concluir.'

/** Período administrativo da freguesia (extintas mostram o ano de extinção). */
export function placePeriod(place: Place) {
  if (place.administrative_status === 'extinct' || place.valid_to) return `${year(place.valid_from) || '…'} – ${year(place.valid_to) || '?'}`
  return place.valid_from ? `desde ${year(place.valid_from)}` : ''
}

export function HeraldryCredit({ heraldry }: { heraldry: PlaceHeraldry }) {
  return <small className="heraldry-credit">Imagens: <a href={heraldry.source_url} target="_blank" rel="noreferrer">{heraldry.credit.name} <ExternalLink size={11} /></a> · ordenação publicada em Diário da República</small>
}

/** Cartão compacto: usado no mapa (painel lateral). */
export function PlaceSummaryCard({ profile, progress, admin = true, children }: { profile: PlaceProfile; progress?: { done: number; documents: number }; admin?: boolean; children?: React.ReactNode }) {
  const { place, heraldry, wikipedia, collections } = profile
  return (
    <article className="place-card">
      <header className="place-card-header">
        <div className="place-arms">{heraldry?.arms_image_url ? <img src={heraldry.arms_image_url} alt={`Brasão de ${place.name}`} loading="lazy" /> : <Shield size={30} aria-hidden="true" />}</div>
        <div>
          <span className="eyebrow">{kindLabel[place.kind] ?? place.kind}</span>
          <h3>{place.name}</h3>
          <div className="place-badges">
            <span className={`badge ${place.administrative_status === 'active' ? 'tone-success' : ''}`}>{statusLabel[place.administrative_status ?? 'unknown']}</span>
            {placePeriod(place) && <span className="badge">{placePeriod(place)}</span>}
          </div>
        </div>
      </header>
      {heraldry?.orago && <p className="place-line"><Landmark size={14} aria-hidden="true" /> Orago: <strong>{heraldry.orago}</strong></p>}
      {heraldry && heraldry.has_official_arms && <p className="place-line muted">Brasão adotado em {year(heraldry.publication_date) || year(heraldry.assembly_date) || '—'} (não é contemporâneo dos registos antigos).</p>}
      {heraldry?.merged_from.length ? <p className="place-line muted">Agrega as antigas freguesias de {heraldry.merged_from.join(', ')}.</p> : null}
      {progress && <div className="place-progress"><span>{progress.done} de {progress.documents} {progress.documents === 1 ? 'livro concluído' : 'livros concluídos'}</span><progress className="book-progress" value={progress.done} max={progress.documents || 1} /></div>}
      {children}
      {admin && collections.length > 0 && <ul className="place-collections">{collections.map(collection => <li key={collection.id}>
        <Link to={`/collections/${collection.id}`}><Archive size={14} aria-hidden="true" /><span>{collection.title}<small>{collection.books} {collection.books === 1 ? 'livro' : 'livros'}{collection.period ? ` · ${collection.period}` : ''}</small></span></Link></li>)}</ul>}
      {wikipedia?.extract && <p className="place-extract">{wikipedia.extract.length > 260 ? `${wikipedia.extract.slice(0, 260).trimEnd()}…` : wikipedia.extract}</p>}
      <footer className="place-card-footer">
        {admin && <Link className="secondary-button" to={`/organization?place=${place.id}`}>Abrir ficha completa</Link>}
        {heraldry && <HeraldryCredit heraldry={heraldry} />}
      </footer>
    </article>
  )
}

/** Leitura da identidade: heráldica e Wikipédia, sem formulários de importação. */
export function PlaceIdentityRead({ profile }: { profile: PlaceProfile }) {
  const { place, heraldry, wikipedia } = profile
  const municipio = place.kind.startsWith('concelho')
  return (
    <div className="place-identity">
      {heraldry ? <HeraldrySection heraldry={heraldry} municipio={municipio} /> : <p className="empty-note">Nenhuma heráldica associada a esta unidade.</p>}
      <section className="place-section">
        <h3><BookOpen size={16} aria-hidden="true" /> Wikipédia</h3>
        {wikipedia ? <WikipediaSection wikipedia={wikipedia} /> : <p className="empty-note">Sem artigo da Wikipédia associado.</p>}
      </section>
    </div>
  )
}

/** Importações admin (heráldica/Wikipédia): devem ficar recolhidas em acordeão/menu. */
export function PlaceIdentityImports({ profile, admin, onChange }: { profile: PlaceProfile; admin: boolean; onChange: (profile: PlaceProfile) => void }) {
  const { place, heraldry, wikipedia } = profile
  if (!admin) return null
  return (
    <div className="place-identity place-identity-admin">
      <HeraldryImport place={place} current={heraldry} onSaved={value => onChange({ ...profile, heraldry: value })} onRemoved={() => onChange({ ...profile, heraldry: null })} />
      <WikipediaImport place={place} current={wikipedia} onSaved={value => onChange({ ...profile, wikipedia: value })} onRemoved={() => onChange({ ...profile, wikipedia: null })} />
    </div>
  )
}

export function PlaceHeraldryImport({ place, current, admin, onChange }: {
  place: Place
  current: PlaceHeraldry | null
  admin: boolean
  onChange: (heraldry: PlaceHeraldry | null) => void
}) {
  if (!admin) return null
  return <HeraldryImport place={place} current={current} onSaved={onChange} onRemoved={() => onChange(null)} />
}

/** Aba Identidade da ficha: heráldica, Wikipédia e importação (admin). */
export function PlaceIdentityPanel({ profile, admin, onChange }: { profile: PlaceProfile; admin: boolean; onChange: (profile: PlaceProfile) => void }) {
  return <>
    <PlaceIdentityRead profile={profile} />
    <PlaceIdentityImports profile={profile} admin={admin} onChange={onChange} />
  </>
}

function HeraldrySection({ heraldry, municipio = false }: { heraldry: PlaceHeraldry; municipio?: boolean }) {
  return (
    <section className="place-section">
      <h3><Shield size={16} aria-hidden="true" /> Heráldica {heraldry.source_name && <small>· {heraldry.source_name}</small>}</h3>
      <div className="place-facts">
        {heraldry.orago && <div><small>Orago</small><strong>{heraldry.orago}</strong></div>}
        {heraldry.seat && <div><small>Sede</small><strong>{heraldry.seat}</strong></div>}
        {heraldry.area_km2 != null && <div><small>Área</small><strong>{String(heraldry.area_km2).replace('.', ',')} km²</strong></div>}
      </div>
      {heraldry.creation_act && <p className="place-line">Criada pela {heraldry.creation_act}{heraldry.merged_from.length ? `, agregando ${heraldry.merged_from.join(', ')}` : ''}.</p>}
      {heraldry.has_official_arms ? <div className="heraldry-grid">
        <figure className="heraldry-figure">{heraldry.arms_image_url && <img src={heraldry.arms_image_url} alt={`Brasão de ${heraldry.source_name}`} loading="lazy" />}
          <figcaption><strong>Armas</strong>{heraldry.arms_blazon}</figcaption></figure>
        <figure className="heraldry-figure">{heraldry.flag_image_url ? <img src={heraldry.flag_image_url} alt={`Bandeira e estandarte de ${heraldry.source_name}`} loading="lazy" /> : <Flag size={28} aria-hidden="true" />}
          <figcaption><strong>Bandeira</strong>{heraldry.flag_blazon || '—'}</figcaption></figure>
      </div> : <p className="alert">Os símbolos heráldicos desta freguesia não estão publicados ou legalizados.</p>}
      {(heraldry.opinion_date || heraldry.assembly_date || heraldry.publication) && <ol className="heraldry-steps">
        {heraldry.opinion_date && <li><small>{ptDate(heraldry.opinion_date)}</small>Parecer da Comissão de Heráldica da Associação dos Arqueólogos Portugueses</li>}
        {heraldry.assembly_date && <li><small>{ptDate(heraldry.assembly_date)}</small>{municipio ? 'Aprovação em Assembleia Municipal' : 'Aprovação em Assembleia de Freguesia'}</li>}
        {heraldry.publication && <li><small>{ptDate(heraldry.publication_date)}</small>{heraldry.publication}</li>}
        {heraldry.dgal_registry && <li><small>DGAL</small>Registo n.º {heraldry.dgal_registry}</li>}
      </ol>}
      <p className="place-line muted">{municipio
        ? 'O brasão do município é, em geral, uma criação recente. Use-o para identificar o concelho, não como símbolo da época dos registos.'
        : 'Os brasões de freguesia são, em geral, criações das últimas décadas. Use-os para identificar a freguesia, não como símbolo da época dos registos.'}</p>
      <HeraldryCredit heraldry={heraldry} />
    </section>
  )
}

function WikipediaSection({ wikipedia }: { wikipedia: PlaceWikipedia }) {
  return <div className="place-wikipedia">
    <p>{wikipedia.extract}</p>
    <small>Fonte: <a href={wikipedia.url} target="_blank" rel="noreferrer">Wikipédia — {wikipedia.title} <ExternalLink size={11} /></a>{wikipedia.revision_id ? ` (revisão ${wikipedia.revision_id})` : ''} · texto sob {wikipedia.license}</small>
  </div>
}

function ImportForm({ label, placeholder, busy, onSubmit }: { label: string; placeholder: string; busy: boolean; onSubmit: (url: string) => void }) {
  const [url, setUrl] = useState('')
  const submit = () => { if (url.trim()) onSubmit(url.trim()) }
  return <div className="place-import">
    <label><span>{label}</span><input type="url" value={url} onChange={event => setUrl(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); submit() } }} placeholder={placeholder} required /></label>
    <button className="secondary-button" type="button" disabled={busy || !url.trim()} onClick={submit}>
      {busy ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />} Ler página
    </button>
  </div>
}

function HeraldryImport({ place, current, onSaved, onRemoved }: { place: Place; current: PlaceHeraldry | null; onSaved: (value: PlaceHeraldry) => void; onRemoved: () => void }) {
  const [preview, setPreview] = useState<HeraldryPreview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action() } catch (reason) { setError(message(reason)) } finally { setBusy(false) } }
  const municipio = place.kind.startsWith('concelho')
  const expectedKind = municipio ? 'concelho' : 'freguesia'
  const matches = preview?.candidates.some(candidate => candidate.id === place.id)
  const wrongKind = Boolean(preview?.heraldry.kind && preview.heraldry.kind !== expectedKind)
  return <details className="place-admin">
    <summary>{current ? 'Atualizar heráldica' : 'Importar heráldica'} <small>(administração)</small></summary>
    {municipio
      ? <p className="place-line muted">Cole o link do município no <a href="https://www.heraldicacivica.com/" target="_blank" rel="noreferrer">Heráldica Cívica</a> (ex.: …/grd.html para a Guarda).</p>
      : <p className="place-line muted">Cole o link da freguesia no <a href="https://www.heraldicacivica.com/" target="_blank" rel="noreferrer">Heráldica Cívica</a>. Para freguesias extintas, use a página antiga (ex.: …/vlp-tinhela.html), não a da união.</p>}
    <ImportForm label={municipio ? 'Página do município' : 'Página da freguesia'}
      placeholder={municipio ? 'https://www.heraldicacivica.com/grd.html' : 'https://www.heraldicacivica.com/vlp-svalha.html'} busy={busy}
      onSubmit={url => void run(async () => setPreview(await placeIdentity.resolveHeraldry(url)))} />
    {preview && <div className="place-preview">
      <strong>{preview.heraldry.source_name}</strong>
      {preview.heraldry.arms_image_url && <img src={preview.heraldry.arms_image_url} alt="" />}
      <small>{preview.heraldry.has_official_arms ? preview.heraldry.publication || 'Ordenação sem data de publicação' : 'Sem símbolos legalizados'}</small>
      {wrongKind && <p className="alert" role="alert">Esta página é de {preview.heraldry.kind === 'concelho' ? 'um município' : 'uma freguesia'}, não corresponde a {place.name}.</p>}
      {!matches && <p className="alert" role="alert">Esta ficha parece ser de outra {municipio ? 'unidade' : 'freguesia'} ({preview.candidates.map(item => item.name).join(', ') || 'sem correspondência'}). Confira antes de associar.</p>}
      <button className="primary-button" type="button" disabled={busy || wrongKind} onClick={() => void run(async () => { onSaved(await placeIdentity.saveHeraldry(place.id, preview.heraldry.source_url)); setPreview(undefined) })}>Associar a {place.name}</button>
    </div>}
    {current && <button className="btn danger small" type="button" disabled={busy} onClick={() => void run(async () => { await placeIdentity.removeHeraldry(place.id); onRemoved() })}><Trash2 size={14} /> Remover heráldica</button>}
    {error && <p className="error-text" role="alert">{error}</p>}
  </details>
}

function WikipediaImport({ place, current, onSaved, onRemoved }: { place: Place; current: PlaceWikipedia | null; onSaved: (value: PlaceWikipedia) => void; onRemoved: () => void }) {
  const [preview, setPreview] = useState<{ url: string; value: PlaceWikipedia }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action() } catch (reason) { setError(message(reason)) } finally { setBusy(false) } }
  return <details className="place-admin">
    <summary>{current ? 'Atualizar artigo da Wikipédia' : 'Importar artigo da Wikipédia'} <small>(administração)</small></summary>
    <ImportForm label="Artigo" placeholder={`https://pt.wikipedia.org/wiki/${place.name.replace(/ /g, '_')}`} busy={busy}
      onSubmit={url => void run(async () => setPreview({ url, value: await placeIdentity.resolveWikipedia(url) }))} />
    {preview && <div className="place-preview"><strong>{preview.value.title}</strong><small>{preview.value.extract.slice(0, 220)}…</small>
      <button className="primary-button" type="button" disabled={busy} onClick={() => void run(async () => { onSaved(await placeIdentity.saveWikipedia(place.id, preview.url)); setPreview(undefined) })}>Associar a {place.name}</button></div>}
    {current && <button className="btn danger small" type="button" disabled={busy} onClick={() => void run(async () => { await placeIdentity.removeWikipedia(place.id); onRemoved() })}><Trash2 size={14} /> Remover artigo</button>}
    {error && <p className="error-text" role="alert">{error}</p>}
  </details>
}

/** Aba Acervo: coleções da freguesia. */
export function PlaceCollections({ profile }: { profile: PlaceProfile }) {
  if (!profile.collections.length) return <p className="empty-note">Nenhuma coleção ligada a esta unidade.</p>
  return <ul className="place-collections large">{profile.collections.map(collection => <li key={collection.id}>
    <Link to={`/collections/${collection.id}`}><Archive size={16} aria-hidden="true" /><span>{collection.title}<small>{collection.subtitle}{collection.subtitle ? ' · ' : ''}{collection.books} {collection.books === 1 ? 'livro' : 'livros'} · {collection.pages} imagens{collection.period ? ` · ${collection.period}` : ''}</small></span></Link></li>)}</ul>
}
