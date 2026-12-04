/**
 * Custom Sigma v3 node label / hover renderers.
 *
 * Strictly zero opaque white hover boxes: draws a thin, soft halo ring around
 * hovered nodes and renders labels as crisp text over a theme-matched stroke halo.
 */
import type { Settings } from 'sigma/settings'
import type { EdgeDisplayData, NodeDisplayData, PartialButFor } from 'sigma/types'
import type { StudioTheme } from '@/types/vibegraph'
import {
  getCanvasThemePalette,
  SIGMA_EDGE_LABEL_GROW_ZOOM,
  SIGMA_LABEL_GROW_ZOOM,
  SIGMA_MAX_EDGE_LABEL_ZOOM_SCALE,
  SIGMA_MAX_LABEL_ZOOM_SCALE,
  SIGMA_MIN_EDGE_LABEL_ZOOM_SCALE,
  SIGMA_MIN_LABEL_ZOOM_SCALE,
} from './constants'

let labelZoom = 1
export function setLabelZoom(zoom: number): void {
  labelZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
}

let edgeLabelBudget = Number.POSITIVE_INFINITY
export function resetEdgeLabelBudget(cap: number): void {
  edgeLabelBudget = cap
}

interface LabelBox {
  x1: number
  y1: number
  x2: number
  y2: number
  tx?: number
  ty?: number
}
const placedNodeLabelBoxes: LabelBox[] = []
const priorityNodeCenters: Array<{ x: number; y: number }> = []
const placedEdgeLabelCenters: Array<{ x: number; y: number; r: number }> = []

export function resetPlacedEdgeLabels(): void {
  placedEdgeLabelCenters.length = 0
}

export function resetNodeLabelBoxes(): void {
  placedNodeLabelBoxes.length = 0
  priorityNodeCenters.length = 0
  placedEdgeLabelCenters.length = 0
}

export function getPlacedNodeLabelBoxes(): ReadonlyArray<LabelBox> {
  return placedNodeLabelBoxes
}

export function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
}

export function reservePriorityNodeLabelBox(
  vx: number,
  vy: number,
  radius: number,
  label: string,
  settings: Pick<Settings, 'labelSize'>,
): void {
  if (!label) return
  const scale = pieceWiseLabelScale(
    labelZoom,
    SIGMA_LABEL_GROW_ZOOM,
    SIGMA_MIN_LABEL_ZOOM_SCALE,
    SIGMA_MAX_LABEL_ZOOM_SCALE,
  )
  const size = settings.labelSize * scale
  const ty = vy + radius + LABEL_GAP
  const estWidth = Math.max(label.length * size * 0.58, size * 1.6)
  const padX = 5
  const padY = 2
  priorityNodeCenters.push({ x: vx, y: vy })
  placedNodeLabelBoxes.push({
    x1: vx - radius - 4,
    y1: vy - radius - 3,
    x2: vx + radius + 4,
    y2: vy + radius + 3,
  })
  placedNodeLabelBoxes.push({
    tx: vx,
    ty,
    x1: vx - estWidth / 2 - padX,
    y1: ty - padY,
    x2: vx + estWidth / 2 + padX,
    y2: ty + size + padY,
  })
}

function boxCollides(box: LabelBox, tx: number, ty: number): boolean {
  for (let i = 0; i < placedNodeLabelBoxes.length; i += 1) {
    const other = placedNodeLabelBoxes[i]!
    if (
      other.tx !== undefined &&
      other.ty !== undefined &&
      Math.abs(other.tx - tx) < 3 &&
      Math.abs(other.ty - ty) < 3
    ) {
      continue
    }
    if (boxesOverlap(box, other)) {
      return true
    }
  }
  return false
}

