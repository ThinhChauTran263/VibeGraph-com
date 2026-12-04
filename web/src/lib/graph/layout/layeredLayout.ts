/**
 * Mode 7 ('layered'): Module-Grouped Hierarchical Architectural Flow Layout (Non-FA2, 100% deterministic).
 *
 * Engineered for 1 to 50k+ nodes with zero spiderweb clutter:
 * - Tier 0 (top):    Entry / Routes / Project / Controllers
 * - Tier 1:          Packages / Modules / Files
 * - Tier 2:          Classes / Interfaces / Structs / Services
 * - Tier 3 (bottom): Methods / Functions / Fields / Data Models
 *
 * Groups each tier into compact module sub-blocks (by top directory / cluster), runs 4-pass
 * alternating top-down/bottom-up weighted barycenter ordering across BOTH module blocks and
 * intra-module nodes to drastically reduce edge crossings, emits compact architectural module
 * bounds (`halfW`, `halfH`) for subtle WebGL2 frames, and guarantees `overlapPairs === 0`.
 */
import { getClusterColor, normalizeKindKey } from '../palette'
import type { ClusterTerritory } from '../types'
import {
  computeNodeClearanceRadius,
  computeNodeWorldRadius,
  CONTAINMENT_EDGE_KINDS,
  type LayoutNodeInput,
} from './clusterPartition'
import { resolveGlobalOverlaps } from './overlapResolver'
import {
  buildClusterTerritoriesFromPositions,
  type YifanHuLayoutInput,
  type YifanHuLayoutOutput,
} from './yifanHuLayout'

const TIER_COUNT = 4
const GENERIC_DIR_WRAPPERS = new Set([
  'src',
  'main',
  'java',
  'app',
  'lib',
  'examples',
  'packages',
  'crates',
  'services',
  'apps',
])

const RAW_CLUSTER_HASH_RE = /^cluster_[0-9a-f]{6,}$/i

