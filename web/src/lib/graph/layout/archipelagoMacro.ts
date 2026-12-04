/**
 * Stage 2 Widescreen Architectural Archipelago Macro Layout Engine (strictly non-FA2, 0 hardcoding).
 *
 * Replaces circular macro disc packing (`packCirclesDeterministic`) with:
 * 1. Connected-component decomposition of the bounded macro cluster supergraph (K <= 210)
 * 2. Exact All-Pairs Shortest Paths (APSP) via deterministic binary-heap Dijkstra (< 1.5ms)
 * 3. 2D PivotMDS eigenvector seeding + architectural layer orientation (entry/api -> service -> data/infra)
 * 4. 100-iteration Weighted Macro Stress-SGD on exact APSP distances (zero circular tether!)
 * 5. PCA horizontal spine alignment + anisotropic breathing-corridor macro separation
 * 6. Widescreen (~1.65 : 1) Organic Archipelago packing for disconnected / multi-island codebases
 */
import { detHash01 } from './clusterPartition'

export interface MacroEdgeInput {
  a: number
  b: number
  weight: number
}

export interface MacroArchipelagoInput {
  kCount: number
  clusterRadii: Float32Array
  clusterLayerRank: Float32Array
  clusterWeights: Uint32Array
  clusterIds: readonly string[]
  macroEdges: readonly MacroEdgeInput[]
}

export interface MacroArchipelagoOutput {
  clusterCX: Float32Array
  clusterCY: Float32Array
}

interface MacroAdjEdge {
  to: number
  stepDist: number
  normWeight: number
}

interface MacroStressPair {
  u: number
  v: number
  idealDist: number
  weight: number
}

/** Exact indexed binary-heap Dijkstra APSP for a connected component of size m (m <= 210 -> < 1ms). */
function computeComponentApsp(m: number, localAdj: readonly MacroAdjEdge[][]): Float64Array {
  const apsp = new Float64Array(m * m)
  apsp.fill(Infinity)

  const dist = new Float64Array(m)
  const heapNode = new Int32Array(m)
  const heapPos = new Int32Array(m)

  for (let src = 0; src < m; src += 1) {
    dist.fill(Infinity)
    heapPos.fill(-1)
    dist[src] = 0
    let heapSize = 0

    const swap = (i: number, j: number) => {
      const ni = heapNode[i]
      const nj = heapNode[j]
      heapNode[i] = nj
      heapNode[j] = ni
      heapPos[nj] = i
      heapPos[ni] = j
    }

    const siftUp = (idx: number) => {
      while (idx > 0) {
        const parent = (idx - 1) >> 1
        if (dist[heapNode[parent]] <= dist[heapNode[idx]]) break
        swap(parent, idx)
        idx = parent
      }
    }

    const pushOrDecrease = (node: number) => {
      const existing = heapPos[node]
      if (existing >= 0) {
        siftUp(existing)
        return
      }
      const idx = heapSize++
      heapNode[idx] = node
      heapPos[node] = idx
      siftUp(idx)
    }

    pushOrDecrease(src)

    while (heapSize > 0) {
      const u = heapNode[0]
      heapSize -= 1
      heapPos[u] = -1
      if (heapSize > 0) {
        const last = heapNode[heapSize]
        heapNode[0] = last
        heapPos[last] = 0
        let idx = 0
        while (true) {
          const left = idx * 2 + 1
          const right = left + 1
          let smallest = idx
          if (left < heapSize && dist[heapNode[left]] < dist[heapNode[smallest]]) smallest = left
          if (right < heapSize && dist[heapNode[right]] < dist[heapNode[smallest]]) smallest = right
          if (smallest === idx) break
          swap(idx, smallest)
          idx = smallest
        }
      }

      const du = dist[u]
      const nbrs = localAdj[u]
      for (let k = 0; k < nbrs.length; k += 1) {
        const edge = nbrs[k]
        const nd = du + edge.stepDist
        if (nd < dist[edge.to]) {
          dist[edge.to] = nd
          pushOrDecrease(edge.to)
        }
      }
    }

    const rowOff = src * m
    for (let j = 0; j < m; j += 1) {
      apsp[rowOff + j] = dist[j]
    }
  }

  return apsp
}