function tryReserveNodeLabelBox(
  tx: number,
  ty: number,
  width: number,
  height: number,
  allowOverlap: boolean,
  compact = false,
  align: CanvasTextAlign = 'center',
): boolean {
  const padX = allowOverlap ? 0 : compact ? 1 : 4
  const padY = allowOverlap ? 0 : compact ? 0 : 2
  const x1 =
    align === 'left' ? tx - padX : align === 'right' ? tx - width - padX : tx - width / 2 - padX
  const x2 =
    align === 'left' ? tx + width + padX : align === 'right' ? tx + padX : tx + width / 2 + padX
  const box: LabelBox = {
    tx,
    ty,
    x1,
    y1: ty - padY,
    x2,
    y2: ty + height + padY,
  }
  if (!allowOverlap && boxCollides(box, tx, ty)) {
    return false
  }
  placedNodeLabelBoxes.push(box)
  return true
}

let alwaysShowNodeLabels = false
export function setAlwaysShowNodeLabels(show: boolean): void {
  alwaysShowNodeLabels = show
}

let showEdgeKind = true
export function setShowEdgeKind(show: boolean): void {
  showEdgeKind = show
}

let showEdgeType = true
export function setShowEdgeType(show: boolean): void {
  showEdgeType = show
}

let activeRendererTheme: StudioTheme = 'dark'
export function setRendererTheme(theme: StudioTheme): void {
  activeRendererTheme = theme
}

function pieceWiseLabelScale(zoom: number, growZoom: number, floor: number, cap: number): number {
  if (zoom >= growZoom) return Math.min(zoom / growZoom, cap)
  if (zoom >= 1) return 1
  return Math.max(zoom, floor)
}

const EDGE_LABEL_WIDTH_REF = 100
const edgeLabelWidthPerPx = new Map<string, number>()

function measureEdgeLabelWidth(
  context: CanvasRenderingContext2D,
  label: string,
  weight: string,
  font: string,
  size: number,
): number {
  let perPx = edgeLabelWidthPerPx.get(label)
  if (perPx === undefined) {
    context.font = `${weight} ${EDGE_LABEL_WIDTH_REF}px ${font}`
    perPx = context.measureText(label).width / EDGE_LABEL_WIDTH_REF
    edgeLabelWidthPerPx.set(label, perPx)
  }
  return perPx * size
}

type HoverData = PartialButFor<NodeDisplayData, 'x' | 'y' | 'size' | 'label' | 'color'>
type EdgeData = PartialButFor<EdgeDisplayData, 'label' | 'color' | 'size'>
type EndpointData = PartialButFor<NodeDisplayData, 'x' | 'y' | 'size'>

const LABEL_GAP = 4
const MIN_EDGE_LABEL_FONT_SIZE = 2

export function drawTextOnlyNodeLabel(
  context: CanvasRenderingContext2D,
  data: HoverData,
  settings: Settings,
  color: string,
  alwaysDraw = false,
): void {
  if (!data.label) return

  const palette = getCanvasThemePalette(activeRendererTheme)
  const scale = pieceWiseLabelScale(
    labelZoom,
    SIGMA_LABEL_GROW_ZOOM,
    SIGMA_MIN_LABEL_ZOOM_SCALE,
    SIGMA_MAX_LABEL_ZOOM_SCALE,
  )
  const size = settings.labelSize * scale
  const font = settings.labelFont
  const weight = settings.labelWeight

  const estWidth = measureEdgeLabelWidth(context, data.label, weight, font, size)
  const candidates: Array<{ tx: number; ty: number; align: CanvasTextAlign }> = [
    { tx: data.x, ty: data.y + data.size + LABEL_GAP, align: 'center' },
    { tx: data.x, ty: data.y - data.size - LABEL_GAP - size, align: 'center' },
    { tx: data.x + data.size + LABEL_GAP + 1, ty: data.y - size / 2, align: 'left' },
    { tx: data.x - data.size - LABEL_GAP - 1, ty: data.y - size / 2, align: 'right' },
  ]

  let chosen = candidates[0]!
  let drawSize = size
  if (alwaysDraw) {
    tryReserveNodeLabelBox(chosen.tx, chosen.ty, estWidth, size, true, false, chosen.align)
  } else {
    let placed = false
    for (const cand of candidates) {
      if (tryReserveNodeLabelBox(cand.tx, cand.ty, estWidth, size, false, alwaysShowNodeLabels, cand.align)) {
        chosen = cand
        placed = true
        break
      }
    }
    if (!placed) {
      if (!alwaysShowNodeLabels) return
      // When "Always show all node names" is toggled ON, never silently drop remaining labels
      drawSize = Math.max(8.5, Math.round(size * 0.86 * 10) / 10)
      chosen = candidates[0]!
      tryReserveNodeLabelBox(chosen.tx, chosen.ty, estWidth * 0.86, drawSize, true, true, chosen.align)
    }
  }

  context.font = `${weight} ${drawSize}px ${font}`
  context.textAlign = chosen.align
  context.textBaseline = 'top'

  context.lineJoin = 'round'
  context.lineWidth = 3.2
  context.strokeStyle = palette.haloStroke
  context.strokeText(data.label, chosen.tx, chosen.ty)
  context.fillStyle = color
  context.fillText(data.label, chosen.tx, chosen.ty)

  context.textAlign = 'left'
  context.textBaseline = 'alphabetic'
}

