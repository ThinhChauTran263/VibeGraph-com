/**
 * Mode 2 ('concentric'): Structural Concentric Rings Layout (Non-FA2, 100% deterministic).
 *
 * Inspired by GitNexus `circles-layout.ts`, engineered to scale cleanly from 1 to 50k+ nodes:
 * - Ring 0 (inner):  project / package / module / namespace
 * - Ring 1:          file / route / api_endpoint
 * - Ring 2:          class / interface / struct / trait / enum / db_model / record
 * - Ring 3 (outer):  method / function / constructor / field / property / variable
 *
 * Features subtree-weighted parent-centered angular sector allocation, dynamic radial
 * annulus tracks for large rings (zero center-hole blowup at 25k–50k nodes), and
 * Spatial-Hash zero-overlap cleanup (`overlapPairs === 0`).
 */
import { normalizeKindKey } from '../palette'
import {
  computeNodeClearanceRadius,
  computeNodeWorldRadius,
  CONTAINMENT_EDGE_KINDS,
} from './clusterPartition'
import { resolveGlobalOverlaps } from './overlapResolver'
import {
  buildClusterTerritoriesFromPositions,
  type YifanHuLayoutInput,
  type YifanHuLayoutOutput,
} from './yifanHuLayout'

const TWO_PI = Math.PI * 2
const RING_COUNT = 4

const KIND_TO_RING: Record<string, number> = {
  // Ring 0 — structural containers
  project: 0,
  package: 0,
  module: 0,
  namespace: 0,
  folder: 0,

  // Ring 1 — files & entry routes
  file: 1,
  route: 1,
  api_endpoint: 1,
  apiendpoint: 1,
  section: 1,
  import: 1,

  // Ring 2 — types & data models
  class: 2,
  interface: 2,
  struct: 2,
  trait: 2,
  enum: 2,
  db_model: 2,
  dbmodel: 2,
  record: 2,
  type: 2,
  union: 2,
  typedef: 2,

  // Ring 3 — executable & member symbols
  method: 3,
  function: 3,
  constructor: 3,
  field: 3,
  property: 3,
  variable: 3,
  localvariable: 3,
  constant: 3,
  annotation: 3,
}

function getStructuralRing(kind: string): number {
  return KIND_TO_RING[normalizeKindKey(kind)] ?? 3
}

function normalizeAngle(a: number): number {
  const m = a % TWO_PI
  return m < 0 ? m + TWO_PI : m
}

function shortestAngleDiff(from: number, to: number): number {
  let d = (to - from) % TWO_PI
  if (d > Math.PI) d -= TWO_PI
  if (d < -Math.PI) d += TWO_PI
  return d
}

interface RingSector {
  parentIdx: number
  targetAngle: number
  centerAngle: number
  arcSpan: number
  members: number[]
}

/**
 * Computes non-overlapping angular sectors centered near each parent's angle.
 * Uses circular interval relaxation so large parent groups radiate cleanly without colliding.
 */
