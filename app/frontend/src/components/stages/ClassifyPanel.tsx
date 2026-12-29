import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Undo2, Link2, ArrowUpRight, Check, Plus, Unlink } from 'lucide-react'
import { StatusMark } from './StageTabs'
import { PARISH_RECORD_TYPES, recordPersonName, regionTypeLabels, recordTypeOntologyLabels } from '../../utils/format'
import { StageError, getLapidarRecord, getSegmentarPage, reviewComposition, type LabelState, type LapidarRecord, type SegmentarPage } from '../../services/stageService'
import { BOOK_UNITS, LOOSE_PARTS, isNewRecord, newRecordToken, type LabelKind, type PendingLabel } from '../../utils/pendingLabels'
import { continuationTarget, type ContinuationEdit, type ContinuationSide, type ContinuationTarget, type RegionReviewArea } from '../../services/regionSequence'
import { toAnnotation } from '../../services/dataService'
import { polygonBounds } from '../../utils/geometry'
import '../../styles/stages.css'

/**
 * Funções de área oferecidas na classificação (a Perícia cuida de danos e
 * manchas). O registro paroquial é a área inteira; parágrafo principal, número,
 * título, assinatura, selo e notas são sub-áreas dele. Batismo, casamento ou
 * óbito não são funções: o tipo do registro vem dos metadados do livro.
 */
const FUNCTION_GROUPS: { label: string; codes: string[] }[] = [
  { label: 'Área inteira', codes: ['record', 'unclassified'] },
  { label: 'Sub-áreas do registro', codes: ['main_text', 'record_number', 'heading', 'signature', 'seal', 'marginal_note', 'annotation', 'date_annotation'] },
  { label: 'Da página', codes: ['page_number', 'folio_number', 'page_heading', 'page_annotation'] },
  { label: 'Do livro', codes: ['opening_term', 'closing_term', 'book_index', 'cover_title', 'prefatory_note'] },
]
const BLANK: LabelState = { value: null, validated: false, mine: false }
type Region = SegmentarPage['regions'][number]

function pagesText(pages?: number[]) {
  if (!pages?.length) return ' · ainda sem partes'
  return pages.length === 1 ? ` · pág. ${pages[0]}` : ` · págs. ${pages.join(', ')}`
}

