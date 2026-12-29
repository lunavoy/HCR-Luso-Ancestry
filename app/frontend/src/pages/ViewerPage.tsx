import { useRegionSequence } from '../hooks/useRegionSequence'
import { inPanelStage, inSegmentationStage } from '../utils/segmentation'
import type { SegmentationStage } from '../types/segmentation'
import { applyDeletionResult, reconcileDeletion, reconcileGeometry } from '../utils/annotationConflict'
import { DialogBackdrop } from '../components/ui/DialogBackdrop'
import { recordComponentLabels } from '../utils/documentLayers'
import { Check, ChevronLeft, ChevronRight, ChevronDown, ChevronUp, PanelRightClose, PanelRightOpen, Save } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useWorkspaceRole } from '../components/auth/AuthProvider'
import { useAccount } from '../components/auth/AccountAccess'
import { StageTabs } from '../components/stages/StageTabs'
import { ClassifyPanel } from '../components/stages/ClassifyPanel'
import { rememberStage, setRegionLabel, setRegionLabels } from '../services/stageService'
import { continuationTarget, saveRegionReview, type ContinuationEdit, type ContinuationTarget } from '../services/regionSequence'
import { LABEL_ORDER, isNewRecord, queueLabel, type LabelKind, type PendingLabel } from '../utils/pendingLabels'
import type { DrawKind } from '../components/pages/ViewerToolbar'
import { ConfirmLines } from '../components/annotations/ConfirmLines'
import { buildReviewQueue } from '../components/annotations/ReviewPanel'
import { SegmentationPanel, type PanelLevel } from '../components/annotations/SegmentationPanel'
import { PageCanvas, type PageCanvasHandle } from '../components/pages/PageCanvas'
import { RecordPreview } from '../components/annotations/RecordPreview'
import { EditorTour, useEditorTour } from '../components/pages/EditorTour'
import { PageThumbnails, useDocumentWorkflow } from '../components/pages/PageThumbnails'
import { ViewerToolbar } from '../components/pages/ViewerToolbar'
import { annotationWire, apiDataService, toAnnotation, type RegionType } from '../services/dataService'
import { fetchRemoteIntoCache, getCachedBlob, pageNeedsBrowserBytes, resolvePageImage } from '../services/imageCache'
import { advanceMission, getCurrentMission, MISSION_STEPS, type Mission } from '../services/missionService'
import { customRegionTypeOptions, ensureRegionTypes } from '../services/regionTypes'
import { useContributions } from '../components/contributions/ContributionProvider'
import { usePageRecovery } from '../hooks/usePageRecovery'
import { downloadDraft, removePageDraft } from '../services/pageDrafts'
import { invalidateContributions } from '../services/contributionService'
import type { EditorTab } from '../types/contributions'
import { removeAnnotations, useAppStore, type DeleteMode } from '../stores/useAppStore'
import type { Annotation, AnnotationType, DocumentRecord, LexiconSuggestion, Point, SegmentProgress } from '../types/domain'
import { annotationDisplayLabel, recordTypeOntologyLabels } from '../utils/format'
import { polygonArea, polygonBounds, polygonCentroid, polygonOverlap, pointInPolygon, translatePolygon } from '../utils/geometry'
import { pollWhileVisible } from '../utils/visiblePoll'

function isTypingTarget(target: EventTarget | null) {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLElement && target.isContentEditable)
}

const emptyAnnotations: Annotation[] = []

// Larguras dos painéis à direita da imagem (px).
const PANEL_MIN = 320
const PANEL_MAX = 720
const IMAGE_MIN = 360
// Fingerprint estável (chaves ordenadas) para comparar o estado das
// anotações sem gerar falso positivo de "alteração" após cada save.
const stableStringify = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .map(key => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

// Fingerprint do que REALMENTE seria persistido: só os campos do payload
// (annotationWire), ordenados por id — campos voláteis de UI e ordem do
// array não geram falso "pendente".
const wireFingerprint = (annotations: Annotation[]) =>
  stableStringify(
    annotations.map(annotationWire)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)))

import { useSession } from '../components/auth/AuthProvider'

const RECORD_TYPE_MAP: Record<string, string> = { batismo: 'baptism', casamento: 'marriage', obito: 'death' }
// Campo de conteúdo que vira record_persons → título «Batismo de José».
const RECORD_NAME_FIELDS: Record<string, string> = {
  baptism: 'baptized_given_name',
  death: 'deceased_name',
  marriage: 'spouse_a_name',
}
const RECORD_NAME_LABELS: Record<string, string> = {
  baptism: 'Nome do batizado',
  death: 'Nome do falecido',
  marriage: 'Nome do noivo/a',
}

