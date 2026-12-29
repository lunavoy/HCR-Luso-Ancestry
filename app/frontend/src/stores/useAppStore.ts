import { create } from 'zustand'
import { apiDataService } from '../services/dataService'
import { revokeAllResolvedImageUrls } from '../services/imageCache'
import type { Annotation, Collection, Document, Page } from '../types/domain'

interface AnnotationHistory {
  past: Annotation[][]
  future: Annotation[][]
}

interface AppState {
  theme: 'light' | 'dark'
  sidebarCollapsed: boolean
  collections: Collection[]
  documents: Document[]
  pages: Page[]
  annotationsByPage: Record<string, Annotation[]>
  histories: Record<string, AnnotationHistory>
  selectedAnnotationId?: string
  activeTool: 'select' | 'pan' | 'polygon' | 'vertices' | 'line' | 'word' | 'area' | 'word-box'
  workspaceStatus: 'idle' | 'loading' | 'ready' | 'error'
  workspaceError?: string
  loadedAnnotationPages: Record<string, boolean>
  loadAnnotations: (pageId: string, options?: { force?: boolean }) => Promise<void>
  setTheme: (theme: 'light' | 'dark') => void
  toggleTheme: () => void
  toggleSidebar: () => void
  setSelectedAnnotation: (id?: string) => void
  setActiveTool: (tool: AppState['activeTool']) => void
  addCollection: (collection: Collection) => void
  updateCollection: (collection: Collection) => void
  removeCollection: (collectionId: string) => void
  addDocument: (document: Document) => void
  addPages: (pages: Page[]) => void
  addAnnotation: (pageId: string, annotation: Annotation) => void
  mutateAnnotations: (pageId: string, mutator: (annotations: Annotation[]) => Annotation[]) => void
  updateAnnotation: (pageId: string, annotationId: string, updates: Partial<Annotation>) => void
  deleteAnnotation: (pageId: string, annotationId: string) => void
  /** mode 'contour' (padrão): só o contorno some, linhas e palavras ficam soltas; 'all': leva tudo o que está dentro. */
  deleteAnnotations: (pageId: string, annotationIds: string[], mode?: DeleteMode) => void
  undo: (pageId: string) => void
  redo: (pageId: string) => void
  loadWorkspace: () => Promise<void>
  clearWorkspace: () => void
  setAnnotations: (pageId: string, annotations: Annotation[]) => void
}

export type DeleteMode = 'contour' | 'all'

// Linha excluída leva as suas palavras (não têm sentido sozinhas).
// Área/registro:
// - 'contour' (padrão): só o contorno some; linhas e palavras ficam soltas
//   (parentId limpo), o backend as guarda na área técnica de reserva e o
//   próximo contorno desenhado por cima as adota (adoptLooseLines).
// - 'all': exclui o contorno e tudo o que está dentro (sub-áreas, linhas, palavras).
export const removeAnnotations = (annotations: Annotation[], ids: Iterable<string>, mode: DeleteMode = 'contour'): Annotation[] => {
  const doomed = new Set(ids)
  const byId = new Map(annotations.map(annotation => [annotation.id, annotation]))
  let grew = true
  while (grew) {
    grew = false
    for (const annotation of annotations) {
      if (doomed.has(annotation.id) || !annotation.parentId || !doomed.has(annotation.parentId)) continue
      const parent = byId.get(annotation.parentId)
      if (parent?.type === 'line' || mode === 'all') { doomed.add(annotation.id); grew = true }
    }
  }
  return annotations
    .filter(annotation => !doomed.has(annotation.id))
    .map(annotation => annotation.parentId && doomed.has(annotation.parentId)
      ? { ...annotation, parentId: undefined }
      : annotation)
}

const pushHistory = (
  state: AppState,
  pageId: string,
  nextAnnotations: Annotation[],
): Pick<AppState, 'annotationsByPage' | 'histories'> => {
  const current = state.annotationsByPage[pageId] ?? []
  const history = state.histories[pageId] ?? { past: [], future: [] }
  return {
    annotationsByPage: { ...state.annotationsByPage, [pageId]: nextAnnotations },
    histories: {
      ...state.histories,
      [pageId]: { past: [...history.past.slice(-29), current], future: [] },
    },
  }
}

const withCounts = (collections: Collection[], documents: Document[], pages: Page[]) => {
  const pagesByDocument = new Map<string, string[]>()
  pages.forEach(page => pagesByDocument.set(page.documentId, [...(pagesByDocument.get(page.documentId) ?? []), page.id]))
  const countedDocuments = documents.map(document => ({ ...document, pageIds: pagesByDocument.get(document.id) ?? [] }))
  const countedCollections = collections.map(collection => {
    const own = countedDocuments.filter(document => document.collectionId === collection.id)
    return {
      ...collection,
      documentIds: own.map(document => document.id),
      pageCount: own.reduce((sum, document) => sum + document.pageIds.length, 0),
    }
  })
  return { collections: countedCollections, documents: countedDocuments, pages }
}

