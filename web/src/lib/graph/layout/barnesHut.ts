/**
 * Zero-GC Flat TypedArray Barnes-Hut Quadtree (O(V log V) electrical repulsion).
 *
 * Designed specifically for Yifan Hu Multilevel force-directed layout up to 50k+ nodes:
 * - Arena-allocated Float32Array / Int32Array storage reused across iterations (zero per-iter GC)
 * - Iterative insertion with safe max-depth coincident-body aggregation (zero recursion overflow)
 * - Iterative stack traversal with zero-sqrt Yifan Hu electrical repulsion:
 *     F_rep(i, q) = C * K^2 * w_i * W_q * (x_i - com_q) / (||x_i - com_q||^2 + eps^2)
 */

const MAX_TREE_DEPTH = 12
const STACK_CAPACITY = 256
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

export class BarnesHutQuadtree {
  private capacity: number
  private nodeCount = 0

  private cx: Float32Array
  private cy: Float32Array
  private halfSize: Float32Array
  private mass: Float32Array
  private comX: Float32Array
  private comY: Float32Array
  /** >= 0 single body index; -1 empty; -2 internal node; -3 coincident max-depth leaf */
  private body: Int32Array
  /** 4 children per cell: 0=NW(-x,-y), 1=NE(+x,-y), 2=SW(-x,+y), 3=SE(+x,+y) */
  private child: Int32Array
  private readonly stack: Int32Array

  constructor(initialCapacity = 1024) {
    const cap = Math.max(64, initialCapacity)
    this.capacity = cap
    this.cx = new Float32Array(cap)
    this.cy = new Float32Array(cap)
    this.halfSize = new Float32Array(cap)
    this.mass = new Float32Array(cap)
    this.comX = new Float32Array(cap)
    this.comY = new Float32Array(cap)
    this.body = new Int32Array(cap)
    this.child = new Int32Array(cap * 4)
    this.stack = new Int32Array(STACK_CAPACITY)
  }

  private ensureCapacity(minCapacity: number): void {
    if (minCapacity <= this.capacity) return
    let nextCap = this.capacity
    while (nextCap < minCapacity) nextCap = Math.ceil(nextCap * 1.75)

    const growF32 = (src: Float32Array, len: number): Float32Array => {
      const dst = new Float32Array(len)
      dst.set(src)
      return dst
    }
    const growI32 = (src: Int32Array, len: number): Int32Array => {
      const dst = new Int32Array(len)
      dst.set(src)
      return dst
    }

    this.cx = growF32(this.cx, nextCap)
    this.cy = growF32(this.cy, nextCap)
    this.halfSize = growF32(this.halfSize, nextCap)
    this.mass = growF32(this.mass, nextCap)
    this.comX = growF32(this.comX, nextCap)
    this.comY = growF32(this.comY, nextCap)
    this.body = growI32(this.body, nextCap)
    this.child = growI32(this.child, nextCap * 4)
    this.capacity = nextCap
  }

  private allocCell(centerX: number, centerY: number, half: number): number {
    const idx = this.nodeCount
    if (idx >= this.capacity) {
      this.ensureCapacity(idx + 256)
    }
    this.nodeCount = idx + 1
    this.cx[idx] = centerX
    this.cy[idx] = centerY
    this.halfSize[idx] = half
    this.mass[idx] = 0
    this.comX[idx] = 0
    this.comY[idx] = 0
    this.body[idx] = -1
    const base = idx * 4
    this.child[base] = -1
    this.child[base + 1] = -1
    this.child[base + 2] = -1
    this.child[base + 3] = -1
    return idx
  }