/** Deterministic furthest-point pivot selection + 2D PivotMDS eigenvector seeding. */
function seedComponentPivotMds(
  m: number,
  apsp: Float64Array,
  localRank: Float32Array,
  localDeg: Uint32Array,
): { xs: Float64Array; ys: Float64Array; pivots: number[] } {
  const xs = new Float64Array(m)
  const ys = new Float64Array(m)

  // Pick first pivot: lowest architectural layer rank (entry/API), tie-break by highest degree
  let firstPivot = 0
  for (let i = 1; i < m; i += 1) {
    if (
      localRank[i] < localRank[firstPivot] - 0.05 ||
      (Math.abs(localRank[i] - localRank[firstPivot]) <= 0.05 && localDeg[i] > localDeg[firstPivot])
    ) {
      firstPivot = i
    }
  }

  const pCount = Math.min(m, 32)
  const pivots: number[] = [firstPivot]
  const minDistToPivot = new Float64Array(m)
  for (let i = 0; i < m; i += 1) minDistToPivot[i] = apsp[firstPivot * m + i]

  while (pivots.length < pCount) {
    let best = -1
    let bestD = -1
    for (let i = 0; i < m; i += 1) {
      const d = minDistToPivot[i]
      if (Number.isFinite(d) && d > bestD) {
        bestD = d
        best = i
      }
    }
    if (best < 0 || bestD <= 0) break
    pivots.push(best)
    const rowOff = best * m
    for (let i = 0; i < m; i += 1) {
      const d = apsp[rowOff + i]
      if (d < minDistToPivot[i]) minDistToPivot[i] = d
    }
  }

  const pLen = pivots.length
  const d2 = new Float64Array(m * pLen)
  const rowMean = new Float64Array(m)
  const colMean = new Float64Array(pLen)
  let grandMean = 0

  for (let i = 0; i < m; i += 1) {
    const rowOff = i * m
    let rSum = 0
    for (let p = 0; p < pLen; p += 1) {
      const dist = apsp[rowOff + pivots[p]]
      const sq = Number.isFinite(dist) ? dist * dist : 0
      d2[i * pLen + p] = sq
      rSum += sq
      colMean[p] += sq
    }
    rowMean[i] = rSum / pLen
    grandMean += rSum
  }
  for (let p = 0; p < pLen; p += 1) colMean[p] /= m
  grandMean /= m * pLen

  // Double-centered matrix C (m x pLen)
  const C = new Float64Array(m * pLen)
  for (let i = 0; i < m; i += 1) {
    const rm = rowMean[i]
    for (let p = 0; p < pLen; p += 1) {
      C[i * pLen + p] = -0.5 * (d2[i * pLen + p] - rm - colMean[p] + grandMean)
    }
  }

  // Symmetric Gram matrix G = C^T * C (pLen x pLen)
  const G = new Float64Array(pLen * pLen)
  for (let a = 0; a < pLen; a += 1) {
    for (let b = a; b < pLen; b += 1) {
      let sum = 0
      for (let i = 0; i < m; i += 1) {
        sum += C[i * pLen + a] * C[i * pLen + b]
      }
      G[a * pLen + b] = sum
      G[b * pLen + a] = sum
    }
  }

  const matVec = (vec: Float64Array, out: Float64Array) => {
    for (let a = 0; a < pLen; a += 1) {
      let s = 0
      const off = a * pLen
      for (let b = 0; b < pLen; b += 1) s += G[off + b] * vec[b]
      out[a] = s
    }
  }

  const normalizeVec = (vec: Float64Array): number => {
    let n2 = 0
    for (let i = 0; i < vec.length; i += 1) n2 += vec[i] * vec[i]
    const norm = Math.sqrt(n2)
    if (norm > 1e-10) {
      for (let i = 0; i < vec.length; i += 1) vec[i] /= norm
    }
    return norm
  }

  // Top eigenvector v1 (deterministic seed)
  const v1 = new Float64Array(pLen)
  const tmp = new Float64Array(pLen)
  for (let i = 0; i < pLen; i += 1) v1[i] = Math.sin((i + 1) * 1.6180339887) + 0.35
  normalizeVec(v1)
  for (let iter = 0; iter < 40; iter += 1) {
    matVec(v1, tmp)
    if (normalizeVec(tmp) <= 1e-10) break
    v1.set(tmp)
  }

  // Second eigenvector v2 orthogonal to v1
  const v2 = new Float64Array(pLen)
  for (let i = 0; i < pLen; i += 1) v2[i] = Math.cos((i + 1) * 2.4142135623) - 0.25
  const orthogonalize = (vec: Float64Array, basis: Float64Array) => {
    let dot = 0
    for (let i = 0; i < pLen; i += 1) dot += vec[i] * basis[i]
    for (let i = 0; i < pLen; i += 1) vec[i] -= dot * basis[i]
  }
  orthogonalize(v2, v1)
  normalizeVec(v2)
  for (let iter = 0; iter < 40; iter += 1) {
    matVec(v2, tmp)
    orthogonalize(tmp, v1)
    if (normalizeVec(tmp) <= 1e-10) break
    v2.set(tmp)
  }

  // Project C * v1 and C * v2
  for (let i = 0; i < m; i += 1) {
    let px = 0
    let py = 0
    const off = i * pLen
    for (let p = 0; p < pLen; p += 1) {
      const cVal = C[off + p]
      px += cVal * v1[p]
      py += cVal * v2[p]
    }
    xs[i] = px
    ys[i] = py
  }

  // Match RMS projected distance to RMS APSP distance
  let sumProj2 = 0
  let sumTarget2 = 0
  let pairSamples = 0
  const stride = Math.max(1, Math.floor((m * m) / 600))
  for (let i = 0; i < m; i += 1) {
    for (let j = i + 1; j < m; j += stride) {
      const target = apsp[i * m + j]
      if (!Number.isFinite(target) || target <= 0) continue
      const dx = xs[j] - xs[i]
      const dy = ys[j] - ys[i]
      sumProj2 += dx * dx + dy * dy
      sumTarget2 += target * target
      pairSamples += 1
    }
  }
  if (pairSamples > 0 && sumProj2 > 1e-9) {
    const scale = Math.sqrt(sumTarget2 / sumProj2)
    for (let i = 0; i < m; i += 1) {
      xs[i] *= scale
      ys[i] *= scale
    }
  } else {
    // Fallback organic arc if degenerate
    const step = 220
    for (let i = 0; i < m; i += 1) {
      xs[i] = (i - (m - 1) * 0.5) * step
      ys[i] = Math.sin(i * 1.15) * step * 0.45
    }
  }

  // Break any 1D collinearity cleanly so Stress-SGD has full 2D freedom
  let varX = 0
  let varY = 0
  for (let i = 0; i < m; i += 1) {
    varX += xs[i] * xs[i]
    varY += ys[i] * ys[i]
  }
  const stdX = Math.sqrt(varX / m)
  const stdY = Math.sqrt(varY / m)
  if (stdY < Math.max(12, stdX * 0.14)) {
    const amp = Math.max(80, stdX * 0.28)
    for (let i = 0; i < m; i += 1) {
      ys[i] += Math.sin((i + 1) * 1.47 + 0.35) * amp
    }
  }

  return { xs, ys, pivots }
}

