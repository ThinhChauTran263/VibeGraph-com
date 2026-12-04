/**
 * Core data structures and public engine contracts for VibeGraph's
 * high-scale WebGL2 + HiDPI Canvas2D graph engine (10k-20k+ nodes, non-FA2).
 */

export type GraphEngineTheme = 'dark' | 'light'

export type GraphColorMode = 'kind' | 'cluster' | 'language' | 'risk'

export type GraphLayoutMode =
  | 'organic'
  | 'obsidian'
  | 'cosmograph'
  | 'galaxy'
  | 'radial'
  | 'concentric'
  | 'layered'
  | 'chord'

export type GraphRendererMode = 'webgl2' | 'canvas2d' | 'headless'

/** Bitmask flags packed into Uint8Array per node / edge for O(1) GPU state uploads. */
export const NodeStateFlag = {
  NONE: 0,
  HIDDEN: 1 << 0,
  DIMMED: 1 << 1,
  FOREGROUND: 1 << 2,
  SELECTED: 1 << 3,
  HOVERED: 1 << 4,
  FLOW: 1 << 5,
  EXPLORER: 1 << 6,
  IMPACT: 1 << 7,
} as const

export const EdgeStateFlag = {
  NONE: 0,
  HIDDEN: 1 << 0,
  DIMMED: 1 << 1,
  FOREGROUND: 1 << 2,
  SELECTED: 1 << 3,
  FLOW: 1 << 4,
  IMPACT: 1 << 5,
} as const

/** Minimal symbol node shape accepted by the graph engine (compatible with SymbolNode). */
export interface GraphNodeInput {
  id: string
  name: string
  qualified_name?: string
  kind: string
  language?: string
  file_path?: string
  start_line?: number
  cluster_id?: string | null
  metadata?: Record<string, string>
}

/** Minimal relation edge shape accepted by the graph engine (compatible with RelationEdge). */
export interface GraphEdgeInput {
  id?: string
  source_id: string
  target_id: string
  kind: string
  confidence?: number
}

/** Minimal cluster shape accepted by the graph engine (compatible with FunctionalCluster). */
export interface GraphClusterInput {
  cluster_id: string
  label: string
  member_ids?: string[]
}

export interface ClusterTerritory {
  id: string
  label: string
  cx: number
  cy: number
  radius: number
  count: number
  colorHex: string
  /** Optional rounded-box half-extents for architectural module frames (e.g. Layered mode). */
  halfW?: number
  halfH?: number
  /** Optional radial sector span for perimeter directory arc labels (e.g. Chord / Edge Bundling). */
  startAngle?: number
  endAngle?: number
  outerRadius?: number
}

export interface LayoutMetrics {
  durationMs: number
  iterations: number
  overlapPairs: number
  minGapRatio: number
  minX: number
  maxX: number
  minY: number
  maxY: number
}

/**
 * Structure-of-Arrays (SoA) graph scene compiled once per repository snapshot.
 * Zero per-frame object allocations; CSR adjacency gives O(deg) 1-hop lookups.
 */
export interface GraphSceneData {
  nodeCount: number
  edgeCount: number
  nodeIds: string[]
  nodeIdToIndex: Map<string, number>
  nodeLabels: string[]
  nodeKinds: string[]
  nodeKindLabels: string[]
  nodeLanguages: string[]
  nodeFilePaths: string[]
  nodeClusterIds: string[]
  nodeDegrees: Uint32Array
  /** World-space positions & radii populated by the non-FA2 hierarchical layout worker. */
  posX: Float32Array
  posY: Float32Array
  worldRadius: Float32Array
  /** Compact edge arrays indexed 0..edgeCount-1 (self-loops stripped, bidirectional curved). */
  edgeKeys: string[]
  edgeSource: Uint32Array
  edgeTarget: Uint32Array
  edgeKinds: string[]
  edgeKindLabels: string[]
  edgeCurvature: Float32Array
  /** 1 when an edge belongs to a bidirectional/parallel pair between the same nodes, else 0. */
  edgeIsParallel: Uint8Array
  edgePriority: Uint8Array
  /** CSR undirected adjacency for O(deg) 1-hop spotlight and single-node drag updates. */
  adjOffset: Uint32Array
  adjNeighbor: Uint32Array
  adjEdge: Uint32Array
  clusters: ClusterTerritory[]
  clusterIndexById: Map<string, number>
  /** Active layout mode applied to posX/posY (enables Chord bundling & Cosmograph additive glow). */
  layoutMode?: GraphLayoutMode
  /**
   * Flat Holten (2006) cubic B-spline edge segments for Hierarchical Edge Bundling ('chord'):
   * 5 floats per segment `[x0, y0, x1, y1, edgeIdx]`.
   */
  bundledEdgeSegments?: Float32Array
}

