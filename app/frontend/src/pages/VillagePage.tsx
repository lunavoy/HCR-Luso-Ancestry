import { useCallback, useEffect, useRef, useState } from 'react'
import { Church, Play, RotateCcw, Users, X } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { getMissionPlaque, type MissionPlaque } from '../services/missionService'
import './mission.css'
import { useAccountAccess } from '../components/auth/AccountAccess'
import type { FigureKind } from '../village/characters'
import { CharacterLineup } from '../village/CharacterLineup'
import { ApiVillageSource, listVillagePlaces } from '../village/source'
import type { ParishEvent, VillageManifest, VillagePerson, VillagePlace, VillageSource, VillageSummary } from '../village/types'
import { VillageEngine, type VillageFilter, type VillageTarget } from '../village/VillageEngine'
import { VillageMenu } from '../village/VillageMenu'
import { VillageSearch } from '../village/VillageSearch'
import { VillageStatsSection } from '../village/VillageStats'
import { CemeteryPanel, ChurchPanel, HousePanel, PersonPanel } from '../village/VillagePanels'
import { formatVillageDate, TIMELINE_SPEEDS } from '../village/format'
import { YearTimeline } from '../village/YearTimeline'
import './village.css'

const MENU_KEY = 'luso-village:menu-open'

function figureOf(person: VillagePerson, year: number): FigureKind | null {
  if (person.birth_year !== null && year < person.birth_year) return null
  const end = person.death_year ?? person.end_year
  if (person.death_year !== null && year >= person.death_year) return null
  if (end !== null && year > end) return null
  if (person.priest) return 'man'
  const age = person.birth_year === null ? 35 : year - person.birth_year
  const female = person.sex === 'F'
  if (age < 14) return female ? 'girl' : 'boy'
  if (age >= 60) return female ? 'oldWoman' : 'oldMan'
  return female ? 'woman' : 'man'
}

function readMenuOpen() {
  try { return localStorage.getItem(MENU_KEY) !== '0' } catch { return true }
}

type Mode = { kind: 'place'; id: string }

