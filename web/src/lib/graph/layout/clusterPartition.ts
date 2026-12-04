/**
 * Stage 0 structural clustering, deterministic micro-cluster coalescing (bounds K <= 210
 * even on 50k-node monorepos with 4,696+ fragmented clusters), bounded world-space radii,
 * architectural layer flow ranking, and Stage 1 organic tree-spine + asymmetric branching
 * frond placement (zero stiff circular daisies).
 */
import { normalizeKindKey } from '../palette'
import type { StressEdge } from './overlapResolver'

export interface LayoutNodeInput {
  id: string
  name: string
  kind: string
  filePath: string
  clusterId: string
}

export interface LayoutEdgeInput {
  sourceIdx: number
  targetIdx: number
  kind: string
}

export interface LayoutClusterInput {
  id: string
  label: string
}

export interface PartitionBucket {
  id: string
  label: string
  members: number[]
}

export interface SubtreePlacement {
  memberLocals: Array<{ idx: number; lx: number; ly: number }>
  radius: number
}

const BASE_KIND_RADIUS: Record<string, number> = {
  project: 17.5,
  package: 14.8,
  module: 14.8,
  namespace: 14.8,
  file: 13.4,
  class: 12.8,
  interface: 12.8,
  struct: 12.8,
  trait: 12.8,
  db_model: 12.5,
  dbmodel: 12.5,
  record: 11.6,
  route: 11.8,
  api_endpoint: 11.8,
  apiendpoint: 11.8,
  enum: 10.6,
  method: 8.2,
  function: 8.2,
  constructor: 8.4,
  field: 7.0,
  property: 7.0,
  constant: 7.0,
  variable: 7.0,
  localvariable: 7.0,
  annotation: 7.0,
}

export const CONTAINMENT_EDGE_KINDS = new Set([
  'has_method',
  'defines',
  'contains',
  'has_field',
  'has_inner',
  'handles_route',
])

export const ANCHOR_NODE_KINDS = new Set([
  'project',
  'package',
  'module',
  'namespace',
  'file',
  'class',
  'interface',
  'struct',
  'trait',
  'db_model',
  'dbmodel',
  'enum',
  'record',
  'route',
  'api_endpoint',
  'apiendpoint',
])

export const EDGE_STRESS_WEIGHT: Record<string, number> = {
  calls: 1.0,
  step_in_flow: 1.0,
  handles_route: 0.95,
  overrides: 0.9,
  implements: 0.85,
  extends: 0.85,
  has_method: 0.8,
  injects: 0.75,
  defines: 0.6,
  imports: 0.45,
}

const MAX_CLUSTER_SIZE = 260
const MAX_MACRO_CLUSTERS = 210
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