/** Rotate component so its major principal axis is horizontal (X) and architectural layers flow left -> right. */
function orientComponentWidescreen(
  xs: Float64Array,
  ys: Float64Array,
  localRank: Float32Array,
  localRadii: Float32Array,
): void {
  const m = xs.length
  if (m <= 1) return

  let wSum = 0
  let meanX = 0
  let meanY = 0
  for (let i = 0; i < m; i += 1) {
    const w = Math.max(1, localRadii[i])
    wSum += w
    meanX += xs[i] * w
    meanY += ys[i] * w
  }
  meanX /= wSum
  meanY /= wSum

  let covXX = 0
  let covYY = 0
  let covXY = 0
  for (let i = 0; i < m; i += 1) {
    const w = Math.max(1, localRadii[i])
    const dx = xs[i] - meanX
    const dy = ys[i] - meanY
    covXX += w * dx * dx
    covYY += w * dy * dy
    covXY += w * dx * dy
  }

  // Principal axis angle of (covXX, covXY; covXY, covYY)
  let theta = 0.5 * Math.atan2(2 * covXY, covXX - covYY)
  let cosT = Math.cos(-theta)
  let sinT = Math.sin(-theta)

  let rotXX = 0
  let rotYY = 0
  for (let i = 0; i < m; i += 1) {
    const dx = xs[i] - meanX
    const dy = ys[i] - meanY
    const rx = dx * cosT - dy * sinT
    const ry = dx * sinT + dy * cosT
    rotXX += rx * rx
    rotYY += ry * ry
  }
  if (rotYY > rotXX) {
    theta += Math.PI * 0.5
    cosT = Math.cos(-theta)
    sinT = Math.sin(-theta)
  }

  for (let i = 0; i < m; i += 1) {
    const dx = xs[i] - meanX
    const dy = ys[i] - meanY
    xs[i] = dx * cosT - dy * sinT
    ys[i] = dx * sinT + dy * cosT
  }

  // Align left-to-right architectural layer flow (entry/api < 0 on left -> data/infra > 0 on right)
  let meanRank = 0
  for (let i = 0; i < m; i += 1) meanRank += localRank[i]
  meanRank /= m
  let rankCov = 0
  for (let i = 0; i < m; i += 1) rankCov += xs[i] * (localRank[i] - meanRank)
  if (rankCov < -1e-3) {
    for (let i = 0; i < m; i += 1) xs[i] = -xs[i]
  }
}