const initialTheme = (): 'light' | 'dark' => {
  const stored = localStorage.getItem('luso-theme') || localStorage.getItem('htr-theme')
  if (stored === 'light' || stored === 'dark') return stored
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

let workspaceGeneration = 0

export const useAppStore = create<AppState>((set, get) => ({
  theme: initialTheme(),
  sidebarCollapsed: typeof window !== 'undefined' && window.matchMedia('(max-width: 1100px)').matches,
  collections: [],
  documents: [],
  pages: [],
  annotationsByPage: {},
  histories: {},
  selectedAnnotationId: undefined,
  activeTool: 'select',
  workspaceStatus: 'idle',
  workspaceError: undefined,
  loadedAnnotationPages: {},
  setTheme: theme => {
    localStorage.setItem('luso-theme', theme)
    localStorage.setItem('htr-theme', theme)
    document.documentElement.dataset.theme = theme
    set({ theme })
  },
  toggleTheme: () => get().setTheme(get().theme === 'dark' ? 'light' : 'dark'),
  toggleSidebar: () => set(state => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  setSelectedAnnotation: selectedAnnotationId => set({ selectedAnnotationId }),
  setActiveTool: activeTool => set({ activeTool }),
  addCollection: collection => set(state => withCounts([...state.collections, collection], state.documents, state.pages)),
  updateCollection: collection => set(state => withCounts(
    state.collections.map(item => item.id === collection.id ? collection : item), state.documents, state.pages)),
  removeCollection: collectionId => set(state => {
    const books = new Set(state.documents.filter(document => document.collectionId === collectionId).map(document => document.id))
    return withCounts(state.collections.filter(item => item.id !== collectionId),
      state.documents.filter(document => !books.has(document.id)), state.pages.filter(page => !books.has(page.documentId)))
  }),
  addDocument: document => set(state => withCounts(state.collections, [...state.documents, document], state.pages)),
  addPages: pages => set(state => {
    const replaced = new Set(pages.map(page => page.id))
    return withCounts(state.collections, state.documents, [...state.pages.filter(page => !replaced.has(page.id)), ...pages])
  }),
  addAnnotation: (pageId, annotation) => set(state =>
    pushHistory(state, pageId, [...(state.annotationsByPage[pageId] ?? []), annotation]),
  ),
  mutateAnnotations: (pageId, mutator) => set(state =>
    pushHistory(state, pageId, mutator(state.annotationsByPage[pageId] ?? [])),
  ),
  updateAnnotation: (pageId, annotationId, updates) => set(state =>
    pushHistory(
      state,
      pageId,
      (state.annotationsByPage[pageId] ?? []).map(annotation =>
        annotation.id === annotationId ? { ...annotation, ...updates } : annotation,
      ),
    ),
  ),
  deleteAnnotation: (pageId, annotationId) => get().deleteAnnotations(pageId, [annotationId]),
  deleteAnnotations: (pageId, annotationIds, mode = 'contour') => set(state => {
    const annotations = state.annotationsByPage[pageId] ?? []
    const next = removeAnnotations(annotations, annotationIds, mode)
    return {
      ...pushHistory(state, pageId, next),
      selectedAnnotationId: undefined,
    }
  }),
  undo: pageId => set(state => {
    const history = state.histories[pageId]
    if (!history?.past.length) return state
    const previous = history.past.at(-1)!
    const current = state.annotationsByPage[pageId] ?? []
    return {
      annotationsByPage: { ...state.annotationsByPage, [pageId]: previous },
      histories: {
        ...state.histories,
        [pageId]: { past: history.past.slice(0, -1), future: [current, ...history.future].slice(0, 30) },
      },
    }
  }),
  redo: pageId => set(state => {
    const history = state.histories[pageId]
    if (!history?.future.length) return state
    const next = history.future[0]
    const current = state.annotationsByPage[pageId] ?? []
    return {
      annotationsByPage: { ...state.annotationsByPage, [pageId]: next },
      histories: {
        ...state.histories,
        [pageId]: { past: [...history.past, current].slice(-30), future: history.future.slice(1) },
      },
    }
  }),
  setAnnotations: (pageId, annotations) => set(state => ({
    annotationsByPage: { ...state.annotationsByPage, [pageId]: annotations },
  })),
  clearWorkspace: () => {
    workspaceGeneration++
    revokeAllResolvedImageUrls()
    set({
      collections: [], documents: [], pages: [], annotationsByPage: {},
      histories: {}, loadedAnnotationPages: {}, selectedAnnotationId: undefined,
      activeTool: 'select', workspaceStatus: 'idle', workspaceError: undefined,
    })
  },
  loadWorkspace: async () => {
    if (get().workspaceStatus === 'loading') return
    const generation = workspaceGeneration
    set({ workspaceStatus: 'loading', workspaceError: undefined })
    try {
      const workspace = await apiDataService.getWorkspace()
      if (generation !== workspaceGeneration) return
      set({ ...withCounts(workspace.collections, workspace.documents, workspace.pages), workspaceStatus: 'ready' })
    } catch (error) {
      if (generation !== workspaceGeneration) return
      console.error('Não foi possível carregar o workspace:', error)
      set({ workspaceStatus: 'error', workspaceError: error instanceof Error ? error.message : String(error) })
    }
  },
  loadAnnotations: async (pageId, options) => {
    if (!options?.force && get().loadedAnnotationPages[pageId]) return
    const generation = workspaceGeneration
    const before = get().annotationsByPage[pageId]
    const annotations = await apiDataService.listAnnotations(pageId)
    if (generation !== workspaceGeneration) return
    // A response started before a save/edit must not resurrect deleted IDs.
    // This also discards duplicate initial loads that resolve out of order.
    if (get().annotationsByPage[pageId] !== before) return
    set(state => ({
      annotationsByPage: { ...state.annotationsByPage, [pageId]: annotations },
      loadedAnnotationPages: { ...state.loadedAnnotationPages, [pageId]: true },
      ...(options?.force ? { histories: { ...state.histories, [pageId]: { past: [], future: [] } } } : {}),
    }))
  },
}))
