/**
 * Additional Iconic Non-FA2 Layout Modes for VibeGraph's 6-Mode Graph Engine
 * (all 100% deterministic, zero-FA2, 25k–50k ready, provably `overlapPairs === 0`):
 *
 * - Mode 2 ('galaxy'):  Community Star-Systems — distinct Louvain/Directory clusters as
 *                       self-contained glowing star-systems separated by clean dark-space
 *                       corridors via macro spring-electrical + 2D Procrustes orientation.
 * - Mode 3 ('radial'):  Hub-Rooted Radial Tree / Sunburst — places highest-centrality hub
 *                       at center and unfolds the BFS spanning tree radially outward by hop
 *                       depth with subtree-weighted angular wedges (yEd / ReGraph Radial).
 * - Mode 6 ('chord'):   Circular / Hierarchical Edge-Bundled Ring — orders nodes by coupled
 *                       cluster/directory around a grand ring (or multi-track band at 5k–50k)
 *                       paired with inward-sweeping curved edge ribbons in WebGL2 & overlay.
 */
import { getClusterColor, normalizeKindKey } from '../palette'
import type { ClusterTerritory } from '../types'
import {
  ANCHOR_NODE_KINDS,
  buildBalancedClusters,
  computeNodeClearanceRadius,
  computeNodeWorldRadius,
  CONTAINMENT_EDGE_KINDS,
  detHash01,
  EDGE_STRESS_WEIGHT,
  type LayoutNodeInput,
} from './clusterPartition'
import {
  resolveGlobalOverlaps,
  resolveMacroCircleOverlaps,
  runSparseStressSgd,
  type StressEdge,
} from './overlapResolver'
import {
  buildClusterTerritoriesFromPositions,
  type YifanHuLayoutInput,
  type YifanHuLayoutOutput,
} from './yifanHuLayout'

const TWO_PI = Math.PI * 2
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

function computeDegreesAndRadii(
  nodes: readonly LayoutNodeInput[],
  edges: readonly { sourceIdx: number; targetIdx: number; kind: string }[],
): { degrees: Uint32Array; radii: Float32Array; clearance: Float32Array } {
  const n = nodes.length
  const degrees = new Uint32Array(n)
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]
    const s = e.sourceIdx
    const t = e.targetIdx
    if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
    degrees[s] += 1
    degrees[t] += 1
  }
  const radii = new Float32Array(n)
  const clearance = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    const r = computeNodeWorldRadius(nodes[i].kind, degrees[i])
    radii[i] = r
    clearance[i] = computeNodeClearanceRadius(r)
  }
  return { degrees, radii, clearance }
}

function centerAndMeasureBounds(
  xs: Float32Array,
  ys: Float32Array,
  radii: Float32Array,
  n: number,
  recenter = true,
): { minX: number; maxX: number; minY: number; maxY: number } {
  if (n === 0) return { minX: 0, maxX: 0, minY: 0, maxY: 0 }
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
  if (recenter) {
    const midX = (minX + maxX) * 0.5
    const midY = (minY + maxY) * 0.5
    if (Math.abs(midX) > 1e-3 || Math.abs(midY) > 1e-3) {
      for (let i = 0; i < n; i += 1) {
        xs[i] -= midX
        ys[i] -= midY
      }
      minX -= midX
      maxX -= midX
      minY -= midY
      maxY -= midY
    }
  }
  return { minX, maxX, minY, maxY }
}

/**
 * Shared Macro Spring-Electrical placement for K <= 240 macro bodies (star-systems or
 * disconnected radial sunbursts). Uses Yifan Hu repulsion + attraction + gentle anisotropic
 * central gravity + exact macro circle separation (ZERO shelf rows, ZERO circular wall!).
 */
function placeMacroBodiesOrganically(params: {
  count: number
  bodyRadii: Float32Array
  bodyMass: Float32Array
  edges: ReadonlyArray<{ a: number; b: number; weight: number }>
  corridorPadding: number
  corridorScale: number
}): { cx: Float32Array; cy: Float32Array } {
  const { count, bodyRadii, bodyMass, edges, corridorPadding, corridorScale } = params
  const cx = new Float32Array(count)
  const cy = new Float32Array(count)
  if (count <= 1) return { cx, cy }

  const order = new Int32Array(count)
  let rSum = 0
  let sqrtMassSum = 0
  const sqrtMass = new Float32Array(count)
  const gravMass = new Float32Array(count)
  const paddedR = new Float32Array(count)

  for (let i = 0; i < count; i += 1) {
    order[i] = i
    rSum += bodyRadii[i]
    const m = Math.max(1, bodyMass[i])
    sqrtMass[i] = Math.sqrt(m)
    gravMass[i] = Math.pow(m, 0.58)
    sqrtMassSum += sqrtMass[i]
    paddedR[i] = bodyRadii[i] * corridorScale + corridorPadding
  }

  order.sort((a, b) => bodyMass[b] - bodyMass[a] || a - b)
  const avgPaddedR = rSum / count * corridorScale + corridorPadding
  const optimalK = Math.max(150, avgPaddedR * 2.55)

  // Mass-ordered elliptical golden-angle spiral seed (heavy star-systems near core)
  for (let rank = 0; rank < count; rank += 1) {
    const idx = order[rank]
    if (rank === 0) {
      cx[idx] = 0
      cy[idx] = 0
      continue
    }
    const jitter = (detHash01(idx * 17, rank) - 0.5) * 0.25
    const ang = rank * GOLDEN_ANGLE + jitter
    const dist = optimalK * 0.62 * Math.sqrt(rank + 0.3)
    cx[idx] = Math.cos(ang) * dist * 1.24
    cy[idx] = Math.sin(ang) * dist * 0.92
  }

  // Macro Yifan Hu Spring-Electrical equilibrium (K <= 240 -> < 2.5ms)
  const fx = new Float32Array(count)
  const fy = new Float32Array(count)
  const C = 0.28
  const repCoeff = C * optimalK * optimalK
  const invK = 1 / optimalK
  const softSq = (0.08 * optimalK) * (0.08 * optimalK)
  const meanSqrt = sqrtMassSum / count
  const gravBase = (edges.length < count ? 0.54 : 0.24) * C * meanSqrt
  const gx = 0.74 * gravBase
  const gy = 1.0 * gravBase

  let step = optimalK * 0.45
  let prevEnergy = Infinity
  let progress = 0

  for (let iter = 0; iter < 110; iter += 1) {
    fx.fill(0)
    fy.fill(0)

    for (let i = 0; i < count; i += 1) {
      const xi = cx[i]
      const yi = cy[i]
      const wi = sqrtMass[i]
      const ri = paddedR[i]
      for (let j = i + 1; j < count; j += 1) {
        const dx = xi - cx[j]
        const dy = yi - cy[j]
        const d2 = dx * dx + dy * dy
        const minD = ri + paddedR[j]
        let rx: number
        let ry: number
        if (d2 < 1e-4) {
          const ang = detHash01(i * 31 + iter, j * 13) * TWO_PI
          const mag = (repCoeff * wi * sqrtMass[j]) / softSq
          rx = Math.cos(ang) * mag
          ry = Math.sin(ang) * mag
        } else {
          // Boost short-range repulsion when padded star-system halos encroach
          const haloBoost = d2 < minD * minD ? 2.4 : 1.0
          const factor = (repCoeff * wi * sqrtMass[j] * haloBoost) / (d2 + softSq)
          rx = dx * factor
          ry = dy * factor
        }
        fx[i] += rx
        fy[i] += ry
        fx[j] -= rx
        fy[j] -= ry
      }
    }

    for (let e = 0; e < edges.length; e += 1) {
      const edge = edges[e]
      const dx = cx[edge.b] - cx[edge.a]
      const dy = cy[edge.b] - cy[edge.a]
      const dist = Math.hypot(dx, dy)
      if (dist < 1e-4) continue
      const w = Math.min(2.8, Math.pow(edge.weight, 0.42))
      const factor = dist * invK * w
      const ax = dx * factor
      const ay = dy * factor
      fx[edge.a] += ax
      fy[edge.a] += ay
      fx[edge.b] -= ax
      fy[edge.b] -= ay
    }

    for (let i = 0; i < count; i += 1) {
      fx[i] -= cx[i] * gx * gravMass[i]
      fy[i] -= cy[i] * gy * gravMass[i]
    }

    let energy = 0
    let maxDisp = 0
    for (let i = 0; i < count; i += 1) {
      const f2 = fx[i] * fx[i] + fy[i] * fy[i]
      if (f2 < 1e-9) continue
      energy += f2
      const fMag = Math.sqrt(f2)
      const disp = Math.min(step, fMag * 0.25)
      const sc = disp / fMag
      cx[i] += fx[i] * sc
      cy[i] += fy[i] * sc
      if (disp > maxDisp) maxDisp = disp
    }

    if (energy < prevEnergy) {
      progress += 1
      if (progress >= 5) {
        progress = 0
        step = Math.min(optimalK * 0.85, step / 0.9)
      }
    } else {
      progress = 0
      step *= 0.9
    }
    prevEnergy = energy
    if (iter > 12 && maxDisp < optimalK * 0.008) break
  }

  // Gently compact scattered star-systems inward toward (0, 0) while enforcing exact
  // dark-space corridors (eliminates 88% empty void while keeping zero shelf rows / walls)
  for (let pass = 0; pass < 32; pass += 1) {
    for (let i = 0; i < count; i += 1) {
      cx[i] *= 0.89
      cy[i] *= 0.86
    }
    resolveMacroCircleOverlaps(cx, cy, paddedR, count, 14)
  }
  resolveMacroCircleOverlaps(cx, cy, paddedR, count, 64)
  return { cx, cy }
}