/** 100-iteration Weighted Macro Stress-SGD on exact APSP distances (Zheng-Pawar-Goodman TVCG 2019). */
function runMacroApspStressSgd(
  xs: Float64Array,
  ys: Float64Array,
  apsp: Float64Array,
  localAdj: readonly MacroAdjEdge[][],
  pivots: readonly number[],
  localRank: Float32Array,
  compSeed: number,
  iterations = 100,
): void {
  const m = xs.length
  if (m <= 2) return

  const directSet = new Set<number>()
  let minDirectDist = Infinity
  for (let u = 0; u < m; u += 1) {
    const nbrs = localAdj[u]
    for (let k = 0; k < nbrs.length; k += 1) {
      const v = nbrs[k].to
      if (u < v) {
        directSet.add(u * m + v)
        const d = apsp[u * m + v]
        if (d > 1 && d < minDirectDist) minDirectDist = d
      }
    }
  }
  if (!Number.isFinite(minDirectDist)) minDirectDist = 120
  const minD2 = minDirectDist * minDirectDist

  const pairs: MacroStressPair[] = []
  const seen = new Set<number>()

  const pushPair = (u: number, v: number, isDirect: boolean) => {
    const a = u < v ? u : v
    const b = u < v ? v : u
    if (a === b) return
    const key = a * m + b
    if (seen.has(key)) return
    const idealDist = apsp[a * m + b]
    if (!Number.isFinite(idealDist) || idealDist <= 1e-3) return
    seen.add(key)
    const invSq = minD2 / Math.max(minD2, idealDist * idealDist)
    pairs.push({
      u: a,
      v: b,
      idealDist,
      weight: isDirect ? Math.min(1.0, invSq * 1.65) : invSq * 0.85,
    })
  }

  if (m <= 90) {
    // Full exact APSP Stress-SGD over every pair in the component
    for (let u = 0; u < m; u += 1) {
      for (let v = u + 1; v < m; v += 1) {
        pushPair(u, v, directSet.has(u * m + v))
      }
    }
  } else {
    // Direct edges + all pivot pairs + deterministic strided pairs (capped ~4,800 for <7ms runtime)
    for (const key of directSet) {
      const u = Math.floor(key / m)
      const v = key - u * m
      pushPair(u, v, true)
    }
    for (let p = 0; p < pivots.length; p += 1) {
      const pv = pivots[p]
      for (let i = 0; i < m; i += 1) {
        if (i !== pv) pushPair(pv, i, directSet.has(Math.min(pv, i) * m + Math.max(pv, i)))
      }
    }
    const maxPairs = 4800
    const step = Math.max(2, Math.floor((m * (m - 1)) / (2 * Math.max(1, maxPairs - pairs.length))))
    let cursor = 0
    for (let u = 0; u < m && pairs.length < maxPairs; u += 1) {
      for (let v = u + 1; v < m && pairs.length < maxPairs; v += 1) {
        cursor += 1
        if (cursor % step === 0) pushPair(u, v, false)
      }
    }
  }

  const pairCount = pairs.length
  if (pairCount === 0) return

  // Measure whether this component has meaningful architectural layer differentiation
  let minR = Infinity
  let maxR = -Infinity
  let meanR = 0
  for (let i = 0; i < m; i += 1) {
    const r = localRank[i]
    if (r < minR) minR = r
    if (r > maxR) maxR = r
    meanR += r
  }
  meanR /= m
  const hasLayerFlow = maxR - minR > 0.16

  const order = new Int32Array(pairCount)
  for (let i = 0; i < pairCount; i += 1) order[i] = i

  let seed = (m * 2654435761 + pairCount * 40503 + compSeed * 97531) >>> 0
  const nextRand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }

  const etaMax = 0.92
  const etaMin = 0.02
  const decay = Math.log(etaMax / etaMin)

  for (let iter = 0; iter < iterations; iter += 1) {
    const progress = iterations > 1 ? iter / (iterations - 1) : 1
    const eta = etaMax * Math.exp(-decay * progress)

    // Deterministic Fisher-Yates shuffle
    for (let i = pairCount - 1; i > 0; i -= 1) {
      const j = Math.floor(nextRand() * (i + 1))
      const tmp = order[i]
      order[i] = order[j]
      order[j] = tmp
    }

    for (let k = 0; k < pairCount; k += 1) {
      const p = pairs[order[k]]
      const u = p.u
      const v = p.v
      let dx = xs[v] - xs[u]
      let dy = ys[v] - ys[u]
      let dist = Math.hypot(dx, dy)
      if (!Number.isFinite(dist) || dist < 1e-4) {
        const ang = detHash01(u * 31 + iter, v * 17) * Math.PI * 2
        dx = Math.cos(ang) * 0.5
        dy = Math.sin(ang) * 0.5
        dist = 0.5
      }
      const step = Math.min(0.95, eta * p.weight) * 0.5
      const delta = ((dist - p.idealDist) / dist) * step
      const rx = dx * delta
      const ry = dy * delta
      xs[u] += rx
      ys[u] += ry
      xs[v] -= rx
      ys[v] -= ry
    }

    // Gentle early architectural flow prior (entry/api left -> data/infra right); free relaxation after iter 30
    if (hasLayerFlow && iter < 30) {
      let spanMinX = Infinity
      let spanMaxX = -Infinity
      for (let i = 0; i < m; i += 1) {
        if (xs[i] < spanMinX) spanMinX = xs[i]
        if (xs[i] > spanMaxX) spanMaxX = xs[i]
      }
      const halfSpan = Math.max(120, (spanMaxX - spanMinX) * 0.5)
      const flowPull = 0.022 * (1 - iter / 30)
      for (let i = 0; i < m; i += 1) {
        const targetX = (localRank[i] - meanR) * halfSpan * 0.82
        xs[i] += (targetX - xs[i]) * flowPull
      }
    }
  }
}

