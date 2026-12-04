/**
 * HiDPI Spatial-Culled Canvas2D Label & Badge Overlay.
 *
 * Uses `ViewportOccupancyGrid` (`occupancyGrid.ts`) for O(1) collision-free node names,
 * macro cluster pills, unconditional Flow step badges, and upright dual-color Bezier
 * edge labels (`EdgeType / NodeKind`) with independent `Edge labels` and `Node kind` toggles.
 */
import { computeScreenRadius, type GraphCamera } from '../camera'
import { getEdgeKindColor, getGraphThemeTokens, getNodeKindColor } from '../palette'
import {
  computeChordBundledCurvature,
  resolveEdgeCurvature,
  type EvaluatedVisualBuffers,
} from '../sceneBuilder'
import type { UniformSpatialGrid } from '../spatialGrid'
import {
  EdgeStateFlag,
  NodeStateFlag,
  type GraphSceneData,
  type GraphVisualState,
} from '../types'
import {
  buildDualEdgeLabelSpec,
  ViewportOccupancyGrid,
  type DualEdgeLabelSpec,
  type ScreenBox,
} from './occupancyGrid'

export { buildDualEdgeLabelSpec, type DualEdgeLabelSpec }

const WIDTH_REF_PX = 100
const MAX_NORMAL_NODE_LABELS = 180
const MAX_ALWAYS_NODE_LABELS = 420
const MAX_EDGE_LABELS_PER_FRAME = 64

export interface LabelOverlayMetrics {
  visibleLabels: number
  visibleEdgeLabels: number
  collidingLabels: number
}

function isJsdomEnv(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')
}

interface LabelCandidateSlot {
  tx: number
  ty: number
  align: CanvasTextAlign
  box: ScreenBox
}

export class HiDpiLabelOverlay {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D | null = null
  private dpr = 1
  private cssWidth = 800
  private cssHeight = 600
  private readonly occupancy = new ViewportOccupancyGrid()
  private readonly visibleScratch: number[] = []
  private readonly textWidthPerPx = new Map<string, number>()

