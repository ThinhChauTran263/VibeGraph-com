/**
 * Flat zero-GC Int32 Uniform Spatial Grid for 20k+ node graphs.
 *
 * Provides:
 * - O(N) build (~1.5ms at 20,000 nodes, zero per-node JS heap objects)
 * - O(1) pointer hit-testing respecting zoom-bounded screen radii
 * - O(V_visible) viewport frustum culling for HiDPI label overlay
 * - Exact O(N) visual overlap audit (`overlapPairs` & `minGapRatio`)
 */
import { computeScreenRadius } from './camera'
import { NodeStateFlag } from './types'

export interface OverlapAuditResult {
  overlapPairs: number
  minGapRatio: number
  worstPair: [number, number] | null
}

function nextPowerOfTwo(v: number): number {
  let n = 16
  while (n < v) n <<= 1
  return n
}

/** Spatial cell coordinate hash (deterministic integer mixing). */
function hashCell(cx: number, cy: number, mask: number): number {
  const h = (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663)) >>> 0
  return h & mask
}

export class UniformSpatialGrid {
  private cellSize = 64
  private invCellSize = 1 / 64
  private tableMask = 15
  private head = new Int32Array(16)
  private next = new Int32Array(0)
  private cellX = new Int32Array(0)
  private cellY = new Int32Array(0)
  private count = 0
  private maxRadius = 16

  private xs: Float32Array = new Float32Array(0)
  private ys: Float32Array = new Float32Array(0)
  private radii: Float32Array = new Float32Array(0)

  rebuild(
    xs: Float32Array,
    ys: Float32Array,
    radii: Float32Array,
    count: number,
    cellSizeOverride?: number,
  ): void {
    this.xs = xs
    this.ys = ys
    this.radii = radii
    this.count = count

    let maxR = 12
    for (let i = 0; i < count; i += 1) {
      const r = radii[i]
      if (r > maxR) maxR = r
    }
    this.maxRadius = maxR
    this.cellSize = cellSizeOverride && cellSizeOverride > 4 ? cellSizeOverride : Math.max(32, maxR * 3.5)
    this.invCellSize = 1 / this.cellSize

    const tableSize = nextPowerOfTwo(Math.max(64, count * 2))
    if (this.head.length !== tableSize) {
      this.head = new Int32Array(tableSize)
    }
    this.tableMask = tableSize - 1
    this.head.fill(-1)

    if (this.next.length < count) {
      this.next = new Int32Array(count)
      this.cellX = new Int32Array(count)
      this.cellY = new Int32Array(count)
    }

    const inv = this.invCellSize
    const mask = this.tableMask
    for (let i = 0; i < count; i += 1) {
      const cx = Math.floor(xs[i] * inv)
      const cy = Math.floor(ys[i] * inv)
      this.cellX[i] = cx
      this.cellY[i] = cy
      const bucket = hashCell(cx, cy, mask)
      this.next[i] = this.head[bucket]
      this.head[bucket] = i
    }
  }

  /** Fast single-node relocation during interactive drag. */
  moveNode(index: number, newX: number, newY: number): void {
    if (index < 0 || index >= this.count) return
    const oldCx = this.cellX[index]
    const oldCy = this.cellY[index]
    const newCx = Math.floor(newX * this.invCellSize)
    const newCy = Math.floor(newY * this.invCellSize)
    this.xs[index] = newX
    this.ys[index] = newY
    if (oldCx === newCx && oldCy === newCy) return

    // Unlink from old bucket
    const oldBucket = hashCell(oldCx, oldCy, this.tableMask)
    let curr = this.head[oldBucket]
    let prev = -1
    while (curr !== -1) {
      if (curr === index) {
        if (prev === -1) this.head[oldBucket] = this.next[curr]
        else this.next[prev] = this.next[curr]
        break
      }
      prev = curr
      curr = this.next[curr]
    }

    // Insert into new bucket
    this.cellX[index] = newCx
    this.cellY[index] = newCy
    const newBucket = hashCell(newCx, newCy, this.tableMask)
    this.next[index] = this.head[newBucket]
    this.head[newBucket] = index
  }

  /**
   * O(1) pointer hit-test in world coordinates.
   * Respects bounded screen-space radii so zoomed-out pinpoints remain clickable
   * and foreground nodes win over dimmed background nodes.
   */
  hitTest(
    wx: number,
    wy: number,
    zoom: number,
    nodeSizeScale: number,
    stateFlags?: Uint8Array,
    extraHitPx = 4,
  ): number {
    if (this.count === 0 || zoom <= 0) return -1

    const maxVisualWorldR =
      (computeScreenRadius(this.maxRadius, zoom, nodeSizeScale) + extraHitPx) / zoom
    const searchSpan = Math.min(8, Math.max(1, Math.ceil(maxVisualWorldR * this.invCellSize)))
    const centerCx = Math.floor(wx * this.invCellSize)
    const centerCy = Math.floor(wy * this.invCellSize)

    let bestIndex = -1
    let bestScore = Infinity
    let bestIsForeground = false

    for (let dy = -searchSpan; dy <= searchSpan; dy += 1) {
      const cy = centerCy + dy
      for (let dx = -searchSpan; dx <= searchSpan; dx += 1) {
        const cx = centerCx + dx
        let idx = this.head[hashCell(cx, cy, this.tableMask)]
        while (idx !== -1) {
          if (this.cellX[idx] === cx && this.cellY[idx] === cy) {
            const flags = stateFlags ? stateFlags[idx] : 0
            if ((flags & NodeStateFlag.HIDDEN) === 0) {
              const rPx = computeScreenRadius(this.radii[idx], zoom, nodeSizeScale)
              const hitWorldR = (rPx + extraHitPx) / zoom
              const ddx = wx - this.xs[idx]
              const ddy = wy - this.ys[idx]
              const d2 = ddx * ddx + ddy * ddy
              if (d2 <= hitWorldR * hitWorldR) {
                const isFg =
                  (flags & (NodeStateFlag.FOREGROUND | NodeStateFlag.SELECTED | NodeStateFlag.HOVERED)) !== 0
                const normDist = Math.sqrt(d2) / Math.max(hitWorldR, 1e-5)
                if (
                  bestIndex === -1 ||
                  (isFg && !bestIsForeground) ||
                  (isFg === bestIsForeground && normDist < bestScore)
                ) {
                  bestIndex = idx
                  bestScore = normDist
                  bestIsForeground = isFg
                }
              }
            }
          }
          idx = this.next[idx]
        }
      }
    }

    return bestIndex
  }