  /**
   * Rebuilds the quadtree over `count` bodies with positions `(xs, ys)` and effective
   * weights `weights` (e.g. `sqrt(mass[i])` for Yifan Hu multilevel repulsion).
   */
  build(xs: Float32Array, ys: Float32Array, weights: Float32Array, count: number): void {
    this.nodeCount = 0
    if (count <= 0) return

    this.ensureCapacity(Math.max(64, count * 3 + 64))

    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (let i = 0; i < count; i += 1) {
      const x = xs[i]
      const y = ys[i]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }

    const rootCx = (minX + maxX) * 0.5
    const rootCy = (minY + maxY) * 0.5
    const span = Math.max(maxX - minX, maxY - minY, 16)
    const rootHalf = span * 0.505 + 1.0
    this.allocCell(rootCx, rootCy, rootHalf)

    for (let i = 0; i < count; i += 1) {
      const xi = xs[i]
      const yi = ys[i]
      const wi = weights[i]
      if (wi <= 0) continue

      let q = 0
      let depth = 0

      while (true) {
        const b = this.body[q]
        if (b === -1) {
          // Empty leaf -> claim directly
          this.body[q] = i
          this.mass[q] = wi
          this.comX[q] = xi * wi
          this.comY[q] = yi * wi
          break
        }

        // Accumulate body i into cell q
        this.mass[q] += wi
        this.comX[q] += xi * wi
        this.comY[q] += yi * wi

        if (b === -3) {
          // Already a max-depth coincident-body leaf
          break
        }

        if (b >= 0) {
          // Single-body leaf: aggregate at max depth, otherwise subdivide
          if (depth >= MAX_TREE_DEPTH) {
            this.body[q] = -3
            break
          }

          const old = b
          this.body[q] = -2

          const qCx = this.cx[q]
          const qCy = this.cy[q]
          const childHalf = this.halfSize[q] * 0.5

          // Relocate old body into its quadrant child
          const oldX = xs[old]
          const oldY = ys[old]
          const oldW = weights[old]
          const oldQuad = (oldX >= qCx ? 1 : 0) | (oldY >= qCy ? 2 : 0)
          const oldChildX = qCx + ((oldQuad & 1) !== 0 ? childHalf : -childHalf)
          const oldChildY = qCy + ((oldQuad & 2) !== 0 ? childHalf : -childHalf)
          const oldChildIdx = this.allocCell(oldChildX, oldChildY, childHalf)
          this.child[q * 4 + oldQuad] = oldChildIdx
          this.body[oldChildIdx] = old
          this.mass[oldChildIdx] = oldW
          this.comX[oldChildIdx] = oldX * oldW
          this.comY[oldChildIdx] = oldY * oldW

          // Route new body i into its quadrant
          const newQuad = (xi >= qCx ? 1 : 0) | (yi >= qCy ? 2 : 0)
          if (newQuad !== oldQuad) {
            const newChildX = qCx + ((newQuad & 1) !== 0 ? childHalf : -childHalf)
            const newChildY = qCy + ((newQuad & 2) !== 0 ? childHalf : -childHalf)
            const newChildIdx = this.allocCell(newChildX, newChildY, childHalf)
            this.child[q * 4 + newQuad] = newChildIdx
            this.body[newChildIdx] = i
            this.mass[newChildIdx] = wi
            this.comX[newChildIdx] = xi * wi
            this.comY[newChildIdx] = yi * wi
            break
          }

          // Same quadrant: continue descending into oldChildIdx
          q = oldChildIdx
          depth += 1
          continue
        }

        // Internal cell (b === -2): descend into body i's quadrant
        const qCx = this.cx[q]
        const qCy = this.cy[q]
        const quad = (xi >= qCx ? 1 : 0) | (yi >= qCy ? 2 : 0)
        const slot = q * 4 + quad
        const existingChild = this.child[slot]
        if (existingChild === -1) {
          const childHalf = this.halfSize[q] * 0.5
          const childX = qCx + ((quad & 1) !== 0 ? childHalf : -childHalf)
          const childY = qCy + ((quad & 2) !== 0 ? childHalf : -childHalf)
          const created = this.allocCell(childX, childY, childHalf)
          this.child[slot] = created
          this.body[created] = i
          this.mass[created] = wi
          this.comX[created] = xi * wi
          this.comY[created] = yi * wi
          break
        }
        q = existingChild
        depth += 1
      }
    }

    // Finalize center of mass for every populated cell in one linear sweep
    const nCells = this.nodeCount
    const massArr = this.mass
    const comXArr = this.comX
    const comYArr = this.comY
    for (let q = 0; q < nCells; q += 1) {
      const m = massArr[q]
      if (m > 0) {
        const inv = 1 / m
        comXArr[q] *= inv
        comYArr[q] *= inv
      }
    }
  }