  constructor(canvas: HTMLCanvasElement, ctxOverride?: CanvasRenderingContext2D | null) {
    this.canvas = canvas
    if (ctxOverride !== undefined) {
      this.ctx = ctxOverride
    } else if (!isJsdomEnv()) {
      try {
        this.ctx = canvas.getContext('2d')
      } catch {
        this.ctx = null
      }
    }
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.cssWidth = Math.max(1, cssWidth)
    this.cssHeight = Math.max(1, cssHeight)
    this.dpr = Math.min(2.5, Math.max(1, dpr))
    const bw = Math.round(this.cssWidth * this.dpr)
    const bh = Math.round(this.cssHeight * this.dpr)
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw
      this.canvas.height = bh
    }
    this.occupancy.resize(this.cssWidth, this.cssHeight)
  }

  private measureWidth(
    ctx: CanvasRenderingContext2D,
    text: string,
    weight: string,
    fontFamily: string,
    fontSize: number,
  ): number {
    const key = `${weight}|${fontFamily}|${text}`
    let perPx = this.textWidthPerPx.get(key)
    if (perPx === undefined) {
      const prevFont = ctx.font
      ctx.font = `${weight} ${WIDTH_REF_PX}px ${fontFamily}`
      const measured = ctx.measureText(text).width
      ctx.font = prevFont
      perPx = Number.isFinite(measured) && measured > 0 ? measured / WIDTH_REF_PX : text.length * 0.58
      if (this.textWidthPerPx.size > 4096) this.textWidthPerPx.clear()
      this.textWidthPerPx.set(key, perPx)
    }
    return perPx * fontSize
  }

  clear(): void {
    if (!this.ctx) return
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    this.ctx.clearRect(0, 0, this.cssWidth, this.cssHeight)
  }

  render(
    scene: GraphSceneData,
    state: GraphVisualState,
    visual: EvaluatedVisualBuffers,
    camera: GraphCamera,
    spatialGrid: UniformSpatialGrid,
  ): LabelOverlayMetrics {
    const ctx = this.ctx
    if (!ctx || scene.nodeCount === 0) {
      this.clear()
      return { visibleLabels: 0, visibleEdgeLabels: 0, collidingLabels: 0 }
    }

    const tokens = getGraphThemeTokens(state.theme)
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight)
    this.occupancy.reset()

    const bounds = camera.getVisibleWorldBounds(64)
    spatialGrid.queryRect(
      bounds.minX,
      bounds.minY,
      bounds.maxX,
      bounds.maxY,
      this.visibleScratch,
      visual.nodeFlags,
    )

    const visIndices = this.visibleScratch
    const spotlightActive = visual.hasActiveSpotlight
    const isMacroOverview =
      camera.zoom < 0.22 && !spotlightActive && !state.alwaysShowNodeLabels && scene.nodeCount > 120

    const scoredNodes: Array<{ idx: number; priority: number; sx: number; sy: number; rPx: number }> =
      []
    const flowBadgeNodes: Array<{ step: number; sx: number; sy: number; rPx: number }> = []

    for (let i = 0; i < visIndices.length; i += 1) {
      const idx = visIndices[i]
      const f = visual.nodeFlags[idx]
      if ((f & NodeStateFlag.HIDDEN) !== 0) continue

      const isDim = (f & NodeStateFlag.DIMMED) !== 0
      const pos = camera.worldToScreen(scene.posX[idx], scene.posY[idx])
      const rPx =
        computeScreenRadius(scene.worldRadius[idx], camera.zoom, state.nodeSizeScale) *
        visual.nodeEmphasis[idx]

      if (!isDim && rPx >= 3.2) {
        this.occupancy.reserveDisc(pos.x, pos.y, rPx, idx)
      }

      const flowStep = state.flowStepByNodeId?.get(scene.nodeIds[idx])
      if (flowStep !== undefined && rPx >= 2.8) {
        flowBadgeNodes.push({ step: flowStep, sx: pos.x, sy: pos.y, rPx })
      }

      if (isDim && !state.alwaysShowNodeLabels) continue

      let priority = scene.nodeDegrees[idx]
      if ((f & NodeStateFlag.SELECTED) !== 0) priority += 100_000
      else if ((f & NodeStateFlag.HOVERED) !== 0) priority += 90_000
      else if ((f & NodeStateFlag.FLOW) !== 0) priority += 80_000
      else if ((f & NodeStateFlag.IMPACT) !== 0) {
        priority += 76_000 - (state.impactDepthByNodeId?.get(scene.nodeIds[idx]) ?? 3) * 1000
      } else if ((f & NodeStateFlag.EXPLORER) !== 0) priority += 65_000
      else if (spotlightActive && !isDim) priority += 50_000
      else if (['class', 'interface', 'file', 'route'].includes(scene.nodeKinds[idx])) priority += 500

      if (isDim) priority -= 50_000
      scoredNodes.push({ idx, priority, sx: pos.x, sy: pos.y, rPx })
    }

    scoredNodes.sort((a, b) => b.priority - a.priority || a.idx - b.idx)

    // Draw numbered Flow step badges unconditionally so active execution paths always read clearly
    if (flowBadgeNodes.length > 0) {
      this.renderFlowBadges(ctx, flowBadgeNodes, state.theme, tokens.fontMono)
    }

    let visibleLabels = 0
    const layoutMode = scene.layoutMode ?? 'obsidian'

    // 1. Chord / Holten Edge Bundling: sleek outer perimeter directory arcs & radial labels
    if (layoutMode === 'chord' && scene.clusters.length > 0) {
      visibleLabels += this.renderChordRadialArcLabels(ctx, scene, state, camera, spotlightActive)
    }

    // 2. Galaxy & Macro Overview Cluster Pills (sorted descending by memberCount + zoom LOD + +10px pad)
    const isGalaxyMode = layoutMode === 'galaxy'
    const isLayeredMode = layoutMode === 'layered'
    const showGalaxyPills =
      isGalaxyMode && state.showClusterHulls && !spotlightActive && camera.zoom < 1.25
    const showGenericMacroPills =
      !isGalaxyMode &&
      !isLayeredMode &&
      layoutMode !== 'chord' &&
      isMacroOverview &&
      state.showClusterHulls

    if ((showGalaxyPills || showGenericMacroPills) && scene.clusters.length > 0) {
      // Sort clusters descending by memberCount so dominant communities always win occupancy slots
      const sortedClusters = [...scene.clusters].sort(
        (a, b) => b.count - a.count || a.label.localeCompare(b.label) || a.id.localeCompare(b.id),
      )

      let minClusterCount: number
      let maxPills: number
      let pillPad: number
      let pillAlpha = 1.0

      if (showGalaxyPills) {
        if (camera.zoom < 0.55) {
          minClusterCount = 6
          maxPills = 16
          pillPad = 10
        } else if (camera.zoom < 0.90) {
          minClusterCount = 4
          maxPills = 28
          pillPad = 8
        } else {
          minClusterCount = 2
          maxPills = 48
          pillPad = 6
          pillAlpha = Math.max(0.15, Math.min(1, (1.25 - camera.zoom) / 0.25))
        }
        // Small-graph safeguard: if no cluster meets minClusterCount, relax floor gently
        const topCount = sortedClusters[0]?.count ?? 0
        if (topCount < minClusterCount && topCount >= 2) {
          minClusterCount = Math.max(2, Math.floor(topCount * 0.6))
        }
      } else {
        minClusterCount = 4
        maxPills = 20
        pillPad = 8
      }

      const minScreenR = showGalaxyPills ? 11 : 22
      let drawnPills = 0

      ctx.save()
      ctx.globalAlpha = pillAlpha
      ctx.font = `600 11px ${tokens.fontSans}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'

      for (let c = 0; c < sortedClusters.length && drawnPills < maxPills; c += 1) {
        const cl = sortedClusters[c]
        if (cl.count < minClusterCount) continue
        const p = camera.worldToScreen(cl.cx, cl.cy)
        const rPx = cl.radius * camera.zoom
        if (rPx < minScreenR) continue

        const text = `${cl.label} · ${cl.count}`
        const w = this.measureWidth(ctx, text, '600', tokens.fontSans, 11) + 14
        const h = 20
        // In Galaxy mode, perch community pill cleanly above the glowing star-system halo rim
        const py = showGalaxyPills ? p.y - rPx - 12 : p.y
        const box: ScreenBox = {
          x1: p.x - w * 0.5,
          y1: py - h * 0.5,
          x2: p.x + w * 0.5,
          y2: py + h * 0.5,
        }
        const paddedBox: ScreenBox = {
          x1: box.x1 - pillPad,
          y1: box.y1 - pillPad,
          x2: box.x2 + pillPad,
          y2: box.y2 + pillPad,
        }
        if (!this.occupancy.tryReserveBox(paddedBox, false, -1, true)) continue

        ctx.fillStyle = tokens.edgePillBgRgba
        ctx.strokeStyle = showGalaxyPills ? cl.colorHex : tokens.edgePillBorderRgba
        ctx.lineWidth = showGalaxyPills ? 1.15 : 1
        this.drawRoundedRect(ctx, box.x1, box.y1, w, h, 6)
        ctx.fill()
        ctx.stroke()
        ctx.font = `600 11px ${tokens.fontSans}`
        ctx.fillStyle = showGalaxyPills ? tokens.nodeLabelHex : tokens.clusterLabelHex
        ctx.fillText(text, p.x, py + 0.5)
        drawnPills += 1
        visibleLabels += 1
      }
      ctx.restore()
    } else if (isLayeredMode && !spotlightActive && camera.zoom < 1.25 && scene.clusters.length > 0) {
      // Subtle non-colliding architectural module captions perched above tier-module frames
      const sortedBlocks = [...scene.clusters]
        .filter((cl) => (cl.halfW ?? 0) > 0 && (cl.halfH ?? 0) > 0 && cl.count >= 3)
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))

      ctx.save()
      ctx.globalAlpha = state.theme === 'dark' ? 0.72 : 0.78
      ctx.font = `600 9.5px ${tokens.fontMono}`
      ctx.textAlign = 'left'
      ctx.textBaseline = 'bottom'
      let drawnHeaders = 0
      for (let c = 0; c < sortedBlocks.length && drawnHeaders < 28; c += 1) {
        const cl = sortedBlocks[c]
        const hwPx = (cl.halfW ?? 0) * camera.zoom
        const hhPx = (cl.halfH ?? 0) * camera.zoom
        if (hwPx < 24 || hhPx < 14) continue
        const p = camera.worldToScreen(cl.cx, cl.cy)
        const text = cl.label
        const tw = this.measureWidth(ctx, text, '600', tokens.fontMono, 9.5)
        if (tw > hwPx * 2.15) continue
        const tx = p.x - hwPx + 6
        const ty = p.y - hhPx - 3
        const box: ScreenBox = {
          x1: tx - 4,
          y1: ty - 12,
          x2: tx + tw + 4,
          y2: ty + 2,
        }
        if (!this.occupancy.tryReserveBox(box, false, -1, false)) continue
        ctx.font = `600 9.5px ${tokens.fontMono}`
        ctx.fillStyle = cl.colorHex
        ctx.fillText(text, tx, ty)
        drawnHeaders += 1
        visibleLabels += 1
      }
      ctx.restore()
    }

    // 3. Mode-calibrated Node Labels (Obsidian zoom-fade, Gephi/Nebula hub landmarks, serene Galaxy/Chord)
    const isOverviewNoSpotlight = !spotlightActive && !state.alwaysShowNodeLabels
    const isPhysicsLandmarkOverview =
      isOverviewNoSpotlight &&
      (layoutMode === 'organic' || layoutMode === 'obsidian' || layoutMode === 'cosmograph') &&
      camera.zoom < 0.60
    const suppressChordOverviewNodes =
      layoutMode === 'chord' && isOverviewNoSpotlight && camera.zoom < 0.72

    const nodeBudget = state.alwaysShowNodeLabels
      ? MAX_ALWAYS_NODE_LABELS
      : suppressChordOverviewNodes
        ? visibleLabels
        : isGalaxyMode && isOverviewNoSpotlight && camera.zoom < 0.55
          ? visibleLabels + 12
          : isPhysicsLandmarkOverview
            ? visibleLabels + (layoutMode === 'obsidian' ? 28 : 22)
            : isMacroOverview
              ? visibleLabels + 32
              : MAX_NORMAL_NODE_LABELS

    // Smooth Obsidian zoom-based label opacity fade (0.45 at overview -> 1.0 zoomed in; 1.0 on hover/spotlight)
    const obsidianFadeAlpha =
      layoutMode === 'obsidian' && isOverviewNoSpotlight
        ? Math.max(0.45, Math.min(1.0, 0.45 + ((camera.zoom - 0.28) / 0.52) * 0.55))
        : 1.0

    const minOverviewRadiusPx = isPhysicsLandmarkOverview ? 3.2 : 4.5
    const baseNodeFontPx = Math.max(10.5, Math.min(13, 10.5 + Math.log2(Math.max(1, camera.zoom * 1.4)) * 1.05))

    for (let i = 0; i < scoredNodes.length && visibleLabels < nodeBudget; i += 1) {
      const item = scoredNodes[i]
      const f = visual.nodeFlags[item.idx]
      const isSelected = (f & NodeStateFlag.SELECTED) !== 0
      const isHovered = (f & NodeStateFlag.HOVERED) !== 0
      const isPriority =
        isSelected ||
        isHovered ||
        (f & (NodeStateFlag.FLOW | NodeStateFlag.IMPACT | NodeStateFlag.EXPLORER)) !== 0 ||
        (spotlightActive && (f & NodeStateFlag.DIMMED) === 0)

      if (!isPriority && !state.alwaysShowNodeLabels && item.rPx < minOverviewRadiusPx) continue
      const label = scene.nodeLabels[item.idx]
      if (!label) continue

      const fontSize = isSelected ? baseNodeFontPx + 1.2 : baseNodeFontPx
      const weight = isSelected || isHovered ? '600' : '500'
      const textW = this.measureWidth(ctx, label, weight, tokens.fontSans, fontSize)
      const gap = Math.max(4, Math.min(7, item.rPx * 0.25)) + (isSelected ? 4 : 0)

      const slots = this.buildCandidateSlots(
        item.sx,
        item.sy,
        item.rPx,
        gap,
        textW,
        fontSize,
        isPriority || camera.zoom >= 0.65 || isPhysicsLandmarkOverview,
        isPhysicsLandmarkOverview && !isPriority ? 6 : 3.5,
      )

      let chosen: LabelCandidateSlot | null = null
      // Pass 1: Strict zero-overlap against both placed labels AND all other node discs
      for (const slot of slots) {
        if (this.occupancy.tryReserveBox(slot.box, false, item.idx, false)) {
          chosen = slot
          break
        }
      }
      // Pass 2: For selected/hovered node, allow crossing a neighbor disc if still free of text boxes
      if (!chosen && (isSelected || isHovered)) {
        for (const slot of slots) {
          if (this.occupancy.tryReserveBox(slot.box, false, item.idx, true)) {
            chosen = slot
            break
          }
        }
      }
      // Pass 3: Selected node always guarantees its primary label if viewport permits
      if (!chosen && isSelected && slots.length > 0) {
        this.occupancy.tryReserveBox(slots[0].box, true, item.idx, true)
        chosen = slots[0]
      }
      if (!chosen) continue

      const labelAlpha = isPriority ? 1.0 : obsidianFadeAlpha
      if (labelAlpha < 0.999) ctx.globalAlpha = labelAlpha
      ctx.font = `${weight} ${fontSize}px ${tokens.fontSans}`
      ctx.textAlign = chosen.align
      ctx.textBaseline = 'top'
      ctx.lineJoin = 'round'
      ctx.lineWidth = 3.2
      ctx.strokeStyle = tokens.labelHaloRgba
      ctx.strokeText(label, chosen.tx, chosen.ty)
      ctx.fillStyle = isSelected
        ? tokens.selectedLabelHex
        : (f & NodeStateFlag.DIMMED) !== 0
          ? tokens.mutedLabelHex
          : tokens.nodeLabelHex
      ctx.fillText(label, chosen.tx, chosen.ty)
      if (labelAlpha < 0.999) ctx.globalAlpha = 1.0
      visibleLabels += 1
    }

    const visibleEdgeLabels = this.renderDualEdgeLabels(
      ctx,
      scene,
      state,
      visual,
      camera,
      visIndices,
      spotlightActive,
    )

    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    return {
      visibleLabels,
      visibleEdgeLabels,
      collidingLabels: this.occupancy.countBoxCollisions(),
    }
  }

  private renderChordRadialArcLabels(
    ctx: CanvasRenderingContext2D,
    scene: GraphSceneData,
    state: GraphVisualState,
    camera: GraphCamera,
    spotlightActive: boolean,
  ): number {
    const tokens = getGraphThemeTokens(state.theme)
    const center = camera.worldToScreen(0, 0)
    const fontSize = 11
    let drawn = 0

    // Sort by member count descending so major directories get guaranteed radial perimeter labels
    const sectors = scene.clusters
      .filter(
        (cl) =>
          cl.startAngle !== undefined &&
          cl.endAngle !== undefined &&
          cl.outerRadius !== undefined &&
          cl.count > 0,
      )
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))

    if (sectors.length === 0) return 0

    ctx.save()
    // 1. Draw crisp color-coded outer arc brackets hugging each directory sector
    for (let i = 0; i < sectors.length; i += 1) {
      const cl = sectors[i]
      const arcR = cl.outerRadius! * camera.zoom + 8
      if (arcR < 28) continue
      const sA = cl.startAngle!
      const eA = cl.endAngle!
      if (eA - sA < 0.004) continue
      ctx.beginPath()
      ctx.strokeStyle = cl.colorHex
      ctx.globalAlpha = spotlightActive ? 0.28 : 0.72
      ctx.lineWidth = 2.4
      ctx.arc(center.x, center.y, arcR, sA, eA)
      ctx.stroke()
    }

    // 2. Draw clean upright radial directory labels along the outer perimeter (strict safe HUD margins)
    const safeTop = 58
    const safeBottom = this.cssHeight - 44
    const safeLeft = 12
    const safeRight = this.cssWidth - 12

    ctx.globalAlpha = spotlightActive ? 0.55 : 0.96
    ctx.textBaseline = 'middle'
    for (let i = 0; i < sectors.length && drawn < 42; i += 1) {
      const cl = sectors[i]
      const arcR = cl.outerRadius! * camera.zoom + 8
      if (arcR < 36) continue
      const midAngle = (cl.startAngle! + cl.endAngle!) * 0.5
      const cosA = Math.cos(midAngle)
      const sinA = Math.sin(midAngle)
      const labelR = arcR + 9
      const lx = center.x + cosA * labelR
      const ly = center.y + sinA * labelR

      const baseLabel = cl.label.length > 16 ? `${cl.label.slice(0, 15).trimEnd()}…` : cl.label
      const text = `${baseLabel} · ${cl.count}`
      const textW = this.measureWidth(ctx, text, '600', tokens.fontSans, fontSize)
      const onLeft = cosA < 0
      const rot = onLeft ? midAngle + Math.PI : midAngle

      // Enforce strict safe margins so top/bottom radial labels NEVER clip behind the floating toolbar
      const endX = lx + cosA * textW
      const endY = ly + sinA * textW
      const minX = Math.min(lx, endX) - 6
      const maxX = Math.max(lx, endX) + 6
      const minY = Math.min(ly, endY) - 8
      const maxY = Math.max(ly, endY) + 8
      if (minY < safeTop || maxY > safeBottom || minX < safeLeft || maxX > safeRight) {
        continue
      }

      // Center of the radially extending text span for exact occupancy collision reservation
      const boxCx = lx + cosA * (textW * 0.5)
      const boxCy = ly + sinA * (textW * 0.5)
      if (!this.occupancy.tryReserveRotatedSpan(boxCx, boxCy, textW + 8, fontSize + 5, rot)) {
        continue
      }

      ctx.save()
      ctx.translate(lx, ly)
      ctx.rotate(rot)
      ctx.font = `600 ${fontSize}px ${tokens.fontSans}`
      ctx.textAlign = onLeft ? 'right' : 'left'
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      ctx.lineWidth = 3.0
      ctx.strokeStyle = tokens.labelHaloRgba
      ctx.strokeText(text, 0, 0)
      ctx.fillStyle = tokens.nodeLabelHex
      ctx.fillText(text, 0, 0)
      ctx.restore()
      drawn += 1
    }

    ctx.restore()
    return drawn
  }

  private buildCandidateSlots(
    sx: number,
    sy: number,
    rPx: number,
    gap: number,
    textW: number,
    fontSize: number,
    allowAllFour: boolean,
    padX = 3.5,
  ): LabelCandidateSlot[] {
    const padY = padX > 4 ? 3.0 : 1.5
    const makeSlot = (tx: number, ty: number, align: CanvasTextAlign): LabelCandidateSlot => {
      const x1 =
        align === 'left'
          ? tx - padX
          : align === 'right'
            ? tx - textW - padX
            : tx - textW * 0.5 - padX
      const x2 =
        align === 'left'
          ? tx + textW + padX
          : align === 'right'
            ? tx + padX
            : tx + textW * 0.5 + padX
      return {
        tx,
        ty,
        align,
        box: { x1, y1: ty - padY, x2, y2: ty + fontSize + padY },
      }
    }

    const slots: LabelCandidateSlot[] = [makeSlot(sx, sy + rPx + gap, 'center')]
    if (allowAllFour) {
      slots.push(
        makeSlot(sx, sy - rPx - gap - fontSize, 'center'),
        makeSlot(sx + rPx + gap + 2, sy - fontSize * 0.5, 'left'),
        makeSlot(sx - rPx - gap - 2, sy - fontSize * 0.5, 'right'),
      )
    }
    return slots
  }

  private renderFlowBadges(
    ctx: CanvasRenderingContext2D,
    nodes: readonly { step: number; sx: number; sy: number; rPx: number }[],
    theme: GraphVisualState['theme'],
    fontMono: string,
  ): void {
    const bgHex = theme === 'dark' ? '#0C0F15' : '#FFFFFF'
    const strokeHex = theme === 'dark' ? '#38BDF8' : '#0284C7'
    for (let i = 0; i < nodes.length; i += 1) {
      const item = nodes[i]
      const badgeR = item.rPx >= 8 ? 8 : 7
      const offset = Math.max(item.rPx * 0.72, badgeR + 1.5)
      const bx = item.sx + offset
      const by = item.sy - offset
      if (bx < -12 || bx > this.cssWidth + 12 || by < -12 || by > this.cssHeight + 12) continue

      ctx.fillStyle = bgHex
      ctx.strokeStyle = strokeHex
      ctx.lineWidth = 1.6
      ctx.beginPath()
      ctx.arc(bx, by, badgeR, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()

      ctx.font = `700 ${badgeR >= 8 ? 9.5 : 8.5}px ${fontMono}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = strokeHex
      ctx.fillText(String(item.step), bx, by + 0.5)
    }
  }

  private renderDualEdgeLabels(
    ctx: CanvasRenderingContext2D,
    scene: GraphSceneData,
    state: GraphVisualState,
    visual: EvaluatedVisualBuffers,
    camera: GraphCamera,
    visIndices: readonly number[],
    spotlightActive: boolean,
  ): number {
    if (!state.showEdgeLabels && !state.showNodeKindOnEdges) return 0
    // Keep unfocused overview serene; show overview edge pills once zoomed close (>= 0.95)
    if (!spotlightActive && camera.zoom < 0.95 && scene.edgeCount > 40) return 0

    const tokens = getGraphThemeTokens(state.theme)
    const candidates: Array<{ idx: number; priority: number }> = []
    const seen = new Set<number>()

    if (spotlightActive) {
      // O(deg) fast path over pre-indexed foreground spotlight edges (avoids scanning 60k+ edges)
      const fgCount = visual.fgEdgeCount
      const fgIdx = visual.fgEdgeIndices
      for (let i = 0; i < fgCount; i += 1) {
        const e = fgIdx[i]
        const ef = visual.edgeFlags[e]
        if ((ef & EdgeStateFlag.HIDDEN) !== 0 || (ef & EdgeStateFlag.DIMMED) !== 0) continue
        let pri = scene.edgePriority[e]
        if ((ef & (EdgeStateFlag.SELECTED | EdgeStateFlag.FLOW)) !== 0) pri += 100
        else if ((ef & EdgeStateFlag.IMPACT) !== 0) pri += 80
        candidates.push({ idx: e, priority: pri })
      }
    } else {
      for (let i = 0; i < visIndices.length && candidates.length < 400; i += 1) {
        const u = visIndices[i]
        for (let k = scene.adjOffset[u]; k < scene.adjOffset[u + 1]; k += 1) {
          const e = scene.adjEdge[k]
          if (seen.has(e)) continue
          seen.add(e)
          const ef = visual.edgeFlags[e]
          if ((ef & EdgeStateFlag.HIDDEN) !== 0 || (ef & EdgeStateFlag.DIMMED) !== 0) continue
          candidates.push({ idx: e, priority: scene.edgePriority[e] })
        }
      }
    }

    candidates.sort((a, b) => b.priority - a.priority || a.idx - b.idx)
    const fontSize = Math.max(8.5, Math.min(11, 8.8 + Math.log2(Math.max(1, camera.zoom * 1.6)) * 0.75))
    let drawn = 0

    for (let i = 0; i < candidates.length && drawn < MAX_EDGE_LABELS_PER_FRAME; i += 1) {
      const e = candidates[i].idx
      const s = scene.edgeSource[e]
      const t = scene.edgeTarget[e]
      const p0 = camera.worldToScreen(scene.posX[s], scene.posY[s])
      const p2 = camera.worldToScreen(scene.posX[t], scene.posY[t])
      const dx = p2.x - p0.x
      const dy = p2.y - p0.y
      const len = Math.hypot(dx, dy)
      const rSrc = computeScreenRadius(scene.worldRadius[s], camera.zoom, state.nodeSizeScale)
      const rDst = computeScreenRadius(scene.worldRadius[t], camera.zoom, state.nodeSizeScale)
      const visibleSpan = len - rSrc - rDst
      if (visibleSpan < 44) continue

      const curv =
        scene.layoutMode === 'chord'
          ? computeChordBundledCurvature(
              scene.posX[s],
              scene.posY[s],
              scene.posX[t],
              scene.posY[t],
              scene.edgeIsParallel[e] === 1,
            )
          : resolveEdgeCurvature(scene.edgeIsParallel[e] === 1, state.showCurvedEdges)
      const apexX = (p0.x + p2.x) * 0.5 - 0.5 * dy * curv
      const apexY = (p0.y + p2.y) * 0.5 + 0.5 * dx * curv
      if (apexX < -40 || apexX > this.cssWidth + 40 || apexY < -20 || apexY > this.cssHeight + 20) continue

      const spec = buildDualEdgeLabelSpec({
        edgeKindLabel: scene.edgeKindLabels[e],
        targetKindLabel: scene.nodeKindLabels[t],
        edgeColor: getEdgeKindColor(scene.edgeKinds[e], state.theme),
        targetColor: getNodeKindColor(scene.nodeKinds[t], state.theme),
        dx,
        dy,
        showEdgeLabels: state.showEdgeLabels,
        showNodeKindOnEdges: state.showNodeKindOnEdges,
      })
      if (!spec) continue

      const wLeft = this.measureWidth(ctx, spec.leftText, '600', tokens.fontMono, fontSize)
      const wSep = spec.separator ? this.measureWidth(ctx, spec.separator, '500', tokens.fontMono, fontSize) : 0
      const wRight = spec.rightText ? this.measureWidth(ctx, spec.rightText, '600', tokens.fontMono, fontSize) : 0
      const totalW = wLeft + wSep + wRight
      if (totalW + 14 > visibleSpan * 1.05) continue

      const curvSign = curv >= 0 ? 1 : -1
      const offsetPx = visual.edgeHalfWidth[e] + fontSize * (Math.abs(curv) < 1e-4 ? 0.6 : 0.64)
      const spanW = totalW + 4
      const spanH = fontSize + 2
      let labelX = apexX + (-dy / len) * curvSign * offsetPx
      let labelY = apexY + (dx / len) * curvSign * offsetPx
      let reserved = this.occupancy.tryReserveRotatedSpan(labelX, labelY, spanW, spanH, spec.angleRad)
      if (!reserved && Math.abs(curv) < 1e-4) {
        // For straight single edges, fall back cleanly to the opposite tangent side before skipping
        labelX = apexX - (-dy / len) * curvSign * offsetPx
        labelY = apexY - (dx / len) * curvSign * offsetPx
        reserved = this.occupancy.tryReserveRotatedSpan(labelX, labelY, spanW, spanH, spec.angleRad)
      }
      if (!reserved) continue

      // Frameless dual-color edge & node-kind typography with crisp canvas-matched halo (zero pill box)
      ctx.save()
      ctx.translate(labelX, labelY)
      ctx.rotate(spec.angleRad)
      ctx.font = `600 ${fontSize}px ${tokens.fontMono}`
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      ctx.lineWidth = 3.2
      ctx.strokeStyle = tokens.labelHaloRgba

      const startX = -totalW * 0.5
      ctx.strokeText(spec.leftText, startX, 0.5)
      ctx.fillStyle = spec.leftColor
      ctx.fillText(spec.leftText, startX, 0.5)
      if (spec.separator) {
        ctx.strokeText(spec.separator, startX + wLeft, 0.5)
        ctx.fillStyle = tokens.edgeSepHex
        ctx.fillText(spec.separator, startX + wLeft, 0.5)
      }
      if (spec.rightText) {
        ctx.strokeText(spec.rightText, startX + wLeft + wSep, 0.5)
        ctx.fillStyle = spec.rightColor
        ctx.fillText(spec.rightText, startX + wLeft + wSep, 0.5)
      }
      ctx.restore()
      drawn += 1
    }

    return drawn
  }

  private drawRoundedRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    const rad = Math.min(r, w * 0.5, h * 0.5)
    ctx.beginPath()
    ctx.moveTo(x + rad, y)
    ctx.lineTo(x + w - rad, y)
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad)
    ctx.lineTo(x + w, y + h - rad)
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h)
    ctx.lineTo(x + rad, y + h)
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad)
    ctx.lineTo(x, y + rad)
    ctx.quadraticCurveTo(x, y, x + rad, y)
    ctx.closePath()
  }
}
