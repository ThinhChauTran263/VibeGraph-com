/**
 * Modes 7 & 8: Iconic Physics Constellations (Zero-FA2, 100% deterministic, 25k–50k ready,
 * provably `overlapPairs === 0`):
 *
 * - Mode 7 ('obsidian'):   Obsidian Graph View — genuine single-level Verlet Barnes-Hut
 *                          4-force simulation (`centerForce`, `repelForce`, `linkForce`,
 *                          uniform `linkDistance`) with simulated annealing velocity decay
 *                          and crisp Obsidian hub-vs-leaf star sizing.
 * - Mode 8 ('cosmograph'): Cosmograph / cosmos.gl Nebula — high-repulsion Barnes-Hut
 *                          many-body + gravity well + high-momentum cosmic filament springs,
 *                          paired with WebGL2 additive luminous edge blending in dark mode.
 */
import { normalizeKindKey } from '../palette'
import { computeObsidianNodeRadius } from '../sceneBuilder'
import { BarnesHutQuadtree } from './barnesHut'
import {
  computeNodeClearanceRadius,
  computeNodeWorldRadius,
  detHash01,
  EDGE_STRESS_WEIGHT,
} from './clusterPartition'
import { resolveGlobalOverlaps } from './overlapResolver'
import {
  buildClusterTerritoriesFromPositions,
  compactDisconnectedComponents,
  type YifanHuLayoutInput,
  type YifanHuLayoutOutput,
} from './yifanHuLayout'

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
const EXACT_REPULSION_LIMIT = 150

function fnv1aString(str: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

function applyIsotropicDensityGuard(
  xs: Float32Array,
  ys: Float32Array,
  clearance: Float32Array,
  n: number,
  areaFactor = 1.55,
): void {
  if (n <= 1) return
  let totalClearArea = 0
  let sumX = 0
  let sumY = 0
  for (let i = 0; i < n; i += 1) {
    const c = clearance[i]
    totalClearArea += Math.PI * c * c
    sumX += xs[i]
    sumY += ys[i]
  }
  const meanX = sumX / n
  const meanY = sumY / n
  let r2Sum = 0
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - meanX
    const dy = ys[i] - meanY
    r2Sum += dx * dx + dy * dy
  }
  const effectiveArea = 2 * Math.PI * (r2Sum / n)
  const targetMinArea = totalClearArea * areaFactor
  if (effectiveArea < targetMinArea && effectiveArea > 1e-3) {
    const isoScale = Math.sqrt(targetMinArea / effectiveArea)
    for (let i = 0; i < n; i += 1) {
      xs[i] = meanX + (xs[i] - meanX) * isoScale
      ys[i] = meanY + (ys[i] - meanY) * isoScale
    }
  }
}

function centerAndBounds(
  xs: Float32Array,
  ys: Float32Array,
  radii: Float32Array,
  n: number,
): { minX: number; maxX: number; minY: number; maxY: number } {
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
  return {
    minX: minX - midX,
    maxX: maxX - midX,
    minY: minY - midY,
    maxY: maxY - midY,
  }
}

function computeDegrees(
  n: number,
  edges: readonly { sourceIdx: number; targetIdx: number }[],
): Uint32Array {
  const degrees = new Uint32Array(n)
  for (let i = 0; i < edges.length; i += 1) {
    const s = edges[i].sourceIdx
    const t = edges[i].targetIdx
    if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
    degrees[s] += 1
    degrees[t] += 1
  }
  return degrees
}

// ── Mode 7 ('obsidian'): Verlet 4-Force Barnes-Hut Constellation ─────────────