export function drawDefaultNodeLabel(
  context: CanvasRenderingContext2D,
  data: HoverData,
  settings: Settings,
): void {
  if (data.highlighted) return
  if (
    priorityNodeCenters.some(
      (p) => Math.abs(p.x - data.x) < 2 && Math.abs(p.y - data.y) < 2,
    )
  ) {
    return
  }
  const palette = getCanvasThemePalette(activeRendererTheme)
  const color = settings.labelColor.attribute
    ? (data[settings.labelColor.attribute as keyof HoverData] as string) ||
      settings.labelColor.color ||
      palette.defaultLabel
    : settings.labelColor.color
  drawTextOnlyNodeLabel(context, data, settings, color ?? palette.defaultLabel, false)
}

export function drawHighlightNodeHover(
  context: CanvasRenderingContext2D,
  data: HoverData,
  settings: Settings,
): void {
  const palette = getCanvasThemePalette(activeRendererTheme)
  // Snugly hugs the node border whether the node is large or small
  const ringGap = Math.max(0.75, Math.min(1.4, data.size * 0.08))
  const ringRadius = data.size + ringGap
  const ringWidth = Math.max(1.4, Math.min(2.2, data.size * 0.12))

  context.save()
  context.beginPath()
  context.arc(data.x, data.y, ringRadius, 0, Math.PI * 2)
  context.closePath()
  context.lineWidth = ringWidth
  context.strokeStyle = palette.ringColor
  context.stroke()
  context.restore()

  drawTextOnlyNodeLabel(context, data, settings, palette.highlightLabel, true)
}

