/**
 * Structure-of-Arrays (SoA) graph scene compiler + CSR undirected adjacency builder.
 */
import { computeNodeWorldRadius } from './layout/clusterPartition'
import { formatEdgeKindLabel, formatNodeKindLabel, normalizeKindKey } from './palette'
import type {
  GraphClusterInput,
  GraphEdgeInput,
  GraphNodeInput,
  GraphSceneData,
} from './types'

export {
  createVisualBuffers,
  evaluateGraphVisualState,
  type EvaluatedVisualBuffers,
} from './visualEvaluator'

const EDGE_KIND_PRIORITY: Record<string, number> = {
  step_in_flow: 14,
  handles_route: 13,
  calls: 12,
  extends: 11,
  implements: 10,
  overrides: 9,
  has_method: 8,
  defines: 7,
  contains: 6,
  injects: 5,
  instantiates: 4,
  imports: 3,
  returns: 2,
  type_of: 2,
  parameter_type: 2,
  reads: 2,
  writes: 2,
  throws: 1,
  catches: 1,
}

export const SINGLE_CURVED_EDGE_CURVATURE = 0.095
export const PARALLEL_CURVED_EDGE_CURVATURE = 0.14
export const PARALLEL_STRAIGHT_EDGE_CURVATURE = 0.10
export const CHORD_INWARD_BUNDLING_FACTOR = 0.42

/**
 * Authentic Obsidian Graph View degree-scaled star radius:
 * Strong dynamic contrast (`4.8 + sqrt(deg) * 3.6`, clamped `[4.8..24.5]`) so high-degree
 * hubs pop unmistakably like bright stars while low-degree leaves stay delicate pinpoints.
 */
export function computeObsidianNodeRadius(degree: number): number {
  const safeDeg = Math.max(0, degree)
  return Math.max(4.8, Math.min(24.5, 4.8 + Math.sqrt(safeDeg) * 3.6))
}

/**
 * Resolves effective quadratic Bezier curvature for both WebGL2/Canvas2D and label overlay:
 * - Straight mode (`showCurvedEdges === false`): razor-sharp straight (`0`) for single edges,
 *   gentle `±0.10` separation ONLY for parallel/bidirectional multi-edges.
 * - Curved mode (`showCurvedEdges === true`): understated `0.095` architectural arc for single
 *   edges, smooth `±0.14` separation for parallel/bidirectional multi-edges.
 */
export function resolveEdgeCurvature(isParallel: boolean, showCurvedEdges: boolean): number {
  if (showCurvedEdges) {
    return isParallel ? PARALLEL_CURVED_EDGE_CURVATURE : SINGLE_CURVED_EDGE_CURVATURE
  }
  return isParallel ? PARALLEL_STRAIGHT_EDGE_CURVATURE : 0
}

/**
 * Computes exact inward-bundling quadratic Bezier curvature for Chord Ring mode:
 * Pulls each chord's control point ~42% toward ring center `(0, 0)` along the perpendicular
 * normal `(-dy, dx)` (`curv = beta * (x0*y2 - y0*x2) / L^2`), forming sweeping D3-style
 * hierarchical edge-bundled ribbons across the dark interior without extra shader uniforms.
 */
export function computeChordBundledCurvature(
  x0: number,
  y0: number,
  x2: number,
  y2: number,
  isParallel: boolean,
): number {
  const dx = x2 - x0
  const dy = y2 - y0
  const d2 = dx * dx + dy * dy
  if (d2 < 1e-4) return isParallel ? PARALLEL_CURVED_EDGE_CURVATURE : 0
  const cross = x0 * y2 - y0 * x2
  const raw = (CHORD_INWARD_BUNDLING_FACTOR * cross) / d2
  let clamped = Math.max(-0.48, Math.min(0.48, raw))
  if (isParallel) {
    clamped += clamped >= 0 ? 0.045 : -0.045
  }
  return clamped
}