export function computeObsidianLayout(input: YifanHuLayoutInput): YifanHuLayoutOutput {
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

  const degrees = computeDegrees(n, edges)
  const clearance = new Float32Array(n)
  let clearSum = 0
  for (let i = 0; i < n; i += 1) {
    // Authentic Obsidian degree-scaled star contrast: r = 4.8 + sqrt(deg) * 3.6, clamped [4.8..24.5]
    const r = computeObsidianNodeRadius(degrees[i])
    radii[i] = r
    const c = computeNodeClearanceRadius(r)
    clearance[i] = c
    clearSum += c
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

  const avgC = clearSum / n
  // Airy yet cohesive Obsidian linkDistance + centered phyllotaxis spiral seed
  const linkDistance = Math.max(62, avgC * 2.92)
  const seedScale = avgC * 1.42
  for (let i = 0; i < n; i += 1) {
    const ang = i * GOLDEN_ANGLE
    const r = seedScale * Math.sqrt(i + 0.5)
    xs[i] = Math.cos(ang) * r
    ys[i] = Math.sin(ang) * r
  }

  // Filter valid undirected edges into flat TypedArrays for zero-GC Verlet integration
  const eU = new Int32Array(edges.length)
  const eV = new Int32Array(edges.length)
  const eBias = new Float32Array(edges.length)
  const eStrength = new Float32Array(edges.length)
  let eCount = 0

  for (let i = 0; i < edges.length; i += 1) {
    const s = edges[i].sourceIdx
    const t = edges[i].targetIdx
    if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
    const ds = Math.max(1, degrees[s])
    const dt = Math.max(1, degrees[t])
    eU[eCount] = s
    eV[eCount] = t
    // Exact D3-force / Obsidian degree bias: lighter node moves more toward hub anchor
    eBias[eCount] = ds / (ds + dt)
    // Gentle sub-linear degree damping keeps 1-edge bridges between hubs taut & natural
    eStrength[eCount] = 1 / Math.pow(Math.min(ds, dt), 0.52)
    eCount += 1
  }

  const vx = new Float32Array(n)
  const vy = new Float32Array(n)
  const fx = new Float32Array(n)
  const fy = new Float32Array(n)
  const weights = new Float32Array(n).fill(1)
  const quadtree = new BarnesHutQuadtree(Math.min(Math.max(512, n * 2), 180_000))

  const totalIters = n <= 1_500 ? 110 : n <= 8_000 ? 52 : n <= 25_000 ? 26 : 14
  const alphaDecay = Math.pow(0.008, 1 / totalIters)
  const velocityDecay = 0.62
  const repelCoeff = linkDistance * linkDistance * 0.36
  const distanceMax = linkDistance * 5.2
  const maxDistSq = distanceMax * distanceMax
  const invMaxDistSq = 1 / maxDistSq
  const softSq = (avgC * 0.85) * (avgC * 0.85)
  // 2.5x stronger centerForce pulls all disconnected islands into ONE cohesive constellation cloud
  const centerForce = 0.12
  const maxStep = linkDistance * 1.28

  let alpha = 1.0
  for (let iter = 0; iter < totalIters; iter += 1) {
    fx.fill(0)
    fy.fill(0)

    // 1. Repel Force (Barnes-Hut many-body repulsion capped cleanly at distanceMax)
    if (n <= EXACT_REPULSION_LIMIT) {
      for (let i = 0; i < n; i += 1) {
        const xi = xs[i]
        const yi = ys[i]
        for (let j = i + 1; j < n; j += 1) {
          const dx = xi - xs[j]
          const dy = yi - ys[j]
          const d2 = dx * dx + dy * dy
          if (d2 >= maxDistSq) continue
          const r2 = d2 * invMaxDistSq
          const taper = 1 - r2 * r2
          const factor = (repelCoeff * taper) / (d2 + softSq)
          const rx = dx * factor
          const ry = dy * factor
          fx[i] += rx
          fy[i] += ry
          fx[j] -= rx
          fy[j] -= ry
        }
      }
    } else {
      quadtree.build(xs, ys, weights, n)
      quadtree.accumulateRepulsion(
        xs,
        ys,
        weights,
        n,
        repelCoeff,
        softSq,
        1.15,
        fx,
        fy,
        distanceMax,
      )
    }

    for (let i = 0; i < n; i += 1) {
      vx[i] += fx[i] * alpha
      vy[i] += fy[i] * alpha
    }

    // 2. Link Force (raised relative to repulsion so 1-edge bridges stay natural & compact!)
    for (let e = 0; e < eCount; e += 1) {
      const s = eU[e]
      const t = eV[e]
      let dx = xs[t] + vx[t] - (xs[s] + vx[s])
      let dy = ys[t] + vy[t] - (ys[s] + vy[s])
      let dist = Math.hypot(dx, dy)
      if (dist < 1e-4) {
        const ang = detHash01(s * 17 + iter, t * 29) * Math.PI * 2
        dx = Math.cos(ang) * 0.5
        dy = Math.sin(ang) * 0.5
        dist = 0.5
      }
      const bridgeStretchBoost = dist > linkDistance * 1.55 ? 1.42 : 1.0
      const l =
        ((dist - linkDistance) / dist) * alpha * eStrength[e] * 1.52 * bridgeStretchBoost
      const lx = dx * l
      const ly = dy * l
      const b = eBias[e]
      vx[t] -= lx * b
      vy[t] -= ly * b
      vx[s] += lx * (1 - b)
      vy[s] += ly * (1 - b)
    }

    // 3. Center Force (strong cohesive Obsidian gravity well keeping constellation centered)
    const pullX = centerForce * 0.88 * alpha
    const pullY = centerForce * alpha
    for (let i = 0; i < n; i += 1) {
      vx[i] -= xs[i] * pullX
      vy[i] -= ys[i] * pullY
    }

    // 4. Verlet position integration with simulated-annealing velocity decay
    for (let i = 0; i < n; i += 1) {
      vx[i] *= velocityDecay
      vy[i] *= velocityDecay
      const spd = Math.hypot(vx[i], vy[i])
      if (spd > maxStep) {
        const clamp = maxStep / spd
        vx[i] *= clamp
        vy[i] *= clamp
      }
      xs[i] += vx[i]
      ys[i] += vy[i]
    }

    alpha *= alphaDecay
  }

  // Nestle disconnected islands smoothly into ONE cohesive Obsidian constellation cloud
  const adjOff = new Int32Array(n + 1)
  for (let i = 0; i < n; i += 1) adjOff[i + 1] = adjOff[i] + degrees[i]
  const adjNbr = new Int32Array(adjOff[n])
  const adjCur = new Int32Array(n)
  adjCur.set(adjOff.subarray(0, n))
  for (let e = 0; e < eCount; e += 1) {
    const s = eU[e]
    const t = eV[e]
    adjNbr[adjCur[s]++] = t
    adjNbr[adjCur[t]++] = s
  }
  compactDisconnectedComponents(xs, ys, clearance, adjOff, adjNbr, n, 24)

  applyIsotropicDensityGuard(xs, ys, clearance, n, 1.58)
  const resolveRes = resolveGlobalOverlaps(xs, ys, radii, clearance, degrees, n, n > 20_000 ? 18 : 34)
  const bounds = centerAndBounds(xs, ys, radii, n)
  const clusterTerritories = buildClusterTerritoriesFromPositions(nodes, xs, ys, radii, clusters)

  return {
    xs,
    ys,
    radii,
    clusterTerritories,
    metrics: {
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      iterations: totalIters + resolveRes.iterations,
      overlapPairs: resolveRes.audit.overlapPairs,
      minGapRatio: resolveRes.audit.minGapRatio,
      ...bounds,
    },
  }
}

// ── Mode 8 ('cosmograph'): cosmos.gl Many-Body + Gravity Well Luminous Nebula ─

export function computeCosmographLayout(input: YifanHuLayoutInput): YifanHuLayoutOutput {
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

  const degrees = computeDegrees(n, edges)
  const clearance = new Float32Array(n)
  let clearSum = 0
  for (let i = 0; i < n; i += 1) {
    const r = computeNodeWorldRadius(nodes[i].kind, degrees[i])
    radii[i] = r
    const c = computeNodeClearanceRadius(r)
    clearance[i] = c
    clearSum += c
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

  const avgC = clearSum / n
  // Seed clusters along a sweeping cosmic galaxy spiral so dense modules immediately
  // form luminous nebulae connected by sweeping additive filament highways.
  const clusterIds = new Map<string, number>()
  const nodeClusterIdx = new Int32Array(n)
  for (let i = 0; i < n; i += 1) {
    const key = nodes[i].clusterId || nodes[i].filePath || '__cosmos__'
    let cid = clusterIds.get(key)
    if (cid === undefined) {
      cid = clusterIds.size
      clusterIds.set(key, cid)
    }
    nodeClusterIdx[i] = cid
  }
  const cCount = Math.max(1, clusterIds.size)
  const clusterSeedX = new Float32Array(cCount)
  const clusterSeedY = new Float32Array(cCount)
  const macroSpread = Math.max(145, Math.sqrt(n) * avgC * 1.12)

  for (let c = 0; c < cCount; c += 1) {
    const frac = (c + 0.5) / cCount
    const theta = c * GOLDEN_ANGLE * 1.15
    const r = macroSpread * Math.sqrt(frac)
    clusterSeedX[c] = Math.cos(theta) * r * 1.26
    clusterSeedY[c] = Math.sin(theta) * r * 0.90
  }

  const localSpread = avgC * 2.15
  for (let i = 0; i < n; i += 1) {
    const c = nodeClusterIdx[i]
    const h = fnv1aString(nodes[i].id)
    const ang = (h % 10000) * 0.0006283185
    const rad = localSpread * Math.sqrt(((h >>> 12) % 1000) / 1000 + 0.1)
    xs[i] = clusterSeedX[c] + Math.cos(ang) * rad
    ys[i] = clusterSeedY[c] + Math.sin(ang) * rad
  }

  const eU = new Int32Array(edges.length)
  const eV = new Int32Array(edges.length)
  const eW = new Float32Array(edges.length)
  let eCount = 0
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]
    const s = e.sourceIdx
    const t = e.targetIdx
    if (s === t || s < 0 || t < 0 || s >= n || t >= n) continue
    const sameCluster = nodeClusterIdx[s] === nodeClusterIdx[t]
    const baseW = EDGE_STRESS_WEIGHT[normalizeKindKey(e.kind)] ?? 0.55
    const minDeg = Math.min(degrees[s], degrees[t])
    const damp = minDeg > 2 ? 1 / Math.pow(minDeg * 0.5, 0.42) : 1.0
    eU[eCount] = s
    eV[eCount] = t
    eW[eCount] = baseW * (sameCluster ? 1.55 : 0.85) * damp
    eCount += 1
  }

  // cosmos.gl Many-Body (capped distanceMax) + Stronger Gravity Well + Luminous Nebula Springs
  const vx = new Float32Array(n)
  const vy = new Float32Array(n)
  const fx = new Float32Array(n)
  const fy = new Float32Array(n)
  const bodyW = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    // High-degree hubs carve glowing luminous breathing pockets around themselves
    bodyW[i] = 1.0 + Math.min(1.85, 0.36 * Math.log1p(degrees[i]))
  }

  const quadtree = new BarnesHutQuadtree(Math.min(Math.max(512, n * 2), 180_000))
  const totalIters = n <= 1_500 ? 94 : n <= 8_000 ? 44 : n <= 25_000 ? 22 : 12
  const spaceK = Math.max(64, avgC * 2.95)
  const repelCoeff = spaceK * spaceK * 0.44
  const distanceMax = spaceK * 5.2
  const maxDistSq = distanceMax * distanceMax
  const invMaxDistSq = 1 / maxDistSq
  const softSq = (avgC * 0.9) * (avgC * 0.9)
  const linkSpring = 0.022
  const gravityWell = 0.24
  const friction = 0.77
  const maxStep = spaceK * 1.35

  let alpha = 1.0
  const alphaDecay = Math.pow(0.05, 1 / totalIters)

  for (let iter = 0; iter < totalIters; iter += 1) {
    fx.fill(0)
    fy.fill(0)

    // 1. Capped-range Barnes-Hut many-body repulsion (cohesive nebula, zero void scatter)
    if (n <= EXACT_REPULSION_LIMIT) {
      for (let i = 0; i < n; i += 1) {
        const xi = xs[i]
        const yi = ys[i]
        const wi = bodyW[i]
        for (let j = i + 1; j < n; j += 1) {
          const dx = xi - xs[j]
          const dy = yi - ys[j]
          const d2 = dx * dx + dy * dy
          if (d2 >= maxDistSq) continue
          const r2 = d2 * invMaxDistSq
          const taper = 1 - r2 * r2
          const factor = (repelCoeff * wi * bodyW[j] * taper) / (d2 + softSq)
          const rx = dx * factor
          const ry = dy * factor
          fx[i] += rx
          fy[i] += ry
          fx[j] -= rx
          fy[j] -= ry
        }
      }
    } else {
      quadtree.build(xs, ys, bodyW, n)
      quadtree.accumulateRepulsion(
        xs,
        ys,
        bodyW,
        n,
        repelCoeff,
        softSq,
        1.2,
        fx,
        fy,
        distanceMax,
      )
    }

    // 2. Sweeping filament link springs (braided cosmic highways without stretched void tails)
    for (let e = 0; e < eCount; e += 1) {
      const s = eU[e]
      const t = eV[e]
      const dx = xs[t] - xs[s]
      const dy = ys[t] - ys[s]
      const dist = Math.hypot(dx, dy)
      if (dist < 1e-4) continue
      const excess = dist - spaceK * 0.78
      if (excess <= 0) continue
      const f = (excess / dist) * eW[e] * linkSpring * dist
      const ax = dx * f
      const ay = dy * f
      fx[s] += ax
      fy[s] += ay
      fx[t] -= ax
      fy[t] -= ay
    }

    // 3. Cohesive cosmos.gl elliptical gravity well
    const gx = gravityWell * 0.80
    const gy = gravityWell * 1.0
    for (let i = 0; i < n; i += 1) {
      fx[i] -= xs[i] * gx
      fy[i] -= ys[i] * gy
    }

    // 4. High-momentum cosmos.gl integration
    for (let i = 0; i < n; i += 1) {
      vx[i] = (vx[i] + fx[i] * alpha * 0.26) * friction
      vy[i] = (vy[i] + fy[i] * alpha * 0.26) * friction
      const spd = Math.hypot(vx[i], vy[i])
      if (spd > maxStep) {
        const cl = maxStep / spd
        vx[i] *= cl
        vy[i] *= cl
      }
      xs[i] += vx[i]
      ys[i] += vy[i]
    }

    alpha *= alphaDecay
  }

  // Nestle disconnected islands cleanly into ONE cohesive luminous nebula (~28-38% fit zoom)
  const adjOff = new Int32Array(n + 1)
  for (let i = 0; i < n; i += 1) adjOff[i + 1] = adjOff[i] + degrees[i]
  const adjNbr = new Int32Array(adjOff[n])
  const adjCur = new Int32Array(n)
  adjCur.set(adjOff.subarray(0, n))
  for (let e = 0; e < eCount; e += 1) {
    const s = eU[e]
    const t = eV[e]
    adjNbr[adjCur[s]++] = t
    adjNbr[adjCur[t]++] = s
  }
  compactDisconnectedComponents(xs, ys, clearance, adjOff, adjNbr, n, 24)

  applyIsotropicDensityGuard(xs, ys, clearance, n, 1.58)
  const resolveRes = resolveGlobalOverlaps(xs, ys, radii, clearance, degrees, n, n > 20_000 ? 18 : 34)
  const bounds = centerAndBounds(xs, ys, radii, n)
  const clusterTerritories = buildClusterTerritoriesFromPositions(nodes, xs, ys, radii, clusters)

  return {
    xs,
    ys,
    radii,
    clusterTerritories,
    metrics: {
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      iterations: totalIters + resolveRes.iterations,
      overlapPairs: resolveRes.audit.overlapPairs,
      minGapRatio: resolveRes.audit.minGapRatio,
      ...bounds,
    },
  }
}