/** Deterministic [0, 1) hash mixing two 32-bit integers (zero randomness). */
export function detHash01(a: number, b: number): number {
  let h = (Math.imul((a | 0) + 1, 2654435761) ^ Math.imul((b | 0) + 1, 2246822519)) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/**
 * Pure deterministic architectural flow rank in [-1, +1]:
 *   entry / api / ui / controller -> left (-0.95 .. -0.65)
 *   service / domain / core       -> center (-0.15 .. +0.15)
 *   data / repo / infra / config  -> right (+0.55 .. +0.95)
 */
export function computeArchitecturalFlowRank(node: LayoutNodeInput): number {
  const kind = normalizeKindKey(node.kind)
  if (kind === 'route' || kind === 'api_endpoint' || kind === 'apiendpoint') return -0.95

  const fp = (node.filePath || '').replace(/\\/g, '/').toLowerCase()
  const nm = (node.name || '').toLowerCase()

  if (
    fp.includes('/test/') ||
    fp.includes('/tests/') ||
    fp.includes('__tests__') ||
    nm.startsWith('test_') ||
    nm.endsWith('test')
  ) {
    return 0.75
  }
  if (
    nm.includes('controller') ||
    nm.includes('handler') ||
    nm.includes('router') ||
    nm.includes('endpoint') ||
    fp.includes('/controller') ||
    fp.includes('/routes') ||
    fp.includes('/api/') ||
    fp.includes('/cli/') ||
    fp.includes('/components/') ||
    fp.endsWith('.vue') ||
    fp.endsWith('.tsx') ||
    fp.endsWith('.svelte')
  ) {
    return -0.82
  }
  if (
    nm.includes('service') ||
    nm.includes('engine') ||
    nm.includes('usecase') ||
    nm.includes('workflow') ||
    nm.includes('orchestrat') ||
    nm.includes('guard') ||
    nm.includes('analyzer') ||
    fp.includes('/service') ||
    fp.includes('/engine')
  ) {
    return -0.1
  }
  if (
    kind === 'db_model' ||
    kind === 'dbmodel' ||
    nm.includes('repository') ||
    nm.includes('store') ||
    nm.includes('dao') ||
    nm.includes('ledger') ||
    nm.includes('sink') ||
    nm.includes('client') ||
    nm.includes('adapter') ||
    fp.includes('/repository') ||
    fp.includes('/storage') ||
    fp.includes('/database') ||
    fp.includes('/infra') ||
    fp.includes('/db/')
  ) {
    return 0.85
  }
  if (
    nm.includes('config') ||
    nm.includes('util') ||
    nm.includes('helper') ||
    fp.includes('/config') ||
    fp.includes('/util') ||
    fp.includes('/shared')
  ) {
    return 0.45
  }
  if (kind === 'class' || kind === 'interface' || kind === 'struct' || kind === 'trait') {
    return 0.08
  }
  return 0.0
}

function extractDirPrefix(filePath: string, maxDepth = 0): string {
  const clean = (filePath || '').replace(/\\/g, '/').replace(/^\/+/, '')
  const idx = clean.lastIndexOf('/')
  const dir = idx > 0 ? clean.slice(0, idx) : 'root'
  if (maxDepth <= 0) return dir
  const segs = dir.split('/').filter(Boolean)
  if (segs.length === 0) return 'root'
  return segs.slice(0, maxDepth).join('/')
}

export function computeNodeWorldRadius(kind: string, degree: number): number {
  const base = BASE_KIND_RADIUS[normalizeKindKey(kind)] ?? 8.5
  const hubBoost = Math.min(9.5, 2.35 * Math.log1p(Math.max(0, degree - 1)))
  return Math.max(7.0, Math.min(24.0, base + hubBoost))
}

export function computeNodeClearanceRadius(worldRadius: number): number {
  return worldRadius + Math.max(10.5, worldRadius * 0.64)
}

function splitOversizedBucket(
  key: string,
  baseLabel: string,
  members: number[],
  nodes: readonly LayoutNodeInput[],
  maxSize: number,
): PartitionBucket[] {
  if (members.length <= maxSize) {
    return [{ id: key, label: baseLabel, members }]
  }

  const byFile = new Map<string, number[]>()
  for (const idx of members) {
    const fp = nodes[idx].filePath || '__misc__'
    let list = byFile.get(fp)
    if (!list) {
      list = []
      byFile.set(fp, list)
    }
    list.push(idx)
  }

  const out: PartitionBucket[] = []
  const sortedFiles = Array.from(byFile.keys()).sort()
  let partIdx = 0
  let current: number[] = []

  const flush = () => {
    if (current.length === 0) return
    partIdx += 1
    out.push({
      id: `${key}#${partIdx}`,
      label: partIdx === 1 ? baseLabel : `${baseLabel} (${partIdx})`,
      members: current,
    })
    current = []
  }

  for (const fp of sortedFiles) {
    const fileNodes = byFile.get(fp)!
    if (current.length > 0 && current.length + fileNodes.length > maxSize) flush()
    if (fileNodes.length <= maxSize) {
      for (const id of fileNodes) current.push(id)
    } else {
      for (let offset = 0; offset < fileNodes.length; offset += maxSize) {
        flush()
        current = fileNodes.slice(offset, offset + maxSize)
        flush()
      }
    }
  }
  flush()
  return out
}

/**
 * Coalesce fragmented micro-clusters deterministically by parent directory prefix
 * (depth 2 -> depth 1 -> balanced territories) so Stage 2 K is strictly bounded <= 210.
 */
function coalesceBuckets(
  buckets: PartitionBucket[],
  nodes: readonly LayoutNodeInput[],
  maxClusterSize: number,
  maxMacroCount: number,
): PartitionBucket[] {
  if (buckets.length <= maxMacroCount) return buckets

  const mergeByDepth = (input: PartitionBucket[], depth: number): PartitionBucket[] => {
    const keep: PartitionBucket[] = []
    const smallByDir = new Map<string, number[]>()
    const minKeep = Math.max(24, Math.floor(maxClusterSize * 0.22))

    for (const b of input) {
      if (b.members.length >= minKeep) {
        keep.push(b)
      } else {
        const rep = nodes[b.members[0]]
        const dirKey = extractDirPrefix(rep.filePath, depth)
        let acc = smallByDir.get(dirKey)
        if (!acc) {
          acc = []
          smallByDir.set(dirKey, acc)
        }
        for (const m of b.members) acc.push(m)
      }
    }

    const sortedDirs = Array.from(smallByDir.keys()).sort()
    for (const dir of sortedDirs) {
      const members = smallByDir.get(dir)!
      const label = dir.split('/').slice(-2).join('/') || 'root'
      for (const sub of splitOversizedBucket(`coal${depth}:${dir}`, label, members, nodes, maxClusterSize)) {
        keep.push(sub)
      }
    }
    return keep
  }

  let curr = mergeByDepth(buckets, 2)
  if (curr.length > maxMacroCount) {
    curr = mergeByDepth(curr, 1)
  }

  if (curr.length <= maxMacroCount) return curr

  const sorted = [...curr].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
  const totalNodes = sorted.reduce((acc, b) => acc + b.members.length, 0)
  const targetBinSize = Math.max(maxClusterSize, Math.ceil(totalNodes / (maxMacroCount - 12)))
  const packed: PartitionBucket[] = []
  let accMembers: number[] = []
  let accLabel = ''
  let binSeq = 0

  const flushBin = () => {
    if (accMembers.length === 0) return
    binSeq += 1
    packed.push({
      id: `territory_${binSeq}`,
      label: accLabel || `Module ${binSeq}`,
      members: accMembers,
    })
    accMembers = []
    accLabel = ''
  }

  for (const b of sorted) {
    if (b.members.length >= targetBinSize * 0.65) {
      flushBin()
      packed.push(b)
      continue
    }
    if (accMembers.length > 0 && accMembers.length + b.members.length > targetBinSize) {
      flushBin()
    }
    if (!accLabel) accLabel = b.label
    for (const m of b.members) accMembers.push(m)
  }
  flushBin()
  return packed
}

/** Partition symbols into balanced deterministic clusters (strictly bounded K <= 210). */
export function buildBalancedClusters(
  nodes: readonly LayoutNodeInput[],
  clusters?: readonly LayoutClusterInput[],
): PartitionBucket[] {
  const labelMap = new Map<string, string>()
  if (clusters) {
    for (const c of clusters) labelMap.set(c.id, c.label)
  }

  const rawGroups = new Map<string, number[]>()
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i]
    const key = n.clusterId ? n.clusterId : `dir:${extractDirPrefix(n.filePath)}`
    let list = rawGroups.get(key)
    if (!list) {
      list = []
      rawGroups.set(key, list)
    }
    list.push(i)
  }

  const maxSize = nodes.length > 25_000 ? Math.ceil(nodes.length / 160) : MAX_CLUSTER_SIZE
  const initial: PartitionBucket[] = []
  const sortedKeys = Array.from(rawGroups.keys()).sort()

  for (const key of sortedKeys) {
    const members = rawGroups.get(key)!
    const baseLabel =
      labelMap.get(key) ??
      (key.startsWith('dir:') ? key.slice(4).split('/').slice(-2).join('/') || 'root' : key)
    for (const sub of splitOversizedBucket(key, baseLabel, members, nodes, maxSize)) {
      initial.push(sub)
    }
  }

  const coalesced = coalesceBuckets(initial, nodes, maxSize, MAX_MACRO_CLUSTERS)
  coalesced.sort((a, b) => b.members.length - a.members.length || a.id.localeCompare(b.id))
  return coalesced
}

