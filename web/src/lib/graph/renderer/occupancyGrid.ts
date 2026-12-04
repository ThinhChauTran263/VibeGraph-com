/**
 * O(1) 16px Spatial Occupancy Grid + exact center-hashed node-disc guard +
 * upright dual-color edge label formatter.
 *
 * Separating text boxes (16px grid + exact AABB check) from foreground node discs
 * (48px center-hashed exact circle-vs-AABB guard with `excludeNodeIdx`) eliminates
 * 16px quantization self-collision where a node's own disc rejected its label,
 * while guaranteeing zero label-on-label or label-on-other-node collisions.
 */

const GRID_CELL_PX = 16
const DISC_CELL_PX = 48

export interface ScreenBox {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface DualEdgeLabelSpec {
  leftText: string
  leftColor: string
  separator: string
  rightText: string
  rightColor: string
  angleRad: number
}

/**
 * Pure helper computing upright dual-color edge label segments & orientation.
 * Places the node-kind word adjacent to the target node endpoint (matching
 * `CALLS / Method` vs `Method / HAS_METHOD` in the reference design).
 */
export function buildDualEdgeLabelSpec(params: {
  edgeKindLabel: string
  targetKindLabel: string
  edgeColor: string
  targetColor: string
  dx: number
  dy: number
  showEdgeLabels: boolean
  showNodeKindOnEdges: boolean
}): DualEdgeLabelSpec | null {
  const showEdge = params.showEdgeLabels && params.edgeKindLabel.length > 0
  const showKind = params.showNodeKindOnEdges && params.targetKindLabel.length > 0
  if (!showEdge && !showKind) return null

  let angle = Math.atan2(params.dy, params.dx)
  if (angle > Math.PI * 0.5) angle -= Math.PI
  else if (angle < -Math.PI * 0.5) angle += Math.PI

  if (showEdge && !showKind) {
    return {
      leftText: params.edgeKindLabel,
      leftColor: params.edgeColor,
      separator: '',
      rightText: '',
      rightColor: '',
      angleRad: angle,
    }
  }

  if (!showEdge && showKind) {
    return {
      leftText: params.targetKindLabel,
      leftColor: params.targetColor,
      separator: '',
      rightText: '',
      rightColor: '',
      angleRad: angle,
    }
  }

  const targetIsRight = Math.cos(angle) * params.dx + Math.sin(angle) * params.dy >= 0
  if (targetIsRight) {
    return {
      leftText: params.edgeKindLabel,
      leftColor: params.edgeColor,
      separator: ' / ',
      rightText: params.targetKindLabel,
      rightColor: params.targetColor,
      angleRad: angle,
    }
  }

  return {
    leftText: params.targetKindLabel,
    leftColor: params.targetColor,
    separator: ' / ',
    rightText: params.edgeKindLabel,
    rightColor: params.edgeColor,
    angleRad: angle,
  }
}

function boxesIntersect(a: ScreenBox, b: ScreenBox): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
}

function circleIntersectsBox(cx: number, cy: number, r: number, box: ScreenBox): boolean {
  const nearestX = cx < box.x1 ? box.x1 : cx > box.x2 ? box.x2 : cx
  const nearestY = cy < box.y1 ? box.y1 : cy > box.y2 ? box.y2 : cy
  const dx = cx - nearestX
  const dy = cy - nearestY
  return dx * dx + dy * dy < r * r
}

/** O(1)-reset generation-stamped 16px text grid + O(1) exact circle-vs-box disc guard. */
export class ViewportOccupancyGrid {
  private cols = 1
  private rows = 1
  private stamps = new Uint32Array(1)
  private gen = 1
  private width = 800
  private height = 600
  private readonly boxes: ScreenBox[] = []
  private readonly boxGroups: number[] = []
  private nextGroupId = 1

  // Zero-GC 48px center-hashed spatial list of foreground node discs
  private discCols = 1
  private discRows = 1
  private discHead = new Int32Array(1)
  private discHeadGen = new Uint32Array(1)
  private discNext = new Int32Array(256)
  private discX = new Float32Array(256)
  private discY = new Float32Array(256)
  private discR = new Float32Array(256)
  private discNodeIdx = new Int32Array(256)
  private discCount = 0
  private maxDiscR = 0

