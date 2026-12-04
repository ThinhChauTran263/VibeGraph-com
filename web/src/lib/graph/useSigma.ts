/**
 * Sigma.js v3 WebGL2 graph lifecycle & interaction composable.
 *
 * Ported from legacy-v1-java/vibegraph-web/src/composables/useSigma.ts:
 * - Non-FA2 pinned layout via `layoutClient` (d3-collide or ngraph-hybrid, 300 ticks, 0% idle CPU)
 * - Curved WebGL2 edges via `@sigma/edge-curve`
 * - Text-only halo node/hover labels (zero opaque white hover box)
 * - Physically layered ghost background canvas (`beforeLayer: 'edges'`)
 * - Clean jsdom/headless guard when WebGLRenderingContext is unavailable
 */
import { onUnmounted, shallowRef, type Ref } from 'vue'
import type Sigma from 'sigma'
import type Graph from 'graphology'
import type { Settings } from 'sigma/settings'
import type { StudioTheme } from '@/types/vibegraph'
import {
  getCanvasThemePalette,
  SIGMA_BASE_EDGE_LABEL_SIZE,
  SIGMA_BASE_NODE_LABEL_SIZE,
  SIGMA_LABEL_DENSITY,
  SIGMA_LABEL_GRID_CELL_SIZE,
  SIGMA_LABEL_RENDERED_SIZE_THRESHOLD,
  SIGMA_MAX_CAMERA_RATIO,
  SIGMA_MAX_EDGE_LABELS_PER_FRAME,
  SIGMA_MIN_CAMERA_RATIO,
  SIGMA_MIN_EDGE_THICKNESS,
  SIGMA_MIN_SCREEN_SIZE,
  ZOOM_FIT_DURATION_MS,
} from './constants'
import { layoutValToScreenSize } from './graphAdapter'
import { createLayoutEngine, type LayoutEngineHandle } from './layoutClient'
import type { WorkerLayoutMacro } from './layoutWorker'
import {
  drawCurvedEdgeLabelClean,
  drawDefaultNodeLabel,
  drawHighlightNodeHover,
  reservePriorityNodeLabelBox,
  resetEdgeLabelBudget,
  resetNodeLabelBoxes,
  setAlwaysShowNodeLabels,
  setLabelZoom,
  setRendererTheme,
  setShowEdgeKind,
  setShowEdgeType,
} from './sigmaRenderers'
import { attachGhostLayer, type GhostLayerHandle } from './ghostLayer'
import type { FocusPartition } from './focusMode'

export interface SafeViewportInsets {
  top: number
  bottom: number
  left: number
  right: number
}

export interface UseSigmaOptions {
  container: Ref<HTMLDivElement | null>
  onNodeClick?: (nodeId: string) => void
  onNodeDoubleClick?: (nodeId: string) => void
  onStageClick?: () => void
  onNodeHover?: (nodeId: string) => void
  onNodeLeave?: () => void
  onCameraRatioChange?: (ratio: number) => void
  onLayoutSettled?: () => void
  getPriorityNodeIds?: () => string[]
  getSafeInsets?: () => SafeViewportInsets
}

const zoomToSizeRatio = (ratio: number): number => {
  const safeRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  return Math.max(0.001, safeRatio)
}

export function hasWebGLSupport(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  if (typeof WebGLRenderingContext === 'undefined') return false
  try {
    const probe = document.createElement('canvas')
    return Boolean(
      probe.getContext('webgl2') ||
        probe.getContext('webgl') ||
        probe.getContext('experimental-webgl'),
    )
  } catch {
    return false
  }
}