/**
 * Legacy helper retained for compatibility; places anchor + children into an organic
 * asymmetric branching plume rather than a rigid circular daisy.
 */
export function layoutAnchorOrbit(
  anchorIdx: number,
  childIndices: number[],
  clearance: Float32Array,
  nodes: readonly LayoutNodeInput[],
): SubtreePlacement {
  if (childIndices.length === 0) {
    return {
      memberLocals: [{ idx: anchorIdx, lx: 0, ly: 0 }],
      radius: clearance[anchorIdx],
    }
  }
  const placed: Array<{ idx: number; lx: number; ly: number }> = [{ idx: anchorIdx, lx: 0, ly: 0 }]
  const sorted = [...childIndices].sort(
    (a, b) =>
      normalizeKindKey(nodes[a].kind).localeCompare(normalizeKindKey(nodes[b].kind)) ||
      nodes[a].name.localeCompare(nodes[b].name) ||
      a - b,
  )
  const localXs = new Float32Array(sorted.length + 1)
  const localYs = new Float32Array(sorted.length + 1)
  const localClear = new Float32Array(sorted.length + 1)
  localClear[0] = clearance[anchorIdx]
  for (let i = 0; i < sorted.length; i += 1) localClear[i + 1] = clearance[sorted[i]]
  const leafIds = Array.from({ length: sorted.length }, (_, i) => i + 1)
  placeOrganicLeafPlumes(
    0,
    leafIds,
    0,
    0,
    Math.PI * 2,
    (detHash01(anchorIdx, sorted.length) - 0.5) * 1.1,
    localXs,
    localYs,
    localClear,
    anchorIdx + 17,
    true,
  )
  let maxReach = clearance[anchorIdx]
  for (let i = 0; i < sorted.length; i += 1) {
    const lx = localXs[i + 1]
    const ly = localYs[i + 1]
    placed.push({ idx: sorted[i], lx, ly })
    const reach = Math.hypot(lx, ly) + clearance[sorted[i]]
    if (reach > maxReach) maxReach = reach
  }
  return { memberLocals: placed, radius: maxReach + 6 }
}