function RecordContinuations({ area, areas, numbers, editable, busy, pending, refreshKey, onEdit, onDiscard, onNavigate }: {
  area: RegionReviewArea
  areas: RegionReviewArea[]
  numbers: Record<string, number>
  editable: boolean
  busy: boolean
  pending: boolean
  refreshKey: unknown
  onEdit: (edit: ContinuationEdit) => void
  onDiscard: () => void
  onNavigate: (target: ContinuationTarget) => void
}) {
  const [open, setOpen] = useState(false)
  const [candidate,setCandidate] = useState('')
  const [filter, setFilter] = useState(area.pageId)
  const [reading, setReading] = useState<LapidarRecord>()
  const checklistId = useId()
  useEffect(() => {
    if (!open || !area.recordId) return
    let active = true
    getLapidarRecord(area.recordId).then(data => {
      if (active && data.record?.id === area.recordId) setReading(data)
    }).catch(() => { if (active) setReading(undefined) })
    return () => { active = false }
  }, [open, area.recordId, refreshKey])
  const byId = new Map(areas.map(part => [part.id, part]))
  const pageOptions = new Map(areas.filter(part => part.regionType === 'record')
    .map(part => [part.pageId, part.pageNumber]))
  const remoteNumbers = useMemo(() => {
    const numbered = areas.filter(part => part.pageId !== area.pageId)
      .map(part => ({ ...part, bounds: polygonBounds(toAnnotation({ id: part.id, polygon: part.polygon }).polygon) }))
      .sort((a, b) => a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x ||
        b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height || a.id.localeCompare(b.id))
    const perPage = new Map<string, number>()
    return new Map(numbered.map(part => {
      const number = (perPage.get(part.pageId) ?? 0) + 1
      perPage.set(part.pageId, number)
      return [part.id, number]
    }))
  }, [area.pageId, areas])
  const label = (part: RegionReviewArea) => {
    const number = part.pageId === area.pageId ? numbers[part.id] : remoteNumbers.get(part.id)
    return number ? `Área ${number} · página ${part.pageNumber}` : `Página ${part.pageNumber}`
  }
  const follow = (side: ContinuationSide) => {
    const chain: RegionReviewArea[] = []
    const visited = new Set([area.id])
    let part = area
    while (part[side]) {
      const neighbor = byId.get(part[side]!.regionId)
      if (!neighbor || visited.has(neighbor.id)) break
      chain.push(neighbor)
      visited.add(neighbor.id)
      part = neighbor
    }
    return chain
  }
  const previous = follow('previous'), next = follow('next')
  const relation = new Set([...previous, ...next].map(part => part.id))
  const candidates = areas.filter(part => part.id !== area.id && part.pageId === filter && part.regionType === 'record'
    && (!part.recordId || !area.recordId || part.recordId === area.recordId) && !relation.has(part.id))
    .sort((a, b) => (numbers[a.id] ?? remoteNumbers.get(a.id) ?? 0) - (numbers[b.id] ?? remoteNumbers.get(b.id) ?? 0))
  const checklist = (side: ContinuationSide, chain: RegionReviewArea[]) => {
    const endpoint = chain.at(-1) ?? area
    const choosingOrigin = side === 'previous' && Boolean(area.previousDeclared)
    const choices = side === 'next' || choosingOrigin ? candidates.filter(part =>
      !(side === 'next' ? part.previous : part.next) &&
      (!part.recordId || !endpoint.recordId || part.recordId === endpoint.recordId)) : []
    const hasDifferentRecord = areas.some(part => part.id !== area.id && part.pageId === filter &&
      part.regionType === 'record' && part.recordId && endpoint.recordId && part.recordId !== endpoint.recordId)
    return <fieldset className="record-members">
      <legend>{side === 'previous' ? 'Vem de outra área' : 'Continua em outra área'}</legend>
      {choosingOrigin && <div className="classify-row">
        <small>Origem ainda sem área vinculada</small>
        <button className="btn quiet small" type="button" disabled={busy || !editable}
          onClick={() => onEdit({ area, side: 'previous', target: null })}><Unlink size={14}/> Tirar indicação</button>
      </div>}
      <ul className="record-continuation-list">
        {chain.map((part,index) => <li key={part.id}>
          <button className="btn quiet small" type="button" disabled={busy}
            onClick={() => onNavigate(continuationTarget(part))}><ArrowUpRight size={14}/>{label(part)}</button>
          <button className="icon-button" type="button" disabled={busy || !editable} title="Desvincular continuação"
            aria-label={'Desvincular '+label(part)} onClick={()=>onEdit({area:chain[index-1]??area,side,target:null})}><Unlink size={15}/></button>
        </li>)}
      </ul>
      {choices.length>0 && <div className="classify-row">
        <select aria-label="Área para anexar" value={candidate} onChange={e=>setCandidate(e.target.value)}>
          <option value="">Escolha a área</option>
          {choices.map(part=><option key={part.id} value={part.id}>{label(part)}</option>)}
        </select>
        <button type="button" className="secondary-button" disabled={!editable||busy||!choices.some(p=>p.id===candidate)}
          onClick={()=>{const target=choices.find(p=>p.id===candidate);if(target){onEdit({area:endpoint,side,target});setCandidate('')}}}>
          <Link2 size={14}/> Anexar</button>
      </div>}
      {chain.length + choices.length === 0 && <small>{hasDifferentRecord
        ? 'Há áreas associadas a outro registro nesta página. Se uma delas for a continuação, abra a página e salve a associação ao mesmo registro antes de anexá-la.'
        : 'Nenhuma área disponível nesta página.'}</small>}
    </fieldset>
  }
  return <div className="record-continuations">
    <button type="button" className="secondary-button" aria-expanded={open} aria-controls={open ? checklistId : undefined} onClick={() => setOpen(value => !value)}>
      <Link2 size={15}/>{next.length ? 'Continua em '+label(next[0]) : previous.length ? 'Vem de '+label(previous[0]) : area.previousDeclared ? 'Origem pendente' : 'Continuar'}
    </button>
    {open && <div className="record-continuations" id={checklistId}>
      <small>A área selecionada é o ponto de partida. Escolha a página e anexe a área seguinte.</small>
      {pageOptions.size > 1 && <label>Página das áreas disponíveis
        <select value={filter} onChange={event => {setFilter(event.target.value);setCandidate('')}}>
          {[...pageOptions].map(([id, number]) => <option key={id} value={id}>Página {number}</option>)}
        </select>
      </label>}
      {checklist('next', next)}
      {(previous.length > 0 || area.previousDeclared) && checklist('previous', previous)}
      {reading && reading.record.id === area.recordId && <fieldset className="record-members">
        <legend>Linhas deste registro</legend>
        <ul className="record-continuation-list">{reading.pages.map(page => {
          const lines = reading.lines.filter(line => line.page_id === page.id)
          return <li key={page.id}>
            <span>Página {page.number} · {lines.length} {lines.length === 1 ? 'linha' : 'linhas'}</span>
            {lines.length > 0 && <Link to={`/lapidar/${reading.record.id}?linha=${lines[0].id}`}>Abrir linhas</Link>}
          </li>
        })}</ul>
      </fieldset>}
      {busy && <small role="status">Salvando continuação…</small>}
      {pending && !busy && <div className="classify-row">
        <small role="status">Continuação a salvar</small>
        <button className="btn quiet small" type="button" onClick={onDiscard}><Undo2 size={14}/> Desfazer alterações de continuação</button>
      </div>}
      {!editable && <small>Salve a função e o vínculo com o registro antes de editar a continuação.</small>}
    </div>}
  </div>
}