/**
 * Exact O(m^2) anisotropic macro cluster separation with generous breathing corridors.
 * Slight horizontal relief bias prevents dense cluster neighborhoods from rounding into a ball.
 */
function resolveAnisotropicMacroOverlaps(
  xs: Float64Array,
  ys: Float64Array,
  radii: Float32Array,
  breathingScale: number,
  extraPad: number,
): void {
  const m = xs.length
  if (m <= 1) return

  const effR = new Float64Array(m)
  for (let i = 0; i < m; i += 1) effR[i] = radii[i] * breathingScale + extraPad

  for (let pass = 0; pass < 72; pass += 1) {
    let moved = false
    const xBias = pass < 48 ? 1.24 : 1.0
    const yBias = pass < 48 ? 0.82 : 1.0

    for (let i = 0; i < m; i += 1) {
      const ri = effR[i]
      for (let j = i + 1; j < m; j += 1) {
        const minDist = ri + effR[j]
        const dx = xs[j] - xs[i]
        const dy = ys[j] - ys[i]
        const d2 = dx * dx + dy * dy
        if (d2 < minDist * minDist) {
          moved = true
          let ux: number
          let uy: number
          let dist: number
          if (d2 < 1e-6) {
            const ang = (detHash01(i * 19, j * 37) - 0.5) * Math.PI
            ux = Math.cos(ang)
            uy = Math.sin(ang)
            dist = 0
          } else {
            dist = Math.sqrt(d2)
            ux = dx / dist
            uy = dy / dist
          }
          const push = (minDist - dist) * 0.52
          const px = ux * push * xBias
          const py = uy * push * yBias
          xs[i] -= px
          ys[i] -= py
          xs[j] += px
          ys[j] += py
        }
      }
    }
    if (!moved) break
  }
}

interface PlacedComponent {
  members: number[]
  xs: Float64Array
  ys: Float64Array
  minX: number
  maxX: number
  minY: number
  maxY: number
  width: number
  height: number
  area: number
  totalNodes: number
}

/**
 * Arranges disconnected macro components across a clean widescreen organic archipelago (~1.65 : 1)
 * with size-sorted organic rows, subtle deterministic vertical undulation, and open water channels.
 */