/**
 * Places a parent's direct leaf children into organic asymmetric fronds / staggered plumes
 * with open sky valleys and deterministic radial variation (eliminates bicycle-wheel daisies).
 */
function placeOrganicLeafPlumes(
  parentLocal: number,
  leaves: readonly number[],
  px: number,
  py: number,
  sectorSpan: number,
  centerAngle: number,
  xs: Float32Array,
  ys: Float32Array,
  localClear: Float32Array,
  seed: number,
  isRoot: boolean,
): void {
  const count = leaves.length
  if (count === 0) return

  const parentClear = localClear[parentLocal]
  if (count === 1) {
    const c = leaves[0]
    const jitterAngle = (detHash01(seed, c) - 0.5) * 0.32
    const dist = parentClear + localClear[c] + 18 + 14 * detHash01(c, seed)
    xs[c] = px + Math.cos(centerAngle + jitterAngle) * dist * 1.12
    ys[c] = py + Math.sin(centerAngle + jitterAngle) * dist * 0.92
    return
  }

  // Small leaf sets (2..5): graceful one-sided constellation wing / asymmetric frond
  // (never wraps 360° around the hub into a tiny circular flower!)
  if (count <= 5) {
    const usableSpan = isRoot
      ? Math.min(sectorSpan * 0.56, 0.92 + count * 0.34)
      : Math.min(sectorSpan * 0.78, 0.68 + count * 0.32)
    const startA = centerAngle - usableSpan * 0.5
    const stepA = count > 1 ? usableSpan / (count - 1) : 0
    for (let i = 0; i < count; i += 1) {
      const c = leaves[i]
      const h1 = detHash01(seed + i * 7, c)
      const h2 = detHash01(c * 13, seed + i)
      const angle = startA + i * stepA + (h1 - 0.5) * Math.min(0.2, stepA * 0.25)
      // Pronounced asymmetric radial stagger so 4-5 leaves form an organic wing, never a ring
      const arch = 1.0 + 0.36 * Math.sin(((i + 0.5) / count) * Math.PI)
      const stagger = (i % 2 === 0 ? 0.96 : 1.38) * (0.88 + h2 * 0.28) * (0.85 + 0.22 * arch)
      const dist = (parentClear + localClear[c] + 16) * stagger
      xs[c] = px + Math.cos(angle) * dist * 1.18
      ys[c] = py + Math.sin(angle) * dist * 0.86
    }
    return
  }

  // Medium-to-large leaf fans (6..150+): partition into 2..4 sweeping asymmetric feather-fronds
  // with wide open-sky negative space between plumes (ZERO spoked bicycle-wheel daisy!).
  const lobeCount = count <= 14 ? 2 : count <= 36 ? 3 : 4
  const valleyGap = isRoot ? 0.72 : 0.42
  const totalEffectiveSpan = isRoot
    ? Math.min(Math.PI * 1.48, sectorSpan * 0.78) // wide open sky on opposite side
    : Math.min(sectorSpan * 0.88, Math.PI * 1.25)

  // Distribute counts asymmetrically across plumes (e.g. 12 -> [7, 5]) for sculptural balance
  const lobeSizes = new Int32Array(lobeCount)
  let remaining = count
  for (let b = 0; b < lobeCount; b += 1) {
    const share =
      b === lobeCount - 1
        ? remaining
        : Math.max(2, Math.round((remaining / (lobeCount - b)) * (b === 0 ? 1.22 : 0.94)))
    lobeSizes[b] = Math.min(remaining - (lobeCount - 1 - b), share)
    remaining -= lobeSizes[b]
  }

  const availSpan = Math.max(0.75, totalEffectiveSpan - valleyGap * (lobeCount - 1))
  let cursor = 0
  let angleCursor = centerAngle - totalEffectiveSpan * 0.5

  for (let b = 0; b < lobeCount; b += 1) {
    const lSize = lobeSizes[b]
    if (lSize <= 0) continue
    const lobeWedge = (lSize / count) * availSpan
    const lobeAxis = angleCursor + lobeWedge * 0.5 + (detHash01(seed + b * 31, lSize) - 0.5) * 0.14
    const perTier = lSize <= 8 ? 2 : lSize <= 20 ? 3 : 4

    let avgClear = 0
    for (let j = 0; j < lSize; j += 1) avgClear += localClear[leaves[cursor + j]]
    avgClear /= lSize

    const baseR = parentClear + avgClear + 18 + (b % 2) * 18
    const tierStep = Math.max(avgClear * 2.2 + 12, 46)
    const curveSign = b % 2 === 0 ? 1 : -1

    for (let j = 0; j < lSize; j += 1) {
      const c = leaves[cursor + j]
      const tier = Math.floor(j / perTier)
      const slot = j % perTier
      const slotsInTier = Math.min(perTier, lSize - tier * perTier)
      const normSlot = slotsInTier > 1 ? slot / (slotsInTier - 1) - 0.5 : 0
      const h1 = detHash01(seed + b * 53 + j * 11, c)
      const h2 = detHash01(c * 17, seed + tier * 29 + slot)

      // Sweeping curved frond progression outward like botanical leaves / star streams
      const r = baseR + tier * tierStep + (h1 - 0.3) * avgClear * 0.9 + Math.abs(normSlot) * 14
      const minArcAngle = (2 * localClear[c] + 10) / Math.max(r, 34)
      const tierAngularSpan = Math.max(lobeWedge * 0.68, (slotsInTier - 1) * minArcAngle * 1.12)
      const frondBend = curveSign * tier * 0.12
      const theta = lobeAxis + frondBend + normSlot * tierAngularSpan + (h2 - 0.5) * 0.08

      // Subtle widescreen elliptical stretch so plume breathes horizontally
      const ex = isRoot ? 1.16 : 1.08
      const ey = isRoot ? 0.88 : 0.94
      xs[c] = px + Math.cos(theta) * r * ex
      ys[c] = py + Math.sin(theta) * r * ey
    }

    cursor += lSize
    angleCursor += lobeWedge + valleyGap
  }
}