export function truncateNodeLabel(name: string, maxLen = 34): string {
  const clean = (name || '').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`
}

/** Compile incoming graph snapshot into flat TypedArrays + CSR adjacency. */
export function compileGraphScene(
  rawNodes: readonly GraphNodeInput[],
  rawEdges: readonly GraphEdgeInput[],
  rawClusters: readonly GraphClusterInput[] = [],
): GraphSceneData {
  const sortedNodes = [...rawNodes].sort((a, b) => a.id.localeCompare(b.id))
  const nodeCount = sortedNodes.length

  const nodeIds = new Array<string>(nodeCount)
  const nodeLabels = new Array<string>(nodeCount)
  const nodeKinds = new Array<string>(nodeCount)
  const nodeKindLabels = new Array<string>(nodeCount)
  const nodeLanguages = new Array<string>(nodeCount)
  const nodeFilePaths = new Array<string>(nodeCount)
  const nodeClusterIds = new Array<string>(nodeCount)
  const nodeIdToIndex = new Map<string, number>()
  const clusterIndexById = new Map<string, number>()

  for (let i = 0; i < rawClusters.length; i += 1) {
    clusterIndexById.set(rawClusters[i].cluster_id, i)
  }

  let nextClusterIdx = rawClusters.length
  for (let i = 0; i < nodeCount; i += 1) {
    const n = sortedNodes[i]
    nodeIds[i] = n.id
    nodeIdToIndex.set(n.id, i)
    nodeLabels[i] = truncateNodeLabel(n.name || n.id)
    nodeKinds[i] = normalizeKindKey(n.kind)
    nodeKindLabels[i] = formatNodeKindLabel(n.kind)
    nodeLanguages[i] = (n.language || 'unknown').toLowerCase()
    nodeFilePaths[i] = n.file_path || ''
    const cid = n.cluster_id || ''
    nodeClusterIds[i] = cid
    if (cid && !clusterIndexById.has(cid)) {
      clusterIndexById.set(cid, nextClusterIdx)
      nextClusterIdx += 1
    }
  }

  const bestDirected = new Map<
    string,
    { key: string; s: number; t: number; kind: string; rawKind: string; pri: number }
  >()

  for (let i = 0; i < rawEdges.length; i += 1) {
    const e = rawEdges[i]
    const s = nodeIdToIndex.get(e.source_id)
    const t = nodeIdToIndex.get(e.target_id)
    if (s === undefined || t === undefined || s === t) continue
    const normKind = normalizeKindKey(e.kind)
    const pri = EDGE_KIND_PRIORITY[normKind] ?? 1
    const dirKey = `${s}:${t}`
    const prev = bestDirected.get(dirKey)
    if (!prev || pri > prev.pri) {
      bestDirected.set(dirKey, {
        key: e.id || `${e.source_id}->${e.target_id}::${normKind}`,
        s,
        t,
        kind: normKind,
        rawKind: e.kind,
        pri,
      })
    }
  }

  const deduped = Array.from(bestDirected.values()).sort(
    (a, b) => a.s - b.s || a.t - b.t || a.kind.localeCompare(b.kind),
  )
  const edgeCount = deduped.length

  const edgeKeys = new Array<string>(edgeCount)
  const edgeSource = new Uint32Array(edgeCount)
  const edgeTarget = new Uint32Array(edgeCount)
  const edgeKinds = new Array<string>(edgeCount)
  const edgeKindLabels = new Array<string>(edgeCount)
  const edgeCurvature = new Float32Array(edgeCount)
  const edgeIsParallel = new Uint8Array(edgeCount)
  const edgePriority = new Uint8Array(edgeCount)
  const nodeDegrees = new Uint32Array(nodeCount)

  for (let i = 0; i < edgeCount; i += 1) {
    const d = deduped[i]
    const isParallel = bestDirected.has(`${d.t}:${d.s}`)
    edgeKeys[i] = d.key
    edgeSource[i] = d.s
    edgeTarget[i] = d.t
    edgeKinds[i] = d.kind
    edgeKindLabels[i] = formatEdgeKindLabel(d.rawKind)
    edgePriority[i] = d.pri
    edgeIsParallel[i] = isParallel ? 1 : 0
    edgeCurvature[i] = resolveEdgeCurvature(isParallel, true)
    nodeDegrees[d.s] += 1
    nodeDegrees[d.t] += 1
  }

  const adjOffset = new Uint32Array(nodeCount + 1)
  for (let i = 0; i < nodeCount; i += 1) {
    adjOffset[i + 1] = adjOffset[i] + nodeDegrees[i]
  }
  const adjNeighbor = new Uint32Array(adjOffset[nodeCount])
  const adjEdge = new Uint32Array(adjOffset[nodeCount])
  const cursor = new Uint32Array(nodeCount)
  cursor.set(adjOffset.subarray(0, nodeCount))

  for (let e = 0; e < edgeCount; e += 1) {
    const s = edgeSource[e]
    const t = edgeTarget[e]
    const ps = cursor[s]++
    adjNeighbor[ps] = t
    adjEdge[ps] = e
    const pt = cursor[t]++
    adjNeighbor[pt] = s
    adjEdge[pt] = e
  }

  const worldRadius = new Float32Array(nodeCount)
  for (let i = 0; i < nodeCount; i += 1) {
    worldRadius[i] = computeNodeWorldRadius(nodeKinds[i], nodeDegrees[i])
  }

  return {
    nodeCount,
    edgeCount,
    nodeIds,
    nodeIdToIndex,
    nodeLabels,
    nodeKinds,
    nodeKindLabels,
    nodeLanguages,
    nodeFilePaths,
    nodeClusterIds,
    nodeDegrees,
    posX: new Float32Array(nodeCount),
    posY: new Float32Array(nodeCount),
    worldRadius,
    edgeKeys,
    edgeSource,
    edgeTarget,
    edgeKinds,
    edgeKindLabels,
    edgeCurvature,
    edgeIsParallel,
    edgePriority,
    adjOffset,
    adjNeighbor,
    adjEdge,
    clusters: [],
    clusterIndexById,
  }
}