function packRingSectors(sectors: RingSector[]): void {
  const count = sectors.length
  if (count === 0) return
  if (count === 1) {
    sectors[0].centerAngle = normalizeAngle(sectors[0].targetAngle)
    return
  }

  sectors.sort((a, b) => a.targetAngle - b.targetAngle || a.parentIdx - b.parentIdx)
  for (let i = 0; i < count; i += 1) {
    sectors[i].centerAngle = sectors[i].targetAngle
  }

  // Ensure total angular budget fits strictly within 2*PI
  let totalArc = 0
  for (let i = 0; i < count; i += 1) totalArc += sectors[i].arcSpan
  const scale = totalArc > TWO_PI * 0.96 ? (TWO_PI * 0.96) / totalArc : 1
  if (scale < 1) {
    for (let i = 0; i < count; i += 1) sectors[i].arcSpan *= scale
  }

  // Iterative circular interval overlap relaxation while pulling softly toward parent angle
  for (let pass = 0; pass < 10; pass += 1) {
    for (let i = 0; i < count; i += 1) {
      const a = sectors[i]
      const b = sectors[(i + 1) % count]
      const minGap = (a.arcSpan + b.arcSpan) * 0.5 + 0.012
      let diff = b.centerAngle - a.centerAngle
      if (i === count - 1) diff += TWO_PI
      if (diff < minGap) {
        const push = (minGap - diff) * 0.5
        a.centerAngle -= push
        b.centerAngle += push
      }
    }
    const pull = pass < 6 ? 0.14 : 0.04
    for (let i = 0; i < count; i += 1) {
      const s = sectors[i]
      s.centerAngle = normalizeAngle(
        s.centerAngle + shortestAngleDiff(s.centerAngle, s.targetAngle) * pull,
      )
    }
    sectors.sort((a, b) => a.centerAngle - b.centerAngle || a.parentIdx - b.parentIdx)
  }

  // Close any residual angular gap cleanly by tiling relaxed sector order around the full 360° circle,
  // anchored to minimize mean angular drift from parent angles (zero Pac-Man bite!).
  let sumSpan = 0
  for (let i = 0; i < count; i += 1) sumSpan += sectors[i].arcSpan
  const fullScale = TWO_PI / Math.max(1e-6, sumSpan)
  for (let i = 0; i < count; i += 1) sectors[i].arcSpan *= fullScale

  // Place contiguous sectors starting at 0, then rigidly rotate by optimal circular phase
  const relCenter = new Float64Array(count)
  let acc = 0
  let sinDrift = 0
  let cosDrift = 0
  for (let i = 0; i < count; i += 1) {
    const c = acc + sectors[i].arcSpan * 0.5
    relCenter[i] = c
    const diff = sectors[i].targetAngle - c
    const w = sectors[i].members.length
    sinDrift += Math.sin(diff) * w
    cosDrift += Math.cos(diff) * w
    acc += sectors[i].arcSpan
  }
  const phaseShift = Math.atan2(sinDrift, cosDrift)
  for (let i = 0; i < count; i += 1) {
    sectors[i].centerAngle = normalizeAngle(relCenter[i] + phaseShift)
  }
}

