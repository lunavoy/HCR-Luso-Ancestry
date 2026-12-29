import { ArrowRight, CalendarDays, Check, Church, Map as MapIcon, MapPin, RefreshCw, SkipForward, Sparkles, UserRound } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { apiDataService } from '../services/dataService'
import {
  getCurrentMission, getMissionExample, MISSION_STEPS, type MissionExample, saveMissionBasics, saveMissionDate, skipMission, startMission, tagMission,
  type Mission, type MissionMention,
} from '../services/missionService'
import type { Annotation, Page, Point } from '../types/domain'
import './mission.css'
import '../styles/stages.css'
import { PolygonCrop as Crop } from '../components/ui/PolygonCrop'

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

/** Os 6 passos agrupados nas abas de etapa; a Vila é a recompensa, fora da sequência. */
const MISSION_GROUPS: { stage: string; steps: number[] }[] = [
  { stage: 'Segmentar', steps: [1, 2, 3, 4] },
  { stage: 'Contextualizar', steps: [5, 6] },
]
export function MissionSteps({ step }: { step: number }) {
  return <>
    <div className="mission-stage-steps">
      {MISSION_GROUPS.map(group => <section key={group.stage} aria-label={`Etapa ${group.stage}`}>
        <h3 className="mission-stage-label">{group.stage}</h3>
        <ol className="mission-steps">
          {group.steps.map(n => {
            const item = MISSION_STEPS[n - 1]
            const state = n < step ? 'done' : n === step ? 'current' : 'next'
            return <li key={item.title} className={`is-${state}`} aria-current={state === 'current' ? 'step' : undefined}>
              <span className="mission-step-dot">{state === 'done' ? <><Check size={13} aria-hidden="true" /><span className="visually-hidden">feito</span></> : n}</span>
              <span className="mission-step-label">{item.short}</span>
            </li>
          })}
        </ol>
      </section>)}
    </div>
    <p className={`mission-reward ${step >= 7 ? 'is-done' : ''}`}><Church size={15} aria-hidden="true" /> Recompensa: {step >= 7 ? 'a pessoa já está na Vila dos antepassados, com o seu crédito.' : 'ao concluir, a pessoa aparece na Vila dos antepassados com o seu crédito.'}</p>
  </>
}

type Field = 'baptized_given_name' | 'place' | 'event_datetime'
const FIELDS: { key: Field; label: string; hint: string; icon: typeof UserRound }[] = [
  { key: 'baptized_given_name', label: 'Nome do batizado', hint: 'Vem depois de “a quem dei o nome de” ou “pozeram o nome de”.', icon: UserRound },
  { key: 'place', label: 'Local do batismo', hint: 'Em geral: “na igreja parochial de …” ou o nome da freguesia.', icon: MapPin },
  { key: 'event_datetime', label: 'Data do batismo', hint: 'Começa com “Aos … dias do mez de …”.', icon: CalendarDays },
]
interface Token { key: string; lineId: string; index: number; text: string }

function tokensOf(lines: Annotation[], words: Annotation[]): { line: Annotation; tokens: Token[] }[] {
  return lines.map(line => {
    // A linha corrigida por uma pessoa vale mais que as palavras lidas pelo Kraken.
    const own = words.filter(w => w.parentId === line.id).sort((a, b) => a.readingOrder - b.readingOrder)
    const texts = line.correctedText?.trim() ? line.correctedText.trim().split(/\s+/)
      : own.length ? own.map(w => (w.correctedText || w.predictedText || '').trim())
      : (line.predictedText || '').split(/\s+/)
    return { line, tokens: texts.filter(Boolean).map((text, index) => ({ key: `${line.id}:${index}`, lineId: line.id, index, text })) }
  })
}

