import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { StageTabs, StatusMark } from '../components/stages/StageTabs'
import { BirthPlaceField } from '../components/stages/BirthPlaceField'
import { ContextValueField } from '../components/stages/ContextValueField'
import { Info, Undo2, Redo2, X, Droplet, Heart, Plus, Check, Minus, CalendarDays, MapPin, Tag, ChevronLeft, FileText, UserRound, TriangleAlert, Clock3 } from 'lucide-react'
import { DeathIcon } from '../components/ui/DeathIcon'
import { useNotifications } from '../components/ui/Notifications'
import { HistoricalDateField } from '../components/ui/HistoricalDateField'
import { annotationPalette } from '../utils/annotationPalette'
import { regionColor } from '../utils/regionColors'
import { regionTypeLabels } from '../utils/format'
import { formatHistoricalDate, historicalDateDraft, historicalDateValue } from '../utils/historicalDate'
import { birthStatusLabels, type HistoricalBirthStatus } from '../utils/historicalBirth'
import {
  addMention, decideMention, getContext, rememberStage,
  removeMention, openContextVillage, saveMentionBatch, normalizeContextMentions, type ContextCategory, type ContextKinship, type ContextField, type ContextRecord, type ContextValueInput, type Mention, type MentionSegment,
} from '../services/stageService'
import '../styles/contextualizar.css'
import { CommunityReferenceActions } from '../components/community/CommunityUI'

function PreviousRecordData({ data }: { data: ContextRecord }) {
  const previous = data.mentions.filter(mention => mention.legacy && mention.text)
  if (!previous.length) return null
  return <details className="stage-card stage-previous-record">
    <summary>Marcações da Validação anterior · {previous.length}</summary>
    <p>Confira estes trechos no manuscrito antes de marcá-los em Contextualizar.</p>
    {data.persons.some(person => person.person_id) && <ul className="stage-linked-people" aria-label="Pessoas vinculadas ao registro">
      {data.persons.filter(person => person.person_id).map((person, index) =>
        <li key={`${person.person_id}:${index}`}><Link to={`/pessoas/${person.person_id}`}>{person.name}</Link></li>)}
    </ul>}
    <dl>{previous.map(mention => <div key={mention.id}>
      <dt>{data.fields.find(field => field.name === mention.field_name)?.label ?? mention.label}</dt>
      <dd>{mention.text}</dd>
    </div>)}</dl>
  </details>
}

/** Trecho escolhido: do ponto onde começou (anchor) ao último Shift+clique (focus), em qualquer linha. */
type Point = { line: number; token: number }
type Selection = { anchor: Point; focus: Point }
const before = (a: Point, b: Point) => a.line < b.line || (a.line === b.line && a.token <= b.token)
type Change = { mentions: Parameters<typeof addMention>[1][] } |
  { id: string; decision: 'confirmed' | 'doubt' | 'remove' }
const baptismEssentials = [
  { name: 'baptized_given_name', label: 'Nome de Batismo' },
  { name: 'event_datetime', label: 'Data do batismo' },
  { name: 'place', label: 'Local do evento' },
  { name: 'legitimacy_status', label: 'Legitimidade' },
]

const optionalFields: Record<ContextCategory, [string, string][]> = {
  name: [['father_name', 'Pai'], ['mother_name', 'Mãe'], ['paternal_grandfather', 'Avô Paterno'],
    ['paternal_grandmother', 'Avó Paterna'], ['maternal_grandfather', 'Avô Materno'], ['maternal_grandmother', 'Avó Materna'],
    ['godfather_name', 'Padrinho'], ['godmother_name', 'Madrinha'], ['scribe_name', 'Padre'], ['person_name', 'Outro']],
  date: [['birth_datetime', 'Nascimento do Batizado'], ['secondary_date', 'Outra']],
  place: [['person_residence', 'Residência'], ['person_birth_place', 'Local de nascimento'], ['person_burial_place', 'Local do sepultamento']],
  event: [['mentioned_birth', 'Nascimento'], ['mentioned_baptism', 'Batismo'], ['mentioned_marriage', 'Casamento'], ['mentioned_death', 'Óbito']],
  attribute: [['person_age', 'Idade'], ['person_legitimacy_status', 'Legitimidade'], ['person_occupation', 'Profissão'], ['person_civil_status', 'Estado Civil'], ['person_kinship', 'Relacionamento'],
    ['person_will', 'Deixou testamento'], ['person_left_children', 'Deixou filhos'], ['person_last_sacraments', 'Recebeu sacramentos'],
    ['signer', 'Assinatura'], ['person_other_attribute', 'Outro']],
}
const baptismPersonOrder = ['baptized_given_name', ...optionalFields.name.map(([name]) => name)]
const baptismPersonRank = new Map(baptismPersonOrder.map((name, index) => [name, index]))
const compareBaptismPeople = (a: string, b: string) =>
  (baptismPersonRank.get(a) ?? baptismPersonOrder.length) - (baptismPersonRank.get(b) ?? baptismPersonOrder.length)

const legacyAttributeSubjects: Record<string, string[]> = {
  birth_place: ['baptized_given_name', 'deceased_name'], birth_datetime: ['baptized_given_name', 'deceased_name'],
  baptized_gender: ['baptized_given_name'], deceased_gender: ['deceased_name'], legitimacy_status: ['baptized_given_name'],
  father_origin: ['father_name'], mother_origin: ['mother_name'], spouse_a_origin: ['spouse_a_name'], spouse_b_origin: ['spouse_b_name'],
  family_residence: ['baptized_given_name', 'father_name', 'mother_name'],
  father_residence: ['father_name'], mother_residence: ['mother_name'],
  father_occupation: ['father_name'], mother_occupation: ['mother_name'],
  spouse_a_residence: ['spouse_a_name'], spouse_b_residence: ['spouse_b_name'],
  spouse_a_occupation: ['spouse_a_name'], spouse_b_occupation: ['spouse_b_name'],
  spouse_a_father_name: ['spouse_a_name'], spouse_a_mother_name: ['spouse_a_name'],
  spouse_b_father_name: ['spouse_b_name'], spouse_b_mother_name: ['spouse_b_name'],
  spouse_a_age: ['spouse_a_name'], spouse_b_age: ['spouse_b_name'],
}
const fieldLabels = new Map(Object.values(optionalFields).flat())
const marriageFieldLabels = new Map([
  ['spouse_a_name', 'Noivo'], ['spouse_b_name', 'Noiva'],
  ['spouse_a_father_name', 'Pai do noivo'], ['spouse_b_father_name', 'Pai da noiva'],
  ['spouse_a_mother_name', 'Mãe do noivo'], ['spouse_b_mother_name', 'Mãe da noiva'],
])
const hiddenMarriageFields = new Set([
  'father_name', 'mother_name', 'paternal_grandfather', 'paternal_grandmother',
  'maternal_grandfather', 'maternal_grandmother', 'spouse_a_late_partner_name', 'spouse_b_late_partner_name',
])
const hiddenDeathFields = new Set(['witness_a', 'witness_b', 'paternal_grandfather', 'paternal_grandmother', 'maternal_grandfather', 'maternal_grandmother'])
for (const name of Object.keys(legacyAttributeSubjects)) {
  if (name.endsWith('_residence')) fieldLabels.set(name, 'Residência')
  if (name.endsWith('_occupation')) fieldLabels.set(name, 'Profissão')
  if (name.endsWith('_origin') || name === 'birth_place') fieldLabels.set(name, 'Local de nascimento')
}
fieldLabels.set('baptized_given_name', 'Batizado')
fieldLabels.set('legitimacy_status', 'Legitimidade')
fieldLabels.set('baptized_gender', 'Sexo')
fieldLabels.set('deceased_gender', 'Sexo')

const categories = {
  name: { label: 'Pessoa', Icon: UserRound },
  date: { label: 'Data', Icon: CalendarDays },
  place: { label: 'Local', Icon: MapPin },
  attribute: { label: 'Atributo', Icon: Tag },
  event: { label: 'Evento', Icon: FileText },
} satisfies Record<ContextCategory, { label: string; Icon: typeof UserRound }>
const categoryColors: Record<ContextCategory, string> = {
  name: annotationPalette.blue,
  date: annotationPalette.terracotta,
  place: annotationPalette.green,
  attribute: annotationPalette.pink,
  event: annotationPalette.terracotta,
}
const kinships: Record<ContextKinship, string> = {
  parent_of: 'Pai ou mãe de', child_of: 'Filho ou filha de', grandparent_of: 'Avô ou avó de',
  grandchild_of: 'Neto ou neta de', sibling_of: 'Irmão ou irmã de', spouse_of: 'Casado(a) com',
  godparent_of: 'Padrinho ou madrinha de', uncle_of: 'Tio ou tia de', maternal_uncle_of: 'Tio ou tia materna de', paternal_uncle_of: 'Tio ou tia paterna de', cousin_of: 'Primo ou prima de', family_member_of: 'Familiar de',
}
const baptismOverview = ['person_residence', 'person_occupation', 'person_civil_status']

type PlaceReturn = {
  draft: { field?: string; subjects?: string[]; history: { changes: Change[]; cursor: number }; selections: Selection[]; occurrence: 'primary' | 'repeat' | ''; sourceInconsistency: boolean; choice?: { id: string; name: string } }
  place?: { id: string; name: string }
}