export function computeConcentricLayout(input: YifanHuLayoutInput): YifanHuLayoutOutput {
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
  const nodeRing = new Int32Array(n)
  const rings: number[][] = Array.from({ length: RING_COUNT }, () => [])

  for (let i = 0; i < n; i += 1) {
    const r = computeNodeWorldRadius(nodes[i].kind, degrees[i])
    radii[i] = r
    clearance[i] = computeNodeClearanceRadius(r)
    const ring = getStructuralRing(nodes[i].kind)
    nodeRing[i] = ring
    rings[ring].push(i)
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

  // Build parent-child hierarchy preferring strictly inner structural rings
  const primaryParent = new Int32Array(n).fill(-1)
  const parentRingScore = new Int32Array(n).fill(-1)

  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]
    const s = e.sourceIdx
    const t = e.targetIdx
    if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
    const ek = normalizeKindKey(e.kind)
    const isContainment = CONTAINMENT_EDGE_KINDS.has(ek)
    const rs = nodeRing[s]
    const rt = nodeRing[t]

    if (rs < rt) {
      const score = rs * 10 + (isContainment ? 5 : 1)
      if (score > parentRingScore[t]) {
        parentRingScore[t] = score
        primaryParent[t] = s
      }
    } else if (rt < rs && isContainment) {
      const score = rt * 10 + 4
      if (score > parentRingScore[s]) {
        parentRingScore[s] = score
        primaryParent[s] = t
      }
    }
  }

  // File-path & cluster fallback for nodes lacking explicit containment edges
  const fileNodeByPath = new Map<string, number>()
  const pkgNodeByCluster = new Map<string, number>()
  for (let i = 0; i < n; i += 1) {
    if (nodeRing[i] === 1 && nodes[i].filePath && !fileNodeByPath.has(nodes[i].filePath)) {
      fileNodeByPath.set(nodes[i].filePath, i)
    }
    if (nodeRing[i] === 0 && nodes[i].clusterId && !pkgNodeByCluster.has(nodes[i].clusterId)) {
      pkgNodeByCluster.set(nodes[i].clusterId, i)
    }
  }
  for (let i = 0; i < n; i += 1) {
    if (primaryParent[i] !== -1) continue
    if (nodeRing[i] > 1 && nodes[i].filePath) {
      const fileIdx = fileNodeByPath.get(nodes[i].filePath)
      if (fileIdx !== undefined) {
        primaryParent[i] = fileIdx
        continue
      }
    }
    if (nodeRing[i] > 0 && nodes[i].clusterId) {
      const pkgIdx = pkgNodeByCluster.get(nodes[i].clusterId)
      if (pkgIdx !== undefined) {
        primaryParent[i] = pkgIdx
      }
    }
  }

  // Bottom-up descendant subtree weight for proportional inner-ring angular wedges
  const subtreeWeight = new Int32Array(n).fill(1)
  for (let r = RING_COUNT - 1; r > 0; r -= 1) {
    const members = rings[r]
    for (let i = 0; i < members.length; i += 1) {
      const u = members[i]
      const p = primaryParent[u]
      if (p !== -1) subtreeWeight[p] += subtreeWeight[u]
    }
  }

  const nodeAngle = new Float32Array(n)
  const placed = new Uint8Array(n)
  let prevOuterR = 0
  let firstActiveRing = -1

  for (let r = 0; r < RING_COUNT; r += 1) {
    const ringNodes = rings[r]
    const m = ringNodes.length
    if (m === 0) continue

    let cSum = 0
    for (let i = 0; i < m; i += 1) cSum += clearance[ringNodes[i]]
    const avgC = cSum / m
    const chordStep = avgC * 2.28
    const trackStep = avgC * 2.38

    // Compute circumference-aware radial annulus [baseR .. outerR] scaling cleanly up to 50k nodes
    const isInnermost = firstActiveRing === -1
    if (isInnermost) firstActiveRing = r

    const ringGap = isInnermost ? 0 : Math.max(105, avgC * 4.4)
    const minBaseR = isInnermost
      ? m === 1
        ? 0
        : Math.max(72, Math.min(260, (m * chordStep) / TWO_PI))
      : prevOuterR + ringGap

    // Cap single-ring radius so huge outer rings form sleek multi-track planetary bands
    const maxPreferredBaseR = Math.max(minBaseR, Math.sqrt(m) * avgC * 2.75)
    let baseR = Math.min(Math.max(minBaseR, (m * chordStep) / TWO_PI), maxPreferredBaseR)
    if (isInnermost && m === 1) baseR = 0

    let subTracks = 1
    if (baseR > 0) {
      let capacity = Math.max(1, Math.floor((TWO_PI * baseR) / chordStep))
      while (capacity < m) {
        subTracks += 1
        capacity += Math.max(1, Math.floor((TWO_PI * (baseR + (subTracks - 1) * trackStep)) / chordStep))
      }
    }

    const placeGroupInArc = (
      members: readonly number[],
      centerAngle: number,
      arcSpan: number,
    ): void => {
      const gLen = members.length
      if (gLen === 0) return
      if (baseR === 0 && gLen === 1) {
        const u = members[0]
        xs[u] = 0
        ys[u] = 0
        nodeAngle[u] = 0
        placed[u] = 1
        return
      }
      const startA = centerAngle - arcSpan * 0.5
      const perTrack = Math.ceil(gLen / subTracks)
      for (let i = 0; i < gLen; i += 1) {
        const u = members[i]
        const track = i % subTracks
        const slot = Math.floor(i / subTracks)
        const slotsOnTrack = Math.min(
          perTrack,
          Math.max(1, Math.ceil((gLen - track) / subTracks)),
        )
        const frac = (slot + 0.5) / slotsOnTrack
        const angle = normalizeAngle(startA + frac * arcSpan)
        const rad = baseR + track * trackStep
        xs[u] = Math.cos(angle) * rad
        ys[u] = Math.sin(angle) * rad
        nodeAngle[u] = angle
        placed[u] = 1
      }
    }

    if (isInnermost) {
      // Innermost active ring: sort by cluster + name and allocate subtree-weighted wedges
      ringNodes.sort(
        (a, b) =>
          nodes[a].clusterId.localeCompare(nodes[b].clusterId) ||
          nodes[a].filePath.localeCompare(nodes[b].filePath) ||
          nodes[a].name.localeCompare(nodes[b].name) ||
          a - b,
      )
      if (m === 1) {
        placeGroupInArc(ringNodes, 0, TWO_PI)
      } else {
        let totalW = 0
        for (let i = 0; i < m; i += 1) totalW += Math.sqrt(subtreeWeight[ringNodes[i]])
        let angleCursor = -Math.PI * 0.5
        for (let i = 0; i < m; i += 1) {
          const u = ringNodes[i]
          const wedge = (Math.sqrt(subtreeWeight[u]) / totalW) * TWO_PI
          const angle = normalizeAngle(angleCursor + wedge * 0.5)
          const track = i % subTracks
          const rad = baseR + track * trackStep
          xs[u] = Math.cos(angle) * rad
          ys[u] = Math.sin(angle) * rad
          nodeAngle[u] = angle
          placed[u] = 1
          angleCursor += wedge
        }
      }
    } else {
      // Outer rings: group by placed parent (or cluster-bucketed orphans) and center on parent angle
      const byParent = new Map<number, number[]>()
      const orphanGroups = new Map<string, number[]>()

      for (let i = 0; i < m; i += 1) {
        const u = ringNodes[i]
        const p = primaryParent[u]
        if (p !== -1 && placed[p]) {
          let list = byParent.get(p)
          if (!list) {
            list = []
            byParent.set(p, list)
          }
          list.push(u)
        } else {
          const key = nodes[u].clusterId || nodes[u].filePath || '__orphan__'
          let list = orphanGroups.get(key)
          if (!list) {
            list = []
            orphanGroups.set(key, list)
          }
          list.push(u)
        }
      }

      const sectors: RingSector[] = []
      const totalSpanBudget = TWO_PI * 0.94

      for (const [pIdx, members] of byParent) {
        members.sort((a, b) => nodes[a].name.localeCompare(nodes[b].name) || a - b)
        sectors.push({
          parentIdx: pIdx,
          targetAngle: nodeAngle[pIdx],
          centerAngle: nodeAngle[pIdx],
          arcSpan: Math.max(0.015, (members.length / m) * totalSpanBudget),
          members,
        })
      }

      const sortedOrphanKeys = Array.from(orphanGroups.keys()).sort()
      const orphanCount = sortedOrphanKeys.length
      for (let oi = 0; oi < orphanCount; oi += 1) {
        const key = sortedOrphanKeys[oi]
        const members = orphanGroups.get(key)!
        members.sort((a, b) => nodes[a].name.localeCompare(nodes[b].name) || a - b)
        const orphanAngle = normalizeAngle(((oi + 0.5) / Math.max(1, orphanCount)) * TWO_PI)
        sectors.push({
          parentIdx: -1 - oi,
          targetAngle: orphanAngle,
          centerAngle: orphanAngle,
          arcSpan: Math.max(0.015, (members.length / m) * totalSpanBudget),
          members,
        })
      }

      packRingSectors(sectors)
      for (let s = 0; s < sectors.length; s += 1) {
        const sec = sectors[s]
        placeGroupInArc(sec.members, sec.centerAngle, sec.arcSpan)
      }
    }

    prevOuterR = baseR + (subTracks - 1) * trackStep + avgC
  }

  // Exact Spatial-Hash zero-overlap guarantee
  const passes = n > 20_000 ? 16 : n > 8_000 ? 24 : 36
  const resolveRes = resolveGlobalOverlaps(xs, ys, radii, clearance, degrees, n, passes)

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

  const clusterTerritories = buildClusterTerritoriesFromPositions(nodes, xs, ys, radii, clusters)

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