export function useSigma(options: UseSigmaOptions) {
  const {
    container,
    onNodeClick,
    onNodeDoubleClick,
    onStageClick,
    onNodeHover,
    onNodeLeave,
    onCameraRatioChange,
    onLayoutSettled,
    getPriorityNodeIds,
    getSafeInsets,
  } = options

  const sigmaInstance = shallowRef<Sigma | null>(null)
  const graphInstance = shallowRef<Graph | null>(null)
  const layout = shallowRef<LayoutEngineHandle | null>(null)
  const ghostLayer = shallowRef<GhostLayerHandle | null>(null)
  const panCleanup = shallowRef<null | (() => void)>(null)
  const stageGuardCleanup = shallowRef<null | (() => void)>(null)
  const contextGuardCleanup = shallowRef<null | (() => void)>(null)
  const resizeObserver = shallowRef<ResizeObserver | null>(null)
  const resizeRaf = shallowRef<number | null>(null)
  const draggedNode = shallowRef<string | null>(null)
  const dragMoved = shallowRef(false)
  const webglAvailable = shallowRef<boolean>(hasWebGLSupport())
  const layoutRunning = shallowRef<boolean>(false)

  let lastEdgeLabelsVisible: boolean | null = null
  let currentMacro: WorkerLayoutMacro = 'd3-collide'
  let currentTheme: StudioTheme = 'dark'
  let currentNodeSizeScale = 1.0
  let currentAlwaysShowLabels = false
  let currentTextFadeThreshold = 0.78
  let lastLabelGridSig = ''
  let activeSkipCacheWrite = false
  let stageDragged = false
  let initSequence = 0

  const positionCache = new Map<string, { x: number; y: number }>()

  function resetLayout(): void {
    positionCache.clear()
  }

  function applyCachedLayout(graph: Graph): boolean {
    if (graph.order === 0) return true
    let allCached = true
    graph.forEachNode((id) => {
      const cached = positionCache.get(id)
      if (cached) {
        graph.setNodeAttribute(id, 'x', cached.x)
        graph.setNodeAttribute(id, 'y', cached.y)
      } else {
        allCached = false
      }
    })
    return allCached
  }

  function cacheLayoutPositions(graph: Graph): void {
    graph.forEachNode((id) => {
      positionCache.set(id, {
        x: graph.getNodeAttribute(id, 'x') as number,
        y: graph.getNodeAttribute(id, 'y') as number,
      })
    })
  }

  async function init(
    graph: Graph,
    initOpts: {
      macro?: WorkerLayoutMacro
      theme?: StudioTheme
      useCache?: boolean
      skipCacheWrite?: boolean
      preserveCamera?: boolean
      nodeSizeScale?: number
    } = {},
  ): Promise<void> {
    const seq = ++initSequence
    const prevCameraState =
      initOpts.preserveCamera && sigmaInstance.value
        ? sigmaInstance.value.getCamera().getState()
        : null
    currentMacro = initOpts.macro ?? currentMacro
    currentTheme = initOpts.theme ?? currentTheme
    activeSkipCacheWrite = Boolean(initOpts.skipCacheWrite)
    if (typeof initOpts.nodeSizeScale === 'number') {
      currentNodeSizeScale = initOpts.nodeSizeScale
    }
    setRendererTheme(currentTheme)

    dispose()
    if (!container.value) return

    graphInstance.value = graph
    const allCached = initOpts.useCache !== false ? applyCachedLayout(graph) : false

    const canWebgl = hasWebGLSupport()
    webglAvailable.value = canWebgl

    if (!canWebgl) {
      // Headless / jsdom fallback: run deterministic layout without crashing WebGL
      if (!allCached) startLayout(graph, currentMacro, activeSkipCacheWrite)
      else onLayoutSettled?.()
      return
    }

    const [{ default: SigmaCtor }, renderingMod, edgeCurveMod] = await Promise.all([
      import('sigma'),
      import('sigma/rendering'),
      import('@sigma/edge-curve'),
    ])

    if (seq !== initSequence || !container.value) return

    const palette = getCanvasThemePalette(currentTheme)
    const CurvedArrowProgram = edgeCurveMod.createEdgeCurveProgram({
      arrowHead: {
        extremity: 'target',
        lengthToThicknessRatio: 2.8,
        widenessToThicknessRatio: 2.2,
      },
      curvatureAttribute: 'curvature',
      defaultCurvature: edgeCurveMod.DEFAULT_EDGE_CURVATURE,
      drawLabel: drawCurvedEdgeLabelClean,
    })

    const CurveProgram = edgeCurveMod.createEdgeCurveProgram({
      curvatureAttribute: 'curvature',
      defaultCurvature: edgeCurveMod.DEFAULT_EDGE_CURVATURE,
      drawLabel: drawCurvedEdgeLabelClean,
    })

    const sigma = new SigmaCtor(graph, container.value, {
      allowInvalidContainer: true,
      renderEdgeLabels: false,
      defaultEdgeType: 'curvedArrow',
      zIndex: true,
      minEdgeThickness: SIGMA_MIN_EDGE_THICKNESS,
      hideEdgesOnMove: false,
      hideLabelsOnMove: false,
      labelRenderedSizeThreshold: SIGMA_LABEL_RENDERED_SIZE_THRESHOLD,
      labelDensity: SIGMA_LABEL_DENSITY,
      labelGridCellSize: SIGMA_LABEL_GRID_CELL_SIZE,
      itemSizesReference: 'positions',
      zoomToSizeRatioFunction: zoomToSizeRatio,
      maxCameraRatio: SIGMA_MAX_CAMERA_RATIO,
      minCameraRatio: SIGMA_MIN_CAMERA_RATIO,
      defaultEdgeColor: palette.defaultEdge,
      labelColor: { color: palette.defaultLabel },
      labelFont: '"IBM Plex Sans", system-ui, sans-serif',
      labelSize: SIGMA_BASE_NODE_LABEL_SIZE,
      labelWeight: '500',
      edgeLabelColor: { attribute: 'labelColor', color: palette.edgeLabelFallback },
      edgeLabelFont: '"JetBrains Mono", ui-monospace, monospace',
      edgeLabelSize: SIGMA_BASE_EDGE_LABEL_SIZE,
      defaultDrawNodeLabel: drawDefaultNodeLabel,
      defaultDrawNodeHover: drawHighlightNodeHover,
      defaultDrawEdgeLabel: drawCurvedEdgeLabelClean,
      edgeProgramClasses: {
        curvedArrow: CurvedArrowProgram,
        curve: CurveProgram,
        arrow: renderingMod.EdgeArrowProgram,
        line: renderingMod.EdgeLineProgram,
      },
    })

    sigmaInstance.value = sigma
    lastEdgeLabelsVisible = false
    lastLabelGridSig = ''
    stageDragged = false

    sigma.on('beforeRender', () => {
      resetEdgeLabelBudget(SIGMA_MAX_EDGE_LABELS_PER_FRAME)
      resetNodeLabelBoxes()
      const priorityIds = getPriorityNodeIds?.() ?? []
      if (priorityIds.length > 0 && graphInstance.value === graph) {
        const camRatio = sigma.getCamera().getState().ratio
        const settings = sigma.getSettings()
        for (const nid of priorityIds) {
          if (!graph.hasNode(nid)) continue
          if (graph.getNodeAttribute(nid, 'filterHidden') === true) continue
          const gx = graph.getNodeAttribute(nid, 'x') as number
          const gy = graph.getNodeAttribute(nid, 'y') as number
          const gSize = (graph.getNodeAttribute(nid, 'size') as number) || 12
          const label = (graph.getNodeAttribute(nid, 'label') as string) || ''
          if (!Number.isFinite(gx) || !Number.isFinite(gy) || !label) continue
          const vp = sigma.graphToViewport({ x: gx, y: gy })
          const radius = sigma.scaleSize(gSize, camRatio)
          reservePriorityNodeLabelBox(vp.x, vp.y, radius, label, settings)
        }
      }
    })

    try {
      ghostLayer.value = attachGhostLayer(sigma, graph, currentTheme)
    } catch {
      ghostLayer.value = null
    }

    if (onNodeClick) {
      sigma.on('clickNode', ({ node }) => {
        if (dragMoved.value) {
          dragMoved.value = false
          return
        }
        onNodeClick(node)
      })
    }

    if (onStageClick) {
      sigma.on('clickStage', () => {
        if (stageDragged) {
          stageDragged = false
          return
        }
        onStageClick()
      })
    }

    if (onNodeDoubleClick) {
      sigma.on('doubleClickNode', ({ node, event }) => {
        event.preventSigmaDefault()
        onNodeDoubleClick(node)
      })
    }

    registerDragHandlers(sigma, graph)
    panCleanup.value = registerCanvasPanning(sigma, container.value)
    stageGuardCleanup.value = registerStageDragGuard(container.value)
    contextGuardCleanup.value = attachWebGLContextGuards(sigma)
    attachResizeObserver(sigma)

    const camera = sigma.getCamera()
    if (prevCameraState) camera.setState(prevCameraState)
    let lastRatio = camera.getState().ratio
    setLabelZoom(1 / lastRatio)
    syncSigmaLabelGrid(sigma, lastRatio)
    onCameraRatioChange?.(lastRatio)
    camera.on('updated', () => {
      const ratio = camera.getState().ratio
      if (ratio === lastRatio) return
      lastRatio = ratio
      setLabelZoom(1 / ratio)
      syncSigmaLabelGrid(sigma, ratio)
      onCameraRatioChange?.(ratio)
    })

    if (!allCached) {
      startLayout(graph, currentMacro, activeSkipCacheWrite)
    } else {
      layoutRunning.value = false
      sigma.refresh()
      onLayoutSettled?.()
    }
  }

  function registerStageDragGuard(el: HTMLDivElement): () => void {
    let downX: number | null = null
    let downY: number | null = null
    let clearTimer: number | null = null

    const onDown = (e: PointerEvent) => {
      downX = e.clientX
      downY = e.clientY
      stageDragged = false
      if (clearTimer !== null) {
        window.clearTimeout(clearTimer)
        clearTimer = null
      }
    }
    const onMove = (e: PointerEvent) => {
      if (downX === null || downY === null) return
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) {
        stageDragged = true
      }
    }
    const onUp = () => {
      downX = null
      downY = null
      if (stageDragged) {
        clearTimer = window.setTimeout(() => {
          stageDragged = false
          clearTimer = null
        }, 60)
      }
    }

    el.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    return () => {
      if (clearTimer !== null) window.clearTimeout(clearTimer)
      el.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
    }
  }

  function setTheme(theme: StudioTheme): void {
    currentTheme = theme
    setRendererTheme(theme)
    ghostLayer.value?.setTheme(theme)
    const sigma = sigmaInstance.value
    if (!sigma) return
    const palette = getCanvasThemePalette(theme)
    sigma.setSettings({
      defaultEdgeColor: palette.defaultEdge,
      labelColor: { color: palette.defaultLabel },
      edgeLabelColor: { attribute: 'labelColor', color: palette.edgeLabelFallback },
    })
    sigma.refresh({ skipIndexation: true })
  }

  function attachWebGLContextGuards(sigma: Sigma): () => void {
    const canvases = Object.values(sigma.getCanvases())
    const onLost = (e: Event) => {
      e.preventDefault()
    }
    const onRestored = () => {
      if (sigmaInstance.value === sigma) {
        sigma.resize(true)
        sigma.refresh()
      }
    }
    for (const c of canvases) {
      c.addEventListener('webglcontextlost', onLost, false)
      c.addEventListener('webglcontextrestored', onRestored, false)
    }
    return () => {
      for (const c of canvases) {
        c.removeEventListener('webglcontextlost', onLost, false)
        c.removeEventListener('webglcontextrestored', onRestored, false)
      }
    }
  }

  function attachResizeObserver(sigma: Sigma): void {
    const el = container.value
    if (!el || typeof ResizeObserver === 'undefined') return

    let lastW = el.clientWidth
    let lastH = el.clientHeight

    const observer = new ResizeObserver(() => {
      const w = el.clientWidth
      const h = el.clientHeight
      if (w === 0 || h === 0) {
        lastW = 0
        lastH = 0
        return
      }
      if (w === lastW && h === lastH) return
      lastW = w
      lastH = h
      if (resizeRaf.value !== null) cancelAnimationFrame(resizeRaf.value)
      resizeRaf.value = requestAnimationFrame(() => {
        resizeRaf.value = null
        if (sigmaInstance.value === sigma && el.clientWidth > 0 && el.clientHeight > 0) {
          sigma.resize(true)
          sigma.refresh()
        }
      })
    })

    observer.observe(el)
    resizeObserver.value = observer
  }

  function registerDragHandlers(sigma: Sigma, graph: Graph): void {
    sigma.on('downNode', ({ node }) => {
      draggedNode.value = node
      dragMoved.value = false
      stopLayout()
      sigma.setSetting('enableCameraPanning', false)
      if (container.value) container.value.style.cursor = 'grabbing'
    })

    sigma.on('enterNode', ({ node }) => {
      if (!draggedNode.value && container.value) container.value.style.cursor = 'grab'
      if (!draggedNode.value) onNodeHover?.(node)
    })

    sigma.on('leaveNode', () => {
      if (!draggedNode.value && container.value) container.value.style.cursor = ''
      if (!draggedNode.value) onNodeLeave?.()
    })

    const mouseCaptor = sigma.getMouseCaptor()
    mouseCaptor.on('mousemovebody', (event) => {
      const node = draggedNode.value
      if (!node) return

      dragMoved.value = true
      const pos = sigma.viewportToGraph(event)
      graph.setNodeAttribute(node, 'x', pos.x)
      graph.setNodeAttribute(node, 'y', pos.y)

      event.preventSigmaDefault()
      event.original.preventDefault()
      event.original.stopPropagation()
    })

    const releaseDrag = () => {
      if (!draggedNode.value) return
      draggedNode.value = null
      sigma.setSetting('enableCameraPanning', true)
      if (container.value) container.value.style.cursor = ''
      cacheLayoutPositions(graph)
    }

    mouseCaptor.on('mouseup', releaseDrag)
  }

  function registerCanvasPanning(sigma: Sigma, el: HTMLDivElement): () => void {
    let panning = false
    let lastX = 0
    let lastY = 0

    const localPos = (event: MouseEvent) => {
      const rect = el.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }

    const onContextMenu = (event: MouseEvent) => event.preventDefault()

    const onDown = (event: MouseEvent) => {
      if (event.button !== 1 && event.button !== 2) return
      panning = true
      const point = localPos(event)
      lastX = point.x
      lastY = point.y
      el.style.cursor = 'grabbing'
      event.preventDefault()
    }

    const onMove = (event: MouseEvent) => {
      if (!panning) return
      const point = localPos(event)
      const last = sigma.viewportToFramedGraph({ x: lastX, y: lastY })
      const curr = sigma.viewportToFramedGraph({ x: point.x, y: point.y })
      const camera = sigma.getCamera()
      const state = camera.getState()
      camera.setState({ x: state.x + (last.x - curr.x), y: state.y + (last.y - curr.y) })
      lastX = point.x
      lastY = point.y
    }

    const onUp = () => {
      if (!panning) return
      panning = false
      el.style.cursor = ''
    }

    el.addEventListener('contextmenu', onContextMenu)
    el.addEventListener('mousedown', onDown)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)

    return () => {
      el.removeEventListener('contextmenu', onContextMenu)
      el.removeEventListener('mousedown', onDown)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }

  function startLayout(
    graph: Graph,
    macro: WorkerLayoutMacro = currentMacro,
    skipCacheWrite = false,
  ): void {
    stopLayout()
    currentMacro = macro
    if (graph.order === 0) {
      layoutRunning.value = false
      onLayoutSettled?.()
      return
    }

    layoutRunning.value = true
    const engine = createLayoutEngine(graph, {
      macro,
      onDone: (positions, vals) => {
        if (graphInstance.value !== graph) return
        positions.forEach((p, i) => {
          if (!graph.hasNode(p.id)) return
          const val = vals[i] ?? 8
          const baseSize = layoutValToScreenSize(val)
          graph.mergeNodeAttributes(p.id, {
            x: p.x,
            y: p.y,
            layoutVal: val,
            baseSize,
            size: baseSize * currentNodeSizeScale,
          })
        })
        if (!skipCacheWrite) {
          cacheLayoutPositions(graph)
        }
        layoutRunning.value = false
        sigmaInstance.value?.refresh()
        onLayoutSettled?.()
      },
    })
    engine.start()
    layout.value = engine
  }

  function stopLayout(): void {
    layoutRunning.value = false
    if (layout.value) {
      layout.value.kill()
      layout.value = null
    }
    if (graphInstance.value && !activeSkipCacheWrite) {
      cacheLayoutPositions(graphInstance.value)
    }
  }

  function dispose(): void {
    stopLayout()
    if (resizeObserver.value) {
      resizeObserver.value.disconnect()
      resizeObserver.value = null
    }
    if (resizeRaf.value !== null) {
      cancelAnimationFrame(resizeRaf.value)
      resizeRaf.value = null
    }
    if (panCleanup.value) {
      panCleanup.value()
      panCleanup.value = null
    }
    if (stageGuardCleanup.value) {
      stageGuardCleanup.value()
      stageGuardCleanup.value = null
    }
    if (contextGuardCleanup.value) {
      contextGuardCleanup.value()
      contextGuardCleanup.value = null
    }
    if (ghostLayer.value) {
      ghostLayer.value.destroy()
      ghostLayer.value = null
    }
    if (sigmaInstance.value) {
      sigmaInstance.value.kill()
      sigmaInstance.value = null
    }
    if (graphInstance.value) {
      graphInstance.value.clear()
    }
    graphInstance.value = null
  }

  function setGhostPartition(partition: FocusPartition | null): void {
    ghostLayer.value?.setPartition(partition)
  }

  function setNodeSizeScale(scale: number): void {
    currentNodeSizeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
    const graph = graphInstance.value
    if (!graph) return
    graph.forEachNode((id, attrs) => {
      const base =
        typeof attrs.baseSize === 'number' && attrs.baseSize > 0
          ? attrs.baseSize
          : typeof attrs.size === 'number'
            ? attrs.size
            : SIGMA_MIN_SCREEN_SIZE
      graph.setNodeAttribute(id, 'baseSize', base)
      graph.setNodeAttribute(id, 'size', base * currentNodeSizeScale)
    })
    sigmaInstance.value?.refresh()
  }

  function setNodeColors(resolveColor: (nodeId: string) => string): void {
    const graph = graphInstance.value
    if (!graph) return
    graph.forEachNode((id) => {
      graph.setNodeAttribute(id, 'color', resolveColor(id))
    })
    sigmaInstance.value?.refresh({ skipIndexation: true })
  }

  function setEdgeStyle(opts: { curvedEdges: boolean; showArrows: boolean }): void {
    const graph = graphInstance.value
    if (!graph) return
    const nextType = opts.curvedEdges
      ? opts.showArrows
        ? 'curvedArrow'
        : 'curve'
      : opts.showArrows
        ? 'arrow'
        : 'line'
    graph.forEachEdge((edge) => {
      graph.setEdgeAttribute(edge, 'type', nextType)
    })
    sigmaInstance.value?.refresh()
  }

  function syncSigmaLabelGrid(sigma: Sigma, ratio: number): void {
    const zoomedIn = ratio <= currentTextFadeThreshold
    const midZoom = ratio < Math.min(0.95, currentTextFadeThreshold + 0.16)
    const threshold = currentAlwaysShowLabels || zoomedIn
      ? 0
      : midZoom
        ? 1.5
        : SIGMA_LABEL_RENDERED_SIZE_THRESHOLD
    const density = currentAlwaysShowLabels
      ? 28
      : zoomedIn
        ? 14
        : midZoom
          ? 7
          : SIGMA_LABEL_DENSITY
    const cellSize = currentAlwaysShowLabels
      ? 4
      : zoomedIn
        ? 14
        : midZoom
          ? 24
          : SIGMA_LABEL_GRID_CELL_SIZE
    const sig = `${threshold}|${density}|${cellSize}`
    if (sig === lastLabelGridSig) return
    lastLabelGridSig = sig
    sigma.setSettings({
      labelRenderedSizeThreshold: threshold,
      labelDensity: density,
      labelGridCellSize: cellSize,
    })
  }

  function setLabelDisplayOptions(opts: {
    alwaysShowLabels: boolean
    zoomedReveal: boolean
    textFadeThreshold: number
  }): void {
    currentAlwaysShowLabels = opts.alwaysShowLabels
    currentTextFadeThreshold = opts.textFadeThreshold
    setAlwaysShowNodeLabels(opts.alwaysShowLabels)
    ghostLayer.value?.setLabelOptions({
      alwaysShowLabels: opts.alwaysShowLabels,
      textFadeThreshold: opts.textFadeThreshold,
    })
    const sigma = sigmaInstance.value
    if (!sigma) return
    syncSigmaLabelGrid(sigma, sigma.getCamera().getState().ratio)
    sigma.refresh({ skipIndexation: true })
  }

  function setReducers(
    reducers: Pick<Settings, 'nodeReducer' | 'edgeReducer'>,
    edgeLabelsVisible?: boolean,
  ): void {
    const sigma = sigmaInstance.value
    if (!sigma) return
    const settings: Partial<Settings> = {
      nodeReducer: reducers.nodeReducer,
      edgeReducer: reducers.edgeReducer,
    }
    if (typeof edgeLabelsVisible === 'boolean' && edgeLabelsVisible !== lastEdgeLabelsVisible) {
      lastEdgeLabelsVisible = edgeLabelsVisible
      settings.renderEdgeLabels = edgeLabelsVisible
    }
    sigma.setSettings(settings)
  }

  function setEdgeKindVisible(visible: boolean): void {
    setShowEdgeKind(visible)
    sigmaInstance.value?.refresh({ skipIndexation: true })
  }

  function setEdgeTypeVisible(visible: boolean): void {
    setShowEdgeType(visible)
    sigmaInstance.value?.refresh({ skipIndexation: true })
  }

  function computeSafeCameraFit(
    sigma: Sigma,
  ): { x: number; y: number; ratio: number; angle: number } | null {
    const graph = graphInstance.value
    if (!graph || graph.order === 0) return null
    const dims = sigma.getDimensions()
    if (dims.width <= 0 || dims.height <= 0) return null

    let fxMin = Infinity
    let fxMax = -Infinity
    let fyMin = Infinity
    let fyMax = -Infinity
    let count = 0

    graph.forEachNode((id) => {
      const dd = sigma.getNodeDisplayData(id)
      if (!dd || dd.hidden) return
      if (!Number.isFinite(dd.x) || !Number.isFinite(dd.y)) return
      fxMin = Math.min(fxMin, dd.x)
      fxMax = Math.max(fxMax, dd.x)
      fyMin = Math.min(fyMin, dd.y)
      fyMax = Math.max(fyMax, dd.y)
      count += 1
    })

    if (count === 0) {
      return { x: 0.5, y: 0.5, ratio: 1, angle: 0 }
    }

    const rawInsets = getSafeInsets?.() ?? { top: 88, bottom: 64, left: 48, right: 48 }
    const insets: SafeViewportInsets = {
      top: Math.min(rawInsets.top, dims.height * 0.4),
      bottom: Math.min(rawInsets.bottom, dims.height * 0.3),
      left: Math.min(rawInsets.left, dims.width * 0.25),
      right: Math.min(rawInsets.right, dims.width * 0.25),
    }

    const p0 = sigma.framedGraphToViewport(
      { x: 0, y: 0 },
      { cameraState: { x: 0.5, y: 0.5, ratio: 1, angle: 0 } },
    )
    const p1 = sigma.framedGraphToViewport(
      { x: 1, y: 1 },
      { cameraState: { x: 0.5, y: 0.5, ratio: 1, angle: 0 } },
    )
    const pxPerFramed = Math.max(40, Math.abs(p1.y - p0.y))

    const safeW = Math.max(120, dims.width - insets.left - insets.right)
    const safeH = Math.max(120, dims.height - insets.top - insets.bottom)

    const spanX = Math.max(0.08, fxMax - fxMin)
    const spanY = Math.max(0.08, fyMax - fyMin)

    const rawRatio = Math.max((spanX * pxPerFramed) / safeW, (spanY * pxPerFramed) / safeH)
    const targetRatio = Math.min(SIGMA_MAX_CAMERA_RATIO, Math.max(0.42, rawRatio * 1.08))

    const cx = (fxMin + fxMax) / 2
    const cy = (fyMin + fyMax) / 2
    const offsetPxX = insets.left + safeW / 2 - dims.width / 2
    const offsetPxY = insets.top + safeH / 2 - dims.height / 2

    return {
      x: cx - (offsetPxX * targetRatio) / pxPerFramed,
      y: cy + (offsetPxY * targetRatio) / pxPerFramed,
      ratio: targetRatio,
      angle: 0,
    }
  }

  function zoomToFit(): void {
    const sigma = sigmaInstance.value
    if (!sigma) return
    const target = computeSafeCameraFit(sigma)
    if (target) {
      sigma.getCamera().animate(target, { duration: ZOOM_FIT_DURATION_MS })
      return
    }
    sigma.getCamera().animatedReset({ duration: ZOOM_FIT_DURATION_MS })
  }

  function zoomBy(factor: number): void {
    const sigma = sigmaInstance.value
    if (!sigma) return
    const camera = sigma.getCamera()
    const state = camera.getState()
    const nextRatio = Math.min(
      SIGMA_MAX_CAMERA_RATIO,
      Math.max(SIGMA_MIN_CAMERA_RATIO, state.ratio / factor),
    )
    camera.animate({ ratio: nextRatio }, { duration: 180 })
  }

  function focusNode(nodeId: string, attemptsLeft = 5): void {
    const sigma = sigmaInstance.value
    if (!sigma || !graphInstance.value?.hasNode(nodeId)) return
    requestAnimationFrame(() => {
      if (sigmaInstance.value !== sigma || !graphInstance.value?.hasNode(nodeId)) return
      const display = sigma.getNodeDisplayData(nodeId)
      if (!display) return
      const x = Number(display.x)
      const y = Number(display.y)
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        x < -0.5 ||
        x > 1.5 ||
        y < -0.5 ||
        y > 1.5
      ) {
        if (attemptsLeft > 0) focusNode(nodeId, attemptsLeft - 1)
        return
      }
      const dims = sigma.getDimensions()
      const rawInsets = getSafeInsets?.() ?? { top: 88, bottom: 64, left: 48, right: 48 }
      const p0 = sigma.framedGraphToViewport(
        { x: 0, y: 0 },
        { cameraState: { x: 0.5, y: 0.5, ratio: 1, angle: 0 } },
      )
      const p1 = sigma.framedGraphToViewport(
        { x: 1, y: 1 },
        { cameraState: { x: 0.5, y: 0.5, ratio: 1, angle: 0 } },
      )
      const pxPerFramed = Math.max(40, Math.abs(p1.y - p0.y))
      const targetRatio = Math.min(sigma.getCamera().getState().ratio, 0.42)
      const offsetPxX = (rawInsets.left - rawInsets.right) / 2
      const offsetPxY = (rawInsets.top - rawInsets.bottom) / 2

      sigma.getCamera().animate(
        {
          x: x - (offsetPxX * targetRatio) / pxPerFramed,
          y: y + (offsetPxY * targetRatio) / pxPerFramed,
          ratio: targetRatio,
        },
        { duration: ZOOM_FIT_DURATION_MS },
      )
      void dims
    })
  }

  function refresh(): void {
    sigmaInstance.value?.refresh()
  }

  onUnmounted(() => {
    dispose()
  })

  return {
    sigmaInstance,
    graphInstance,
    draggedNode,
    webglAvailable,
    layoutRunning,
    init,
    dispose,
    refresh,
    setTheme,
    resetLayout,
    zoomToFit,
    zoomBy,
    focusNode,
    startLayout: (macro?: WorkerLayoutMacro) => {
      if (graphInstance.value) startLayout(graphInstance.value, macro ?? currentMacro)
    },
    stopLayout,
    setNodeSizeScale,
    setNodeColors,
    setEdgeStyle,
    setLabelDisplayOptions,
    setReducers,
    setEdgeTypeVisible,
    setEdgeKindVisible,
    setGhostPartition,
  }
}