/** Exemplo resolvido: o batismo de José Maria já com as 3 informações marcadas. */
function ExampleBasics({ example, page, onContinue }: { example: MissionExample; page?: Page; onContinue: () => void }) {
  const toPoints = (polygon: number[][]): Point[] => polygon.map(([x, y]) => ({ x, y }))
  const fieldOf = (lineId: string, index: number) => example.marks.find(m => m.line_id === lineId && index >= m.token_start && index <= m.token_end)?.field
  return <div className="mission-example">
    <p className="mission-example-title"><Sparkles size={16} /> Exemplo resolvido · batismo de José Maria (Tinhela, 1903)</p>
    <p>Veja como fica quando está pronto. As palavras coloridas são as 3 informações. A escrita é a do livro: “mez”, “anno”, “Ti_ nhella”.</p>
    <div className="mission-field-picker">
      {FIELDS.map(f => { const Icon = f.icon; return <div key={f.key} className={`mission-field is-${f.key} is-active`}><Icon size={16} /><span><strong>{f.label}</strong><small>{example.values[f.key] ?? '—'}</small></span><Check size={15} /></div> })}
    </div>
    <div className="mission-lines">
      {example.lines.map(line => <div className="mission-line" key={line.id}>
        {page?.imageUrl && <Crop src={page.imageUrl} polygon={toPoints(line.polygon)} maxHeight={70} size={{ w: page.width, h: page.height }} />}
        <p>{line.text.split(/\s+/).filter(Boolean).map((word, index) => {
          const field = fieldOf(line.id, index)
          return <span key={index} className={`mission-token is-static ${field ? `is-${field}` : ''}`}>{word}</span>
        })}</p>
      </div>)}
    </div>
    <ul className="mission-example-notes">
      <li><strong>Nome do batizado:</strong> vem depois de “a quem dei o nome de”. É só o nome dado (“José Maria”), sem sobrenome.</li>
      <li><strong>Local:</strong> a igreja ou a freguesia onde foi batizado — aqui “Ti_ nhella, concelho de Valle Passos…”.</li>
      <li><strong>Data:</strong> começa em “Aos …” e pode continuar na linha de baixo (“… mil novecentos e / tres”).</li>
    </ul>
    <button className="primary-button" type="button" onClick={onContinue}>Entendi — agora o meu registro <ArrowRight size={16} /></button>
  </div>
}

