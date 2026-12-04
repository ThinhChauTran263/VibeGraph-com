import Graph from 'graphology'
import {
  CLUSTER_COLORS,
  LANGUAGE_CATALOG,
  SYMBOL_KIND_COLORS,
  type CanvasColorMode,
  type FunctionalCluster,
  type RelationEdge,
  type RelationKind,
  type StudioTheme,
  type SymbolKind,
  type SymbolNode,
} from '@/types/vibegraph'
import {
  getCanvasThemePalette,
  RELATION_EDGE_COLORS,
  SIGMA_EDGE_SIZE,
  SIGMA_MAX_SCREEN_SIZE,
  SIGMA_MIN_SCREEN_SIZE,
  SYMBOL_LAYOUT_VAL,
} from './constants'

export function layoutValToScreenSize(layoutVal: number): number {
  const t = Math.max(0, Math.min(1, (layoutVal - 6) / 10))
  return Math.round((SIGMA_MIN_SCREEN_SIZE + t * (SIGMA_MAX_SCREEN_SIZE - SIGMA_MIN_SCREEN_SIZE)) * 100) / 100
}

export function formatCanvasNodeLabel(name: string, maxLen = 36): string {
  const clean = (name ?? '').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`
}

export interface SigmaNodeAttributes {
  label: string
  x: number
  y: number
  targetX?: number
  targetY?: number
  size: number
  baseSize: number
  layoutVal: number
  color: string
  type: string
  nodeType: SymbolKind
  language: string
  clusterId: string
  fullName: string
  filePath: string
  lineNumber: number
  degree: number
}

export interface SigmaEdgeAttributes {
  label: string
  color: string
  labelColor: string
  size: number
  edgeType: RelationKind
  curvature: number
  type: 'curvedArrow' | 'curve' | 'line' | 'arrow'
}

export interface GraphAdapterOptions {
  colorMode: CanvasColorMode
  theme: StudioTheme
  showArrows?: boolean
  curvedEdges?: boolean
  impactMap?: Map<string, { depth: number; confidence: number }>
  nodeSizeScale?: number
}

const EDGE_PRIORITY: Partial<Record<RelationKind, number>> = {
  step_in_flow: 12,
  handles_route: 11,
  calls: 10,
  extends: 9,
  implements: 8,
  overrides: 7,
  injects: 6,
  instantiates: 5,
  imports: 4,
  returns: 3,
  parameter_type: 2,
  type_of: 2,
  reads: 2,
  writes: 2,
  throws: 1,
  catches: 1,
  defines: 1,
  contains: 1,
}

const LAYER_BAND_OFFSET: Partial<Record<SymbolKind, number>> = {
  route: -110,
  package: -80,
  module: -60,
  namespace: -60,
  class: 0,
  interface: -20,
  struct: 20,
  trait: -20,
  enum: 40,
  method: 35,
  function: 35,
  constructor: 55,
  field: 85,
  property: 85,
  constant: 95,
  variable: 100,
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

function seededUnit(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967295
}

/**
 * Deterministic architectural + phyllotaxis non-circular seeding.
 *
 * Groups clusters onto a spacious horizontal-first grid rather than a ring,
 * and offsets each symbol vertically by semantic layer band + golden-angle
 * phyllotaxis so force simulations never collapse into a circular hub ball.
 */
export function computeNonCircularSeed(
  nodes: SymbolNode[],
  clusters: FunctionalCluster[],
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>()
  if (nodes.length === 0) return positions

  const clusterOrder = new Map<string, number>()
  clusters.forEach((c, idx) => clusterOrder.set(c.cluster_id, idx))

  const orderedClusters: string[] = []
  for (const n of nodes) {
    const cid = n.cluster_id || '__unclustered__'
    if (!orderedClusters.includes(cid)) orderedClusters.push(cid)
  }
  orderedClusters.sort((a, b) => {
    const ia = clusterOrder.get(a) ?? Number.MAX_SAFE_INTEGER
    const ib = clusterOrder.get(b) ?? Number.MAX_SAFE_INTEGER
    if (ia !== ib) return ia - ib
    return a.localeCompare(b)
  })

  const cols = Math.max(2, Math.ceil(Math.sqrt(orderedClusters.length * 1.35)))
  const rows = Math.max(1, Math.ceil(orderedClusters.length / cols))
  const colSpacing = 720
  const rowSpacing = 560

  const clusterCenters = new Map<string, { cx: number; cy: number }>()
  orderedClusters.forEach((cid, idx) => {
    const col = idx % cols
    const row = Math.floor(idx / cols)
    // Stagger odd rows horizontally to eliminate rigid grid alignment corridors.
    const staggerX = row % 2 === 1 ? colSpacing * 0.24 : 0
    const cx = (col - (cols - 1) / 2) * colSpacing + staggerX
    const cy = (row - (rows - 1) / 2) * rowSpacing
    clusterCenters.set(cid, { cx, cy })
  })

  const membersByCluster = new Map<string, SymbolNode[]>()
  for (const n of nodes) {
    const cid = n.cluster_id || '__unclustered__'
    const list = membersByCluster.get(cid) ?? []
    list.push(n)
    membersByCluster.set(cid, list)
  }

  for (const [cid, list] of membersByCluster) {
    const center = clusterCenters.get(cid) ?? { cx: 0, cy: 0 }
    const sorted = [...list].sort((a, b) => a.qualified_name.localeCompare(b.qualified_name))
    sorted.forEach((node, idx) => {
      const theta = idx * GOLDEN_ANGLE + seededUnit(node.id) * 0.35
      const stepR = 60 * Math.sqrt(idx + 1)
      const layerY = LAYER_BAND_OFFSET[node.kind] ?? 0
      positions.set(node.id, {
        x: center.cx + Math.cos(theta) * stepR * 1.38,
        y: center.cy + Math.sin(theta) * stepR * 0.8 + layerY * 0.65,
      })
    })
  }

  return positions
}

export function resolveSymbolColor(
  node: SymbolNode,
  clusters: FunctionalCluster[],
  options: Pick<GraphAdapterOptions, 'colorMode' | 'theme' | 'impactMap'>,
): string {
  const impactEntry = options.impactMap?.get(node.id)
  if (options.colorMode === 'risk' || (options.impactMap && options.impactMap.size > 0)) {
    if (impactEntry) {
      if (impactEntry.depth === 0) return options.theme === 'light' ? '#1F6C9F' : '#7C96AB'
      if (impactEntry.depth === 1) return '#C95858'
      if (impactEntry.depth === 2) return '#D97757'
      return '#C89B54'
    }
    if (options.colorMode === 'risk') {
      return options.theme === 'light' ? '#A8A29E' : '#57534E'
    }
  }

  if (options.colorMode === 'language') {
    return LANGUAGE_CATALOG[node.language]?.color ?? '#7C96AB'
  }

  if (options.colorMode === 'kind') {
    return SYMBOL_KIND_COLORS[node.kind] ?? '#7C96AB'
  }

  if (node.cluster_id) {
    const idx = clusters.findIndex((c) => c.cluster_id === node.cluster_id)
    if (idx >= 0) {
      return CLUSTER_COLORS[idx % CLUSTER_COLORS.length] ?? '#D97757'
    }
  }

  return LANGUAGE_CATALOG[node.language]?.color ?? '#D97757'
}

import { classifyArchitecturalLayer } from './layerClassifier'

export { classifyArchitecturalLayer }

export function snapshotToGraphology(
  nodes: SymbolNode[],
  edges: RelationEdge[],
  clusters: FunctionalCluster[],
  options: GraphAdapterOptions,
): Graph {
  const graph = new Graph({ multi: false, type: 'directed' })
  const palette = getCanvasThemePalette(options.theme)
  const seeds = computeNonCircularSeed(nodes, clusters)
  const sizeScale = options.nodeSizeScale ?? 1.0

  const degreeMap = new Map<string, number>()
  for (const e of edges) {
    if (e.source_id === e.target_id) continue
    degreeMap.set(e.source_id, (degreeMap.get(e.source_id) ?? 0) + 1)
    degreeMap.set(e.target_id, (degreeMap.get(e.target_id) ?? 0) + 1)
  }

  for (const node of nodes) {
    const pos = seeds.get(node.id) ?? { x: 0, y: 0 }
    const degree = degreeMap.get(node.id) ?? 0
    const baseVal = SYMBOL_LAYOUT_VAL[node.kind] ?? 8
    const layoutVal = Math.min(16, baseVal + Math.sqrt(degree) * 0.85)
    const baseSize = layoutValToScreenSize(layoutVal)
    const size = baseSize * sizeScale

    const attrs: SigmaNodeAttributes = {
      label: formatCanvasNodeLabel(node.name),
      x: pos.x,
      y: pos.y,
      targetX: pos.x,
      targetY: pos.y,
      size,
      baseSize,
      layoutVal,
      color: resolveSymbolColor(node, clusters, options),
      type: 'circle',
      nodeType: node.kind,
      language: node.language,
      clusterId: node.cluster_id ?? '',
      fullName: node.qualified_name,
      filePath: node.file_path,
      lineNumber: node.start_line,
      degree,
    }
    graph.addNode(node.id, attrs)
  }

  // Keep highest-priority directed edge per (source, target) pair; bidirectional pairs
  // get opposite curvatures so they bend cleanly without overlapping.
  const bestDirected = new Map<string, RelationEdge>()
  for (const edge of edges) {
    if (edge.source_id === edge.target_id) continue
    if (!graph.hasNode(edge.source_id) || !graph.hasNode(edge.target_id)) continue
    const dirKey = `${edge.source_id}\u0000${edge.target_id}`
    const existing = bestDirected.get(dirKey)
    const nextPri = EDGE_PRIORITY[edge.kind] ?? 0
    const prevPri = existing ? (EDGE_PRIORITY[existing.kind] ?? 0) : -1
    if (!existing || nextPri > prevPri) {
      bestDirected.set(dirKey, edge)
    }
  }

  const useCurves = options.curvedEdges !== false
  const showArrows = options.showArrows !== false
  const edgeProgramType: SigmaEdgeAttributes['type'] = useCurves
    ? showArrows
      ? 'curvedArrow'
      : 'curve'
    : showArrows
      ? 'arrow'
      : 'line'

  for (const [dirKey, edge] of bestDirected) {
    const hasReverse = bestDirected.has(`${edge.target_id}\u0000${edge.source_id}`)
    const edgeColor = RELATION_EDGE_COLORS[edge.kind] ?? palette.defaultEdge
    const edgeKey = `${edge.source_id}->${edge.target_id}::${edge.kind}`
    const curvature = hasReverse ? 0.26 : 0.16

    const attrs: SigmaEdgeAttributes = {
      label: edge.kind,
      color: edgeColor,
      labelColor: edgeColor,
      size: SIGMA_EDGE_SIZE,
      edgeType: edge.kind,
      curvature,
      type: edgeProgramType,
    }
    if (!graph.hasEdge(edgeKey)) {
      graph.addEdgeWithKey(edgeKey, edge.source_id, edge.target_id, attrs)
    }
    void dirKey
  }

  return graph
}