export function ViewerPage() {
  const { visit } = useContributions()
  const progressUser = useSession()?.user.id
  const admin = useWorkspaceRole() === 'admin'
  const { level: accountLevel } = useAccount()
  const [search] = useSearchParams()
  const readingPage = search.get('leitura') === '1'
  const review = search.get('review') === 'lines'
  const { pageId } = useParams()
  const navigate = useNavigate()
  const canvasRef = useRef<PageCanvasHandle>(null)
  const page = useAppStore(state => state.pages.find(item => item.id === pageId))
  const document = useAppStore(state => state.documents.find(item => item.id === page?.documentId))
  const allPages = useAppStore(state => state.pages)
  const annotations = useAppStore(state => pageId ? (state.annotationsByPage[pageId] ?? emptyAnnotations) : emptyAnnotations)
  const history = useAppStore(state => pageId ? state.histories[pageId] : undefined)
  const selectedId = useAppStore(state => state.selectedAnnotationId)
  const tool = useAppStore(state => state.activeTool)
  const setSelected = useAppStore(state => state.setSelectedAnnotation)
  const setTool = useAppStore(state => state.setActiveTool)
  const addAnnotation = useAppStore(state => state.addAnnotation)
  const mutateAnnotations = useAppStore(state => state.mutateAnnotations)
  const updateAnnotation = useAppStore(state => state.updateAnnotation)
  const undo = useAppStore(state => state.undo)
  const redo = useAppStore(state => state.redo)
  const setAnnotations = useAppStore(state => state.setAnnotations)
  const loadAnnotations = useAppStore(state => state.loadAnnotations)
  const annotationsReady = useAppStore(state => Boolean(pageId && state.loadedAnnotationPages[pageId]))
  const [layerSlot,setLayerSlot] = useState<HTMLDivElement|null>(null)
  const [editSlot,setEditSlot] = useState<HTMLDivElement|null>(null)
  const [loadError, setLoadError] = useState('')
  const [carouselOpen, setCarouselOpen] = useState(false)
  const observeToolbar = useCallback((bar: HTMLDivElement | null) => {
    const workspace = bar?.closest<HTMLElement>('.viewer-workspace')
    if (!bar || !workspace) return
    const resize = new ResizeObserver(() => {
      workspace.style.setProperty('--editor-tools-height', bar.offsetHeight + 'px')
    })
    resize.observe(bar)
    return () => resize.disconnect()
  }, [])
  const [rightOpen, setRightOpen] = useState(() => localStorage.getItem('htr-panel-review') !== 'closed')
  const [rightWidth, setRightWidth] = useState(() =>
    Math.min(PANEL_MAX, Math.max(PANEL_MIN, Number(localStorage.getItem('htr-panel-main-w')) || 360)))
  const [resizing, setResizing] = useState(false)
  const [segmentationStage, setSegmentationStage] = useState<SegmentationStage>(() => ['regions','lines','words'].includes(search.get('segment')??'') ? search.get('segment') as SegmentationStage : 'regions')
  // Por ora o painel trata só da segmentação, sem abas. As outras visões
  // (Texto, todas as marcações, dados da imagem) continuam nos seus componentes
  // para voltarem quando as etapas forem reorganizadas.
  const rightTab = 'flow' as EditorTab
  const panelLevel: PanelLevel = admin ? 'vinho' : accountLevel
  // Missão da Videira (?mission=): só o registro da missão, no passo atual.
  const missionId = search.get('mission')
  const [mission, setMission] = useState<Mission | null | undefined>(() => missionId ? undefined : null)
  const [missionBusy, setMissionBusy] = useState(false)
  const [missionMessage, setMissionMessage] = useState('')
  useEffect(() => {
    if (!missionId) { setMission(null); return }
    setMission(undefined)
    let alive = true
    getCurrentMission().then(value => {
      if (!alive) return
      const own = value && value.id === missionId && value.status === 'active' ? value : null
      setMission(own)
      if (own?.stage) setSegmentationStage(own.stage)
    }).catch(() => { if (alive) setMission(null) })
    return () => { alive = false }
  }, [missionId])
  const missionFocused = useRef('')
  useEffect(() => {
    if (!mission || !annotationsReady || missionFocused.current === `${mission.id}:${mission.step}`) return
    const region = annotations.find(a => a.id === mission.region_id)
    if (!region) return
    missionFocused.current = `${mission.id}:${mission.step}`
    window.setTimeout(() => canvasRef.current?.focusPolygon(region.polygon), 200)
  }, [mission, annotationsReady, annotations])
  const advanceCurrentMission = async () => {
    if (!mission) return
    setMissionBusy(true); setMissionMessage('')
    try { await advanceMission(mission.id); navigate('/missao') }
    catch (error) { setMissionMessage(error instanceof Error ? error.message : 'Não foi possível concluir o passo.') }
    finally { setMissionBusy(false) }
  }
  const [zoom, setZoom] = useState(0.5)
  // IMP-04: ajustes visuais da imagem (só visualização; não persistem).
  const [contrast, setContrast] = useState(1)
  const [brightness, setBrightness] = useState(1)
  const [narrowViewport, setNarrowViewport] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 900px)')
    const update = () => setNarrowViewport(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const [rotations] = useState<Record<string, number>>({})
  const [draftPoints, setDraftPoints] = useState(0)
  const [helpOpen, setHelpOpen] = useState(false)
  const tour = useEditorTour()
  const [saveError, setSaveError] = useState('')
  const [saveNotice, setSaveNotice] = useState('')
  const [leavingSave, setLeavingSave] = useState(false)
  const [areaSelection, setAreaSelection] = useState<string[]>([])
  const [deleteRequest, setDeleteRequest] = useState<{ pageId: string; ids: string[] } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(review)
  useEffect(() => { setConfirmOpen(review) }, [pageId, review])
  useEffect(() => { if (tool !== 'area') setAreaSelection([]) }, [tool])
  useEffect(() => { setAreaSelection([]) }, [pageId])
  const [pageSuggestions, setPageSuggestions] = useState<LexiconSuggestion[]>([])
  const [bookSegment, setBookSegment] = useState<{ pageId: string; progress: SegmentProgress } | null>(null)
  const waitingForSegment = bookSegment?.pageId === pageId && bookSegment?.progress.status === 'running'
  const [segmentingPage, setSegmentingPage] = useState(false)
  const [pageSegmentMessage, setPageSegmentMessage] = useState('')
  const [drawKind, setDrawKind] = useState<DrawKind | null>(null)
  const [openRecords, setOpenRecords] = useState<DocumentRecord[]>([])
  const [componentKind, setComponentKind] = useState('main_text')
  const [componentKindCustom, setComponentKindCustom] = useState('')
  const [regionTypes, setRegionTypes] = useState<RegionType[]>([])
  const [pendingPolygon, setPendingPolygon] = useState<{ points: Point[]; kind: DrawKind } | null>(null)
  const [pendingParentId, setPendingParentId] = useState<string | null>(null)
  const [pickRecordName, setPickRecordName] = useState(false)
  const [recordNameDraft, setRecordNameDraft] = useState('')
  useEffect(() => {
    setPendingParentId(null)
    setPickRecordName(false)
    setRecordNameDraft('')
  }, [pendingPolygon])
  const [creationHint, setCreationHint] = useState('')
  useEffect(() => { setCreationHint('') }, [tool])
  const [visibleTypes, setVisibleTypes] = useState<Record<AnnotationType, boolean>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('htr-visible-types') ?? '{}') as Partial<Record<AnnotationType, boolean>>
      return { region: true, line: true, word: true, record: true, ...saved }
    } catch {
      return { region: true, line: true, word: true, record: true }
    }
  })
  // Na segmentação a camada da etapa aparece sozinha por padrão, mas o filtro
  // de camadas continua disponível (ex.: ver as linhas enquanto confere palavras).
  const [flowLayers, setFlowLayers] = useState<Record<AnnotationType, boolean> | null>(null)
  useEffect(() => { setFlowLayers(null) }, [segmentationStage])
  const stageLayers = useMemo<Record<AnnotationType, boolean>>(() => ({ region: segmentationStage === 'regions', record: segmentationStage === 'regions', line: segmentationStage === 'lines', word: segmentationStage === 'words' }), [segmentationStage])
  const shownTypes = rightTab === 'flow' ? (flowLayers ?? stageLayers) : visibleTypes
  const [showLinePolygons, setShowLinePolygons] = useState(() =>
    localStorage.getItem('htr-show-line-polygons') === '1')
  const applyVisibleTypes = useCallback((next: Record<AnnotationType, boolean>) => {
    setVisibleTypes(next)
    localStorage.setItem('htr-visible-types', JSON.stringify(next))
  }, [])
  const toggleVisibleType = useCallback((type: AnnotationType) => {
    setVisibleTypes(current => {
      const next = { ...current, [type]: !current[type] }
      localStorage.setItem('htr-visible-types', JSON.stringify(next))
      return next
    })
  }, [])
  const toggleLinePolygons = useCallback(() => {
    setShowLinePolygons(current => {
      const next = !current
      localStorage.setItem('htr-show-line-polygons', next ? '1' : '0')
      return next
    })
  }, [])
  const selectedAnnotation = annotations.find(annotation => annotation.id === selectedId)
  // Etapas: na Videira a leitura é confirmada palavra por palavra em Lapidar.
  useEffect(() => {
    if (review && !admin && accountLevel === 'videira' && document?.id) navigate(`/etapas/lapidar?book=${document.id}`, { replace: true })
  }, [review, admin, accountLevel, document?.id, navigate])
  useEffect(() => {
    if (pageId && document?.id && page) rememberStage({ stage: 'segmentar', pageId, documentId: document.id, label: `${document.title} · página ${page.pageNumber}` })
  }, [pageId, document?.id, document?.title, page?.pageNumber])
  useEffect(() => {
    if (rightTab !== 'flow') return
    if (selectedAnnotation && !inSegmentationStage(selectedAnnotation, segmentationStage)) setSelected(undefined)
  }, [rightTab, selectedAnnotation, segmentationStage, setSelected])
  const enterWordsDrawing = useRef(false)
  useEffect(() => {
    if (rightTab !== 'flow') return
    const drawingWord = enterWordsDrawing.current && segmentationStage === 'words'
    enterWordsDrawing.current = false
    setTool(drawingWord ? 'word-box' : 'select')
    setDrawKind(null)
  }, [rightTab, segmentationStage, setTool])

  const pages = useMemo(() => allPages.filter(item => item.documentId === page?.documentId).sort((a, b) => a.pageNumber - b.pageNumber), [allPages, page?.documentId])
  const currentIndex = pages.findIndex(item => item.id === pageId)
  const rotation = page ? (rotations[page.id] ?? page.rotation) : 0

  // "Continuação de um assento" no diálogo de criação: quando ativo, o
  // diálogo lista os assentos do livro com prévia em vez das opções de tipo.
  const [pickContinuation, setPickContinuation] = useState(false)

  const fetchAnnotations = useCallback(() => {
    if (!pageId) return
    loadAnnotations(pageId)
      .then(() => {
        if (!(pageId in savedAnnotationsRef.current)) {
          savedAnnotationsRef.current[pageId] =
            [...(useAppStore.getState().annotationsByPage[pageId] ?? emptyAnnotations)]
        }
      })
      .catch(error => setLoadError(error instanceof Error ? error.message : 'Falha ao carregar as anotações.'))
  }, [loadAnnotations, pageId])

  useEffect(() => {
    if (page) fetchAnnotations()
  }, [fetchAnnotations, page])

  // IMP-02: imagens remotas ficam na cache do navegador ao serem vistas,
  // ficando disponíveis mesmo se a fonte deixar de as servir.
  useEffect(() => {
    if (page?.byteLocation === 'remote' && page.imageUrl) {
      let cancelled = false
      void fetchRemoteIntoCache(page.id, page.sourceUrl || page.imageUrl, page.sha256).then(async cached => {
        if (!cached || cancelled) return
        const imageUrl = await resolvePageImage(page)
        if (!cancelled && imageUrl !== page.imageUrl) useAppStore.getState().addPages([{ ...page, imageUrl }])
      })
      return () => { cancelled = true }
    }
  }, [page?.id, page?.byteLocation, page?.imageUrl, page?.sha256])

  useEffect(() => {
    localStorage.setItem('htr-panel-review', rightOpen ? 'open' : 'closed')
  }, [rightOpen])

  const showClassify = panelLevel !== 'videira' && segmentationStage === 'regions' && !mission
  const startPanelResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const startX = event.clientX
    const max = Math.max(PANEL_MIN, Math.min(PANEL_MAX, window.innerWidth - IMAGE_MIN))
    let latest = rightWidth
    setResizing(true)
    const onMove = (move: PointerEvent) => {
      latest = Math.min(max, Math.max(PANEL_MIN, Math.round(rightWidth + startX - move.clientX)))
      setRightWidth(latest)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setResizing(false)
      localStorage.setItem('htr-panel-main-w', String(latest))
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }



  useEffect(() => {
    ensureRegionTypes()
      .then(setRegionTypes)
      .catch(() => {})
  }, [])

  // Tipo que um «Novo registro» desta página receberia — decide se o
  // diálogo pede o nome do referido (batismo/óbito/casamento).
  const newRecordKind = RECORD_TYPE_MAP[document?.recordType ?? ''] ?? 'other'

  const goPage = useCallback((direction: -1 | 1) => {
    const target = pages[currentIndex + direction]
    if (target) navigate(`/viewer/${target.id}${review ? '?review=lines' : ''}`)
  }, [currentIndex, navigate, pages, review])

  // ---- Salvamento de anotações ----
  // Fingerprint estável por página do último estado confirmado pelo banco.
  const savedPrints = useRef<Record<string, string>>({})
  // Último estado confirmado pelo servidor por página — base do contador
  // de alterações pendentes.
  const savedAnnotationsRef = useRef<Record<string, Annotation[]>>({})
  const savingRef = useRef(false)
  const lineDraft = useRef<(() => void) | undefined>(undefined)
  const registerLineDraft = useCallback((commit?: () => void) => { lineDraft.current = commit }, [])
  const pageIdRef = useRef(pageId)
  const [saveState, setSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle')
  // Função, registro e continuidade escolhidos e ainda não salvos, por página.
  // Vão para o acervo junto com os contornos, no mesmo «Salvar alterações».
  const [pendingLabels, setPendingLabels] = useState<Record<string, PendingLabel[]>>({})
  const pendingLabelsRef = useRef(pendingLabels)
  pendingLabelsRef.current = pendingLabels
  const updatePendingLabels = useCallback((pid: string, list: PendingLabel[]) => {
    pendingLabelsRef.current = { ...pendingLabelsRef.current, [pid]: list }
    setPendingLabels(pendingLabelsRef.current)
  }, [])
  const queuePageLabel = useCallback((entry: PendingLabel) => {
    if (pageId) updatePendingLabels(pageId, queueLabel(pendingLabelsRef.current[pageId] ?? [], entry))
  }, [pageId, updatePendingLabels])
  const discardPageLabel = useCallback((regionId: string, kind: LabelKind) => {
    if (pageId) updatePendingLabels(pageId, (pendingLabelsRef.current[pageId] ?? []).filter(item => item.regionId !== regionId || item.kind !== kind))
  }, [pageId, updatePendingLabels])
  // Sobe a cada gravação confirmada: o painel de função e registro relê o acervo.
  const [serverRevision, setServerRevision] = useState(0)
  const [structureRevision, setStructureRevision] = useState(0)
  useEffect(() => {
    if (!document?.id || rightTab==='flow') return
    let live=true
    apiDataService.listDocumentRecords(document.id)
      .then(value=>{if(live)setOpenRecords(value)})
      .catch(() => {if(live)setOpenRecords([])})
    return()=>{live=false}
  }, [document?.id, rightTab==='flow', structureRevision])
  const regionSequence=useRegionSequence(document?.id,structureRevision)
  const [continuationEdits, setContinuationEdits] = useState<ContinuationEdit[]>([])
  const continuationEditsRef = useRef<ContinuationEdit[]>([])
  const updateContinuationEdits = (edits: ContinuationEdit[]) => {
    continuationEditsRef.current = edits
    setContinuationEdits(edits)
  }
  const continuationAreas = useMemo(() => {
    return continuationEdits.reduce((areas, { area, side, target }) => {
      const opposite = side === 'previous' ? 'next' : 'previous'
      const formerId = area[side]?.regionId
      const status = side === 'previous' ? 'previousStatus' : 'nextStatus'
      const oppositeStatus = opposite === 'previous' ? 'previousStatus' : 'nextStatus'
      return areas?.map(part => {
        if (part.id === area.id) return { ...part, [side]: target && continuationTarget(target), [status]: target ? 'linked' : undefined,
          previousDeclared: side === 'previous' ? false : part.previousDeclared }
        if (part.id === target?.id) return { ...part, [opposite]: continuationTarget(area), [oppositeStatus]: 'linked' }
        if (part.id === formerId) return { ...part, [opposite]: null, [oppositeStatus]: undefined }
        return part
      })
    }, regionSequence.sequence?.areas)
  }, [regionSequence.sequence, continuationEdits])
  const openContinuation = (target: ContinuationTarget) => {
    if (target.pageId === pageId) { setSelected(target.regionId); setTool('select') }
    else navigate(`/viewer/${target.pageId}?tab=flow&annotation=${target.regionId}`)
  }
  const editContinuation = (edit: ContinuationEdit) => {
    if (savingRef.current || saveState === 'saving') return
    const edits = continuationEditsRef.current
    const last = edits.at(-1)
    const undo = last?.area.id === edit.area.id && last.side === edit.side &&
      last.area[edit.side]?.regionId === edit.target?.id
    updateContinuationEdits(undo ? edits.slice(0, -1) : [...edits, edit])
    setSaveError('')
    setSaveState('dirty')
  }
  const [pendingText, setPendingText] = useState<{lineId:string;text:string}>()
  const pendingTextRef = useRef(pendingText)
  pendingTextRef.current = pendingText
  const reportPendingText = useCallback((value?: {lineId:string;text:string}) => setPendingText(current =>
    current?.lineId === value?.lineId && current?.text === value?.text ? current : value), [])
  useEffect(() => {
    if (!page || !annotationsReady) return
    const stage = confirmOpen || rightTab === 'transcription' ? 'lines' : rightTab === 'syntax' ? 'validation' : rightTab === 'page' ? 'completion' : rightTab==='flow'&&segmentationStage==='lines'?'lines':rightTab==='flow'&&segmentationStage==='words'?'characters':'regions'
    visit({pageId:page.id,documentId:page.documentId,stage,tab:rightTab,annotationId:annotations.some(a=>a.id===selectedId)?selectedId:undefined})
  }, [page?.id,page?.documentId,annotationsReady,rightTab,segmentationStage,confirmOpen,selectedId,visit])
  useEffect(() => {
    if (!pageId || !annotationsReady) return
    const id = search.get('annotation')
    if (id && annotations.some(a=>a.id===id&&(rightTab!=='flow'||inSegmentationStage(a,segmentationStage)))) setSelected(id)
  }, [pageId,annotationsReady,segmentationStage])

  useEffect(() => {
    if (pageIdRef.current !== pageId) {
      setSaveState('idle')
      setSaveError('')
      setSaveNotice('')
    }
    pageIdRef.current = pageId
  })

  // Um só «Salvar»: primeiro os contornos, depois função, registro e continuidade.
  const persistAnnotations = async (pid: string, deletedIds?: string[], deleteMode: DeleteMode = 'contour'): Promise<boolean> => {
    if (savingRef.current) return false
    if (!await persistGeometry(pid, deletedIds, deleteMode)) return false
    if (!await flushLabels(pid)) return false
    return flushContinuations(pid)
  }

  const flushContinuations = async (pid: string): Promise<boolean> => {
    if (!continuationEditsRef.current.length) return true
    if (savingRef.current) return false
    savingRef.current = true
    setSaveState('saving')
    setSaveError('')
    let failure: string | undefined
    try {
      let sequence = await regionSequence.reload()
      if (!sequence?.available) throw new Error('Não foi possível carregar as ligações do livro.')
      for (const edit of continuationEditsRef.current) {
        const area = sequence.areas.find(part => part.id === edit.area.id)
        const { side, target } = edit
        if (!area || (target && !sequence.areas.some(part => part.id === target.id))) {
          throw new Error('Uma das áreas da continuação não está mais disponível.')
        }
        const stored = area[side]?.regionId
        const clearDeclaration = side === 'previous' && !target && area.previousDeclared
        if (stored !== target?.id || clearDeclaration) {
          if (stored !== edit.area[side]?.regionId) throw new Error('A ligação mudou no acervo. Confira as partes antes de salvar novamente.')
          const previous = side === 'previous' ? target?.id : area.previous?.regionId
          const next = side === 'next' ? target?.id : area.next?.regionId
          sequence = await saveRegionReview(area.id, {
            expected_signature: area.signature,
            previous_id: previous,
            next_id: next,
            previous_status: previous ? 'linked' : side !== 'previous' && area.previousStatus === 'pending' ? 'pending' : 'start',
            next_status: next ? 'linked' : side !== 'next' && area.nextStatus === 'pending' ? 'pending' : 'end',
          })
          const saved = sequence.areas.find(part => part.id === area.id)
          if (!saved || saved[side]?.regionId !== target?.id || (clearDeclaration && saved.previousDeclared)) {
            throw new Error('O acervo não confirmou a ligação.')
          }
          regionSequence.apply(sequence)
        }
        updateContinuationEdits(continuationEditsRef.current.slice(1))
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : 'Tente novamente.'
    } finally {
      // Uma ligação legada pode ter sido atualizada pelo servidor e mudado a versão da página.
      await refreshFromServer(pid).catch(() => undefined)
      setServerRevision(value => value + 1)
      savingRef.current = false
    }
    setSaveState(failure === undefined ? 'saved' : 'error')
    if (failure !== undefined) setSaveError(`A continuação ainda está a salvar. ${failure}`)
    return failure === undefined
  }

  // Relê a página do acervo depois de gravar função ou registro: atualiza a
  // versão usada no próximo salvamento (sem ela o servidor recusaria com
  // «A página mudou no servidor») e não marca a página como alterada.
  const refreshFromServer = async (pid: string) => {
    const fresh = await apiDataService.listAnnotations(pid)
    const current = useAppStore.getState().annotationsByPage[pid] ?? emptyAnnotations
    const untouched = wireFingerprint(current) === savedPrints.current[pid]
    savedPrints.current[pid] = wireFingerprint(fresh)
    savedAnnotationsRef.current[pid] = [...fresh]
    if (untouched) setAnnotations(pid, fresh)
    else {
      // Alguém editou contornos durante a gravação: preserva-os e traz só função e registro.
      const byId = new Map(fresh.map(row => [row.id, row]))
      setAnnotations(pid, current.map(row => {
        const server = byId.get(row.id)
        return server && (row.type === 'region' || row.type === 'record') ? { ...row, regionType: server.regionType, recordId: server.recordId,
          recordType: server.recordType, recordLabel: server.recordLabel, continuesRegionId: server.continuesRegionId } : row
      }))
    }
    setStructureRevision(value => value + 1)
  }

  const flushLabels = async (pid: string): Promise<boolean> => {
    const queue = pendingLabelsRef.current[pid] ?? []
    if (!queue.length) { setServerRevision(value => value + 1); return true }
    if (savingRef.current) return false
    const isCurrent = () => pageIdRef.current === pid
    const present = new Set((useAppStore.getState().annotationsByPage[pid] ?? emptyAnnotations).map(row => row.id))
    const ordered = queue.filter(entry => present.has(entry.regionId)).sort((a, b) => LABEL_ORDER[a.kind] - LABEL_ORDER[b.kind])
    // Registro novo: o primeiro uso cria; os outros usos da mesma escolha apontam para ele.
    const created: Record<string, string> = {}
    const kept: PendingLabel[] = [], problems: string[] = []
    let changed = false
    if (isCurrent()) { setSaveState('saving'); setSaveError(''); setSaveNotice('') }
    savingRef.current = true
    // Uma escolha por pedido: só para um servidor anterior ao pedido em lote.
    const oneByOne = async () => {
      for (const entry of ordered) {
        const token = isNewRecord(entry.value) ? entry.value : null
        try {
          const result = await setRegionLabel(entry.regionId, { kind: entry.kind, value: token ? (created[token] ?? 'new') : entry.value,
            expected: entry.expected, status: entry.status })
          changed = true
          const recordId = token && !created[token] ? result.regions.find(row => row.id === entry.regionId)?.record_id : null
          if (token && recordId) created[token] = recordId
        } catch (error) {
          const status = (error as { status?: number }).status
          problems.push(error instanceof Error ? error.message : 'Não foi possível gravar.')
          if (!status || status >= 500) kept.push(token && created[token] ? { ...entry, value: created[token] } : entry)
        }
      }
    }
    try {
      try {
        // Todas as escolhas da página num pedido só (antes: um pedido de 7-8 s por escolha).
        // O servidor cria cada registro novo `new:<marca>` uma vez e liga a ele todas as escolhas com a mesma marca.
        const { results } = await setRegionLabels(pid, ordered.map(entry => ({ region_id: entry.regionId, kind: entry.kind,
          value: entry.value, expected: entry.expected, status: entry.status })))
        ordered.forEach((entry, index) => {
          const result = results[index]
          if (result?.ok) { changed = true; return }
          problems.push(result?.detail || 'Não foi possível gravar.')
          // Falha do servidor: a escolha fica para a próxima tentativa.
          // Recusa (valor mudou, escolha inválida): a escolha sai e o painel mostra o acervo.
          if (!result || result.status >= 500) kept.push(entry)
        })
      } catch (error) {
        const status = (error as { status?: number }).status
        if (status === 404 || status === 405) await oneByOne()
        else {
          // O pedido inteiro falhou (rede, sessão, página ocupada): nenhuma escolha se perde.
          problems.push(error instanceof Error ? error.message : 'Não foi possível gravar.')
          kept.push(...ordered)
        }
      }
    } finally {
      savingRef.current = false
    }
    updatePendingLabels(pid, kept)
    if (changed) {
      try { await refreshFromServer(pid) } catch { /* A próxima leitura da página traz o acervo. */ }
    }
    setServerRevision(value => value + 1)
    if (isCurrent()) {
      if (problems.length) {
        setSaveState('error')
        setSaveError(`Os contornos foram salvos, mas algumas escolhas de função ou registro não: ${[...new Set(problems)].join(' ')}`)
      } else {
        const current = useAppStore.getState().annotationsByPage[pid] ?? emptyAnnotations
        setSaveState(wireFingerprint(current) === savedPrints.current[pid] && !kept.length ? 'saved' : 'dirty')
      }
    }
    invalidateContributions()
    return !problems.length
  }

  // Lê a versão atual da store e aguarda a confirmação da API.
  const persistGeometry = async (pid: string, deletedIds?: string[], deleteMode: DeleteMode = 'contour'): Promise<boolean> => {
    if (!pid) return false
    if(rightTab==='flow'&&!savingRef.current)canvasRef.current?.commitEdits()
    const state = useAppStore.getState()
    if (!state.loadedAnnotationPages[pid] || waitingForSegment) return false
    const before = state.annotationsByPage[pid] ?? emptyAnnotations
    const structure = (rows:Annotation[]) => stableStringify(rows.filter(a=>a.type==='region'||a.type==='record').map(a=>({id:a.id,type:a.type,parentId:a.parentId,recordId:a.recordId,recordType:a.recordType,recordLabel:a.recordLabel,regionType:a.regionType,continuesRegionId:a.continuesRegionId,readingOrder:a.readingOrder})).sort((a,b)=>a.id.localeCompare(b.id)))
    const previousStructure = structure(savedAnnotationsRef.current[pid]??[])
    const beforeJson = wireFingerprint(before)
    // Na correção de linhas (confirmOpen) a aba lateral pode estar em «Marcar»,
    // mas o que se grava é TEXTO: enviar o estágio da segmentação faria o
    // servidor gravar só a geometria e descartar a correção.
    const geometryStage = rightTab==='flow' && !confirmOpen ? segmentationStage : undefined
    const stagedDeletion = !deletedIds && rightTab==='flow'
      ? (savedAnnotationsRef.current[pid]??[]).filter(a=>!before.some(current=>current.id===a.id)).map(a=>a.id)
      : []
    if(stagedDeletion.length)deletedIds=stagedDeletion
    // Confirmed deletions stay visible until the server accepts the change.
    // A failed request leaves both the annotations and undo history untouched.
    let sent = deletedIds ? removeAnnotations(before, deletedIds, deleteMode) : before
    let sentJson = wireFingerprint(sent)
    if (!deletedIds && savedPrints.current[pid] === sentJson) return true
    if (savingRef.current) return false
    const isCurrent = () => pageIdRef.current === pid
    if (isCurrent()) { setSaveState('saving'); setSaveError(''); setSaveNotice('') }
    savingRef.current = true
    try {
      let savedRows: Annotation[]
      try {
        savedRows = savedPrints.current[pid] === sentJson ? sent : await apiDataService.saveAnnotations(pid, sent, geometryStage)
      } catch (error) {
        const baseline = savedAnnotationsRef.current[pid]
        if ((!deletedIds && !geometryStage) || (error as { status?: number })?.status !== 412 || !baseline) throw error
        const remote = await apiDataService.listAnnotations(pid, rows => {
          if (deletedIds) {
            const merged = reconcileDeletion(baseline, before, rows, deletedIds,
              annotation => stableStringify(annotationWire(annotation)))
            sent = removeAnnotations(merged, deletedIds, deleteMode)
          } else {
            sent = reconcileGeometry(baseline, before, rows)
          }
        })
        sentJson = wireFingerprint(sent)
        savedRows = sentJson === wireFingerprint(remote) ? remote : await apiDataService.saveAnnotations(pid, sent, geometryStage)
      }
      // O fingerprint é o estado CONFIRMADO pelo servidor — não o enviado.
      // O PUT pode devolver campos que o front não tinha (original_polygon,
      // display_label, status recalculado); usar sentJson aqui deixaria a
      // página presa em "Alterações pendentes" após cada save.
      savedPrints.current[pid] = wireFingerprint(savedRows)
      savedAnnotationsRef.current[pid] = savedRows
      // A exclusão confirmada sempre sai da tela, mesmo se uma edição de
      // outro item chegou durante o PUT. Essas novas edições são preservadas.
      const current = useAppStore.getState().annotationsByPage[pid]
      if (current && deletedIds) {
        const applied = applyDeletionResult(removeAnnotations(before, deletedIds, deleteMode), removeAnnotations(current, deletedIds, deleteMode), savedRows,
          annotation => stableStringify(annotationWire(annotation)))
        if(stagedDeletion.length)setAnnotations(pid,applied)
        else mutateAnnotations(pid, () => applied)
      } else if (current && wireFingerprint(current) === beforeJson) {
        setAnnotations(pid, savedRows)
      }
      // Espelha o backend: página fica «Revisada» quando todas as linhas
      // estão verificadas — o assistente do Fluxo usa esse estado como fim.
      const savedLines = savedRows.filter(row => row.type === 'line')
      if (savedLines.length) {
        const reviewed = savedLines.every(row => row.status === 'verified') ? 'reviewed' : 'annotated'
        const pageRow = useAppStore.getState().pages.find(item => item.id === pid)
        if (pageRow && pageRow.status !== reviewed) {
          useAppStore.getState().addPages([{ ...pageRow, status: reviewed }])
        }
      }
      const rawDraft = pendingTextRef.current
      const rawDraftSaved = !rawDraft || savedRows.some(a=>a.id===rawDraft.lineId && (a.correctedText??a.predictedText??'')===rawDraft.text)
      const clean = rawDraftSaved && wireFingerprint(useAppStore.getState().annotationsByPage[pid] ?? []) === savedPrints.current[pid]
      if (clean && progressUser) {
        try { await removePageDraft(progressUser,pid) } catch { /* The confirmed server copy remains authoritative. */ }
      }
      if (isCurrent()) {
        setSaveState(clean ? 'saved' : 'dirty')
        // O servidor pode ter normalizado o payload (sanitize remove
        // órfãos/geometria vazia, FKs reparam parent_id…). Se a resposta
        // divergir do enviado, avisa em vez de fingir byte-a-byte.
        if (wireFingerprint(savedRows) !== sentJson) {
          setSaveNotice('Guardado — o servidor ajustou alguns elementos.')
          window.setTimeout(() => setSaveNotice(''), 6000)
        }
      }
      invalidateContributions()
      if(previousStructure!==structure(savedRows))setStructureRevision(value=>value+1)
      return clean || Boolean(deletedIds && !savedRows.some(row => deletedIds.includes(row.id)))
    } catch (error) {
      if (isCurrent()) {
        setSaveState('error')
        const detail = error instanceof Error ? error.message : ''
        setSaveError(`Não foi possível confirmar o salvamento. Tente novamente. ${detail}`)
      }
      return false
    } finally {
      savingRef.current = false
    }
  }

  const savePage = async (thenNext = false) => {
    if (!pageId) return
    if (!annotationsReady) {
      setSaveError('Aguarde as anotações carregarem antes de guardar.')
      return
    }
    const ok = await persistAnnotations(pageId)
    if (thenNext && ok) goPage(1)
  }

  // Edições ficam no rascunho; Confirmar envia o lote de contornos de uma vez.
  useEffect(() => {
    if (!pageId || !annotationsReady || waitingForSegment) return
    const json = wireFingerprint(annotations)
    if (!(pageId in savedPrints.current)) {
      savedPrints.current[pageId] = json
      return
    }
    if (json !== savedPrints.current[pageId] && !savingRef.current) {
      setSaveState(previous => previous === 'error' ? previous : 'dirty')
    }
  }, [annotations, annotationsReady, waitingForSegment, pageId])

  const hasUnsavedChanges = useCallback(() => {
    if (savingRef.current || lineDraft.current) return true
    if (continuationEditsRef.current.length) return true
    if (pageId && pendingLabelsRef.current[pageId]?.length) return true
    if (!pageId || !(pageId in savedPrints.current)) return false
    const current = useAppStore.getState().annotationsByPage[pageId] ?? emptyAnnotations
    return savedPrints.current[pageId] !== wireFingerprint(current)
  }, [pageId])

  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (hasUnsavedChanges()) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [hasUnsavedChanges])

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname !== nextLocation.pathname && hasUnsavedChanges())

  const recovery = usePageRecovery({
    userId:progressUser,page,annotations,ready:annotationsReady,
    pendingText,
    baseline:()=>pageId ? savedPrints.current[pageId] : undefined,
    fingerprint:wireFingerprint,
    rebase:(draft, current)=>{
      const rows = JSON.parse(draft.baseFingerprint) as ReturnType<typeof annotationWire>[]
      const fingerprints = new Map<Annotation, string>()
      const baseline = rows.map(row => {
        const annotation = toAnnotation({ ...row, page_id: draft.pageId })
        fingerprints.set(annotation, stableStringify(row))
        return annotation
      })
      return reconcileDeletion(baseline, draft.annotations, current, [],
        row => fingerprints.get(row) ?? stableStringify(annotationWire(row)))
    },
    onRestore:draft=>{
      setAnnotations(draft.pageId,draft.annotations)
      setConfirmOpen(false); setPendingText(undefined); setSaveState('dirty')
      setSaveNotice(rightTab==='flow'?'Rascunho restaurado. Clique em Confirmar para salvar as alterações.':'Rascunho restaurado localmente. Confira e clique em Salvar para enviar ao servidor.')
    },
  })

  const saveAndLeave = async () => {
    if (!pageId || leavingSave || savingRef.current) return
    setLeavingSave(true)
    lineDraft.current?.()
    const ok = await persistAnnotations(pageId)
    setLeavingSave(false)
    if (ok && blocker.state === 'blocked') blocker.proceed()
  }

  // Sugestões do léxico para a tela de confirmação (carrega ao abrir).
  useEffect(() => {
    if (!confirmOpen || !pageId) return
    apiDataService.listPageSuggestions(pageId)
      .then(setPageSuggestions)
      .catch(() => setPageSuggestions([]))
  }, [confirmOpen, pageId])

  // Na imagem, a função escolhida aparece antes de salvar (só para exibir).
  const shownAnnotations = useMemo(() => {
    const chosen = new Map((pageId ? pendingLabels[pageId] ?? [] : []).filter(entry => entry.kind === 'classification')
      .map(entry => [entry.regionId, entry.value]))
    return chosen.size ? annotations.map(row => chosen.has(row.id) ? { ...row, regionType: chosen.get(row.id) ?? undefined } : row) : annotations
  }, [annotations, pageId, pendingLabels])

  const canvasAnnotations = useMemo(() => rightTab === 'flow'
    ? shownAnnotations.filter(row => inPanelStage(row, segmentationStage, panelLevel))
    : shownAnnotations, [rightTab, shownAnnotations, segmentationStage, panelLevel])
  const itemNumbers = useMemo(() => {
    const missionRegionId = mission?.region_id
    const missionLineIds = new Set(missionRegionId
      ? shownAnnotations.filter(row => row.type === 'line' && row.parentId === missionRegionId).map(row => row.id)
      : [])
    const scoped = missionRegionId ? canvasAnnotations.filter(row => {
      if (segmentationStage === 'regions') return row.id === missionRegionId
      if (segmentationStage === 'lines') return row.parentId === missionRegionId
      return Boolean(row.parentId && missionLineIds.has(row.parentId))
    }) : canvasAnnotations
    const ordered = scoped
      .map(row => ({ id: row.id, bounds: polygonBounds(row.polygon) }))
      .sort((a, b) => a.bounds.y - b.bounds.y
        || a.bounds.x - b.bounds.x
        || b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height
        || a.id.localeCompare(b.id))
    return Object.fromEntries(ordered.map((row, index) => [row.id, index + 1]))
  }, [canvasAnnotations, mission?.region_id, segmentationStage, shownAnnotations])

  // Áreas inteiras de registro paroquial desta página e o registro de cada uma
  // (inclusive escolhas ainda não salvas), para nomear as opções do painel.
  const recordFrames = useMemo(() => {
    const pending = pageId ? pendingLabels[pageId] ?? [] : []
    return shownAnnotations.filter(row => row.type === 'record' || (row.type === 'region' && row.regionType === 'record')).map(row => {
      const chosen = pending.find(entry => entry.regionId === row.id && entry.kind === 'association')
      return { area: row, recordId: chosen ? chosen.value : row.recordId ?? null }
    })
  }, [shownAnnotations, pageId, pendingLabels])
  const recordAreaNumbers = useMemo(() => {
    const numbers: Record<string, number> = {}
    for (const frame of recordFrames) {
      const number = itemNumbers[frame.area.id]
      if (frame.recordId && number && !(frame.recordId in numbers)) numbers[frame.recordId] = number
    }
    return numbers
  }, [recordFrames, itemNumbers])
  // Área de registro que contém a sub-área selecionada: só uma sugestão no
  // painel; quem decide o registro é sempre a escolha explícita.
  const containerRecord = useMemo(() => {
    const target = shownAnnotations.find(row => row.id === selectedId)
    if (!target || target.type !== 'region' || target.regionType === 'record' || target.polygon.length < 3) return undefined
    const center = polygonCentroid(target.polygon)
    const around = recordFrames.filter(frame => frame.recordId && frame.area.id !== target.id && frame.area.polygon.length >= 3
      && pointInPolygon(center, frame.area.polygon))
      .sort((a, b) => polygonArea(a.area.polygon) - polygonArea(b.area.polygon))[0]
    return around?.recordId ? { id: around.recordId, number: itemNumbers[around.area.id] } : undefined
  }, [shownAnnotations, selectedId, recordFrames, itemNumbers])

  // Áreas da página para o quadro de sub-áreas do registro paroquial: o número
  // da imagem e se o centro fica dentro da área selecionada (só sugestão).
  const pageAreas = useMemo(() => {
    const frame = shownAnnotations.find(row => row.id === selectedId)
    const polygon = frame && frame.polygon.length >= 3 ? frame.polygon : null
    return shownAnnotations.filter(row => row.type === 'region' && !(row.regionType ?? '').startsWith('pericia') && row.polygon.length >= 3)
      .map(row => ({ id: row.id, number: itemNumbers[row.id], inside: Boolean(polygon && row.id !== selectedId && pointInPolygon(polygonCentroid(row.polygon), polygon)) }))
  }, [shownAnnotations, selectedId, itemNumbers])

  // Quantas anotações diferem do último estado confirmado pelo servidor:
  // adicionadas, removidas ou com campos persistidos alterados.
  const pendingCount = useMemo(() => {
    if (!pageId) return 0
    const baseline = savedAnnotationsRef.current[pageId]
    if (!baseline) return annotations.length
    const wireOf = (list: Annotation[]) => new Map(
      list.map(annotation => [annotation.id, stableStringify(annotationWire(annotation))]))
    const baseMap = wireOf(baseline)
    const curMap = wireOf(annotations)
    let count = 0
    for (const [id, wire] of curMap) {
      const before = baseMap.get(id)
      if (before === undefined || before !== wire) count += 1
    }
    for (const id of baseMap.keys()) if (!curMap.has(id)) count += 1
    return count + (pendingLabels[pageId]?.length ?? 0) + continuationEdits.length
  }, [annotations, pageId, saveState, pendingLabels, continuationEdits.length])

  // Andamento da segmentação desta página. De perto (3 s) só enquanto ela
  // roda ou logo depois de pedida aqui; parada, confere a cada 30 s se alguém
  // (ou o PC da fila) a segmentou. Aba escondida não consulta.
  const segmentPoll = useRef<{ now: (delay?: number) => void; fastUntil: number }>({ now: () => undefined, fastUntil: 0 })
  useEffect(() => {
    if (!pageId) return
    let cancelled = false
    let loadedVersion: string | null = null
    const poller = pollWhileVisible(async () => {
      let running = false
      try {
        const progress = await (admin ? apiDataService.getSegmentStatus(pageId) : apiDataService.getReviewSegmentStatus(pageId))
        if (cancelled) return 0
        running = progress.status === 'running'
        const version = progress.updated_at
        if (progress.status === 'done' && version && version !== loadedVersion && !hasUnsavedChanges()) {
          await loadAnnotations(pageId, { force: true })
          if (cancelled) return 0
          const fresh = useAppStore.getState().annotationsByPage[pageId] ?? emptyAnnotations
          savedPrints.current[pageId] = wireFingerprint(fresh)
          savedAnnotationsRef.current[pageId] = [...fresh]
          loadedVersion = version
        }
        setBookSegment({ pageId, progress })
      } catch {
        // Uma falha temporária de rede não interrompe o trabalho no servidor.
      }
      return running || Date.now() < segmentPoll.current.fastUntil ? 3000 : 30000
    })
    segmentPoll.current.now = poller.now
    return () => { cancelled = true; poller.stop(); segmentPoll.current.now = () => undefined }
  }, [admin, hasUnsavedChanges, loadAnnotations, pageId])

  // IMP-03: a página só existe na cache do navegador — os bytes sobem uma
  // única vez, no pedido de segmentação, e o servidor descarta-os a seguir.
  const segmentCurrentPage = async () => {
    if (!pageId || !page || segmentingPage) return
    setSegmentingPage(true)
    setPageSegmentMessage('')
    // Acompanha de perto a partir de agora, mesmo antes de o servidor marcar «em andamento».
    segmentPoll.current.fastUntil = Date.now() + 20000
    segmentPoll.current.now(1000)
    try {
      if (pageNeedsBrowserBytes(page)) {
        const blob = await getCachedBlob(pageId)
        if (!blob) throw new Error('A imagem não está na cache do navegador.')
        await apiDataService.segmentPage(pageId, blob)
      } else {
        const result = await apiDataService.segmentPage(pageId)
        if (result.queued) {
          // Na Vercel quem segmenta é o PC com a IA: o progresso aparece pela fila.
          setPageSegmentMessage(result.already_queued ? 'Esta página já está na fila.' : 'Página na fila. O seu PC vai segmentá-la assim que estiver ligado.')
          return
        }
      }
      await loadAnnotations(pageId, { force: true })
      setPageSegmentMessage('Segmentação concluída.')
    } catch (error) {
      setPageSegmentMessage(error instanceof Error ? error.message : 'Falha ao segmentar a página.')
    } finally {
      setSegmentingPage(false)
    }
  }

  const advanceBookReview = async () => {
    const nextPage = pages[currentIndex + 1]
    lineDraft.current?.()
    lineDraft.current = undefined
    if (pageId && nextPage && await persistAnnotations(pageId)) {
      navigate(`/viewer/${nextPage.id}?review=lines`)
    }
  }

  const requestDeletion = useCallback((ids: string[]) => {
    if (!pageId || !annotationsReady || waitingForSegment || savingRef.current || deleteRequest) return
    const current = useAppStore.getState().annotationsByPage[pageId] ?? []
    const existing = [...new Set(ids)].filter(id => current.some(item => item.id === id))
    if (!existing.length) return
    setDeleteError('')
    setDeleteRequest({ pageId, ids: existing })
  }, [pageId, annotationsReady, waitingForSegment, deleteRequest])

  const deleteAndAdvance = useCallback((id: string) => {
    requestDeletion([id])
  }, [requestDeletion])

  const deleteAreaSelection = useCallback(() => {
    requestDeletion(areaSelection)
  }, [areaSelection, requestDeletion])

  // Quantas linhas e palavras estão dentro dos contornos pedidos (para as duas opções de exclusão).
  const deleteContent = useMemo(() => {
    if (!deleteRequest) return { containers: 0, lines: 0, words: 0 }
    const list = useAppStore.getState().annotationsByPage[deleteRequest.pageId] ?? []
    const inside = new Set(deleteRequest.ids.filter(id => list.some(item => item.id === id && (item.type === 'region' || item.type === 'record'))))
    const containers = inside.size
    let grew = true
    while (grew) {
      grew = false
      for (const item of list) if (item.parentId && inside.has(item.parentId) && !inside.has(item.id)) { inside.add(item.id); grew = true }
    }
    const found = list.filter(item => inside.has(item.id))
    return { containers, lines: found.filter(item => item.type === 'line').length, words: found.filter(item => item.type === 'word').length }
  }, [deleteRequest])

  const confirmDeletion = async (mode: DeleteMode = 'contour') => {
    if (!deleteRequest || deleting || savingRef.current || deleteRequest.pageId !== pageId) return
    const { pageId: pid, ids } = deleteRequest
    setDeleting(true)
    setDeleteError('')
    try {
      lineDraft.current?.()
      lineDraft.current = undefined
      const queue = buildReviewQueue(useAppStore.getState().annotationsByPage[pid] ?? [])
      const pos = queue.findIndex(item => item.annotation.id === ids[0])
      const ordered = [...queue.slice(pos + 1), ...queue.slice(0, Math.max(pos, 0))]
      if(rightTab==='flow'){
        canvasRef.current?.commitEdits()
        useAppStore.getState().deleteAnnotations(pid,ids,mode)
      }else{
        const committed = await persistAnnotations(pid, ids, mode)
        const saved = savedAnnotationsRef.current[pid]
        if (!committed || !saved || ids.some(id => saved.some(item => item.id === id))) {
          setDeleteError('Não foi possível confirmar a exclusão. Seu rascunho foi preservado. Confira os detalhes do erro de salvamento.')
          return
        }
      }
      if (pageIdRef.current === pid) {
        const remaining = new Set((useAppStore.getState().annotationsByPage[pid] ?? []).map(item => item.id))
        const survivors = ordered.map(item => item.annotation).filter(item => remaining.has(item.id))
        setSelected((survivors.find(item => item.status !== 'verified') ?? survivors[0])?.id)
        setAreaSelection([])
      }
      setDeleteRequest(null)
      setSaveNotice(rightTab==='flow'?'Exclusão no rascunho. Clique em Confirmar para salvar.':ids.length === 1 ? 'Marcação excluída e salva.' : 'Marcações excluídas e salvas.')
      window.setTimeout(() => setSaveNotice(''), 6000)
    } catch {
      setDeleteError('Não foi possível confirmar a exclusão. Seu rascunho foi preservado. Tente novamente.')
    } finally {
      setDeleting(false)
    }
  }

  const deleteCurrentSelection = useCallback(() => {
    if (!annotationsReady || waitingForSegment || savingRef.current) return
    // Rectangular selection is independent from the single clicked annotation.
    // Never fall back to an older clicked annotation while using the area tool.
    if (tool === 'area') {
      if (areaSelection.length) deleteAreaSelection()
    } else if (selectedAnnotation) deleteAndAdvance(selectedAnnotation.id)
  }, [annotationsReady, waitingForSegment, tool, areaSelection.length, deleteAreaSelection, selectedAnnotation, deleteAndAdvance])

  // Contêineres físicos: áreas e molduras legadas de tipo record.
  // A unidade documental é identificada por recordId e não equivale à moldura.
  const containersOf = (types: Annotation['type'][]) =>
    annotations.filter(annotation => types.includes(annotation.type))

  const innermostContainer = (polygon: Point[] | undefined, types: Annotation['type'][]) => {
    if (!polygon?.length) return undefined
    const candidates = containersOf(types).map(annotation => ({
      annotation, overlap: polygonOverlap(polygon, annotation.polygon),
    })).filter(candidate => candidate.overlap > polygonArea(polygon) / 2)
    candidates.sort((a, b) => Number(a.annotation.type === 'record') - Number(b.annotation.type === 'record')
      || b.overlap - a.overlap || polygonArea(a.annotation.polygon) - polygonArea(b.annotation.polygon))
    return candidates[0]?.annotation
  }

  const parentForType = (type: Annotation['type'], polygon?: Point[]) => {
    if (type === 'record') return undefined
    if (type === 'region') {
      // Áreas de topo não pendem de ninguém; sub-áreas recebem o pai
      // explicitamente no diálogo de criação.
      return undefined
    }
    const desiredParent = type === 'line' ? 'region' : 'line'
    if (type === 'line') {
      const container = innermostContainer(polygon, ['region', 'record'])
      if (container) return container.id
    }
    const container = innermostContainer(polygon, [desiredParent])
    if (container) return container.id
    if (selectedAnnotation?.type === desiredParent) return selectedAnnotation.id
    if (selectedAnnotation?.type === 'word' && type === 'word') {
      const parent = annotations.find(annotation => annotation.id === selectedAnnotation.parentId)
      if (parent?.type === 'line') return parent.id
    }
    const candidates = annotations.filter(annotation => annotation.type === desiredParent)
    if (!candidates.length) return undefined
    // Palavra: sem linha contendo o desenho, usa a linha mais próxima do
    // cursor — nunca a "primeira da página", que esconderia o erro.
    if (type === 'word' && polygon?.length) {
      const center = polygonCentroid(polygon)
      let best = candidates[0]
      let bestDistance = Infinity
      for (const candidate of candidates) {
        const candidateCenter = polygonCentroid(candidate.polygon)
        const distance = Math.hypot(candidateCenter.x - center.x, candidateCenter.y - center.y)
        if (distance < bestDistance) { bestDistance = distance; best = candidate }
      }
      return best.id
    }
    return undefined
  }

  const createAnnotation = (polygon: Point[], type: Annotation['type'], forcedParentId?: string, baselineOverride?: Point[], extra?: Partial<Annotation>) => {
    if (!pageId || !annotationsReady) return
    const parentId = forcedParentId ?? parentForType(type, polygon)
    // Palavra sem linha pai seria descartada no save (sanitize) — avisa
    // em vez de criar um elemento fantasma que some depois.
    if (type === 'word' && !parentId) {
      setCreationHint(rightTab==='flow'?'Não há linha nesta página. Volte à etapa Linhas e use Adicionar linha.':'Não há linha nesta página — crie uma linha primeiro (Acrescentar novo → Nova linha).')
      return
    }
    setCreationHint('')
    const sameType = annotations.filter(annotation =>
      annotation.type === type && annotation.parentId === parentId)
    const baseline = baselineOverride ?? (type === 'line'
      ? [...polygon].sort((a, b) => b.y - a.y).slice(0, 2).sort((a, b) => a.x - b.x)
      : undefined)
    const recordTypeMap = RECORD_TYPE_MAP
    const annotation: Annotation = {
      id: crypto.randomUUID(),
      pageId,
      parentId,
      type,
      polygon,
      baseline,
      readingOrder: sameType.length + 1,
      predictedText: type === 'line' || type === 'word' ? '' : undefined,
      correctedText: type === 'line' || type === 'word' ? '' : undefined,
      confidence: undefined,
      status: 'pending',
      regionType: undefined,
      recordId: forcedParentId ? (() => {
        const parent = annotations.find(item => item.id === forcedParentId)
        return parent?.recordId ?? (parent?.type === 'record' ? parent.id : undefined)
      })() : undefined,
      recordType: type === 'record' ? (recordTypeMap[document?.recordType ?? ''] ?? 'other') : undefined,
      ...extra,
    }
    if (type === 'word' && annotation.parentId) {
      // Insere a palavra na posição horizontal dentro da linha e renumera os irmãos
      // (words.seq é único por linha no banco). Lê o estado fresco da store —
      // criações em sequência rápida antes do re-render gerariam seq duplicado.
      const fresh = useAppStore.getState().annotationsByPage[pageId] ?? annotations
      const siblings = fresh
        .filter(item => item.type === 'word' && item.parentId === annotation.parentId)
        .sort((a, b) => a.readingOrder - b.readingOrder)
      const centerX = polygonCentroid(polygon).x
      let insertAt = siblings.length
      for (let index = 0; index < siblings.length; index += 1) {
        if (polygonCentroid(siblings[index].polygon).x > centerX) { insertAt = index; break }
      }
      const order = [...siblings.slice(0, insertAt), annotation, ...siblings.slice(insertAt)]
      const seqById = new Map(order.map((item, index) => [item.id, index + 1]))
      annotation.readingOrder = insertAt + 1
      mutateAnnotations(pageId, list => [
        ...list.map(item => seqById.has(item.id) ? { ...item, readingOrder: seqById.get(item.id)! } : item),
        annotation,
      ])
    } else if (type === 'region' || type === 'record') {
      // Linhas soltas (de um contorno excluído ou da reserva técnica) cujo
      // centro cai dentro do novo contorno passam a pertencer a ele.
      mutateAnnotations(pageId, list => {
        const containers = new Set(list.filter(item => item.type === 'region' || item.type === 'record').map(item => item.id))
        return [...list.map(item => item.type === 'line' && (!item.parentId || !containers.has(item.parentId))
          && polygonOverlap(item.polygon, polygon) > polygonArea(item.polygon) / 2 ? { ...item, parentId: annotation.id } : item), annotation]
      })
    } else {
      addAnnotation(pageId, annotation)
    }
    setSelected(annotation.id)
    // Permanece no modo de desenho para marcar várias áreas seguidas;
    // a edição de vértices fica a um clique/toque de distância (E ou duplo clique).
    if (type === 'region' || type === 'record') setTool('polygon')
    else if (type === 'word') setTool(tool === 'word-box' ? 'word-box' : 'word')
    else if (type !== 'line') setTool('vertices')
  }

  // «Novo registro» genealógico: grava primeiro a anotação, depois o nome
  // do referido em record_persons — é ele que vira o título
  // («Batismo de José») em todos os seletores de vínculo.
  const confirmNewRecord = async () => {
    if (!pendingPolygon) return
    const name = recordNameDraft.trim()
    const field = RECORD_NAME_FIELDS[newRecordKind]
    const recordId = crypto.randomUUID()
    createAnnotation(pendingPolygon.points, 'record', undefined, undefined, { id: recordId })
    setPendingPolygon(null)
    setPickRecordName(false)
    setRecordNameDraft('')
    if (!name || !field) { void savePage(); return }
    await savePage()
    try {
      await apiDataService.saveRecordContent(recordId, { [field]: name })
      setSaveNotice('Registro criado — o nome já identifica o assento nos seletores.')
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'O registro foi criado, mas o nome não pôde ser guardado.')
    }
  }

  const startSegmentationAdd = useCallback(() => {
    if (!annotationsReady) return
    setDrawKind(segmentationStage === 'lines' ? null : 'region')
    setTool(segmentationStage === 'lines' ? 'line' : 'polygon')
  }, [annotationsReady, segmentationStage, setTool])

  const startWordBox = useCallback(() => {
    if (!annotationsReady || (rightTab === 'flow' && segmentationStage === 'regions')) return
    setAreaSelection([])
    setDrawKind(null)
    if (rightTab === 'flow' && segmentationStage === 'lines') {
      enterWordsDrawing.current = true
      setSegmentationStage('words')
    } else {
      if (rightTab === 'flow') setFlowLayers(current => ({ ...(current ?? stageLayers), word: true }))
      else applyVisibleTypes({ ...visibleTypes, word: true })
      setTool('word-box')
    }
  }, [annotationsReady, rightTab, segmentationStage, stageLayers, applyVisibleTypes, visibleTypes, setTool])

  const handleCanvasCreate = (polygon: Point[]) => {
    if (!annotationsReady) return
    if (tool === 'word-box') {
      createAnnotation(polygon, 'word')
      return
    }
    if(rightTab==='flow'){
      const type=segmentationStage==='regions'?'region':segmentationStage==='lines'?'line':'word'
      // Mapping a region does not classify it or create a sub-region hierarchy.
      createAnnotation(polygon,type,undefined,undefined,{recordId:undefined})
      setTool('select');setDrawKind(null)
      return
    }
    // Ferramenta "palavra": polígono fechado vira word direto, sem diálogo —
    // o pai é a linha que contém o centro do desenho.
    if (tool === 'word') {
      createAnnotation(polygon, 'word')
      return
    }
    setPendingPolygon({ points: polygon, kind: drawKind ?? 'region' })
  }

  // Ferramenta "linha": dois cliques definem a baseline; o polígono é gerado
  // automaticamente como uma faixa em volta dela (altura = mediana das linhas
  // existentes na página, ~44px de fallback).
  const handleCreateLine = (start: Point, end: Point) => {
    if (!pageId || !annotationsReady) return
    const [a, b] = start.x <= end.x ? [start, end] : [end, start]
    const heights = annotations
      .filter(item => item.type === 'line')
      .map(item => polygonBounds(item.polygon).height)
      .filter(height => height > 4)
      .sort((x, y) => x - y)
    const height = heights.length ? heights[Math.floor(heights.length / 2)] : 44
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
    const nx = -(b.y - a.y) / length
    const ny = (b.x - a.x) / length
    const top = -0.78 * height
    const bottom = 0.22 * height
    const at = (point: Point, offset: number): Point => ({
      x: Math.round(point.x + nx * offset),
      y: Math.round(point.y + ny * offset),
    })
    const polygon = [at(a, top), at(b, top), at(b, bottom), at(a, bottom)]
    const baseline = [
      { x: Math.round(a.x), y: Math.round(a.y) },
      { x: Math.round(b.x), y: Math.round(b.y) },
    ]
    createAnnotation(polygon, 'line', undefined, baseline)
  }

  // Seleção e edição preservam o enquadramento. O zoom ao contorno é uma ação separada.
  const editContour = useCallback((id: string) => {
    setSelected(id)
    setTool('vertices')
  }, [setSelected, setTool])

  const focusSelectedContour = useCallback(() => {
    if (selectedAnnotation?.polygon.length) canvasRef.current?.focusPolygon(selectedAnnotation.polygon)
  }, [selectedAnnotation])

  const moveSelection = useCallback((x: number, y: number) => {
    if (!pageId || !selectedAnnotation) return
    updateAnnotation(pageId, selectedAnnotation.id, {
      polygon: translatePolygon(selectedAnnotation.polygon, x, y),
      baseline: selectedAnnotation.baseline ? translatePolygon(selectedAnnotation.baseline, x, y) : undefined,
    })
  }, [pageId, selectedAnnotation, updateAnnotation])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (readingPage) return
      if (confirmOpen || deleteRequest || savingRef.current || isTypingTarget(event.target)) return
      const key = event.key.toLowerCase()
      if ((event.ctrlKey || event.metaKey) && key === 's') { event.preventDefault(); void savePage(); return }
      if (event.key === '?') { setHelpOpen(true); return }
      if ((event.ctrlKey || event.metaKey) && key === 'z') {
        event.preventDefault()
        if (pageId) {
          if (event.shiftKey) redo(pageId)
          else undo(pageId)
        }
        return
      }
      if (key === 'a') { setRightOpen(!narrowViewport); setTool('area') }
      if (key === 'v') setTool('select')
      else if (key === 'h') setTool('pan')
      else if (key === 'p') { if(rightTab==='flow')startSegmentationAdd();else{setDrawKind('region');setTool('polygon')} }
      else if (key === 'l' && (rightTab !== 'flow'||segmentationStage==='lines')) {setDrawKind(null);setTool('line')}
      else if (key === 'w' && rightTab !== 'flow') setTool('word')
      else if (key === 'r') startWordBox()
      else if (key === 'e' && selectedId) editContour(selectedId)
      else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        deleteCurrentSelection()
      } else if (event.key === '+' || event.key === '=') canvasRef.current?.zoomBy(1.18)
      else if (event.key === '-') canvasRef.current?.zoomBy(0.85)
      else if (event.key === '0') canvasRef.current?.fit('page')
      else if (event.key === 'Enter' && draftPoints >= 3) { event.preventDefault(); event.stopPropagation(); canvasRef.current?.finishPolygon() }
      else if (event.key === 'Escape') { canvasRef.current?.cancelPolygon(); if(tool==='area')setTool('select') }
      else if (event.key.startsWith('Arrow') && rightTab!=='flow') {
        event.preventDefault()
        if (selectedAnnotation) {
          const amount = event.shiftKey ? 10 : 1
          if (event.key === 'ArrowLeft') moveSelection(-amount, 0)
          if (event.key === 'ArrowRight') moveSelection(amount, 0)
          if (event.key === 'ArrowUp') moveSelection(0, -amount)
          if (event.key === 'ArrowDown') moveSelection(0, amount)
        } else if (event.key === 'ArrowLeft') goPage(-1)
        else if (event.key === 'ArrowRight') goPage(1)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [readingPage, narrowViewport, tool, areaSelection.length, confirmOpen, deleteRequest, deleteAndAdvance, deleteAreaSelection, deleteCurrentSelection, draftPoints, editContour, goPage, moveSelection, pageId, redo, rightTab, segmentationStage, selectedAnnotation, selectedId, setTool, startSegmentationAdd, startWordBox, undo])

  // Relê o fluxo do livro uma vez por gravação concluída (serverRevision), não a
  // cada mudança de «salvando/salvo/alterado»: eram 2 a 4 leituras por clique.
  const { workflow, loadFailed: workflowLoadFailed } = useDocumentWorkflow(document?.id,
    `${pageId}:${serverRevision}:${bookSegment?.progress.status ?? ''}`)

  if (readingPage && document) return <Navigate to={`/etapas/lapidar?book=${document.id}`} replace />
  if (!page || !document || !pageId) return <main className="page-shell"><h1>Página não encontrada</h1></main>

  // Painel de detalhes: o que a área selecionada é e a que registro pertence.
  const classification = <>
    {showClassify && <ClassifyPanel key={pageId} pageId={pageId}
      selectedId={selectedAnnotation && (selectedAnnotation.type === 'region' || selectedAnnotation.type === 'record') ? selectedAnnotation.id : null}
      pendingChanges={hasUnsavedChanges()} composition={panelLevel === 'vinho'}
      pending={pendingLabels[pageId] ?? []} onQueue={queuePageLabel} onDiscard={discardPageLabel} refreshKey={serverRevision}
      recordAreaNumbers={recordAreaNumbers} containerRecord={containerRecord} pageAreas={pageAreas}
      itemNumbers={itemNumbers} continuationAreas={continuationAreas} continuationAvailable={regionSequence.sequence?.available}
      continuationBusy={saveState === 'saving'} continuationPending={continuationEdits.length > 0}
      onContinuationEdit={editContinuation} onContinuationNavigate={openContinuation}
      onDiscardContinuations={() => { updateContinuationEdits([]); setSaveError('') }}
      onChanged={() => { void refreshFromServer(pageId).catch(() => undefined) }} />}
  </>

  return (
    <main className="viewer-page">
      <StageTabs compact stage="segmentar" book={{ id: document.id, title: document.title }}
        unit={`Página ${page.pageNumber}`}
        action={<div ref={setLayerSlot} className="segment-layer-slot"/>}
        target={{ pageId: page.id, recordId: selectedAnnotation?.recordId ?? (selectedAnnotation?.type === 'record' ? selectedAnnotation.id : null) }} />
      {recovery.candidate ? <section className="recovery-banner" role="status" aria-label="Recuperação de trabalho">
        <div><strong>{recovery.conflict?'A página no servidor mudou desde este rascunho.':'Encontramos trabalho não enviado desta conta.'}</strong><p>Rascunho local de {new Date(recovery.candidate.savedAt).toLocaleString('pt-BR')}. {recovery.conflict?'Baixe sua cópia para conferir as diferenças; a versão atual não será sobrescrita.':'Restaurar mantém o trabalho no navegador até você confirmar o salvamento.'}</p></div>
        {!recovery.conflict&&<button className="primary-button" type="button" onClick={recovery.restore}>Restaurar rascunho</button>}
        <button className="secondary-button" type="button" onClick={()=>downloadDraft(recovery.candidate!)}>Baixar cópia local</button>
        <button className="secondary-button" type="button" onClick={()=>void recovery.discard()}>Descartar rascunho local</button>
      </section>:null}
      <div
        className={`viewer-workspace left-closed ${narrowViewport ? 'is-narrow' : ''} ${rightOpen ? '' : 'right-closed'} ${resizing ? 'resizing' : ''}`}
        style={{gridTemplateColumns: rightOpen && !narrowViewport ? `minmax(0, 1fr) ${rightWidth}px` : 'minmax(0, 1fr)'}}
      >
        {rightOpen && !narrowViewport && <div className={`panel-resizer right ${resizing ? 'is-dragging' : ''}`}
          onPointerDown={startPanelResize} style={{ right: rightWidth - 4 }} />}
        <div className="editor-stage">
        <div className="editor-top" ref={observeToolbar}>
          <ViewerToolbar
          onHelp={() => setHelpOpen(true)}
            regionOnly={false}
            canFocusSelection={Boolean(selectedAnnotation?.polygon.length)}
            onFocusSelection={focusSelectedContour}
            canRedo={Boolean(history?.future.length)}
            canUndo={Boolean(history?.past.length)}
            canvas={canvasRef}
            draftPoints={draftPoints}
            onToggleType={type => rightTab === 'flow' ? setFlowLayers(current => { const base = current ?? stageLayers; return { ...base, [type]: !base[type] } }) : toggleVisibleType(type)}
            visibleTypes={shownTypes}
            showLinePolygons={showLinePolygons}
            onToggleLinePolygons={toggleLinePolygons}
            onRedo={() => redo(pageId)}
            contrast={contrast}
            brightness={brightness}
            onContrast={setContrast}
            onBrightness={setBrightness}
            onTool={next => {
              if (next === 'word-box') { startWordBox(); return }
              setTool(next)
              if (next !== 'polygon') setDrawKind(null)
              // A ferramenta de palavra exige a camada de palavras visível.
              if (next === 'word' && !visibleTypes.word) {
                applyVisibleTypes({ ...visibleTypes, word: true })
              }
            }}
            onUndo={() => undo(pageId)}
            tool={tool}
            zoom={zoom}
          />
          <div ref={setEditSlot} className="segment-edit-slot"/>
          <button type="button" className="secondary-button" aria-controls="segment-panel" aria-expanded={rightOpen}
            title={rightOpen?'Fechar painel':'Abrir painel'} onClick={()=>setRightOpen(!rightOpen)}>
            {rightOpen?<PanelRightClose size={17}/>:<PanelRightOpen size={17}/>} Painel
          </button>
        </div>
        <div className="editor-document">
        <PageCanvas
          immediateGeometry
          itemNumbers={itemNumbers}
          continuationAreas={continuationAreas}
          linkedRecordContinuationsOnly
          onContinuationNavigate={openContinuation}
          annotations={canvasAnnotations}
          onCreate={handleCanvasCreate}
          onCreateLine={handleCreateLine}
          visibleTypes={shownTypes}
          onDeleteAnnotation={id => deleteAndAdvance(id)}
          onAreaSelect={ids=>{setAreaSelection(ids);if(narrowViewport)setRightOpen(true)}}
          areaSelectedIds={new Set(areaSelection)}
          onImageError={() => {
            // Signed URL expirada: rebusca a página para uma URL nova.
            if (!pageId) return
            apiDataService.getPage(pageId)
              .then(fresh => useAppStore.getState().addPages([fresh]))
              .catch(() => {})
          }}
          onDraftChange={setDraftPoints}
          onEditVertices={editContour}
          onSelect={setSelected}
          onUpdatePolygon={(id, polygon) => updateAnnotation(pageId, id, { polygon })}
          onUpdateBaseline={(id, baseline) => updateAnnotation(pageId, id, { baseline })}
          showLinePolygons={rightTab==='flow'||showLinePolygons}
          onZoomChange={setZoom}
          page={page}
          ref={canvasRef}
          draftLabel={rightTab==='flow'?'Desenhe o contorno. Enter conclui.':drawKind === 'record' ? 'Contorne um registro inteiro — Enter conclui' : drawKind === 'component' ? 'Contorne o texto principal ou um detalhe — depois escolha o registro' : tool === 'word'
            ? 'Desenhe a palavra — Enter conclui'
            : drawKind === 'subregion'
            ? 'Contorne a parte — depois escolha o trecho que a contém'
            : drawKind === 'region'
              ? 'Contorne a área — prefira 4 vértices; Enter conclui'
              : undefined}
          rotation={rotation}
          selectedId={selectedId}
          tool={tool}
          contrast={contrast}
          brightness={brightness}
        />
          <button className="page-arrow prev" type="button" disabled={currentIndex <= 0} onClick={() => goPage(-1)} aria-label="Página anterior" title="Página anterior (←)"><ChevronLeft size={26} /></button>
          <button className="page-arrow next" data-tour="next-page" type="button" disabled={currentIndex >= pages.length - 1} onClick={() => goPage(1)} aria-label="Próxima página" title="Próxima página (→)"><ChevronRight size={26} /></button>
          <div className="stage-notices" aria-live="polite">
            {creationHint && <span className="stage-notice">{creationHint}</span>}
            {saveNotice && <strong className="stage-notice">{saveNotice}</strong>}
            {saveError && <div className="stage-notice is-error" role="alert">{saveError} <button className="secondary-button" type="button" disabled={saveState === 'saving'} onClick={() => void savePage()}>Tentar novamente</button></div>}
            {!annotationsReady && !loadError && <strong className="stage-notice">Carregando marcações…</strong>}
            {loadError && <strong className="stage-notice is-error">{loadError} <button className="secondary-button" onClick={() => { setLoadError(''); fetchAnnotations() }} type="button">Tentar novamente</button></strong>}
          </div>
        </div>
        <div className="editor-bottom">
          <button type="button" className="secondary-button" aria-expanded={carouselOpen} title={carouselOpen?'Ocultar miniaturas':'Ver miniaturas'} onClick={()=>setCarouselOpen(!carouselOpen)}>
            {carouselOpen?<ChevronDown size={16}/>:<ChevronUp size={16}/>} Página {page.pageNumber} · {currentIndex + 1} de {pages.length}
          </button>
          {(() => {
            const dirty = hasUnsavedChanges()
            const count = pendingCount
            return <button data-tour="save" className={`stage-save ${dirty ? 'is-dirty' : ''}`} type="button"
              disabled={!annotationsReady || waitingForSegment || saveState === 'saving' || !dirty} onClick={() => void savePage()}
              title={dirty ? 'Salvar alterações (Ctrl S)' : 'Nenhuma alteração por salvar'}>
              {saveState === 'saving' ? <><span className="spin-dot" aria-hidden="true" /> Salvando…</>
                : dirty ? <><Save size={18} /> Salvar alterações{count ? <span className="stage-save-count">{count}</span> : null}</>
                : <><Check size={18} /> Tudo salvo</>}
            </button>
          })()}
        </div>
        {carouselOpen && <PageThumbnails activePageId={page.id} workflow={workflow} loadFailed={workflowLoadFailed} pages={pages}/>}
        </div>
          <aside id="segment-panel" hidden={!rightOpen} className="annotation-panel" aria-label="Painel de segmentação">
            <SegmentationPanel
              chosenFunction={pendingLabels[pageId]?.find(entry=>entry.kind==='classification'&&entry.regionId===selectedId)?.value}
              layerSlot={layerSlot} editSlot={editSlot} classification={classification}
              onArea={()=>{if(narrowViewport&&tool!=='area')setRightOpen(false);setAreaSelection([]);setTool(tool==='area'?'select':'area')}}
              onWordBox={()=>{if(narrowViewport)setRightOpen(false);startWordBox()}}
              areaSelection={tool === "area" ? areaSelection : undefined}
              key={document.id} book={document} page={page} annotations={shownAnnotations} selectedId={selectedId}
              stage={segmentationStage} onStageChange={setSegmentationStage}
              ready={annotationsReady && !waitingForSegment && !confirmOpen} saving={saveState==='saving'} revision={serverRevision} drawing={draftPoints>0}
              pendingChanges={hasUnsavedChanges()}
              onSelect={id=>{canvasRef.current?.commitEdits();setSelected(id);if(useAppStore.getState().activeTool!=='word-box')setTool('select')}}
              onEdit={()=>{if(narrowViewport)setRightOpen(false);if(selectedId)editContour(selectedId)}}
              onAdd={()=>{if(narrowViewport)setRightOpen(false);startSegmentationAdd()}}
              onDelete={tool === 'area' && areaSelection.length ? deleteAreaSelection : deleteAndAdvance} onSave={()=>persistAnnotations(pageId)}
              onNavigate={(id,itemId,nextStage)=>{canvasRef.current?.commitEdits();navigate(`/viewer/${id}?segment=${nextStage??segmentationStage}${itemId?`&annotation=${itemId}`:''}`)}}
              segmentMessage={pageSegmentMessage || undefined}
              admin={admin}
              onSegmentPage={admin?()=>void segmentCurrentPage():undefined}
              segmentBusy={segmentingPage||waitingForSegment}
              level={panelLevel}
              itemNumbers={itemNumbers}
              mission={mission === undefined ? { regionId: '', step: 0, title: 'Carregando a missão…', goal: '', howto: [], onAdvance: () => undefined, onExit: () => navigate('/missao') }
                : mission ? { regionId: mission.region_id, step: mission.step, title: MISSION_STEPS[mission.step - 1].title,
                goal: MISSION_STEPS[mission.step - 1].goal, howto: MISSION_STEPS[mission.step - 1].howto,
                advancing: missionBusy, message: missionMessage, onAdvance: () => void advanceCurrentMission(), onExit: () => navigate('/missao') } : undefined}
            >
              {/* Tela estreita: os detalhes continuam aqui, abaixo das ações. */}
            </SegmentationPanel>
          </aside>
      </div>
      {deleteRequest && <DialogBackdrop onDismiss={deleting ? undefined : () => setDeleteRequest(null)}>
        <div className="dialog">
          <h2>{deleteRequest.ids.length === 1 ? 'Excluir esta marcação?' : `Excluir ${deleteRequest.ids.length} marcações?`}</h2>
          {deleteContent.containers > 0 && deleteContent.lines + deleteContent.words > 0 ? <>
            <p>Este contorno tem <strong>{deleteContent.lines} {deleteContent.lines === 1 ? 'linha' : 'linhas'}</strong> e <strong>{deleteContent.words} {deleteContent.words === 1 ? 'palavra' : 'palavras'}</strong> dentro. O que você quer excluir?</p>
            <ul className="delete-options">
              <li><strong>Só o contorno</strong> — as linhas e palavras ficam guardadas. Desenhe um contorno novo por cima delas e elas entram nele sozinhas.</li>
              <li><strong>O contorno e todo o conteúdo</strong> — apaga também as linhas e as palavras de dentro.</li>
            </ul>
          </> : <p>A imagem será preservada. Ao excluir uma linha, suas palavras também serão excluídas.</p>}
          <p className="dialog-hint">{rightTab==='flow'?'A exclusão entra no rascunho e é salva junto com as demais alterações.':'A exclusão será salva automaticamente, junto com as demais alterações desta página.'}</p>
          {deleteError && <p role="alert">{saveError || deleteError}</p>}
          <div className="dialog-footer">
            <button className="secondary-button" type="button" disabled={deleting} onClick={() => setDeleteRequest(null)}>Cancelar</button>
            {deleteContent.containers > 0 && deleteContent.lines + deleteContent.words > 0 ? <>
              <button className="btn danger" type="button" disabled={deleting} onClick={() => void confirmDeletion('all')}>Excluir o contorno e todo o conteúdo</button>
              <button className="primary-button" type="button" disabled={deleting} onClick={() => void confirmDeletion('contour')}>{deleting ? 'Excluindo…' : 'Excluir só o contorno'}</button>
            </> : <button className="btn danger" type="button" disabled={deleting} onClick={() => void confirmDeletion()}>{deleting ? 'Excluindo…' : deleteError ? 'Tentar excluir novamente' : 'Sim, excluir'}</button>}
          </div>
        </div>
      </DialogBackdrop>}
      {pendingPolygon && (pendingPolygon.kind === 'region' || pendingPolygon.kind === 'record') && (
        <DialogBackdrop onDismiss={() => (setPendingPolygon(null), setPickContinuation(false))} className="dialog-backdrop" onMouseDown={event => event.target === event.currentTarget && (setPendingPolygon(null), setPickContinuation(false))} role="presentation">
          <div className="dialog type-dialog">
            {pickRecordName ? (
              <>
                <div className="dialog-header">
                  <div><p className="eyebrow">Novo registro</p><h2>Em nome de quem é este registro?</h2></div>
                  <button className="secondary-button" onClick={() => setPickRecordName(false)} type="button">Voltar</button>
                </div>
                <p className="dialog-hint">Só o nome — vira o título do registro nos seletores (ex.: «Batismo de José»). Sexo, datas e filiação ficam para a validação.</p>
                <label className="transcription-field"><span>{RECORD_NAME_LABELS[newRecordKind] ?? 'Nome do referido'}</span><input autoFocus onChange={event => setRecordNameDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void confirmNewRecord() } }} placeholder="Ex.: José Maria" spellCheck={false} value={recordNameDraft} /></label>
                <div className="dialog-footer">
                  <button className="secondary-button" onClick={() => setPickRecordName(false)} type="button">Cancelar</button>
                  <button className="primary-button" disabled={!recordNameDraft.trim() || saveState === 'saving'} onClick={() => void confirmNewRecord()} type="button">{saveState === 'saving' ? 'Salvando…' : 'Criar registro'}</button>
                </div>
              </>
            ) : pickContinuation ? (
              <>
                <div className="dialog-header">
                  <div><p className="eyebrow">Continuação de assento</p><h2>De qual assento este trecho é parte?</h2></div>
                  <button className="secondary-button" onClick={() => setPickContinuation(false)} type="button">Voltar</button>
                </div>
                <p className="dialog-hint">Escolha o assento que já começou noutro lugar — este retângulo vira uma parte dele, não um assento novo.</p>
                <div className="type-options continuation-options">
                  {openRecords.map(record => (
                    <button
                      key={record.id}
                      onClick={() => {
                        createAnnotation(pendingPolygon.points, 'record', undefined, undefined, {
                          recordId: record.id,
                          continuesRecordId: record.id,
                          fragmentRole: 'continuation',
                          status: 'in_review',
                        })
                        setPendingPolygon(null)
                        setPickContinuation(false)
                        setSaveNotice('Parte ligada ao assento — lembre de Salvar.')
                      }}
                      type="button"
                    >
                      <RecordPreview preview={record.preview} />
                      <span>
                        <strong>{record.seq ? `Nº ${record.seq} · ` : ''}{record.displayLabel ?? `${recordTypeOntologyLabels[record.recordType] ?? record.recordType}${record.recordLabel ? ` — ${record.recordLabel}` : ''}`}</strong>
                        <small>{recordTypeOntologyLabels[record.recordType] ?? record.recordType}</small>
                      </span>
                    </button>
                  ))}
                  {!openRecords.length && <p className="dialog-empty">Ainda não há assentos neste livro — crie o assento original primeiro.</p>}
                </div>
              </>
            ) : (
              <>
                <div className="dialog-header"><div><p className="eyebrow">Nova área</p><h2>O que é esta área?</h2></div><button className="secondary-button" onClick={() => setPendingPolygon(null)} type="button">Cancelar</button></div>
                <div className="type-options">
                  {pendingPolygon.kind !== 'record' && <button onClick={() => { createAnnotation(pendingPolygon.points, 'region'); setPendingPolygon(null) }} type="button">
                    <strong>Trecho de texto ou detalhe</strong>
                    <small>Texto principal, assinatura, nota ou número: cada um tem seu próprio contorno. Na aba Anotações, escolha o tipo e o registro ao qual pertence.</small>
                  </button>}
                  <button onClick={() => { if (admin && newRecordKind in RECORD_NAME_FIELDS) setPickRecordName(true); else { createAnnotation(pendingPolygon.points, 'record'); setPendingPolygon(null) } }} type="button">
                    <strong>Novo registro</strong>
                    <small>Comece um batismo, casamento, óbito, termo ou índice. Todo registro genealógico precisa de texto principal; assinaturas, notas e outros detalhes são marcados separadamente.</small>
                  </button>
                  <button onClick={() => setPickContinuation(true)} type="button">
                    <strong>Continuação de um assento</strong>
                    <small>O resto de um batismo/casamento/óbito que já começou noutro lugar — mesmo assento, não um novo. Escolha qual na lista seguinte.</small>
                  </button>
                </div>
              </>
            )}
          </div>
        </DialogBackdrop>
      )}
      {pendingPolygon && (pendingPolygon.kind === 'subregion' || pendingPolygon.kind === 'component') && (
        <DialogBackdrop onDismiss={() => setPendingPolygon(null)} className="dialog-backdrop" onMouseDown={event => event.target === event.currentTarget && setPendingPolygon(null)} role="presentation">
          <div className="dialog type-dialog">
            <div className="dialog-header"><div><p className="eyebrow">Marcar parte de um trecho</p><h2>{pendingPolygon.kind === 'component' ? 'A qual registro pertence?' : 'Dentro de qual trecho está esta parte?'}</h2></div><button className="secondary-button" onClick={() => setPendingPolygon(null)} type="button">Cancelar</button></div>
            <p className="dialog-hint">Escolha o trecho maior que contém a parte desenhada. Se ele já pertence a um registro, a nova parte será associada ao mesmo registro. Você pode corrigir essa associação na aba Anotações. Os contornos continuam separados.</p>
            <label className="transcription-field component-kind-picker"><span>O que você está marcando?</span><select value={componentKind} onChange={e => setComponentKind(e.target.value)}>{Object.entries(recordComponentLabels).map(([code,label]) => <option value={code} key={code}>{label}</option>)}{customRegionTypeOptions(regionTypes).map(type => <option value={type.code} key={type.code}>{type.label_pt}</option>)}<option value="__custom__">Personalizado…</option></select></label>
            {componentKind === '__custom__' && (
              <label className="transcription-field component-kind-picker"><span>Qual é a marcação?</span><input autoFocus onChange={e => setComponentKindCustom(e.target.value)} placeholder="Ex.: Testemunha, Rolha, Observação…" spellCheck={false} value={componentKindCustom} /></label>
            )}
            <div className="type-options parent-options">
              {annotations
                .filter(annotation => pendingPolygon.kind === 'component' ? annotation.type === 'record' : annotation.type === 'region' || annotation.type === 'record')
                .sort((a, b) => a.readingOrder - b.readingOrder)
                .map(annotation => (
                  <button
                    className={pendingParentId === annotation.id ? 'is-selected' : undefined}
                    key={annotation.id}
                    onClick={() => setPendingParentId(annotation.id)}
                    type="button"
                  >
                    <strong>{annotationDisplayLabel(annotation)}</strong>
                    <small>{annotation.type === 'record' ? `Registro · trecho ${annotation.readingOrder}` : (annotation.regionType?.trim() ? annotation.regionType : 'Área')}{annotation.parentId ? ' · parte de outro trecho' : ''}</small>
                  </button>
                ))}
              {!annotations.some(annotation => annotation.type === 'region' || annotation.type === 'record') && (
                <p className="dialog-empty">Ainda não há trechos marcados. Volte e use “Marcar um trecho” primeiro.</p>
              )}
            </div>
            <div className="dialog-footer">
              <button className="secondary-button" onClick={() => setPendingPolygon(null)} type="button">Cancelar</button>
              <button
                className="primary-button"
                disabled={!pendingParentId || saveState === 'saving'
                  || (componentKind === '__custom__' && !componentKindCustom.trim())}
                onClick={async () => {
                  const parent = annotations.find(annotation => annotation.id === pendingParentId)
                  if (!parent || !pendingPolygon) return
                  let regionType = componentKind
                  if (regionType === '__custom__') {
                    try {
                      const created = await apiDataService.createRegionType(componentKindCustom.trim())
                      regionType = created.code
                      setRegionTypes(current => current.some(type => type.code === created.code) ? current : [...current, created])
                    } catch (error) {
                      setSaveError(error instanceof Error ? error.message : 'Falha ao criar a categoria.')
                      return
                    }
                  }
                  // O pertencimento documental vem de record_id, nunca de
                  // parent_id: herda o registro do trecho escolhido para que
                  // a parte já nasça vinculada (o pai físico continua em
                  // parent_id, como nos demais componentes).
                  const recordId = parent.type === 'record'
                    ? (parent.recordId ?? parent.continuesRecordId ?? parent.id)
                    : parent.recordId
                  createAnnotation(pendingPolygon.points, 'region', parent.id, undefined, {
                    regionType,
                    ...(recordId ? { recordId } : {}),
                    status: 'in_review',
                  })
                  setPendingPolygon(null)
                  void savePage()
                }}
                type="button"
              >{saveState === 'saving' ? 'Salvando…' : 'Salvar'}</button>
            </div>
          </div>
        </DialogBackdrop>
      )}
      {bookSegment?.pageId === pageId && bookSegment.progress.status === 'error' && (
        <p className="saved-toast" role="alert">Falha na segmentação da página. {bookSegment.progress.error}</p>
      )}
      {confirmOpen && waitingForSegment && (
        <div className="confirm-lines">
          <header className="confirm-header">
            <strong role="status">Página {page.pageNumber}{bookSegment.progress.percent != null && ` · ${bookSegment.progress.percent}%`}</strong>
            <button className="secondary-button" onClick={() => setConfirmOpen(false)} type="button">Voltar ao editor</button>
          </header>
        </div>
      )}
      {confirmOpen && annotationsReady && bookSegment?.pageId === pageId && !waitingForSegment && !recovery.candidate && recovery.status !== 'checking' && (
        <ConfirmLines
          onDraftChange={reportPendingText}
          initialLineId={search.get('annotation') ?? undefined}
          onCursorChange={setSelected}
          key={pageId}
          annotations={annotations}
          registerDraft={registerLineDraft}
          saving={saveState === 'saving'}
          saveError={saveError}
          onClose={() => setConfirmOpen(false)}
          onConfirmText={(lineId, text, verified, action, ambiguous, reason) => updateAnnotation(pageId, lineId, {
            correctedText: text,
            ...(reason ? { changeReason: reason } : {}),
            ...(action ? { predictionAction: action } : {}),
            ...(ambiguous ? { isAmbiguous: true } : {}),
            status: verified ? 'verified' : 'in_review',
          })}
          onSaveNow={() => void savePage()}
          onNextPage={currentIndex < pages.length - 1 ? () => void advanceBookReview() : undefined}
          page={page}
          pendingCount={pendingCount}
          suggestions={pageSuggestions}
        />
      )}
      {saveState === 'saving' && <div className="saved-toast viewer-save-progress" role="status"><progress aria-label="Salvando alterações" /> Salvando alterações…</div>}
      {blocker.state === 'blocked' && (
        <DialogBackdrop className="dialog-backdrop" role="presentation">
          <div className="dialog">
            <div className="dialog-header"><div><span className="eyebrow">Alterações não guardadas</span><h2>{saveState === 'saving' ? 'Salvamento em andamento' : 'Sair sem salvar?'}</h2></div></div>
            <p className="dialog-hint">
              {pendingCount
                ? `Você tem ${pendingCount} ${pendingCount === 1 ? 'alteração pendente' : 'alterações pendentes'} nesta página.`
                : 'Você tem alterações nesta página que ainda não foram guardadas.'}
            </p>
            <p>{saveState === 'saving' ? 'Aguarde a confirmação antes de sair.' : recovery.status === 'protected' ? 'Há um rascunho protegido neste navegador. Para confirmar o trabalho no acervo, salve antes de sair.' : 'Há alterações ainda não confirmadas. Salve antes de sair para preservá-las no acervo.'}</p>
            {saveError && <p className="error-text" role="alert">{saveError}</p>}
            <div className="dialog-footer">
              <button className="secondary-button" onClick={() => blocker.reset()} type="button">Cancelar</button>
              <button className="secondary-button" disabled={saveState === 'saving'} onClick={() => {
                setConfirmOpen(false)
                const saved = savedAnnotationsRef.current[pageId]
                if (saved) setAnnotations(pageId, saved)
                updatePendingLabels(pageId, [])
                updateContinuationEdits([])
                blocker.proceed()
              }} type="button">Sair sem salvar</button>
              <button className="primary-button" disabled={leavingSave || saveState === 'saving'} onClick={() => void saveAndLeave()} type="button">
                {saveState === 'saving' ? 'Salvando…' : hasUnsavedChanges() ? 'Salvar e sair' : 'Continuar'}
              </button>
            </div>
          </div>
        </DialogBackdrop>
      )}
      {tour.open && <EditorTour onClose={tour.close} />}
      {helpOpen && (
        <DialogBackdrop onDismiss={() => setHelpOpen(false)} className="dialog-backdrop" onMouseDown={event => event.target === event.currentTarget && setHelpOpen(false)} role="presentation">
          <div className="dialog shortcuts-dialog">
            <div className="dialog-header"><div><p className="eyebrow">Editor</p><h2>Ajuda e atalhos</h2></div><div className="dialog-header-actions"><button className="secondary-button" onClick={() => { setHelpOpen(false); setRightOpen(true); tour.start() }} type="button">Rever o tour</button><button className="secondary-button" onClick={() => setHelpOpen(false)} type="button">Fechar</button></div></div>
            <div className="shortcuts-grid">
              {[['V', 'Selecionar'], ['H', 'Mover imagem'], ['P', 'Desenhar área'], ['L', 'Adicionar linha'], ['W', 'Adicionar palavra'], ['R', 'Desenhar retângulo de palavra'], ['E', 'Editar vértices'], ['Delete', 'Excluir seleção'], ['Ctrl Z', 'Desfazer'], ['Ctrl ⇧ Z', 'Refazer'], ['+', 'Ampliar'], ['−', 'Reduzir'], ['0', 'Ajustar à tela'], ['Enter', 'Concluir polígono'], ['Setas', 'Mover seleção / navegar']].map(([key, label]) => <div key={key}><kbd>{key}</kbd><span>{label}</span></div>)}
            </div>
          </div>
        </DialogBackdrop>
      )}
    </main>
  )
}