export function drawEdgeTypeLabel(
  context: CanvasRenderingContext2D,
  edgeData: EdgeData,
  sourceData: EndpointData,
  targetData: EndpointData,
  settings: Settings,
): void {
  const palette = getCanvasThemePalette(activeRendererTheme)
  const edgeType = edgeData.label ?? ''

  const size =
    settings.edgeLabelSize *
    pieceWiseLabelScale(
      labelZoom,
      SIGMA_EDGE_LABEL_GROW_ZOOM,
      SIGMA_MIN_EDGE_LABEL_ZOOM_SCALE,
      SIGMA_MAX_EDGE_LABEL_ZOOM_SCALE,
    )
  const font = settings.edgeLabelFont
  const weight = settings.edgeLabelWeight
  const color = settings.edgeLabelColor.attribute
    ? ((edgeData as Record<string, unknown>)[settings.edgeLabelColor.attribute] as string) ||
      settings.edgeLabelColor.color ||
      palette.edgeLabelFallback
    : settings.edgeLabelColor.color

  const sSize = sourceData.size
  const tSize = targetData.size
  let sx = sourceData.x
  let sy = sourceData.y
  let tx = targetData.x
  let ty = targetData.y
  let dx = tx - sx
  let dy = ty - sy
  let d = Math.sqrt(dx * dx + dy * dy)
  if (d < sSize + tSize || d === 0) return

  sx += (dx * sSize) / d
  sy += (dy * sSize) / d
  tx -= (dx * tSize) / d
  ty -= (dy * tSize) / d
  const cx = (sx + tx) / 2
  const cy = (sy + ty) / 2
  dx = tx - sx
  dy = ty - sy
  d = Math.sqrt(dx * dx + dy * dy)
  if (d === 0) return

  const vw = context.canvas.clientWidth
  const vh = context.canvas.clientHeight
  if (vw > 0 && vh > 0) {
    const margin = size * 12
    if (cx < -margin || cx > vw + margin || cy < -margin || cy > vh + margin) return
  }

  const kindRaw = (targetData as EndpointData & { nodeType?: unknown }).nodeType
  const kind = showEdgeKind && typeof kindRaw === 'string' && kindRaw ? kindRaw : ''
  const typeLabel = showEdgeType ? edgeType : ''
  if (!typeLabel && !kind) return
  const sep = typeLabel && kind ? ' / ' : ''
  const kindColor = (targetData.color as string | undefined) ?? palette.edgeLabelFallback

  const typeWidth = typeLabel ? measureEdgeLabelWidth(context, typeLabel, weight, font, size) : 0
  const sepWidth = sep ? measureEdgeLabelWidth(context, sep, weight, font, size) : 0
  const kindWidth = kind ? measureEdgeLabelWidth(context, kind, weight, font, size) : 0
  const textLength = typeWidth + sepWidth + kindWidth
  const fitScale = textLength > 0 ? Math.min(1, d / textLength) : 1
  const drawSize = Math.max(MIN_EDGE_LABEL_FONT_SIZE, size * fitScale)
  const drawTextScale = size > 0 ? drawSize / size : 1
  const drawTypeWidth = typeWidth * drawTextScale
  const drawSepWidth = sepWidth * drawTextScale
  const drawKindWidth = kindWidth * drawTextScale
  const drawTextLength = textLength * drawTextScale

  if (edgeLabelBudget <= 0) return
  edgeLabelBudget -= 1

  context.font = `${weight} ${drawSize}px ${font}`

  let angle: number
  if (dx > 0) {
    angle = dy > 0 ? Math.acos(dx / d) : Math.asin(dy / d)
  } else {
    angle = dy > 0 ? Math.acos(dx / d) + Math.PI : Math.asin(dx / d) + Math.PI / 2
  }

  context.save()
  context.translate(cx, cy)
  context.rotate(angle)
  context.textAlign = 'left'
  const baseline = (edgeData.size ?? 1) / 2 + drawSize
  const startX = -drawTextLength / 2

  if (typeLabel && !kind) {
    context.fillStyle = color ?? palette.edgeLabelFallback
    context.fillText(typeLabel, startX, baseline)
  } else if (!typeLabel && kind) {
    context.fillStyle = kindColor
    context.fillText(kind, startX, baseline)
  } else if (Math.cos(angle) * dx + Math.sin(angle) * dy >= 0) {
    context.fillStyle = color ?? palette.edgeLabelFallback
    context.fillText(typeLabel, startX, baseline)
    context.fillText(sep, startX + drawTypeWidth, baseline)
    context.fillStyle = kindColor
    context.fillText(kind, startX + drawTypeWidth + drawSepWidth, baseline)
  } else {
    context.fillStyle = kindColor
    context.fillText(kind, startX, baseline)
    context.fillStyle = color ?? palette.edgeLabelFallback
    context.fillText(sep, startX + drawKindWidth, baseline)
    context.fillText(typeLabel, startX + drawKindWidth + drawSepWidth, baseline)
  }
  context.restore()
}