  /**
   * Accumulates electrical repulsive forces into `(fx, fy)` for all `count` bodies.
   * `repCoeff` is `C * K * K`.
   * Optional `distanceMax` caps repulsion range cleanly (with smooth C1 taper near the cutoff
   * and full quadtree subtree AABB pruning) so distant islands never blow apart across void.
   */
  accumulateRepulsion(
    xs: Float32Array,
    ys: Float32Array,
    weights: Float32Array,
    count: number,
    repCoeff: number,
    softeningSq: number,
    theta: number,
    fx: Float32Array,
    fy: Float32Array,
    distanceMax = 0,
  ): void {
    if (this.nodeCount === 0 || count <= 1) return

    const thetaSq = theta * theta
    const useMaxDist = distanceMax > 0
    const maxDistSq = useMaxDist ? distanceMax * distanceMax : Infinity
    const invMaxDistSq = useMaxDist ? 1 / maxDistSq : 0
    const cxArr = this.cx
    const cyArr = this.cy
    const massArr = this.mass
    const comXArr = this.comX
    const comYArr = this.comY
    const halfArr = this.halfSize
    const bodyArr = this.body
    const childArr = this.child
    const stack = this.stack

    for (let i = 0; i < count; i += 1) {
      const xi = xs[i]
      const yi = ys[i]
      const wi = weights[i]
      if (wi <= 0) continue

      const scaleI = repCoeff * wi
      let accX = 0
      let accY = 0
      let sp = 0
      stack[sp++] = 0

      while (sp > 0) {
        const q = stack[--sp]
        const mq = massArr[q]
        if (mq <= 0) continue

        const bq = bodyArr[q]
        if (bq === i) continue

        const dx = xi - comXArr[q]
        const dy = yi - comYArr[q]
        const distSq = dx * dx + dy * dy

        if (bq >= 0) {
          // Single leaf body != i
          if (useMaxDist && distSq >= maxDistSq) continue
          if (distSq < 1e-6) {
            const ang = (((Math.imul(i + 1, 2654435761) ^ bq) >>> 0) % 1024) * GOLDEN_ANGLE
            const mag = (scaleI * mq) / Math.max(softeningSq, 1.0)
            accX += Math.cos(ang) * mag
            accY += Math.sin(ang) * mag
          } else {
            let taper = 1
            if (useMaxDist) {
              const r2 = distSq * invMaxDistSq
              taper = 1 - r2 * r2
            }
            const factor = (scaleI * mq * taper) / (distSq + softeningSq)
            accX += dx * factor
            accY += dy * factor
          }
          continue
        }

        if (bq === -3) {
          // Max-depth multi-body coincident leaf
          if (useMaxDist && distSq >= maxDistSq) continue
          if (distSq < 1e-4) {
            const otherM = mq - wi
            if (otherM > 1e-4) {
              const ang = (((Math.imul(i + 1, 2654435761) ^ q) >>> 0) % 1024) * GOLDEN_ANGLE
              const mag = (scaleI * otherM) / Math.max(softeningSq, 1.0)
              accX += Math.cos(ang) * mag
              accY += Math.sin(ang) * mag
            }
          } else {
            let taper = 1
            if (useMaxDist) {
              const r2 = distSq * invMaxDistSq
              taper = 1 - r2 * r2
            }
            const factor = (scaleI * mq * taper) / (distSq + softeningSq)
            accX += dx * factor
            accY += dy * factor
          }
          continue
        }

        // Internal cell: fast AABB range prune when distanceMax is active
        const h = halfArr[q]
        if (useMaxDist) {
          const bx = Math.abs(xi - cxArr[q]) - h
          const by = Math.abs(yi - cyArr[q]) - h
          const minX = bx > 0 ? bx : 0
          const minY = by > 0 ? by : 0
          if (minX * minX + minY * minY >= maxDistSq) continue
        }

        // Apply Barnes-Hut multipole criterion (width / dist < theta)
        if (4 * h * h < thetaSq * distSq) {
          if (useMaxDist && distSq >= maxDistSq) continue
          let taper = 1
          if (useMaxDist) {
            const r2 = distSq * invMaxDistSq
            taper = 1 - r2 * r2
          }
          const factor = (scaleI * mq * taper) / (distSq + softeningSq)
          accX += dx * factor
          accY += dy * factor
        } else {
          const base = q * 4
          const c0 = childArr[base]
          const c1 = childArr[base + 1]
          const c2 = childArr[base + 2]
          const c3 = childArr[base + 3]
          if (c0 !== -1 && sp < STACK_CAPACITY) stack[sp++] = c0
          if (c1 !== -1 && sp < STACK_CAPACITY) stack[sp++] = c1
          if (c2 !== -1 && sp < STACK_CAPACITY) stack[sp++] = c2
          if (c3 !== -1 && sp < STACK_CAPACITY) stack[sp++] = c3
        }
      }

      fx[i] += accX
      fy[i] += accY
    }
  }
}