export function ContextualizarPage() {
  const { recordId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const returned = (location.state as { contextPlace?: PlaceReturn } | null)?.contextPlace
  const [birthPlace, setBirthPlace] = useState(() => returned?.place ?? returned?.draft.choice)
  const [openingVillage, setOpeningVillage] = useState(false)
  const [data, setData] = useState<ContextRecord>()
  const [loadError, setLoadError] = useState('')
  const { notify } = useNotifications()
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState<{ changes: Change[]; cursor: number }>(() => returned?.draft.history ?? { changes: [], cursor: 0 })
  const historyRecord = useRef(recordId)
  const queue = (change: Change) => setHistory(({ changes, cursor }) =>
    ({ changes: [...changes.slice(0, cursor), change], cursor: cursor + 1 }))
  const discardQueued = (target: Change) => setHistory(({ changes, cursor }) => {
    const active = changes.slice(0, cursor)
    const next: Change[] = []
    active.forEach(change => {
      if (change === target || (!('mentions' in change) && 'id' in target && change.id === target.id)) return
      next.push(change)
    })
    return { changes: next, cursor: next.length }
  })
  const discardQueuedMention = (target: Parameters<typeof addMention>[1]) => setHistory(({ changes, cursor }) => {
    const active = changes.slice(0, cursor).flatMap(change => {
      if (!('mentions' in change) || !change.mentions.includes(target)) return [change]
      const mentions = change.mentions.filter(mention => mention !== target)
      return mentions.length ? [{ mentions }] : []
    })
    return { changes: active, cursor: active.length }
  })
  const moveHistory = useCallback((step: number) => setHistory(({ changes, cursor }) =>
    ({ changes, cursor: Math.min(changes.length, Math.max(0, cursor + step)) })), [])
  useEffect(() => {
    if (historyRecord.current !== recordId) {
      historyRecord.current = recordId
      setHistory(returned?.draft.history ?? { changes: [], cursor: 0 })
    }
  }, [recordId, returned])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (busy || !(event.ctrlKey || event.metaKey) || event.altKey ||
          (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]'))) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      event.preventDefault()
      moveHistory(key === 'y' || event.shiftKey ? 1 : -1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, moveHistory])
  useEffect(() => {
    if (!history.cursor) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [history.cursor])
  const [viewedMention, setViewedMention] = useState<Mention | null>(null)
  const [selections, setSelections] = useState<Selection[]>(() => returned?.draft.selections ?? [])
  const [field, setField] = useState(() => returned ? returned.draft.field ?? 'birth_place' : new URLSearchParams(window.location.search).get('campo') === 'legitimacy_status' ? 'legitimacy_status' : '')
  const [editor, setEditor] = useState<'essential' | 'other' | null>(() => returned ? 'other' : field === 'legitimacy_status' ? 'essential' : null)
  const [chooser, setChooser] = useState<'essential' | 'other' | null>(null)
  const [category, setCategory] = useState<ContextCategory | ''>('')
  const chooserRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<HTMLElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const closeEditor = () => {
    setEditor(null)
    if (viewedMention) {
      setViewedMention(null)
      setSelections([])
    }
    if (triggerRef.current?.getClientRects().length) triggerRef.current.focus()
  }
  const confirmMarking = (change: Change) => {
    queue(change)
    setSelections([])
    setChooser(null)
    closeEditor()
  }
  useEffect(() => {
    if (!chooser && !editor && !viewedMention) return
    const outside = (event: PointerEvent) => {
      if (chooser && !chooserRef.current?.contains(event.target as Node) && !triggerRef.current?.contains(event.target as Node)) setChooser(null)
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (chooser) setChooser(null)
      else { setEditor(null); if (viewedMention) setSelections([]); setViewedMention(null) }
      triggerRef.current?.focus()
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', escape)
    }
  }, [chooser, editor, viewedMention])
  useEffect(() => {
    if (chooser) chooserRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [chooser, category])
  useEffect(() => {
    if (editor || viewedMention) editorRef.current?.focus({ preventScroll: true })
  }, [editor, field, viewedMention])
  const [specification, setSpecification] = useState('')
  const [attributeSubjects, setAttributeSubjects] = useState<string[]>(() => returned?.draft.subjects ?? [])
  const [kinship, setKinship] = useState<ContextKinship | ''>('')
  const [normalized, setNormalized] = useState<ContextValueInput | null>(() => birthPlace ? { place_id: birthPlace.id } : {})
  const [valueRevision, setValueRevision] = useState(0)
  const [occurrence, setOccurrence] = useState<'primary' | 'repeat' | ''>(() => returned?.draft.occurrence ?? '')
  const [excerptMode, setExcerptMode] = useState<'text' | 'without_excerpt' | 'absent'>('text')
  const [dateDraft, setDateDraft] = useState(() => historicalDateDraft(null, null, true))
  const [sex, setSex] = useState<"" | "masculino" | "feminino" | "não informado">("")
  const [sourceInconsistency, setSourceInconsistency] = useState(() => returned?.draft.sourceInconsistency ?? false)
  const [birthStatusChoice, setBirthStatusChoice] = useState<HistoricalBirthStatus | ''>('')
  const [pane, setPane] = useState<'text' | 'form'>('text')

  const load = useCallback(() => {
    if (!recordId) return
    setLoadError('')
    getContext(recordId).then(result => {
      setData(result)
      rememberStage({ stage: 'contextualizar', recordId, documentId: result.document.id, label: result.record.label ?? undefined })
    }).catch((error: Error) => setLoadError(error.message))
  }, [recordId])
  useEffect(load, [load])

  const normalizationCount = data?.mentions.filter(item => item.normalization_pending && data.allowed_fields.includes(item.field_name)).length ?? 0
  const save = async () => {
    if (busy || !recordId || (!history.cursor && !normalizationCount)) return
    setBusy(true)
    const pending = history.changes.slice(0, history.cursor)
    try {
      while (pending.length) {
        const change = pending[0]
        if ('mentions' in change) {
          const batch: Parameters<typeof addMention>[1][] = []
          for (const item of pending) {
            if (!('mentions' in item)) break
            batch.push(...item.mentions.slice(0, 20 - batch.length))
            if (batch.length === 20) break
          }
          const result = await saveMentionBatch(recordId, batch)
          setData(result.context)
          let saved = result.saved
          while (saved && 'mentions' in pending[0]) {
            const remaining = pending[0].mentions
            if (remaining.length <= saved) {
              saved -= remaining.length
              pending.shift()
            } else {
              pending[0] = { mentions: remaining.slice(saved) }
              saved = 0
            }
          }
          if (result.error || !result.saved) throw new Error(result.error ?? 'O lote não avançou.')
        } else {
          const result = await (change.decision === 'remove'
            ? removeMention(change.id) : decideMention(change.id, change.decision))
          setData(result.context)
          pending.shift()
        }
      }
      if (normalizationCount) {
        const result = await normalizeContextMentions(recordId)
        setData(result.context)
        setViewedMention(current => current ? result.context.mentions.find(item => item.id === current.id) ?? current : null)
      }
      notify({ title: 'Alterações salvas', tone: 'success' })
      if (returned) navigate(location.pathname + location.search, { replace: true })
    } catch (error) {
      notify({ title: error instanceof Error ? error.message : 'Não foi possível salvar.', tone: 'error' })
    } finally {
      setHistory({ changes: pending, cursor: pending.length })
      setBusy(false)
    }
  }

  const { marked, inconsistent } = useMemo(() => {
    const result = new Map<string, Set<string>>()
    const warnings = new Set<string>()
    const pendingRemovals = new Set(history.changes.slice(0, history.cursor)
      .flatMap(change => 'id' in change && change.decision === 'remove' ? [change.id] : []))
    const addTokens = (segments: MentionSegment[], fieldName: string, hasInconsistency?: boolean) => {
      for (const segment of segments) {
        for (let i = segment.token_start; i <= segment.token_end; i++) {
          const key = `${segment.line_id}:${i}`
          const fields = result.get(key) ?? new Set<string>()
          fields.add(fieldName)
          result.set(key, fields)
          if (hasInconsistency) warnings.add(key)
        }
      }
    }
    for (const mention of data?.mentions ?? []) {
      if (!pendingRemovals.has(mention.id)) addTokens(segmentsOfMention(mention), mention.field_name,
        mention.status !== 'recheck' && mention.source_inconsistency)
    }
    for (const change of history.changes.slice(0, history.cursor)) {
      if (!('mentions' in change)) continue
      for (const mention of change.mentions) addTokens(mention.segments ?? [], mention.field_name, mention.source_inconsistency)
    }
    return { marked: result, inconsistent: warnings }
  }, [data, history])

  if (loadError) return <main className="stage-page"><div className="stage-empty" role="alert"><p>{loadError}</p>
    <button className="secondary-button" type="button" onClick={load}>Tentar novamente</button>
    <Link to="/etapas/contextualizar">Escolher outro registro</Link></div></main>
  if (!data) return <main className="stage-page"><div className="stage-empty" role="status">Carregando o registro…</div></main>

  const recordType = data.record.record_type
  const essentials = [
    ...(recordType === 'baptism' ? baptismEssentials : [
      { name: 'event_datetime', label: 'Data do evento' }, { name: 'place', label: 'Local do evento' },
    ]),
    ...data.fields.filter(item => (item.name.endsWith('_gender') && recordType !== 'marriage') ||
      ['deceased_name', 'spouse_a_name', 'spouse_b_name'].includes(item.name)),
  ]
  const essentialNames = new Set(essentials.map(item => item.name))
  const validatedEssentials = essentials.filter(item => data.mentions.some(mention =>
    mention.field_name === item.name && mention.primary && mention.status === 'validated' && mention.text?.trim())).length
  const header = <StageTabs compact stage="contextualizar"
    book={data.document} unit={data.record.label ?? 'Registro'}
    target={{ recordId: data.record.id, pageId: data.pages[0]?.id }}
    tools={<CommunityReferenceActions kind="record" id={data.record.id} />}
    action={data.ready && <div className="stage-actions">
      <button type="button" className="icon-button" aria-label="Desfazer" title="Desfazer (Ctrl+Z)" disabled={busy || !history.cursor} onClick={() => moveHistory(-1)}><Undo2 size={17} /></button>
      <button type="button" className="icon-button" aria-label="Refazer" title="Refazer (Ctrl+Y)" disabled={busy || history.cursor === history.changes.length} onClick={() => moveHistory(1)}><Redo2 size={17} /></button>
      <button type="button" className="primary-button" disabled={busy || (!history.cursor && !normalizationCount)} onClick={() => void save()}>
        {busy ? 'Salvando…' : `Salvar todas as alterações${history.cursor + normalizationCount ? ` (${history.cursor + normalizationCount})` : ''}`}
      </button>
    </div>}
    blocked={data.ready ? undefined : { contextualizar: 'Ainda há linhas pendentes em Lapidar.' }} />

  if (!data.ready) return <main className="stage-page">{header}
    <section className="stage-home" aria-labelledby="context-blocked">
      <h1 id="context-blocked">Contextualizar ainda está bloqueado</h1>
      <p>A ficha abre quando <strong>todas as linhas de texto</strong> do registro tiverem a versão corrente validada, inclusive nas continuações em outras páginas.</p>
      {data.main_text_without_lines.length > 0 && <p className="stage-notice is-warning">Há texto principal sem linhas detectadas: ele precisa voltar para Segmentar antes.</p>}
      {!data.pending.length && !data.main_text_without_lines.length && <p className="stage-notice is-warning">Este registro ainda precisa de um parágrafo principal com linhas associadas.</p>}
      {(!data.pending.length || data.main_text_without_lines.length > 0) && <div className="stage-actions">
        {data.pages.map(page => <Link className="secondary-button" key={page.id} to={`/segmentar/${page.id}`}>Segmentar página {page.number ?? 'do registro'}</Link>)}
        {!data.pages.length && <Link className="secondary-button" to={`/etapas/segmentar?book=${data.document.id}`}>Abrir Segmentar</Link>}
      </div>}
      <ul className="record-queue">{data.pending.map(item => <li key={item.id}>
        <div><h3>Linha da página {item.page_number ?? '?'}</h3>
          <span className="stage-muted">{regionTypeLabels[item.region_type] ?? item.region_type} · {item.reason}</span></div>
        <div className="stage-actions"><Link className="primary-button" to={`/lapidar/${data.record.id}?linha=${item.id}`}>Abrir esta linha em Lapidar</Link></div>
      </li>)}</ul>
      <PreviousRecordData data={data} />
    </section>
  </main>

  const allowed = new Set(data.allowed_fields)
  const isBirthStatus = field === 'legitimacy_status' || field === 'person_legitimacy_status'
  const fieldInfo = data.fields.find(item => item.name === field)
  // Trecho normalizado (início antes do fim) e um segmento por linha.
  const ranges = selections.map(({ anchor, focus }) => before(anchor, focus) ? [anchor, focus] : [focus, anchor])
  const excerpts = ranges.map(range => data.lines.slice(range[0].line, range[1].line + 1).map((line, offset) => {
    const index = range[0].line + offset
    const start = index === range[0].line ? range[0].token : 0
    const end = index === range[1].line ? range[1].token : line.tokens.length - 1
    return { line_id: line.id, transcription_id: line.version?.id, token_start: start, token_end: end, lineIndex: index }
  }).filter((segment, offset) => segment.token_end >= segment.token_start &&
    (data.lines[range[0].line].region_type !== 'main_text' ||
      data.lines[range[0].line + offset].region_type === 'main_text')))
  const segments = excerpts.flat().sort((a, b) => a.lineIndex - b.lineIndex || a.token_start - b.token_start)
    .reduce<(typeof excerpts)[number]>((result, segment) => {
      const previous = result.at(-1)
      if (previous?.line_id === segment.line_id && segment.token_start <= previous.token_end + 1)
        previous.token_end = Math.max(previous.token_end, segment.token_end)
      else result.push({ ...segment })
      return result
    }, [])
  const mainOnly = segments.every(segment => data.lines[segment.lineIndex].region_type === 'main_text')
  const selectedText = segments.reduce((text, segment, index) => {
    const line = data.lines[segment.lineIndex]
    const value = line.tokens.filter(token => token.index >= segment.token_start && token.index <= segment.token_end)
      .map(token => token.text).join(' ')
    const previous = segments[index - 1]
    if (!previous) return value
    const gap = previous.line_id === segment.line_id || segment.token_start > 0 ||
      previous.token_end < data.lines[previous.lineIndex].tokens.length - 1 ||
      data.lines.slice(previous.lineIndex + 1, segment.lineIndex).some(line => !mainOnly || line.region_type === 'main_text')
    return gap ? `${text} [...] ${value}` : text.endsWith('_') ? text.slice(0, -1) + value : `${text} ${value}`
  }, '')
  const previousPrimary = data.mentions.find(mention => mention.field_name === field && mention.primary)
  const queued = history.changes.slice(0, history.cursor)
  const queuedPrimary = queued.some(change => 'mentions' in change &&
    change.mentions.some(mention => mention.field_name === field && mention.occurrence === 'primary'))
  const isDate = fieldInfo?.group === 'date'
  const isEvent = fieldInfo?.category === 'event'
  const valueKind = fieldInfo?.value_kind
  const isAttribute = ['signer', 'person_birth_place'].includes(field) || (fieldInfo?.person_attribute ?? false)
  const hasPrimary = field === 'birth_datetime'
    ? !!(previousPrimary?.date_detail || previousPrimary?.normalized_date || data.content.birth_date_detail ||
      queued.some(change => 'mentions' in change && change.mentions.some(mention =>
        mention.field_name === field && mention.occurrence === 'primary' && mention.date_detail)))
    : !!(previousPrimary || queuedPrimary)
  const role = occurrence || (!isAttribute && field !== 'person_name' && hasPrimary ? 'repeat' : 'primary')
  const needsSpecification = field === 'person_name' || field === 'person_other_attribute'
  const isKinship = field === 'person_kinship'
  const usesLocality = isEvent || ['birth_place', 'person_birth_place', 'person_residence', 'person_burial_place'].includes(field)
  const singleSubject = isEvent || ['person_age', 'person_legitimacy_status', 'signer', 'person_occupation', 'person_birth_place', 'person_burial_place', 'person_will', 'person_left_children', 'person_last_sacraments'].includes(field)
  const subjectLabel = field === 'signer' ? 'Pessoa que assinou' : field === 'person_occupation' ? 'Pessoa que exerce a profissão' : 'Pessoa vinculada'
  const subjectsReady = !isAttribute || (isKinship ? !!kinship && attributeSubjects.length === 2 && attributeSubjects.every(Boolean) && new Set(attributeSubjects).size === 2 : (singleSubject ? attributeSubjects.length === 1 : attributeSubjects.length > 0))
  const age = normalized?.age_years
  const valueReady = field === 'place' && recordType === 'death' ? !!normalized?.place_id
    : isEvent ? historicalDateValue(dateDraft) !== undefined : !valueKind || (normalized !== null && ({
    age: age !== undefined && Number.isInteger(age) && age >= 0 && age <= 130,
    civil_status: !!normalized.civil_status,
    assertion: !!normalized.assertion_value,
    occupation: !!normalized.occupation_id,
    place: !!normalized.place_id,
    person: true,
  }[valueKind]))
  const dateDetail = historicalDateValue(dateDraft)
  const canFlagInconsistency = selections.length === 1 && (
    (field.endsWith('_gender') && (sex === 'masculino' || sex === 'feminino')) ||
    (isBirthStatus && !!birthStatusChoice) ||
    (isDate && role === 'primary' && !!dateDetail) ||
    (!!valueKind && valueReady && (valueKind !== 'person' || !!(normalized?.person_id || normalized?.new_person_name?.trim())))
  )
  const contentDates: Record<string, ContextRecord['content']['event_date_detail']> = {
    event_datetime: data.content.event_date_detail,
    birth_datetime: data.content.birth_date_detail,
    burial_datetime: data.content.burial_date_detail,
  }
  const dateFor = (name: string, mention?: Mention) => formatHistoricalDate(
    mention?.date_detail ?? contentDates[name], mention?.normalized_date ?? (name === 'event_datetime' ? data.content.event_date : undefined),
    mention?.approximate_time,
  )
  const isSelected = (line: number, token: number) => excerpts.some(segments => segments.some(segment =>
    segment.line_id === data.lines[line].id && token >= segment.token_start && token <= segment.token_end))
  const actionLabel = fieldInfo?.level === 'cacho' ? 'Vincular informação' : 'Marcar trecho'
  const isBirthPlace = field === 'person_birth_place' || field === 'birth_place'
  const canUseBookPlace = field === 'place' && recordType !== 'death' && Boolean(data.book_parish_id && data.book_place)
  const canSaveWithoutExcerpt = isBirthPlace || canUseBookPlace
  const withoutExcerpt = canSaveWithoutExcerpt && excerptMode === 'without_excerpt'
  const fromBookMetadata = canUseBookPlace && withoutExcerpt
  const withoutExcerptReady = fromBookMetadata || (isBirthPlace && Boolean(normalized?.place_id) && subjectsReady)
  const markingAbsence = excerptMode === 'absent'
  const selectField = (name: string) => {
    const existing = data.mentions.find(mention => mention.field_name === name && mention.primary)
    setField(name)
    setSpecification('')
    setSourceInconsistency(false)
    setSex('')
    setBirthStatusChoice('')
    setNormalized({})
    setAttributeSubjects([])
    setKinship('')
    setOccurrence('')
    setExcerptMode('text')
    setDateDraft(name.startsWith('mentioned_') ? historicalDateDraft() : historicalDateDraft(existing?.date_detail ?? contentDates[name],
      existing?.normalized_date ?? (name === 'event_datetime' ? data.content.event_date : undefined), true))
  }

  const choose = (line: number, token: number, extend: boolean, add: boolean) => {
    if (busy) return
    setExcerptMode('text')
    setSourceInconsistency(false)
    if (viewedMention) { setViewedMention(null); setSelections([]) }
    const point = { line, token }
    if (add && !viewedMention) {
      const selected = segments.some(item => item.lineIndex === line && item.token_start <= token && token <= item.token_end)
      const selection = (line: number, start: number, end: number) => ({ anchor: { line, token: start }, focus: { line, token: end } })
      if (!selected) { setSelections(current => [...current, selection(line, token, token)]); return }
      setSelections(segments.flatMap(item => {
        if (item.lineIndex !== line || token < item.token_start || token > item.token_end)
          return [selection(item.lineIndex, item.token_start, item.token_end)]
        return [
          ...(item.token_start < token ? [selection(line, item.token_start, token - 1)] : []),
          ...(token < item.token_end ? [selection(line, token + 1, item.token_end)] : []),
        ]
      }))
      return
    }
    setSelections(current => {
      const last = current.at(-1)
      const next = { anchor: point, focus: point }
      if (extend && last) {
        const between = data.lines.slice(Math.min(last.anchor.line, line), Math.max(last.anchor.line, line) + 1)
        if (between.every(item => item.region_id === data.lines[line].region_id) ||
            (data.lines[last.anchor.line].region_type === 'main_text' && data.lines[line].region_type === 'main_text')) {
          return [...current.slice(0, -1), { ...last, focus: point }]
        }
        return [...current, next]
      }
      return add ? [...current, next] : [next]
    })
  }
  const submitMention = () => {
    if (!allowed.has(field)) return
    if (markingAbsence) {
      confirmMarking({ mentions: [{ field_name: field, place_source: 'text',
        availability: absenceMarked ? 'unreviewed' : 'not_stated' }] })
      setExcerptMode('text')
      return
    }
    if (withoutExcerpt) {
      if (!withoutExcerptReady || selections.length) return
      confirmMarking({ mentions: [fromBookMetadata
        ? { field_name: field, place_source: 'book_metadata', occurrence: 'primary' }
        : { field_name: field, place_source: 'inferred', occurrence: 'primary',
          normalized_value: { place_id: normalized?.place_id }, subjects: isAttribute ? attributeSubjects : undefined }] })
      setExcerptMode('text')
      return
    }
    if (!selections.length) return
    if (!valueReady || !subjectsReady || (needsSpecification && !specification.trim()) || (isBirthStatus && !birthStatusChoice) || (isDate && role === 'primary' && !dateDetail)) return
    const firstExcerpt = selectedText.split(' [...] ')[0]
    const primaryPerson = previousPrimary?.normalized_value
    const typedValue = valueKind === 'person' && field !== 'person_name' && role === 'repeat' && primaryPerson?.kind === 'person'
      ? { person_id: String(primaryPerson.value) }
      : valueKind === 'person' && !normalized?.person_id
        ? (normalized?.new_person_name?.trim() || recordType === 'marriage'
          ? { new_person_name: normalized?.new_person_name?.trim() || firstExcerpt } : undefined)
        : normalized ?? undefined
    confirmMarking({ mentions: [{
        field_name: field, place_source: 'text', tokenization: 'context', allow_gaps: true,
        documented_sex: field.endsWith('_gender') && sex ? sex : undefined,
        note: needsSpecification ? specification.trim() : undefined,
        source_inconsistency: sourceInconsistency && canFlagInconsistency ? true : undefined,
        occurrence: role,
        subjects: isAttribute ? attributeSubjects : undefined,
        kinship: isKinship ? kinship || undefined : undefined,
        normalized_value: isEvent || valueKind || field === 'place' ? typedValue : undefined,
        historical_birth_status: isBirthStatus ? birthStatusChoice || undefined : undefined,
        date_detail: isEvent || (role === 'primary' && isDate) ? dateDetail ?? undefined : undefined,
        segments: segments.map(({ lineIndex: _lineIndex, ...segment }) => segment),
      }] })
    setSourceInconsistency(false)
    setOccurrence('')
    setNormalized({})
    setValueRevision(value => value + 1)
    setDateDraft(historicalDateDraft(null, null, true))
  }
  const lineIndex = (id: string) => data.lines.findIndex(line => line.id === id)
  const focusMention = (mention: Mention) => {
    if (busy) return
    setEditor(null)
    setChooser(null)
    setViewedMention(mention)
    setSourceInconsistency(false)
    const parts = segmentsOfMention(mention).filter(part => lineIndex(part.line_id) >= 0)
    setSelections(parts.map(part => ({ anchor: { line: lineIndex(part.line_id), token: part.token_start },
      focus: { line: lineIndex(part.line_id), token: part.token_end } })))
    if (parts.length) requestAnimationFrame(() => document.getElementById(`context-line-${parts[0].line_id}`)
      ?.scrollIntoView({ block: 'center' }))
  }
  const areaName = (id: string) => {
    const area = data.areas?.find(item => item.id === id)
    const type = area?.region_type ?? data.lines.find(line => line.region_id === id)?.region_type ?? ''
    return regionTypeLabels[type] ?? 'Área'
  }
  const catalog = data.fields.filter(item => !(recordType === 'marriage' && (item.name.endsWith('_gender') || hiddenMarriageFields.has(item.name))) && !(recordType === 'death' && hiddenDeathFields.has(item.name)))
    .map(item => ({ ...item, label: marriageFieldLabels.get(item.name) ?? fieldLabels.get(item.name) ?? item.label }))
  const editorCategory = ['person_residence', 'person_birth_place', 'person_burial_place'].includes(field) ? 'place' : field === 'signer' ? 'attribute' : fieldInfo?.category
  const pendingRemovals = new Set(queued.flatMap(change => 'id' in change && change.decision === 'remove' ? [change.id] : []))
  const visibleMentions = data.mentions.filter(mention => !pendingRemovals.has(mention.id))
  const removedFields = new Set(data.mentions.filter(mention => pendingRemovals.has(mention.id)).map(mention => mention.field_name))
  const primaryFor = (name: string) => visibleMentions.find(mention => mention.field_name === name && mention.primary)
  const valueFor = (item: ContextField, mention?: Mention) => {
    const value = mention?.normalized_value
    const birthStatus = mention?.historical_birth_status ?? data.content.legitimacy_status as HistoricalBirthStatus | undefined
    if (['legitimacy_status', 'person_legitimacy_status'].includes(item.name) && mention?.historical_birth_status) return birthStatusLabels[mention.historical_birth_status]
    if (item.name === 'legitimacy_status' && birthStatus) return birthStatusLabels[birthStatus]
    if (item.name === 'place') return recordType === 'death' ? value?.label ?? mention?.text : data.book_place
    if (item.category === 'event' && mention) {
      const ages = new Set(visibleMentions.filter(m => m.field_name === 'person_age' && m.status === 'validated' &&
        m.subjects?.[0] === mention.subjects?.[0] && m.normalized_value?.kind === 'age').map(m => Number(m.normalized_value!.value)))
      const current = primaryFor('event_datetime')
      const year = current?.status === 'validated' && (current.date_detail?.qualifier ?? 'on') === 'on'
        ? Number((current.date_detail?.anchor ?? current.normalized_date)?.slice(0, 4)) : undefined
      const estimate = item.name === 'mentioned_birth' && year && ages.size === 1 && year > [...ages][0]
        ? 'Por volta de ' + (year - [...ages][0]) : undefined
      return [formatHistoricalDate(mention.date_detail) ?? estimate, value?.label].filter(Boolean).join(' · ') || mention.text
    }
    if (item.group === 'date') return dateFor(item.name, mention) ?? mention?.text
    if (item.name === 'person_kinship' && mention?.kinship) return kinships[mention.kinship]
    if (value) return value.kind === 'age' ? `${value.value} anos` : value.label ?? (['occupation', 'place'].includes(value.kind) ? 'Cadastro não encontrado' : mention?.text)
    const literal = mention?.documented_sex ?? mention?.text ?? data.content[item.name] as string | undefined
    if (literal && (['person_occupation', 'person_residence', 'person_birth_place', 'birth_place'].includes(item.name) ||
      /_(occupation|residence|origin)$/.test(item.name))) return 'A normalizar'
    if (item.name.endsWith('_gender') && literal) return literal.charAt(0).toLocaleUpperCase('pt-BR') + literal.slice(1)
    return literal
  }
  const nameChoices = visibleMentions.filter(mention => mention.field_name !== 'signer' &&
    catalog.some(item => item.name === mention.field_name && item.category === 'name') &&
    (mention.primary || mention.field_name === 'person_name') && mention.status !== 'recheck' && mention.text)
  if (recordType === 'baptism') nameChoices.sort((a, b) => compareBaptismPeople(a.field_name, b.field_name))
  const personLabel = (id: string) => {
    const mention = visibleMentions.find(item => item.id === id)
    return mention ? mention.normalized_value?.label ?? mention.text ?? mention.label : 'Nome a reconferir'
  }
  const linkedNames = (item: ContextField, mention?: Mention) => mention?.subjects?.length
    ? mention.subjects.map(personLabel)
    : (legacyAttributeSubjects[item.name] ?? []).map(name => {
      const person = nameChoices.find(candidate => candidate.field_name === name)
      return person ? personLabel(person.id) : data.content[name] as string | undefined
    }).filter(Boolean)
  const nameOf = (name: string, fallback: string) => {
    const item = catalog.find(entry => entry.name === name)
    return (item && valueFor(item, primaryFor(name))) || fallback
  }
  const event = recordType === 'baptism'
    ? { Icon: Droplet, label: 'Batismo de', name: nameOf('baptized_given_name', 'Nome do batizado') }
    : recordType === 'marriage'
    ? { Icon: Heart, label: 'Casamento de', name: `${nameOf('spouse_a_name', 'Noivo')} e ${nameOf('spouse_b_name', 'Noiva')}` }
    : recordType === 'death'
    ? { Icon: DeathIcon, label: 'Óbito de', name: nameOf('deceased_name', 'Nome da pessoa falecida') }
    : { Icon: FileText, label: 'Registro', name: null }
  const menuFields = (kind: ContextCategory) => chooser === 'essential'
    ? catalog.filter(item => essentialNames.has(item.name) && item.category === kind && allowed.has(item.name))
    : optionalFields[kind].flatMap(([name]) => catalog.filter(item => item.name === name && allowed.has(name)))
  const openEditor = (section: 'essential' | 'other', name: string) => {
    setChooser(null)
    if (viewedMention) setSelections([])
    setViewedMention(null)
    setEditor(section)
    selectField(name)
  }
  const queuedMentions = queued.flatMap(change => 'mentions' in change ? change.mentions : [])
  const fieldAbsent = (name: string) => (
    queuedMentions.findLast(item => item.field_name === name && item.availability)?.availability ?? data.availability?.[name]
  ) === 'not_stated'
  const hasFact = (name: string) => visibleMentions.some(mention => mention.field_name === name)
  const hasLegacyAttribute = (name: string) => Object.keys(legacyAttributeSubjects).some(legacy =>
    legacy.endsWith(name === 'person_residence' ? '_residence' : '_occupation') &&
    (hasFact(legacy) || Boolean(data.content[legacy])))
  const overview = catalog.filter(item => !essentialNames.has(item.name) && !(removedFields.has(item.name) && !hasFact(item.name)) && (
    hasFact(item.name) || fieldAbsent(item.name) ||
    (item.category === 'name' && item.name !== 'person_name' && allowed.has(item.name)) ||
    queuedMentions.some(mention => mention.field_name === item.name) ||
    (recordType === 'baptism' && baptismOverview.includes(item.name) &&
      (!['person_residence', 'person_occupation'].includes(item.name) || !hasLegacyAttribute(item.name))) ||
    (!item.person_attribute && Boolean(valueFor(item)))
  ))
  const viewFact = (item: ContextField, mention?: Mention) => {
    if (mention) { focusMention(mention); return }
    const value = valueFor(item)
    if (!value) return
    setEditor(null); setChooser(null); setSelections([])
    setViewedMention({ id: '', field_name: item.name, label: item.label, text: value,
      line_id: null, token_start: null, token_end: null } as Mention)
  }
  const sourceInconsistencies = data.mentions.filter(mention => mention.source_inconsistency)
  const visitVillage = async (destination: 'village' | 'person') => {
    setOpeningVillage(true)
    try {
      const { place_id, person_id } = await openContextVillage(data.record.id)
      navigate(destination === 'person' ? (person_id ? `/pessoas/${person_id}` : '/pessoas')
        : `/village?place=${encodeURIComponent(place_id)}`)
    } catch (error) {
      notify({ title: error instanceof Error ? error.message : 'Não foi possível abrir a vila.', tone: 'error' })
    } finally {
      setOpeningVillage(false)
    }
  }

  const reverseKinship: Partial<Record<ContextKinship, string>> = {
    parent_of: 'Filho ou filha de', child_of: 'Pai ou mãe de', grandparent_of: 'Neto ou neta de',
    grandchild_of: 'Avô ou avó de', godparent_of: 'Afilhado ou afilhada de',
    uncle_of: 'Sobrinho ou sobrinha de', maternal_uncle_of: 'Sobrinho ou sobrinha de',
    paternal_uncle_of: 'Sobrinho ou sobrinha de', sibling_of: 'Irmão ou irmã de',
    cousin_of: 'Primo ou prima de', family_member_of: 'Familiar de', spouse_of: 'Casado(a) com',
  }
  const rowsFor = (item: ContextField) => {
    const mentions = visibleMentions.filter(mention => mention.field_name === item.name)
    const pending = queuedMentions.filter(change => change.field_name === item.name && !change.availability)
    const residenceKey = (mention: Mention) => `${[...(mention.subjects ?? [])].sort().join(',')}:${mention.normalized_value?.value ?? mention.text}`
    const matches = item.name === 'person_residence'
      ? mentions.filter((mention, index) => mentions.findIndex(other => residenceKey(other) === residenceKey(mention)) === index)
      : (item.name === 'person_name' || item.person_attribute || item.name === 'signer') ? mentions
      : [primaryFor(item.name) ?? mentions.find(mention => mention.status === 'validated') ??
         mentions.find(mention => mention.status === 'pending') ?? mentions[0]]
    return [...matches.filter((mention): mention is Mention => Boolean(mention)).map(mention => ({ item, mention, queued: undefined as typeof pending[number] | undefined })),
      ...pending.map(queued => ({ item, mention: undefined, queued })),
      ...(!matches.some(Boolean) && !pending.length ? [{ item, mention: undefined, queued: undefined }] : [])]
  }
  const allRows = [...catalog.filter(item => essentialNames.has(item.name)).map(item => ({ ...item, label: essentials.find(entry => entry.name === item.name)?.label ?? item.label })), ...overview].flatMap(rowsFor)
  const names = allRows.filter(row => row.item.category === 'name' && row.item.name !== 'signer')
  if (recordType === 'baptism') names.sort((a, b) => compareBaptismPeople(a.item.name, b.item.name))
  if (recordType === 'marriage') {
    const marriagePersonOrder = ['spouse_a_name', 'spouse_b_name', 'spouse_a_father_name', 'spouse_a_mother_name', 'spouse_b_father_name', 'spouse_b_mother_name']
    const marriagePersonRank = new Map(marriagePersonOrder.map((name, index) => [name, index]))
    names.sort((a, b) => (marriagePersonRank.get(a.item.name) ?? marriagePersonOrder.length) - (marriagePersonRank.get(b.item.name) ?? marriagePersonOrder.length))
  }
  const ownersOf = ({ item, mention, queued }: { item: ContextField; mention?: Mention; queued?: typeof queuedMentions[number] }) => {
    const subjects = mention?.subjects?.length ? mention.subjects : queued?.subjects
    return names.filter(person => (person.mention && subjects?.includes(person.mention.id)) ||
      (person.mention && subjects?.some(subject => personLabel(subject) === (person.mention?.normalized_value?.label ?? person.mention?.text))) ||
      (!subjects?.length && (legacyAttributeSubjects[item.name] ?? []).includes(person.item.name)))
  }
  const attached = allRows.filter(row => row.item.category !== 'name' && ownersOf(row).length > 0)
  const loose = allRows.filter(row => row.item.category !== 'name' && !attached.includes(row) &&
    !(row.item.person_attribute && !row.mention && (row.item.category === 'event' || row.item.name === 'person_age') && queuedMentions.some(m => m.field_name === row.item.name && !m.availability)) &&
    !(row.item.person_attribute && !queuedMentions.some(m => m.field_name === row.item.name) && !row.mention && !valueFor(row.item) && !fieldAbsent(row.item.name)))
  const renderFact = (item: ContextField, mention?: Mention, owner?: Mention, queuedMention?: typeof queuedMentions[number]) => {
                  const related = owner && mention?.kinship ? (mention.subjects ?? []).filter(id => id !== owner.id).map(personLabel).join(', ') : undefined
                  const queuedValue = queuedMention?.normalized_value as { kind?: string; value?: string | number; label?: string } | undefined
                  const value = related ? `${mention?.kinship === 'spouse_of' ? 'Casado(a) com' : (mention?.subjects?.[0] === owner?.id ? kinships[mention!.kinship!] : reverseKinship[mention!.kinship!] ?? 'Relacionado(a) a')} ${related}` : (queuedValue?.kind === 'age' ? `${queuedValue.value} anos` : queuedValue?.label) ?? (essentialNames.has(item.name) && removedFields.has(item.name) && !mention ? undefined : valueFor(item, mention))
                  const repeats = mention && (item.name === 'person_residence' || (!item.person_attribute && item.name !== 'person_name' && item.name !== 'signer')) &&
                    visibleMentions.filter(other => other.field_name === item.name && other.id !== mention.id &&
                      other.line_id && (item.name === 'person_residence'
                        ? [...(other.subjects ?? [])].sort().join(',') === [...(mention.subjects ?? [])].sort().join(',') &&
                          (other.normalized_value?.value ?? other.text) === (mention.normalized_value?.value ?? mention.text)
                        : other.occurrence === 'repeat'))
                  const isQueued = Boolean(queuedMention) ||
                    queuedMentions.findLast(change => change.field_name === item.name && change.availability)?.availability === 'not_stated' ||
                    queued.some(change => 'id' in change && change.id === mention?.id && change.decision === 'confirmed')
                  const absent = !mention && !isQueued && fieldAbsent(item.name)
                  const missingPrimaryDate = item.group === 'date' && mention?.occurrence === 'repeat' && !primaryFor(item.name)
                  const status = isQueued ? 'queued' : mention?.status === 'validated' && !missingPrimaryDate ? 'done' : absent ? 'absent' : 'pending'
                  const statusText = isQueued ? 'Na fila' : status === 'done' ? 'Validado' : absent ? 'Sem informações na fonte'
                    : mention?.status === 'recheck' ? 'Reconfirmar' : missingPrimaryDate ? 'Falta marcar a data principal'
                      : mention ? 'Em validação' : essentialNames.has(item.name) ? 'Pendente' : 'Não marcado'
                  const canRemove = mention && (mention.mine_author || data.level === 'vinho' || data.level === 'admin')
                  const pendingDecision = mention && queued.some(change => 'id' in change && change.id === mention.id)
                  const canMark = !mention && allowed.has(item.name)
                  return <li className="context-fact" key={`${owner?.id ?? 'record'}:${mention?.id ?? (queuedMention ? `queued-${queuedMentions.indexOf(queuedMention)}` : item.name)}`}>
                    <span className="context-fact-state" data-state={status} title={statusText} role="img" aria-label={statusText}>
                      {isQueued ? <Clock3 size={12} aria-hidden="true" /> : status === 'done' ? <Check size={12} aria-hidden="true" /> : status === 'absent' ? <X size={12} aria-hidden="true" /> : <Minus size={12} aria-hidden="true" />}
                    </span>
                    <div className="context-fact-detail">
                      <div className="context-fact-inline">
                      <button className="text-link context-fact-name" type="button" disabled={busy || (!mention && !value && !canMark)}
                        onClick={event => {
                          triggerRef.current = event.currentTarget
                          if (canMark) openEditor(essentialNames.has(item.name) ? 'essential' : 'other', item.name)
                          else viewFact(item, mention)
                        }}>{mention?.note && ['person_name', 'person_other_attribute'].includes(item.name) ? mention.note : fieldLabels.get(item.name) ?? item.label}</button>
                      {mention && repeats && repeats.length > 0 && <button className="text-link context-mention-count" type="button"
                        aria-label={`${item.label}: ${repeats.length + 1} menções`} title="Ver menções"
                        onClick={event => { triggerRef.current = event.currentTarget; focusMention(mention) }}>{repeats.length + 1}</button>}
                      {value && <span aria-hidden="true">•</span>}
                      {(mention || value)
                        ? <button className="text-link mention-value" type="button" disabled={busy} onClick={event => { triggerRef.current = event.currentTarget; viewFact(item, mention) }}>{value || statusText}</button>
                        : <span className={value ? "context-fact-value" : undefined}>{value || statusText}</span>}
                      </div>
                      {(value && (mention?.status === 'recheck' || isQueued || missingPrimaryDate)) && <small>{statusText}</small>}
                      {(mention?.place_source === 'book_metadata' || queuedMention?.place_source === 'book_metadata') &&
                        <small>Metadados do livro</small>}
                      {(mention?.place_source === 'inferred' || queuedMention?.place_source === 'inferred') &&
                        <small>Local inferido · sem trecho no manuscrito</small>}
                      {!owner && recordType !== 'marriage' && linkedNames(item, mention).length > 0 && <small className="context-fact-subjects">
                        {mention?.kinship
                          ? `${personLabel(mention.subjects?.[0] ?? "")} · ${kinships[mention.kinship].toLowerCase()} ${(mention.subjects ?? []).slice(1).map(personLabel).join(', ')}`
                          : linkedNames(item, mention).join(', ')}
                      </small>}
                      {mention?.status === 'pending' && allowed.has(item.name) && mention.mine !== 'confirmed' &&
                        <button className="text-link" type="button" disabled={busy || pendingDecision}
                          onClick={() => queue({ id: mention.id, decision: 'confirmed' })}>Confirmar valor</button>}
                    </div>
                    {mention?.status === 'validated' && mention.normalized_value?.kind === 'person' &&
                      <Link className="icon-button small" to={`/pessoas/${mention.normalized_value.value}`}
                        target="_blank" rel="noopener noreferrer" aria-label={`Abrir perfil de ${value}`}>
                        <UserRound size={14} aria-hidden="true" />
                      </Link>}
                    {(canRemove || pendingDecision || queuedMention) && <button className="icon-button small" type="button" aria-label={`Remover ${item.label}`}
                      title={pendingDecision || queuedMention ? 'Retirar da fila' : 'Remover'} disabled={busy}
                      onClick={() => pendingDecision ? discardQueued(queued.find(change => 'id' in change && change.id === mention!.id)!) : queuedMention ? discardQueuedMention(queuedMention) : queue({ id: mention!.id, decision: 'remove' })}><X size={14} aria-hidden="true" /></button>}
                  </li>
  }

  const selectedSubject = nameChoices.find(person => person.id === attributeSubjects[0])
  const absenceMarked = fieldAbsent(field)
  const markingForm = <>
            {needsSpecification && <label>{field === 'person_name' ? 'Papel da pessoa no registro' : 'Tipo de atributo'}
              <input value={specification} onChange={event => setSpecification(event.target.value)} maxLength={120} />
            </label>}
            {field.endsWith('_gender') && <label>Sexo registrado
              <select value={sex} onChange={event => setSex(event.target.value as typeof sex)}>
                <option value="">Selecione</option>
                <option value="masculino">Masculino</option>
                <option value="feminino">Feminino</option>
                <option value="não informado">Não informado no trecho</option>
              </select>
            </label>}
            {isBirthStatus && <label>Classificação histórica
              <select value={birthStatusChoice} onChange={event => setBirthStatusChoice(event.target.value as HistoricalBirthStatus | '')}>
                <option value="">Selecione</option>
                {Object.entries(birthStatusLabels).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
              </select>
              <small>Legítimo é filho de pais casados entre si. Ilegítimo é fora do casamento, com pai declarado.
                Natural é registrado apenas com a mãe. Exposto é a criança abandonada, sem filiação declarada.</small>
            </label>}
            {isAttribute && <fieldset className="context-attribute-people">
              <legend>{singleSubject ? subjectLabel : 'Pessoas vinculadas'}</legend>
              {field === 'person_residence' && recordType === 'baptism' && <button className="secondary-button" type="button"
                disabled={!nameChoices.some(person => ['baptized_given_name', 'father_name', 'mother_name'].includes(person.field_name))}
                onClick={() => setAttributeSubjects(nameChoices.filter(person => ['baptized_given_name', 'father_name', 'mother_name'].includes(person.field_name)).map(person => person.id))}>Selecionar batizado e pais</button>}
              {isKinship ? <>
                {[0, 1].map(index => <label key={index}>{index === 0 ? 'Primeira pessoa' : 'Segunda pessoa'}
                  <select value={attributeSubjects[index] ?? ''} onChange={event => setAttributeSubjects(current => {
                    const next = [current[0] ?? '', current[1] ?? '']; next[index] = event.target.value; return next
                  })}>
                    <option value="">Selecione a pessoa</option>
                    {nameChoices.filter(person => person.id !== attributeSubjects[1 - index]).map(person =>
                      <option key={person.id} value={person.id}>{personLabel(person.id)} · {person.label}</option>)}
                  </select></label>)}
                <small>Selecione duas pessoas já marcadas no assento e indique a relação da primeira com a segunda.</small>
              </> : nameChoices.length === 0 ? <small>Marque e salve pelo menos um nome no registro.</small>
                : singleSubject ? <label>
                  <select aria-label={subjectLabel} value={attributeSubjects[0] ?? ''}
                    onChange={event => setAttributeSubjects(event.target.value ? [event.target.value] : [])}>
                    <option value="">Selecione a pessoa</option>
                    {nameChoices.map(person => <option key={person.id} value={person.id}>
                      {person === selectedSubject ? personLabel(person.id) : `${personLabel(person.id)} · ${person.label}`}
                    </option>)}
                  </select>
                  {selectedSubject && <small className="context-editor-meta">{selectedSubject.label}</small>}
                </label> : nameChoices.map(person => <label key={person.id}>
                  <input type="checkbox" checked={attributeSubjects.includes(person.id)} onChange={event => {
                    const checked = event.target.checked
                    setAttributeSubjects(current => checked ? [...current, person.id] : current.filter(id => id !== person.id))
                  }} />
                  <span>{personLabel(person.id)} <small className="context-editor-meta">{person.label}</small></span>
                </label>)}
              {isKinship && <label>{attributeSubjects.length ? personLabel(attributeSubjects[0]) : 'Primeira pessoa'}
                <select aria-label="Relação da primeira pessoa com a segunda" value={kinship}
                  onChange={event => setKinship(event.target.value as ContextKinship | '')}>
                  <option value="">Escolha o relacionamento</option>
                  {Object.entries(kinships).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
                </select>
              </label>}
            </fieldset>}
            {field === 'place' ? fromBookMetadata ? null : <BirthPlaceField key={field} parishOnly={recordType !== 'death'}
              label={recordType === 'death' ? 'Selecione a freguesia ou o lugar do óbito' : 'Selecione uma paróquia'}
              bookPlace={recordType !== 'death' && data.book_parish_id && data.book_place ? { id: data.book_parish_id, name: data.book_place.split(',')[0].trim() } : undefined}
              value={normalized?.place_id ? birthPlace : undefined}
              onChoose={place => {
                setBirthPlace(place)
                setNormalized(place ? { place_id: place.id } : {})
              }}
            /> : usesLocality ? <BirthPlaceField key={field}
              includeCemeteries={field === 'person_burial_place'}
              label={field === 'person_burial_place' ? 'Cemitério ou local do sepultamento' : isEvent ? 'Local do evento mencionado (opcional)' : 'Lugar identificado'}
              bookPlace={isAttribute && field !== 'person_burial_place' && data.book_civil_place_id && data.book_civil_name
                ? { id: data.book_civil_place_id, name: data.book_civil_name } : undefined}
              value={normalized?.place_id ? birthPlace : undefined}
              onChoose={place => {
                setBirthPlace(place)
                setNormalized(place ? { place_id: place.id } : {})
              }}
              onCreate={name => navigate('/places', { state: { contextPlaceRegistration: {
                name: name || selectedText,
                returnTo: location.pathname + location.search,
                draft: { field, subjects: attributeSubjects, history, selections, occurrence, sourceInconsistency, choice: birthPlace },
              } } })}
            /> : valueKind === 'person' && field !== 'person_name' && role === 'repeat' && previousPrimary?.normalized_value?.kind === 'person'
              ? <p className="context-mark-field"><UserRound size={16} aria-hidden="true" />{previousPrimary.normalized_value.label ?? previousPrimary.text}</p>
              : valueKind && <ContextValueField key={`${field}:${valueRevision}`} priest={field === 'scribe_name'} kind={valueKind} value={normalized ?? {}}
              onChange={setNormalized} bookPlace={data.book_civil_place_id && data.book_civil_name
                ? { id: data.book_civil_place_id, name: data.book_civil_name } : undefined} />}
            <div className="context-excerpt context-editor-excerpt">
              <div className="context-section-heading">
                <h3>Trecho do manuscrito</h3>
              </div>
              {canSaveWithoutExcerpt && <label className="context-inconsistency-toggle">
                <input type="checkbox" checked={withoutExcerpt} disabled={busy}
                  onChange={event => {
                    setExcerptMode(event.target.checked ? 'without_excerpt' : 'text')
                    if (event.target.checked) setSelections([])
                  }} />
                <span>Sem trecho a marcar
                  <small className="context-editor-meta">{canUseBookPlace
                    ? `Usar o local dos metadados do livro · ${data.book_place}`
                    : 'Vincular o local de nascimento selecionado como inferido'}</small>
                </span>
              </label>}
              <label className="context-inconsistency-toggle">
                <input type="checkbox" checked={markingAbsence} disabled={busy}
                  onChange={event => {
                    setExcerptMode(event.target.checked ? 'absent' : 'text')
                    if (event.target.checked) setSelections([])
                  }} />
                <span>{absenceMarked ? 'Desfazer ausência registrada' : 'Não há menção neste assento'}
                  <small className="context-editor-meta">Registrar que a informação é desconhecida.</small>
                </span>
              </label>
              <p aria-live="polite" data-selected={Boolean(selectedText)}>
                {fromBookMetadata ? 'O local será vinculado com a fonte Metadados do livro.' :
                  withoutExcerpt ? 'Selecione o local de nascimento que deseja vincular.' :
                  markingAbsence ? (absenceMarked ? 'A ausência será desmarcada.' : 'A ausência de menção será registrada.') :
                  selectedText ? `“${selectedText}”` : absenceMarked ? 'Ausência de menção marcada.' : 'Selecione as palavras no manuscrito.'}
              </p>
            </div>
            {!withoutExcerpt && !markingAbsence && (field !== 'signer' || selections.length > 0) && <fieldset className="context-occurrence">
              <legend>Ocorrência</legend>
              <div className="segmented">
                <button type="button" aria-pressed={role === 'primary'} onClick={() => setOccurrence('primary')}>Principal</button>
                <button type="button" aria-pressed={role === 'repeat'} onClick={() => setOccurrence('repeat')}>Outra</button>
              </div>
            </fieldset>}
            {isDate && role === 'primary' && <HistoricalDateField label="Data normalizada" value={dateDraft} onChange={setDateDraft} required />}
            {isEvent && <HistoricalDateField label="Data do evento mencionado" value={dateDraft} onChange={setDateDraft} />}
            {field === 'mentioned_birth' && !dateDraft.qualifier && <small>Com idade e data do registro, o ano de nascimento será estimado.</small>}
            {canFlagInconsistency && <label className="context-inconsistency-toggle">
              <input type="checkbox" checked={sourceInconsistency} onChange={event => setSourceInconsistency(event.target.checked)} />
              <span>Divergência identificada
                <small className="context-editor-meta">O trecho diverge do valor registrado.</small></span>
            </label>}
  </>
  const markingActions = <footer className="stage-actions context-editor-footer">
              <button className="primary-button" type="button" disabled={busy || !field || !allowed.has(field) ||
                (markingAbsence ? selections.length > 0 : withoutExcerpt ? !withoutExcerptReady || selections.length > 0 :
                  !selections.length || !valueReady || !subjectsReady ||
                  (needsSpecification && !specification.trim()) || (field.endsWith('_gender') && !sex) ||
                  (isBirthStatus && !birthStatusChoice) || (isDate && role === 'primary' && !dateDetail))}
                onClick={submitMention}>{withoutExcerpt ? 'Vincular informação' : markingAbsence
                  ? (absenceMarked ? 'Desfazer ausência' : 'Registrar ausência') : selections.length > 1 ? 'Marcar trechos' : actionLabel}</button>
              {selections.length > 0 && <button className="secondary-button" type="button" disabled={busy} onClick={() => setSelections([])}>Limpar seleção</button>}
  </footer>

  return (
    <main className="stage-page contextualizar-page">
      {header}
      <div className="stage-switch" role="group" aria-label="Alternar área">
        <button className={pane === 'text' ? 'primary-button' : 'secondary-button'} type="button" aria-pressed={pane === 'text'} onClick={() => setPane('text')}>Texto</button>
        <button className={pane === 'form' ? 'primary-button' : 'secondary-button'} type="button" aria-pressed={pane === 'form'} onClick={() => setPane('form')}>Ficha{selectedText ? ' · trecho selecionado' : ''}</button>
      </div>
      <div className={`stage-body two-columns ${pane === 'text' ? 'show-text' : 'show-form'}`}>
        <section className="stage-column stage-pane-text" aria-label="Texto validado">
          <div className="context-text-head">
            <h2>Texto validado</h2>
            <span className="tooltip-wrap">
              <button className="icon-button small" type="button" aria-label="Como selecionar um trecho" aria-describedby="context-selection-help">
                <Info size={16} aria-hidden="true" />
              </button>
              <span className="tooltip-box floating" id="context-selection-help" role="tooltip">
                Use Shift+clique para selecionar um intervalo. Use Ctrl+clique (⌘+clique no Mac) para incluir ou retirar palavras. As palavras omitidas aparecem como [...] no trecho.
              </span>
            </span>
          </div>
          <div className="context-text">{data.lines.map((line, number) => {
            const startsArea = number === 0 || data.lines[number - 1].region_id !== line.region_id
            return <div key={line.id} id={`context-line-${line.id}`}>
              {startsArea && <h3 className="context-area-title">{areaName(line.region_id)}</h3>}
              <div className="context-line">
                <span className="context-line-number" title={`Página ${line.page_number ?? '?'}`}>{number + 1}</span>
                {line.tokens.map(token => {
                  const selected = isSelected(number, token.index)
                  const tokenKey = `${line.id}:${token.index}`
                  const hasInconsistency = inconsistent.has(tokenKey)
                  const tokenFields = marked.get(tokenKey)
                  const labels: string[] = []
                  const colors = new Set<string>()
                  for (const name of tokenFields ?? []) {
                    const item = catalog.find(field => field.name === name)
                    labels.push(item?.label ?? fieldLabels.get(name) ?? name)
                    colors.add(name === 'signer' ? regionColor('signature') : categoryColors[item?.category ?? 'attribute'])
                  }
                  if (hasInconsistency) labels.push('Inconsistência na fonte')
                  const size = colors.size
                  const bands = [...colors].map((color, index) =>
                    `color-mix(in srgb, ${color} var(--context-highlight-strength, 20%), transparent) ${index * 100 / size}% ${(index + 1) * 100 / size}%`)
                  const highlight = size ? { '--context-token-highlight': `linear-gradient(90deg, ${bands.join(', ')})` } as CSSProperties : undefined
                  return <button key={token.index} type="button" className={`context-token ${selected ? 'is-selected' : ''} ${hasInconsistency ? 'is-inconsistent' : ''}`}
                    style={highlight} title={labels.length ? labels.join(' · ') : undefined}
                    aria-label={labels.length ? [token.text, ...labels].join(' · ') : undefined}
                    aria-pressed={selected} onClick={event => choose(number, token.index, event.shiftKey, event.ctrlKey || event.metaKey)}>{token.text}</button>
                })}
              </div>
            </div>
          })}</div>
        </section>

      {editor && fieldInfo && allowed.has(field) &&
        <section ref={editorRef} tabIndex={-1} className="context-mark-editor context-editor-popover stage-card" role="dialog" aria-labelledby="context-editor-title">
          <header className="context-editor-header">
            <div className="context-section-heading">
              <h2 id="context-editor-title">Vincular informação</h2>
              <button className="icon-button small" type="button" aria-label="Fechar marcação" onClick={closeEditor}><X size={16} aria-hidden="true" /></button>
            </div>
            {(() => {
              const { Icon, label } = categories[editorCategory ?? fieldInfo.category]
              return <>
                <span className="context-editor-category"><Icon size={15} aria-hidden="true" />{label}</span>
                <h3>{fieldLabels.get(field) ?? fieldInfo.label}</h3>
              </>
            })()}
          </header>
          <div className="context-editor-fields">{markingForm}</div>
          {markingActions}
        </section>}

      {viewedMention && !editor &&
        <section ref={editorRef} tabIndex={-1} className="context-mark-editor stage-card context-view-mention" role="dialog" aria-label="Informação registrada">
          <div className="context-section-heading">
            <h2>Informação registrada</h2>
            <button className="icon-button small" type="button" aria-label="Fechar informação" onClick={closeEditor}><X size={16} aria-hidden="true" /></button>
          </div>
          <div className="context-mark-field">{fieldLabels.get(viewedMention.field_name) ?? viewedMention.label}</div>
          <small>Valor padronizado</small><p><strong>{catalog.find(item => item.name === viewedMention.field_name) ? valueFor(catalog.find(item => item.name === viewedMention.field_name)!, viewedMention) : viewedMention.text}</strong></p>
          <div className="context-excerpt"><h3>Trecho registrado</h3><p>{viewedMention.line_id && viewedMention.text ? `“${viewedMention.text}”` : 'Sem trecho textual associado.'}</p></div>
          {viewedMention.normalization_pending && <small>Correspondência encontrada no catálogo. Use Salvar todas as alterações para registrá-la.</small>}
          {viewedMention.line_id && <small>Trecho destacado no texto validado.</small>}
          {viewedMention.status && <StatusMark status={viewedMention.status} />}
          {!!viewedMention.subjects?.length && <small>{viewedMention.subjects.map(personLabel).join(' · ')}</small>}
          {visibleMentions.filter(item => item.field_name === viewedMention.field_name && item.id !== viewedMention.id && item.line_id).map((item, index) =>
            <button className="text-link" key={item.id} type="button" onClick={() => focusMention(item)}>Ver outra ocorrência {index + 1}</button>)}
        </section>}
        <aside className="stage-column stage-pane-form" aria-label="Ficha do registro">
          <PreviousRecordData data={data} />
          <section className="context-work-panel context-record-progress">
            <div className="context-event-title">
              <span className="context-event-symbol" data-event={recordType}><event.Icon size={27} aria-hidden="true" /></span>
              <h2><small>{event.label}</small>{event.name && <strong>{event.name}</strong>}</h2>
              <p>{[recordType === 'death' ? primaryFor('place')?.normalized_value?.label : data.book_place, dateFor('event_datetime', primaryFor('event_datetime'))].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="stage-progress">
              <progress value={validatedEssentials} max={essentials.length} aria-label="Informações essenciais validadas" />
              <span>{Math.round(validatedEssentials / essentials.length * 100)}%</span>
            </div>
            {validatedEssentials === essentials.length && <div className="stage-actions">
              <button className="primary-button" type="button" disabled={busy || openingVillage || !!history.cursor}
                onClick={() => void visitVillage('village')}>Ver na vila</button>
              <button className="secondary-button" type="button" disabled={busy || openingVillage || !!history.cursor}
                onClick={() => void visitVillage('person')}>Identificar pessoas</button>
            </div>}
            <Link className="text-link context-quality-link" to={`/qualidade?registro=${data.record.id}`}>Qualidade da informação</Link>
          </section>
          {(['essential', 'other'] as const).map(section => {
            const title = section === 'essential' ? 'Informações essenciais' : 'Outras informações'
            return <section className="context-work-panel context-facts-section" key={section} aria-label={title}>
              <div className="context-section-heading">
                <h3>{title}</h3>
                <button className="icon-button context-add-fact" type="button" aria-label={`Adicionar ${title.toLowerCase()}`}
                  aria-expanded={chooser === section} disabled={busy} onClick={event => {
                    triggerRef.current = event.currentTarget
                    setEditor(null)
                    if (viewedMention) setSelections([])
                    setViewedMention(null)
                    setCategory('')
                    setChooser(chooser === section ? null : section)
                  }}><Plus size={20} aria-hidden="true" /></button>
                {chooser === section && <div ref={chooserRef} className="context-add-menu menu-panel" aria-label={`Adicionar ${title.toLowerCase()}`}>
                  {!category ? (Object.entries(categories) as [ContextCategory, typeof categories[ContextCategory]][]).map(([kind, { Icon, label }]) =>
                    <button className="menu-item" type="button" key={kind} disabled={menuFields(kind).length === 0}
                      onClick={() => {
                        const choices = menuFields(kind)
                        if (choices.length === 1) openEditor(section, choices[0].name)
                        else setCategory(kind)
                      }}><Icon size={17} aria-hidden="true" />{label}</button>)
                    : <>
                      <button className="menu-item" type="button" onClick={() => setCategory('')}>
                        <ChevronLeft size={17} aria-hidden="true" />{categories[category].label}
                      </button>
                      {menuFields(category).map(item =>
                        <button className="menu-item" type="button" key={item.name}
                          onClick={() => openEditor(section, item.name)}>{item.label}</button>)}
                    </>}
                </div>}
              </div>
              {section === 'essential' ? <ul className="context-fact-list">{allRows.filter(row => essentialNames.has(row.item.name)).map(row => renderFact(row.item, row.mention, undefined, row.queued))}</ul> : <>
                <div className="context-person-groups">{names.map(person => {
                  const attributes = attached.filter(row => ownersOf(row).includes(person))
                    .sort((a, b) => {
                      if (recordType !== 'marriage') return 0
                      const order = ['spouse_a_father_name', 'spouse_a_mother_name', 'spouse_b_father_name', 'spouse_b_mother_name']
                      return (order.indexOf(a.item.name) < 0 ? order.length : order.indexOf(a.item.name)) - (order.indexOf(b.item.name) < 0 ? order.length : order.indexOf(b.item.name))
                    })
                  return <section className="context-person-group" key={person.mention?.id ?? person.item.name}>
                    <ul className="context-fact-list">{renderFact(person.item, person.mention)}</ul>
                    {attributes.length > 0 && <ul className="context-fact-list context-person-attributes" aria-label="Informações da pessoa">
                      {attributes.map(row => renderFact(row.item, row.mention, person.mention, row.queued))}
                    </ul>}
                  </section>
                })}</div>
                {loose.some(row => !essentialNames.has(row.item.name)) && <ul className="context-fact-list">{loose.filter(row => !essentialNames.has(row.item.name)).map(row => renderFact(row.item, row.mention, undefined, row.queued))}</ul>}
              </>}
            </section>
          })}
          {sourceInconsistencies.length > 0 && <section className="context-work-panel context-facts-section">
            {sourceInconsistencies.length > 0 && <section className="context-source-inconsistencies">
              <h3><TriangleAlert size={16} aria-hidden="true" /> Inconsistências na fonte</h3>
              <ul>{sourceInconsistencies.map(mention => {
                const value = mention.documented_sex || (
                  mention.historical_birth_status ? birthStatusLabels[mention.historical_birth_status]
                    : mention.normalized_value?.kind === 'age' ? `${mention.normalized_value.value} anos`
                    : mention.normalized_value?.label ?? dateFor(mention.field_name, mention)
                )
                const pendingRemoval = queued.some(change => 'id' in change && change.id === mention.id && change.decision === 'remove')
                if (pendingRemoval) return null
                const canRemove = mention.mine_author || data.level === 'vinho' || data.level === 'admin'
                return <li key={mention.id}>
                  <div className="context-fact-row">
                    <strong>{mention.label}</strong>
                    {canRemove && !mention.primary && <button className="icon-button small" type="button"
                      aria-label="Remover marcação de inconsistência" title="Remover marcação" disabled={busy}
                      onClick={() => queue({ id: mention.id, decision: 'remove' })}><X size={14} aria-hidden="true" /></button>}
                  </div>
                  {mention.line_id && mention.status !== 'recheck'
                    ? <button className="context-source-quote" type="button"
                      onClick={event => { triggerRef.current = event.currentTarget; focusMention(mention) }}>“{mention.text}”</button>
                    : <span className="context-source-quote">“{mention.text}”</span>}
                  <small>{mention.author ? `Inferência de ${mention.author}` : 'Inferência do pesquisador'}{value && <> · {value}</>}</small>
                  {mention.status !== 'validated' && <StatusMark status={mention.status} />}
                  {mention.status === 'pending' && allowed.has(mention.field_name) && mention.mine !== 'confirmed' &&
                    <button className="text-link" type="button" disabled={busy || queued.some(change => 'id' in change && change.id === mention.id)}
                      onClick={() => queue({ id: mention.id, decision: 'confirmed' })}>Confirmar valor</button>}
                </li>
              })}</ul>
            </section>}
          </section>}

        </aside>
      </div>
    </main>
  )
}

/** Segmentos de uma marcação; marcações antigas têm só a linha inicial. */
function segmentsOfMention(mention: Mention): MentionSegment[] {
  if (mention.segments?.length) return mention.segments
  return mention.line_id && mention.token_start != null ? [{ line_id: mention.line_id, token_start: mention.token_start, token_end: mention.token_end ?? mention.token_start }] : []
}
