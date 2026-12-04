import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import {
  GRAPH_LAYOUT_MODES,
  type ArchitectureReport,
  type CanvasColorMode,
  type CanvasLayoutMode,
  type ChangeImpactReport,
  type DashboardSubTab,
  type ExecutionFlow,
  type ExplorerResponse,
  type FailurePathReport,
  type FunctionalCluster,
  type GraphLayoutMode,
  type GraphSnapshot,
  type ImpactDirection,
  type ImpactProfile,
  type ImpactReport,
  type LanguageId,
  type McpToolDefinition,
  type PdgImpactReport,
  type PdgIndexData,
  type PdgQueryMode,
  type PdgQueryReport,
  type QueryResponse,
  type RelationEdge,
  type RenamePlan,
  type RepoInfo,
  type RiskLevel,
  type SidebarTab,
  type SinkKind,
  type StudioTheme,
  type StudioViewTab,
  type SymbolContext,
  type SymbolNode,
  type TaintExplainReport,
  type TaskDagSnapshot,
  type UmlUseCaseModel,
  type VibeGraphSseEvent,
} from '@/types/vibegraph'
import {
  applyLocalTaskDagAction,
  buildDemoPdgImpact,
  buildDemoPdgQuery,
  DEMO_GRAPH_SNAPSHOT,
  DEMO_PDG_OVERVIEW,
  DEMO_TAINT_REPORT,
  DEMO_TASKS_SNAPSHOT,
  INITIAL_SSE_EVENTS,
  SAMPLE_STACKTRACE,
} from '@/data/demoWorkspace'
import {
  computeLocalChanges,
  computeLocalContext,
  computeLocalFailurePath,
  computeLocalImpact,
  computeLocalQuery,
  computeLocalRenamePlan,
} from '@/lib/localGraphEngine'
import { buildUnifiedFlows, type UnifiedFlowItem } from '@/lib/flowTracer'
import {
  attachEmbedBridge,
  parseEmbedDeepLink,
  postToHost,
  type EmbedChromeMode,
  type EmbedDeepLinkParams,
  type EmbedDiagramMode,
  type EmbedNavigatePayload,
} from '@/lib/embedBridge'
import { buildClientUmlUseCaseModel } from '@/lib/graph/umlUseCaseSvg'
import { classifyArchitecturalLayer } from '@/lib/layerClassifier'
import type { ElkDirection, ElkGroupBy } from '@/lib/graph/elkArchitectureLayout'
import { getDefaultServerUrl, getSavedApiKey, vgClient } from '@/services/vgApi'

const THEME_STORAGE_KEY = 'vibegraph.next.theme'
const SIDEBAR_WIDTH_KEY = 'vibegraph.next.sidebarWidth'

export interface SourceViewerTarget {
  id?: string
  name: string
  file_path: string
  start_line?: number | null
  end_line?: number | null
  language?: string | null
}

export interface RelationFocusTarget {
  edgeId: string
  counterpartNodeId: string
}

function loadSavedTheme(): StudioTheme {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // ignore storage errors
  }
  return 'dark'
}

function loadSidebarWidth(): number {
  try {
    const raw = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY))
    if (Number.isFinite(raw) && raw >= 232 && raw <= 420) return raw
  } catch {
    // ignore
  }
  return 280
}

function applyThemeToDocument(theme: StudioTheme): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.classList.add('vg-theme-switching')
  root.dataset.theme = theme
  root.classList.toggle('dark', theme === 'dark')
  root.classList.toggle('light', theme === 'light')
  const ground = theme === 'dark' ? '#090b10' : '#f4f6f9'
  root.style.backgroundColor = ground
  if (document.body) document.body.style.backgroundColor = ground
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => root.classList.remove('vg-theme-switching')),
    )
  } else {
    root.classList.remove('vg-theme-switching')
  }
}

export function pickPreferredHubId(
  nodes: SymbolNode[],
  edges: RelationEdge[] = [],
): string | null {
  const candidates = nodes.filter(
    (n) =>
      n.kind !== 'file' &&
      ['function', 'method', 'constructor', 'route', 'class', 'struct', 'interface'].includes(
        n.kind,
      ),
  )
  const pool = candidates.length > 0 ? candidates : nodes
  if (pool.length === 0) return null
  if (edges.length === 0) return pool[0]!.id

  const degree = new Map<string, number>()
  for (const e of edges) {
    if (e.source_id === e.target_id) continue
    degree.set(e.source_id, (degree.get(e.source_id) ?? 0) + 1)
    degree.set(e.target_id, (degree.get(e.target_id) ?? 0) + 1)
  }

  let best = pool[0]!
  let bestScore = -1
  for (const n of pool) {
    const score = (degree.get(n.id) ?? 0) + (['class', 'method', 'function', 'route'].includes(n.kind) ? 0.5 : 0)
    if (score > bestScore) {
      bestScore = score
      best = n
    }
  }
  return best.id
}

export function selectSmartDefaultCanvasMode(nodes: SymbolNode[]): CanvasLayoutMode {
  return nodes.length > 0 ? 'd3-collide' : 'd3-collide'
}