export interface GraphRelationSpotlight {
  edgeId: string
  counterpartNodeId: string
}

export interface GraphVisualState {
  theme: GraphEngineTheme
  colorMode: GraphColorMode
  selectedNodeId: string | null
  hoveredNodeId: string | null
  /** Optional specific hovered relation from NodeDetail connections list. */
  hoveredRelation?: GraphRelationSpotlight | null
  /** Optional pinned relation from NodeDetail connections list. */
  pinnedRelation?: GraphRelationSpotlight | null
  /** Hide isolated degree-0 nodes (computed against visible edges). */
  hideIsolatedNodes?: boolean
  /** Hidden symbol kinds (normalized lowercase, e.g. 'field', 'file'). */
  hiddenNodeKinds: ReadonlySet<string>
  /** Hidden relation kinds (normalized lowercase, e.g. 'returns', 'imports'). */
  hiddenEdgeKinds: ReadonlySet<string>
  /** Optional explicit hidden node IDs (e.g. search/language filter). */
  hiddenNodeIds?: ReadonlySet<string>
  /** Optional Explorer highlighted node IDs (file or directory selection). */
  explorerHighlightIds?: ReadonlySet<string>
  /** Optional active cluster ID spotlight. */
  activeClusterId?: string | null
  /** Optional active execution flow step order: nodeId -> 1-based step index. */
  flowStepByNodeId?: ReadonlyMap<string, number>
  /** Optional explicit flow edge keys (`source->target` or edgeKey). */
  flowEdgeKeys?: ReadonlySet<string>
  /** Optional blast-radius depth map: nodeId -> depth (0=target, 1..N=impacted). */
  impactDepthByNodeId?: ReadonlyMap<string, number>
  /** Independent toggle for edge relation labels (e.g. CALLS, IMPORTS). */
  showEdgeLabels: boolean
  /** Independent toggle for target node kind on edges (e.g. Method, Class). */
  showNodeKindOnEdges: boolean
  showCurvedEdges: boolean
  showArrows: boolean
  showClusterHulls: boolean
  alwaysShowNodeLabels: boolean
  flowPulseEnabled: boolean
  nodeSizeScale: number
}

export interface CameraState {
  /** World-space X at viewport center. */
  x: number
  /** World-space Y at viewport center. */
  y: number
  /** CSS pixels per world unit. */
  zoom: number
}

export interface SafeViewportInsets {
  top: number
  bottom: number
  left: number
  right: number
}

export interface GraphQaMetrics {
  nodeCount: number
  edgeCount: number
  visibleNodes: number
  visibleEdges: number
  overlapPairs: number
  minGapRatio: number
  layoutMs: number
  layoutRunning: boolean
  lastFrameMs: number
  fps: number
  visibleLabels: number
  visibleEdgeLabels: number
  collidingLabels: number
  zoom: number
  rendererMode: GraphRendererMode
  layoutMode: GraphLayoutMode
}

export interface GraphEngineCallbacks {
  onNodeClick?: (nodeId: string) => void
  onNodeDoubleClick?: (nodeId: string) => void
  onStageClick?: () => void
  onNodeHover?: (nodeId: string | null) => void
  onCameraChange?: (camera: CameraState) => void
  onHighlightedKindsChange?: (kinds: Set<string>) => void
  onLayoutStateChange?: (state: {
    running: boolean
    algorithm: string
    elapsedMs?: number
    overlapCount?: number
  }) => void
  onLayoutSettled?: (metrics: LayoutMetrics) => void
  getSafeInsets?: () => SafeViewportInsets
}

export interface GraphEngineAPI {
  setGraph(
    nodes: readonly GraphNodeInput[],
    edges: readonly GraphEdgeInput[],
    clusters?: readonly GraphClusterInput[],
    options?: { preserveCamera?: boolean; useCache?: boolean; layoutMode?: GraphLayoutMode },
  ): void
  setLayoutMode(mode: GraphLayoutMode): void
  getLayoutMode(): GraphLayoutMode
  setVisualState(patch: Partial<GraphVisualState>): void
  recomputeLayout(): void
  clearPositionCache(): void
  zoomToFit(durationMs?: number): void
  zoomBy(factor: number, durationMs?: number): void
  focusNode(nodeId: string, durationMs?: number): void
  focusNodes(nodeIds: readonly string[], durationMs?: number): void
  getCamera(): CameraState
  getMetrics(): GraphQaMetrics
  setPaused(paused: boolean): void
  resize(): void
  dispose(): void
}