export function drawCurvedEdgeLabelClean(
  context: CanvasRenderingContext2D,
  edgeData: EdgeData,
  sourceData: EndpointData,
  targetData: EndpointData,
  settings: Settings,
): void {
  const label = edgeData.label
  if (!label) return

  const palette = getCanvasThemePalette(activeRendererTheme)
  const font = settings.edgeLabelFont || '"JetBrains Mono", ui-monospace, monospace'
  const weight = settings.edgeLabelWeight || '500'
  const scale = pieceWiseLabelScale(
    labelZoom,
    SIGMA_EDGE_LABEL_GROW_ZOOM,
    SIGMA_MIN_EDGE_LABEL_ZOOM_SCALE,
    SIGMA_MAX_EDGE_LABEL_ZOOM_SCALE,
  )
  const size = Math.max(8, Math.min(10.5, (settings.edgeLabelSize || 8.5) * scale))

  const dx = targetData.x - sourceData.x
  const dy = targetData.y - sourceData.y
  const d = Math.sqrt(dx * dx + dy * dy)
  if (d < (sourceData.size + targetData.size) * 1.5 || d === 0) return

  const curvature =
    typeof (edgeData as Record<string, unknown>).curvature === 'number'
      ? ((edgeData as Record<string, unknown>).curvature as number)
      : 0.25

  // Chord midpoint
  const cx = (sourceData.x + targetData.x) / 2
  const cy = (sourceData.y + targetData.y) / 2

  const curv = curvature || 0.16
  const curvSign = curv >= 0 ? 1 : -1

  // Outward normal vector from the curve (pointing away from chord to the outside)
  const normX = (dy / d) * curvSign
  const normY = (-dx / d) * curvSign

  // Apex on the edge curve
  const apexX = cx + 0.5 * dy * curv
  const apexY = cy - 0.5 * dx * curv

  // Offset label outward slightly from the edge line so it doesn't touch or overlap the curve
  const edgeGap = Math.max(5.5, Math.min(8.5, size * 0.75))
  const labelX = apexX + normX * edgeGap
  const labelY = apexY + normY * edgeGap

  context.font = `${weight} ${size}px ${font}`
  const textWidth = measureEdgeLabelWidth(context, label, weight, font, size)
  if (d < textWidth + sourceData.size + targetData.size + 10) return

  // Tangent at t = 0.5 of quadratic bezier is parallel to chord (dx, dy)
  let angle = Math.atan2(dy, dx)
  // Keep text upright so it is never upside down or reading backwards
  if (angle > Math.PI / 2 || angle < -Math.PI / 2) {
    angle += Math.PI
  }

  // Deduplication / Anti-collision: prevent overlapping edge text
  const labelRadius = textWidth / 2 + 4
  for (const placed of placedEdgeLabelCenters) {
    const dist = Math.hypot(placed.x - labelX, placed.y - labelY)
    if (dist < placed.r + labelRadius) {
      // If there is already a label at this position, skip to avoid colliding text
      return
    }
  }
  placedEdgeLabelCenters.push({ x: labelX, y: labelY, r: labelRadius })

  const color = settings.edgeLabelColor.attribute
    ? ((edgeData as Record<string, unknown>)[settings.edgeLabelColor.attribute] as string) ||
      settings.edgeLabelColor.color ||
      palette.edgeLabelFallback
    : settings.edgeLabelColor.color || palette.edgeLabelFallback

  context.save()
  context.translate(labelX, labelY)
  context.rotate(angle)
  context.textAlign = 'center'
  context.textBaseline = 'middle'

  // Theme-adaptive halo background prevents edge stroke from slicing through text
  context.lineJoin = 'round'
  context.lineWidth = 3.0
  context.strokeStyle = palette.haloStroke
  context.strokeText(label, 0, 0)

  // Clean vibrant label text
  context.fillStyle = color
  context.fillText(label, 0, 0)
  context.restore()
}