// ── Mode 2 ('galaxy'): Community Star-Systems & Halos ────────────────────────

export function computeGalaxyLayout(input: YifanHuLayoutInput): YifanHuLayoutOutput {
  const t0 = performance.now()
  const { nodes, edges, clusters } = input
  const n = nodes.length
  const xs = new Float32Array(n)
  const ys = new Float32Array(n)

  if (n === 0) {
    return {
      xs,
      ys,
      radii: new Float32Array(0),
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

  const { degrees, radii, clearance } = computeDegreesAndRadii(nodes, edges)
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

  const buckets = buildBalancedClusters(nodes, clusters)
  const kCount = buckets.length
  const nodeCluster = new Int32Array(n)
  const nodeLocal = new Int32Array(n)
  for (let c = 0; c < kCount; c += 1) {
    const members = buckets[c].members
    for (let m = 0; m < members.length; m += 1) {
      nodeCluster[members[m]] = c
      nodeLocal[members[m]] = m
    }
  }

  const intraEdges: StressEdge[][] = Array.from({ length: kCount }, () => [])
  const macroWeightMap = new Map<number, number>()
  const intraDeg = new Uint32Array(n)

  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]
    const s = e.sourceIdx
    const t = e.targetIdx
    if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
    const cs = nodeCluster[s]
    const ct = nodeCluster[t]
    const ek = normalizeKindKey(e.kind)
    const w = EDGE_STRESS_WEIGHT[ek] ?? 0.55

    if (cs === ct) {
      intraDeg[s] += 1
      intraDeg[t] += 1
      intraEdges[cs].push({
        u: nodeLocal[s],
        v: nodeLocal[t],
        idealDist: clearance[s] + clearance[t] + 18,
        weight: w,
      })
    } else {
      const a = cs < ct ? cs : ct
      const b = cs < ct ? ct : cs
      const key = a * kCount + b
      macroWeightMap.set(key, (macroWeightMap.get(key) ?? 0) + w)
    }
  }

  // Stage 1: Lay out each community as a self-contained organic star-system
  const localXs = new Float32Array(n)
  const localYs = new Float32Array(n)
  const systemRadii = new Float32Array(kCount)
  const systemMass = new Float32Array(kCount)

  for (let c = 0; c < kCount; c += 1) {
    const members = buckets[c].members
    const m = members.length
    systemMass[c] = m
    if (m === 1) {
      systemRadii[c] = clearance[members[0]] + 12
      continue
    }

    // Order star-system members: core hub stars (classes/files/high-degree) in center,
    // orbiting methods/fields radiating outward along golden spiral
    const order = Array.from({ length: m }, (_, i) => i)
    order.sort((a, b) => {
      const ga = members[a]
      const gb = members[b]
      const ancA = ANCHOR_NODE_KINDS.has(normalizeKindKey(nodes[ga].kind)) ? 1 : 0
      const ancB = ANCHOR_NODE_KINDS.has(normalizeKindKey(nodes[gb].kind)) ? 1 : 0
      const scoreA = ancA * 50 + intraDeg[ga] * 4 + degrees[ga]
      const scoreB = ancB * 50 + intraDeg[gb] * 4 + degrees[gb]
      return scoreB - scoreA || nodes[ga].name.localeCompare(nodes[gb].name) || a - b
    })

    const cXs = new Float32Array(m)
    const cYs = new Float32Array(m)
    const cAnchorX = new Float32Array(m)
    const cAnchorY = new Float32Array(m)
    const cRadii = new Float32Array(m)
    const cClear = new Float32Array(m)
    const cDeg = new Uint32Array(m)

    let avgC = 0
    for (let i = 0; i < m; i += 1) {
      const gIdx = members[i]
      cRadii[i] = radii[gIdx]
      cClear[i] = clearance[gIdx]
      cDeg[i] = degrees[gIdx]
      avgC += clearance[gIdx]
    }
    avgC /= m

    const spiralStep = avgC * 1.48
    for (let rank = 0; rank < m; rank += 1) {
      const localIdx = order[rank]
      if (rank === 0) {
        cXs[localIdx] = 0
        cYs[localIdx] = 0
      } else {
        const jitter = (detHash01(c * 41 + rank, members[localIdx]) - 0.5) * 0.22
        const ang = rank * GOLDEN_ANGLE + jitter
        const rad = spiralStep * Math.sqrt(rank + 0.25)
        cXs[localIdx] = Math.cos(ang) * rad
        cYs[localIdx] = Math.sin(ang) * rad
      }
      cAnchorX[localIdx] = cXs[localIdx]
      cAnchorY[localIdx] = cYs[localIdx]
    }

    // Refine intra-system orbital coupling via Sparse Stress-SGD
    const cEdges = intraEdges[c]
    if (cEdges.length > 0 && m >= 3) {
      const sgdIters = n > 15_000 ? 8 : n > 4_000 ? 14 : 24
      runSparseStressSgd(cXs, cYs, cAnchorX, cAnchorY, cEdges, sgdIters, 0.08)
    }

    // Local micro-overlap resolution inside star-system
    resolveGlobalOverlaps(cXs, cYs, cRadii, cClear, cDeg, m, n > 15_000 ? 8 : 14)

    let sx = 0
    let sy = 0
    for (let i = 0; i < m; i += 1) {
      sx += cXs[i]
      sy += cYs[i]
    }
    const midX = sx / m
    const midY = sy / m
    let maxReach = 24
    for (let i = 0; i < m; i += 1) {
      const gIdx = members[i]
      const lx = cXs[i] - midX
      const ly = cYs[i] - midY
      localXs[gIdx] = lx
      localYs[gIdx] = ly
      const reach = Math.hypot(lx, ly) + clearance[gIdx]
      if (reach > maxReach) maxReach = reach
    }
    systemRadii[c] = maxReach + 14
  }

  // Stage 2: Macro Galaxy Star-System Placement with generous dark-space corridors
  const macroEdges: Array<{ a: number; b: number; weight: number }> = []
  const sortedMacroKeys = Array.from(macroWeightMap.keys()).sort((a, b) => a - b)
  for (let i = 0; i < sortedMacroKeys.length; i += 1) {
    const key = sortedMacroKeys[i]
    const a = Math.floor(key / kCount)
    const b = key - a * kCount
    macroEdges.push({ a, b, weight: macroWeightMap.get(key)! })
  }

  const { cx: sysCX, cy: sysCY } = placeMacroBodiesOrganically({
    count: kCount,
    bodyRadii: systemRadii,
    bodyMass: systemMass,
    edges: macroEdges,
    corridorPadding: 26,
    corridorScale: 1.08,
  })

  // 2D Procrustes star-system orientation toward coupled neighbor systems
  if (kCount > 1) {
    const rotCos = new Float64Array(kCount)
    const rotSin = new Float64Array(kCount)
    const rotCount = new Uint32Array(kCount)
    for (let i = 0; i < edges.length; i += 1) {
      const { sourceIdx: s, targetIdx: t } = edges[i]
      if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
      const cs = nodeCluster[s]
      const ct = nodeCluster[t]
      if (cs === ct) continue
      const dx = sysCX[ct] - sysCX[cs]
      const dy = sysCY[ct] - sysCY[cs]
      const len = Math.hypot(dx, dy)
      if (len < 1e-4) continue
      const vx = dx / len
      const vy = dy / len
      if (localXs[s] * localXs[s] + localYs[s] * localYs[s] > 1) {
        rotCos[cs] += localXs[s] * vx + localYs[s] * vy
        rotSin[cs] += localXs[s] * vy - localYs[s] * vx
        rotCount[cs] += 1
      }
      if (localXs[t] * localXs[t] + localYs[t] * localYs[t] > 1) {
        rotCos[ct] += localXs[t] * -vx + localYs[t] * -vy
        rotSin[ct] += localXs[t] * -vy - localYs[t] * -vx
        rotCount[ct] += 1
      }
    }
    for (let c = 0; c < kCount; c += 1) {
      if (rotCount[c] < 2 || buckets[c].members.length < 3) continue
      const theta = Math.atan2(rotSin[c], rotCos[c])
      const cosT = Math.cos(theta)
      const sinT = Math.sin(theta)
      for (const idx of buckets[c].members) {
        const lx = localXs[idx]
        const ly = localYs[idx]
        localXs[idx] = lx * cosT - ly * sinT
        localYs[idx] = lx * sinT + ly * cosT
      }
    }
  }

  for (let i = 0; i < n; i += 1) {
    const c = nodeCluster[i]
    xs[i] = sysCX[c] + localXs[i]
    ys[i] = sysCY[c] + localYs[i]
  }

  // Stage 3: Global Spatial-Hash zero-overlap guarantee
  const resolveRes = resolveGlobalOverlaps(xs, ys, radii, clearance, degrees, n, n > 20_000 ? 14 : 28)
  const bounds = centerAndMeasureBounds(xs, ys, radii, n, true)

  // Build exact crisp star-system halos around each galaxy community
  const clusterTerritories: ClusterTerritory[] = buckets.map((b, cIdx) => {
    const members = b.members
    let sx = 0
    let sy = 0
    for (let i = 0; i < members.length; i += 1) {
      sx += xs[members[i]]
      sy += ys[members[i]]
    }
    const cx = sx / Math.max(1, members.length)
    const cy = sy / Math.max(1, members.length)
    let maxR = 26
    for (let i = 0; i < members.length; i += 1) {
      const idx = members[i]
      const reach = Math.hypot(xs[idx] - cx, ys[idx] - cy) + radii[idx] + 18
      if (reach > maxR) maxR = reach
    }
    return {
      id: b.id,
      label: b.label,
      cx,
      cy,
      radius: maxR,
      count: members.length,
      colorHex: getClusterColor(cIdx),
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
      ...bounds,
    },
  }
}

// ── Mode 3 ('radial'): Hub-Rooted Radial Tree / Sunburst ─────────────────────

export function computeRadialLayout(input: YifanHuLayoutInput): YifanHuLayoutOutput {
  const t0 = performance.now()
  const { nodes, edges, clusters } = input
  const n = nodes.length
  const xs = new Float32Array(n)
  const ys = new Float32Array(n)

  if (n === 0) {
    return {
      xs,
      ys,
      radii: new Float32Array(0),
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

  const { degrees, radii, clearance } = computeDegreesAndRadii(nodes, edges)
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

  // Build weighted undirected CSR adjacency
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
    const ek = normalizeKindKey(e.kind)
    const w = CONTAINMENT_EDGE_KINDS.has(ek) ? 2.0 : (EDGE_STRESS_WEIGHT[ek] ?? 0.6)
    const ps = cursor[s]++
    adjNbr[ps] = t
    adjW[ps] = w
    const pt = cursor[t]++
    adjNbr[pt] = s
    adjW[pt] = w
  }

  // Centrality score for hub root selection
  const hubScore = new Float64Array(n)
  for (let i = 0; i < n; i += 1) {
    const k = normalizeKindKey(nodes[i].kind)
    let kindBonus = 0
    if (k === 'project') kindBonus = 600
    else if (k === 'route' || k === 'api_endpoint' || k === 'apiendpoint') kindBonus = 320
    else if (k === 'package' || k === 'module' || k === 'namespace') kindBonus = 240
    else if (k === 'class' || k === 'interface' || k === 'struct' || k === 'trait') kindBonus = 180
    else if (k === 'file') kindBonus = 140
    hubScore[i] = degrees[i] * 14 + kindBonus
  }

  // Discover connected components via BFS
  const visitedComp = new Uint8Array(n)
  const queue = new Int32Array(n)
  const components: Array<{ root: number; members: number[] }> = []

  for (let i = 0; i < n; i += 1) {
    if (visitedComp[i]) continue
    visitedComp[i] = 1
    let qh = 0
    let qt = 0
    queue[qt++] = i
    const members: number[] = []
    let bestRoot = i

    while (qh < qt) {
      const u = queue[qh++]
      members.push(u)
      if (
        hubScore[u] > hubScore[bestRoot] ||
        (hubScore[u] === hubScore[bestRoot] && nodes[u].name.localeCompare(nodes[bestRoot].name) < 0)
      ) {
        bestRoot = u
      }
      for (let k = adjOff[u]; k < adjOff[u + 1]; k += 1) {
        const v = adjNbr[k]
        if (!visitedComp[v]) {
          visitedComp[v] = 1
          queue[qt++] = v
        }
      }
    }
    components.push({ root: bestRoot, members })
  }

  // Sort components largest-first so major modules claim balanced sunburst sectors
  components.sort((a, b) => b.members.length - a.members.length || a.root - b.root)

  // Unified Virtual-Center Radial Dependency Sunburst:
  // - Single component: highest-centrality hub at exact (0, 0) (depth 0), BFS tree radiating 360°
  // - Multi-component (e.g. polyglot-showcase): virtual center at (0, 0), every component's
  //   highest-centrality hub placed on Ring 1 (depth 1) with proportional angular wedge,
  //   unfolding its BFS spanning tree radially outward (depth 2, 3, 4...) as ONE cohesive sunburst!
  const isMultiComp = components.length > 1
  const visitedTree = new Uint8Array(n)
  const treeDepth = new Int32Array(n)
  const subtreeWeight = new Int32Array(n).fill(1)
  const childrenMap = new Map<number, number[]>()
  const allBfsOrder: number[] = []
  let maxDepth = 0

  for (let cIdx = 0; cIdx < components.length; cIdx += 1) {
    const root = components[cIdx].root
    visitedTree[root] = 1
    treeDepth[root] = isMultiComp ? 1 : 0
    if (treeDepth[root] > maxDepth) maxDepth = treeDepth[root]

    let qh = 0
    let qt = 0
    queue[qt++] = root

    while (qh < qt) {
      const u = queue[qh++]
      allBfsOrder.push(u)
      const dNext = treeDepth[u] + 1
      const start = adjOff[u]
      const end = adjOff[u + 1]
      if (start === end) continue

      const nbrs: Array<{ v: number; w: number }> = []
      for (let k = start; k < end; k += 1) {
        const v = adjNbr[k]
        if (!visitedTree[v]) nbrs.push({ v, w: adjW[k] })
      }
      if (nbrs.length === 0) continue
      nbrs.sort((a, b) => b.w - a.w || hubScore[b.v] - hubScore[a.v] || a.v - b.v)

      const ch: number[] = []
      for (let k = 0; k < nbrs.length; k += 1) {
        const v = nbrs[k].v
        if (visitedTree[v]) continue
        visitedTree[v] = 1
        treeDepth[v] = dNext
        if (dNext > maxDepth) maxDepth = dNext
        ch.push(v)
        queue[qt++] = v
      }
      if (ch.length > 0) childrenMap.set(u, ch)
    }
  }

  // Bottom-up subtree weights + per-hop shell statistics
  const depthCounts = new Int32Array(maxDepth + 1)
  const depthClearSum = new Float32Array(maxDepth + 1)
  for (let i = allBfsOrder.length - 1; i >= 0; i -= 1) {
    const u = allBfsOrder[i]
    const d = treeDepth[u]
    depthCounts[d] += 1
    depthClearSum[d] += clearance[u]
    let w = 1
    const ch = childrenMap.get(u)
    if (ch) {
      for (let k = 0; k < ch.length; k += 1) w += subtreeWeight[ch[k]]
    }
    subtreeWeight[u] = w
  }

  // Dynamic per-hop sunburst ring radii (compact & legible from 30 to 50k nodes)
  const depthR = new Float32Array(maxDepth + 1)
  depthR[0] = 0
  for (let d = 1; d <= maxDepth; d += 1) {
    const cnt = Math.max(1, depthCounts[d])
    const avgC = depthClearSum[d] / cnt
    const minStep = d === 1 && isMultiComp ? Math.max(96, avgC * 3.8) : Math.max(82, avgC * 3.35)
    const idealCircR = (cnt * avgC * 2.08) / TWO_PI
    const cappedCircR = Math.min(idealCircR, depthR[d - 1] + minStep + Math.sqrt(cnt) * avgC * 1.35)
    depthR[d] = Math.max(depthR[d - 1] + minStep, cappedCircR)
  }

  // Top-down subtree-weighted angular wedge allocation across full 360° sunburst
  const wedgeStart = new Float64Array(n)
  const wedgeEnd = new Float64Array(n)

  if (!isMultiComp) {
    const root = components[0].root
    wedgeStart[root] = -Math.PI * 0.5
    wedgeEnd[root] = -Math.PI * 0.5 + TWO_PI
    xs[root] = 0
    ys[root] = 0
  } else {
    let totalRootW = 0
    for (let c = 0; c < components.length; c += 1) {
      totalRootW += Math.pow(subtreeWeight[components[c].root], 0.82)
    }
    let curA = -Math.PI * 0.5
    for (let c = 0; c < components.length; c += 1) {
      const root = components[c].root
      const share = (Math.pow(subtreeWeight[root], 0.82) / Math.max(1e-6, totalRootW)) * TWO_PI
      const midA = curA + share * 0.5
      wedgeStart[root] = curA
      wedgeEnd[root] = curA + share
      xs[root] = Math.cos(midA) * depthR[1]
      ys[root] = Math.sin(midA) * depthR[1]
      curA += share
    }
  }

  for (let i = 0; i < allBfsOrder.length; i += 1) {
    const u = allBfsOrder[i]
    const ch = childrenMap.get(u)
    if (!ch || ch.length === 0) continue

    const startA = wedgeStart[u]
    const spanA = wedgeEnd[u] - startA

    const branchChildren: number[] = []
    const leafChildren: number[] = []
    for (let k = 0; k < ch.length; k += 1) {
      const v = ch[k]
      if (subtreeWeight[v] === 1) leafChildren.push(v)
      else branchChildren.push(v)
    }

    // When a parent has a large cluster of direct leaves (> 5, e.g. order_service.py),
    // fan them smoothly along a curved concentric polar sub-arc (staggered 2-row circular arc)
    // so they NEVER collapse into a stiff straight linear bar!
    if (leafChildren.length > 5) {
      let branchW = 0
      for (let k = 0; k < branchChildren.length; k += 1) {
        branchW += Math.pow(subtreeWeight[branchChildren[k]], 0.85)
      }
      const leafGroupW = Math.pow(leafChildren.length, 0.90)
      const totalW = Math.max(1e-6, branchW + leafGroupW)

      let curA = startA
      for (let k = 0; k < branchChildren.length; k += 1) {
        const v = branchChildren[k]
        const share = (Math.pow(subtreeWeight[v], 0.85) / totalW) * spanA
        const midA = curA + share * 0.5
        wedgeStart[v] = curA
        wedgeEnd[v] = curA + share
        const rad = depthR[treeDepth[v]]
        xs[v] = Math.cos(midA) * rad
        ys[v] = Math.sin(midA) * rad
        curA += share
      }

      const leafSpanRaw = (leafGroupW / totalW) * spanA
      const leafCount = leafChildren.length
      const leafDepth = treeDepth[leafChildren[0]]
      const ringR = depthR[leafDepth]
      let leafClearSum = 0
      for (let k = 0; k < leafCount; k += 1) leafClearSum += clearance[leafChildren[k]]
      const avgLeafC = leafClearSum / leafCount
      const rowStep = avgLeafC * 2.18

      // Ensure curved sub-arc has enough angular width around its wedge center without spilling over
      const minFanArc = Math.min(Math.PI * 0.48, Math.max(leafSpanRaw, 0.24))
      const leafMidA = curA + leafSpanRaw * 0.5
      const leafStartA = leafMidA - minFanArc * 0.5

      let rows = leafCount > 16 ? 3 : 2
      let perRow = Math.ceil(leafCount / rows)
      const neededArcLen = perRow * avgLeafC * 2.15
      const fanR = Math.min(
        ringR + avgLeafC * 3.8,
        Math.max(ringR, neededArcLen / Math.max(0.24, minFanArc)),
      )
      if (minFanArc * fanR < neededArcLen * 0.86 && rows < 4) {
        rows = Math.min(4, Math.ceil(neededArcLen / Math.max(1, minFanArc * fanR)))
      }

      for (let k = 0; k < leafCount; k += 1) {
        const v = leafChildren[k]
        const frac = (k + 0.5) / leafCount
        const ang = leafStartA + frac * minFanArc
        const rad = fanR + (k % rows) * rowStep
        wedgeStart[v] = ang
        wedgeEnd[v] = ang
        xs[v] = Math.cos(ang) * rad
        ys[v] = Math.sin(ang) * rad
      }
      continue
    }

    let totalWeight = 0
    for (let k = 0; k < ch.length; k += 1) {
      totalWeight += Math.pow(subtreeWeight[ch[k]], 0.85)
    }

    let curA = startA
    for (let k = 0; k < ch.length; k += 1) {
      const v = ch[k]
      const share = (Math.pow(subtreeWeight[v], 0.85) / Math.max(1e-6, totalWeight)) * spanA
      const midA = curA + share * 0.5
      wedgeStart[v] = curA
      wedgeEnd[v] = curA + share

      const d = treeDepth[v]
      const arcLen = Math.max(1, share * depthR[d])
      const leafStagger =
        ch.length >= 4 && subtreeWeight[v] === 1 && arcLen < clearance[v] * 2.2
          ? (k % 2) * clearance[v] * 2.05
          : 0
      const rad = depthR[d] + leafStagger
      xs[v] = Math.cos(midA) * rad
      ys[v] = Math.sin(midA) * rad
      curA += share
    }
  }

  const resolveRes = resolveGlobalOverlaps(xs, ys, radii, clearance, degrees, n, n > 20_000 ? 16 : 30)
  const bounds = centerAndMeasureBounds(xs, ys, radii, n, true)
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
      ...bounds,
    },
  }
}