  resize(cssWidth: number, cssHeight: number): void {
    this.width = Math.max(1, cssWidth)
    this.height = Math.max(1, cssHeight)
    const nextCols = Math.max(1, Math.ceil(this.width / GRID_CELL_PX))
    const nextRows = Math.max(1, Math.ceil(this.height / GRID_CELL_PX))
    if (nextCols !== this.cols || nextRows !== this.rows) {
      this.cols = nextCols
      this.rows = nextRows
      this.stamps = new Uint32Array(nextCols * nextRows)
      this.gen = 1
    }

    const nextDiscCols = Math.max(1, Math.ceil(this.width / DISC_CELL_PX))
    const nextDiscRows = Math.max(1, Math.ceil(this.height / DISC_CELL_PX))
    if (nextDiscCols !== this.discCols || nextDiscRows !== this.discRows) {
      this.discCols = nextDiscCols
      this.discRows = nextDiscRows
      this.discHead = new Int32Array(nextDiscCols * nextDiscRows)
      this.discHeadGen = new Uint32Array(nextDiscCols * nextDiscRows)
    }
  }

  reset(): void {
    this.boxes.length = 0
    this.boxGroups.length = 0
    this.nextGroupId = 1
    this.discCount = 0
    this.maxDiscR = 0
    this.gen += 1
    if (this.gen >= 0xfffffffe) {
      this.stamps.fill(0)
      this.discHeadGen.fill(0)
      this.gen = 1
    }
  }

  private ensureDiscCapacity(needed: number): void {
    if (needed <= this.discX.length) return
    let nextCap = this.discX.length * 2
    while (nextCap < needed) nextCap *= 2
    const nextX = new Float32Array(nextCap)
    const nextY = new Float32Array(nextCap)
    const nextR = new Float32Array(nextCap)
    const nextIdx = new Int32Array(nextCap)
    const nextLinks = new Int32Array(nextCap)
    nextX.set(this.discX)
    nextY.set(this.discY)
    nextR.set(this.discR)
    nextIdx.set(this.discNodeIdx)
    nextLinks.set(this.discNext)
    this.discX = nextX
    this.discY = nextY
    this.discR = nextR
    this.discNodeIdx = nextIdx
    this.discNext = nextLinks
  }

  private isGridOccupied(x1: number, y1: number, x2: number, y2: number): boolean {
    const c1 = Math.max(0, Math.floor(x1 / GRID_CELL_PX))
    const c2 = Math.min(this.cols - 1, Math.floor(x2 / GRID_CELL_PX))
    const r1 = Math.max(0, Math.floor(y1 / GRID_CELL_PX))
    const r2 = Math.min(this.rows - 1, Math.floor(y2 / GRID_CELL_PX))
    if (c1 > c2 || r1 > r2) return false
    const g = this.gen
    for (let r = r1; r <= r2; r += 1) {
      const rowOff = r * this.cols
      for (let c = c1; c <= c2; c += 1) {
        if (this.stamps[rowOff + c] === g) return true
      }
    }
    return false
  }

  private markGrid(x1: number, y1: number, x2: number, y2: number): void {
    const c1 = Math.max(0, Math.floor(x1 / GRID_CELL_PX))
    const c2 = Math.min(this.cols - 1, Math.floor(x2 / GRID_CELL_PX))
    const r1 = Math.max(0, Math.floor(y1 / GRID_CELL_PX))
    const r2 = Math.min(this.rows - 1, Math.floor(y2 / GRID_CELL_PX))
    if (c1 > c2 || r1 > r2) return
    const g = this.gen
    for (let r = r1; r <= r2; r += 1) {
      const rowOff = r * this.cols
      for (let c = c1; c <= c2; c += 1) {
        this.stamps[rowOff + c] = g
      }
    }
  }

  private hitsPlacedBox(box: ScreenBox): boolean {
    if (!this.isGridOccupied(box.x1, box.y1, box.x2, box.y2)) return false
    for (let i = 0; i < this.boxes.length; i += 1) {
      if (boxesIntersect(box, this.boxes[i])) return true
    }
    return false
  }

  private hitsOtherDisc(box: ScreenBox, excludeNodeIdx: number): boolean {
    if (this.discCount === 0) return false
    const margin = this.maxDiscR + 2
    const c1 = Math.max(0, Math.floor((box.x1 - margin) / DISC_CELL_PX))
    const c2 = Math.min(this.discCols - 1, Math.floor((box.x2 + margin) / DISC_CELL_PX))
    const r1 = Math.max(0, Math.floor((box.y1 - margin) / DISC_CELL_PX))
    const r2 = Math.min(this.discRows - 1, Math.floor((box.y2 + margin) / DISC_CELL_PX))
    if (c1 > c2 || r1 > r2) return false

    const g = this.gen
    for (let r = r1; r <= r2; r += 1) {
      const rowOff = r * this.discCols
      for (let c = c1; c <= c2; c += 1) {
        const cell = rowOff + c
        if (this.discHeadGen[cell] !== g) continue
        let idx = this.discHead[cell]
        while (idx !== -1) {
          if (
            this.discNodeIdx[idx] !== excludeNodeIdx &&
            circleIntersectsBox(this.discX[idx], this.discY[idx], this.discR[idx], box)
          ) {
            return true
          }
          idx = this.discNext[idx]
        }
      }
    }
    return false
  }

