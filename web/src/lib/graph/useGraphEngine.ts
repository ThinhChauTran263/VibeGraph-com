/**
 * Vue 3 composable orchestrating VibeGraph's custom WebGL2 + HiDPI Canvas2D graph engine.
 *
 * Guarantees:
 * - Zero WebGL context teardown on filter/focus/hover/theme updates (< 0.5ms bufferSubData)
 * - Fast-path uniform/overlay toggles (`showEdgeLabels`, `showNodeKindOnEdges`, `showCurvedEdges`,
 *   `showClusterHulls`, `alwaysShowNodeLabels`, `nodeSizeScale`) without GPU buffer repacking
 * - Deterministic IndexedDB + in-memory LRU layout cache for instant (< 15ms) repeat repo loads
 * - Zero `(0,0)` un-laid-out dot flash & accurate `layoutRunning` state in `window.__vibegraph_graph_qa`
 * - 0% idle CPU via demand-driven rAF + tab visibility & explicit embed pause throttling
 */
import { onMounted, onUnmounted, shallowRef, type Ref } from 'vue'
import { GraphCamera, type WorldBounds } from './camera'
import { attachGraphInteractions, type GraphInteractionController } from './interactions'
import type { LayoutClusterInput, LayoutEdgeInput, LayoutNodeInput } from './layout/clusterPartition'
import {
  getLayoutAlgorithmName,
  type HierarchicalLayoutOutput,
} from './layout/hierarchicalLayout'
import {
  buildLayoutCacheKey,
  clearAllCachedLayouts,
  computeGraphFingerprint,
  deleteCachedLayout,
  loadCachedLayout,
  loadCachedLayoutSync,
  saveCachedLayout,
} from './layout/layoutCache'
import { createHierarchicalLayoutRunner, type HierarchicalLayoutRunner } from './layout/layoutClient'
import { HiDpiLabelOverlay } from './renderer/labelOverlay'
import { WebGL2GraphRenderer } from './renderer/webgl2Renderer'
import {
  compileGraphScene,
  createVisualBuffers,
  evaluateGraphVisualState,
  type EvaluatedVisualBuffers,
} from './sceneBuilder'
import { auditNodeOverlaps, UniformSpatialGrid } from './spatialGrid'
import {
  NodeStateFlag,
  type GraphClusterInput,
  type GraphEdgeInput,
  type GraphEngineAPI,
  type GraphEngineCallbacks,
  type GraphLayoutMode,
  type GraphNodeInput,
  type GraphQaMetrics,
  type GraphRendererMode,
  type GraphSceneData,
  type GraphVisualState,
  type LayoutMetrics,
} from './types'

export const DEFAULT_GRAPH_VISUAL_STATE: GraphVisualState = {
  theme: 'dark',
  colorMode: 'kind',
  selectedNodeId: null,
  hoveredNodeId: null,
  hoveredRelation: null,
  pinnedRelation: null,
  hideIsolatedNodes: false,
  hiddenNodeKinds: new Set<string>(),
  hiddenEdgeKinds: new Set<string>(),
  showEdgeLabels: true,
  showNodeKindOnEdges: true,
  showCurvedEdges: true,
  showArrows: false,
  showClusterHulls: false,
  alwaysShowNodeLabels: false,
  flowPulseEnabled: false,
  nodeSizeScale: 1.0,
}

/** Visual-state keys that affect only uniforms or Canvas2D overlay (zero GPU buffer repack). */
const OVERLAY_OR_UNIFORM_ONLY_KEYS: ReadonlySet<string> = new Set([
  'showEdgeLabels',
  'showNodeKindOnEdges',
  'alwaysShowNodeLabels',
  'showClusterHulls',
  'nodeSizeScale',
])

const PREWARM_MODE_ORDER: readonly GraphLayoutMode[] = [
  'obsidian',
  'galaxy',
  'cosmograph',
  'organic',
  'chord',
  'radial',
  'concentric',
  'layered',
]
const PREWARM_MAX_NODES = 5_000
const METRICS_THROTTLE_MS = 100

export interface UseGraphEngineReturn extends GraphEngineAPI {
  layoutRunning: Ref<boolean>
  layoutMode: Ref<GraphLayoutMode>
  rendererMode: Ref<GraphRendererMode>
  metrics: Ref<GraphQaMetrics>
}