/**
 * Segmentar · classificação (Cacho), associação explícita por record_id (Cacho)
 * e continuidade/composição (Vinho). Cada decisão é um julgamento separado da
 * geometria. As escolhas ficam guardadas no editor (`pending`) e vão para o
 * acervo com «Salvar alterações», junto com os contornos; o servidor confere
 * nível e o valor visto antes de gravar.
 */
export function ClassifyPanel({ pageId, selectedId, pendingChanges, onChanged, composition = true, pending, onQueue, onDiscard, refreshKey, recordAreaNumbers = {}, containerRecord, pageAreas = [], itemNumbers, continuationAreas, continuationAvailable, continuationBusy, continuationPending, onContinuationEdit, onDiscardContinuations, onContinuationNavigate }: {
  /** Áreas da página com o número da imagem e se o centro fica dentro da área selecionada. */
  pageAreas?: { id: string; number?: number; inside: boolean }[]
  pageId: string; selectedId?: string | null; pendingChanges: boolean; onChanged: () => void
  /** Continuidade e composição (Vinho). A administração pode ocultá-las ao ver o painel como Cacho. */
  composition?: boolean
  /** Escolhas desta página ainda não salvas. */
  pending: PendingLabel[]
  onQueue: (entry: PendingLabel) => void
  onDiscard: (regionId: string, kind: LabelKind) => void
  /** Muda a cada gravação: relê o acervo (inclusive áreas recém-salvas). */
  refreshKey?: unknown
  /** Número, nesta página, da área inteira de cada registro (id ou registro novo). */
  recordAreaNumbers?: Record<string, number>
  /** Registro da área inteira que contém a sub-área selecionada (sugestão; a escolha é explícita). */
  containerRecord?: { id: string; number?: number }
  itemNumbers: Record<string, number>
  continuationAreas?: RegionReviewArea[]
  continuationAvailable?: boolean
  continuationBusy: boolean
  continuationPending: boolean
  onContinuationEdit: (edit: ContinuationEdit) => void
  onDiscardContinuations: () => void
  onContinuationNavigate: (target: ContinuationTarget) => void
}) {
  const [data, setData] = useState<SegmentarPage>()
  const [message, setMessage] = useState<{ text: string; tone: 'success' | 'warning' | 'error' }>()
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => { getSegmentarPage(pageId).then(setData).catch(() => setData(undefined)) }, [pageId])
  useEffect(() => { load() }, [load, refreshKey])

  if (!data) return null
  const canClassify = data.can['segment.classify']
  const canCompose = composition && data.can['segment.composition']
  if (!canClassify) return null

  // Área como está no acervo; uma área recém-desenhada ainda não está lá e começa vazia.
  const stored: Region | undefined = data.regions.find(item => item.id === selectedId) ?? (selectedId ? {
    id: selectedId, region_type: null, record_id: null, continues_region_id: null, parent_id: null,
    labels: { classification: BLANK, association: BLANK, continuation: BLANK }, record_check: null } : undefined)
  const pendingOf = (kind: LabelKind) => stored ? pending.find(item => item.regionId === stored.id && item.kind === kind) : undefined
  const chosenType = pendingOf('classification'), chosenRecord = pendingOf('association'), chosenNext = pendingOf('continuation')
  // O que a pessoa vê: a escolha ainda não salva, senão o acervo.
  const region = stored && {
    ...stored,
    region_type: chosenType ? chosenType.value : stored.region_type,
    record_id: chosenRecord ? chosenRecord.value : stored.record_id,
    continues_region_id: chosenNext ? chosenNext.value : stored.continues_region_id,
  }
  const queue = (kind: LabelKind, value: string | null, extra: Partial<PendingLabel> = {}) => {
    if (!stored) return
    const expected = kind === 'classification' ? stored.region_type : kind === 'association' ? stored.record_id : stored.continues_region_id
    setMessage(undefined)
    onQueue({ regionId: stored.id, kind, value, expected, status: 'confirmed', ...extra })
  }

  const act = async (work: () => Promise<unknown>, success: string) => {
    if (busy) return
    setBusy(true); setMessage(undefined)
    try {
      await work()
      load()
      setMessage({ text: success, tone: 'success' }); onChanged()
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Não foi possível gravar.', tone: error instanceof StageError && error.status === 409 ? 'warning' : 'error' })
      if (error instanceof StageError && error.status === 409) load()
    } finally { setBusy(false) }
  }

  /** Marca «a salvar» com o botão de desfazer a escolha. */
  const unsaved = (entry?: PendingLabel) => entry && <span className="classify-unsaved">
    a salvar
    <button className="icon-button always-visible bare" type="button" title="Desfazer esta escolha" aria-label="Desfazer esta escolha"
      onClick={() => onDiscard(entry.regionId, entry.kind)}><Undo2 size={13} /></button>
  </span>

  const sameRecord = region && region.record_id && !isNewRecord(region.record_id)
    ? data.regions.filter(item => item.id !== region.id && item.record_id === region.record_id && item.region_type === region.region_type) : []
  const records = Object.entries(data.composition)
  const continuationArea = continuationAreas?.find(area => area.id === selectedId)
  // Registro paroquial não repete o tipo do livro: «Registro paroquial da área 7 · José · pág. 8».
  const recordName = (record: SegmentarPage['records'][number]) => {
    const number = recordAreaNumbers[record.id]
    if (!PARISH_RECORD_TYPES.has(record.record_type ?? 'other'))
      return `${recordTypeOntologyLabels[record.record_type ?? ''] ?? 'Registro'}${number ? ` da área ${number}` : ''}${pagesText(record.pages)}`
    const name = recordPersonName(record.label)
    return `Registro paroquial${number ? ` da área ${number}` : ''}${name ? ` · ${name}` : ''}${pagesText(record.pages)}`
  }
  const bookType = data.book_record_type ?? null
  /** Área inteira = registro paroquial: escolher a função já propõe um registro novo. */
  const classify = (value: string) => {
    queue('classification', value)
    if (value === 'record' && stored && !stored.record_id && !chosenRecord) queue('association', newRecordToken(), { newType: bookType })
  }

  /** «Registro a que pertence»: escolha explícita, conforme a função da área. */
  const association = () => {
    if (!region || !stored) return null
    const kind = region.region_type ?? ''
    const functionName = regionTypeLabels[kind] ?? kind
    if (!kind || kind === 'unclassified') return null
    if (LOOSE_PARTS.has(kind)) return <div className="classify-fixed">
      {stored.record_id && !chosenRecord && <button className="secondary-button" type="button" onClick={() => queue('association', null)}>Tirar o vínculo com o registro</button>}
      {unsaved(chosenRecord)}
    </div>
    const unit = BOOK_UNITS.has(kind)
    const wholeArea = kind === 'record'
    const choices = data.records.filter(record => !unit || record.record_type === kind || record.id === region.record_id)
    const pageNumber = data.page.number
    // Sugestão: o registro da área inteira que contém esta sub-área vem primeiro.
    const around = !wholeArea && containerRecord ? containerRecord : undefined
    const aroundRecord = around && !isNewRecord(around.id) ? choices.find(record => record.id === around.id) : undefined
    const rest = choices.filter(record => record !== aroundRecord)
    const here = rest.filter(record => pageNumber != null && record.pages?.includes(pageNumber))
    const elsewhere = rest.filter(record => !here.includes(record))
    // Registros novos escolhidos nesta página e ainda não criados.
    const fresh = [...new Map(pending.filter(item => item.kind === 'association' && isNewRecord(item.value))
      .map(item => [item.value!, item.newType ?? null])).entries()].filter(([, type]) => !unit || type === kind)
    const freshName = (token: string, type: string | null, index: number) => {
      const number = recordAreaNumbers[token]
      const base = type && !PARISH_RECORD_TYPES.has(type) ? `Novo: ${(recordTypeOntologyLabels[type] ?? 'registro').toLowerCase()}` : 'Novo registro paroquial'
      return `${base}${number ? ` da área ${number}` : fresh.length > 1 ? ` ${index + 1}` : ''} (a salvar)`
    }
    const newType = unit ? kind : bookType
    const newLabel = unit ? `+ Novo: ${functionName.toLowerCase()}` : bookType ? '+ Novo registro paroquial' : null
    const current = chosenRecord ? (chosenRecord.value ?? 'none') : stored.record_id ?? (stored.labels.association.decided ? 'none' : '')
    return <>
      <label>{wholeArea ? 'Registro paroquial' : 'Registro a que pertence'}
        <span className="classify-row">
          <select value={current} disabled={!data.can['segment.associate']}
            onChange={event => {
              const value = event.target.value
              if (!value) return
              if (value === 'new') queue('association', newRecordToken(), { newType })
              else if (value === 'none') queue('association', null, { confirm: true })
              else queue('association', value, { newType: fresh.find(([token]) => token === value)?.[1] })
            }}>
            {current === '' && <option value="" disabled>Escolha o registro…</option>}
            {!wholeArea && <option value="none">Não pertence a um registro</option>}
            {aroundRecord && <optgroup label="Área de registro que contém esta parte"><option value={aroundRecord.id}>{recordName(aroundRecord)}</option></optgroup>}
            {fresh.length > 0 && <optgroup label="Criados agora">{fresh.map(([token, type], index) => <option key={token} value={token}>{freshName(token, type, index)}</option>)}</optgroup>}
            {here.length > 0 && <optgroup label="Nesta página">{here.map(record => <option key={record.id} value={record.id}>{recordName(record)}</option>)}</optgroup>}
            {elsewhere.length > 0 && <optgroup label={here.length ? 'Outras páginas do livro' : 'Registros do livro'}>{elsewhere.map(record => <option key={record.id} value={record.id}>{recordName(record)}</option>)}</optgroup>}
            {newLabel && <option value="new">{newLabel}</option>}
          </select>
          {unsaved(chosenRecord)}
        </span>
      </label>
      {!unit && !bookType && <small role="status">Livro sem tipo de registro.</small>}
      {stored.record_id && !chosenRecord && !stored.labels.association.mine && <div className="stage-actions">
        <button className="secondary-button" type="button" onClick={() => queue('association', stored.record_id, { confirm: true })}>Confirmar associação</button>
      </div>}
    </>
  }

  /**
   * Registro paroquial: quais sub-áreas desta página pertencem a ele, marcadas
   * de uma vez pelo número. O parágrafo principal é exigido; as demais partes
   * são opcionais. Cada marca é uma associação explícita, guardada até salvar.
   */
  const members = () => {
    if (!region || !stored) return null
    const recordId = region.record_id
    const recordToken = chosenRecord?.newType
    const storedOf = (id: string) => data.regions.find(item => item.id === id)
    const pendingFor = (id: string, kind: LabelKind) => pending.find(item => item.regionId === id && item.kind === kind)
    const queueFor = (id: string, kind: LabelKind, value: string | null, extra: Partial<PendingLabel> = {}) => {
      const row = storedOf(id)
      const expected = row ? (kind === 'classification' ? row.region_type : kind === 'association' ? row.record_id : row.continues_region_id) : null
      setMessage(undefined)
      onQueue({ regionId: id, kind, value, expected, status: 'confirmed', ...extra })
    }
    const rows = pageAreas.filter(area => area.id !== region.id).map(area => {
      const row = storedOf(area.id)
      const type = pendingFor(area.id, 'classification')?.value ?? row?.region_type ?? null
      const chosen = pendingFor(area.id, 'association')
      const record = chosen ? chosen.value : row?.record_id ?? null
      return { ...area, type, record, unsaved: Boolean(chosen || pendingFor(area.id, 'classification')) }
    }).filter(area => (area.inside || (recordId && area.record === recordId)) && area.type !== 'record' && !LOOSE_PARTS.has(area.type ?? '') && !BOOK_UNITS.has(area.type ?? ''))
      .sort((a, b) => Number(b.inside) - Number(a.inside) || (a.number ?? 999) - (b.number ?? 999))
    const inRecord = rows.filter(area => recordId && area.record === recordId)
    const hasMain = inRecord.some(area => area.type === 'main_text')
    const missingInside = rows.filter(area => area.inside && recordId && !area.record)
    const join = (area: typeof rows[number], on: boolean) =>
      queueFor(area.id, 'association', on ? recordId : null, on && isNewRecord(recordId) ? { newType: recordToken ?? bookType } : {})
    const otherRecord = (id: string | null) => {
      const number = id ? recordAreaNumbers[id] : undefined
      return number ? `no registro da área ${number}` : 'em outro registro'
    }
    return <fieldset className="record-members">
      <legend>Sub-áreas deste registro paroquial</legend>
      {!recordId ? <p className="stage-muted">Registro não selecionado</p> : <>
        <p className={`record-members-required ${hasMain ? 'is-ok' : 'is-missing'}`}>
          <strong>Parágrafo principal</strong> {hasMain ? '· marcado' : '· obrigatório'}
        </p>
        {missingInside.length > 0 && <button className="secondary-button" type="button" onClick={() => missingInside.forEach(area => join(area, true))}>
          <Plus size={14}/> Vincular {missingInside.length === 1 ? 'área interna' : `${missingInside.length} áreas internas`}
        </button>}
        {rows.length === 0 ? <p className="stage-muted">Sem outras áreas</p>
          : <ul className="record-members-list">{rows.map(area => {
            const on = area.record === recordId
            return <li key={area.id} className={`${on ? 'is-member' : ''} ${area.type === 'main_text' ? 'is-main' : ''}`}>
              <label className="record-members-check">
                <input type="checkbox" checked={on} onChange={event => join(area, event.target.checked)} />
                <span>Área {area.number ?? '?'}</span>
              </label>
              <select aria-label={`Função da área ${area.number ?? ''}`} value={area.type ?? ''} onChange={event => queueFor(area.id, 'classification', event.target.value)}>
                <option value="" disabled>Função…</option>
                {area.type && !FUNCTION_GROUPS[1].codes.includes(area.type) && <option value={area.type}>{regionTypeLabels[area.type] ?? area.type}</option>}
                {FUNCTION_GROUPS[1].codes.map(code => <option key={code} value={code}>{regionTypeLabels[code] ?? code}</option>)}
              </select>
              <small>{area.inside ? 'dentro desta' : ''}{!on && area.record ? `${area.inside ? ' · ' : ''}${otherRecord(area.record)}` : ''}{area.unsaved ? `${area.inside || (!on && area.record) ? ' · ' : ''}a salvar` : ''}</small>
            </li>
          })}</ul>}
      </>}
    </fieldset>
  }

  return <div className="classify-panel" aria-label="Classificação e associação">
    {message && <p className={`stage-notice is-${message.tone}`} role="status">{message.text}</p>}
    {!region || !stored ? <small>Selecione uma área</small> : <>
      <label>Função
        <span className="classify-row">
          <select value={region.region_type ?? ''} onChange={event => classify(event.target.value)}>
            <option value="" disabled>Escolha a função…</option>
            {region.region_type && !FUNCTION_GROUPS.some(group => group.codes.includes(region.region_type!)) &&
              <option value={region.region_type}>{regionTypeLabels[region.region_type] ?? region.region_type}</option>}
            {FUNCTION_GROUPS.map(group => <optgroup key={group.label} label={group.label}>
              {group.codes.map(code => <option key={code} value={code}>{regionTypeLabels[code] ?? code}</option>)}
            </optgroup>)}
          </select>
          {unsaved(chosenType)}
        </span>
      </label>
      {stored.region_type && !chosenType && !stored.labels.classification.mine && <details><summary>Revisar função</summary><div className="stage-actions">
        <button className="secondary-button" type="button" onClick={() => queue('classification', stored.region_type, { confirm: true })}><Check size={14}/> Confirmar a função</button>
        <button className="secondary-button" type="button" onClick={() => queue('classification', stored.region_type, { confirm: true, status: 'uncertain' })}>Dúvida na função</button>
      </div></details>}

      {region.region_type === 'record' && <details><summary>Sub-áreas</summary>{members()}</details>}
      <div className="record-association">
        {association()}
        {canCompose && region.region_type === 'record' && continuationAvailable && continuationArea && continuationAreas &&
          <RecordContinuations key={region.id} area={continuationArea} areas={continuationAreas} numbers={itemNumbers}
            editable={continuationArea.regionType === 'record' && !chosenType && !chosenRecord}
            busy={continuationBusy} pending={continuationPending} refreshKey={refreshKey}
            onEdit={onContinuationEdit} onDiscard={onDiscardContinuations} onNavigate={onContinuationNavigate} />}
      </div>


      {canCompose && region.region_type !== 'record' && region.record_id && !isNewRecord(region.record_id) && <label>Continuação de
        <span className="classify-row">
          <select value={region.continues_region_id ?? ''} onChange={event => queue('continuation', event.target.value || null)}>
            <option value="">Início (não continua outra parte)</option>
            {region.continues_region_id && !sameRecord.some(item => item.id === region.continues_region_id) &&
              <option value={region.continues_region_id}>Parte em outra página</option>}
            {sameRecord.map((item, index) => <option key={item.id} value={item.id}>{regionTypeLabels[item.region_type ?? ''] ?? 'Parte'} {index + 1} desta página</option>)}
          </select>
          {unsaved(chosenNext)}
        </span>
      </label>}
    </>}

    {canCompose && records.length > 0 && <details><summary>Composição</summary>
      {pendingChanges && <p className="stage-muted">Alterações pendentes</p>}
      {records.map(([recordId, state]) => {
        const record = data.records.find(item => item.id === recordId)
        return <div key={recordId} className="stage-card">
          <strong>{record?.label ?? 'Registro'}</strong>
          <span>{state.components} componente(s) em todas as páginas · {state.verified ? <StatusMark status="validated" label="composição conferida" /> : <StatusMark status="pending" />}</span>
          {state.issues.map(issue => <p key={issue} className="stage-notice is-warning">{issue}</p>)}
          <div className="stage-actions">
            <button className="secondary-button" type="button" disabled={busy || pendingChanges || state.issues.length > 0 || state.verified}
              onClick={() => void act(() => reviewComposition(recordId, 'confirmed'), 'Composição conferida.')}>Composição conferida</button>
            {state.verified && <button className="secondary-button" type="button" disabled={busy || pendingChanges} onClick={() => void act(() => reviewComposition(recordId, 'doubt'), 'Composição reaberta.')}>Reabrir</button>}
            <Link className="secondary-button" to={`/lapidar/${recordId}`}>Abrir em Lapidar</Link>
          </div>
        </div>
      })}
    </details>}
  </div>
}
