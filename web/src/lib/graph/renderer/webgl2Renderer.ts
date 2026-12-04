/**
 * Single-context 6-pass Instanced WebGL2 Graph Renderer (+ Canvas2D fallback).
 *
 * Pass order eliminates Sigma's slow 2D ghostLayer completely:
 *   1. Cluster territory discs (overview LOD)
 *   2. Dimmed background edges (+ separated parallel edges in Straight mode)
 *   3. Dimmed background nodes (physically UNDER foreground edges!)
 *   4. Foreground straight (`S=1`) or refined curved (`S=12`) edge ribbons (+ optional GPU flow pulse)
 *   5. Optional foreground SDF antialiased arrowheads (OFF by default; `arrowTrim = 0` when OFF)
 *   6. Foreground fwidth() SDF nodes + crisp rims + concentric selection/hover rings
 */
import {
  easeOutQuart,
  MAX_NODE_SCREEN_RADIUS_PX,
  MIN_NODE_SCREEN_RADIUS_PX,
  type GraphCamera,
} from '../camera'
import { getGraphThemeTokens, parseHexToRgb } from '../palette'
import {
  computeChordBundledCurvature,
  resolveEdgeCurvature,
  type EvaluatedVisualBuffers,
} from '../sceneBuilder'
import {
  EdgeStateFlag,
  NodeStateFlag,
  type GraphEngineTheme,
  type GraphLayoutMode,
  type GraphRendererMode,
  type GraphSceneData,
  type GraphVisualState,
} from '../types'
import {
  CLUSTER_STRIDE,
  createGlResources,
  CURVE_SEGMENTS,
  destroyGlResources,
  drawCanvas2dFallback,
  EDGE_STRIDE,
  isJsdomRuntime,
  NODE_STRIDE,
  STRAIGHT_SEGMENTS,
  uploadDynamicBuffer,
  type GlResources,
} from './webgl2Programs'

const MACRO_STRAIGHT_EDGE_THRESHOLD = 4500
const TRANSITION_DURATION_MS = 180

export class WebGL2GraphRenderer {
  readonly mode: GraphRendererMode
  private canvas: HTMLCanvasElement
  private glRes: GlResources | null = null
  private ctx2d: CanvasRenderingContext2D | null = null
  private dpr = 1
  private cssWidth = 800
  private cssHeight = 600

  private clusterData = new Float32Array(0)
  private clusterCount = 0
  private bgNodeData = new Float32Array(0)
  private bgNodeCount = 0
  private fgNodeData = new Float32Array(0)
  private fgNodeCount = 0
  private bgEdgeData = new Float32Array(0)
  private bgEdgeCount = 0
  private bgParallelEdgeData = new Float32Array(0)
  private bgParallelEdgeCount = 0
  private fgEdgeData = new Float32Array(0)
  private fgEdgeCount = 0
  private fgParallelEdgeData = new Float32Array(0)
  private fgParallelEdgeCount = 0

  private spotlightBlend = 0
  private spotlightTarget = 0
  private transitionStartMs = 0
  private transitionFrom = 0
  private reducedMotion = false
  private lastPackedCurved = true
  private lastPackedArrows = false
  private lastPackedLayoutMode: GraphLayoutMode = 'obsidian'
  private lastOverviewAlpha = 0.25
  private usingBundledSplines = false
  private lastScene: GraphSceneData | null = null
  private lastState: GraphVisualState | null = null
  private lastVisual: EvaluatedVisualBuffers | null = null

  private onContextLostBound: (e: Event) => void
  private onContextRestoredBound: () => void

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.onContextLostBound = (e: Event) => {
      e.preventDefault()
      this.glRes = null
    }
    this.onContextRestoredBound = () => {
      this.glRes = createGlResources(this.canvas)
      if (this.glRes && this.lastScene && this.lastState && this.lastVisual) {
        this.glRes.gl.viewport(0, 0, this.canvas.width, this.canvas.height)
        this.syncSceneBuffers(this.lastScene, this.lastState, this.lastVisual, true)
      }
    }

    canvas.addEventListener('webglcontextlost', this.onContextLostBound, false)
    canvas.addEventListener('webglcontextrestored', this.onContextRestoredBound, false)