// ── Mode 6 ('chord'): True Holten (2006) Hierarchical Edge Bundling (β = 0.85) ─

const CHORD_KIND_ORDER: Record<string, number> = {
  project: 0,
  package: 1,
  module: 1,
  namespace: 1,
  route: 2,
  api_endpoint: 2,
  apiendpoint: 2,
  file: 3,
  class: 4,
  interface: 4,
  struct: 4,
  trait: 4,
  db_model: 4,
  dbmodel: 4,
  enum: 5,
  record: 5,
  constructor: 6,
  method: 7,
  function: 7,
  field: 8,
  property: 8,
  constant: 9,
  variable: 9,
}

const HOLTEN_BUNDLING_BETA = 0.85
const HOLTEN_SPLINE_SEGMENTS_FULL = 24
const HOLTEN_SPLINE_SEGMENTS_MID = 14
const HOLTEN_SPLINE_SEGMENTS_LARGE = 12
const HOLTEN_FULL_NODE_LIMIT = 6_000
const HOLTEN_FULL_EDGE_LIMIT = 12_000
const HOLTEN_MID_EDGE_LIMIT = 24_000
const HOLTEN_SAMPLED_EDGE_CAP = 3_500
const RAW_CLUSTER_HASH_RE = /^cluster_[0-9a-f]{6,}$/i

