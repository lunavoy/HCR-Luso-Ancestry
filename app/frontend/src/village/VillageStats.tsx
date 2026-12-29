import { useMemo, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Eye } from 'lucide-react'
import type { VillageSource, VillageStats, VillageStatsEvent, VillageStatsPerson } from './types'
import { useLoad } from './useLoad'

/**
 * Estatísticas do local, abaixo do mapa. Só leitura: os filtros mudam o que se vê,
 * nunca os dados. Usa todas as pessoas documentadas do local (não só as
 * desbloqueadas na vila), por isso é igual para qualquer nível de conta.
 */

type Sex = 'all' | 'F' | 'M'
type EventType = VillageStatsEvent['type']

const EVENT_LABEL: Record<EventType, string> = { baptism: 'Batismos', marriage: 'Casamentos', death: 'Óbitos' }
const EVENT_TYPES: EventType[] = ['baptism', 'marriage', 'death']
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const AGE_GROUPS = [0, 10, 20, 30, 40, 50, 60, 70, 80]

const fmt = (n: number) => n.toLocaleString('pt-PT')
const sexCount = (f: number, m: number) => `${fmt(f)} ${f === 1 ? 'mulher' : 'mulheres'} · ${fmt(m)} ${m === 1 ? 'homem' : 'homens'}`
const pct = (part: number, total: number) => (total ? `${Math.round((100 * part) / total)}%` : '—')
const mean = (values: number[]) => (values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null)
const perHouse = (n: number, houses: number) => {
  const v = n / houses
  return `${v.toLocaleString('pt-PT', { maximumFractionDigits: 1 })} ${v === 1 ? 'pessoa' : 'pessoas'}`
}
const years = (n: number | null) => (n === null ? '—' : `${n} anos`)

function endOf(p: VillageStatsPerson) { return p.death_year ?? p.end_year }
function homeIn(p: VillageStatsPerson, year: number) {
  return p.residence_periods
    ? p.residence_periods.findLast(([start]) => start === null || start <= year)?.[1]
    : p.household
}
function aliveIn(p: VillageStatsPerson, year: number) {
  if (!homeIn(p, year) || (p.birth_year !== null && p.birth_year > year)) return false
  const end = endOf(p)
  return p.death_year !== null ? year < p.death_year : end === null || year <= end
}
function firstName(name: string) { return name.split(/\s+/)[0] ?? name }

function topCounts(values: (string | null)[], limit: number) {
  const map = new Map<string, number>()
  for (const v of values) if (v) map.set(v, (map.get(v) ?? 0) + 1)
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt')).slice(0, limit)
}

// ------------------------------------------------------------ tooltip

interface Tip { x: number; y: number; title: string; lines: string[] }

function useTip() {
  const [tip, setTip] = useState<Tip | null>(null)
  const bind = (title: string, lines: string[]) => ({
    onMouseMove: (event: React.MouseEvent<HTMLElement>) => {
      const box = (event.currentTarget.closest('.vs-chart') as HTMLElement).getBoundingClientRect()
      setTip({ x: event.clientX - box.left, y: event.clientY - box.top, title, lines })
    },
    onMouseLeave: () => setTip(null),
    onFocus: (event: React.FocusEvent<HTMLElement>) => {
      const box = (event.currentTarget.closest('.vs-chart') as HTMLElement).getBoundingClientRect()
      const r = event.currentTarget.getBoundingClientRect()
      setTip({ x: r.left - box.left + r.width / 2, y: r.top - box.top, title, lines })
    },
    onBlur: () => setTip(null),
    tabIndex: 0,
    'aria-label': `${title}: ${lines.join(', ')}`,
  })
  const node = tip && <div className="vs-tip" style={{ left: tip.x, top: tip.y }} role="presentation">
    <strong>{tip.title}</strong>
    {tip.lines.map(line => <span key={line}>{line}</span>)}
  </div>
  return { bind, node }
}

// ------------------------------------------------------------- pieces