function sanitizeModuleLabel(raw: string, maxLen = 16): string {
  const clean = (raw || '').trim()
  if (!clean || RAW_CLUSTER_HASH_RE.test(clean)) return 'core'
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`
}

function extractModuleKey(
  node: LayoutNodeInput,
  clusterLabelById: ReadonlyMap<string, string>,
): string {
  const clean = (node.filePath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .trim()
  const lastSlash = clean.lastIndexOf('/')
  if (lastSlash > 0) {
    const dirSegs = clean.slice(0, lastSlash).split('/').filter(Boolean)
    if (dirSegs.length > 0) {
      for (let i = 0; i < dirSegs.length; i += 1) {
        if (!GENERIC_DIR_WRAPPERS.has(dirSegs[i].toLowerCase())) {
          return sanitizeModuleLabel(dirSegs[i], 16)
        }
      }
      return sanitizeModuleLabel(dirSegs[dirSegs.length - 1], 16)
    }
  }
  if (clean.length > 0) {
    // Root-level file without parent folder (e.g. expected_manifest.json, README.md) -> clean stem
    const dot = clean.lastIndexOf('.')
    const stem = dot > 0 ? clean.slice(0, dot) : clean
    return sanitizeModuleLabel(stem, 16)
  }
  if (node.clusterId) {
    const resolved = clusterLabelById.get(node.clusterId) ?? node.clusterId
    if (!RAW_CLUSTER_HASH_RE.test(resolved)) {
      return sanitizeModuleLabel(resolved, 16)
    }
  }
  return 'core'
}

interface TierModuleBlock {
  key: string
  label: string
  colorIdx: number
  members: number[]
  bary: number
  cols: number
  rows: number
  width: number
  height: number
}

function getArchitecturalTier(node: LayoutNodeInput): number {
  const kind = normalizeKindKey(node.kind)
  if (kind === 'route' || kind === 'api_endpoint' || kind === 'apiendpoint' || kind === 'project') {
    return 0
  }
  if (kind === 'package' || kind === 'module' || kind === 'namespace' || kind === 'folder' || kind === 'file') {
    return 1
  }
  if (
    kind === 'class' ||
    kind === 'interface' ||
    kind === 'struct' ||
    kind === 'trait' ||
    kind === 'enum' ||
    kind === 'record' ||
    kind === 'type' ||
    kind === 'union'
  ) {
    const nm = (node.name || '').toLowerCase()
    const fp = (node.filePath || '').replace(/\\/g, '/').toLowerCase()
    if (
      nm.includes('controller') ||
      nm.includes('router') ||
      nm.includes('endpoint') ||
      fp.includes('/controllers/') ||
      fp.includes('/routes/')
    ) {
      return 0
    }
    return 2
  }
  return 3
}

function getBarycenterEdgeWeight(kind: string): number {
  const ek = normalizeKindKey(kind)
  if (CONTAINMENT_EDGE_KINDS.has(ek)) return 2.2
  if (ek === 'calls' || ek === 'step_in_flow') return 1.4
  if (ek === 'extends' || ek === 'implements' || ek === 'overrides') return 1.2
  if (ek === 'imports') return 0.8
  return 0.6
}

export function computeLayeredLayout(input: YifanHuLayoutInput): YifanHuLayoutOutput {
  const t0 = performance.now()
  const { nodes, edges, clusters } = input
  const n = nodes.length

  const xs = new Float32Array(n)
  const ys = new Float32Array(n)
  const radii = new Float32Array(n)

  if (n === 0) {
    return {
      xs,
      ys,
      radii,
      clusterTerritories: [],
      metrics: {
        durationMs: 0,
        iterations: 0,
        overlapPairs: 0,
        minGapRatio: 1,
        minX: 0,
        maxX: 0,
        minY: 0,
        maxY: 0,
      },
    }
  }

  const degrees = new Uint32Array(n)
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]
    if (e.sourceIdx === e.targetIdx || e.sourceIdx < 0 || e.targetIdx < 0 || e.sourceIdx >= n || e.targetIdx >= n) {
      continue
    }
    degrees[e.sourceIdx] += 1
    degrees[e.targetIdx] += 1
  }

  const clearance = new Float32Array(n)
  const nodeTier = new Int32Array(n)
  const rawTiers: number[][] = Array.from({ length: TIER_COUNT }, () => [])

  for (let i = 0; i < n; i += 1) {
    const r = computeNodeWorldRadius(nodes[i].kind, degrees[i])
    radii[i] = r
    clearance[i] = computeNodeClearanceRadius(r)
    const tier = getArchitecturalTier(nodes[i])
    nodeTier[i] = tier
    rawTiers[tier].push(i)
  }

  if (n === 1) {
    return {
      xs,
      ys,
      radii,
      clusterTerritories: buildClusterTerritoriesFromPositions(nodes, xs, ys, radii, clusters),
      metrics: {
        durationMs: Math.round((performance.now() - t0) * 100) / 100,
        iterations: 0,
        overlapPairs: 0,
        minGapRatio: 1,
        minX: -radii[0],
        maxX: radii[0],
        minY: -radii[0],
        maxY: radii[0],
      },
    }
  }

  // Assign deterministic human-readable module keys & consistent cross-tier module color indices
  const clusterLabelById = new Map<string, string>()
  if (clusters) {
    for (let i = 0; i < clusters.length; i += 1) {
      const c = clusters[i]
      if (c.id && c.label && !RAW_CLUSTER_HASH_RE.test(c.label)) {
        clusterLabelById.set(c.id, c.label)
      }
    }
  }
  const nodeModuleKey = new Array<string>(n)
  const moduleColorMap = new Map<string, number>()
  const uniqueModules: string[] = []
  for (let i = 0; i < n; i += 1) {
    const mk = extractModuleKey(nodes[i], clusterLabelById)
    nodeModuleKey[i] = mk
    if (!moduleColorMap.has(mk)) {
      moduleColorMap.set(mk, 0)
      uniqueModules.push(mk)
    }
  }
  uniqueModules.sort()
  for (let i = 0; i < uniqueModules.length; i += 1) {
    moduleColorMap.set(uniqueModules[i], i)
  }

  // Collapse empty tiers cleanly & group each tier into compact module sub-blocks
  const activeTiers: number[][] = []
  const tierBlocks: TierModuleBlock[][] = []
  const compactedTier = new Int32Array(n)

  for (let t = 0; t < TIER_COUNT; t += 1) {
    if (rawTiers[t].length === 0) continue
    const compactedIdx = activeTiers.length
    const list = rawTiers[t]

    const byMod = new Map<string, number[]>()
    for (let i = 0; i < list.length; i += 1) {
      const u = list[i]
      compactedTier[u] = compactedIdx
      const mk = nodeModuleKey[u]
      let bucket = byMod.get(mk)
      if (!bucket) {
        bucket = []
        byMod.set(mk, bucket)
      }
      bucket.push(u)
    }

    const blocks: TierModuleBlock[] = []
    const sortedKeys = Array.from(byMod.keys()).sort()
    const flatOrdered: number[] = []
    for (let k = 0; k < sortedKeys.length; k += 1) {
      const key = sortedKeys[k]
      const members = byMod.get(key)!
      members.sort(
        (a, b) =>
          nodes[a].filePath.localeCompare(nodes[b].filePath) ||
          nodes[a].name.localeCompare(nodes[b].name) ||
          a - b,
      )
      blocks.push({
        key,
        label: key,
        colorIdx: moduleColorMap.get(key) ?? k,
        members,
        bary: 0.5,
        cols: 1,
        rows: 1,
        width: 0,
        height: 0,
      })
      for (let i = 0; i < members.length; i += 1) flatOrdered.push(members[i])
    }

    activeTiers.push(flatOrdered)
    tierBlocks.push(blocks)
  }

  // Build flat CSR undirected adjacency for O(V + E) 4-pass alternating barycenter sweeps
  const adjOff = new Int32Array(n + 1)
  for (let i = 0; i < n; i += 1) adjOff[i + 1] = adjOff[i] + degrees[i]
  const adjNbr = new Int32Array(adjOff[n])
  const adjW = new Float32Array(adjOff[n])
  const cursor = new Int32Array(n)
  cursor.set(adjOff.subarray(0, n))

  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]
    const s = e.sourceIdx
    const t = e.targetIdx
    if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
    const w = getBarycenterEdgeWeight(e.kind)
    const ps = cursor[s]++
    adjNbr[ps] = t
    adjW[ps] = w
    const pt = cursor[t]++
    adjNbr[pt] = s
    adjW[pt] = w
  }

  const normRank = new Float32Array(n)
  const updateTierRanks = (tierIdx: number) => {
    const blocks = tierBlocks[tierIdx]
    const flat = activeTiers[tierIdx]
    flat.length = 0
    for (let b = 0; b < blocks.length; b += 1) {
      const mem = blocks[b].members
      for (let i = 0; i < mem.length; i += 1) flat.push(mem[i])
    }
    const len = flat.length
    const denom = Math.max(1, len - 1)
    for (let i = 0; i < len; i += 1) {
      normRank[flat[i]] = len === 1 ? 0.5 : i / denom
    }
  }
  for (let t = 0; t < activeTiers.length; t += 1) updateTierRanks(t)

  // Weighted barycenter crossing-minimization across BOTH module blocks AND intra-module nodes
  const baryScore = new Float32Array(n)
  const sweepTier = (tierIdx: number, direction: 'fromAbove' | 'fromBelow') => {
    const blocks = tierBlocks[tierIdx]
    if (activeTiers[tierIdx].length <= 1) return

    for (let b = 0; b < blocks.length; b += 1) {
      const block = blocks[b]
      const mem = block.members
      let blockSumPos = 0
      let blockSumW = 0
      let fallbackRankSum = 0

      for (let i = 0; i < mem.length; i += 1) {
        const u = mem[i]
        fallbackRankSum += normRank[u]
        const start = adjOff[u]
        const end = adjOff[u + 1]
        let sumPos = 0
        let sumW = 0
        for (let k = start; k < end; k += 1) {
          const v = adjNbr[k]
          const vt = compactedTier[v]
          const match = direction === 'fromAbove' ? vt < tierIdx : vt > tierIdx
          if (!match) continue
          const w = adjW[k]
          sumPos += normRank[v] * w
          sumW += w
        }
        if (sumW > 0) {
          const score = sumPos / sumW
          baryScore[u] = score
          blockSumPos += score * sumW
          blockSumW += sumW
        } else {
          baryScore[u] = normRank[u]
        }
      }

      block.bary = blockSumW > 0 ? blockSumPos / blockSumW : fallbackRankSum / Math.max(1, mem.length)
      if (mem.length > 1) {
        mem.sort((a, bIdx) => baryScore[a] - baryScore[bIdx] || normRank[a] - normRank[bIdx] || a - bIdx)
      }
    }

    if (blocks.length > 1) {
      blocks.sort((a, b) => a.bary - b.bary || a.key.localeCompare(b.key))
    }
    updateTierRanks(tierIdx)
  }

  // 4-pass alternating Top-Down / Bottom-Up barycenter ordering (+ final Top-Down alignment)
  for (let pass = 0; pass < 2; pass += 1) {
    for (let t = 1; t < activeTiers.length; t += 1) sweepTier(t, 'fromAbove')
    for (let t = activeTiers.length - 2; t >= 0; t -= 1) sweepTier(t, 'fromBelow')
  }
  for (let t = 1; t < activeTiers.length; t += 1) sweepTier(t, 'fromAbove')

  // Pack compact 2D module sub-blocks inside each architectural tier (widescreen ~5-6 blocks/row)
  let globalClearSum = 0
  for (let i = 0; i < n; i += 1) globalClearSum += clearance[i]
  const globalAvgC = globalClearSum / n
  const maxBandWidth = Math.max(1880, Math.sqrt(n) * globalAvgC * 5.25)
  const maxBlockCols = n > 5_000 ? 18 : 6
  let yCursor = 0

  const placedBlocks: Array<{ block: TierModuleBlock; tierIdx: number }> = []

  for (let t = 0; t < activeTiers.length; t += 1) {
    const blocks = tierBlocks[t]
    const tierNodes = activeTiers[t]
    let cSum = 0
    for (let i = 0; i < tierNodes.length; i += 1) cSum += clearance[tierNodes[i]]
    const avgC = cSum / Math.max(1, tierNodes.length)
    const cellW = Math.max(avgC * 2.26, 48)
    const cellH = Math.max(avgC * 2.22, 46)
    const blockGapX = Math.max(46, avgC * 2.15)
    const bandGapY = Math.max(44, avgC * 2.0)

    for (let b = 0; b < blocks.length; b += 1) {
      const blk = blocks[b]
      const m = blk.members.length
      const cols = m <= 3 ? m : Math.max(2, Math.min(maxBlockCols, Math.ceil(Math.sqrt(m * 1.55))))
      const rows = Math.ceil(m / cols)
      blk.cols = cols
      blk.rows = rows
      blk.width = (cols - 1) * cellW + avgC * 2.0
      blk.height = (rows - 1) * cellH + avgC * 2.0
    }

    // Partition module blocks into balanced horizontal bands if tier exceeds widescreen width
    const bands: TierModuleBlock[][] = []
    let curBand: TierModuleBlock[] = []
    let curBandW = 0
    for (let b = 0; b < blocks.length; b += 1) {
      const blk = blocks[b]
      const nextW = curBand.length === 0 ? blk.width : curBandW + blockGapX + blk.width
      if (curBand.length > 0 && nextW > maxBandWidth) {
        bands.push(curBand)
        curBand = [blk]
        curBandW = blk.width
      } else {
        curBand.push(blk)
        curBandW = nextW
      }
    }
    if (curBand.length > 0) bands.push(curBand)

    for (let bi = 0; bi < bands.length; bi += 1) {
      const band = bands[bi]
      let bandW = 0
      let bandH = 0
      for (let j = 0; j < band.length; j += 1) {
        bandW += band[j].width + (j > 0 ? blockGapX : 0)
        if (band[j].height > bandH) bandH = band[j].height
      }

      let xCursor = -bandW * 0.5
      for (let j = 0; j < band.length; j += 1) {
        const blk = band[j]
        const mem = blk.members
        const blkCenterY = yCursor + bandH * 0.5
        const startX = xCursor + avgC
        const startY = blkCenterY - ((blk.rows - 1) * cellH) * 0.5

        for (let i = 0; i < mem.length; i += 1) {
          const u = mem[i]
          const col = i % blk.cols
          const row = Math.floor(i / blk.cols)
          xs[u] = startX + col * cellW
          ys[u] = startY + row * cellH
        }
        placedBlocks.push({ block: blk, tierIdx: t })
        xCursor += blk.width + blockGapX
      }

      yCursor += bandH + (bi < bands.length - 1 ? bandGapY : 0)
    }

    const tierGap = Math.max(112, Math.min(240, avgC * 4.4 + 34))
    yCursor += tierGap
  }

  // Exact Spatial-Hash zero-overlap guarantee
  const passes = n > 20_000 ? 16 : n > 8_000 ? 24 : 36
  const resolveRes = resolveGlobalOverlaps(xs, ys, radii, clearance, degrees, n, passes)

  // Center final diagram cleanly around (0, 0)
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < n; i += 1) {
    const r = radii[i]
    if (xs[i] - r < minX) minX = xs[i] - r
    if (xs[i] + r > maxX) maxX = xs[i] + r
    if (ys[i] - r < minY) minY = ys[i] - r
    if (ys[i] + r > maxY) maxY = ys[i] + r
  }
  const midX = (minX + maxX) * 0.5
  const midY = (minY + maxY) * 0.5
  for (let i = 0; i < n; i += 1) {
    xs[i] -= midX
    ys[i] -= midY
  }
  minX -= midX
  maxX -= midX
  minY -= midY
  maxY -= midY

  // Emit compact architectural module bounds (`halfW`, `halfH`) around tier-module blocks (<= 210)
  const sortedFrames = placedBlocks
    .filter((entry) => entry.block.members.length >= 2)
    .sort((a, b) => b.block.members.length - a.block.members.length || a.tierIdx - b.tierIdx)
    .slice(0, 210)

  const clusterTerritories: ClusterTerritory[] = sortedFrames.map(({ block, tierIdx }) => {
    const mem = block.members
    let bMinX = Infinity
    let bMaxX = -Infinity
    let bMinY = Infinity
    let bMaxY = -Infinity
    for (let i = 0; i < mem.length; i += 1) {
      const u = mem[i]
      const r = radii[u]
      if (xs[u] - r < bMinX) bMinX = xs[u] - r
      if (xs[u] + r > bMaxX) bMaxX = xs[u] + r
      if (ys[u] - r < bMinY) bMinY = ys[u] - r
      if (ys[u] + r > bMaxY) bMaxY = ys[u] + r
    }
    const pad = 14
    const cx = (bMinX + bMaxX) * 0.5
    const cy = (bMinY + bMaxY) * 0.5
    const halfW = (bMaxX - bMinX) * 0.5 + pad
    const halfH = (bMaxY - bMinY) * 0.5 + pad
    return {
      id: `tier${tierIdx}:${block.key}`,
      label: block.label,
      cx,
      cy,
      radius: Math.hypot(halfW, halfH),
      halfW,
      halfH,
      count: mem.length,
      colorHex: getClusterColor(block.colorIdx),
    }
  })

  return {
    xs,
    ys,
    radii,
    clusterTerritories,
    metrics: {
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      iterations: resolveRes.iterations,
      overlapPairs: resolveRes.audit.overlapPairs,
      minGapRatio: resolveRes.audit.minGapRatio,
      minX,
      maxX,
      minY,
      maxY,
    },
  }
}