export const useStudioStore = defineStore('vibegraph-studio', () => {
  // ── Theme ───────────────────────────────────────────────────────────────────
  const theme = ref<StudioTheme>(loadSavedTheme())
  applyThemeToDocument(theme.value)

  function setTheme(next: StudioTheme): void {
    theme.value = next
    applyThemeToDocument(next)
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next)
    } catch {
      // ignore
    }
  }

  function toggleTheme(): void {
    setTheme(theme.value === 'dark' ? 'light' : 'dark')
  }

  // ── Connection & Server Telemetry ───────────────────────────────────────────
  const serverUrl = ref<string>(getDefaultServerUrl())
  const apiKey = ref<string>(getSavedApiKey())
  const connectionMode = ref<'live' | 'demo'>('demo')
  const serverVersion = ref<string>('2.0.0')
  const serverLatencyMs = ref<number | null>(null)
  const serverRssMb = ref<number | null>(null)
  const viewportMaxNodes = ref<number>(25000)
  const sseConnected = ref<boolean>(false)
  const mcpReachable = ref<boolean>(false)
  const mcpLatencyMs = ref<number | null>(null)
  const mcpLiveTools = ref<McpToolDefinition[]>([])
  const availableRepos = ref<string[]>([DEMO_GRAPH_SNAPSHOT.repo_id])
  const repoInfos = ref<RepoInfo[]>([])
  const statusBanner = ref<string>('Connecting to vg-server...')

  let unsubscribeSse: (() => void) | null = null

  // ── Navigation, Layout & Shell State ────────────────────────────────────────
  const activeView = ref<StudioViewTab>('graph')
  const dashboardTab = ref<DashboardSubTab>('overview')
  const activeSidebarTab = ref<SidebarTab>('explorer')
  const sidebarWidth = ref<number>(loadSidebarWidth())
  const leftRailOpen = ref<boolean>(true)
  const rightDockOpen = ref<boolean>(false)
  const showIndexModal = ref<boolean>(false)
  const showServerModal = ref<boolean>(false)

  // ── Embed & Host Bridge State (GraphRAG Integration F4/F5) ──────────────────
  const initialDeepLink = parseEmbedDeepLink()
  const embedMode = ref<boolean>(initialDeepLink.embed)
  const embedChrome = ref<EmbedChromeMode>(initialDeepLink.chrome)
  const embedVisible = ref<boolean>(
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden',
  )
  const bridgeConnected = ref<boolean>(false)
  const embedDiagramPreference = ref<EmbedDiagramMode | null>(initialDeepLink.diagram)
  let detachEmbedBridge: (() => void) | null = null
  let detachVisibilityListener: (() => void) | null = null

  function setSidebarWidth(px: number, persist = true): void {
    const clamped = Math.min(420, Math.max(232, Math.round(px)))
    if (sidebarWidth.value !== clamped) {
      sidebarWidth.value = clamped
    }
    if (!persist) return
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clamped))
    } catch {
      // ignore
    }
  }

  function toggleLeftRail(): void {
    leftRailOpen.value = !leftRailOpen.value
  }

  function toggleRightDock(): void {
    rightDockOpen.value = !rightDockOpen.value
  }

  // ── Graph Data, Explorer, Flows, Diagrams (shallowRef eliminates 100k+ deep Proxy wrappers) ──
  const snapshot = shallowRef<GraphSnapshot>(structuredClone(DEMO_GRAPH_SNAPSHOT))
  const explorerData = shallowRef<ExplorerResponse | null>(null)
  const backendFlows = shallowRef<ExecutionFlow[] | null>(null)
  const architectureReport = shallowRef<ArchitectureReport | null>(null)
  const umlDiagramMode = ref<'detailed' | 'grouped'>('detailed')
  const umlDiagramModel = shallowRef<UmlUseCaseModel | null>(null)

  const canvasMode = ref<CanvasLayoutMode>('d3-collide')
  const userPinnedCanvasMode = ref<boolean>(false)
  const graphLayoutMode = ref<GraphLayoutMode>('obsidian')
  let galaxyAutoEnabledHulls = false
  const elkDirection = ref<ElkDirection>('RIGHT')
  const elkGroupBy = ref<ElkGroupBy>('layer')
  const graphScope = ref<'global' | 'local'>('global')
  const localGraphHops = ref<number>(2)

  function setCanvasMode(mode: CanvasLayoutMode, userTriggered = true): void {
    canvasMode.value = mode
    if (userTriggered) userPinnedCanvasMode.value = true
  }

  function setGraphLayoutMode(mode: GraphLayoutMode): void {
    const prev = graphLayoutMode.value
    hoveredNodeId.value = null
    hoveredRelation.value = null
    graphLayoutMode.value = mode
    if (mode === 'galaxy') {
      if (!showClusterHulls.value) {
        showClusterHulls.value = true
        galaxyAutoEnabledHulls = true
      }
    } else if (prev === 'galaxy' && galaxyAutoEnabledHulls) {
      showClusterHulls.value = false
      galaxyAutoEnabledHulls = false
    }
  }

  function cycleGraphLayoutMode(): GraphLayoutMode {
    const idx = GRAPH_LAYOUT_MODES.findIndex((m) => m.id === graphLayoutMode.value)
    const next = GRAPH_LAYOUT_MODES[(idx + 1) % GRAPH_LAYOUT_MODES.length]!.id
    setGraphLayoutMode(next)
    return next
  }

  // ── Multi-Toggle Filters & Canvas Visual Preferences ────────────────────────
  const graphFilterText = ref<string>('')
  const languageFilter = ref<LanguageId | 'all'>('all')
  const kindFilter = ref<string>('all')
  const hiddenNodeTypes = ref<Set<string>>(new Set())
  const hiddenEdgeTypes = ref<Set<string>>(new Set())
  const hideIsolatedNodes = ref<boolean>(false)

  const hideFileNodes = computed<boolean>({
    get: () => hiddenNodeTypes.value.has('file'),
    set: (hide) => {
      const next = new Set(hiddenNodeTypes.value)
      if (hide) next.add('file')
      else next.delete('file')
      hiddenNodeTypes.value = next
    },
  })

  const colorMode = ref<CanvasColorMode>('kind')
  const showClusterHulls = ref<boolean>(false)
  const showEdgeLabels = ref<boolean>(true)
  const showNodeKindOnEdges = ref<boolean>(true)
  const showArrows = ref<boolean>(false)
  const showCurvedEdges = ref<boolean>(true)
  const flowPulseEnabled = ref<boolean>(true)
  const nodeSizeScale = ref<number>(1.0)
  const linkThicknessScale = ref<number>(1.0)
  const textFadeThreshold = ref<number>(0.78)
  const alwaysShowLabels = ref<boolean>(false)
  const physicsSleeping = ref<boolean>(true)

  function toggleNodeType(kind: string): void {
    const key = kind.toLowerCase()
    const next = new Set(hiddenNodeTypes.value)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    hiddenNodeTypes.value = next
  }

  function toggleEdgeType(kind: string): void {
    const key = kind.toLowerCase()
    const next = new Set(hiddenEdgeTypes.value)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    hiddenEdgeTypes.value = next
  }

  function showAllNodeTypes(): void {
    hiddenNodeTypes.value = new Set()
    kindFilter.value = 'all'
  }

  function showAllEdgeTypes(): void {
    hiddenEdgeTypes.value = new Set()
  }

  function resetFilters(): void {
    hiddenNodeTypes.value = new Set()
    hiddenEdgeTypes.value = new Set()
    hideIsolatedNodes.value = false
    languageFilter.value = 'all'
    kindFilter.value = 'all'
    graphFilterText.value = ''
  }

  const hasActiveFilters = computed(
    () =>
      hiddenNodeTypes.value.size > 0 ||
      hiddenEdgeTypes.value.size > 0 ||
      hideIsolatedNodes.value ||
      languageFilter.value !== 'all' ||
      kindFilter.value !== 'all' ||
      graphFilterText.value.trim().length > 0,
  )

  // ── Selection, Relations, Flows, Source Viewer & Overlays ───────────────────
  const selectedNodeId = ref<string | null>(null)
  const hoveredNodeId = ref<string | null>(null)
  const canvasFocusActive = ref<boolean>(false)
  const focusTriggerSeq = ref<number>(0)
  const relayoutTriggerSeq = ref<number>(0)

  const hoveredRelation = ref<RelationFocusTarget | null>(null)
  const pinnedRelation = ref<RelationFocusTarget | null>(null)
  const highlightedNodeKinds = ref<Set<string>>(new Set())

  const activeClusterId = ref<string | null>(null)
  const activeProcessId = ref<string | null>(null)
  const activeProcessStepIndex = ref<number | null>(null)
  const activeFlowId = ref<string | null>(null)
  const activeFlowStepIndex = ref<number>(0)

  const sourceViewerNode = ref<SourceViewerTarget | null>(null)

  function openSourceViewer(target: SourceViewerTarget): void {
    if (!target.file_path) return
    sourceViewerNode.value = target
  }

  function closeSourceViewer(): void {
    sourceViewerNode.value = null
  }

  // ── Analysis & Ops State ────────────────────────────────────────────────────
  const symbolContext = ref<SymbolContext | null>(null)
  const impactReport = ref<ImpactReport | null>(null)
  const impactDirection = ref<ImpactDirection>('upstream')
  const impactMaxDepth = ref<number>(1)
  const impactProfile = ref<ImpactProfile>('dependency')
  const impactMinConfidence = ref<number>(0.3)

  const searchQuery = ref<string>('')
  const queryResponse = ref<QueryResponse | null>(null)
  const changeReport = ref<ChangeImpactReport | null>(null)
  const failureStacktrace = ref<string>(SAMPLE_STACKTRACE)
  const failureReport = ref<FailurePathReport | null>(null)
  const renamePlan = ref<RenamePlan | null>(null)
  const pdgOverview = ref<PdgIndexData | null>(null)
  const pdgQueryReport = ref<PdgQueryReport | null>(null)
  const pdgImpactReport = ref<PdgImpactReport | null>(null)
  const taintReport = ref<TaintExplainReport | null>(null)
  const tasksDag = ref<TaskDagSnapshot>(structuredClone(DEMO_TASKS_SNAPSHOT))
  const sseEvents = ref<VibeGraphSseEvent[]>([...INITIAL_SSE_EVENTS])

  // ── Loading Flags ───────────────────────────────────────────────────────────
  const isAnalyzing = ref<boolean>(false)
  const isLoadingGraph = ref<boolean>(false)
  const isLoadingImpact = ref<boolean>(false)
  const isLoadingContext = ref<boolean>(false)
  const isLoadingQuery = ref<boolean>(false)
  const isLoadingPdg = ref<boolean>(false)
  const isLoadingArchitecture = ref<boolean>(false)
  const isLoadingDiagram = ref<boolean>(false)
  const isDeletingRepo = ref<string | null>(null)
  const isReindexingRepo = ref<string | null>(null)

  // ── Derived Stats & Filtered Slices ─────────────────────────────────────────
  const nodeTypeStats = computed<Array<{ kind: string; count: number }>>(() => {
    const counts = new Map<string, number>()
    const remote = explorerData.value?.node_counts_by_kind ?? snapshot.value.node_stats
    if (remote && Object.keys(remote).length > 0) {
      for (const [k, v] of Object.entries(remote)) {
        if (typeof v === 'number' && v > 0) counts.set(k.toLowerCase(), v)
      }
    } else {
      for (const n of snapshot.value.nodes) {
        const k = n.kind.toLowerCase()
        counts.set(k, (counts.get(k) ?? 0) + 1)
      }
    }
    return Array.from(counts.entries())
      .filter(([, count]) => count > 0)
      .map(([kind, count]) => ({ kind, count }))
      .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind))
  })

  const edgeTypeStats = computed<Array<{ kind: string; count: number }>>(() => {
    const counts = new Map<string, number>()
    const remote = explorerData.value?.edge_counts_by_kind ?? snapshot.value.edge_stats
    if (remote && Object.keys(remote).length > 0) {
      for (const [k, v] of Object.entries(remote)) {
        if (typeof v === 'number' && v > 0) counts.set(k.toLowerCase(), v)
      }
    } else {
      for (const e of snapshot.value.edges) {
        const k = e.kind.toLowerCase()
        counts.set(k, (counts.get(k) ?? 0) + 1)
      }
    }
    return Array.from(counts.entries())
      .filter(([, count]) => count > 0)
      .map(([kind, count]) => ({ kind, count }))
      .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind))
  })

  // ── O(1) Indexed Lookups (computed once per snapshot swap; eliminates O(N)/O(V*E) scans) ──
  const nodeByIdMap = computed<Map<string, SymbolNode>>(() => {
    const map = new Map<string, SymbolNode>()
    const nodes = snapshot.value.nodes
    for (let i = 0; i < nodes.length; i += 1) {
      map.set(nodes[i]!.id, nodes[i]!)
    }
    return map
  })

  const clusterByIdMap = computed<Map<string, FunctionalCluster>>(() => {
    const map = new Map<string, FunctionalCluster>()
    const clusters = snapshot.value.clusters
    for (let i = 0; i < clusters.length; i += 1) {
      map.set(clusters[i]!.cluster_id, clusters[i]!)
    }
    return map
  })

  const processByIdMap = computed<Map<string, ExecutionFlow>>(() => {
    const map = new Map<string, ExecutionFlow>()
    const procs = snapshot.value.processes
    for (let i = 0; i < procs.length; i += 1) {
      map.set(procs[i]!.process_id, procs[i]!)
    }
    return map
  })

  const undirectedAdjacency = computed<Map<string, string[]>>(() => {
    const adj = new Map<string, string[]>()
    const edges = snapshot.value.edges
    for (let i = 0; i < edges.length; i += 1) {
      const e = edges[i]!
      let listS = adj.get(e.source_id)
      if (!listS) {
        listS = []
        adj.set(e.source_id, listS)
      }
      listS.push(e.target_id)
      let listT = adj.get(e.target_id)
      if (!listT) {
        listT = []
        adj.set(e.target_id, listT)
      }
      listT.push(e.source_id)
    }
    return adj
  })

  const localNeighborhoodIds = computed<Set<string> | null>(() => {
    if (graphScope.value !== 'local') return null
    const seedId =
      selectedNodeId.value ?? pickPreferredHubId(snapshot.value.nodes, snapshot.value.edges)
    if (!seedId) return null
    const adj = undirectedAdjacency.value
    const visited = new Set<string>([seedId])
    let frontier = [seedId]
    const maxHops = Math.max(1, Math.min(5, localGraphHops.value))
    for (let hop = 0; hop < maxHops; hop++) {
      const nextFrontier: string[] = []
      for (const id of frontier) {
        const nbrs = adj.get(id)
        if (!nbrs) continue
        for (let k = 0; k < nbrs.length; k += 1) {
          const nb = nbrs[k]!
          if (!visited.has(nb)) {
            visited.add(nb)
            nextFrontier.push(nb)
          }
        }
      }
      frontier = nextFrontier
      if (frontier.length === 0) break
    }
    return visited
  })

  const isUnfilteredView = computed<boolean>(() => {
    const cap = viewportMaxNodes.value
    return (
      !hasActiveFilters.value &&
      graphScope.value !== 'local' &&
      (cap <= 0 || cap >= snapshot.value.nodes.length)
    )
  })

  const filteredNodes = computed<SymbolNode[]>(() => {
    if (isUnfilteredView.value) return snapshot.value.nodes
    const q = graphFilterText.value.trim().toLowerCase()
    const localSet = localNeighborhoodIds.value
    const hiddenNodes = hiddenNodeTypes.value
    const hiddenEdges = hiddenEdgeTypes.value

    let connectedIds: Set<string> | null = null
    if (hideIsolatedNodes.value) {
      connectedIds = new Set<string>()
      for (const e of snapshot.value.edges) {
        if (hiddenEdges.has(e.kind.toLowerCase())) continue
        connectedIds.add(e.source_id)
        connectedIds.add(e.target_id)
      }
    }

    const cap = viewportMaxNodes.value > 0 ? viewportMaxNodes.value : snapshot.value.nodes.length
    const sourceNodes =
      cap < snapshot.value.nodes.length ? snapshot.value.nodes.slice(0, cap) : snapshot.value.nodes
    return sourceNodes.filter((node) => {
      const kindKey = node.kind.toLowerCase()
      if (hiddenNodes.has(kindKey)) return false
      if (localSet && !localSet.has(node.id)) return false
      if (languageFilter.value !== 'all' && node.language !== languageFilter.value) return false
      if (kindFilter.value !== 'all' && kindKey !== kindFilter.value.toLowerCase()) return false
      if (connectedIds && !connectedIds.has(node.id)) return false
      if (
        q &&
        !node.name.toLowerCase().includes(q) &&
        !node.qualified_name.toLowerCase().includes(q) &&
        !node.file_path.toLowerCase().includes(q)
      ) {
        return false
      }
      return true
    })
  })

  const filteredNodeIds = computed(() => new Set(filteredNodes.value.map((n) => n.id)))

  const filteredEdges = computed(() => {
    if (isUnfilteredView.value) return snapshot.value.edges
    const ids = filteredNodeIds.value
    const hiddenEdges = hiddenEdgeTypes.value
    return snapshot.value.edges.filter(
      (e) =>
        !hiddenEdges.has(e.kind.toLowerCase()) && ids.has(e.source_id) && ids.has(e.target_id),
    )
  })

  const selectedNode = computed<SymbolNode | null>(() => {
    if (!selectedNodeId.value) return null
    return nodeByIdMap.value.get(selectedNodeId.value) ?? null
  })

  const activeCluster = computed<FunctionalCluster | null>(() => {
    if (!activeClusterId.value) return null
    return clusterByIdMap.value.get(activeClusterId.value) ?? null
  })

  const activeProcess = computed<ExecutionFlow | null>(() => {
    if (!activeProcessId.value) return null
    return processByIdMap.value.get(activeProcessId.value) ?? null
  })

  const unifiedFlows = computed<UnifiedFlowItem[]>(() =>
    buildUnifiedFlows(snapshot.value, backendFlows.value),
  )

  const activeFlowItem = computed<UnifiedFlowItem | null>(() => {
    if (!activeFlowId.value) return null
    return unifiedFlows.value.find((f) => f.id === activeFlowId.value) ?? null
  })

  const languageBreakdownSorted = computed(() => {
    const counts: Record<string, number> = {}
    for (const node of snapshot.value.nodes) {
      counts[node.language] = (counts[node.language] ?? 0) + 1
    }
    for (const [lang, val] of Object.entries(snapshot.value.language_breakdown)) {
      if (typeof val === 'number' && val > (counts[lang] ?? 0)) {
        counts[lang] = val
      }
    }
    const total = Object.values(counts).reduce((acc, v) => acc + v, 0) || 1
    return Object.entries(counts)
      .filter(([, count]) => count > 0)
      .map(([lang, count]) => ({
        language: lang as LanguageId,
        count,
        percent: Math.round((count / total) * 1000) / 10,
      }))
      .sort((a, b) => b.count - a.count)
  })

  const highlightedImpactMap = computed<Map<string, { depth: number; confidence: number }>>(() => {
    const map = new Map<string, { depth: number; confidence: number }>()
    const rep = impactReport.value
    if (!rep) return map
    for (const seed of rep.target_symbols) {
      map.set(seed.id, { depth: 0, confidence: 1.0 })
    }
    for (const group of Object.values(rep.by_depth)) {
      for (const item of group) {
        const prev = map.get(item.node.id)
        if (!prev || item.depth < prev.depth) {
          map.set(item.node.id, { depth: item.depth, confidence: item.confidence })
        }
      }
    }
    return map
  })

  // ── SSE Helper ──────────────────────────────────────────────────────────────
  function pushSseEvent(
    evt: Omit<VibeGraphSseEvent, 'id' | 'timestamp'> & { id?: string; timestamp?: string },
  ) {
    const full: VibeGraphSseEvent = {
      id: evt.id ?? `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      event_type: evt.event_type,
      repo_id: evt.repo_id,
      timestamp: evt.timestamp ?? new Date().toISOString(),
      risk_level: evt.risk_level ?? null,
      summary: evt.summary,
      data: evt.data,
    }
    sseEvents.value = [full, ...sseEvents.value].slice(0, 50)
  }

  // ── Live Repo / Explorer / Flows / Diagram Fetchers ─────────────────────────
  async function refreshRepos(): Promise<void> {
    if (connectionMode.value !== 'live') {
      repoInfos.value = [
        {
          repo_id: snapshot.value.repo_id,
          node_count: snapshot.value.nodes.length,
          edge_count: snapshot.value.edges.length,
          files_count: new Set(snapshot.value.nodes.map((n) => n.file_path).filter(Boolean)).size,
          cluster_count: snapshot.value.clusters.length,
          process_count: snapshot.value.processes.length,
          status: 'DEMO',
          languages: snapshot.value.language_breakdown,
        },
      ]
      return
    }
    try {
      const list = await vgClient.listRepos()
      if (list.length > 0) {
        repoInfos.value = list
        availableRepos.value = list.map((r) => r.repo_id)
      }
    } catch {
      // keep existing repo list
    }
  }

  async function refreshExplorer(): Promise<void> {
    if (connectionMode.value !== 'live') {
      explorerData.value = null
      return
    }
    const requestedRepo = snapshot.value.repo_id
    const res = await vgClient.fetchExplorer(requestedRepo)
    if (snapshot.value.repo_id === requestedRepo) {
      explorerData.value = res
    }
  }

  async function refreshFlows(): Promise<void> {
    if (connectionMode.value !== 'live') {
      backendFlows.value = null
      return
    }
    const requestedRepo = snapshot.value.repo_id
    const res = await vgClient.fetchFlows({ repo_id: requestedRepo, limit: 250 })
    if (snapshot.value.repo_id === requestedRepo) {
      backendFlows.value = res
    }
  }

  async function refreshUseCaseDiagram(mode: 'detailed' | 'grouped' = umlDiagramMode.value): Promise<void> {
    umlDiagramMode.value = mode
    isLoadingDiagram.value = true
    const requestedRepo = snapshot.value.repo_id
    try {
      if (connectionMode.value === 'live') {
        const res = await vgClient.fetchUseCaseDiagram(requestedRepo, mode)
        if (snapshot.value.repo_id !== requestedRepo) return
        if (res && (res.useCases.length > 0 || res.actors.length > 0)) {
          umlDiagramModel.value = res
          return
        }
      }
      if (snapshot.value.repo_id === requestedRepo) {
        umlDiagramModel.value = buildClientUmlUseCaseModel(snapshot.value, architectureReport.value)
      }
    } finally {
      isLoadingDiagram.value = false
    }
  }

  async function syncMcpTools(): Promise<void> {
    try {
      const res = await vgClient.probeMcpTools()
      mcpReachable.value = res.reachable
      mcpLatencyMs.value = res.latencyMs
      mcpLiveTools.value = res.tools
    } catch {
      mcpReachable.value = false
      mcpLiveTools.value = []
    }
  }

  async function connectServer(customUrl?: string, customApiKey?: string): Promise<boolean> {
    const credentialsChanged = typeof customUrl === 'string' || typeof customApiKey === 'string'
    if (typeof customUrl === 'string') serverUrl.value = customUrl.trim()
    if (typeof customApiKey === 'string') apiKey.value = customApiKey.trim()
    vgClient.setConfig(serverUrl.value, apiKey.value)

    try {
      const { health, latencyMs } = await vgClient.checkHealth()
      serverVersion.value = health.version
      serverLatencyMs.value = latencyMs
      serverRssMb.value = health.rss_mb ?? null
      connectionMode.value = 'live'

      if (health.repos.length > 0) {
        availableRepos.value = health.repos
      }
      const deepLinkRepo = parseEmbedDeepLink().repo
      const currentRepo = snapshot.value.repo_id
      const targetRepo =
        deepLinkRepo && health.repos.includes(deepLinkRepo)
          ? deepLinkRepo
          : currentRepo && health.repos.includes(currentRepo)
            ? currentRepo
            : (health.repos.find((r) => r === 'polyglot-showcase') ?? health.repos[0])

      explorerData.value = null
      backendFlows.value = null
      umlDiagramModel.value = null

      isLoadingGraph.value = true
      const liveSnap = await vgClient
        .fetchGraph(targetRepo, viewportMaxNodes.value, { compact: true })
        .catch(() => null)
      isLoadingGraph.value = false

      if (liveSnap && liveSnap.nodes.length > 0) {
        snapshot.value = liveSnap
        if (!availableRepos.value.includes(liveSnap.repo_id)) {
          availableRepos.value = [liveSnap.repo_id, ...availableRepos.value]
        }
        clearAllFocus()
      }

      void syncMcpTools()
      if (credentialsChanged || !unsubscribeSse || !sseConnected.value) {
        unsubscribeSse?.()
        unsubscribeSse = vgClient.subscribeEvents(
          (evt) => pushSseEvent(evt),
          (connected) => {
            sseConnected.value = connected
          },
        )
      }

      const ramSuffix = serverRssMb.value ? ` · ${serverRssMb.value.toFixed(1)} MB` : ''
      statusBanner.value = `Live vg-server v${health.version} (${latencyMs}ms${ramSuffix})`

      await Promise.allSettled([
        refreshRepos(),
        refreshExplorer(),
        refreshFlows(),
        refreshPdgAndTaint(),
        refreshArchitecture(),
        refreshUseCaseDiagram(),
        refreshTasks(),
      ])
      return true
    } catch {
      isLoadingGraph.value = false
      connectionMode.value = 'demo'
      sseConnected.value = false
      mcpReachable.value = false
      mcpLiveTools.value = []
      serverLatencyMs.value = null
      serverRssMb.value = null
      statusBanner.value = 'Standalone Demo (vg-server offline)'
      pdgOverview.value = structuredClone(DEMO_PDG_OVERVIEW)
      taintReport.value = structuredClone(DEMO_TAINT_REPORT)
      architectureReport.value = buildLocalArchitecture(snapshot.value)
      umlDiagramModel.value = architectureReport.value.umlUseCase
      void refreshRepos()
      return false
    }
  }

  function switchToDemoMode(): void {
    unsubscribeSse?.()
    unsubscribeSse = null
    connectionMode.value = 'demo'
    sseConnected.value = false
    mcpReachable.value = false
    mcpLiveTools.value = []
    snapshot.value = structuredClone(DEMO_GRAPH_SNAPSHOT)
    explorerData.value = null
    backendFlows.value = null
    availableRepos.value = [DEMO_GRAPH_SNAPSHOT.repo_id]
    clearAllFocus()
    resetFilters()
    pdgOverview.value = structuredClone(DEMO_PDG_OVERVIEW)
    taintReport.value = structuredClone(DEMO_TAINT_REPORT)
    architectureReport.value = buildLocalArchitecture(snapshot.value)
    umlDiagramModel.value = architectureReport.value.umlUseCase
    tasksDag.value = structuredClone(DEMO_TASKS_SNAPSHOT)
    statusBanner.value = 'Standalone Polyglot Demo Active'
    void refreshRepos()
  }

  // ── Selection, Focus, Flow & Inspector Actions ──────────────────────────────
  async function refreshSelectedContext(): Promise<void> {
    const id = selectedNodeId.value
    if (!id) {
      symbolContext.value = null
      return
    }
    isLoadingContext.value = true
    try {
      if (connectionMode.value === 'live') {
        symbolContext.value = await vgClient.fetchContext({
          repo_id: snapshot.value.repo_id,
          symbol: id,
          file_path: selectedNode.value?.file_path,
        })
      } else {
        symbolContext.value = computeLocalContext(snapshot.value, id)
      }
    } catch {
      symbolContext.value = computeLocalContext(snapshot.value, id)
    } finally {
      isLoadingContext.value = false
    }
  }

  function clearSelection(): void {
    selectedNodeId.value = null
    hoveredNodeId.value = null
    hoveredRelation.value = null
    pinnedRelation.value = null
    canvasFocusActive.value = false
    symbolContext.value = null
    renamePlan.value = null
    pdgQueryReport.value = null
    pdgImpactReport.value = null
    if (!activeFlowId.value) {
      rightDockOpen.value = false
      highlightedNodeKinds.value = new Set()
    }
    if (graphScope.value === 'local') {
      graphScope.value = 'global'
    }
  }

  function clearFlow(): void {
    activeFlowId.value = null
    activeFlowStepIndex.value = 0
    activeProcessId.value = null
    activeProcessStepIndex.value = null
    if (!selectedNodeId.value) {
      rightDockOpen.value = false
      highlightedNodeKinds.value = new Set()
    }
  }

  function clearAllFocus(): void {
    activeFlowId.value = null
    activeFlowStepIndex.value = 0
    activeProcessId.value = null
    activeProcessStepIndex.value = null
    activeClusterId.value = null
    impactReport.value = null
    clearSelection()
    rightDockOpen.value = false
    highlightedNodeKinds.value = new Set()
  }

  function setGraphScope(scope: 'global' | 'local'): void {
    if (scope === 'local') {
      if (!selectedNodeId.value) {
        const fallback = pickPreferredHubId(snapshot.value.nodes, snapshot.value.edges)
        if (fallback) {
          void selectNode(fallback, false, { panToNode: true })
        }
      } else {
        canvasFocusActive.value = true
        if (symbolContext.value?.symbol.id !== selectedNodeId.value) {
          void refreshSelectedContext()
        }
      }
      graphScope.value = 'local'
      return
    }
    graphScope.value = 'global'
  }

  async function selectNode(
    nodeId: string | null,
    autoRunImpact = false,
    options: { panToNode?: boolean; openDock?: boolean; preserveOverlays?: boolean } = {},
  ): Promise<void> {
    if (!nodeId) {
      clearSelection()
      return
    }
    const targetNode = nodeByIdMap.value.get(nodeId)
    if (targetNode && hiddenNodeTypes.value.has(targetNode.kind.toLowerCase())) {
      const next = new Set(hiddenNodeTypes.value)
      next.delete(targetNode.kind.toLowerCase())
      hiddenNodeTypes.value = next
    }

    hoveredRelation.value = null
    pinnedRelation.value = null

    if (!options.preserveOverlays) {
      activeFlowId.value = null
      activeProcessId.value = null
      activeProcessStepIndex.value = null
      if (activeCluster.value && !activeCluster.value.member_ids.includes(nodeId)) {
        activeClusterId.value = null
      }
      if (impactReport.value && !autoRunImpact && !highlightedImpactMap.value.has(nodeId)) {
        impactReport.value = null
      }
    }

    // Smart profile default: structural for files/packages/routes, dependency for code symbols
    if (targetNode) {
      const structuralKinds = new Set(['file', 'package', 'module', 'namespace', 'route'])
      impactProfile.value = structuralKinds.has(targetNode.kind) ? 'structural' : 'dependency'
    }

    selectedNodeId.value = nodeId
    canvasFocusActive.value = true
    if (options.openDock !== false) {
      rightDockOpen.value = true
    }
    if (options.panToNode !== false) {
      focusTriggerSeq.value += 1
    }
    renamePlan.value = null
    pdgQueryReport.value = null
    pdgImpactReport.value = null
    await refreshSelectedContext()
    if (autoRunImpact) {
      await runImpactSimulation(nodeId)
    }
    if (embedMode.value || bridgeConnected.value) {
      const current = selectedNode.value
      postToHost('VIBEGRAPH_NODE_SELECTED', {
        repoId: snapshot.value.repo_id,
        nodeId: current?.id ?? nodeId,
        name: current?.name,
        qualifiedName: current?.qualified_name,
        kind: current?.kind,
        filePath: current?.file_path,
        startLine: current?.start_line,
        endLine: current?.end_line,
      })
    }
  }

  function resolveProcessStepIndex(flowId: string, arrayIndex: number): number {
    const proc = snapshot.value.processes.find((p) => p.process_id === flowId)
    const rawStep = proc?.steps[arrayIndex]
    if (rawStep && typeof rawStep.step_index === 'number') {
      return rawStep.step_index
    }
    return arrayIndex
  }

  function selectFlow(item: UnifiedFlowItem): void {
    if (activeFlowId.value === item.id) {
      clearFlow()
      return
    }
    if (graphScope.value === 'local') graphScope.value = 'global'
    hoveredRelation.value = null
    pinnedRelation.value = null
    selectedNodeId.value = null
    symbolContext.value = null
    impactReport.value = null
    activeClusterId.value = null

    activeFlowId.value = item.id
    activeFlowStepIndex.value = 0
    activeProcessId.value = item.id
    activeProcessStepIndex.value = resolveProcessStepIndex(item.id, 0)
    rightDockOpen.value = true
    canvasFocusActive.value = true

    const kinds = new Set<string>()
    for (const s of item.steps) kinds.add(s.kind.toLowerCase())
    highlightedNodeKinds.value = kinds
  }

  function focusFlowStep(nodeId: string, stepIndex: number): void {
    activeFlowStepIndex.value = stepIndex
    activeProcessStepIndex.value = activeFlowId.value
      ? resolveProcessStepIndex(activeFlowId.value, stepIndex)
      : stepIndex
    selectedNodeId.value = nodeId
    focusTriggerSeq.value += 1
  }

  function stepFlow(delta: number): void {
    const flow = activeFlowItem.value
    if (!flow || flow.steps.length === 0) return
    const nextIdx = (activeFlowStepIndex.value + delta + flow.steps.length) % flow.steps.length
    const step = flow.steps[nextIdx]
    if (step) {
      focusFlowStep(step.nodeId, nextIdx)
    }
  }

  function focusProcess(processId: string | null): void {
    if (!processId) {
      clearFlow()
      return
    }
    const found = unifiedFlows.value.find((f) => f.id === processId)
    if (found) selectFlow(found)
  }

  function stepProcess(delta: number): void {
    stepFlow(delta)
  }

  function focusCluster(clusterId: string | null): void {
    activeClusterId.value = activeClusterId.value === clusterId ? null : clusterId
    if (activeClusterId.value) {
      if (graphScope.value === 'local') graphScope.value = 'global'
      activeFlowId.value = null
      activeProcessId.value = null
      impactReport.value = null
      colorMode.value = 'cluster'
    }
  }

  // ── Impact Analysis ─────────────────────────────────────────────────────────
  async function runImpactSimulation(targetOverride?: string): Promise<void> {
    const target =
      targetOverride ?? selectedNodeId.value ?? pickPreferredHubId(snapshot.value.nodes, snapshot.value.edges)
    if (!target) return
    const targetNode = snapshot.value.nodes.find((n) => n.id === target)
    isLoadingImpact.value = true
    activeFlowId.value = null
    activeProcessId.value = null
    try {
      let report: ImpactReport
      if (connectionMode.value === 'live') {
        report = await vgClient.fetchImpact({
          repo_id: snapshot.value.repo_id,
          target,
          file_path: targetNode?.file_path,
          direction: impactDirection.value,
          max_depth: impactMaxDepth.value,
          min_confidence: impactMinConfidence.value,
          profile: impactProfile.value,
        })
      } else {
        report = computeLocalImpact(
          snapshot.value,
          target,
          impactDirection.value,
          impactMaxDepth.value,
          impactMinConfidence.value,
          impactProfile.value,
        )
      }
      impactReport.value = report
      if (embedMode.value || bridgeConnected.value) {
        postToHost('VIBEGRAPH_IMPACT_COMPUTED', {
          repoId: snapshot.value.repo_id,
          target: report.target,
          riskLevel: report.risk_level,
          riskScore: report.risk_score,
          affectedCount: report.blast_radius_count,
          affectedFiles: report.affected_files,
        })
      }
      if (report.risk_level === 'CRITICAL' || report.risk_level === 'HIGH') {
        pushSseEvent({
          event_type: 'blast_radius_alert',
          repo_id: snapshot.value.repo_id,
          risk_level: report.risk_level,
          summary: report.summary,
        })
      }
    } catch {
      impactReport.value = computeLocalImpact(
        snapshot.value,
        target,
        impactDirection.value,
        impactMaxDepth.value,
        impactMinConfidence.value,
        impactProfile.value,
      )
    } finally {
      isLoadingImpact.value = false
    }
  }

  function clearImpactOverlay(): void {
    impactReport.value = null
  }

  // ── Hybrid Search ───────────────────────────────────────────────────────────
  async function executeHybridQuery(q?: string): Promise<void> {
    const effective = (q ?? searchQuery.value).trim()
    searchQuery.value = effective
    if (!effective) {
      queryResponse.value = computeLocalQuery(snapshot.value, '', 12)
      return
    }
    isLoadingQuery.value = true
    try {
      if (connectionMode.value === 'live') {
        queryResponse.value = await vgClient.queryGraph({
          repo_id: snapshot.value.repo_id,
          query: effective,
          limit: 12,
        })
      } else {
        queryResponse.value = computeLocalQuery(snapshot.value, effective, 12)
      }
    } catch {
      queryResponse.value = computeLocalQuery(snapshot.value, effective, 12)
    } finally {
      isLoadingQuery.value = false
    }
  }

  // ── Repository Lifecycle (Index / Switch / Reindex / Delete) ────────────────
  async function analyzeRepositoryPath(
    path: string,
    repoId?: string,
    incremental = true,
    pdg = false,
  ): Promise<void> {
    const trimmed = path.trim()
    if (!trimmed) return
    isAnalyzing.value = true
    try {
      if (connectionMode.value === 'live') {
        const { summary, snapshot: nextSnap } = await vgClient.analyzeRepository(
          { path: trimmed, repo_id: repoId?.trim() || undefined, incremental, pdg },
          viewportMaxNodes.value,
        )
        if (nextSnap && nextSnap.nodes.length > 0) {
          explorerData.value = null
          backendFlows.value = null
          umlDiagramModel.value = null
          snapshot.value = nextSnap
          if (!availableRepos.value.includes(nextSnap.repo_id)) {
            availableRepos.value = [nextSnap.repo_id, ...availableRepos.value]
          }
          clearAllFocus()
          resetFilters()
        }
        await Promise.allSettled([
          refreshRepos(),
          refreshExplorer(),
          refreshFlows(),
          refreshPdgAndTaint(),
          refreshArchitecture(),
          refreshUseCaseDiagram(),
          refreshTasks(),
        ])
        statusBanner.value = `Indexed ${summary.repo_id} (${summary.files_indexed} files in ${summary.duration_ms}ms)`
        pushSseEvent({
          event_type: 'index_completed',
          repo_id: summary.repo_id,
          risk_level: 'LOW',
          summary: `Indexed ${summary.files_indexed} files (${summary.files_skipped} skipped) in ${summary.duration_ms}ms.`,
        })
      } else {
        await new Promise((r) => setTimeout(r, 180))
        const derivedId =
          repoId?.trim() ||
          trimmed.replace(/\\/g, '/').split('/').filter(Boolean).pop() ||
          DEMO_GRAPH_SNAPSHOT.repo_id
        snapshot.value = { ...structuredClone(DEMO_GRAPH_SNAPSHOT), repo_id: derivedId }
        architectureReport.value = buildLocalArchitecture(snapshot.value)
        umlDiagramModel.value = architectureReport.value.umlUseCase
        statusBanner.value = `Demo indexed "${derivedId}" (${snapshot.value.nodes.length} symbols)`
        await refreshRepos()
      }
    } finally {
      isAnalyzing.value = false
    }
  }

  async function selectRepository(repoId: string): Promise<void> {
    const trimmed = repoId.trim()
    if (!trimmed) return
    explorerData.value = null
    backendFlows.value = null
    umlDiagramModel.value = null
    if (connectionMode.value !== 'live') {
      snapshot.value = { ...structuredClone(DEMO_GRAPH_SNAPSHOT), repo_id: trimmed }
      architectureReport.value = buildLocalArchitecture(snapshot.value)
      umlDiagramModel.value = architectureReport.value.umlUseCase
      clearAllFocus()
      return
    }
    isLoadingGraph.value = true
    try {
      const liveSnap = await vgClient.fetchGraph(trimmed, viewportMaxNodes.value, { compact: true })
      snapshot.value = liveSnap
      if (!availableRepos.value.includes(liveSnap.repo_id)) {
        availableRepos.value.push(liveSnap.repo_id)
      }
      clearAllFocus()
      resetFilters()
      await Promise.allSettled([
        refreshExplorer(),
        refreshFlows(),
        refreshPdgAndTaint(),
        refreshArchitecture(),
        refreshUseCaseDiagram(),
        refreshTasks(),
      ])
    } finally {
      isLoadingGraph.value = false
    }
  }

  async function openRepoInView(repoId: string, view: StudioViewTab): Promise<void> {
    if (repoId !== snapshot.value.repo_id) {
      await selectRepository(repoId)
    }
    activeView.value = view
  }

  async function reindexRepository(repoId: string, pdg = false): Promise<void> {
    if (connectionMode.value !== 'live') return
    isReindexingRepo.value = repoId
    try {
      const summary = await vgClient.reindexRepo(repoId, { incremental: true, pdg })
      statusBanner.value = `Re-indexed ${summary.repo_id} (${summary.files_indexed} files in ${summary.duration_ms}ms)`
      await refreshRepos()
      if (repoId === snapshot.value.repo_id) {
        await selectRepository(repoId)
      }
    } finally {
      isReindexingRepo.value = null
    }
  }

  async function deleteRepository(repoId: string): Promise<void> {
    if (connectionMode.value !== 'live') return
    isDeletingRepo.value = repoId
    try {
      await vgClient.deleteRepo(repoId)
      availableRepos.value = availableRepos.value.filter((r) => r !== repoId)
      repoInfos.value = repoInfos.value.filter((r) => r.repo_id !== repoId)
      statusBanner.value = `Removed repository "${repoId}"`
      if (snapshot.value.repo_id === repoId && availableRepos.value.length > 0) {
        await selectRepository(availableRepos.value[0]!)
      }
    } finally {
      isDeletingRepo.value = null
    }
  }

  // ── PDG, Taint, Git Changes, Stacktrace, Rename, Architecture, Tasks, MCP ───
  async function refreshPdgAndTaint(): Promise<void> {
    isLoadingPdg.value = true
    try {
      if (connectionMode.value === 'live') {
        const [ov, taint] = await Promise.all([
          vgClient.fetchPdgOverview(snapshot.value.repo_id).catch(() => null),
          vgClient.explainTaint({ repo_id: snapshot.value.repo_id, limit: 50 }).catch(() => null),
        ])
        pdgOverview.value = ov
        taintReport.value = taint
      } else {
        pdgOverview.value = structuredClone(DEMO_PDG_OVERVIEW)
        taintReport.value = structuredClone(DEMO_TAINT_REPORT)
      }
    } finally {
      isLoadingPdg.value = false
    }
  }

  async function runPdgQuery(target: string, mode: PdgQueryMode = 'controls'): Promise<void> {
    isLoadingPdg.value = true
    try {
      if (connectionMode.value === 'live') {
        pdgQueryReport.value = await vgClient.queryPdg({
          repo_id: snapshot.value.repo_id,
          target,
          mode,
          limit: 120,
        })
      } else {
        pdgQueryReport.value = buildDemoPdgQuery(target, mode)
      }
    } catch {
      pdgQueryReport.value = buildDemoPdgQuery(target, mode)
    } finally {
      isLoadingPdg.value = false
    }
  }

  async function runPdgImpact(target: string, line?: number, maxDepth = 3): Promise<void> {
    isLoadingPdg.value = true
    try {
      if (connectionMode.value === 'live') {
        pdgImpactReport.value = await vgClient.fetchPdgImpact({
          repo_id: snapshot.value.repo_id,
          target,
          line,
          max_depth: maxDepth,
        })
      } else {
        pdgImpactReport.value = buildDemoPdgImpact(target, line)
      }
    } catch {
      pdgImpactReport.value = buildDemoPdgImpact(target, line)
    } finally {
      isLoadingPdg.value = false
    }
  }

  async function runTaintExplain(target?: string, sinkKind?: SinkKind): Promise<void> {
    isLoadingPdg.value = true
    try {
      if (connectionMode.value === 'live') {
        taintReport.value = await vgClient.explainTaint({
          repo_id: snapshot.value.repo_id,
          target,
          sink_kind: sinkKind,
          limit: 50,
        })
      } else {
        const base = structuredClone(DEMO_TAINT_REPORT)
        const q = target?.trim().toLowerCase()
        base.findings = base.findings.filter((f) => {
          if (sinkKind && f.sink_kind !== sinkKind) return false
          if (!q) return true
          return (
            f.function_name.toLowerCase().includes(q) ||
            f.file_path.toLowerCase().includes(q) ||
            f.sink_name.toLowerCase().includes(q) ||
            f.source_name.toLowerCase().includes(q)
          )
        })
        base.total_findings = base.findings.length
        taintReport.value = base
      }
    } catch {
      taintReport.value = structuredClone(DEMO_TAINT_REPORT)
    } finally {
      isLoadingPdg.value = false
    }
  }

  async function evaluateGitChanges(
    changedFiles: string[],
    baseRef = 'main',
    headRef = 'HEAD',
    applyImpactOverlay = true,
  ): Promise<void> {
    try {
      if (connectionMode.value === 'live') {
        changeReport.value = await vgClient.detectChanges({
          repo_id: snapshot.value.repo_id,
          base_ref: baseRef,
          head_ref: headRef,
          changed_files: changedFiles,
        })
      } else {
        changeReport.value = computeLocalChanges(snapshot.value, changedFiles)
      }
    } catch {
      changeReport.value = computeLocalChanges(snapshot.value, changedFiles)
    }
    if (applyImpactOverlay && changeReport.value?.impact) {
      impactReport.value = changeReport.value.impact
    }
  }

  async function explainStacktrace(
    stacktrace?: string,
    errorMessage?: string,
    selectTopRoot = true,
  ): Promise<void> {
    const trace = stacktrace ?? failureStacktrace.value
    failureStacktrace.value = trace
    try {
      if (connectionMode.value === 'live') {
        failureReport.value = await vgClient.explainFailure({
          repo_id: snapshot.value.repo_id,
          stacktrace: trace,
          error_message: errorMessage,
        })
      } else {
        failureReport.value = computeLocalFailurePath(snapshot.value, trace, errorMessage)
      }
    } catch {
      failureReport.value = computeLocalFailurePath(snapshot.value, trace, errorMessage)
    }
    if (selectTopRoot) {
      const topRoot = failureReport.value?.root_cause_candidates[0]
      if (topRoot) {
        await selectNode(topRoot.id, false)
      }
    }
  }

  async function generateRenamePlan(newName: string): Promise<void> {
    const sym = selectedNode.value
    if (!sym || !newName.trim()) return
    try {
      if (connectionMode.value === 'live') {
        renamePlan.value = await vgClient.planRename({
          repo_id: snapshot.value.repo_id,
          symbol: sym.id,
          new_name: newName.trim(),
          file_path: sym.file_path,
        })
      } else {
        renamePlan.value = computeLocalRenamePlan(snapshot.value, sym.id, newName.trim())
      }
    } catch {
      renamePlan.value = computeLocalRenamePlan(snapshot.value, sym.id, newName.trim())
    }
  }

  async function triggerN8nWorkflowSimulation(
    workflowTitle: string,
    targetFile: string,
  ): Promise<{ riskLevel: RiskLevel; blastCount: number }> {
    if (connectionMode.value === 'live') {
      try {
        const res = await vgClient.triggerGitWebhook({
          repo_id: snapshot.value.repo_id,
          changed_files: [targetFile],
          ref: 'refs/pull/512/head',
        })
        pushSseEvent({
          event_type: res.event_type || 'blast_radius_alert',
          repo_id: res.repo_id,
          risk_level: res.risk_level,
          summary: `[n8n: ${workflowTitle}] ${res.risk_level} risk (${res.blast_radius_count} impacted).`,
        })
        return { riskLevel: res.risk_level, blastCount: res.blast_radius_count }
      } catch {
        // fallback below
      }
    }
    const diff = computeLocalChanges(snapshot.value, [targetFile])
    impactReport.value = diff.impact
    pushSseEvent({
      event_type: 'blast_radius_alert',
      repo_id: snapshot.value.repo_id,
      risk_level: diff.impact.risk_level,
      summary: `[n8n: ${workflowTitle}] ${diff.impact.risk_level} (${diff.impact.blast_radius_count} dependents).`,
    })
    return { riskLevel: diff.impact.risk_level, blastCount: diff.impact.blast_radius_count }
  }

  function buildLocalArchitecture(snap: GraphSnapshot): ArchitectureReport {
    const layerBuckets = new Map<string, SymbolNode[]>()
    const idToLayer = new Map<string, string>()

    for (const node of snap.nodes) {
      if (node.kind === 'file') continue
      const layer = classifyArchitecturalLayer(node)
      idToLayer.set(node.id, layer)
      const list = layerBuckets.get(layer) ?? []
      list.push(node)
      layerBuckets.set(layer, list)
    }

    const layerFlows: Record<string, number> = {}
    for (const edge of snap.edges) {
      const fromLayer = idToLayer.get(edge.source_id)
      const toLayer = idToLayer.get(edge.target_id)
      if (!fromLayer || !toLayer || fromLayer === toLayer) continue
      const key = `${fromLayer} -> ${toLayer}`
      layerFlows[key] = (layerFlows[key] ?? 0) + 1
    }

    const layers = Array.from(layerBuckets.entries())
      .sort((a, b) => b[1].length - a[1].length)
      .map(([name, nodes]) => ({
        name,
        count: nodes.length,
        examples: nodes.slice(0, 4).map((n) => n.name),
      }))

    const nonFileCount = snap.nodes.filter((n) => n.kind !== 'file').length
    const umlUseCase = buildClientUmlUseCaseModel(snap)

    return {
      projectId: snap.repo_id,
      repo_id: snap.repo_id,
      summaryCounts: {
        symbols: nonFileCount,
        edges: snap.edges.length,
        clusters: snap.clusters.length,
        processes: snap.processes.length,
        languages: Object.keys(snap.language_breakdown).length,
      },
      layers,
      layerFlows,
      patterns: {
        architecture: snap.clusters.length > 2 ? 'Modular Polyglot CPG' : 'Layered Service',
      },
      namingConventions: {
        endpoints: 'Controller / Handler / Router',
        persistence: 'Repository / Store / Model',
      },
      clusters: snap.clusters,
      processes: snap.processes,
      languageBreakdown: snap.language_breakdown,
      umlUseCase,
      warnings: umlUseCase.warnings ?? [],
    }
  }

  async function refreshArchitecture(): Promise<void> {
    isLoadingArchitecture.value = true
    try {
      if (connectionMode.value === 'live') {
        const liveArch = await vgClient.fetchArchitecture(snapshot.value.repo_id)
        const hasElements =
          liveArch.umlUseCase.useCases.length > 0 || liveArch.umlUseCase.actors.length > 0
        const hasViews = (liveArch.umlUseCase.views?.length ?? 0) > 0
        const umlUseCase =
          hasElements && hasViews
            ? liveArch.umlUseCase
            : buildClientUmlUseCaseModel(snapshot.value, liveArch)
        architectureReport.value = { ...liveArch, umlUseCase }
        if (!umlDiagramModel.value) umlDiagramModel.value = umlUseCase
        return
      }
      architectureReport.value = buildLocalArchitecture(snapshot.value)
      if (!umlDiagramModel.value) umlDiagramModel.value = architectureReport.value.umlUseCase
    } catch {
      architectureReport.value = buildLocalArchitecture(snapshot.value)
      if (!umlDiagramModel.value) umlDiagramModel.value = architectureReport.value.umlUseCase
    } finally {
      isLoadingArchitecture.value = false
    }
  }

  async function refreshTasks(): Promise<void> {
    if (connectionMode.value !== 'live') return
    try {
      const remote = await vgClient.fetchTasks(snapshot.value.repo_id)
      if (remote.tasks.length > 0 || remote.events.length > 0) {
        tasksDag.value = remote
      }
    } catch {
      // keep existing
    }
  }

  async function runTaskDagAction(payload: Record<string, unknown>): Promise<TaskDagSnapshot> {
    if (connectionMode.value === 'live') {
      try {
        const res = await vgClient.postTaskAction({ repo_id: snapshot.value.repo_id, ...payload })
        if (res.tasks.length > 0 || res.events.length > 0) {
          tasksDag.value = { tasks: res.tasks, events: res.events }
          return tasksDag.value
        }
        await refreshTasks()
        return tasksDag.value
      } catch {
        // fallback below
      }
    }
    tasksDag.value = applyLocalTaskDagAction(tasksDag.value, payload)
    return tasksDag.value
  }

  async function invokeMcpTool(
    toolName: string,
    rawArgs: Record<string, unknown> = {},
  ): Promise<{ mode: 'live' | 'demo'; tool: string; durationMs: number; payload: unknown }> {
    const t0 = performance.now()
    if (connectionMode.value === 'live') {
      try {
        const rpc = await vgClient.callMcpTool(toolName, {
          repo_id: snapshot.value.repo_id,
          projectId: snapshot.value.repo_id,
          ...rawArgs,
        })
        if (!rpc.error) {
          const textPayload = rpc.result?.content?.[0]?.text
          let parsed: unknown = rpc.result?.structuredContent ?? textPayload ?? rpc.result
          if (!rpc.result?.structuredContent && typeof textPayload === 'string') {
            try {
              parsed = JSON.parse(textPayload)
            } catch {
              parsed = textPayload
            }
          }
          return {
            mode: 'live',
            tool: toolName,
            durationMs: Math.max(1, Math.round(performance.now() - t0)),
            payload: parsed,
          }
        }
      } catch {
        // fallback below
      }
    }

    const symTarget = String(
      rawArgs.target ?? rawArgs.symbol ?? selectedNode.value?.qualified_name ?? 'commitAtomicJournal',
    )
    let payload: unknown
    if (toolName.includes('impact')) {
      payload = computeLocalImpact(snapshot.value, symTarget, 'upstream', 3)
    } else if (toolName.includes('query') || toolName.includes('search')) {
      payload = computeLocalQuery(snapshot.value, String(rawArgs.query ?? symTarget), 10)
    } else if (toolName.includes('architecture')) {
      payload = architectureReport.value ?? buildLocalArchitecture(snapshot.value)
    } else {
      payload = { repo_id: snapshot.value.repo_id, tool: toolName, nodes: snapshot.value.nodes.length }
    }
    return {
      mode: 'demo',
      tool: toolName,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
      payload,
    }
  }

  function emitOpenInEditor(target: {
    file_path: string
    start_line?: number | null
    end_line?: number | null
    name?: string
  }): boolean {
    if (!target.file_path) return false
    const payload = {
      repoId: snapshot.value.repo_id,
      filePath: target.file_path,
      startLine: target.start_line ?? undefined,
      endLine: target.end_line ?? undefined,
      symbolName: target.name,
    }
    return postToHost('VIBEGRAPH_OPEN_IN_EDITOR', payload)
  }

  function emitAskAiAboutNode(node: SymbolNode): boolean {
    const rep = impactReport.value
    const matchesTarget =
      rep &&
      (rep.target === node.id ||
        rep.target === node.name ||
        rep.target_symbols.some((s) => s.id === node.id))
    const impactLine =
      matchesTarget && rep
        ? ` Blast radius: ${rep.risk_level} (${rep.blast_radius_count} impacted across ${rep.affected_files.length} files).`
        : ''
    return postToHost('VIBEGRAPH_ASK_AI', {
      repoId: snapshot.value.repo_id,
      prompt: `Explain ${node.kind} ${node.qualified_name} (${node.file_path}:${node.start_line}) and its dependencies.${impactLine}`,
      context: {
        nodeId: node.id,
        qualifiedName: node.qualified_name,
        filePath: node.file_path,
        startLine: node.start_line || 1,
        kind: node.kind,
        riskLevel: matchesTarget ? rep?.risk_level : undefined,
        affectedCount: matchesTarget ? rep?.blast_radius_count : undefined,
      },
    })
  }

  function resolveNodeForDeepLink(query: {
    nodeId?: string | null
    symbol?: string | null
    filePath?: string | null
    line?: number | null
  }): SymbolNode | null {
    const nodes = snapshot.value.nodes
    if (query.nodeId) {
      const byId = nodes.find((n) => n.id === query.nodeId)
      if (byId) return byId
    }
    const sym = (query.symbol ?? query.nodeId ?? '').trim().toLowerCase()
    if (sym) {
      const exact = nodes.find(
        (n) =>
          n.qualified_name.toLowerCase() === sym || n.name.toLowerCase() === sym,
      )
      if (exact) return exact
      const partial = nodes.find(
        (n) =>
          n.qualified_name.toLowerCase().includes(sym) || n.name.toLowerCase().includes(sym),
      )
      if (partial) return partial
    }
    if (query.filePath) {
      const norm = query.filePath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
      const fileNodes = nodes.filter((n) => {
        const p = n.file_path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
        return p === norm || p.endsWith(`/${norm}`)
      })
      if (fileNodes.length > 0) {
        if (query.line && query.line > 0) {
          const line = query.line
          const covering = fileNodes
            .filter((n) => n.kind !== 'file' && n.start_line <= line && (n.end_line || n.start_line) >= line)
            .sort((a, b) => (a.end_line - a.start_line) - (b.end_line - b.start_line))
          if (covering[0]) return covering[0]
          const nearest = [...fileNodes].sort(
            (a, b) => Math.abs((a.start_line || 1) - line) - Math.abs((b.start_line || 1) - line),
          )
          if (nearest[0]) return nearest[0]
        }
        return fileNodes.find((n) => n.kind !== 'file') ?? fileNodes[0]!
      }
    }
    return null
  }

  async function handleEmbedNavigate(payload: EmbedNavigatePayload): Promise<void> {
    if (payload.view) activeView.value = payload.view
    if (payload.diagramMode) embedDiagramPreference.value = payload.diagramMode

    if (payload.flowId) {
      const targetFlow = unifiedFlows.value.find(
        (f) => f.id === payload.flowId || f.routePath === payload.flowId,
      )
      if (targetFlow) {
        activeView.value = 'graph'
        selectFlow(targetFlow)
        return
      }
    }

    const matched = resolveNodeForDeepLink({
      nodeId: payload.nodeId,
      symbol: payload.symbol,
      filePath: payload.filePath,
      line: payload.line,
    })
    if (matched) {
      if (payload.runImpact) {
        if (payload.runImpact.depth) {
          impactMaxDepth.value = Math.max(1, Math.min(5, payload.runImpact.depth))
        }
        if (payload.runImpact.direction) impactDirection.value = payload.runImpact.direction
        if (payload.runImpact.profile) impactProfile.value = payload.runImpact.profile
      }
      await selectNode(matched.id, Boolean(payload.runImpact), {
        panToNode: true,
        openDock: true,
      })
    }
  }

  async function applyDeepLink(params: EmbedDeepLinkParams = parseEmbedDeepLink()): Promise<void> {
    embedMode.value = params.embed
    embedChrome.value = params.chrome
    if (params.theme) setTheme(params.theme)
    if (params.view) activeView.value = params.view
    if (params.diagram) embedDiagramPreference.value = params.diagram
    if (params.depth) impactMaxDepth.value = params.depth
    if (params.direction) impactDirection.value = params.direction
    if (params.profile) impactProfile.value = params.profile

    if (params.repo && params.repo !== snapshot.value.repo_id) {
      await selectRepository(params.repo)
    }

    const impactTarget = params.impact
    if (params.flow || params.node || params.file || impactTarget) {
      await handleEmbedNavigate({
        view: params.view ?? 'graph',
        diagramMode: params.diagram ?? undefined,
        nodeId: params.node ?? impactTarget,
        symbol: params.node ?? impactTarget,
        filePath: params.file,
        line: params.line,
        flowId: params.flow,
        runImpact: impactTarget
          ? {
              depth: params.depth ?? undefined,
              direction: params.direction ?? undefined,
              profile: params.profile ?? undefined,
            }
          : null,
      })
    }
  }

  function initEmbedBridge(): void {
    const params = parseEmbedDeepLink()
    embedMode.value = params.embed
    embedChrome.value = params.chrome
    if (params.theme) setTheme(params.theme)
    if (params.view) activeView.value = params.view
    if (params.diagram) embedDiagramPreference.value = params.diagram

    if (!detachVisibilityListener && typeof document !== 'undefined') {
      const onVis = () => {
        if (document.visibilityState === 'hidden') {
          embedVisible.value = false
        } else {
          embedVisible.value = true
        }
      }
      document.addEventListener('visibilitychange', onVis)
      detachVisibilityListener = () => document.removeEventListener('visibilitychange', onVis)
    }

    if (detachEmbedBridge) return
    detachEmbedBridge = attachEmbedBridge({
      onHandshakeInit(payload) {
        bridgeConnected.value = true
        if (payload.theme) setTheme(payload.theme)
        if (payload.chrome) embedChrome.value = payload.chrome
        if (payload.repoId && payload.repoId !== snapshot.value.repo_id) {
          void selectRepository(payload.repoId)
        }
        postToHost('VIBEGRAPH_HANDSHAKE_ACK', {
          status: 'ready',
          activeRepoId: snapshot.value.repo_id,
          activeView: activeView.value,
          nodeCount: snapshot.value.nodes.length,
          edgeCount: snapshot.value.edges.length,
        })
      },
      onSetTheme(payload) {
        setTheme(payload.theme)
      },
      onSetVisibility(visible) {
        embedVisible.value = visible
      },
      onSetRepo(payload) {
        if (payload.repoId && payload.repoId !== snapshot.value.repo_id) {
          if (
            payload.autoAnalyzeIfMissing &&
            payload.workspacePath &&
            !availableRepos.value.includes(payload.repoId)
          ) {
            void analyzeRepositoryPath(payload.workspacePath, payload.repoId, true, false)
          } else {
            void selectRepository(payload.repoId)
          }
        }
      },
      onNavigate(payload) {
        void handleEmbedNavigate(payload)
      },
      onFilesChanged(payload) {
        const targetRepo = payload.repoId || snapshot.value.repo_id
        if (!targetRepo || connectionMode.value !== 'live') return
        void vgClient
          .syncFiles(targetRepo, payload.changedFiles, payload.removedFiles ?? [])
          .then((ok) => {
            if (ok && targetRepo === snapshot.value.repo_id) {
              void selectRepository(targetRepo)
            }
          })
      },
    })

    if (embedMode.value) {
      const sent = postToHost('VIBEGRAPH_READY', {
        activeRepoId: snapshot.value.repo_id,
        activeView: activeView.value,
        nodeCount: snapshot.value.nodes.length,
        edgeCount: snapshot.value.edges.length,
      })
      if (sent) bridgeConnected.value = true
    }
  }

  function disposeEmbedBridge(): void {
    detachEmbedBridge?.()
    detachEmbedBridge = null
    detachVisibilityListener?.()
    detachVisibilityListener = null
  }

  async function bootstrap(): Promise<void> {
    const deepLink = parseEmbedDeepLink()
    const connected = await connectServer()
    if (connected) {
      await executeHybridQuery('')
    } else {
      symbolContext.value = null
      queryResponse.value = computeLocalQuery(snapshot.value, '', 8)
      architectureReport.value = buildLocalArchitecture(snapshot.value)
      umlDiagramModel.value = architectureReport.value.umlUseCase
    }
    if (
      deepLink.repo ||
      deepLink.node ||
      deepLink.file ||
      deepLink.flow ||
      deepLink.impact ||
      deepLink.view ||
      deepLink.diagram
    ) {
      await applyDeepLink(deepLink)
    }
    if (embedMode.value) {
      postToHost('VIBEGRAPH_READY', {
        activeRepoId: snapshot.value.repo_id,
        activeView: activeView.value,
        nodeCount: snapshot.value.nodes.length,
        edgeCount: snapshot.value.edges.length,
      })
    }
  }

  return {
    theme,
    setTheme,
    toggleTheme,
    serverUrl,
    apiKey,
    connectionMode,
    serverVersion,
    serverLatencyMs,
    serverRssMb,
    viewportMaxNodes,
    sseConnected,
    mcpReachable,
    mcpLatencyMs,
    mcpLiveTools,
    availableRepos,
    repoInfos,
    statusBanner,
    activeView,
    dashboardTab,
    activeSidebarTab,
    sidebarWidth,
    setSidebarWidth,
    leftRailOpen,
    rightDockOpen,
    showIndexModal,
    showServerModal,
    embedMode,
    embedChrome,
    embedVisible,
    bridgeConnected,
    embedDiagramPreference,
    toggleLeftRail,
    toggleRightDock,
    snapshot,
    explorerData,
    backendFlows,
    architectureReport,
    umlDiagramMode,
    umlDiagramModel,
    canvasMode,
    userPinnedCanvasMode,
    setCanvasMode,
    graphLayoutMode,
    setGraphLayoutMode,
    cycleGraphLayoutMode,
    elkDirection,
    elkGroupBy,
    graphScope,
    localGraphHops,
    graphFilterText,
    languageFilter,
    kindFilter,
    hiddenNodeTypes,
    hiddenEdgeTypes,
    hideIsolatedNodes,
    hideFileNodes,
    hideOrphans: hideIsolatedNodes,
    colorMode,
    showClusterHulls,
    showEdgeLabels,
    showNodeKindOnEdges,
    showEdgeKindSuffix: showNodeKindOnEdges,
    showArrows,
    showCurvedEdges,
    flowPulseEnabled,
    nodeSizeScale,
    linkThicknessScale,
    textFadeThreshold,
    alwaysShowLabels,
    physicsSleeping,
    selectedNodeId,
    hoveredNodeId,
    canvasFocusActive,
    focusTriggerSeq,
    relayoutTriggerSeq,
    hoveredRelation,
    pinnedRelation,
    highlightedNodeKinds,
    activeClusterId,
    activeProcessId,
    activeProcessStepIndex,
    activeFlowId,
    activeFlowStepIndex,
    sourceViewerNode,
    symbolContext,
    impactReport,
    impactDirection,
    impactMaxDepth,
    impactProfile,
    impactMinConfidence,
    searchQuery,
    queryResponse,
    changeReport,
    failureStacktrace,
    failureReport,
    renamePlan,
    pdgOverview,
    pdgQueryReport,
    pdgImpactReport,
    taintReport,
    tasksDag,
    sseEvents,
    isAnalyzing,
    isLoadingGraph,
    isLoadingImpact,
    isLoadingContext,
    isLoadingQuery,
    isLoadingPdg,
    isLoadingArchitecture,
    isLoadingDiagram,
    isDeletingRepo,
    isReindexingRepo,
    nodeTypeStats,
    edgeTypeStats,
    hasActiveFilters,
    filteredNodes,
    filteredNodeIds,
    filteredEdges,
    selectedNode,
    activeCluster,
    activeProcess,
    unifiedFlows,
    activeFlowItem,
    languageBreakdownSorted,
    highlightedImpactMap,
    toggleNodeType,
    toggleEdgeType,
    showAllNodeTypes,
    showAllEdgeTypes,
    resetFilters,
    openSourceViewer,
    closeSourceViewer,
    setGraphScope,
    clearSelection,
    clearFlow,
    clearAllFocus,
    selectNode,
    selectFlow,
    focusFlowStep,
    stepFlow,
    focusProcess,
    stepProcess,
    focusCluster,
    refreshSelectedContext,
    runImpactSimulation,
    clearImpactOverlay,
    executeHybridQuery,
    analyzeRepositoryPath,
    selectRepository,
    openRepoInView,
    reindexRepository,
    deleteRepository,
    refreshRepos,
    refreshExplorer,
    refreshFlows,
    refreshUseCaseDiagram,
    refreshArchitecture,
    buildLocalArchitecture,
    refreshPdgAndTaint,
    runPdgQuery,
    runPdgImpact,
    runTaintExplain,
    evaluateGitChanges,
    explainStacktrace,
    generateRenamePlan,
    refreshTasks,
    runTaskDagAction,
    invokeMcpTool,
    triggerN8nWorkflowSimulation,
    syncMcpTools,
    connectServer,
    switchToDemoMode,
    pushSseEvent,
    emitOpenInEditor,
    emitAskAiAboutNode,
    applyDeepLink,
    handleEmbedNavigate,
    initEmbedBridge,
    disposeEmbedBridge,
    bootstrap,
  }
})