function BasicsStep({ mission, page, annotations, onDone }: { mission: Mission; page: Page; annotations: Annotation[]; onDone: (next: Mission) => void }) {
  const lines = useMemo(() => annotations.filter(a => a.type === 'line' && a.parentId === mission.region_id).sort((a, b) => a.readingOrder - b.readingOrder), [annotations, mission.region_id])
  const rows = useMemo(() => tokensOf(lines, annotations.filter(a => a.type === 'word')), [lines, annotations])
  const [active, setActive] = useState<Field>('baptized_given_name')
  const [picked, setPicked] = useState<Record<Field, string[]>>({ baptized_given_name: [], place: [], event_datetime: [] })
  const [values, setValues] = useState<Record<Field, string>>({
    baptized_given_name: mission.basics?.baptized_given_name ?? '', place: mission.basics?.place ?? '', event_datetime: mission.basics?.event_datetime ?? '',
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const order = useMemo(() => rows.flatMap(row => row.tokens.map(t => t.key)), [rows])
  const byKey = useMemo(() => new Map(rows.flatMap(row => row.tokens.map(t => [t.key, t] as const))), [rows])
  const owner = (key: string) => FIELDS.find(f => picked[f.key].includes(key))?.key

  function toggle(token: Token) {
    setPicked(current => {
      const had = current[active].includes(token.key)
      const next = { ...current }
      for (const f of FIELDS) next[f.key] = next[f.key].filter(k => k !== token.key)
      next[active] = had ? next[active] : [...next[active], token.key].sort((a, b) => order.indexOf(a) - order.indexOf(b))
      setValues(v => ({ ...v, [active]: next[active].map(k => byKey.get(k)?.text ?? '').join(' ') }))
      return next
    })
  }

  function mentionsOf(field: Field): MissionMention[] {
    const groups: MissionMention[] = []
    for (const key of picked[field]) {
      const token = byKey.get(key)!
      const last = groups[groups.length - 1]
      if (last && last.line_id === token.lineId && last.token_end === token.index - 1) {
        last.token_end = token.index; last.text += ` ${token.text}`
      } else groups.push({ line_id: token.lineId, token_start: token.index, token_end: token.index, text: token.text })
    }
    return groups
  }

  async function save() {
    setBusy(true); setError('')
    try {
      onDone(await saveMissionBasics(mission.id, values, Object.fromEntries(FIELDS.map(f => [f.key, mentionsOf(f.key)]))))
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível salvar.') } finally { setBusy(false) }
  }

  const ready = FIELDS.every(f => values[f.key].trim())
  return <div className="mission-basics">
    <div className="mission-field-picker" role="radiogroup" aria-label="O que você está marcando">
      {FIELDS.map(f => {
        const Icon = f.icon
        return <button key={f.key} type="button" role="radio" aria-checked={active === f.key} className={`mission-field is-${f.key} ${active === f.key ? 'is-active' : ''}`} onClick={() => setActive(f.key)}>
          <Icon size={16} /><span><strong>{f.label}</strong><small>{values[f.key] || f.hint}</small></span>{values[f.key] && <Check size={15} />}
        </button>
      })}
    </div>
    <p className="mission-tip">Agora clique nas palavras que dizem: <strong>{FIELDS.find(f => f.key === active)?.label}</strong>.</p>
    <div className="mission-lines">
      {rows.map(({ line, tokens }) => <div className="mission-line" key={line.id}>
        {page.imageUrl && <Crop src={page.imageUrl} polygon={line.polygon} maxHeight={70} size={{ w: page.width, h: page.height }} />}
        <p>{tokens.length ? tokens.map(token => {
          const field = owner(token.key)
          return <button key={token.key} type="button" className={`mission-token ${field ? `is-${field}` : ''}`} onClick={() => toggle(token)}>{token.text}</button>
        }) : <small>(a IA não leu texto nesta linha)</small>}</p>
      </div>)}
      {!rows.length && <p>As linhas deste registro não foram encontradas. Volte ao passo das linhas.</p>}
    </div>
    <div className="mission-values">
      {FIELDS.map(f => <label key={f.key} className="transcription-field"><span>{f.label} — como está escrito</span>
        <input value={values[f.key]} onChange={event => setValues(v => ({ ...v, [f.key]: event.target.value }))} placeholder="Clique nas palavras ou escreva" /></label>)}
      <p className="filter-hint">Se a IA leu uma palavra errado, corrija aqui mantendo a grafia antiga (ex.: “mez”, “anno”).</p>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary-button" type="button" disabled={!ready || busy} onClick={() => void save()}>{busy ? 'Salvando…' : 'Pronto, encontrei as 3'} <ArrowRight size={16} /></button>
  </div>
}

function DateStep({ mission, onDone }: { mission: Mission; onDone: (next: Mission) => void }) {
  const initial = mission.basics?.event_date ? new Date(`${mission.basics.event_date}T12:00:00`) : null
  const [day, setDay] = useState(initial ? String(initial.getDate()) : '')
  const [month, setMonth] = useState(initial ? String(initial.getMonth() + 1) : '')
  const [year, setYear] = useState(initial ? String(initial.getFullYear()) : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const d = Number(day), m = Number(month), y = Number(year)
  const valid = d >= 1 && d <= 31 && m >= 1 && m <= 12 && y >= 1500 && y <= 1950
  async function save() {
    setBusy(true); setError('')
    try { onDone(await saveMissionDate(mission.id, d, m, y)) }
    catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível salvar a data.') } finally { setBusy(false) }
  }
  return <div className="mission-date">
    <div className="mission-example compact"><p className="mission-example-title"><Sparkles size={16} /> Exemplo resolvido · José Maria</p>
      <p>“dezenove dias do mez de janeiro do anno de mil novecentos e tres” → <strong>19 / 01 / 1903</strong> (19 de janeiro de 1903)</p></div>
    <blockquote><small>Como está escrito no seu registro</small>{mission.basics?.event_datetime || '—'}</blockquote>
    <div className="mission-date-fields">
      <label className="transcription-field"><span>Dia</span><input inputMode="numeric" maxLength={2} value={day} onChange={e => setDay(e.target.value.replace(/\D/g, ''))} placeholder="19" /></label>
      <label className="transcription-field"><span>Mês</span><select value={month} onChange={e => setMonth(e.target.value)}><option value="">—</option>{MONTHS.map((name, i) => <option key={name} value={i + 1}>{i + 1} · {name}</option>)}</select></label>
      <label className="transcription-field"><span>Ano</span><input inputMode="numeric" maxLength={4} value={year} onChange={e => setYear(e.target.value.replace(/\D/g, ''))} placeholder="1903" /></label>
    </div>
    {valid && <p className="mission-date-preview" role="status"><CalendarDays size={16} /> {d} de {MONTHS[m - 1]} de {y}</p>}
    <p className="filter-hint">Números por extenso: um, dois, três… dez, onze, doze… vinte, trinta. “Mil oitocentos e noventa” = 1890; “mil novecentos e tres” = 1903.</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary-button" type="button" disabled={!valid || busy} onClick={() => void save()}>{busy ? 'Salvando…' : 'Salvar a data e concluir'} <ArrowRight size={16} /></button>
  </div>
}

export function MissionPage() {
  const navigate = useNavigate()
  const [mission, setMission] = useState<Mission | null>()
  const [page, setPage] = useState<Page>()
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [example, setExample] = useState<MissionExample>()
  const [examplePage, setExamplePage] = useState<Page>()
  const [exampleSeen, setExampleSeen] = useState(false)
  const load = useCallback(async () => {
    setError('')
    try { setMission(await getCurrentMission()) } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível carregar a missão.'); setMission(null) }
  }, [])
  useEffect(() => { void load() }, [load])
  const pageId = mission?.page.id
  useEffect(() => {
    if (!pageId) return
    let alive = true
    Promise.all([apiDataService.getPage(pageId), apiDataService.listAnnotations(pageId)])
      .then(([p, list]) => { if (alive) { setPage(p); setAnnotations(list) } }).catch(() => undefined)
    return () => { alive = false }
  }, [pageId, mission?.step])
  const region = annotations.find(a => a.id === mission?.region_id)
  const needsExample = mission?.step === 5
  useEffect(() => {
    if (!needsExample || example) return
    getMissionExample().then(async value => {
      setExample(value)
      setExamplePage(await apiDataService.getPage(value.page_id))
    }).catch(() => setExampleSeen(true))
  }, [needsExample, example])

  async function run(action: () => Promise<Mission>) {
    setBusy(true); setError('')
    try { setMission(await action()) } catch (e) { setError(e instanceof Error ? e.message : 'Algo deu errado.') } finally { setBusy(false) }
  }

  if (mission === undefined) return <main className="page-shell mission-page"><p role="status">Carregando a missão…</p></main>

  if (!mission || mission.status !== 'active' && mission.status !== 'done') return <main className="page-shell mission-page">
    <section className="mission-hero">
      <p className="eyebrow">Sua primeira missão</p>
      <h1>Traga um antepassado para a vila</h1>
      <p>Você vai cuidar de <strong>um batismo</strong> de um livro antigo, em 6 passos curtos. No fim, a pessoa batizada aparece na <strong>Vila dos antepassados</strong>, na igreja da freguesia, com o seu nome como quem a trouxe.</p>
      <MissionSteps step={0} />
      <ul className="mission-promise"><li>Leva uns 20 minutos.</li><li>Pode parar e voltar depois: o progresso fica salvo.</li><li>Em cada passo há um exemplo e o que fazer.</li></ul>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="primary-button" type="button" disabled={busy} onClick={() => void run(startMission)}><Sparkles size={16} /> {busy ? 'Procurando um batismo…' : 'Começar a missão'}</button>
    </section>
  </main>

  if (mission.status === 'done') return <main className="page-shell mission-page">
    <section className="mission-hero mission-done">
      <p className="eyebrow">Missão cumprida</p>
      <h1>{mission.basics?.baptized_given_name || 'O batizado'} já está na vila!</h1>
      <MissionSteps step={7} />
      <p>Agora vá até a vila e veja a pessoa que você trouxe, na igreja de <strong>{mission.village.name ?? 'sua freguesia'}</strong>.</p>
      <ol className="mission-guide">
        <li>Clique em <strong>Ver no mapa</strong>.</li>
        <li>Procure <strong>{mission.village.name ?? 'a freguesia do livro'}</strong> (use a lista à direita ou aproxime o mapa) e clique nela.</li>
        <li>No painel da freguesia, clique em <strong>Visitar a vila</strong>.</li>
      </ol>
      <div className="mission-actions">
        <Link className="primary-button" to={`/map?mission=${mission.id}`}><MapIcon size={16} /> Ver no mapa</Link>
        {mission.village.place_id && <Link className="secondary-button" to={`/village?place=${mission.village.place_id}&mission=${mission.id}`}><Church size={16} /> Ir direto para a vila</Link>}
        <button className="btn quiet" type="button" disabled={busy} onClick={() => void run(startMission)}><RefreshCw size={15} /> Fazer outra missão</button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  </main>

  const info = MISSION_STEPS[mission.step - 1]
  const editorStep = mission.stage !== null
  return <main className="page-shell mission-page">
    <section className="page-heading"><p className="eyebrow">Missão · {mission.document.title} · página {mission.page.number}</p><h1>Traga um antepassado para a vila</h1></section>
    <MissionSteps step={mission.step} />
    <section className="mission-card">
      <header><span className="mission-step-number">Passo {mission.step} de 6</span><h2>{info.title}</h2></header>
      <p className="mission-goal">{info.goal}</p>
      <ol className="mission-howto">{info.howto.map(line => <li key={line}>{line}</li>)}</ol>
      {page?.imageUrl && region && (mission.step !== 5 || exampleSeen) && <Crop src={page.imageUrl} polygon={region.polygon} maxHeight={320} className="mission-region" size={{ w: page.width, h: page.height }} />}
      {editorStep && <>
        {mission.progress && mission.progress.total > 0 && <p className="mission-progress">{mission.progress.resolved} de {mission.progress.total} conferidos</p>}
        <button className="primary-button" type="button" onClick={() => navigate(`/viewer/${mission.page.id}?mission=${mission.id}&segment=${mission.stage}`)}>Abrir a imagem e conferir <ArrowRight size={16} /></button>
      </>}
      {mission.step === 2 && <div className="mission-actions">
        <button className="primary-button" type="button" disabled={busy} onClick={() => void run(() => tagMission(mission.id, true))}>É um Registro de Batismo — texto principal</button>
        <button className="secondary-button" type="button" disabled={busy} onClick={() => void run(() => tagMission(mission.id, false))}>Não é um batismo</button>
      </div>}
      {mission.step === 5 && example && !exampleSeen && <ExampleBasics example={example} page={examplePage} onContinue={() => setExampleSeen(true)} />}
      {mission.step === 5 && !example && !exampleSeen && <p role="status">Carregando o exemplo…</p>}
      {mission.step === 5 && exampleSeen && page && <BasicsStep mission={mission} page={page} annotations={annotations} onDone={setMission} />}
      {mission.step === 6 && <DateStep mission={mission} onDone={setMission} />}
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
    <p className="mission-skip"><button className="btn quiet small" type="button" disabled={busy} onClick={() => { if (window.confirm('Trocar por outro batismo? O que você já conferiu continua salvo no livro.')) void run(() => skipMission(mission.id)) }}><SkipForward size={14} /> Este registro está difícil — quero outro</button></p>
  </main>
}