function packComponentsArchipelago(
  components: PlacedComponent[],
  channelGap: number,
): Array<{ offsetX: number; offsetY: number }> {
  const count = components.length
  const offsets: Array<{ offsetX: number; offsetY: number }> = Array.from({ length: count }, () => ({
    offsetX: 0,
    offsetY: 0,
  }))
  if (count <= 1) return offsets

  // Special case: 1 dominant flagship archipelago + >= 3 smaller satellite islands ->
  // place flagship centered, flank organically on East & West wings for a poised 16:9 composition.
  let totalArea = 0
  for (let i = 0; i < count; i += 1) totalArea += components[i].area
  const main = components[0]
  if (count >= 4 && main.area > totalArea * 0.52) {
    offsets[0] = { offsetX: 0, offsetY: 0 }
    const eastItems: number[] = []
    const westItems: number[] = []
    let eastH = 0
    let westH = 0
    for (let i = 1; i < count; i += 1) {
      if (eastH <= westH) {
        eastItems.push(i)
        eastH += components[i].height + channelGap
      } else {
        westItems.push(i)
        westH += components[i].height + channelGap
      }
    }

    const packWing = (indices: number[], side: 1 | -1) => {
      if (indices.length === 0) return
      const maxColH = Math.max(main.height * 1.08, 360)
      const cols: Array<{ items: number[]; width: number; height: number }> = []
      let cur = { items: [] as number[], width: 0, height: 0 }
      for (const idx of indices) {
        const c = components[idx]
        const addH = cur.items.length === 0 ? c.height : c.height + channelGap
        if (cur.items.length > 0 && cur.height + addH > maxColH) {
          cols.push(cur)
          cur = { items: [], width: 0, height: 0 }
        }
        cur.items.push(idx)
        cur.height += cur.items.length === 1 ? c.height : c.height + channelGap
        if (c.width > cur.width) cur.width = c.width
      }
      if (cur.items.length > 0) cols.push(cur)

      let xEdge = side > 0 ? main.maxX + channelGap : main.minX - channelGap
      for (let colIdx = 0; colIdx < cols.length; colIdx += 1) {
        const col = cols[colIdx]
        const colCenterX = side > 0 ? xEdge + col.width * 0.5 : xEdge - col.width * 0.5
        let yCursor = -col.height * 0.5 + (colIdx % 2 === 0 ? -1 : 1) * Math.min(28, channelGap * 0.22)
        for (let r = 0; r < col.items.length; r += 1) {
          const idx = col.items[r]
          const c = components[idx]
          const slackX = Math.max(0, col.width - c.width)
          const waveX = Math.sin(idx * 1.9 + colIdx * 2.3) * slackX * 0.34
          const cx = colCenterX + waveX
          const cy = yCursor + c.height * 0.5
          offsets[idx] = {
            offsetX: cx - (c.minX + c.maxX) * 0.5,
            offsetY: cy - (c.minY + c.maxY) * 0.5,
          }
          yCursor += c.height + channelGap
        }
        xEdge += side * (col.width + channelGap)
      }
    }

    packWing(eastItems, 1)
    packWing(westItems, -1)
    return offsets
  }

  // General multi-island organic archipelago (e.g. polyglot showcase with 13 separate language folders):
  // Pack size-sorted islands into balanced centered rows around a ~1.65 : 1 widescreen envelope,
  // with subtle deterministic horizontal stagger & vertical undulation and crisp water channels.
  let paddedArea = 0
  let maxW = 0
  for (let i = 0; i < count; i += 1) {
    const c = components[i]
    paddedArea += (c.width + channelGap) * (c.height + channelGap)
    if (c.width > maxW) maxW = c.width
  }

  let targetRowW = Math.max(maxW * 1.15, Math.sqrt(paddedArea * 1.68))

  for (let attempt = 0; attempt < 5; attempt += 1) {
    interface ArchipelagoRow {
      indices: number[]
      width: number
      height: number
    }
    const rows: ArchipelagoRow[] = []
    let cur: ArchipelagoRow = { indices: [], width: 0, height: 0 }

    for (let i = 0; i < count; i += 1) {
      const c = components[i]
      const addW = cur.indices.length === 0 ? c.width : c.width + channelGap
      if (cur.indices.length > 0 && cur.width + addW > targetRowW) {
        rows.push(cur)
        cur = { indices: [], width: 0, height: 0 }
      }
      cur.indices.push(i)
      cur.width += cur.indices.length === 1 ? c.width : c.width + channelGap
      if (c.height > cur.height) cur.height = c.height
    }
    if (cur.indices.length > 0) rows.push(cur)

    // Arrange rows symmetrically from the middle outward (widest/largest row in center band,
    // subsequent rows alternating north/south) for a poised archipelago silhouette
    const orderedRows: ArchipelagoRow[] = []
    for (let r = 0; r < rows.length; r += 1) {
      if (r % 2 === 0) orderedRows.push(rows[r])
      else orderedRows.unshift(rows[r])
    }

    let yCursor = 0
    let envMinX = Infinity
    let envMaxX = -Infinity
    let envMinY = Infinity
    let envMaxY = -Infinity

    for (let r = 0; r < orderedRows.length; r += 1) {
      const row = orderedRows[r]
      const rowShiftX =
        orderedRows.length > 1
          ? (r % 2 === 0 ? -1 : 1) * Math.min(channelGap * 0.52, row.width * 0.065)
          : 0
      let xCursor = -row.width * 0.5 + rowShiftX

      for (let col = 0; col < row.indices.length; col += 1) {
        const idx = row.indices[col]
        const c = components[idx]
        const slackY = Math.max(0, row.height - c.height)
        const waveVal = Math.sin((r * 2.17 + col * 1.73 + idx * 0.61) * 1.35)
        const undulateY = waveVal * (Math.min(slackY * 0.42, 64) + channelGap * 0.24)
        const targetCX = xCursor + c.width * 0.5
        const targetCY = yCursor + row.height * 0.5 + undulateY

        const offX = targetCX - (c.minX + c.maxX) * 0.5
        const offY = targetCY - (c.minY + c.maxY) * 0.5
        offsets[idx] = { offsetX: offX, offsetY: offY }

        if (c.minX + offX < envMinX) envMinX = c.minX + offX
        if (c.maxX + offX > envMaxX) envMaxX = c.maxX + offX
        if (c.minY + offY < envMinY) envMinY = c.minY + offY
        if (c.maxY + offY > envMaxY) envMaxY = c.maxY + offY

        xCursor += c.width + channelGap
      }
      yCursor += row.height + channelGap
    }

    const aspect = (envMaxX - envMinX) / Math.max(1, envMaxY - envMinY)
    if (aspect >= 1.32 || rows.length <= 1) break
    targetRowW *= 1.32
  }

  return offsets
}