export function VillagePage() {
  const { admin, canValidate } = useAccountAccess()
  // Vindo do mapa ou da missão: ?place= abre essa vila; ?mission= põe o batizado na igreja.
  const [params] = useSearchParams()
  const placeParam = params.get('place')
  const missionParam = params.get('mission')
  const [plaque, setPlaque] = useState<MissionPlaque | null>(null)
  const [plaqueOpen, setPlaqueOpen] = useState(true)
  useEffect(() => {
    if (!missionParam) return
    getMissionPlaque(missionParam).then(setPlaque).catch(() => setPlaque(null))
  }, [missionParam])
  const stageRef = useRef<HTMLDivElement>(null)
  const labelRef = useRef<HTMLDivElement>(null)
  const hoverRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<VillageEngine | null>(null)

  const [places, setPlaces] = useState<VillagePlace[] | null>(null)
  const [mode, setMode] = useState<Mode | null>(null)
  const [source, setSource] = useState<VillageSource | null>(null)
  const [manifest, setManifest] = useState<VillageManifest | null>(null)
  const [summary, setSummary] = useState<VillageSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [year, setYear] = useState(1900)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(0)
  const [target, setTarget] = useState<VillageTarget | null>(null)
  const [stagedEvent, setStagedEvent] = useState<ParishEvent | null>(null)
  /** Cena do evento em exibição e se já terminou (para mostrar «Rever»). */
  const [ceremony, setCeremony] = useState<{ event: ParishEvent; ended: boolean } | null>(null)
  const [shadows, setShadows] = useState(true)
  const [showModels, setShowModels] = useState(false)
  const [menuOpen, setMenuOpen] = useState(readMenuOpen)
  const [filter, setFilter] = useState<VillageFilter>({ ages: { child: true, adult: true, elder: true }, sex: 'all', verifiedOnly: false, helpedOnly: false })

  // Vilas disponíveis (uma por local com pessoas documentadas).
  useEffect(() => {
    let alive = true
    listVillagePlaces().then(data => {
      if (!alive) return
      setPlaces(data.villages)
      const wanted = placeParam && data.villages.some(v => v.id === placeParam) ? placeParam : null
      setMode(current => current ?? (wanted ? { kind: 'place', id: wanted } : data.villages[0] ? { kind: 'place', id: data.villages[0].id } : null))
      if (placeParam && !wanted) setNotice('Esta vila ainda não tem residências ou visitas documentadas.')
    }).catch(err => alive && setError(err instanceof Error ? err.message : 'Não foi possível carregar as vilas.'))
    return () => { alive = false }
  }, [placeParam])

  // Missão concluída: o batizado vai até o largo da igreja, no ano do batismo.
  useEffect(() => {
    if (!plaque || !manifest || manifest.place.id !== plaque.village.place_id) return
    const personId = plaque.person_id
    if (plaque.year) setYear(plaque.year)
    engineRef.current?.resetView()
    if (!personId) return
    let tries = 0
    const timer = window.setInterval(() => {
      const engine = engineRef.current
      tries += 1
      if (engine?.isLoaded(personId)) {
        engine.stageEvent([personId])
        window.clearInterval(timer)
      } else if (tries > 20) window.clearInterval(timer)
    }, 500)
    return () => window.clearInterval(timer)
  }, [plaque, manifest])

  // Motor 3D: criado uma vez e reaproveitado entre vilas.
  useEffect(() => {
    const host = stageRef.current
    if (!host) return
    let engine: VillageEngine
    try {
      engine = new VillageEngine(host, {
        onSelect: next => setTarget(next),
        onStats: () => {},
        onChunkError: message => setNotice(message),
        onCeremonyEnd: () => setCeremony(current => current ? { ...current, ended: true } : current),
      })
    } catch {
      setError('Este navegador não conseguiu iniciar o WebGL necessário para a vila 3D.')
      return
    }
    engine.setOverlay(labelRef.current, hoverRef.current)
    engineRef.current = engine
    return () => { engine.dispose(); engineRef.current = null }
  }, [])

  // Troca de vila.
  useEffect(() => {
    if (!mode) return
    let alive = true
    const next: VillageSource = new ApiVillageSource(mode.id)
    setManifest(null)
    setSummary(null)
    setTarget(null)
    setStagedEvent(null)
    setNotice(null)
    next.manifest().then(data => {
      if (!alive) return
      setSource(next)
      setManifest(data)
      const min = data.year_min ?? 1900
      const max = data.year_max ?? min
      let restored = 0
      try { restored = Number(localStorage.getItem(`village.year.${mode.id}`)) } catch { /* armazenamento indisponível */ }
      const latest = Math.max(min, Math.min(max, new Date().getFullYear()))
      setYear(restored >= min && restored <= latest ? restored : data.documented_year ?? Math.round((min + latest) / 2))
      engineRef.current?.setVillage(next, data)
      engineRef.current?.setTiers(data.progress.tiers.filter(t => t.unlocked).map(t => t.key))
    }).catch(err => alive && setError(err instanceof Error ? err.message : 'Não foi possível abrir esta vila.'))
    next.summary().then(data => alive && setSummary(data)).catch(() => {})
    return () => { alive = false }
  }, [mode])

  useEffect(() => { engineRef.current?.setYear(year) }, [year, manifest])
  useEffect(() => {
    if (!mode || manifest?.place.id !== mode.id) return
    try { localStorage.setItem(`village.year.${mode.id}`, String(year)) } catch { /* armazenamento indisponível */ }
  }, [manifest, mode, source, year])
  useEffect(() => { engineRef.current?.setShadows(shadows) }, [shadows])
  useEffect(() => { engineRef.current?.setFilter(filter) }, [filter, manifest])
  useEffect(() => {
    try { localStorage.setItem(MENU_KEY, menuOpen ? '1' : '0') } catch { /* preferência opcional */ }
  }, [menuOpen])

  const yearMin = manifest?.year_min ?? 1850
  const yearMax = Math.max(yearMin, Math.min(manifest?.year_max ?? 1950, new Date().getFullYear()))

  // O tempo corre de ano em ano.
  useEffect(() => {
    if (!playing) return
    const timer = window.setInterval(() => {
      setYear(current => (current >= yearMax ? current : current + 1))
    }, TIMELINE_SPEEDS[speed].secondsPerYear * 1000)
    return () => window.clearInterval(timer)
  }, [playing, speed, yearMax])
  useEffect(() => {
    if (playing && year >= yearMax) setPlaying(false)
  }, [playing, year, yearMax])

  const changeYear = useCallback((next: number) => {
    setYear(next)
    if (stagedEvent && next !== stagedEvent.year) {
      setStagedEvent(null)
      engineRef.current?.clearStage()
    }
  }, [stagedEvent])

  const openPerson = useCallback((id: string, name: string) => {
    if (engineRef.current?.isLoaded(id)) {
      setNotice(null)
      engineRef.current.select(id, true)
    } else {
      setNotice(`${name} não está visível agora: pode viver noutra vila, numa parte da vila fora da vista ou fora do ano escolhido.`)
    }
  }, [])

  const watchEvent = useCallback((event: ParishEvent) => {
    if (!event.year) return
    setPlaying(false)
    setYear(event.year)
    setStagedEvent(event)
    engineRef.current?.setYear(event.year)
    engineRef.current?.clearSelection()
    // A cena: batismo, casamento ou óbito na porta da igreja, no ano e dia do registro.
    engineRef.current?.playCeremony(event)
    setCeremony({ event, ended: false })
  }, [])

  const clearEvent = useCallback(() => {
    setStagedEvent(null)
    setCeremony(null)
    engineRef.current?.clearStage()
    engineRef.current?.stopCeremony()
  }, [])

  const replayEvent = useCallback(() => {
    engineRef.current?.replayCeremony()
    setCeremony(current => current ? { ...current, ended: false } : current)
  }, [])

  const closePanel = useCallback(() => engineRef.current?.clearSelection(), [])

  const cacheKey = manifest?.place.id ?? ''

  return (
    <main className="page-shell village-page">
      <section className="page-heading heading-with-action">
        <div>
          <p className="eyebrow">Memória viva · pessoas documentadas</p>
          <h1>Vila dos antepassados</h1>
          <p>As casas aparecem nos anos com residência documentada. Quem participou de um evento na localidade pode aparecer como visitante.</p>
        </div>
        <div className="village-heading-actions">
          <VillageSearch places={places} currentId={mode?.id ?? null} onSelect={id => setMode({ kind: 'place', id })} />
          <button className="secondary-button" type="button" onClick={() => setShowModels(true)}><Users size={16} /> Ver modelos</button>
        </div>
      </section>

      {error && <p className="alert error" role="alert">{error}</p>}
      {places && places.length === 0 && !mode && <p className="alert info">
        Ainda não há pessoas com local de nascimento ou batismo validado. A vila aparece aqui quando os primeiros assentos forem validados.
      </p>}

      <section className="village-stage" aria-label="Vila 3D">
        <div className="village-viewport" ref={stageRef} />
        <div className="village-name-tag" ref={labelRef} hidden>{target?.type === 'person' ? target.person.name + (target.person.visitor ? ' · Visitante' : '') : ''}</div>
        <div className="village-hover-tag" ref={hoverRef} hidden />

        <VillageMenu open={menuOpen} onToggle={() => setMenuOpen(o => !o)} manifest={manifest} summary={summary}
          filter={filter} onFilter={setFilter} shadows={shadows} onShadows={setShadows}
          onLandmark={type => engineRef.current?.selectLandmark(type)} onResetView={() => engineRef.current?.resetView()} onPerson={openPerson} />

        {plaque && plaqueOpen && manifest?.place.id === plaque.village.place_id && <div className="mission-plaque" role="status">
          <button type="button" className="icon-button small" onClick={() => setPlaqueOpen(false)} aria-label="Fechar placa"><X size={14} /></button>
          <small><Church size={13} aria-hidden="true" /> Igreja de {plaque.village.name}</small>
          <h2>{plaque.name ?? 'Batizado'}</h2>
          <p>Batizado{plaque.date_label ? ` em ${plaque.date_label}` : ''}{plaque.place ? ` · ${plaque.place}` : ''}</p>
          <p><small>Trazido à vila por</small> <strong>{plaque.contributor}</strong></p>
          <ul>
            <li>1 registro delimitado</li>
            {plaque.counts.lines ? <li>{plaque.counts.lines} linhas conferidas</li> : null}
            {plaque.counts.words ? <li>{plaque.counts.words} palavras conferidas</li> : null}
            <li>3 informações encontradas</li>
            <li>1 data corrigida</li>
          </ul>
          <Link className="btn quiet small" to="/missao">Fazer outra missão</Link>
        </div>}
        {ceremony && <div className="ceremony-caption" role="status">
          <span className="eyebrow">{ceremony.event.type_label} · {formatVillageDate(ceremony.event.date, ceremony.event.date_detail) ?? ceremony.event.year}</span>
          <strong>{ceremony.event.label}</strong>
          <small>{ceremony.event.type === 'baptism' ? 'A família leva o bebê ao padre, na porta da igreja.' : ceremony.event.type === 'marriage' ? 'Os noivos chegam de mãos dadas diante do padre.' : 'O padre encomenda a alma diante do caixão.'} Só aparecem com nome as pessoas confirmadas no registro.</small>
          <div className="ceremony-actions">
            <button type="button" className="secondary-button small" onClick={replayEvent}>{ceremony.ended ? <RotateCcw size={14} /> : <Play size={14} />} {ceremony.ended ? 'Rever' : 'Recomeçar'}</button>
            <button type="button" className="btn quiet small" onClick={clearEvent}><X size={14} /> Fechar</button>
          </div>
        </div>}
        {notice && <div className="village-notice alert info" role="status">
          <p>{notice}</p>
          <button type="button" className="icon-button small" onClick={() => setNotice(null)} aria-label="Fechar aviso"><X size={14} /></button>
        </div>}

        {source && target?.type === 'person' && <PersonPanel person={target.person} figure={figureOf(target.person, year)} year={year}
          source={source} canOpenRecords={admin || canValidate} onClose={closePanel} onPerson={openPerson}
          onCenter={() => engineRef.current?.select(target.person.id, true)} />}
        {source && target?.type === 'house' && <HousePanel key={target.houseId} houseId={target.houseId} year={year} locked={target.locked}
          source={source} onClose={closePanel} onPerson={openPerson} />}
        {source && target?.type === 'church' && <ChurchPanel source={source} cacheKey={cacheKey} onClose={closePanel}
          onWatch={watchEvent} onPerson={openPerson} />}
        {source && target?.type === 'cemetery' && <CemeteryPanel source={source} cacheKey={cacheKey} year={year}
          onClose={closePanel} onPerson={openPerson} />}

        <YearTimeline year={year} min={yearMin} max={yearMax} playing={playing} speed={speed} event={stagedEvent}
          onYear={changeYear} onPlaying={setPlaying} onSpeed={setSpeed} onClearEvent={clearEvent} />
      </section>

      {source && manifest && <VillageStatsSection source={source} cacheKey={cacheKey} placeName={manifest.place.name}
        year={year} yearMin={yearMin} yearMax={yearMax} onYear={changeYear} />}

      {showModels && <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Modelos de personagens" onClick={() => setShowModels(false)}>
        <div className="modal village-models" onClick={event => event.stopPropagation()}>
          <header>
            <div>
              <p className="eyebrow">Personagens</p>
              <h2>Modelos da vila</h2>
              <p>Bebê até os 2 anos, criança dos 3 aos 13, adulto dos 14 aos 59 e idoso a partir dos 60.</p>
            </div>
            <button type="button" className="icon-button" onClick={() => setShowModels(false)} aria-label="Fechar"><X size={16} /></button>
          </header>
          <CharacterLineup />
        </div>
      </div>}
    </main>
  )
}