  /**
   * Collect visible node indices overlapping world rectangle [minX..maxX, minY..maxY].
   * Falls back to linear scan when zoomed so far out that the grid spans > 4000 cells.
   */
  queryRect(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    outIndices: number[],
    stateFlags?: Uint8Array,
  ): void {
    outIndices.length = 0
    if (this.count === 0) return

    const pad = this.maxRadius
    const cMinX = Math.floor((minX - pad) * this.invCellSize)
    const cMaxX = Math.floor((maxX + pad) * this.invCellSize)
    const cMinY = Math.floor((minY - pad) * this.invCellSize)
    const cMaxY = Math.floor((maxY + pad) * this.invCellSize)

    const cellSpan = (cMaxX - cMinX + 1) * (cMaxY - cMinY + 1)
    if (cellSpan > 4096 || cellSpan > this.count * 1.5) {
      for (let i = 0; i < this.count; i += 1) {
        if (stateFlags && (stateFlags[i] & NodeStateFlag.HIDDEN) !== 0) continue
        const x = this.xs[i]
        const y = this.ys[i]
        const r = this.radii[i]
        if (x + r >= minX && x - r <= maxX && y + r >= minY && y - r <= maxY) {
          outIndices.push(i)
        }
      }
      return
    }

    for (let cy = cMinY; cy <= cMaxY; cy += 1) {
      for (let cx = cMinX; cx <= cMaxX; cx += 1) {
        let idx = this.head[hashCell(cx, cy, this.tableMask)]
        while (idx !== -1) {
          if (this.cellX[idx] === cx && this.cellY[idx] === cy) {
            if (!stateFlags || (stateFlags[idx] & NodeStateFlag.HIDDEN) === 0) {
              const x = this.xs[idx]
              const y = this.ys[idx]
              const r = this.radii[idx]
              if (x + r >= minX && x - r <= maxX && y + r >= minY && y - r <= maxY) {
                outIndices.push(idx)
              }
            }
          }
          idx = this.next[idx]
        }
      }
    }
  }
}

/**
 * Exact O(N) visual overlap audit over world coordinates and radii.
 * Reports strict overlapping pairs (`dist < r_i + r_j`) and minimum gap ratio.
 */
export function auditNodeOverlaps(
  xs: Float32Array,
  ys: Float32Array,
  radii: Float32Array,
  count: number,
): OverlapAuditResult {
  if (count <= 1) {
    return { overlapPairs: 0, minGapRatio: 1, worstPair: null }
  }

  let maxR = 12
  for (let i = 0; i < count; i += 1) {
    if (radii[i] > maxR) maxR = radii[i]
  }
  // Cell size >= 2.5 * maxR ensures any touching or close pair sits in a 3x3 neighborhood
  const cellSize = Math.max(32, maxR * 3.0)
  const inv = 1 / cellSize
  const tableSize = nextPowerOfTwo(Math.max(64, count * 2))
  const mask = tableSize - 1
  const head = new Int32Array(tableSize).fill(-1)
  const next = new Int32Array(count)
  const cellX = new Int32Array(count)
  const cellY = new Int32Array(count)

  for (let i = 0; i < count; i += 1) {
    const cx = Math.floor(xs[i] * inv)
    const cy = Math.floor(ys[i] * inv)
    cellX[i] = cx
    cellY[i] = cy
    const b = hashCell(cx, cy, mask)
    next[i] = head[b]
    head[b] = i
  }

  let overlapPairs = 0
  let minGapRatio = Infinity
  let worstPair: [number, number] | null = null

  for (let i = 0; i < count; i += 1) {
    const cx = cellX[i]
    const cy = cellY[i]
    const xi = xs[i]
    const yi = ys[i]
    const ri = radii[i]

    for (let dy = -1; dy <= 1; dy += 1) {
      const ny = cy + dy
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = cx + dx
        let j = head[hashCell(nx, ny, mask)]
        while (j !== -1) {
          if (j > i && cellX[j] === nx && cellY[j] === ny) {
            const ddx = xs[j] - xi
            const ddy = ys[j] - yi
            const dist = Math.sqrt(ddx * ddx + ddy * ddy)
            const sumR = ri + radii[j]
            const gapRatio = sumR > 0 ? (dist - sumR) / sumR : 1
            if (gapRatio < minGapRatio) {
              minGapRatio = gapRatio
              worstPair = [i, j]
            }
            if (dist < sumR - 1e-3) {
              overlapPairs += 1
            }
          }
          j = next[j]
        }
      }
    }
  }

  return {
    overlapPairs,
    minGapRatio: Number.isFinite(minGapRatio) ? Math.round(minGapRatio * 1000) / 1000 : 1,
    worstPair,
  }
}