/** Main Stage 2 entry point: Widescreen Architectural Archipelago macro layout (NO giant circle!). */
export function layoutMacroArchipelago(input: MacroArchipelagoInput): MacroArchipelagoOutput {
  const { kCount, clusterRadii, clusterLayerRank, clusterWeights, clusterIds, macroEdges } = input
  const clusterCX = new Float32Array(kCount)
  const clusterCY = new Float32Array(kCount)
  if (kCount <= 1) return { clusterCX, clusterCY }

  // 1. Build undirected macro adjacency with generous inter-cluster breathing corridors (1.24x..1.38x)
  let maxW = 1
  for (let i = 0; i < macroEdges.length; i += 1) {
    if (macroEdges[i].weight > maxW) maxW = macroEdges[i].weight
  }

  const adj: MacroAdjEdge[][] = Array.from({ length: kCount }, () => [])
  for (let i = 0; i < macroEdges.length; i += 1) {
    const e = macroEdges[i]
    if (e.a === e.b || e.a < 0 || e.b < 0 || e.a >= kCount || e.b >= kCount) continue
    const normW = Math.max(0.01, Math.min(1, e.weight / maxW))
    const breathing = 1.38 - 0.14 * Math.sqrt(normW)
    const stepDist = (clusterRadii[e.a] + clusterRadii[e.b]) * breathing + 52
    adj[e.a].push({ to: e.b, stepDist, normWeight: normW })
    adj[e.b].push({ to: e.a, stepDist, normWeight: normW })
  }
  for (let c = 0; c < kCount; c += 1) {
    adj[c].sort((x, y) => x.to - y.to)
  }

  // 2. Split macro supergraph into connected components
  const visited = new Uint8Array(kCount)
  const rawComps: number[][] = []
  const queue = new Int32Array(kCount)

  for (let c = 0; c < kCount; c += 1) {
    if (visited[c]) continue
    visited[c] = 1
    let qh = 0
    let qt = 0
    queue[qt++] = c
    const members: number[] = []
    while (qh < qt) {
      const u = queue[qh++]
      members.push(u)
      const nbrs = adj[u]
      for (let k = 0; k < nbrs.length; k += 1) {
        const v = nbrs[k].to
        if (!visited[v]) {
          visited[v] = 1
          queue[qt++] = v
        }
      }
    }
    members.sort((a, b) => a - b)
    rawComps.push(members)
  }

  // 3. Layout each connected component independently with APSP + PivotMDS + 100-iter Stress-SGD
  const placedComps: PlacedComponent[] = []
  let radiusSum = 0
  for (let c = 0; c < kCount; c += 1) radiusSum += clusterRadii[c]
  const avgRadius = radiusSum / kCount

  for (let compIdx = 0; compIdx < rawComps.length; compIdx += 1) {
    const members = rawComps[compIdx]
    const m = members.length
    const xs = new Float64Array(m)
    const ys = new Float64Array(m)
    const localRadii = new Float32Array(m)
    const localRank = new Float32Array(m)
    const localDeg = new Uint32Array(m)
    const globalToLocal = new Int32Array(kCount).fill(-1)
    let totalNodes = 0

    for (let i = 0; i < m; i += 1) {
      const g = members[i]
      globalToLocal[g] = i
      localRadii[i] = clusterRadii[g]
      localRank[i] = clusterLayerRank[g]
      localDeg[i] = adj[g].length
      totalNodes += clusterWeights[g]
    }

    if (m === 2) {
      const leftFirst = localRank[0] <= localRank[1]
      const dist = (localRadii[0] + localRadii[1]) * 1.35 + 56
      const tilt = (detHash01(compIdx, members[0]) - 0.5) * 0.24
      const dx = Math.cos(tilt) * dist * 0.5
      const dy = Math.sin(tilt) * dist * 0.5
      xs[0] = leftFirst ? -dx : dx
      ys[0] = leftFirst ? -dy : dy
      xs[1] = leftFirst ? dx : -dx
      ys[1] = leftFirst ? dy : -dy
    } else if (m >= 3) {
      const localAdj: MacroAdjEdge[][] = Array.from({ length: m }, () => [])
      for (let i = 0; i < m; i += 1) {
        const nbrs = adj[members[i]]
        for (let k = 0; k < nbrs.length; k += 1) {
          const v = globalToLocal[nbrs[k].to]
          if (v >= 0) {
            localAdj[i].push({
              to: v,
              stepDist: nbrs[k].stepDist,
              normWeight: nbrs[k].normWeight,
            })
          }
        }
      }

      // Exact APSP -> 2D PivotMDS seed -> architectural orientation -> 100-iter Weighted Stress-SGD
      const apsp = computeComponentApsp(m, localAdj)
      const seed = seedComponentPivotMds(m, apsp, localRank, localDeg)
      xs.set(seed.xs)
      ys.set(seed.ys)
      orientComponentWidescreen(xs, ys, localRank, localRadii)

      // Gentle initial widescreen balance before Stress-SGD
      for (let i = 0; i < m; i += 1) {
        xs[i] *= 1.15
        ys[i] *= 0.88
      }

      runMacroApspStressSgd(xs, ys, apsp, localAdj, seed.pivots, localRank, compIdx + 1, 100)
      orientComponentWidescreen(xs, ys, localRank, localRadii)

      // Gently sculpt isotropic dense meshes toward a natural widescreen constellation (~1.45:1)
      let cMinX = Infinity
      let cMaxX = -Infinity
      let cMinY = Infinity
      let cMaxY = -Infinity
      for (let i = 0; i < m; i += 1) {
        const r = localRadii[i]
        if (xs[i] - r < cMinX) cMinX = xs[i] - r
        if (xs[i] + r > cMaxX) cMaxX = xs[i] + r
        if (ys[i] - r < cMinY) cMinY = ys[i] - r
        if (ys[i] + r > cMaxY) cMaxY = ys[i] + r
      }
      const curAspect = (cMaxX - cMinX) / Math.max(1, cMaxY - cMinY)
      if (curAspect < 1.38) {
        const stretchX = Math.min(1.32, Math.sqrt(1.46 / Math.max(0.55, curAspect)))
        const stretchY = 1 / Math.sqrt(stretchX)
        for (let i = 0; i < m; i += 1) {
          xs[i] *= stretchX
          ys[i] *= stretchY
        }
      }

      // Exact anisotropic macro separation with generous breathing corridors
      resolveAnisotropicMacroOverlaps(xs, ys, localRadii, 1.16, 16)

      // Post-separation horizontal PCA re-alignment + overlap-preserving widescreen framing:
      // Scaling X by >= 1.0 strictly increases pairwise distances (mathematically 0 new overlaps!)
      // while breaking any residual round silhouette on dense hub-and-spoke topologies.
      orientComponentWidescreen(xs, ys, localRank, localRadii)
      let pMinX = Infinity
      let pMaxX = -Infinity
      let pMinY = Infinity
      let pMaxY = -Infinity
      for (let i = 0; i < m; i += 1) {
        const r = localRadii[i]
        if (xs[i] - r < pMinX) pMinX = xs[i] - r
        if (xs[i] + r > pMaxX) pMaxX = xs[i] + r
        if (ys[i] - r < pMinY) pMinY = ys[i] - r
        if (ys[i] + r > pMaxY) pMaxY = ys[i] + r
      }
      const postW = Math.max(1, pMaxX - pMinX)
      const postH = Math.max(1, pMaxY - pMinY)
      const postAspect = postW / postH
      if (m >= 4 && postAspect < 1.48) {
        const expandX = Math.min(1.52, 1.54 / Math.max(0.7, postAspect))
        const midPostX = (pMinX + pMaxX) * 0.5
        for (let i = 0; i < m; i += 1) {
          xs[i] = midPostX + (xs[i] - midPostX) * expandX
        }
      }
    }

    // Center component around (0, 0) & measure exact bounding box
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (let i = 0; i < m; i += 1) {
      const r = localRadii[i]
      if (xs[i] - r < minX) minX = xs[i] - r
      if (xs[i] + r > maxX) maxX = xs[i] + r
      if (ys[i] - r < minY) minY = ys[i] - r
      if (ys[i] + r > maxY) maxY = ys[i] + r
    }
    const midX = (minX + maxX) * 0.5
    const midY = (minY + maxY) * 0.5
    for (let i = 0; i < m; i += 1) {
      xs[i] -= midX
      ys[i] -= midY
    }
    minX -= midX
    maxX -= midX
    minY -= midY
    maxY -= midY
    const width = Math.max(20, maxX - minX)
    const height = Math.max(20, maxY - minY)

    placedComps.push({
      members,
      xs,
      ys,
      minX,
      maxX,
      minY,
      maxY,
      width,
      height,
      area: width * height,
      totalNodes,
    })
  }

  // Sort largest/heaviest islands first (deterministic tie-break by cluster ID)
  placedComps.sort(
    (a, b) =>
      b.totalNodes - a.totalNodes ||
      b.area - a.area ||
      clusterIds[a.members[0]].localeCompare(clusterIds[b.members[0]]),
  )

  // 4. Arrange multiple components in a widescreen organic archipelago (~1.65 : 1)
  const channelGap = Math.max(96, Math.min(260, avgRadius * 0.55))
  const compOffsets = packComponentsArchipelago(placedComps, channelGap)

  for (let c = 0; c < placedComps.length; c += 1) {
    const comp = placedComps[c]
    const off = compOffsets[c]
    for (let i = 0; i < comp.members.length; i += 1) {
      const g = comp.members[i]
      clusterCX[g] = comp.xs[i] + off.offsetX
      clusterCY[g] = comp.ys[i] + off.offsetY
    }
  }

  // Final recenter around world origin (0, 0)
  let gMinX = Infinity
  let gMaxX = -Infinity
  let gMinY = Infinity
  let gMaxY = -Infinity
  for (let c = 0; c < kCount; c += 1) {
    const r = clusterRadii[c]
    if (clusterCX[c] - r < gMinX) gMinX = clusterCX[c] - r
    if (clusterCX[c] + r > gMaxX) gMaxX = clusterCX[c] + r
    if (clusterCY[c] - r < gMinY) gMinY = clusterCY[c] - r
    if (clusterCY[c] + r > gMaxY) gMaxY = clusterCY[c] + r
  }
  const gMidX = (gMinX + gMaxX) * 0.5
  const gMidY = (gMinY + gMaxY) * 0.5
  for (let c = 0; c < kCount; c += 1) {
    clusterCX[c] -= gMidX
    clusterCY[c] -= gMidY
  }

  return { clusterCX, clusterCY }
}