export interface OrganicClusterLayoutResult {
  xs: Float32Array
  ys: Float32Array
  anchorX: Float32Array
  anchorY: Float32Array
  stressEdges: StressEdge[]
  layerRank: number
}

interface LocalNeighbor {
  to: number
  weight: number
  isContainment: boolean
}

/**
 * Stage 1 Organic Intra-Cluster Layout:
 * Builds a BFS/containment spanning forest from natural cluster hubs, places subtrees
 * via subtree-weighted angular wedges & asymmetric branching fronds (zero stiff daisies),
 * arranges multiple sub-constellations in a widescreen organic strip, and enriches small/medium
 * clusters with 2-hop Stress-SGD chords so call chains unfold into graceful filaments.
 */
export function layoutOrganicCluster(params: {
  members: readonly number[]
  nodes: readonly LayoutNodeInput[]
  clearance: Float32Array
  degrees: Uint32Array
  intraEdges: readonly StressEdge[]
  containmentPairs: ReadonlyArray<[number, number]>
  clusterSeed: number
  enableTwoHopChords: boolean
}): OrganicClusterLayoutResult {
  const { members, nodes, clearance, degrees, intraEdges, containmentPairs, clusterSeed, enableTwoHopChords } =
    params
  const mCount = members.length
  const xs = new Float32Array(mCount)
  const ys = new Float32Array(mCount)
  const localClear = new Float32Array(mCount)
  const localRank = new Float32Array(mCount)

  let rankSum = 0
  for (let i = 0; i < mCount; i += 1) {
    const gIdx = members[i]
    localClear[i] = clearance[gIdx]
    const r = computeArchitecturalFlowRank(nodes[gIdx])
    localRank[i] = r
    rankSum += r
  }
  const layerRank = mCount > 0 ? rankSum / mCount : 0

  if (mCount <= 1) {
    return {
      xs,
      ys,
      anchorX: new Float32Array(xs),
      anchorY: new Float32Array(ys),
      stressEdges: [],
      layerRank,
    }
  }

  if (mCount === 2) {
    const a = localRank[0] <= localRank[1] ? 0 : 1
    const b = 1 - a
    const dist = localClear[0] + localClear[1] + 22
    const tilt = (detHash01(clusterSeed, members[0]) - 0.5) * 0.42
    xs[a] = -Math.cos(tilt) * dist * 0.5
    ys[a] = -Math.sin(tilt) * dist * 0.5
    xs[b] = Math.cos(tilt) * dist * 0.5
    ys[b] = Math.sin(tilt) * dist * 0.5
    return {
      xs,
      ys,
      anchorX: new Float32Array(xs),
      anchorY: new Float32Array(ys),
      stressEdges: intraEdges.length > 0 ? [...intraEdges] : [],
      layerRank,
    }
  }

  // 1. Build undirected local adjacency + explicit containment map
  const adj: LocalNeighbor[][] = Array.from({ length: mCount }, () => [])
  const localDeg = new Uint32Array(mCount)
  const directEdgeSet = enableTwoHopChords && mCount <= 100 ? new Set<number>() : null

  for (let i = 0; i < intraEdges.length; i += 1) {
    const e = intraEdges[i]
    const u = e.u
    const v = e.v
    if (u === v) continue
    adj[u].push({ to: v, weight: e.weight, isContainment: false })
    adj[v].push({ to: u, weight: e.weight, isContainment: false })
    localDeg[u] += 1
    localDeg[v] += 1
    if (directEdgeSet) {
      const a = u < v ? u : v
      const b = u < v ? v : u
      directEdgeSet.add(a * mCount + b)
    }
  }

  const explicitChildren: number[][] = Array.from({ length: mCount }, () => [])
  const hasExplicitParent = new Uint8Array(mCount)
  for (let i = 0; i < containmentPairs.length; i += 1) {
    const [p, c] = containmentPairs[i]
    if (p === c || hasExplicitParent[c]) continue
    hasExplicitParent[c] = 1
    explicitChildren[p].push(c)
    adj[p].push({ to: c, weight: 1.25, isContainment: true })
    adj[c].push({ to: p, weight: 1.25, isContainment: true })
  }

  // Soft file-affinity link for orphan non-anchor symbols sharing a file with a semantic anchor
  const fileAnchor = new Map<string, number>()
  for (let i = 0; i < mCount; i += 1) {
    const gIdx = members[i]
    const k = normalizeKindKey(nodes[gIdx].kind)
    const fp = nodes[gIdx].filePath
    if (fp && ANCHOR_NODE_KINDS.has(k) && k !== 'file' && !fileAnchor.has(fp)) {
      fileAnchor.set(fp, i)
    }
  }
  for (let i = 0; i < mCount; i += 1) {
    if (hasExplicitParent[i] || localDeg[i] > 0) continue
    const gIdx = members[i]
    if (ANCHOR_NODE_KINDS.has(normalizeKindKey(nodes[gIdx].kind))) continue
    const anc = fileAnchor.get(nodes[gIdx].filePath)
    if (anc !== undefined && anc !== i) {
      hasExplicitParent[i] = 1
      explicitChildren[anc].push(i)
      adj[anc].push({ to: i, weight: 0.7, isContainment: true })
      adj[i].push({ to: anc, weight: 0.7, isContainment: true })
    }
  }

  // Sort neighbor lists deterministically (containment first, then strong edges, then name)
  for (let i = 0; i < mCount; i += 1) {
    adj[i].sort((a, b) => {
      if (a.isContainment !== b.isContainment) return a.isContainment ? -1 : 1
      if (b.weight !== a.weight) return b.weight - a.weight
      return members[a.to] - members[b.to]
    })
  }

  // 2. Score root candidates & construct deterministic BFS spanning forest
  const rootOrder = Array.from({ length: mCount }, (_, i) => i)
  const rootScore = new Float64Array(mCount)
  for (let i = 0; i < mCount; i += 1) {
    const gIdx = members[i]
    const k = normalizeKindKey(nodes[gIdx].kind)
    const anchorBonus = ANCHOR_NODE_KINDS.has(k) ? (k === 'file' ? 620 : 950) : 0
    rootScore[i] =
      anchorBonus +
      explicitChildren[i].length * 42 +
      localDeg[i] * 22 +
      degrees[gIdx] * 3 -
      localRank[i] * 40
  }
  rootOrder.sort(
    (a, b) => rootScore[b] - rootScore[a] || nodes[members[a]].name.localeCompare(nodes[members[b]].name) || a - b,
  )

  const visited = new Uint8Array(mCount)
  const treeChildren: number[][] = Array.from({ length: mCount }, () => [])
  const treeDepth = new Int32Array(mCount)
  const subWeight = new Int32Array(mCount)
  const trees: Array<{ root: number; nodes: number[]; minX: number; maxX: number; minY: number; maxY: number }> = []
  const bfsQueue = new Int32Array(mCount)

  for (let rIdx = 0; rIdx < mCount; rIdx += 1) {
    const root = rootOrder[rIdx]
    if (visited[root]) continue
    visited[root] = 1
    treeDepth[root] = 0
    let qHead = 0
    let qTail = 0
    bfsQueue[qTail++] = root
    const compNodes: number[] = []

    while (qHead < qTail) {
      const u = bfsQueue[qHead++]
      compNodes.push(u)
      const nbrs = adj[u]
      for (let k = 0; k < nbrs.length; k += 1) {
        const v = nbrs[k].to
        if (visited[v]) continue
        visited[v] = 1
        treeDepth[v] = treeDepth[u] + 1
        treeChildren[u].push(v)
        bfsQueue[qTail++] = v
      }
    }

    // Bottom-up subtree weights
    for (let i = compNodes.length - 1; i >= 0; i -= 1) {
      const u = compNodes[i]
      let w = 1
      const ch = treeChildren[u]
      for (let j = 0; j < ch.length; j += 1) w += subWeight[ch[j]]
      subWeight[u] = w
    }

    // 3. Organic asymmetric radial/frond placement of this BFS tree
    const baseAngle = (detHash01(clusterSeed, members[root]) - 0.5) * 0.95
    xs[root] = 0
    ys[root] = 0

    const placeSubtree = (u: number, dirAngle: number, wedgeSpan: number): void => {
      const ch = treeChildren[u]
      if (ch.length === 0) return

      const branches: number[] = []
      const leaves: number[] = []
      for (let i = 0; i < ch.length; i += 1) {
        if (subWeight[ch[i]] > 1) branches.push(ch[i])
        else leaves.push(ch[i])
      }

      // Order leaves by kind & name, pulling sibling-connected leaves adjacent
      leaves.sort((a, b) => {
        const ka = normalizeKindKey(nodes[members[a]].kind)
        const kb = normalizeKindKey(nodes[members[b]].kind)
        if (ka !== kb) return ka.localeCompare(kb)
        return nodes[members[a]].name.localeCompare(nodes[members[b]].name) || a - b
      })

      const isRootNode = u === root
      const ux = xs[u]
      const uy = ys[u]

      if (branches.length === 0) {
        placeOrganicLeafPlumes(
          u,
          leaves,
          ux,
          uy,
          wedgeSpan,
          dirAngle,
          xs,
          ys,
          localClear,
          clusterSeed + u * 19,
          isRootNode,
        )
        return
      }

      // Mixed branching subtrees + leaves: allocate proportional weighted wedges
      branches.sort((a, b) => subWeight[b] - subWeight[a] || members[a] - members[b])
      const leafWeight = leaves.length > 0 ? Math.pow(leaves.length, 0.72) * 1.15 : 0
      let totalW = leafWeight
      const branchWeights = new Float64Array(branches.length)
      for (let i = 0; i < branches.length; i += 1) {
        const bw = Math.pow(subWeight[branches[i]], 0.78)
        branchWeights[i] = bw
        totalW += bw
      }

      const usableSpan = isRootNode ? Math.min(Math.PI * 1.82, wedgeSpan) : Math.min(wedgeSpan, Math.PI * 1.32)
      let cursorA = dirAngle - usableSpan * 0.5

      for (let i = 0; i < branches.length; i += 1) {
        const bNode = branches[i]
        const bw = (branchWeights[i] / totalW) * usableSpan
        const childAngle = cursorA + bw * 0.5 + (detHash01(clusterSeed + u, bNode) - 0.5) * Math.min(0.14, bw * 0.16)
        const branchDist =
          localClear[u] +
          localClear[bNode] +
          24 +
          Math.min(92, Math.sqrt(subWeight[bNode]) * 14.5) * (0.92 + 0.18 * detHash01(bNode, clusterSeed))

        const ex = isRootNode ? 1.14 : 1.05
        const ey = isRootNode ? 0.9 : 0.96
        xs[bNode] = ux + Math.cos(childAngle) * branchDist * ex
        ys[bNode] = uy + Math.sin(childAngle) * branchDist * ey

        const nextCone = Math.min(Math.PI * 1.18, Math.max(0.75, bw * 1.18))
        placeSubtree(bNode, childAngle, nextCone)
        cursorA += bw
      }

      if (leaves.length > 0) {
        const leafSpan = Math.max(0.65, (leafWeight / totalW) * usableSpan)
        const leafCenter = cursorA + leafSpan * 0.5
        placeOrganicLeafPlumes(
          u,
          leaves,
          ux,
          uy,
          leafSpan,
          leafCenter,
          xs,
          ys,
          localClear,
          clusterSeed + u * 37,
          false,
        )
      }
    }

    placeSubtree(root, baseAngle, Math.PI * 1.86)

    // Measure this subtree's bounding box
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (let i = 0; i < compNodes.length; i += 1) {
      const u = compNodes[i]
      const r = localClear[u]
      if (xs[u] - r < minX) minX = xs[u] - r
      if (xs[u] + r > maxX) maxX = xs[u] + r
      if (ys[u] - r < minY) minY = ys[u] - r
      if (ys[u] + r > maxY) maxY = ys[u] + r
    }
    trees.push({ root, nodes: compNodes, minX, maxX, minY, maxY })
  }

  // 4. Arrange multiple sub-constellations in a widescreen organic strip (NO circle packing!)
  if (trees.length > 1) {
    trees.sort((a, b) => b.nodes.length - a.nodes.length || members[a.root] - members[b.root])
    const gap = 24
    let totalArea = 0
    let maxW = 0
    for (let i = 0; i < trees.length; i += 1) {
      const t = trees[i]
      const w = t.maxX - t.minX
      const h = t.maxY - t.minY
      totalArea += (w + gap) * (h + gap)
      if (w > maxW) maxW = w
    }
    const targetW = Math.max(maxW * 1.12, Math.sqrt(totalArea * 1.48))

    interface ShelfRow {
      items: Array<{ idx: number; w: number; h: number }>
      width: number
      height: number
    }
    const rows: ShelfRow[] = []
    let curRow: ShelfRow = { items: [], width: 0, height: 0 }

    for (let i = 0; i < trees.length; i += 1) {
      const t = trees[i]
      const w = t.maxX - t.minX
      const h = t.maxY - t.minY
      const addW = curRow.items.length === 0 ? w : w + gap
      if (curRow.items.length > 0 && curRow.width + addW > targetW) {
        rows.push(curRow)
        curRow = { items: [], width: 0, height: 0 }
      }
      curRow.items.push({ idx: i, w, h })
      curRow.width += curRow.items.length === 1 ? w : w + gap
      if (h > curRow.height) curRow.height = h
    }
    if (curRow.items.length > 0) rows.push(curRow)

    let yCursor = 0
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r]
      // Stagger alternate rows subtly so constellations feel organic rather than grid-locked
      const rowStagger = (r % 2 === 0 ? -1 : 1) * Math.min(gap * 0.45, 14)
      let xCursor = -row.width * 0.5 + rowStagger
      for (let c = 0; c < row.items.length; c += 1) {
        const item = row.items[c]
        const t = trees[item.idx]
        const slackY = Math.max(0, row.height - item.h)
        const wave = Math.sin((r * 2.1 + c * 1.7 + clusterSeed * 0.37) * GOLDEN_ANGLE)
        const targetCenterX = xCursor + item.w * 0.5
        const targetCenterY = yCursor + row.height * 0.5 + wave * slackY * 0.32
        const curCenterX = (t.minX + t.maxX) * 0.5
        const curCenterY = (t.minY + t.maxY) * 0.5
        const shiftX = targetCenterX - curCenterX
        const shiftY = targetCenterY - curCenterY

        for (let k = 0; k < t.nodes.length; k += 1) {
          const u = t.nodes[k]
          xs[u] += shiftX
          ys[u] += shiftY
        }
        xCursor += item.w + gap
      }
      yCursor += row.height + gap
    }
  }

  // 5. Build intra-cluster stress edge list:
  // Preserve organic frond lengths for degree-1 containment leaves (prevents Stress-SGD from
  // collapsing graceful multi-tier plumes back into uniform-radius daisy wheels!), while
  // letting semantic CALLS / IMPORTS / EXTENDS / OVERRIDES edges pull linked symbols into filaments.
  const containmentPairKeys = new Set<number>()
  for (let i = 0; i < containmentPairs.length; i += 1) {
    const [p, c] = containmentPairs[i]
    const a = p < c ? p : c
    const b = p < c ? c : p
    containmentPairKeys.add(a * mCount + b)
  }

  const stressEdges: StressEdge[] = []
  for (let i = 0; i < intraEdges.length; i += 1) {
    const e = intraEdges[i]
    const a = e.u < e.v ? e.u : e.v
    const b = e.u < e.v ? e.v : e.u
    const isLeafContainment =
      containmentPairKeys.has(a * mCount + b) && (localDeg[e.u] <= 1 || localDeg[e.v] <= 1)
    if (isLeafContainment) {
      const frondDist = Math.hypot(xs[e.v] - xs[e.u], ys[e.v] - ys[e.u])
      stressEdges.push({
        u: e.u,
        v: e.v,
        idealDist: Math.max(e.idealDist, frondDist),
        weight: 0.35,
      })
    } else {
      stressEdges.push(e)
    }
  }
  if (enableTwoHopChords && directEdgeSet && mCount >= 4 && mCount <= 100 && intraEdges.length > 0) {
    const seenChord = new Set<number>()
    const maxChords = Math.min(220, mCount * 3)
    let added = 0
    for (let u = 0; u < mCount && added < maxChords; u += 1) {
      const nbrU = adj[u]
      const cap1 = Math.min(nbrU.length, 6)
      for (let i = 0; i < cap1 && added < maxChords; i += 1) {
        const mid = nbrU[i].to
        const nbrMid = adj[mid]
        const cap2 = Math.min(nbrMid.length, 5)
        for (let j = 0; j < cap2 && added < maxChords; j += 1) {
          const w = nbrMid[j].to
          if (w <= u) continue
          const pairKey = u * mCount + w
          if (directEdgeSet.has(pairKey) || seenChord.has(pairKey)) continue
          seenChord.add(pairKey)
          stressEdges.push({
            u,
            v: w,
            idealDist: (localClear[u] + localClear[w] + localClear[mid] * 1.7 + 36) * 0.94,
            weight: 0.26,
          })
          added += 1
        }
      }
    }
  }

  return {
    xs,
    ys,
    anchorX: new Float32Array(xs),
    anchorY: new Float32Array(ys),
    stressEdges,
    layerRank,
  }
}