    this.glRes = createGlResources(canvas)
    if (this.glRes) {
      this.mode = 'webgl2'
    } else if (!isJsdomRuntime()) {
      try {
        this.ctx2d = canvas.getContext('2d')
      } catch {
        this.ctx2d = null
      }
      this.mode = this.ctx2d ? 'canvas2d' : 'headless'
    } else {
      this.mode = 'headless'
    }
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced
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
    if (this.glRes) this.glRes.gl.viewport(0, 0, bw, bh)
  }

  isTransitioning(nowMs: number): boolean {
    if (this.reducedMotion) return false
    return (
      Math.abs(this.spotlightBlend - this.spotlightTarget) > 0.005 &&
      nowMs - this.transitionStartMs < TRANSITION_DURATION_MS + 16
    )
  }

  syncSceneBuffers(
    scene: GraphSceneData,
    state: GraphVisualState,
    visual: EvaluatedVisualBuffers,
    snapTransition = false,
  ): void {
    this.lastScene = scene
    this.lastState = state
    this.lastVisual = visual

    const nextTarget = visual.hasActiveSpotlight ? 1 : 0
    if (snapTransition || this.reducedMotion) {
      this.spotlightBlend = nextTarget
      this.spotlightTarget = nextTarget
    } else if (nextTarget !== this.spotlightTarget) {
      this.transitionFrom = this.spotlightBlend
      this.spotlightTarget = nextTarget
      this.transitionStartMs = performance.now()
    }
    this.packAndUpload(scene, state, visual, this.spotlightBlend)
  }

  private writeEdgeInstance(
    target: Float32Array,
    index: number,
    scene: GraphSceneData,
    visual: EvaluatedVisualBuffers,
    e: number,
    s: number,
    t: number,
    curvature: number,
    r: number,
    g: number,
    b: number,
    alpha: number,
    pulse: number,
    arrowTrim: number,
    halfWidthOverride?: number,
  ): void {
    const o = index * EDGE_STRIDE
    target[o] = scene.posX[s]
    target[o + 1] = scene.posY[s]
    target[o + 2] = scene.posX[t]
    target[o + 3] = scene.posY[t]
    target[o + 4] = curvature
    target[o + 5] = scene.worldRadius[s]
    target[o + 6] = scene.worldRadius[t]
    target[o + 7] = halfWidthOverride ?? visual.edgeHalfWidth[e]
    target[o + 8] = r
    target[o + 9] = g
    target[o + 10] = b
    target[o + 11] = alpha
    target[o + 12] = pulse
    target[o + 13] = arrowTrim
  }

  private packAndUpload(
    scene: GraphSceneData,
    state: GraphVisualState,
    visual: EvaluatedVisualBuffers,
    blend: number,
  ): void {
    const activeLayoutMode: GraphLayoutMode = scene.layoutMode ?? 'obsidian'
    this.lastPackedCurved = state.showCurvedEdges
    this.lastPackedArrows = state.showArrows
    this.lastPackedLayoutMode = activeLayoutMode
    const n = scene.nodeCount
    const eCount = scene.edgeCount

    // Chord mode renders crisp outer directory arc brackets in labelOverlay (skip WebGL cluster discs)
    const cCount = activeLayoutMode === 'chord' ? 0 : scene.clusters.length
    if (this.clusterData.length < cCount * CLUSTER_STRIDE) {
      this.clusterData = new Float32Array(Math.max(16, cCount) * CLUSTER_STRIDE)
    }
    this.clusterCount = cCount
    for (let i = 0; i < cCount; i += 1) {
      const c = scene.clusters[i]
      const rgb = parseHexToRgb(c.colorHex)
      const off = i * CLUSTER_STRIDE
      this.clusterData[off] = c.cx
      this.clusterData[off + 1] = c.cy
      this.clusterData[off + 2] = c.halfW ?? c.radius
      this.clusterData[off + 3] = c.halfH ?? 0
      this.clusterData[off + 4] = rgb.r / 255
      this.clusterData[off + 5] = rgb.g / 255
      this.clusterData[off + 6] = rgb.b / 255
    }

    if (this.bgNodeData.length < n * NODE_STRIDE) this.bgNodeData = new Float32Array(Math.max(64, n) * NODE_STRIDE)
    if (this.fgNodeData.length < n * NODE_STRIDE) this.fgNodeData = new Float32Array(Math.max(64, n) * NODE_STRIDE)

    let bgN = 0
    let fgN = 0
    const selectedIndices: number[] = []
    // In WebGL2 mode, background dimming & fade transitions run 100% on GPU uniforms (0 CPU repacks per animation frame!)
    const useGpuDimUniforms = this.glRes !== null

    for (let i = 0; i < n; i += 1) {
      const f = visual.nodeFlags[i]
      if ((f & NodeStateFlag.HIDDEN) !== 0) continue
      const off3 = i * 3
      if ((f & NodeStateFlag.DIMMED) !== 0) {
        const o = bgN * NODE_STRIDE
        bgN += 1
        this.bgNodeData[o] = scene.posX[i]
        this.bgNodeData[o + 1] = scene.posY[i]
        this.bgNodeData[o + 2] = scene.worldRadius[i]
        if (useGpuDimUniforms) {
          this.bgNodeData[o + 3] = visual.nodeBaseRgb[off3]
          this.bgNodeData[o + 4] = visual.nodeBaseRgb[off3 + 1]
          this.bgNodeData[o + 5] = visual.nodeBaseRgb[off3 + 2]
          this.bgNodeData[o + 6] = 1.0
        } else {
          this.bgNodeData[o + 3] = visual.nodeBaseRgb[off3] * (1 - blend) + visual.nodeDimRgb[off3] * blend
          this.bgNodeData[o + 4] = visual.nodeBaseRgb[off3 + 1] * (1 - blend) + visual.nodeDimRgb[off3 + 1] * blend
          this.bgNodeData[o + 5] = visual.nodeBaseRgb[off3 + 2] * (1 - blend) + visual.nodeDimRgb[off3 + 2] * blend
          this.bgNodeData[o + 6] = 1.0 - blend * 0.14
        }
        this.bgNodeData[o + 7] = 0
        this.bgNodeData[o + 8] = 1.0
      } else if ((f & (NodeStateFlag.SELECTED | NodeStateFlag.HOVERED)) !== 0) {
        selectedIndices.push(i)
      } else {
        const o = fgN * NODE_STRIDE
        fgN += 1
        this.fgNodeData[o] = scene.posX[i]
        this.fgNodeData[o + 1] = scene.posY[i]
        this.fgNodeData[o + 2] = scene.worldRadius[i]
        this.fgNodeData[o + 3] = visual.nodeBaseRgb[off3]
        this.fgNodeData[o + 4] = visual.nodeBaseRgb[off3 + 1]
        this.fgNodeData[o + 5] = visual.nodeBaseRgb[off3 + 2]
        this.fgNodeData[o + 6] = 1.0
        this.fgNodeData[o + 7] = visual.nodeRingStrength[i]
        this.fgNodeData[o + 8] = visual.nodeEmphasis[i]
      }
    }

    for (let k = 0; k < selectedIndices.length; k += 1) {
      const i = selectedIndices[k]
      const off3 = i * 3
      const o = fgN * NODE_STRIDE
      fgN += 1
      this.fgNodeData[o] = scene.posX[i]
      this.fgNodeData[o + 1] = scene.posY[i]
      this.fgNodeData[o + 2] = scene.worldRadius[i]
      this.fgNodeData[o + 3] = visual.nodeBaseRgb[off3]
      this.fgNodeData[o + 4] = visual.nodeBaseRgb[off3 + 1]
      this.fgNodeData[o + 5] = visual.nodeBaseRgb[off3 + 2]
      this.fgNodeData[o + 6] = 1.0
      this.fgNodeData[o + 7] = visual.nodeRingStrength[i]
      this.fgNodeData[o + 8] = visual.nodeEmphasis[i]
    }
    this.bgNodeCount = bgN
    this.fgNodeCount = fgN

    // Mode-calibrated edge translucency & Holten B-spline bundled segment packing:
    // - Cosmograph dark overview: additive luminous nebula ribbons (0.55px halfW, 0.14..0.28 alpha)
    // - Chord / Edge Bundling: Holten β=0.85 cubic B-spline segments (0.26..0.44 overview, 0.92 spotlight)
    // - Layered overview: calm architectural hairline (0.10..0.16 alpha, 0.95 spotlight)
    // - Concentric overview: serene structural rings (0.11..0.17 alpha, 0.95 spotlight)
    // - Other modes: luminous silk filaments (0.10..0.42 dark / 0.46 light, 0.95 spotlight)
    const isCosmographAdditive =
      activeLayoutMode === 'cosmograph' && state.theme === 'dark' && !visual.hasActiveSpotlight
    const isChordBundled = activeLayoutMode === 'chord'
    const bundled = isChordBundled ? scene.bundledEdgeSegments : undefined
    const hasBundledSplines = Boolean(bundled && bundled.length >= 5)
    this.usingBundledSplines = hasBundledSplines

    const maxOverviewAlpha = state.theme === 'light' ? 0.46 : 0.42
    let overviewAlpha: number
    let overviewHalfWidthOverride: number | undefined
    if (isCosmographAdditive) {
      overviewAlpha = Math.max(
        0.14,
        Math.min(0.28, 6.2 / Math.sqrt(Math.max(160, visual.visibleEdgeCount))),
      )
      overviewHalfWidthOverride = 0.55
    } else if (hasBundledSplines) {
      overviewAlpha = Math.max(
        0.26,
        Math.min(0.44, 10.0 / Math.sqrt(Math.max(200, visual.visibleEdgeCount))),
      )
      overviewHalfWidthOverride = 0.56
    } else if (activeLayoutMode === 'layered') {
      overviewAlpha = Math.max(
        0.10,
        Math.min(0.16, 4.2 / Math.sqrt(Math.max(200, visual.visibleEdgeCount))),
      )
      overviewHalfWidthOverride = 0.42
    } else if (activeLayoutMode === 'concentric') {
      overviewAlpha = Math.max(
        0.11,
        Math.min(0.17, 4.4 / Math.sqrt(Math.max(200, visual.visibleEdgeCount))),
      )
    } else {
      overviewAlpha = Math.max(
        0.10,
        Math.min(maxOverviewAlpha, 11.5 / Math.sqrt(Math.max(120, visual.visibleEdgeCount))),
      )
    }

    this.lastOverviewAlpha = overviewAlpha
    const bgEdgeAlpha = useGpuDimUniforms
      ? overviewAlpha
      : Math.max(0.045, overviewAlpha * (1 - blend * 0.78))
    // CRITICAL: When showArrows === false, arrowTrim MUST be strictly 0 so every edge
    // terminates crisply at the exact outer rim of both source & target nodes.
    const arrowTrim = state.showArrows ? 6.2 : 0.0
    const straightMode = !state.showCurvedEdges && !isChordBundled

    let bgE = 0
    let bgParE = 0
    let fgE = 0
    let fgParE = 0

    if (hasBundledSplines && bundled) {
      const segCount = Math.floor(bundled.length / 5)
      if (this.bgEdgeData.length < segCount * EDGE_STRIDE) {
        this.bgEdgeData = new Float32Array(Math.max(64, segCount) * EDGE_STRIDE)
      }
      if (this.fgEdgeData.length < segCount * EDGE_STRIDE) {
        this.fgEdgeData = new Float32Array(Math.max(64, segCount) * EDGE_STRIDE)
      }
      // Differentiate Holten bundle hierarchy in overview:
      // - Cross-directory braids shine prominently (~0.38..0.52 alpha, 0.66px halfW)
      // - Intra-directory cross-file ribbons sit mid-tone (~0.30..0.36 alpha, 0.54px halfW)
      // - Intra-file rim scallops stay soft & delicate (~0.20..0.26 alpha, 0.44px halfW)
      const crossDirAlpha = Math.max(
        0.38,
        Math.min(0.52, 12.2 / Math.sqrt(Math.max(200, visual.visibleEdgeCount))),
      )
      const intraDirAlpha = Math.max(0.28, Math.min(0.36, crossDirAlpha * 0.72))
      const intraFileAlpha = Math.max(0.20, Math.min(0.26, crossDirAlpha * 0.50))
      const chordBgAlpha = Math.max(0.045, overviewAlpha * (1 - blend * 0.84))

      // Precompute lightweight top-level directory key per node for O(1) segment classification
      const topDirKey = new Array<string>(n)
      for (let i = 0; i < n; i += 1) {
        const fp = scene.nodeFilePaths[i]
        if (fp) {
          const clean = fp.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '')
          const slash = clean.indexOf('/')
          topDirKey[i] = slash > 0 ? clean.slice(0, slash) : clean
        } else {
          topDirKey[i] = scene.nodeClusterIds[i] || ''
        }
      }

      for (let seg = 0; seg < segCount; seg += 1) {
        const bOff = seg * 5
        const e = bundled[bOff + 4] | 0
        if (e < 0 || e >= eCount) continue
        const f = visual.edgeFlags[e]
        if ((f & EdgeStateFlag.HIDDEN) !== 0) continue
        const off3 = e * 3
        const x0 = bundled[bOff]
        const y0 = bundled[bOff + 1]
        const x1 = bundled[bOff + 2]
        const y1 = bundled[bOff + 3]

        if ((f & EdgeStateFlag.DIMMED) !== 0) {
          const o = bgE * EDGE_STRIDE
          bgE += 1
          this.bgEdgeData[o] = x0
          this.bgEdgeData[o + 1] = y0
          this.bgEdgeData[o + 2] = x1
          this.bgEdgeData[o + 3] = y1
          this.bgEdgeData[o + 4] = 0
          this.bgEdgeData[o + 5] = 0
          this.bgEdgeData[o + 6] = 0
          this.bgEdgeData[o + 7] = 0.45
          if (useGpuDimUniforms) {
            this.bgEdgeData[o + 8] = visual.edgeBaseRgb[off3]
            this.bgEdgeData[o + 9] = visual.edgeBaseRgb[off3 + 1]
            this.bgEdgeData[o + 10] = visual.edgeBaseRgb[off3 + 2]
            this.bgEdgeData[o + 11] = overviewAlpha
          } else {
            this.bgEdgeData[o + 8] = visual.edgeBaseRgb[off3] * (1 - blend) + visual.edgeDimRgb[off3] * blend
            this.bgEdgeData[o + 9] =
              visual.edgeBaseRgb[off3 + 1] * (1 - blend) + visual.edgeDimRgb[off3 + 1] * blend
            this.bgEdgeData[o + 10] =
              visual.edgeBaseRgb[off3 + 2] * (1 - blend) + visual.edgeDimRgb[off3 + 2] * blend
            this.bgEdgeData[o + 11] = chordBgAlpha
          }
          this.bgEdgeData[o + 12] = 0
          this.bgEdgeData[o + 13] = 0
        } else {
          const sIdx = scene.edgeSource[e]
          const tIdx = scene.edgeTarget[e]
          const sameFile =
            scene.nodeFilePaths[sIdx] !== '' &&
            scene.nodeFilePaths[sIdx] === scene.nodeFilePaths[tIdx]
          const sameDir = sameFile || topDirKey[sIdx] === topDirKey[tIdx]
          const segAlpha = visual.hasActiveSpotlight
            ? 0.92
            : sameFile
              ? intraFileAlpha
              : sameDir
                ? intraDirAlpha
                : crossDirAlpha
          const segHalfW = visual.hasActiveSpotlight
            ? 0.92
            : sameFile
              ? 0.44
              : sameDir
                ? 0.54
                : 0.66

          const o = fgE * EDGE_STRIDE
          fgE += 1
          this.fgEdgeData[o] = x0
          this.fgEdgeData[o + 1] = y0
          this.fgEdgeData[o + 2] = x1
          this.fgEdgeData[o + 3] = y1
          this.fgEdgeData[o + 4] = 0
          this.fgEdgeData[o + 5] = 0
          this.fgEdgeData[o + 6] = 0
          this.fgEdgeData[o + 7] = segHalfW
          this.fgEdgeData[o + 8] = visual.edgeBaseRgb[off3]
          this.fgEdgeData[o + 9] = visual.edgeBaseRgb[off3 + 1]
          this.fgEdgeData[o + 10] = visual.edgeBaseRgb[off3 + 2]
          this.fgEdgeData[o + 11] = segAlpha
          this.fgEdgeData[o + 12] = visual.edgePulse[e]
          this.fgEdgeData[o + 13] = 0
        }
      }
    } else {
      if (this.bgEdgeData.length < eCount * EDGE_STRIDE) {
        this.bgEdgeData = new Float32Array(Math.max(64, eCount) * EDGE_STRIDE)
      }
      if (this.fgEdgeData.length < eCount * EDGE_STRIDE) {
        this.fgEdgeData = new Float32Array(Math.max(64, eCount) * EDGE_STRIDE)
      }

      const ensureParallelCap = (buf: Float32Array, needed: number): Float32Array => {
        if (buf.length >= needed * EDGE_STRIDE) return buf
        const next = new Float32Array(Math.max(64, needed * 2) * EDGE_STRIDE)
        next.set(buf)
        return next
      }

      for (let e = 0; e < eCount; e += 1) {
        const f = visual.edgeFlags[e]
        if ((f & EdgeStateFlag.HIDDEN) !== 0) continue
        const s = scene.edgeSource[e]
        const t = scene.edgeTarget[e]
        const off3 = e * 3
        const isParallel = scene.edgeIsParallel[e] === 1
        const curv = isChordBundled
          ? computeChordBundledCurvature(scene.posX[s], scene.posY[s], scene.posX[t], scene.posY[t], isParallel)
          : resolveEdgeCurvature(isParallel, state.showCurvedEdges)
        const routeToParallel = straightMode && isParallel

        if ((f & EdgeStateFlag.DIMMED) !== 0) {
          const r = useGpuDimUniforms
            ? visual.edgeBaseRgb[off3]
            : visual.edgeBaseRgb[off3] * (1 - blend) + visual.edgeDimRgb[off3] * blend
          const g = useGpuDimUniforms
            ? visual.edgeBaseRgb[off3 + 1]
            : visual.edgeBaseRgb[off3 + 1] * (1 - blend) + visual.edgeDimRgb[off3 + 1] * blend
          const b = useGpuDimUniforms
            ? visual.edgeBaseRgb[off3 + 2]
            : visual.edgeBaseRgb[off3 + 2] * (1 - blend) + visual.edgeDimRgb[off3 + 2] * blend
          if (routeToParallel) {
            this.bgParallelEdgeData = ensureParallelCap(this.bgParallelEdgeData, bgParE + 1)
            this.writeEdgeInstance(
              this.bgParallelEdgeData,
              bgParE,
              scene,
              visual,
              e,
              s,
              t,
              curv,
              r,
              g,
              b,
              bgEdgeAlpha,
              0,
              0,
              overviewHalfWidthOverride,
            )
            bgParE += 1
          } else {
            this.writeEdgeInstance(
              this.bgEdgeData,
              bgE,
              scene,
              visual,
              e,
              s,
              t,
              curv,
              r,
              g,
              b,
              bgEdgeAlpha,
              0,
              0,
              overviewHalfWidthOverride,
            )
            bgE += 1
          }
        } else {
          const r = visual.edgeBaseRgb[off3]
          const g = visual.edgeBaseRgb[off3 + 1]
          const b = visual.edgeBaseRgb[off3 + 2]
          const alpha = visual.hasActiveSpotlight ? 0.95 : overviewAlpha
          const pulse = visual.edgePulse[e]
          const hwOverride = visual.hasActiveSpotlight ? undefined : overviewHalfWidthOverride
          if (routeToParallel) {
            this.fgParallelEdgeData = ensureParallelCap(this.fgParallelEdgeData, fgParE + 1)
            this.writeEdgeInstance(
              this.fgParallelEdgeData,
              fgParE,
              scene,
              visual,
              e,
              s,
              t,
              curv,
              r,
              g,
              b,
              alpha,
              pulse,
              arrowTrim,
              hwOverride,
            )
            fgParE += 1
          } else {
            this.writeEdgeInstance(
              this.fgEdgeData,
              fgE,
              scene,
              visual,
              e,
              s,
              t,
              curv,
              r,
              g,
              b,
              alpha,
              pulse,
              arrowTrim,
              hwOverride,
            )
            fgE += 1
          }
        }
      }
    }
    this.bgEdgeCount = bgE
    this.bgParallelEdgeCount = bgParE
    this.fgEdgeCount = fgE
    this.fgParallelEdgeCount = fgParE

    if (!this.glRes) return
    const { gl } = this.glRes
    uploadDynamicBuffer(gl, this.glRes.clusterBuf, this.clusterData, this.clusterCount * CLUSTER_STRIDE)
    uploadDynamicBuffer(gl, this.glRes.bgEdgeBuf, this.bgEdgeData, this.bgEdgeCount * EDGE_STRIDE)
    uploadDynamicBuffer(
      gl,
      this.glRes.bgParallelEdgeBuf,
      this.bgParallelEdgeData,
      this.bgParallelEdgeCount * EDGE_STRIDE,
    )
    uploadDynamicBuffer(gl, this.glRes.fgEdgeBuf, this.fgEdgeData, this.fgEdgeCount * EDGE_STRIDE)
    uploadDynamicBuffer(
      gl,
      this.glRes.fgParallelEdgeBuf,
      this.fgParallelEdgeData,
      this.fgParallelEdgeCount * EDGE_STRIDE,
    )
    uploadDynamicBuffer(gl, this.glRes.bgNodeBuf, this.bgNodeData, this.bgNodeCount * NODE_STRIDE)
    uploadDynamicBuffer(gl, this.glRes.fgNodeBuf, this.fgNodeData, this.fgNodeCount * NODE_STRIDE)
  }

  /** Clears the canvas cleanly without drawing any geometry (used while layout computes). */
  clear(theme: GraphEngineTheme): void {
    const tokens = getGraphThemeTokens(theme)
    if (this.glRes) {
      const { gl } = this.glRes
      const [bgR, bgG, bgB] = tokens.canvasBgRgb
      gl.clearColor(bgR, bgG, bgB, 1.0)
      gl.clear(gl.COLOR_BUFFER_BIT)
    } else if (this.ctx2d) {
      this.ctx2d.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
      this.ctx2d.fillStyle = tokens.canvasBgHex
      this.ctx2d.fillRect(0, 0, this.cssWidth, this.cssHeight)
    }
  }

  render(camera: GraphCamera, state: GraphVisualState, nowMs: number): void {
    const activeLayoutMode: GraphLayoutMode = this.lastScene?.layoutMode ?? 'obsidian'
    if (
      this.lastScene &&
      this.lastVisual &&
      (state.showCurvedEdges !== this.lastPackedCurved ||
        state.showArrows !== this.lastPackedArrows ||
        activeLayoutMode !== this.lastPackedLayoutMode)
    ) {
      this.lastState = state
      this.packAndUpload(this.lastScene, state, this.lastVisual, this.spotlightBlend)
    } else if (this.isTransitioning(nowMs) && this.lastScene && this.lastState && this.lastVisual) {
      const t = Math.min(1, (nowMs - this.transitionStartMs) / TRANSITION_DURATION_MS)
      this.spotlightBlend =
        this.transitionFrom + (this.spotlightTarget - this.transitionFrom) * easeOutQuart(t)
      // WebGL2 animates spotlight dimming purely on GPU uniforms (0 CPU repacks, 0 bufferSubData)!
      if (!this.glRes) {
        this.packAndUpload(this.lastScene, this.lastState, this.lastVisual, this.spotlightBlend)
      }
    }

    if (this.glRes) {
      this.renderWebGL2(this.glRes, camera, state, nowMs)
    } else if (this.ctx2d) {
      drawCanvas2dFallback(this.ctx2d, this.cssWidth, this.cssHeight, this.dpr, camera, state, {
        bgEdges: this.bgEdgeData,
        bgEdgeCount: this.bgEdgeCount,
        bgParallelEdges: this.bgParallelEdgeData,
        bgParallelEdgeCount: this.bgParallelEdgeCount,
        bgNodes: this.bgNodeData,
        bgNodeCount: this.bgNodeCount,
        fgEdges: this.fgEdgeData,
        fgEdgeCount: this.fgEdgeCount,
        fgParallelEdges: this.fgParallelEdgeData,
        fgParallelEdgeCount: this.fgParallelEdgeCount,
        fgNodes: this.fgNodeData,
        fgNodeCount: this.fgNodeCount,
      })
    }
  }

  private renderWebGL2(
    res: GlResources,
    camera: GraphCamera,
    state: GraphVisualState,
    nowMs: number,
  ): void {
    const { gl } = res
    const tokens = getGraphThemeTokens(state.theme)
    const [bgR, bgG, bgB] = tokens.canvasBgRgb
    gl.clearColor(bgR, bgG, bgB, 1.0)
    gl.clear(gl.COLOR_BUFFER_BIT)

    const nodeScale = Math.max(0.5, Math.min(2.0, state.nodeSizeScale || 1.0))
    const maxNodeR = MAX_NODE_SCREEN_RADIUS_PX * Math.min(1.5, Math.max(0.6, nodeScale))
    const timeSec = (nowMs * 0.001) % 3600

    const activeLayoutMode: GraphLayoutMode = this.lastScene?.layoutMode ?? 'obsidian'
    const isGalaxyMode = activeLayoutMode === 'galaxy'
    const isLayeredMode = activeLayoutMode === 'layered'
    const hullFadeZoomCap = isLayeredMode ? 1.35 : isGalaxyMode ? 1.25 : 0.48
    const showHullsPass =
      this.clusterCount > 0 &&
      camera.zoom < hullFadeZoomCap &&
      (isLayeredMode || state.showClusterHulls)

    if (showHullsPass) {
      const fade = isLayeredMode
        ? Math.max(0, Math.min(1, (1.35 - camera.zoom) / 0.35))
        : isGalaxyMode
          ? Math.max(0, Math.min(1, (1.25 - camera.zoom) / 0.35))
          : Math.max(0, Math.min(1, (0.48 - camera.zoom) / 0.22))
      const fillAlpha = isLayeredMode
        ? state.theme === 'dark'
          ? 0.055
          : 0.045
        : isGalaxyMode
          ? state.theme === 'dark'
            ? 0.13
            : 0.09
          : tokens.clusterFillAlpha
      const borderAlpha = isLayeredMode
        ? state.theme === 'dark'
          ? 0.25
          : 0.20
        : isGalaxyMode
          ? state.theme === 'dark'
            ? 0.48
            : 0.36
          : tokens.clusterBorderAlpha
      gl.useProgram(res.clusterProg)
      gl.uniform2f(res.clusterU.camCenter, camera.x, camera.y)
      gl.uniform1f(res.clusterU.zoom, camera.zoom)
      gl.uniform2f(res.clusterU.viewport, this.cssWidth, this.cssHeight)
      gl.uniform1f(res.clusterU.fade!, fade)
      gl.uniform1f(res.clusterU.fillAlpha!, fillAlpha)
      gl.uniform1f(res.clusterU.borderAlpha!, borderAlpha)
      gl.bindVertexArray(res.clusterVao)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.clusterCount)
    }

    const bindEdges = (
      useCurve: number,
      arrowTrimScale: number,
      dimBlend: number,
      alphaScale: number,
    ) => {
      gl.useProgram(res.edgeProg)
      gl.uniform2f(res.edgeU.camCenter, camera.x, camera.y)
      gl.uniform1f(res.edgeU.zoom, camera.zoom)
      gl.uniform2f(res.edgeU.viewport, this.cssWidth, this.cssHeight)
      gl.uniform1f(res.edgeU.nodeScale!, nodeScale)
      gl.uniform1f(res.edgeU.minNodeR!, MIN_NODE_SCREEN_RADIUS_PX)
      gl.uniform1f(res.edgeU.maxNodeR!, maxNodeR)
      gl.uniform1f(res.edgeU.curveStrength!, useCurve)
      gl.uniform1f(res.edgeU.arrowTrimScale!, arrowTrimScale)
      gl.uniform1f(res.edgeU.time!, timeSec)
      gl.uniform1f(res.edgeU.dimBlend!, dimBlend)
      gl.uniform3f(res.edgeU.dimTargetRgb!, bgR, bgG, bgB)
      gl.uniform1f(res.edgeU.alphaScale!, alphaScale)
    }

    const bindNodes = (dimBlend: number, alphaScale: number) => {
      gl.useProgram(res.nodeProg)
      gl.uniform2f(res.nodeU.camCenter, camera.x, camera.y)
      gl.uniform1f(res.nodeU.zoom, camera.zoom)
      gl.uniform2f(res.nodeU.viewport, this.cssWidth, this.cssHeight)
      gl.uniform1f(res.nodeU.nodeScale!, nodeScale)
      gl.uniform1f(res.nodeU.minNodeR!, MIN_NODE_SCREEN_RADIUS_PX)
      gl.uniform1f(res.nodeU.maxNodeR!, maxNodeR)
      gl.uniform4fv(res.nodeU.ringInner!, tokens.selectionRingInner)
      gl.uniform4fv(res.nodeU.ringOuter!, tokens.selectionRingOuter)
      gl.uniform4fv(res.nodeU.hoverRing!, tokens.hoverRingInner)
      gl.uniform1f(res.nodeU.rimDarken!, tokens.nodeRimDarken)
      gl.uniform1f(res.nodeU.dimBlend!, dimBlend)
      gl.uniform3f(res.nodeU.dimTargetRgb!, bgR, bgG, bgB)
      gl.uniform1f(res.nodeU.alphaScale!, alphaScale)
    }

    const hasSpotlight = Boolean(this.lastVisual?.hasActiveSpotlight)
    const isChordBundled = activeLayoutMode === 'chord'
    const isCosmographDark = activeLayoutMode === 'cosmograph' && state.theme === 'dark'
    const useCosmographAdditiveEdges = isCosmographDark && !hasSpotlight
    const bgEdgeDimBlend = this.spotlightBlend * tokens.dimEdgeMixWeight
    const bgEdgeFadeMul = this.usingBundledSplines ? 0.84 : 0.78
    const bgEdgeAlphaScale = Math.max(
      0.045 / Math.max(0.045, this.lastOverviewAlpha),
      1 - this.spotlightBlend * bgEdgeFadeMul,
    )
    const bgNodeDimBlend = this.spotlightBlend * tokens.dimMixWeight
    const bgNodeAlphaScale = 1 - this.spotlightBlend * 0.14

    const restoreStandardBlend = () => {
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    }

    if (this.bgEdgeCount > 0) {
      const curvedBg =
        !this.usingBundledSplines &&
        ((isChordBundled && this.bgEdgeCount <= 16_000) ||
          (state.showCurvedEdges && this.bgEdgeCount <= MACRO_STRAIGHT_EDGE_THRESHOLD))
      bindEdges(curvedBg ? 1.0 : 0.0, 0.0, bgEdgeDimBlend, bgEdgeAlphaScale)
      gl.bindVertexArray(curvedBg ? res.bgEdgeCurvedVao : res.bgEdgeStraightVao)
      gl.drawArraysInstanced(
        gl.TRIANGLE_STRIP,
        0,
        ((curvedBg ? CURVE_SEGMENTS : STRAIGHT_SEGMENTS) + 1) * 2,
        this.bgEdgeCount,
      )
    }

    if (this.bgParallelEdgeCount > 0) {
      bindEdges(1.0, 0.0, bgEdgeDimBlend, bgEdgeAlphaScale)
      gl.bindVertexArray(res.bgParallelEdgeCurvedVao)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (CURVE_SEGMENTS + 1) * 2, this.bgParallelEdgeCount)
    }

    if (this.bgNodeCount > 0) {
      bindNodes(bgNodeDimBlend, bgNodeAlphaScale)
      gl.bindVertexArray(res.bgNodeVao)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.bgNodeCount)
    }

    const totalFgEdges = this.fgEdgeCount + this.fgParallelEdgeCount
    if (totalFgEdges > 0) {
      const drawArrows =
        !this.usingBundledSplines &&
        state.showArrows &&
        (hasSpotlight || (camera.zoom >= 0.38 && totalFgEdges <= 1200))
      const trimScale = drawArrows ? 1.0 : 0.0

      const curvedFg =
        !this.usingBundledSplines &&
        ((isChordBundled && this.fgEdgeCount <= 16_000) ||
          (state.showCurvedEdges &&
            (this.fgEdgeCount <= MACRO_STRAIGHT_EDGE_THRESHOLD || camera.zoom >= 0.35)))

      if (useCosmographAdditiveEdges) {
        // Signature cosmos.gl additive filament glow for dark-mode cosmic silk corridors
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE)
      }

      if (this.fgEdgeCount > 0) {
        bindEdges(curvedFg ? 1.0 : 0.0, trimScale, 0.0, 1.0)
        gl.bindVertexArray(curvedFg ? res.fgEdgeCurvedVao : res.fgEdgeStraightVao)
        gl.drawArraysInstanced(
          gl.TRIANGLE_STRIP,
          0,
          ((curvedFg ? CURVE_SEGMENTS : STRAIGHT_SEGMENTS) + 1) * 2,
          this.fgEdgeCount,
        )
      }

      if (this.fgParallelEdgeCount > 0) {
        bindEdges(1.0, trimScale, 0.0, 1.0)
        gl.bindVertexArray(res.fgParallelEdgeCurvedVao)
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (CURVE_SEGMENTS + 1) * 2, this.fgParallelEdgeCount)
      }

      if (useCosmographAdditiveEdges) {
        restoreStandardBlend()
      }

      if (drawArrows) {
        gl.useProgram(res.arrowProg)
        gl.uniform2f(res.arrowU.camCenter, camera.x, camera.y)
        gl.uniform1f(res.arrowU.zoom, camera.zoom)
        gl.uniform2f(res.arrowU.viewport, this.cssWidth, this.cssHeight)
        gl.uniform1f(res.arrowU.nodeScale!, nodeScale)
        gl.uniform1f(res.arrowU.minNodeR!, MIN_NODE_SCREEN_RADIUS_PX)
        gl.uniform1f(res.arrowU.maxNodeR!, maxNodeR)

        if (this.fgEdgeCount > 0) {
          gl.uniform1f(res.arrowU.curveStrength!, curvedFg ? 1.0 : 0.0)
          gl.bindVertexArray(res.fgArrowVao)
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.fgEdgeCount)
        }
        if (this.fgParallelEdgeCount > 0) {
          gl.uniform1f(res.arrowU.curveStrength!, 1.0)
          gl.bindVertexArray(res.fgParallelArrowVao)
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.fgParallelEdgeCount)
        }
      }
    }

    // Signature Cosmograph Additive Analytical Gaussian Star-Halo Glow Pass right before SDF cores
    if (isCosmographDark && this.fgNodeCount > 0) {
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE)
      gl.useProgram(res.nodeGlowProg)
      gl.uniform2f(res.nodeGlowU.camCenter, camera.x, camera.y)
      gl.uniform1f(res.nodeGlowU.zoom, camera.zoom)
      gl.uniform2f(res.nodeGlowU.viewport, this.cssWidth, this.cssHeight)
      gl.uniform1f(res.nodeGlowU.nodeScale!, nodeScale)
      gl.uniform1f(res.nodeGlowU.minNodeR!, MIN_NODE_SCREEN_RADIUS_PX)
      gl.uniform1f(res.nodeGlowU.maxNodeR!, maxNodeR)
      gl.bindVertexArray(res.fgNodeGlowVao)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.fgNodeCount)
      restoreStandardBlend()
    }

    if (this.fgNodeCount > 0) {
      bindNodes(0.0, 1.0)
      gl.bindVertexArray(res.fgNodeVao)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.fgNodeCount)
    }

    gl.bindVertexArray(null)
  }

  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onContextLostBound, false)
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestoredBound, false)
    if (this.glRes) {
      destroyGlResources(this.glRes)
      this.glRes = null
    }
    this.ctx2d = null
  }
}