  /**
   * Registers a foreground node disc for exact circle-vs-AABB checks without
   * poisoning the coarse 16px text-box grid.
   */
  reserveDisc(cx: number, cy: number, radius: number, nodeIdx = -1): void {
    const pad = Math.min(2.0, radius * 0.16)
    const effR = radius + pad
    if (
      cx + effR < 0 ||
      cx - effR > this.width ||
      cy + effR < 0 ||
      cy - effR > this.height
    ) {
      return
    }
    const slot = this.discCount
    this.ensureDiscCapacity(slot + 1)
    this.discCount = slot + 1
    this.discX[slot] = cx
    this.discY[slot] = cy
    this.discR[slot] = effR
    this.discNodeIdx[slot] = nodeIdx
    if (effR > this.maxDiscR) this.maxDiscR = effR

    const c = Math.max(0, Math.min(this.discCols - 1, Math.floor(cx / DISC_CELL_PX)))
    const r = Math.max(0, Math.min(this.discRows - 1, Math.floor(cy / DISC_CELL_PX)))
    const cell = r * this.discCols + c
    if (this.discHeadGen[cell] !== this.gen) {
      this.discHeadGen[cell] = this.gen
      this.discNext[slot] = -1
    } else {
      this.discNext[slot] = this.discHead[cell]
    }
    this.discHead[cell] = slot
  }

  tryReserveBox(
    box: ScreenBox,
    force = false,
    excludeNodeIdx = -1,
    ignoreDiscs = false,
  ): boolean {
    if (!force) {
      if (box.x2 < 0 || box.x1 > this.width || box.y2 < 0 || box.y1 > this.height) return false
      if (this.hitsPlacedBox(box)) return false
      if (!ignoreDiscs && this.hitsOtherDisc(box, excludeNodeIdx)) return false
    }
    const groupId = this.nextGroupId
    this.nextGroupId += 1
    this.markGrid(box.x1, box.y1, box.x2, box.y2)
    this.boxes.push(box)
    this.boxGroups.push(groupId)
    return true
  }

  tryReserveRotatedSpan(
    cx: number,
    cy: number,
    width: number,
    height: number,
    angleRad: number,
  ): boolean {
    const cos = Math.cos(angleRad)
    const sin = Math.sin(angleRad)
    const halfH = height * 0.5 + 1.5
    const segHalfW = Math.max(6, width / 6)
    const offsets = [-width * 0.33, 0, width * 0.33]
    const subBoxes: ScreenBox[] = []

    for (let i = 0; i < offsets.length; i += 1) {
      const ox = cx + cos * offsets[i]
      const oy = cy + sin * offsets[i]
      const rx = Math.abs(cos) * segHalfW + Math.abs(sin) * halfH
      const ry = Math.abs(sin) * segHalfW + Math.abs(cos) * halfH
      const b: ScreenBox = { x1: ox - rx, y1: oy - ry, x2: ox + rx, y2: oy + ry }
      if (b.x2 < 0 || b.x1 > this.width || b.y2 < 0 || b.y1 > this.height) return false
      if (this.hitsPlacedBox(b)) return false
      if (this.hitsOtherDisc(b, -1)) return false
      subBoxes.push(b)
    }

    const groupId = this.nextGroupId
    this.nextGroupId += 1
    for (let i = 0; i < subBoxes.length; i += 1) {
      this.markGrid(subBoxes[i].x1, subBoxes[i].y1, subBoxes[i].x2, subBoxes[i].y2)
      this.boxes.push(subBoxes[i])
      this.boxGroups.push(groupId)
    }
    return true
  }

  /** Counts distinct inter-label AABB overlaps (ignoring sub-boxes belonging to the same rotated pill). */
  countBoxCollisions(): number {
    let collisions = 0
    const len = this.boxes.length
    for (let i = 0; i < len; i += 1) {
      const a = this.boxes[i]
      const ga = this.boxGroups[i]
      for (let j = i + 1; j < len; j += 1) {
        if (this.boxGroups[j] === ga) continue
        if (boxesIntersect(a, this.boxes[j])) collisions += 1
      }
    }
    return collisions
  }
}