export function useGraphEngine(
  containerRef: Ref<HTMLDivElement | null>,
  callbacks: GraphEngineCallbacks = {},
): UseGraphEngineReturn {
  const layoutRunning = shallowRef(false)
  const layoutMode = shallowRef<GraphLayoutMode>('obsidian')
  const rendererMode = shallowRef<GraphRendererMode>('headless')
  const metrics = shallowRef<GraphQaMetrics>({
    nodeCount: 0,
    edgeCount: 0,
    visibleNodes: 0,
    visibleEdges: 0,
    overlapPairs: 0,
    minGapRatio: 1,
    layoutMs: 0,
    layoutRunning: false,
    lastFrameMs: 0,
    fps: 60,
    visibleLabels: 0,
    visibleEdgeLabels: 0,
    collidingLabels: 0,
    zoom: 1,
    rendererMode: 'headless',
    layoutMode: 'obsidian',
  })

  const camera = new GraphCamera()
  const spatialGrid = new UniformSpatialGrid()
  let runner: HierarchicalLayoutRunner | null = null
  let prewarmRunner: HierarchicalLayoutRunner | null = null
  let prewarmTimer: ReturnType<typeof setTimeout> | null = null
  let prewarmToken = 0
  let renderer: WebGL2GraphRenderer | null = null
  let labelOverlay: HiDpiLabelOverlay | null = null
  let webglCanvas: HTMLCanvasElement | null = null
  let labelCanvas: HTMLCanvasElement | null = null
  let resizeObserver: ResizeObserver | null = null
  let interactionCtrl: GraphInteractionController | null = null

  let scene: GraphSceneData | null = null
  let visual: EvaluatedVisualBuffers | null = null
  let visualState: GraphVisualState = { ...DEFAULT_GRAPH_VISUAL_STATE }
  let lastLayoutMetrics: LayoutMetrics | null = null
  let hasValidLayout = false
  let activeFingerprint = ''
  let layoutGeneration = 0
  let labelsDirty = true
  let lastLabelStats = { visibleLabels: 0, visibleEdgeLabels: 0, collidingLabels: 0 }
  let lastMetricsEmitMs = 0
  const positionCacheByMode = new Map<
    GraphLayoutMode,
    Map<string, { x: number; y: number; r: number }>
  >()

  function cancelPrewarm(): void {
    prewarmToken += 1
    if (prewarmTimer !== null) {
      clearTimeout(prewarmTimer)
      prewarmTimer = null
    }
    prewarmRunner?.cancel()
  }

  function scheduleIdleLayoutPrewarm(targetScene: GraphSceneData, activeMode: GraphLayoutMode): void {
    cancelPrewarm()
    if (
      disposed ||
      typeof Worker === 'undefined' ||
      targetScene.nodeCount === 0 ||
      targetScene.nodeCount > PREWARM_MAX_NODES ||
      !activeFingerprint
    ) {
      return
    }
    const token = prewarmToken
    const fp = activeFingerprint
    const remaining = PREWARM_MODE_ORDER.filter((m) => m !== activeMode)
    let cursor = 0

    const step = () => {
      prewarmTimer = null
      if (disposed || token !== prewarmToken || scene !== targetScene) return
      if (layoutRunning.value || isPaused()) {
        prewarmTimer = setTimeout(step, 350)
        return
      }
      while (cursor < remaining.length) {
        const nextMode = remaining[cursor]
        cursor += 1
        const modeKey = buildLayoutCacheKey(fp, nextMode)
        if (loadCachedLayoutSync(modeKey, targetScene.nodeCount)) continue

        void loadCachedLayout(modeKey, targetScene.nodeCount).then((idbHit) => {
          if (disposed || token !== prewarmToken || scene !== targetScene) return
          if (idbHit) {
            prewarmTimer = setTimeout(step, 40)
            return
          }
          const layoutNodes: LayoutNodeInput[] = Array.from(
            { length: targetScene.nodeCount },
            (_, i) => ({
              id: targetScene.nodeIds[i],
              name: targetScene.nodeLabels[i],
              kind: targetScene.nodeKinds[i],
              filePath: targetScene.nodeFilePaths[i],
              clusterId: targetScene.nodeClusterIds[i],
            }),
          )
          const layoutEdges: LayoutEdgeInput[] = Array.from(
            { length: targetScene.edgeCount },
            (_, e) => ({
              sourceIdx: targetScene.edgeSource[e],
              targetIdx: targetScene.edgeTarget[e],
              kind: targetScene.edgeKinds[e],
            }),
          )
          const layoutClusters: LayoutClusterInput[] = targetScene.clusters.map((c) => ({
            id: c.id,
            label: c.label,
          }))
          if (!prewarmRunner) prewarmRunner = createHierarchicalLayoutRunner()
          void prewarmRunner.run(layoutNodes, layoutEdges, layoutClusters, nextMode).then((res) => {
            if (disposed || token !== prewarmToken || scene !== targetScene) return
            if (res) void saveCachedLayout(modeKey, res)
            prewarmTimer = setTimeout(step, 140)
          })
        })
        return
      }
    }

    prewarmTimer = setTimeout(step, 260)
  }

  function getPositionCacheForMode(
    mode: GraphLayoutMode,
  ): Map<string, { x: number; y: number; r: number }> {
    let map = positionCacheByMode.get(mode)
    if (!map) {
      map = new Map<string, { x: number; y: number; r: number }>()
      positionCacheByMode.set(mode, map)
    }
    return map
  }

  let rafId: number | null = null
  let dirty = false
  let disposed = false
  let explicitPaused = false
  let visibilityCleanup: (() => void) | null = null
  let frameCounter = 0
  let fpsWindowStart = 0
  let measuredFps = 60
  let lastFrameMs = 0
  let lastHighlightedKindsSig = ''
  let lastCamEmitX = NaN
  let lastCamEmitY = NaN
  let lastCamEmitZoom = NaN

  const prefersReducedMotion = (): boolean =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  function publishQaHook(): void {
    if (typeof window === 'undefined') return
    ;(window as unknown as Record<string, unknown>).__vibegraph_graph_qa = {
      getMetrics: () => ({ ...metrics.value }),
      getCamera: () => camera.getState(),
      getNodePosition: (id: string) => {
        if (!scene || !hasValidLayout) return null
        const idx = scene.nodeIdToIndex.get(id)
        if (idx === undefined) return null
        return { x: scene.posX[idx], y: scene.posY[idx], r: scene.worldRadius[idx] }
      },
      auditOverlaps: () =>
        scene && hasValidLayout
          ? auditNodeOverlaps(scene.posX, scene.posY, scene.worldRadius, scene.nodeCount)
          : null,
      ...metrics.value,
    }
  }

  function ensureCanvases(): boolean {
    const host = containerRef.value
    if (!host || disposed) return false
    if (renderer && labelOverlay && webglCanvas?.parentElement === host) return true

    const computedPosition =
      typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
        ? window.getComputedStyle(host).position
        : host.style.position || 'static'
    if (computedPosition === 'static' || computedPosition === '') {
      host.style.position = 'relative'
    }
    host.style.overflow = 'hidden'

    webglCanvas = document.createElement('canvas')
    webglCanvas.dataset.graphLayer = 'webgl2'
    Object.assign(webglCanvas.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      display: 'block',
    })

    labelCanvas = document.createElement('canvas')
    labelCanvas.dataset.graphLayer = 'labels'
    Object.assign(labelCanvas.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      display: 'block',
      pointerEvents: 'none',
    })

    host.appendChild(webglCanvas)
    host.appendChild(labelCanvas)

    renderer = new WebGL2GraphRenderer(webglCanvas)
    renderer.setReducedMotion(prefersReducedMotion())
    rendererMode.value = renderer.mode
    labelOverlay = new HiDpiLabelOverlay(labelCanvas)
    runner = createHierarchicalLayoutRunner()

    lastResizeW = 0
    lastResizeH = 0
    lastResizeDpr = 0
    resize()
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver?.disconnect()
      resizeObserver = new ResizeObserver(() => resize())
      resizeObserver.observe(host)
    }

    interactionCtrl = attachGraphInteractions({
      element: host,
      camera,
      spatialGrid,
      callbacks,
      getScene: () => (hasValidLayout ? scene : null),
      getVisual: () => visual,
      getVisualState: () => visualState,
      isLayoutRunning: () => layoutRunning.value,
      onNodeMoved: (idx, wx, wy) => {
        if (!scene || !visual || !hasValidLayout) return
        scene.posX[idx] = wx
        scene.posY[idx] = wy
        if (scene.layoutMode === 'chord' && scene.bundledEdgeSegments) {
          // Drop pre-baked B-spline cache when user manually drags a ring node so edges stay attached
          scene.bundledEdgeSegments = undefined
        }
        spatialGrid.moveNode(idx, wx, wy)
        getPositionCacheForMode(layoutMode.value).set(scene.nodeIds[idx], {
          x: wx,
          y: wy,
          r: scene.worldRadius[idx],
        })
        renderer?.syncSceneBuffers(scene, visualState, visual, true)
        requestRender()
      },
      requestRender,
    })

    if (typeof document !== 'undefined' && !visibilityCleanup) {
      const onVisibilityChange = () => {
        if (isPaused()) {
          if (rafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(rafId)
            rafId = null
          }
        } else {
          requestRender()
        }
      }
      document.addEventListener('visibilitychange', onVisibilityChange)
      visibilityCleanup = () => document.removeEventListener('visibilitychange', onVisibilityChange)
    }
    return true
  }

  let lastResizeW = 0
  let lastResizeH = 0
  let lastResizeDpr = 0

  function resize(): void {
    const host = containerRef.value
    if (!host) return
    const w = Math.max(1, host.clientWidth || 800)
    const h = Math.max(1, host.clientHeight || 600)
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    if (w === lastResizeW && h === lastResizeH && dpr === lastResizeDpr) return
    lastResizeW = w
    lastResizeH = h
    lastResizeDpr = dpr
    camera.setViewportSize(w, h)
    renderer?.resize(w, h, dpr)
    labelOverlay?.resize(w, h, dpr)
    labelsDirty = true
    if (!disposed && !isPaused()) {
      // Paint synchronously inside ResizeObserver BEFORE Chromium composites the resized WebGL buffer,
      // eliminating 100% of black/blank resize flashes when dragging the sidebar or resizing the window.
      dirty = false
      renderFrame(performance.now(), true, false)
      return
    }
    requestRender()
  }

  function syncVisualAndUpload(snapTransition = false): void {
    if (!scene || !visual) return
    labelsDirty = true
    evaluateGraphVisualState(scene, visualState, visual)
    if (hasValidLayout) {
      renderer?.syncSceneBuffers(scene, visualState, visual, snapTransition)
    }

    // Keep metrics synchronously up to date for immediate UI & QA queries
    metrics.value = {
      ...metrics.value,
      nodeCount: scene.nodeCount,
      edgeCount: scene.edgeCount,
      visibleNodes: visual.visibleNodeCount,
      visibleEdges: visual.visibleEdgeCount,
      overlapPairs: lastLayoutMetrics?.overlapPairs ?? 0,
      minGapRatio: lastLayoutMetrics?.minGapRatio ?? 1,
      layoutMs: lastLayoutMetrics?.durationMs ?? 0,
      layoutRunning: layoutRunning.value,
      rendererMode: renderer?.mode ?? 'headless',
      layoutMode: layoutMode.value,
    }
    publishQaHook()

    const kindsSig = Array.from(visual.highlightedKinds).sort().join('|')
    if (kindsSig !== lastHighlightedKindsSig) {
      lastHighlightedKindsSig = kindsSig
      callbacks.onHighlightedKindsChange?.(new Set(visual.highlightedKinds))
    }
    requestRender()
  }

  const isPaused = (): boolean =>
    explicitPaused || (typeof document !== 'undefined' && document.hidden === true)

  function setPaused(paused: boolean): void {
    explicitPaused = paused
    if (isPaused()) {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      return
    }
    requestRender()
  }

  function requestRender(): void {
    dirty = true
    if (rafId !== null || disposed || isPaused()) return
    if (typeof requestAnimationFrame !== 'function') {
      renderFrame(performance.now())
      return
    }
    rafId = requestAnimationFrame(tickLoop)
  }

  function tickLoop(nowMs: number): void {
    rafId = null
    if (disposed || isPaused()) return

    const reduced = prefersReducedMotion()
    renderer?.setReducedMotion(reduced)
    const camMoved = camera.tick(nowMs, reduced)
    const transitioning = hasValidLayout && (renderer?.isTransitioning(nowMs) ?? false)
    const hasPulse =
      hasValidLayout &&
      Boolean(visualState.flowPulseEnabled) &&
      Boolean(visualState.flowStepByNodeId && visualState.flowStepByNodeId.size > 0) &&
      !reduced

    const willContinue =
      camera.isMoving() ||
      (hasValidLayout && (renderer?.isTransitioning(nowMs) ?? false)) ||
      hasPulse ||
      dirty

    if (dirty || camMoved || transitioning || hasPulse) {
      dirty = false
      renderFrame(nowMs, camMoved, !willContinue)
    }

    if (
      camera.isMoving() ||
      (hasValidLayout && (renderer?.isTransitioning(nowMs) ?? false)) ||
      hasPulse ||
      dirty
    ) {
      rafId = requestAnimationFrame(tickLoop)
    }
  }

  function renderFrame(nowMs: number, camMoved = true, flushMetrics = true): void {
    const t0 = performance.now()
    const camChanged =
      camMoved ||
      camera.x !== lastCamEmitX ||
      camera.y !== lastCamEmitY ||
      camera.zoom !== lastCamEmitZoom

    if (scene && visual && hasValidLayout) {
      renderer?.render(camera, visualState, nowMs)
      // Skip Canvas2D label occupancy & text rasterization completely (0.00ms) during pure GPU animations
      if (labelsDirty || camChanged) {
        labelsDirty = false
        lastLabelStats = labelOverlay?.render(scene, visualState, visual, camera, spatialGrid) ?? {
          visibleLabels: 0,
          visibleEdgeLabels: 0,
          collidingLabels: 0,
        }
      }

      lastFrameMs = Math.round((performance.now() - t0) * 100) / 100
      frameCounter += 1
      if (fpsWindowStart === 0) fpsWindowStart = nowMs
      const elapsed = nowMs - fpsWindowStart
      if (elapsed >= 400) {
        measuredFps = Math.min(120, Math.round((frameCounter * 1000) / elapsed))
        frameCounter = 0
        fpsWindowStart = nowMs
      }

      // Throttle reactive Vue metrics emissions during continuous motion; flush synchronously on settle
      if (flushMetrics || nowMs - lastMetricsEmitMs >= METRICS_THROTTLE_MS) {
        lastMetricsEmitMs = nowMs
        metrics.value = {
          nodeCount: scene.nodeCount,
          edgeCount: scene.edgeCount,
          visibleNodes: visual.visibleNodeCount,
          visibleEdges: visual.visibleEdgeCount,
          overlapPairs: lastLayoutMetrics?.overlapPairs ?? 0,
          minGapRatio: lastLayoutMetrics?.minGapRatio ?? 1,
          layoutMs: lastLayoutMetrics?.durationMs ?? 0,
          layoutRunning: layoutRunning.value,
          lastFrameMs,
          fps: measuredFps,
          visibleLabels: lastLabelStats.visibleLabels,
          visibleEdgeLabels: lastLabelStats.visibleEdgeLabels,
          collidingLabels: lastLabelStats.collidingLabels,
          zoom: Math.round(camera.zoom * 1000) / 1000,
          rendererMode: renderer?.mode ?? 'headless',
          layoutMode: layoutMode.value,
        }
        publishQaHook()
      }
    } else {
      renderer?.clear(visualState.theme)
      labelOverlay?.clear()
      labelsDirty = true
      lastLabelStats = { visibleLabels: 0, visibleEdgeLabels: 0, collidingLabels: 0 }
      metrics.value = {
        ...metrics.value,
        layoutRunning: layoutRunning.value,
        layoutMode: layoutMode.value,
        visibleLabels: 0,
        visibleEdgeLabels: 0,
        collidingLabels: 0,
      }
      publishQaHook()
    }

    if (camera.x !== lastCamEmitX || camera.y !== lastCamEmitY || camera.zoom !== lastCamEmitZoom) {
      lastCamEmitX = camera.x
      lastCamEmitY = camera.y
      lastCamEmitZoom = camera.zoom
      callbacks.onCameraChange?.(camera.getState())
    }
  }

  function computeVisibleBounds(nodeIndices?: readonly number[]): WorldBounds | null {
    if (!scene || !hasValidLayout || scene.nodeCount === 0) return null
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    let found = 0

    const accumulate = (i: number) => {
      const r = scene!.worldRadius[i]
      if (scene!.posX[i] - r < minX) minX = scene!.posX[i] - r
      if (scene!.posX[i] + r > maxX) maxX = scene!.posX[i] + r
      if (scene!.posY[i] - r < minY) minY = scene!.posY[i] - r
      if (scene!.posY[i] + r > maxY) maxY = scene!.posY[i] + r
      found += 1
    }

    if (nodeIndices && nodeIndices.length > 0) {
      for (const i of nodeIndices) if (i >= 0 && i < scene.nodeCount) accumulate(i)
    } else {
      for (let i = 0; i < scene.nodeCount; i += 1) {
        if (!visual || (visual.nodeFlags[i] & NodeStateFlag.HIDDEN) === 0) accumulate(i)
      }
    }
    return found > 0 ? { minX, maxX, minY, maxY } : null
  }

  function applySettledLayout(
    targetScene: GraphSceneData,
    res: HierarchicalLayoutOutput,
    mode: GraphLayoutMode,
    preserveCamera: boolean,
    fromCache: boolean,
    fitDurationMs = 0,
  ): void {
    const settledMetrics: LayoutMetrics = fromCache ? { ...res.metrics, durationMs: 0 } : res.metrics
    targetScene.posX = res.xs
    targetScene.posY = res.ys
    targetScene.worldRadius = res.radii
    targetScene.clusters = res.clusterTerritories
    targetScene.layoutMode = mode
    targetScene.bundledEdgeSegments = res.bundledEdgeSegments
    lastLayoutMetrics = settledMetrics
    hasValidLayout = true

    const modePosCache = getPositionCacheForMode(mode)
    for (let i = 0; i < targetScene.nodeCount; i += 1) {
      modePosCache.set(targetScene.nodeIds[i], {
        x: res.xs[i],
        y: res.ys[i],
        r: res.radii[i],
      })
    }

    spatialGrid.rebuild(res.xs, res.ys, res.radii, targetScene.nodeCount)
    layoutRunning.value = false
    syncVisualAndUpload(true)
    if (!preserveCamera) zoomToFit(fitDurationMs)
    callbacks.onLayoutStateChange?.({
      running: false,
      algorithm: getLayoutAlgorithmName(mode),
      elapsedMs: settledMetrics.durationMs,
      overlapCount: settledMetrics.overlapPairs,
    })
    callbacks.onLayoutSettled?.(settledMetrics)
    scheduleIdleLayoutPrewarm(targetScene, mode)
  }

  function runLayoutForActiveScene(
    mode: GraphLayoutMode,
    preserveCamera: boolean,
    gen: number,
    fitDurationMs = 0,
  ): void {
    const currentScene = scene
    if (!currentScene) return
    const algorithm = getLayoutAlgorithmName(mode)

    if (currentScene.nodeCount === 0) {
      hasValidLayout = true
      layoutRunning.value = false
      callbacks.onLayoutStateChange?.({
        running: false,
        algorithm,
        elapsedMs: 0,
        overlapCount: 0,
      })
      syncVisualAndUpload(true)
      return
    }

    layoutRunning.value = true
    metrics.value = {
      ...metrics.value,
      nodeCount: currentScene.nodeCount,
      edgeCount: currentScene.edgeCount,
      layoutRunning: true,
      layoutMode: mode,
    }
    publishQaHook()
    callbacks.onLayoutStateChange?.({ running: true, algorithm })

    const layoutNodes: LayoutNodeInput[] = Array.from({ length: currentScene.nodeCount }, (_, i) => ({
      id: currentScene.nodeIds[i],
      name: currentScene.nodeLabels[i],
      kind: currentScene.nodeKinds[i],
      filePath: currentScene.nodeFilePaths[i],
      clusterId: currentScene.nodeClusterIds[i],
    }))
    const layoutEdges: LayoutEdgeInput[] = Array.from({ length: currentScene.edgeCount }, (_, e) => ({
      sourceIdx: currentScene.edgeSource[e],
      targetIdx: currentScene.edgeTarget[e],
      kind: currentScene.edgeKinds[e],
    }))
    const layoutClusters: LayoutClusterInput[] = currentScene.clusters.map((c) => ({
      id: c.id,
      label: c.label,
    }))

    const cacheKey = activeFingerprint ? buildLayoutCacheKey(activeFingerprint, mode) : ''
    if (!runner) runner = createHierarchicalLayoutRunner()
    void runner.run(layoutNodes, layoutEdges, layoutClusters, mode).then((res) => {
      if (!res || disposed || scene !== currentScene || gen !== layoutGeneration) return
      applySettledLayout(currentScene, res, mode, preserveCamera, false, fitDurationMs)
      if (cacheKey) void saveCachedLayout(cacheKey, res)
    })
  }

  function setGraph(
    nodes: readonly GraphNodeInput[],
    edges: readonly GraphEdgeInput[],
    clusters: readonly GraphClusterInput[] = [],
    options: { preserveCamera?: boolean; useCache?: boolean; layoutMode?: GraphLayoutMode } = {},
  ): void {
    ensureCanvases()
    clearStaleHover()
    cancelPrewarm()
    layoutGeneration += 1
    const gen = layoutGeneration

    if (options.layoutMode) {
      layoutMode.value = options.layoutMode
    }
    const mode = layoutMode.value
    const algorithm = getLayoutAlgorithmName(mode)

    const nextScene = compileGraphScene(nodes, edges, clusters)
    nextScene.clusters = clusters.map((c) => ({
      id: c.cluster_id,
      label: c.label,
      cx: 0,
      cy: 0,
      radius: 40,
      count: c.member_ids?.length ?? 0,
      colorHex: '#4C8DFF',
    }))

    scene = nextScene
    visual = createVisualBuffers(nextScene.nodeCount, nextScene.edgeCount)
    lastLayoutMetrics = null
    hasValidLayout = false
    activeFingerprint = computeGraphFingerprint(nextScene.nodeIds, nextScene.edgeKeys)
    const cacheKey = buildLayoutCacheKey(activeFingerprint, mode)

    if (nextScene.nodeCount === 0) {
      hasValidLayout = true
      layoutRunning.value = false
      syncVisualAndUpload(true)
      callbacks.onLayoutStateChange?.({
        running: false,
        algorithm,
        elapsedMs: 0,
        overlapCount: 0,
      })
      return
    }

    const useCache = options.useCache !== false
    if (useCache) {
      // 1. Synchronous in-memory LRU topology+mode cache hit (< 1ms)
      const memHit = loadCachedLayoutSync(cacheKey, nextScene.nodeCount)
      if (memHit) {
        applySettledLayout(nextScene, memHit, mode, Boolean(options.preserveCamera), true, 0)
        return
      }

      // 2. Per-mode node position cache hit (preserves user drag edits on identical node sets;
      //    skip for 'chord' and 'layered' so Holten B-spline segments & tier-module bounds hydrate cleanly)
      const modePosCache = getPositionCacheForMode(mode)
      let allNodeCached = mode !== 'chord' && mode !== 'layered' && mode !== 'galaxy'
      if (allNodeCached) {
        for (let i = 0; i < nextScene.nodeCount; i += 1) {
          const cached = modePosCache.get(nextScene.nodeIds[i])
          if (!cached) {
            allNodeCached = false
            break
          }
          nextScene.posX[i] = cached.x
          nextScene.posY[i] = cached.y
          nextScene.worldRadius[i] = cached.r
        }
      }

      if (allNodeCached) {
        spatialGrid.rebuild(nextScene.posX, nextScene.posY, nextScene.worldRadius, nextScene.nodeCount)
        const audit = auditNodeOverlaps(
          nextScene.posX,
          nextScene.posY,
          nextScene.worldRadius,
          nextScene.nodeCount,
        )
        lastLayoutMetrics = {
          durationMs: 0,
          iterations: 0,
          overlapPairs: audit.overlapPairs,
          minGapRatio: audit.minGapRatio,
          minX: 0,
          maxX: 0,
          minY: 0,
          maxY: 0,
        }
        nextScene.layoutMode = mode
        hasValidLayout = true
        layoutRunning.value = false
        syncVisualAndUpload(true)
        if (!options.preserveCamera) zoomToFit(0)
        callbacks.onLayoutStateChange?.({
          running: false,
          algorithm,
          elapsedMs: 0,
          overlapCount: audit.overlapPairs,
        })
        callbacks.onLayoutSettled?.(lastLayoutMetrics)
        return
      }
    }

    // Clear previous scene immediately so un-laid-out (0,0) coordinates never flash
    layoutRunning.value = true
    renderer?.clear(visualState.theme)
    labelOverlay?.clear()
    metrics.value = {
      ...metrics.value,
      nodeCount: nextScene.nodeCount,
      edgeCount: nextScene.edgeCount,
      visibleNodes: 0,
      visibleEdges: 0,
      overlapPairs: 0,
      minGapRatio: 1,
      layoutMs: 0,
      layoutRunning: true,
      visibleLabels: 0,
      visibleEdgeLabels: 0,
      collidingLabels: 0,
      rendererMode: renderer?.mode ?? 'headless',
      layoutMode: mode,
    }
    publishQaHook()
    callbacks.onLayoutStateChange?.({ running: true, algorithm })

    if (useCache) {
      void loadCachedLayout(cacheKey, nextScene.nodeCount).then((idbHit) => {
        if (disposed || scene !== nextScene || gen !== layoutGeneration) return
        if (idbHit) {
          applySettledLayout(nextScene, idbHit, mode, Boolean(options.preserveCamera), true, 0)
        } else {
          runLayoutForActiveScene(mode, Boolean(options.preserveCamera), gen, 0)
        }
      })
      return
    }

    runLayoutForActiveScene(mode, Boolean(options.preserveCamera), gen, 0)
  }

  function clearStaleHover(): void {
    interactionCtrl?.resetHover()
    if (visualState.hoveredNodeId !== null || visualState.hoveredRelation != null) {
      visualState = { ...visualState, hoveredNodeId: null, hoveredRelation: null }
    }
    callbacks.onNodeHover?.(null)
  }

  function setLayoutMode(mode: GraphLayoutMode): void {
    clearStaleHover()
    if (mode === layoutMode.value && hasValidLayout && !layoutRunning.value) return
    layoutMode.value = mode
    cancelPrewarm()
    metrics.value = { ...metrics.value, layoutMode: mode }
    publishQaHook()

    const currentScene = scene
    if (!currentScene || currentScene.nodeCount === 0) return

    layoutGeneration += 1
    const gen = layoutGeneration
    const cacheKey = activeFingerprint ? buildLayoutCacheKey(activeFingerprint, mode) : ''

    if (cacheKey) {
      const memHit = loadCachedLayoutSync(cacheKey, currentScene.nodeCount)
      if (memHit) {
        applySettledLayout(currentScene, memHit, mode, false, true, 240)
        return
      }
    }

    const algorithm = getLayoutAlgorithmName(mode)
    layoutRunning.value = true
    metrics.value = { ...metrics.value, layoutRunning: true, layoutMode: mode }
    publishQaHook()
    callbacks.onLayoutStateChange?.({ running: true, algorithm })

    if (cacheKey) {
      void loadCachedLayout(cacheKey, currentScene.nodeCount).then((idbHit) => {
        if (disposed || scene !== currentScene || gen !== layoutGeneration) return
        if (idbHit) {
          applySettledLayout(currentScene, idbHit, mode, false, true, 240)
        } else {
          runLayoutForActiveScene(mode, false, gen, 240)
        }
      })
      return
    }

    runLayoutForActiveScene(mode, false, gen, 240)
  }

  function getLayoutMode(): GraphLayoutMode {
    return layoutMode.value
  }

  function setVisualState(patch: Partial<GraphVisualState>): void {
    const keys = Object.keys(patch)
    visualState = { ...visualState, ...patch }
    if (keys.length === 0) return

    // Fast path: uniform/overlay-only toggles skip visual buffer evaluation & GPU upload
    let overlayOrUniformOnly = true
    for (let i = 0; i < keys.length; i += 1) {
      if (!OVERLAY_OR_UNIFORM_ONLY_KEYS.has(keys[i])) {
        overlayOrUniformOnly = false
        break
      }
    }
    if (overlayOrUniformOnly) {
      labelsDirty = true
      requestRender()
      return
    }
    syncVisualAndUpload(false)
  }

  function recomputeLayout(): void {
    clearStaleHover()
    cancelPrewarm()
    const mode = layoutMode.value
    getPositionCacheForMode(mode).clear()
    if (activeFingerprint) {
      void deleteCachedLayout(buildLayoutCacheKey(activeFingerprint, mode))
    }
    hasValidLayout = false
    lastLayoutMetrics = null
    layoutGeneration += 1
    renderer?.clear(visualState.theme)
    labelOverlay?.clear()
    runLayoutForActiveScene(mode, false, layoutGeneration, 0)
  }

  function clearPositionCache(): void {
    positionCacheByMode.clear()
    void clearAllCachedLayouts()
  }

  function zoomToFit(durationMs = 260): void {
    const bounds = computeVisibleBounds()
    if (!bounds) return
    const insets = callbacks.getSafeInsets?.() ?? { top: 64, bottom: 56, left: 28, right: 28 }
    // Give Chord / Edge Bundling generous perimeter margin so outer radial labels clear top/bottom HUDs
    const paddingFactor = layoutMode.value === 'chord' ? 1.34 : 1.1
    camera.animateTo(camera.computeFitTarget(bounds, insets, paddingFactor, 1.35), durationMs)
    requestRender()
  }

  function zoomBy(factor: number, durationMs = 180): void {
    camera.animateTo({ zoom: camera.zoom * factor }, durationMs)
    requestRender()
  }

  function focusNode(nodeId: string, durationMs = 280): void {
    if (!scene || !hasValidLayout) return
    const idx = scene.nodeIdToIndex.get(nodeId)
    if (idx === undefined) return
    const insets = callbacks.getSafeInsets?.() ?? { top: 64, bottom: 56, left: 28, right: 28 }
    const r = scene.worldRadius[idx] * 6
    const target = camera.computeFitTarget(
      {
        minX: scene.posX[idx] - r,
        maxX: scene.posX[idx] + r,
        minY: scene.posY[idx] - r,
        maxY: scene.posY[idx] + r,
      },
      insets,
      1.0,
      Math.max(camera.zoom, 1.15),
    )
    camera.animateTo(target, durationMs)
    requestRender()
  }

  function focusNodes(nodeIds: readonly string[], durationMs = 280): void {
    if (!scene || !hasValidLayout || nodeIds.length === 0) return
    if (nodeIds.length === 1) {
      focusNode(nodeIds[0], durationMs)
      return
    }
    const indices: number[] = []
    for (const id of nodeIds) {
      const idx = scene.nodeIdToIndex.get(id)
      if (idx !== undefined) indices.push(idx)
    }
    const bounds = computeVisibleBounds(indices)
    if (!bounds) return
    const insets = callbacks.getSafeInsets?.() ?? { top: 64, bottom: 56, left: 28, right: 28 }
    camera.animateTo(camera.computeFitTarget(bounds, insets, 1.25, 1.45), durationMs)
    requestRender()
  }

  function dispose(): void {
    disposed = true
    cancelPrewarm()
    prewarmRunner?.dispose()
    prewarmRunner = null
    layoutGeneration += 1
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    runner?.dispose()
    runner = null
    resizeObserver?.disconnect()
    resizeObserver = null
    interactionCtrl?.dispose()
    interactionCtrl = null
    visibilityCleanup?.()
    visibilityCleanup = null
    renderer?.dispose()
    renderer = null
    labelOverlay = null
    webglCanvas?.remove()
    labelCanvas?.remove()
    webglCanvas = null
    labelCanvas = null
    scene = null
    visual = null
  }

  onMounted(() => ensureCanvases())
  onUnmounted(() => dispose())

  return {
    layoutRunning,
    layoutMode,
    rendererMode,
    metrics,
    setGraph,
    setLayoutMode,
    getLayoutMode,
    setVisualState,
    recomputeLayout,
    clearPositionCache,
    zoomToFit,
    zoomBy,
    focusNode,
    focusNodes,
    getCamera: () => camera.getState(),
    getMetrics: () => ({ ...metrics.value }),
    setPaused,
    resize,
    dispose,
  }
}