function Card({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return <div className="vs-card">
    <dt>{label}</dt>
    <dd>{value}</dd>
    {note && <small>{note}</small>}
  </div>
}

function ChartBlock({ title, note, legend, table, children }: {
  title: string; note?: string; legend?: { label: string; tone: string }[]; table: { head: string[]; rows: (string | number)[][] }
  children: ReactNode
}) {
  return <figure className="vs-block">
    <figcaption>
      <h4>{title}</h4>
      {note && <p className="vs-note">{note}</p>}
      {legend && <ul className="vs-legend">{legend.map(l => <li key={l.label}><i className={`vs-swatch ${l.tone}`} />{l.label}</li>)}</ul>}
    </figcaption>
    {children}
    <details className="vs-table">
      <summary>Ver tabela</summary>
      <table>
        <thead><tr>{table.head.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{table.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => j === 0 ? <th key={j} scope="row">{cell}</th> : <td key={j}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </details>
  </figure>
}

/** Colunas verticais; várias séries empilham. */
function Columns({ data, tones, highlight }: {
  data: { label: string; values: number[]; tip: string[] }[]; tones: string[]; highlight?: string
}) {
  const { bind, node } = useTip()
  const max = Math.max(1, ...data.map(d => d.values.reduce((a, b) => a + b, 0)))
  const step = data.length > 8 && !Number.isNaN(Number(data[0]?.label)) ? Math.ceil(data.length / 6) : 1
  return <div className="vs-chart">
    <div className="vs-columns" style={{ gridTemplateColumns: `repeat(${data.length}, minmax(0, 1fr))` }}>
      {data.map(d => <div key={d.label} className={`vs-col${d.label === highlight ? ' is-current' : ''}`} {...bind(d.label, d.tip)}>
        <div className="vs-stack">
          {d.values.map((v, i) => v > 0 && <span key={i} className={tones[i]} style={{ height: `${(100 * v) / max}%` }} />)}
        </div>
      </div>)}
    </div>
    <div className="vs-axis" style={{ gridTemplateColumns: `repeat(${data.length}, minmax(0, 1fr))` }}>
      {data.map((d, i) => <span key={d.label}>{i % step === 0 ? d.label : ''}</span>)}
    </div>
    {node}
  </div>
}

/** Barras horizontais com rótulo e valor visíveis. */
function Bars({ rows, tone = 'tone-accent' }: { rows: { label: string; value: number; note?: string }[]; tone?: string }) {
  const max = Math.max(1, ...rows.map(r => r.value))
  return <ol className="vs-bars">
    {rows.map(r => <li key={r.label}>
      <span className="vs-bar-label">{r.label}</span>
      <span className="vs-bar-track"><span className={tone} style={{ width: `${(100 * r.value) / max}%` }} /></span>
      <span className="vs-bar-value">{fmt(r.value)}{r.note ? <small> {r.note}</small> : null}</span>
    </li>)}
  </ol>
}

/** Pirâmide etária: mulheres à esquerda, homens à direita. */
function Pyramid({ rows }: { rows: { label: string; f: number; m: number }[] }) {
  const { bind, node } = useTip()
  const max = Math.max(1, ...rows.flatMap(r => [r.f, r.m]))
  return <div className="vs-chart">
    <div className="vs-pyramid">
      {[...rows].reverse().map(r => <div key={r.label} className="vs-pyr-row" {...bind(`${r.label} anos`, [`${r.f} mulheres`, `${r.m} homens`])}>
        <span className="vs-pyr-side left"><span className="tone-women" style={{ width: `${(100 * r.f) / max}%` }} /><em>{r.f || ''}</em></span>
        <span className="vs-pyr-label">{r.label}</span>
        <span className="vs-pyr-side"><span className="tone-men" style={{ width: `${(100 * r.m) / max}%` }} /><em>{r.m || ''}</em></span>
      </div>)}
    </div>
    {node}
  </div>
}

// ---------------------------------------------------------------- page

export function VillageStatsSection({ source, cacheKey, placeName, year, yearMin, yearMax, onYear }: {
  source: VillageSource; cacheKey: string; placeName: string; year: number; yearMin: number; yearMax: number
  onYear(year: number): void
}) {
  const { data, loading, error } = useLoad<VillageStats>(`stats:${cacheKey}`, () => source.stats())
  const [sex, setSex] = useState<Sex>('all')
  const [verifiedOnly, setVerifiedOnly] = useState(false)

  const view = useMemo(() => {
    if (!data) return null
    const people = data.persons.filter(p => (sex === 'all' || p.sex === sex) && (!verifiedOnly || p.verified))
    const events = data.events.filter(e => !verifiedOnly || e.verified)
    return { people, events }
  }, [data, sex, verifiedOnly])

  if (!data || !view) {
    return <section className="village-stats section-block" aria-label="Estatísticas do local">
      <h2>Estatísticas de {placeName}</h2>
      {error ? <p className="alert error">{error}</p> : <p className="village-muted">{loading ? 'Calculando estatísticas…' : ''}</p>}
    </section>
  }

  const { people, events } = view
  const women = people.filter(p => p.sex === 'F')
  const men = people.filter(p => p.sex === 'M')
  const born = people.filter(p => p.birth_year !== null)

  // Visão geral
  const knownYears = [...born.map(p => p.birth_year!), ...people.filter(p => p.death_year).map(p => p.death_year!), ...events.filter(e => e.year).map(e => e.year!)]
  const firstYear = knownYears.length ? Math.min(...knownYears) : null
  const lastYear = knownYears.length ? Math.max(...knownYears) : null
  const eldest = [...born].sort((a, b) => a.birth_year! - b.birth_year!)[0]
  const withDeath = born.filter(p => p.death_year !== null)
  const longest = [...withDeath].sort((a, b) => (b.death_year! - b.birth_year!) - (a.death_year! - a.birth_year!))[0]
  const households = new Set(people.map(p => p.household).filter(Boolean))
  const surnames = topCounts(people.map(p => p.surname), 10)
  const distinctSurnames = new Set(people.map(p => p.surname).filter(Boolean)).size
  const inferredSurnames = people.filter(p => p.surname_inferred).length

  // No ano escolhido
  const alive = people.filter(p => aliveIn(p, year))
  const ageOf = (p: VillageStatsPerson) => p.birth_year === null ? Number.NaN : year - p.birth_year
  const aliveF = alive.filter(p => p.sex === 'F')
  const aliveM = alive.filter(p => p.sex === 'M')
  const aliveHouses = new Set(alive.map(p => homeIn(p, year)).filter(Boolean))
  const knownAges = alive.filter(p => p.birth_year !== null).length
  const children = alive.filter(p => ageOf(p) < 14).length
  const elders = alive.filter(p => ageOf(p) >= 60).length
  const eventsYear = EVENT_TYPES.map(t => events.filter(e => e.type === t && e.year === year).length)
  const pyramid = AGE_GROUPS.map((start, i) => {
    const end = AGE_GROUPS[i + 1]
    const inGroup = (p: VillageStatsPerson) => ageOf(p) >= start && (end === undefined || ageOf(p) < end)
    return { label: end === undefined ? `${start}+` : `${start}–${end - 1}`, f: aliveF.filter(inGroup).length, m: aliveM.filter(inGroup).length }
  })

  // Ao longo do tempo
  const span = firstYear !== null && lastYear !== null ? { from: Math.floor(firstYear / 10) * 10, to: Math.floor(Math.max(lastYear, yearMax) / 10) * 10 } : null
  const decades: number[] = []
  if (span) for (let d = span.from; d <= span.to; d += 10) decades.push(d)
  const currentDecade = `${Math.floor(year / 10) * 10}`
  const popByDecade = decades.map(d => {
    const n = people.filter(p => aliveIn(p, d)).length
    return { label: `${d}`, values: [n], tip: [`${fmt(n)} pessoas vivas em ${d}`] }
  })
  const eventsByDecade = decades.map(d => {
    const values = EVENT_TYPES.map(t => events.filter(e => e.type === t && e.year !== null && e.year >= d && e.year < d + 10).length)
    return { label: `${d}`, values, tip: EVENT_TYPES.map((t, i) => `${values[i]} ${EVENT_LABEL[t].toLowerCase()}`) }
  })
  const dated = events.filter(e => e.type === 'baptism' && e.month)
  const byMonth = MONTHS.map((m, i) => {
    const n = dated.filter(e => e.month === i + 1).length
    return { label: m, values: [n], tip: [`${n} batismo(s)`] }
  })

  // Vida e morte
  const lifeF = women.filter(p => p.birth_year !== null && p.death_year !== null).map(p => p.death_year! - p.birth_year!)
  const lifeM = men.filter(p => p.birth_year !== null && p.death_year !== null).map(p => p.death_year! - p.birth_year!)

  // Famílias e nomes
  const houseSize = new Map<string, number>()
  for (const p of people) if (p.household) houseSize.set(p.household, (houseSize.get(p.household) ?? 0) + 1)
  const biggest = [...houseSize.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
  const namesF = topCounts(women.map(p => firstName(p.name)), 5)
  const namesM = topCounts(men.map(p => firstName(p.name)), 5)
  const scribes = topCounts(events.map(e => e.scribe), 5)

  // Qualidade dos dados
  const transcribed = events.filter(e => e.transcribed).length
  const sexLabel = sex === 'F' ? 'mulheres' : sex === 'M' ? 'homens' : 'pessoas'

  return (
    <section className="village-stats" aria-label="Estatísticas do local">
      <header className="vs-header">
        <div>
          <p className="eyebrow">Estatísticas do local</p>
          <h2>{placeName}</h2>
          <p className="vs-note"><Eye size={14} aria-hidden="true" /> Só visualização: os filtros mudam o que se vê, não alteram nenhum dado. Contam todas as pessoas documentadas neste local.</p>
        </div>
        <div className="vs-filters" role="group" aria-label="Filtros das estatísticas">
          <div className="vs-filter">
            <span>Ano</span>
            <div className="number-stepper">
              <button type="button" onClick={() => onYear(Math.max(yearMin, year - 1))} disabled={year <= yearMin} aria-label="Ano anterior"><ChevronLeft size={16} /></button>
              <output aria-live="polite">{year}</output>
              <button type="button" onClick={() => onYear(Math.min(yearMax, year + 1))} disabled={year >= yearMax} aria-label="Ano seguinte"><ChevronRight size={16} /></button>
            </div>
          </div>
          <div className="vs-filter">
            <span>Sexo</span>
            <div className="segmented" role="group" aria-label="Sexo">
              {([['all', 'Todos'], ['F', 'Mulheres'], ['M', 'Homens']] as const).map(([value, label]) =>
                <button key={value} type="button" aria-pressed={sex === value} onClick={() => setSex(value)}>{label}</button>)}
            </div>
          </div>
          <label className="vs-filter vs-switch">
            <span>Só assentos validados</span>
            <button type="button" role="switch" className="switch" aria-checked={verifiedOnly} onClick={() => setVerifiedOnly(v => !v)} />
          </label>
        </div>
      </header>

      {people.length === 0 && <p className="alert info">Nenhuma pessoa corresponde a estes filtros.</p>}

      <section className="vs-section" aria-labelledby="vs-overview">
        <h3 id="vs-overview">Visão geral</h3>
        <dl className="vs-cards">
          <Card label="Pessoas documentadas" value={fmt(people.length)}
            note={sex === 'all' ? sexCount(women.length, men.length) : undefined} />
          <Card label="Primeiro registo" value={firstYear ?? '—'}
            note={lastYear ? `Informação até ${lastYear}${firstYear && lastYear > firstYear ? ` · ${lastYear - firstYear} anos de história` : ''}` : 'Sem datas transcritas'} />
          <Card label="Nascimento mais antigo" value={eldest ? <span className="vs-name">{eldest.name}</span> : '—'}
            note={eldest ? `${eldest.birth_estimated ? 'c. ' : ''}${eldest.birth_year}${eldest.birth_estimated ? ' (pelo batismo)' : ''}` : undefined} />
          <Card label="Vida mais longa documentada" value={longest ? <span className="vs-name">{longest.name}</span> : '—'}
            note={longest ? `${longest.death_year! - longest.birth_year!} anos (${longest.birth_year}–${longest.death_year})` : 'Ainda sem óbitos com data'} />
          <Card label="Famílias" value={fmt(households.size)}
            note={households.size ? `${perHouse(people.length, households.size)} por família, em média` : undefined} />
          <Card label="Sobrenomes diferentes" value={fmt(distinctSurnames)}
            note={surnames[0] ? `Mais comum: ${surnames[0][0]} (${surnames[0][1]})` : undefined} />
        </dl>
      </section>

      <section className="vs-section" aria-labelledby="vs-year">
        <h3 id="vs-year">Em {year}</h3>
        <dl className="vs-cards">
          <Card label="Moradores documentados" value={fmt(alive.length)}
            note={sex === 'all' ? sexCount(aliveF.length, aliveM.length) : `${sexLabel} documentadas vivas`} />
          <Card label="Idade média" value={years(mean(alive.map(ageOf).filter(Number.isFinite)))} />
          <Card label="Idade média das mulheres" value={years(mean(aliveF.map(ageOf).filter(Number.isFinite)))} />
          <Card label="Idade média dos homens" value={years(mean(aliveM.map(ageOf).filter(Number.isFinite)))} />
          <Card label="Famílias com moradores" value={fmt(aliveHouses.size)}
            note={aliveHouses.size ? `${perHouse(alive.length, aliveHouses.size)} por casa` : undefined} />
          <Card label="Faixas de idade" value={knownAges ? `${pct(children, knownAges)} crianças` : '—'}
            note={knownAges ? `${pct(knownAges - children - elders, knownAges)} adultos · ${pct(elders, knownAges)} idosos (60+)` : undefined} />
          <Card label="Eventos neste ano" value={fmt(eventsYear.reduce((a, b) => a + b, 0))}
            note={`${eventsYear[0]} batismos · ${eventsYear[1]} casamentos · ${eventsYear[2]} óbitos`} />
        </dl>
        <ChartBlock title={`Pirâmide etária em ${year}`} note="Pessoas vivas por faixa de idade."
          legend={[{ label: 'Mulheres', tone: 'tone-women' }, { label: 'Homens', tone: 'tone-men' }]}
          table={{ head: ['Idade', 'Mulheres', 'Homens'], rows: pyramid.map(r => [r.label, r.f, r.m]) }}>
          {alive.length ? <Pyramid rows={pyramid} /> : <p className="village-muted">Ninguém documentado vivo em {year}.</p>}
        </ChartBlock>
      </section>

      {decades.length > 0 && <section className="vs-section" aria-labelledby="vs-time">
        <h3 id="vs-time">Ao longo do tempo</h3>
        <div className="vs-chart-grid">
          <ChartBlock title="População por década" note={`Pessoas vivas no início de cada década. A década de ${currentDecade} está destacada.`}
            table={{ head: ['Década', 'Pessoas vivas'], rows: popByDecade.map(d => [d.label, d.values[0]]) }}>
            <Columns data={popByDecade} tones={['tone-accent']} highlight={currentDecade} />
          </ChartBlock>
          <ChartBlock title="Eventos por década" note="Assentos dos livros da paróquia."
            legend={EVENT_TYPES.map(t => ({ label: EVENT_LABEL[t], tone: `tone-${t}` }))}
            table={{ head: ['Década', ...EVENT_TYPES.map(t => EVENT_LABEL[t])], rows: eventsByDecade.map(d => [d.label, ...d.values]) }}>
            <Columns data={eventsByDecade} tones={EVENT_TYPES.map(t => `tone-${t}`)} highlight={currentDecade} />
          </ChartBlock>
          <ChartBlock title="Batismos por mês" note={dated.length ? `${dated.length} batismo(s) com mês transcrito.` : 'Ainda não há batismos com mês transcrito.'}
            table={{ head: ['Mês', 'Batismos'], rows: byMonth.map(d => [d.label, d.values[0]]) }}>
            <Columns data={byMonth} tones={['tone-accent']} />
          </ChartBlock>
        </div>
      </section>}

      <section className="vs-section" aria-labelledby="vs-names">
        <h3 id="vs-names">Famílias e nomes</h3>
        <div className="vs-chart-grid">
          <ChartBlock title="Sobrenomes mais frequentes"
            note={inferredSurnames ? `${inferredSurnames} pessoa(s) só têm o nome de batismo; contam com o sobrenome da família.` : 'Quantas pessoas partilham cada sobrenome.'}
            table={{ head: ['Sobrenome', 'Pessoas'], rows: surnames.map(([name, n]) => [name, n]) }}>
            {surnames.length ? <Bars rows={surnames.map(([label, value]) => ({ label, value, note: pct(value, people.length) }))} /> : <p className="village-muted">Sem sobrenomes registados.</p>}
          </ChartBlock>
          <ChartBlock title="Maiores famílias" note="Pessoas ligadas à mesma casa ao longo do tempo."
            table={{ head: ['Família', 'Pessoas'], rows: biggest.map(([id, n]) => [data.families[id] ? `Família ${data.families[id]}` : 'Família sem sobrenome', n]) }}>
            {biggest.length ? <Bars rows={biggest.map(([id, value]) => ({ label: data.families[id] ? `Família ${data.families[id]}` : 'Sem sobrenome', value }))} /> : <p className="village-muted">—</p>}
          </ChartBlock>
          <ChartBlock title="Nomes próprios mais comuns" note="Primeiro nome de cada pessoa."
            table={{ head: ['Nome', 'Pessoas'], rows: [...namesF, ...namesM].map(([name, n]) => [name, n]) }}>
            <div className="vs-split">
              {sex !== 'M' && <div><h5>Mulheres</h5>{namesF.length ? <Bars rows={namesF.map(([label, value]) => ({ label, value }))} tone="tone-women" /> : <p className="village-muted">—</p>}</div>}
              {sex !== 'F' && <div><h5>Homens</h5>{namesM.length ? <Bars rows={namesM.map(([label, value]) => ({ label, value }))} tone="tone-men" /> : <p className="village-muted">—</p>}</div>}
            </div>
          </ChartBlock>
        </div>
      </section>

      <section className="vs-section" aria-labelledby="vs-life">
        <h3 id="vs-life">Vida e morte</h3>
        <dl className="vs-cards">
          <Card label="Óbitos documentados" value={`${fmt(withDeath.length)} de ${fmt(born.length)}`}
            note="Pessoas com nascimento e óbito datados; as restantes têm óbito presumido." />
          <Card label="Idade média ao morrer" value={years(mean([...lifeF, ...lifeM]))} note="Só óbitos documentados." />
          <Card label="Mulheres" value={years(mean(lifeF))} note={`${lifeF.length} óbito(s) documentado(s)`} />
          <Card label="Homens" value={years(mean(lifeM))} note={`${lifeM.length} óbito(s) documentado(s)`} />
        </dl>
      </section>

      <section className="vs-section" aria-labelledby="vs-sources">
        <h3 id="vs-sources">Fontes e qualidade dos dados</h3>
        <dl className="vs-cards">
          <Card label="Assentos registados" value={fmt(events.length)} note={`${fmt(transcribed)} já transcritos (${pct(transcribed, events.length)})`} />
          <Card label="Pessoas com assento validado" value={pct(people.filter(p => p.verified).length, people.length)} />
          <Card label="Sexo estimado pelo nome" value={pct(people.filter(p => p.sex_estimated).length, people.length)}
            note="Quando o assento não indica o papel (pai, mãe, padrinho…)." />
          <Card label="Nascimento estimado" value={pct(people.filter(p => p.birth_estimated).length, people.length)}
            note="Ano tirado da data do batismo." />
          <Card label="Páginas concluídas" value={`${data.books.percent}%`}
            note={data.books.total ? `${fmt(data.books.pages_completed)} de ${fmt(data.books.pages_total)} páginas · ${data.books.total} livros` : 'Sem livros ligados a esta freguesia'} />
        </dl>
        {scribes.length > 0 && <ChartBlock title="Quem escreveu os assentos" note="Párocos e escrivães com mais assentos transcritos."
          table={{ head: ['Escrivão', 'Assentos'], rows: scribes.map(([name, n]) => [name, n]) }}>
          <Bars rows={scribes.map(([label, value]) => ({ label, value }))} />
        </ChartBlock>}
      </section>
    </section>
  )
}