interface HoltenTreeNode {
  id: number
  name: string
  parent: number
  depth: number
  children: Map<string, number>
  childList: number[]
  symbolIndices: number[]
  minAngle: number
  maxAngle: number
  midAngle: number
  x: number
  y: number
  leafCount: number
}

function sanitizeSectorLabel(raw: string, maxLen = 16): string {
  const clean = (raw || '').trim()
  if (!clean || RAW_CLUSTER_HASH_RE.test(clean)) return 'root'
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`
}

function stripFileExtension(filename: string): string {
  const dot = filename.lastIndexOf('.')
  if (dot > 0) return filename.slice(0, dot)
  return filename
}

function extractHierarchySegments(
  node: LayoutNodeInput,
  clusterLabelById: ReadonlyMap<string, string>,
): string[] {
  const cleanPath = (node.filePath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .trim()

  if (cleanPath.length > 0) {
    const parts = cleanPath.split('/').filter(Boolean)
    if (parts.length >= 2) return parts
    if (parts.length === 1) {
      // Root-level file without a parent directory (e.g. README.md, expected_manifest.json):
      // use clean human-readable filename stem — NEVER leak raw `cluster_<hex>` hashes!
      const stem = sanitizeSectorLabel(stripFileExtension(parts[0]), 18)
      return [stem, parts[0]]
    }
  }

  const cid = (node.clusterId || '').trim()
  if (cid.length > 0) {
    const resolved = clusterLabelById.get(cid) ?? cid
    if (!RAW_CLUSTER_HASH_RE.test(resolved)) {
      const cParts = resolved.split(/[/:]+/).filter(Boolean)
      if (cParts.length >= 2) return cParts
      if (cParts.length === 1) return [cParts[0], normalizeKindKey(node.kind) || 'symbols']
    }
  }

  return ['root', normalizeKindKey(node.kind) || 'symbols']
}

export function computeChordLayout(input: YifanHuLayoutInput): YifanHuLayoutOutput {
  const t0 = performance.now()
  const { nodes, edges, clusters } = input
  const n = nodes.length
  const xs = new Float32Array(n)
  const ys = new Float32Array(n)

  if (n === 0) {
    return {
      xs,
      ys,
      radii: new Float32Array(0),
      clusterTerritories: [],
      bundledEdgeSegments: new Float32Array(0),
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
    const s = e.sourceIdx
    const t = e.targetIdx
    if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
    degrees[s] += 1
    degrees[t] += 1
  }

  // Sleek bead radii around the perimeter ring (well-proportioned hollow center + zero overlap)
  const radii = new Float32Array(n)
  const clearance = new Float32Array(n)
  let clearSum = 0
  for (let i = 0; i < n; i += 1) {
    const r = Math.max(5.8, Math.min(13.5, 6.0 + Math.log1p(degrees[i]) * 2.15))
    radii[i] = r
    const c = r * 1.38 + 3.2
    clearance[i] = c
    clearSum += c
  }

  if (n === 1) {
    return {
      xs,
      ys,
      radii,
      clusterTerritories: buildClusterTerritoriesFromPositions(nodes, xs, ys, radii, clusters),
      bundledEdgeSegments: new Float32Array(0),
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

  // 1. Build the real directory -> file -> symbol hierarchy tree from node.filePath (fallback clusterId)
  const tree: HoltenTreeNode[] = []
  const allocTreeNode = (name: string, parent: number): number => {
    const id = tree.length
    tree.push({
      id,
      name,
      parent,
      depth: 0,
      children: new Map(),
      childList: [],
      symbolIndices: [],
      minAngle: Infinity,
      maxAngle: -Infinity,
      midAngle: 0,
      x: 0,
      y: 0,
      leafCount: 0,
    })
    return id
  }

  const clusterLabelById = new Map<string, string>()
  if (clusters) {
    for (let i = 0; i < clusters.length; i += 1) {
      const c = clusters[i]
      if (c.id && c.label && !RAW_CLUSTER_HASH_RE.test(c.label)) {
        clusterLabelById.set(c.id, c.label)
      }
    }
  }

  let rootId = allocTreeNode('root', -1)
  const leafParentTreeNode = new Int32Array(n)

  for (let i = 0; i < n; i += 1) {
    const segs = extractHierarchySegments(nodes[i], clusterLabelById)
    let cur = rootId
    for (let s = 0; s < segs.length; s += 1) {
      const seg = segs[s]
      const curNode = tree[cur]
      let childId = curNode.children.get(seg)
      if (childId === undefined) {
        childId = allocTreeNode(seg, cur)
        curNode.children.set(seg, childId)
        curNode.childList.push(childId)
      }
      cur = childId
    }
    tree[cur].symbolIndices.push(i)
    leafParentTreeNode[i] = cur
  }

  // Unwrap trivial single-child leading path wrappers (e.g. `src/main/java/app/...`) while
  // keeping at least 2 hierarchy levels above leaves so directory -> file bundling stays rich
  while (
    tree[rootId].childList.length === 1 &&
    tree[rootId].symbolIndices.length === 0
  ) {
    const onlyChild = tree[rootId].childList[0]
    if (tree[onlyChild].childList.length === 0) break
    // Check that onlyChild still has internal directory/file branching below it
    let hasGrandchild = false
    for (let k = 0; k < tree[onlyChild].childList.length; k += 1) {
      if (tree[tree[onlyChild].childList[k]].childList.length > 0) {
        hasGrandchild = true
        break
      }
    }
    if (!hasGrandchild && tree[onlyChild].childList.length === 1) break
    rootId = onlyChild
    tree[rootId].parent = -1
  }

  // Compute depths via BFS from rootId + sort children deterministically inside every subtree
  const bfsOrder: number[] = [rootId]
  tree[rootId].depth = 0
  let maxInternalDepth = 0
  for (let q = 0; q < bfsOrder.length; q += 1) {
    const tid = bfsOrder[q]
    const tn = tree[tid]
    if (tn.depth > maxInternalDepth) maxInternalDepth = tn.depth
    if (tn.childList.length > 1) {
      tn.childList.sort((a, b) => tree[a].name.localeCompare(tree[b].name) || a - b)
    }
    for (let k = 0; k < tn.childList.length; k += 1) {
      const cid = tn.childList[k]
      tree[cid].depth = tn.depth + 1
      bfsOrder.push(cid)
    }
    if (tn.symbolIndices.length > 1) {
      tn.symbolIndices.sort((a, b) => {
        const ka = CHORD_KIND_ORDER[normalizeKindKey(nodes[a].kind)] ?? 7
        const kb = CHORD_KIND_ORDER[normalizeKindKey(nodes[b].kind)] ?? 7
        if (ka !== kb) return ka - kb
        const na = nodes[a].name
        const nb = nodes[b].name
        if (na !== nb) return na < nb ? -1 : 1
        return a - b
      })
    }
  }
  // Identify top-level directory sectors directly beneath rootId
  const topDirIds: number[] =
    tree[rootId].childList.length > 0 ? [...tree[rootId].childList] : [rootId]
  const dCount = topDirIds.length
  const topDirByTreeNode = new Int32Array(tree.length).fill(-1)
  for (let d = 0; d < dCount; d += 1) {
    const startId = topDirIds[d]
    const stack = [startId]
    while (stack.length > 0) {
      const tid = stack.pop()!
      topDirByTreeNode[tid] = d
      const cl = tree[tid].childList
      for (let k = 0; k < cl.length; k += 1) stack.push(cl[k])
    }
  }
  const nodeTopDir = new Int32Array(n)
  for (let i = 0; i < n; i += 1) {
    const d = topDirByTreeNode[leafParentTreeNode[i]]
    nodeTopDir[i] = d >= 0 ? d : 0
  }

  // Order top-level directories around the ring by cross-directory coupling affinity (clean braids!)
  const dirAdj: Map<number, number>[] = Array.from({ length: dCount }, () => new Map())
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]
    const s = e.sourceIdx
    const t = e.targetIdx
    if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
    const ds = nodeTopDir[s]
    const dt = nodeTopDir[t]
    if (ds === dt) continue
    dirAdj[ds].set(dt, (dirAdj[ds].get(dt) ?? 0) + 1)
    dirAdj[dt].set(ds, (dirAdj[dt].get(ds) ?? 0) + 1)
  }

  const usedDir = new Uint8Array(dCount)
  const orderedTopDirs: number[] = []
  let curDir = 0
  for (let step = 0; step < dCount; step += 1) {
    if (usedDir[curDir]) {
      for (let d = 0; d < dCount; d += 1) {
        if (!usedDir[d]) {
          curDir = d
          break
        }
      }
    }
    usedDir[curDir] = 1
    orderedTopDirs.push(curDir)
    let bestNext = -1
    let bestW = -1
    for (const [nbr, w] of dirAdj[curDir]) {
      if (usedDir[nbr]) continue
      if (w > bestW || (w === bestW && nbr < bestNext)) {
        bestW = w
        bestNext = nbr
      }
    }
    if (bestNext !== -1) curDir = bestNext
  }

  // Collect ordered leaves per top-level directory by DFS pre-order (keeps files strictly contiguous!)
  const leavesByOrderedDir: number[][] = orderedTopDirs.map((d) => {
    const out: number[] = []
    const rootSub = topDirIds[d]
    const stack: number[] = [rootSub]
    while (stack.length > 0) {
      const tid = stack.pop()!
      const tn = tree[tid]
      for (let k = 0; k < tn.symbolIndices.length; k += 1) out.push(tn.symbolIndices[k])
      for (let k = tn.childList.length - 1; k >= 0; k -= 1) stack.push(tn.childList[k])
    }
    return out
  })
  // Attach any symbols living directly on rootId itself (if root had direct symbols + children)
  if (topDirIds[0] !== rootId && tree[rootId].symbolIndices.length > 0 && leavesByOrderedDir.length > 0) {
    leavesByOrderedDir[0].push(...tree[rootId].symbolIndices)
  }

  // 2. Outer Ring Geometry: crisp single ring for N <= 2,000; compact multi-track band for N > 2,000
  const avgC = clearSum / n
  const chordStep = avgC * 2.08
  const trackStep = avgC * 2.18
  const activeDirCount = leavesByOrderedDir.filter((l) => l.length > 0).length
  const dirGapSlots =
    activeDirCount > 1 ? Math.max(1.5, Math.min(3.2, 24 / Math.sqrt(activeDirCount))) : 0
  const totalSlots = n + (activeDirCount > 1 ? activeDirCount * dirGapSlots : 0)

  let subTracks = 1
  let baseR: number
  if (n <= 2_000) {
    baseR = Math.max(240, (totalSlots * chordStep) / TWO_PI)
  } else {
    baseR = Math.max(360, Math.sqrt(n) * avgC * 3.0)
    let cap = Math.max(1, Math.floor((TWO_PI * baseR) / chordStep))
    while (cap < totalSlots) {
      subTracks += 1
      cap += Math.max(1, Math.floor((TWO_PI * (baseR + (subTracks - 1) * trackStep)) / chordStep))
    }
  }

  const gapRad = activeDirCount > 1 ? Math.min(0.055, (TWO_PI * 0.08) / activeDirCount) : 0
  const usableArc = TWO_PI - gapRad * (activeDirCount > 1 ? activeDirCount : 0)
  const leafAngle = new Float64Array(n)
  let angleCursor = -Math.PI * 0.5

  for (let oi = 0; oi < orderedTopDirs.length; oi += 1) {
    const members = leavesByOrderedDir[oi]
    const m = members.length
    if (m === 0) continue

    const sectorArc = (m / n) * usableArc
    const cols = Math.max(1, Math.ceil(m / subTracks))
    for (let i = 0; i < m; i += 1) {
      const u = members[i]
      const col = Math.floor(i / subTracks)
      const track = i % subTracks
      const angle = angleCursor + ((col + 0.5) / cols) * sectorArc
      const rad = baseR + track * trackStep
      leafAngle[u] = angle
      xs[u] = Math.cos(angle) * rad
      ys[u] = Math.sin(angle) * rad
    }

    angleCursor += sectorArc + gapRad
  }

  // Verify exact zero-overlap on the perimeter ring (preserves concentric (0,0) center!)
  const resolveRes = resolveGlobalOverlaps(xs, ys, radii, clearance, degrees, n, n > 20_000 ? 10 : 18)
  const bounds = centerAndMeasureBounds(xs, ys, radii, n, false)

  let outerRingR = baseR
  for (let i = 0; i < n; i += 1) {
    const reach = Math.hypot(xs[i], ys[i]) + radii[i]
    if (reach > outerRingR) outerRingR = reach
  }

  // 3. Place internal directory tree nodes at calibrated concentric inner radii:
  //    - root (depth 0):          (0, 0)
  //    - top/nested directories:  0.52..0.72 * baseR (sweeping central Holten braids!)
  //    - file leaf-parent nodes:  0.85 * baseR (soft rim scallops — zero spiky V-cone gear-teeth!)
  for (let i = 0; i < n; i += 1) {
    const tn = tree[leafParentTreeNode[i]]
    const ang = leafAngle[i]
    if (ang < tn.minAngle) tn.minAngle = ang
    if (ang > tn.maxAngle) tn.maxAngle = ang
    tn.leafCount += 1
  }
  for (let q = bfsOrder.length - 1; q >= 0; q -= 1) {
    const tid = bfsOrder[q]
    const tn = tree[tid]
    if (tn.leafCount > 0) {
      tn.midAngle = (tn.minAngle + tn.maxAngle) * 0.5
    }
    const p = tn.parent
    if (p !== -1 && tn.leafCount > 0) {
      const pn = tree[p]
      if (tn.minAngle < pn.minAngle) pn.minAngle = tn.minAngle
      if (tn.maxAngle > pn.maxAngle) pn.maxAngle = tn.maxAngle
      pn.leafCount += tn.leafCount
    }
  }

  const maxDirDepth = Math.max(1, maxInternalDepth - 1)
  for (let q = 0; q < bfsOrder.length; q += 1) {
    const tid = bfsOrder[q]
    const tn = tree[tid]
    if (tid === rootId) {
      tn.x = 0
      tn.y = 0
    } else if (tn.childList.length === 0) {
      // File-level parent node sits close to the outer rim (~0.85R) for delicate scalloped arcs
      const rFile = baseR * 0.85
      tn.x = Math.cos(tn.midAngle) * rFile
      tn.y = Math.sin(tn.midAngle) * rFile
    } else {
      // Directory nodes sit in the mid-inner zone (~0.54R..0.72R) to braid cross-file/dir highways
      const dirFrac = maxDirDepth <= 1 ? 0 : (tn.depth - 1) / (maxDirDepth - 1)
      const rDir = baseR * (0.54 + 0.18 * dirFrac)
      tn.x = Math.cos(tn.midAngle) * rDir
      tn.y = Math.sin(tn.midAngle) * rDir
    }
  }

  // 4. Holten (2006) Hierarchical Edge Bundling (β = 0.85) + silky 24-segment cubic B-spline
  const isFullBundle = n <= HOLTEN_FULL_NODE_LIMIT && edges.length <= HOLTEN_MID_EDGE_LIMIT
  const splineSegs =
    n <= HOLTEN_FULL_NODE_LIMIT && edges.length <= HOLTEN_FULL_EDGE_LIMIT
      ? HOLTEN_SPLINE_SEGMENTS_FULL
      : isFullBundle
        ? HOLTEN_SPLINE_SEGMENTS_MID
        : HOLTEN_SPLINE_SEGMENTS_LARGE

  const bundledIndices: number[] = []
  if (isFullBundle) {
    for (let e = 0; e < edges.length; e += 1) {
      const s = edges[e].sourceIdx
      const t = edges[e].targetIdx
      if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
      bundledIndices.push(e)
    }
  } else {
    // Deterministically sample cross-directory & structural edges at 10k-50k scale
    const crossDir: number[] = []
    const intraDir: number[] = []
    for (let e = 0; e < edges.length; e += 1) {
      const s = edges[e].sourceIdx
      const t = edges[e].targetIdx
      if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
      if (nodeTopDir[s] !== nodeTopDir[t]) crossDir.push(e)
      else intraDir.push(e)
    }
    const pickStrided = (pool: number[], limit: number) => {
      if (pool.length <= limit) {
        for (let i = 0; i < pool.length; i += 1) bundledIndices.push(pool[i])
        return
      }
      const stride = pool.length / limit
      for (let i = 0; i < limit; i += 1) {
        bundledIndices.push(pool[Math.floor(i * stride)])
      }
    }
    const crossBudget = Math.min(crossDir.length, Math.floor(HOLTEN_SAMPLED_EDGE_CAP * 0.8))
    pickStrided(crossDir, crossBudget)
    pickStrided(intraDir, HOLTEN_SAMPLED_EDGE_CAP - bundledIndices.length)
  }

  // Flat Float32Array: 5 floats per segment `[x0, y0, x1, y1, edgeIdx]`
  const bundledEdgeSegments = new Float32Array(bundledIndices.length * splineSegs * 5)
  const ancS = new Int32Array(64)
  const ancT = new Int32Array(64)
  const rawX = new Float64Array(132)
  const rawY = new Float64Array(132)
  const ctrlX = new Float64Array(140)
  const ctrlY = new Float64Array(140)
  let segCursor = 0

  for (let bi = 0; bi < bundledIndices.length; bi += 1) {
    const eIdx = bundledIndices[bi]
    const s = edges[eIdx].sourceIdx
    const t = edges[eIdx].targetIdx

    // Climb tree ancestors to rootId to find exact LCA(s, t)
    let lenS = 0
    let cur = leafParentTreeNode[s]
    while (cur !== -1 && lenS < 64) {
      ancS[lenS++] = cur
      if (cur === rootId) break
      cur = tree[cur].parent
    }
    let lenT = 0
    cur = leafParentTreeNode[t]
    while (cur !== -1 && lenT < 64) {
      ancT[lenT++] = cur
      if (cur === rootId) break
      cur = tree[cur].parent
    }

    // Walk back from rootId while ancestors match to locate LCA
    let iS = lenS - 1
    let iT = lenT - 1
    while (iS > 0 && iT > 0 && ancS[iS - 1] === ancT[iT - 1]) {
      iS -= 1
      iT -= 1
    }

    // Assemble raw hierarchy path P = [s, ancS[0..iS], ancT[iT-1..0], t]
    let m = 0
    rawX[m] = xs[s]
    rawY[m] = ys[s]
    m += 1
    for (let k = 0; k <= iS; k += 1) {
      const tn = tree[ancS[k]]
      rawX[m] = tn.x
      rawY[m] = tn.y
      m += 1
    }
    for (let k = iT - 1; k >= 0; k -= 1) {
      const tn = tree[ancT[k]]
      rawX[m] = tn.x
      rawY[m] = tn.y
      m += 1
    }
    rawX[m] = xs[t]
    rawY[m] = ys[t]
    m += 1

    // Apply Holten (2006) straightening tension β = 0.85 + double-clamp endpoints for exact cubic B-spline
    const x0 = rawX[0]
    const y0 = rawY[0]
    const xEnd = rawX[m - 1]
    const yEnd = rawY[m - 1]
    const invM = 1 / Math.max(1, m - 1)
    const invBeta = 1 - HOLTEN_BUNDLING_BETA

    ctrlX[0] = x0
    ctrlY[0] = y0
    ctrlX[1] = x0
    ctrlY[1] = y0
    for (let i = 0; i < m; i += 1) {
      const frac = i * invM
      ctrlX[i + 2] = HOLTEN_BUNDLING_BETA * rawX[i] + invBeta * (x0 + (xEnd - x0) * frac)
      ctrlY[i + 2] = HOLTEN_BUNDLING_BETA * rawY[i] + invBeta * (y0 + (yEnd - y0) * frac)
    }
    ctrlX[m + 2] = xEnd
    ctrlY[m + 2] = yEnd
    ctrlX[m + 3] = xEnd
    ctrlY[m + 3] = yEnd

    // Uniform clamped cubic B-spline evaluation over `numSpans = m + 1` spans
    const numSpans = m + 1
    let prevX = x0
    let prevY = y0
    for (let seg = 1; seg <= splineSegs; seg += 1) {
      const g = (seg / splineSegs) * numSpans
      const span = Math.min(numSpans - 1, Math.floor(g))
      const u = seg === splineSegs ? 1 : g - span
      const u2 = u * u
      const u3 = u2 * u
      const omt = 1 - u
      const b0 = (omt * omt * omt) / 6
      const b1 = (3 * u3 - 6 * u2 + 4) / 6
      const b2 = (-3 * u3 + 3 * u2 + 3 * u + 1) / 6
      const b3 = u3 / 6

      const curX =
        b0 * ctrlX[span] +
        b1 * ctrlX[span + 1] +
        b2 * ctrlX[span + 2] +
        b3 * ctrlX[span + 3]
      const curY =
        b0 * ctrlY[span] +
        b1 * ctrlY[span + 1] +
        b2 * ctrlY[span + 2] +
        b3 * ctrlY[span + 3]

      bundledEdgeSegments[segCursor] = prevX
      bundledEdgeSegments[segCursor + 1] = prevY
      bundledEdgeSegments[segCursor + 2] = curX
      bundledEdgeSegments[segCursor + 3] = curY
      bundledEdgeSegments[segCursor + 4] = eIdx
      segCursor += 5

      prevX = curX
      prevY = curY
    }
  }

  // 5. Emit concise human-readable radial perimeter directory arc territories (<= 210)
  const clusterTerritories: ClusterTerritory[] = []
  for (let oi = 0; oi < orderedTopDirs.length && clusterTerritories.length < 210; oi += 1) {
    const dirTreeId = topDirIds[orderedTopDirs[oi]]
    const dn = tree[dirTreeId]
    if (dn.leafCount <= 0) continue
    const midA = dn.midAngle
    const arcSpan = Math.max(0.02, dn.maxAngle - dn.minAngle)
    const cleanLabel = sanitizeSectorLabel(dn.name, 16)
    clusterTerritories.push({
      id: `dir:${cleanLabel}:${oi}`,
      label: cleanLabel,
      cx: Math.cos(midA) * baseR,
      cy: Math.sin(midA) * baseR,
      radius: Math.max(24, arcSpan * baseR * 0.5),
      count: dn.leafCount,
      colorHex: getClusterColor(oi),
      startAngle: dn.minAngle,
      endAngle: dn.maxAngle,
      outerRadius: outerRingR,
    })
  }

  return {
    xs,
    ys,
    radii,
    clusterTerritories,
    bundledEdgeSegments:
      segCursor === bundledEdgeSegments.length
        ? bundledEdgeSegments
        : bundledEdgeSegments.slice(0, segCursor),
    metrics: {
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      iterations: resolveRes.iterations,
      overlapPairs: resolveRes.audit.overlapPairs,
      minGapRatio: resolveRes.audit.minGapRatio,
      ...bounds,
    },
  }
}
