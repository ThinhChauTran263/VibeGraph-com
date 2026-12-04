import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import {
  EDGE_VERT_SHADER,
  NODE_FRAG_SHADER,
  NODE_VERT_SHADER,
} from '@/lib/graph/renderer/shaders'
import { drawCanvas2dFallback, NODE_STRIDE } from '@/lib/graph/renderer/webgl2Programs'
import {
  ALL_GRAPH_LAYOUT_MODES,
  auditNodeOverlaps,
  BarnesHutQuadtree,
  buildDualEdgeLabelSpec,
  buildLayoutCacheKey,
  classifyArchitecturalLayer,
  clearAllCachedLayouts,
  compileGraphScene,
  computeChordBundledCurvature,
  computeChordLayout,
  computeConcentricLayout,
  computeCosmographLayout,
  computeGalaxyLayout,
  computeGraphFingerprint,
  computeHierarchicalLayout,
  computeLayeredLayout,
  computeNodeWorldRadius,
  computeObsidianLayout,
  computeObsidianNodeRadius,
  computeRadialLayout,
  computeScreenRadius,
  computeYifanHuLayout,
  createVisualBuffers,
  DEFAULT_GRAPH_VISUAL_STATE,
  deleteCachedLayout,
  EdgeStateFlag,
  evaluateGraphVisualState,
  getLayoutAlgorithmName,
  GraphCamera,
  HiDpiLabelOverlay,
  LAYOUT_CACHE_VERSION,
  loadCachedLayout,
  NodeStateFlag,
  PARALLEL_CURVED_EDGE_CURVATURE,
  PARALLEL_STRAIGHT_EDGE_CURVATURE,
  resolveEdgeCurvature,
  saveCachedLayout,
  SINGLE_CURVED_EDGE_CURVATURE,
  UniformSpatialGrid,
  useGraphEngine,
  type GraphClusterInput,
  type GraphEdgeInput,
  type GraphLayoutMode,
  type GraphNodeInput,
  type GraphVisualState,
} from '@/lib/graph'
import type { LayoutEdgeInput, LayoutNodeInput } from '@/lib/graph/layout/hierarchicalLayout'

/**
 * Deterministic realistic code-knowledge-graph generator (no hardcoded coordinates):
 * Produces multi-module packages with Classes, Interfaces, Files, Routes, high-degree
 * Service/DAO hubs, owned Methods/Constructors, and cross-cluster CALLS/IMPORTS/OVERRIDES.
 */
function generateSyntheticCodeGraph(nodeTarget: number): {
  nodes: GraphNodeInput[]
  edges: GraphEdgeInput[]
  clusters: GraphClusterInput[]
  layoutNodes: LayoutNodeInput[]
  layoutEdges: LayoutEdgeInput[]
} {
  const clusterCount = Math.max(2, Math.min(120, Math.round(Math.sqrt(nodeTarget) * 0.85)))
  const nodes: GraphNodeInput[] = []
  const edges: GraphEdgeInput[] = []
  const clusters: GraphClusterInput[] = []
  const layoutNodes: LayoutNodeInput[] = []
  const layoutEdges: LayoutEdgeInput[] = []

  const domainNames = ['auth', 'user', 'order', 'payment', 'catalog', 'ledger', 'api', 'core']
  const layerNames = ['controller', 'service', 'repository', 'domain', 'util']

  for (let c = 0; c < clusterCount; c += 1) {
    const cid = `cluster_${String(c).padStart(3, '0')}`
    clusters.push({
      cluster_id: cid,
      label: `${domainNames[c % domainNames.length]}/${layerNames[c % layerNames.length]}`,
      member_ids: [],
    })
  }

  let seed = (nodeTarget * 2654435761) >>> 0
  const nextInt = (max: number): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % max
  }

  const classIndices: number[] = []
  const methodIndicesByCluster: number[][] = Array.from({ length: clusterCount }, () => [])

  for (let i = 0; i < nodeTarget; i += 1) {
    const cIdx = i % clusterCount
    const cid = clusters[cIdx].cluster_id
    const pkg = `${domainNames[cIdx % domainNames.length]}/${layerNames[cIdx % layerNames.length]}`
    const slot = Math.floor(i / clusterCount)
    const fileSlot = Math.floor(slot / 7)
    const filePath = `src/main/java/app/${pkg}/Unit${cIdx}_${fileSlot}.java`

    let kind = 'method'
    let name = `handleAction${i}`
    if (slot % 7 === 0) {
      kind = slot % 21 === 0 ? 'interface' : 'class'
      name = `${domainNames[cIdx % domainNames.length]}Service${cIdx}_${fileSlot}`
    } else if (slot % 7 === 1) {
      kind = 'file'
      name = `Unit${cIdx}_${fileSlot}.java`
    } else if (slot % 7 === 2 && cIdx % 3 === 0) {
      kind = 'route'
      name = `GET /api/${domainNames[cIdx % domainNames.length]}/${i}`
    } else if (slot % 7 === 6 && slot % 14 === 6) {
      kind = 'constructor'
      name = `init${cIdx}_${fileSlot}`
    }

    const id = `sym_${String(i).padStart(6, '0')}`
    nodes.push({
      id,
      name,
      qualified_name: `app.${pkg.replace('/', '.')}.${name}`,
      kind,
      language: cIdx % 5 === 0 ? 'typescript' : 'java',
      file_path: filePath,
      start_line: (slot % 40) * 5 + 1,
      cluster_id: cid,
    })
    layoutNodes.push({ id, name, kind, filePath, clusterId: cid })
    clusters[cIdx].member_ids!.push(id)

    if (kind === 'class' || kind === 'interface') {
      classIndices.push(i)
    } else {
      methodIndicesByCluster[cIdx].push(i)
    }
  }

  // Containment edges (HAS_METHOD / DEFINES) + intra-cluster calls + high-degree hubs
  const pushEdge = (s: number, t: number, kind: string) => {
    if (s === t || s < 0 || t < 0 || s >= nodeTarget || t >= nodeTarget) return
    edges.push({ source_id: nodes[s].id, target_id: nodes[t].id, kind, confidence: 0.95 })
    layoutEdges.push({ sourceIdx: s, targetIdx: t, kind })
  }

  for (let i = 0; i < nodeTarget; i += 1) {
    const cIdx = i % clusterCount
    const slot = Math.floor(i / clusterCount)
    const classSlot = slot - (slot % 7)
    const anchorIdx = classSlot * clusterCount + cIdx
    if (anchorIdx !== i && anchorIdx < nodeTarget) {
      const k = nodes[i].kind === 'file' ? 'defines' : 'has_method'
      pushEdge(nodes[i].kind === 'file' ? i : anchorIdx, nodes[i].kind === 'file' ? anchorIdx : i, k)
    }

    // Intra-cluster calls
    const pool = methodIndicesByCluster[cIdx]
    if (pool.length > 2) {
      const target1 = pool[nextInt(pool.length)]
      pushEdge(i, target1, 'calls')
      if (i % 3 === 0) {
        const target2 = pool[nextInt(pool.length)]
        pushEdge(i, target2, 'imports')
      }
    }

    // Cross-cluster calls / imports + hub edges into first 4 global service classes
    if (i % 4 === 0 && classIndices.length > 4) {
      const hub = classIndices[i % 4]
      pushEdge(i, hub, i % 8 === 0 ? 'calls' : 'imports')
    } else if (i % 5 === 0) {
      const otherCluster = (cIdx + 1 + nextInt(Math.min(4, clusterCount - 1))) % clusterCount
      const otherPool = methodIndicesByCluster[otherCluster]
      if (otherPool.length > 0) {
        pushEdge(i, otherPool[nextInt(otherPool.length)], 'calls')
      }
    }
  }

  return { nodes, edges, clusters, layoutNodes, layoutEdges }
}

describe('VibeGraph Non-FA2 20k+ Graph Engine', () => {
  it('computes 100% deterministic zero-overlap layouts for 1k, 10k, and 20k realistic code graphs', () => {
    // 1. Determinism + zero overlap on 1,000 nodes
    const g1k = generateSyntheticCodeGraph(1000)
    const runA = computeHierarchicalLayout({
      nodes: g1k.layoutNodes,
      edges: g1k.layoutEdges,
      clusters: g1k.clusters.map((c) => ({ id: c.cluster_id, label: c.label })),
    })
    const runB = computeHierarchicalLayout({
      nodes: g1k.layoutNodes,
      edges: g1k.layoutEdges,
      clusters: g1k.clusters.map((c) => ({ id: c.cluster_id, label: c.label })),
    })

    expect(runA.metrics.overlapPairs).toBe(0)
    expect(runA.metrics.minGapRatio).toBeGreaterThan(0.15)
    expect(runA.xs).toEqual(runB.xs)
    expect(runA.ys).toEqual(runB.ys)
    expect(runA.metrics.durationMs).toBeLessThan(600)

    // 2. 10,000 nodes (~32k edges) — strict 0 overlap & fast execution
    const g10k = generateSyntheticCodeGraph(10_000)
    const run10k = computeHierarchicalLayout({
      nodes: g10k.layoutNodes,
      edges: g10k.layoutEdges,
      clusters: g10k.clusters.map((c) => ({ id: c.cluster_id, label: c.label })),
    })
    expect(run10k.metrics.overlapPairs).toBe(0)
    expect(run10k.metrics.minGapRatio).toBeGreaterThan(0.08)
    expect(run10k.metrics.durationMs).toBeLessThan(2000)

    // 3. 20,000 nodes (~65k edges) — strict 0 overlap, finite coords, fast execution
    const g20k = generateSyntheticCodeGraph(20_000)
    const run20k = computeHierarchicalLayout({
      nodes: g20k.layoutNodes,
      edges: g20k.layoutEdges,
      clusters: g20k.clusters.map((c) => ({ id: c.cluster_id, label: c.label })),
    })
    expect(run20k.metrics.overlapPairs).toBe(0)
    expect(run20k.metrics.minGapRatio).toBeGreaterThan(0.08)
    expect(run20k.metrics.maxX - run20k.metrics.minX).toBeGreaterThan(2000)
    expect(run20k.metrics.maxY - run20k.metrics.minY).toBeGreaterThan(2000)
    expect(run20k.metrics.durationMs).toBeLessThan(4000)

    // Independent double-check via auditNodeOverlaps
    const independentAudit = auditNodeOverlaps(run20k.xs, run20k.ys, run20k.radii, 20_000)
    expect(independentAudit.overlapPairs).toBe(0)

    console.info(
      '[graphEngine benchmark]',
      JSON.stringify({
        '1k': {
          edges: g1k.layoutEdges.length,
          ms: runA.metrics.durationMs,
          iters: runA.metrics.iterations,
          overlaps: runA.metrics.overlapPairs,
          minGap: runA.metrics.minGapRatio,
        },
        '10k': {
          edges: g10k.layoutEdges.length,
          ms: run10k.metrics.durationMs,
          iters: run10k.metrics.iterations,
          overlaps: run10k.metrics.overlapPairs,
          minGap: run10k.metrics.minGapRatio,
        },
        '20k': {
          edges: g20k.layoutEdges.length,
          ms: run20k.metrics.durationMs,
          iters: run20k.metrics.iterations,
          overlaps: run20k.metrics.overlapPairs,
          minGap: run20k.metrics.minGapRatio,
        },
      }),
    )
  })

  it('guarantees zero overlap on adversarial dense hubs, cliques, and boundary graphs', () => {
    // 0 nodes & 1 node boundaries
    const empty = computeHierarchicalLayout({ nodes: [], edges: [] })
    expect(empty.metrics.overlapPairs).toBe(0)
    expect(empty.xs).toHaveLength(0)

    const single = computeHierarchicalLayout({
      nodes: [{ id: 'only', name: 'OnlyClass', kind: 'class', filePath: 'a.java', clusterId: 'c0' }],
      edges: [],
    })
    expect(single.metrics.overlapPairs).toBe(0)
    expect(single.xs).toHaveLength(1)

    // Adversarial 150-satellite hub + 40-node dense clique in a single cluster
    const advNodes: LayoutNodeInput[] = Array.from({ length: 190 }, (_, i) => ({
      id: `adv_${i}`,
      name: i === 0 ? 'MegaHubService' : `Method_${i}`,
      kind: i === 0 ? 'class' : 'method',
      filePath: 'src/MegaHubService.java',
      clusterId: 'single_dense_cluster',
    }))
    const advEdges: LayoutEdgeInput[] = []
    for (let i = 1; i < 150; i += 1) {
      advEdges.push({ sourceIdx: 0, targetIdx: i, kind: 'has_method' })
    }
    for (let i = 150; i < 190; i += 1) {
      for (let j = i + 1; j < 190; j += 1) {
        advEdges.push({ sourceIdx: i, targetIdx: j, kind: 'calls' })
      }
    }

    const advRes = computeHierarchicalLayout({ nodes: advNodes, edges: advEdges })
    expect(advRes.metrics.overlapPairs).toBe(0)
    expect(advRes.metrics.minGapRatio).toBeGreaterThan(0.08)
  })

  it('provides O(1) spatial hit-testing, viewport frustum culling, and live single-node drag', () => {
    const g = generateSyntheticCodeGraph(500)
    const layout = computeHierarchicalLayout({ nodes: g.layoutNodes, edges: g.layoutEdges })
    const grid = new UniformSpatialGrid()
    grid.rebuild(layout.xs, layout.ys, layout.radii, 500)

    const flags = new Uint8Array(500)
    // Exact center hit on node #42
    const hit42 = grid.hitTest(layout.xs[42], layout.ys[42], 1.0, 1.0, flags)
    expect(hit42).toBe(42)

    // Hidden node is skipped cleanly
    flags[42] = NodeStateFlag.HIDDEN
    expect(grid.hitTest(layout.xs[42], layout.ys[42], 1.0, 1.0, flags)).not.toBe(42)
    flags[42] = 0

    // Single-node drag updates spatial grid cleanly
    const farX = layout.metrics.maxX + 600
    const farY = layout.metrics.maxY + 600
    grid.moveNode(42, farX, farY)
    expect(grid.hitTest(farX, farY, 1.0, 1.0, flags)).toBe(42)

    // Frustum culling query returns only nodes inside sub-rectangle
    const visible: number[] = []
    grid.queryRect(farX - 50, farY - 50, farX + 50, farY + 50, visible, flags)
    expect(visible).toContain(42)
    expect(visible.length).toBeLessThan(10)
  })

  it('enforces bounded zoom-safe node radii (7.0-24.0 world, 1.8-28px screen) and cursor-anchored camera zoom', () => {
    // Rich star hierarchy: leaf fields ~7.0, core hubs up to 24.0
    const leafR = computeNodeWorldRadius('field', 1)
    const methodR = computeNodeWorldRadius('method', 1)
    const hubR = computeNodeWorldRadius('class', 64)
    expect(leafR).toBeCloseTo(7.0, 2)
    expect(methodR).toBeGreaterThan(leafR)
    expect(hubR).toBeGreaterThanOrEqual(20.0)
    expect(hubR).toBeLessThanOrEqual(24.0)

    // Deep zoom never balloons into 180px pancakes; overview stays visible >= 1.8px
    expect(computeScreenRadius(14, 6.0, 1.0)).toBeLessThanOrEqual(28)
    expect(computeScreenRadius(10, 0.015, 1.0)).toBeGreaterThanOrEqual(1.8)

    const cam = new GraphCamera()
    cam.setViewportSize(1440, 900)
    cam.setState({ x: 120, y: -80, zoom: 0.8 })

    const cursorX = 960
    const cursorY = 310
    const worldBefore = cam.screenToWorld(cursorX, cursorY)
    cam.zoomAtScreenPoint(1.65, cursorX, cursorY)
    const worldAfter = cam.screenToWorld(cursorX, cursorY)
    expect(Math.abs(worldAfter.x - worldBefore.x)).toBeLessThan(1e-3)
    expect(Math.abs(worldAfter.y - worldBefore.y)).toBeLessThan(1e-3)

    // Safe viewport insets shift camera center cleanly clear of right inspector
    const fitNoDock = cam.computeFitTarget(
      { minX: -500, maxX: 500, minY: -300, maxY: 300 },
      { top: 64, bottom: 48, left: 24, right: 24 },
    )
    const fitWithDock = cam.computeFitTarget(
      { minX: -500, maxX: 500, minY: -300, maxY: 300 },
      { top: 64, bottom: 48, left: 24, right: 356 },
    )
    expect(fitWithDock.x).toBeGreaterThan(fitNoDock.x)
  })

  it('formats upright dual-color edge labels cleanly across all 4 (Edge labels × Node kind) toggle states', () => {
    // 1. Both ON, target to right (+dx) -> "CALLS / Method"
    const right = buildDualEdgeLabelSpec({
      edgeKindLabel: 'CALLS',
      targetKindLabel: 'Method',
      edgeColor: '#F0646B',
      targetColor: '#3B82F6',
      dx: 120,
      dy: 30,
      showEdgeLabels: true,
      showNodeKindOnEdges: true,
    })
    expect(right).not.toBeNull()
    expect(`${right!.leftText}${right!.separator}${right!.rightText}`).toBe('CALLS / Method')
    expect(right!.leftColor).toBe('#F0646B')
    expect(right!.rightColor).toBe('#3B82F6')
    expect(right!.angleRad).toBeGreaterThanOrEqual(-Math.PI / 2)
    expect(right!.angleRad).toBeLessThanOrEqual(Math.PI / 2)

    // 2. Both ON, target to left (-dx) -> "Method / HAS_METHOD" (kind sits adjacent to target!)
    const left = buildDualEdgeLabelSpec({
      edgeKindLabel: 'HAS_METHOD',
      targetKindLabel: 'Method',
      edgeColor: '#20B28F',
      targetColor: '#3B82F6',
      dx: -120,
      dy: -40,
      showEdgeLabels: true,
      showNodeKindOnEdges: true,
    })
    expect(left).not.toBeNull()
    expect(`${left!.leftText}${left!.separator}${left!.rightText}`).toBe('Method / HAS_METHOD')
    expect(left!.leftColor).toBe('#3B82F6')
    expect(left!.rightColor).toBe('#20B28F')
    expect(left!.angleRad).toBeGreaterThanOrEqual(-Math.PI / 2)
    expect(left!.angleRad).toBeLessThanOrEqual(Math.PI / 2)

    // 3. Edge labels ON, Node kind OFF -> "IMPORTS"
    const edgeOnly = buildDualEdgeLabelSpec({
      edgeKindLabel: 'IMPORTS',
      targetKindLabel: 'Class',
      edgeColor: '#4C9AFF',
      targetColor: '#F59E0B',
      dx: 80,
      dy: 0,
      showEdgeLabels: true,
      showNodeKindOnEdges: false,
    })
    expect(edgeOnly?.leftText).toBe('IMPORTS')
    expect(edgeOnly?.separator).toBe('')
    expect(edgeOnly?.rightText).toBe('')

    // 4. Edge labels OFF, Node kind ON -> "Class"
    const kindOnly = buildDualEdgeLabelSpec({
      edgeKindLabel: 'IMPORTS',
      targetKindLabel: 'Class',
      edgeColor: '#4C9AFF',
      targetColor: '#F59E0B',
      dx: 80,
      dy: 0,
      showEdgeLabels: false,
      showNodeKindOnEdges: true,
    })
    expect(kindOnly?.leftText).toBe('Class')
    expect(kindOnly?.separator).toBe('')

    // 5. Both OFF -> null
    const none = buildDualEdgeLabelSpec({
      edgeKindLabel: 'CALLS',
      targetKindLabel: 'Method',
      edgeColor: '#F0646B',
      targetColor: '#3B82F6',
      dx: 80,
      dy: 0,
      showEdgeLabels: false,
      showNodeKindOnEdges: false,
    })
    expect(none).toBeNull()
  })

  it('evaluates 1-hop spotlight, filter masks, flows, impact depths, and highlighted Legend kinds', () => {
    const g = generateSyntheticCodeGraph(40)
    const scene = compileGraphScene(g.nodes, g.edges, g.clusters)
    const buffers = createVisualBuffers(scene.nodeCount, scene.edgeCount)

    const baseState: GraphVisualState = {
      theme: 'dark',
      colorMode: 'kind',
      selectedNodeId: scene.nodeIds[0],
      hoveredNodeId: null,
      hiddenNodeKinds: new Set(['file']),
      hiddenEdgeKinds: new Set(['imports']),
      showEdgeLabels: true,
      showNodeKindOnEdges: true,
      showCurvedEdges: true,
      showArrows: true,
      showClusterHulls: true,
      alwaysShowNodeLabels: false,
      flowPulseEnabled: false,
      nodeSizeScale: 1.0,
    }

    evaluateGraphVisualState(scene, baseState, buffers)
    expect(buffers.hasActiveSpotlight).toBe(true)
    expect((buffers.nodeFlags[0] & NodeStateFlag.SELECTED) !== 0).toBe(true)
    expect(buffers.highlightedKinds.has(scene.nodeKinds[0])).toBe(true)

    // Verify all 'file' nodes and 'imports' edges are flagged HIDDEN without mutating positions
    for (let i = 0; i < scene.nodeCount; i += 1) {
      if (scene.nodeKinds[i] === 'file') {
        expect((buffers.nodeFlags[i] & NodeStateFlag.HIDDEN) !== 0).toBe(true)
      }
    }
    for (let e = 0; e < scene.edgeCount; e += 1) {
      if (scene.edgeKinds[e] === 'imports') {
        expect((buffers.edgeFlags[e] & EdgeStateFlag.HIDDEN) !== 0).toBe(true)
      }
    }

    // Impact depth overlay highlights depth 0..2 and overrides colors cleanly
    const impactMap = new Map<string, number>([
      [scene.nodeIds[0], 0],
      [scene.nodeIds[1], 1],
      [scene.nodeIds[2], 2],
    ])
    evaluateGraphVisualState(scene, { ...baseState, impactDepthByNodeId: impactMap }, buffers)
    expect((buffers.nodeFlags[1] & NodeStateFlag.IMPACT) !== 0).toBe(true)
    expect(buffers.nodeRingStrength[0]).toBeGreaterThan(0.9)
  })

  it('mounts useGraphEngine cleanly in jsdom headless fallback and publishes window.__vibegraph_graph_qa', async () => {
    const g = generateSyntheticCodeGraph(80)
    let engineRef: ReturnType<typeof useGraphEngine> | null = null

    const Host = defineComponent({
      setup() {
        const box = ref<HTMLDivElement | null>(null)
        engineRef = useGraphEngine(box)
        return () => h('div', { ref: box, style: 'width: 800px; height: 600px;' })
      },
    })

    const wrapper = mount(Host, { attachTo: document.body })
    expect(engineRef).not.toBeNull()

    engineRef!.setGraph(g.nodes, g.edges, g.clusters)
    await flushPromises()
    // Allow microtask fallback to settle
    await new Promise((r) => setTimeout(r, 20))

    const qaMetrics = engineRef!.getMetrics()
    expect(qaMetrics.nodeCount).toBe(80)
    expect(qaMetrics.overlapPairs).toBe(0)
    expect(qaMetrics.minGapRatio).toBeGreaterThan(0.1)

    const winQa = (
      window as unknown as Record<string, { overlapPairs?: number; layoutRunning?: boolean }>
    ).__vibegraph_graph_qa
    expect(winQa).toBeDefined()
    expect(winQa.overlapPairs).toBe(0)
    expect(winQa.layoutRunning).toBe(false)
    expect(qaMetrics.layoutRunning).toBe(false)

    // Pause/resume hook (embedded iframe visibility throttling) works cleanly
    engineRef!.setPaused(true)
    engineRef!.setVisualState({
      hiddenNodeKinds: new Set(['file']),
      showEdgeLabels: true,
      showNodeKindOnEdges: false,
    })
    expect(engineRef!.getMetrics().visibleNodes).toBeLessThan(80)
    engineRef!.setPaused(false)

    wrapper.unmount()

    // Regression guard (#60/#61): never overwrite CSS-positioned (`absolute`/`fixed`/`sticky`) host to `relative`
    const styleEl = document.createElement('style')
    styleEl.textContent = '.vg-abs-stage-guard { position: absolute; inset: 0; }'
    document.head.appendChild(styleEl)

    let absHostEl: HTMLDivElement | null = null
    const AbsHost = defineComponent({
      setup() {
        const box = ref<HTMLDivElement | null>(null)
        useGraphEngine(box)
        return () =>
          h('div', {
            ref: (el) => {
              box.value = el as HTMLDivElement | null
              absHostEl = el as HTMLDivElement | null
            },
            class: 'vg-abs-stage-guard',
          })
      },
    })
    const absWrapper = mount(AbsHost, { attachTo: document.body })
    expect(absHostEl).not.toBeNull()
    expect(absHostEl!.style.position).toBe('')
    expect(window.getComputedStyle(absHostEl!).position).toBe('absolute')
    absWrapper.unmount()
    styleEl.remove()
  })

  it('handles 25,000-node / 4,696-fragmented-cluster monorepo (gitnexus pathology) with 0 overlaps & bounded macro territories', () => {
    const nodeTarget = 25_000
    const fragmentedClusters = 4_696
    const packages = ['packages/core', 'packages/cli', 'packages/web', 'packages/mcp', 'packages/parser', 'apps/studio', 'crates/engine', 'services/indexer']
    const subdirs = ['graph', 'layout', 'parser', 'query', 'store', 'ui', 'api', 'utils', 'worker', 'cache']

    const layoutNodes: LayoutNodeInput[] = new Array(nodeTarget)
    const layoutClusters: Array<{ id: string; label: string }> = new Array(fragmentedClusters)

    for (let c = 0; c < fragmentedClusters; c += 1) {
      const pkg = packages[c % packages.length]
      const sub = subdirs[Math.floor(c / packages.length) % subdirs.length]
      layoutClusters[c] = {
        id: `frag_c_${c}`,
        label: `${pkg}/${sub}/m${c}`,
      }
    }

    // Skewed real-world cluster distribution: 20 large hub clusters (~200 nodes each)
    // + 4,676 fragmented 1–8-node micro-clusters totaling 25,000 nodes
    let cursor = 0
    for (let c = 0; c < 20 && cursor < nodeTarget; c += 1) {
      const pkg = packages[c % packages.length]
      const sub = subdirs[c % subdirs.length]
      for (let m = 0; m < 200 && cursor < nodeTarget; m += 1) {
        layoutNodes[cursor] = {
          id: `gn_${cursor}`,
          name: m % 12 === 0 ? `HubClass_${c}_${m}` : `fn_${cursor}`,
          kind: m % 12 === 0 ? 'class' : m % 12 === 1 ? 'file' : 'method',
          filePath: `${pkg}/src/${sub}/Hub_${c}_${Math.floor(m / 12)}.ts`,
          clusterId: `frag_c_${c}`,
        }
        cursor += 1
      }
    }

    let cIdx = 20
    while (cursor < nodeTarget) {
      const cid = cIdx < fragmentedClusters ? cIdx : 20 + ((cursor * 37) % (fragmentedClusters - 20))
      const pkg = packages[cid % packages.length]
      const sub = subdirs[Math.floor(cid / packages.length) % subdirs.length]
      const groupSize = Math.min(nodeTarget - cursor, 1 + (cid % 7))
      for (let m = 0; m < groupSize && cursor < nodeTarget; m += 1) {
        layoutNodes[cursor] = {
          id: `gn_${cursor}`,
          name: m === 0 ? `Mod_${cid}` : `op_${cursor}`,
          kind: m === 0 ? 'file' : 'method',
          filePath: `${pkg}/src/${sub}/mod_${cid}.ts`,
          clusterId: `frag_c_${cid}`,
        }
        cursor += 1
      }
      cIdx += 1
    }

    // ~100,000 realistic intra- & cross-cluster edges
    const layoutEdges: LayoutEdgeInput[] = []
    let seed = 0x517cc1b7
    const nextRand = (max: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % max
    }
    for (let i = 0; i < nodeTarget; i += 1) {
      if (i > 0) layoutEdges.push({ sourceIdx: i, targetIdx: i - 1, kind: i % 3 === 0 ? 'has_method' : 'calls' })
      layoutEdges.push({ sourceIdx: i, targetIdx: nextRand(nodeTarget), kind: 'calls' })
      layoutEdges.push({ sourceIdx: i, targetIdx: (i + 17) % nodeTarget, kind: 'imports' })
      if (i % 2 === 0) {
        layoutEdges.push({ sourceIdx: i, targetIdx: nextRand(4000), kind: 'calls' })
      }
    }

    const res = computeHierarchicalLayout({
      nodes: layoutNodes,
      edges: layoutEdges,
      clusters: layoutClusters,
    })

    expect(res.metrics.overlapPairs).toBe(0)
    expect(res.metrics.minGapRatio).toBeGreaterThan(0.08)
    expect(res.clusterTerritories.length).toBeLessThanOrEqual(210)
    expect(res.metrics.durationMs).toBeLessThan(3500)

    const audit = auditNodeOverlaps(res.xs, res.ys, res.radii, nodeTarget)
    expect(audit.overlapPairs).toBe(0)

    console.info(
      '[graphEngine 25k/4696-cluster monorepo]',
      JSON.stringify({
        nodes: nodeTarget,
        edges: layoutEdges.length,
        inputClusters: fragmentedClusters,
        macroTerritories: res.clusterTerritories.length,
        ms: res.metrics.durationMs,
        iters: res.metrics.iterations,
        overlaps: res.metrics.overlapPairs,
        minGap: res.metrics.minGapRatio,
      }),
    )
  })

  it('renders non-selected neighbor labels without disc self-collision, unconditional Flow badges, and zoom-gated overview edge pills', () => {
    const g = generateSyntheticCodeGraph(45)
    const scene = compileGraphScene(g.nodes, g.edges, g.clusters)
    const layout = computeHierarchicalLayout({
      nodes: g.layoutNodes,
      edges: g.layoutEdges,
      clusters: g.clusters.map((c) => ({ id: c.cluster_id, label: c.label })),
    })
    scene.posX = layout.xs
    scene.posY = layout.ys
    scene.worldRadius = layout.radii
    scene.clusters = layout.clusterTerritories

    const grid = new UniformSpatialGrid()
    grid.rebuild(scene.posX, scene.posY, scene.worldRadius, scene.nodeCount)
    const buffers = createVisualBuffers(scene.nodeCount, scene.edgeCount)

    // Pick a well-connected hub node and its 1-hop neighbors
    let hubIdx = 0
    for (let i = 1; i < scene.nodeCount; i += 1) {
      if (scene.nodeDegrees[i] > scene.nodeDegrees[hubIdx]) hubIdx = i
    }
    const neighborIds: string[] = []
    for (let k = scene.adjOffset[hubIdx]; k < scene.adjOffset[hubIdx + 1]; k += 1) {
      const nbr = scene.adjNeighbor[k]
      if (!neighborIds.includes(scene.nodeIds[nbr])) neighborIds.push(scene.nodeIds[nbr])
    }
    expect(neighborIds.length).toBeGreaterThanOrEqual(3)

    const drawnTexts: string[] = []
    const mockCtx = {
      font: '',
      textAlign: 'left' as CanvasTextAlign,
      textBaseline: 'alphabetic' as CanvasTextBaseline,
      lineJoin: 'miter' as CanvasLineJoin,
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
      setTransform: () => {},
      clearRect: () => {},
      measureText: (text: string) => ({ width: text.length * 60 }),
      strokeText: () => {},
      fillText: (text: string) => {
        drawnTexts.push(text)
      },
      beginPath: () => {},
      arc: () => {},
      fill: () => {},
      stroke: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      closePath: () => {},
      save: () => {},
      translate: () => {},
      rotate: () => {},
      restore: () => {},
    } as unknown as CanvasRenderingContext2D

    const canvas = document.createElement('canvas')
    const overlay = new HiDpiLabelOverlay(canvas, mockCtx)
    overlay.resize(1440, 900, 2)

    const cam = new GraphCamera()
    cam.setViewportSize(1440, 900)
    cam.setState({ x: scene.posX[hubIdx], y: scene.posY[hubIdx], zoom: 0.9 })

    // 1. 1-hop spotlight: selected node + non-selected 1-hop neighbors MUST render without colliding
    const spotlightState: GraphVisualState = {
      theme: 'dark',
      colorMode: 'kind',
      selectedNodeId: scene.nodeIds[hubIdx],
      hoveredNodeId: null,
      hiddenNodeKinds: new Set<string>(),
      hiddenEdgeKinds: new Set<string>(),
      showEdgeLabels: true,
      showNodeKindOnEdges: true,
      showCurvedEdges: true,
      showArrows: true,
      showClusterHulls: true,
      alwaysShowNodeLabels: false,
      flowPulseEnabled: false,
      nodeSizeScale: 1.0,
    }
    evaluateGraphVisualState(scene, spotlightState, buffers)
    drawnTexts.length = 0
    const spotStats = overlay.render(scene, spotlightState, buffers, cam, grid)

    expect(spotStats.collidingLabels).toBe(0)
    expect(spotStats.visibleLabels).toBeGreaterThanOrEqual(4)
    expect(drawnTexts).toContain(scene.nodeLabels[hubIdx])
    const drawnNeighbors = neighborIds.filter((nid) => {
      const idx = scene.nodeIdToIndex.get(nid)!
      return drawnTexts.includes(scene.nodeLabels[idx])
    })
    expect(drawnNeighbors.length).toBeGreaterThanOrEqual(2)

    // 2. Active Flow: numbered step badges 1, 2, 3 MUST draw unconditionally
    const flowSteps = new Map<string, number>([
      [scene.nodeIds[hubIdx], 1],
      [neighborIds[0], 2],
      [neighborIds[1], 3],
    ])
    const flowState: GraphVisualState = {
      ...spotlightState,
      selectedNodeId: null,
      flowStepByNodeId: flowSteps,
    }
    evaluateGraphVisualState(scene, flowState, buffers)
    drawnTexts.length = 0
    const flowStats = overlay.render(scene, flowState, buffers, cam, grid)

    expect(flowStats.collidingLabels).toBe(0)
    expect(drawnTexts).toContain('1')
    expect(drawnTexts).toContain('2')
    expect(drawnTexts).toContain('3')

    // 3. Unfocused overview edge-label gating: suppressed below zoom 0.95, shown at zoom >= 0.95
    const overviewState: GraphVisualState = {
      ...spotlightState,
      selectedNodeId: null,
    }
    evaluateGraphVisualState(scene, overviewState, buffers)
    cam.setState({ x: scene.posX[hubIdx], y: scene.posY[hubIdx], zoom: 0.72 })
    const overviewLow = overlay.render(scene, overviewState, buffers, cam, grid)
    expect(overviewLow.visibleEdgeLabels).toBe(0)

    cam.setState({ x: scene.posX[hubIdx], y: scene.posY[hubIdx], zoom: 1.25 })
    const overviewZoomed = overlay.render(scene, overviewState, buffers, cam, grid)
    expect(overviewZoomed.visibleEdgeLabels).toBeGreaterThan(0)
    expect(overviewZoomed.collidingLabels).toBe(0)

    // 4. Regression guard (#92): Galaxy cluster pills NEVER inherit measureWidth's 100px ref font
    const drawnFonts: string[] = []
    const fontSpyCtx = {
      ...mockCtx,
      font: '',
      fillText: () => {
        drawnFonts.push(fontSpyCtx.font)
      },
    } as unknown as CanvasRenderingContext2D
    const galaxyOverlay = new HiDpiLabelOverlay(document.createElement('canvas'), fontSpyCtx)
    galaxyOverlay.resize(1440, 900, 2)
    scene.layoutMode = 'galaxy'
    cam.setState({ x: 0, y: 0, zoom: 0.35 })
    const galaxyStats = galaxyOverlay.render(
      scene,
      { ...overviewState, showClusterHulls: true },
      buffers,
      cam,
      grid,
    )
    expect(galaxyStats.visibleLabels).toBeGreaterThan(0)
    expect(drawnFonts.some((f) => f.includes('100px'))).toBe(false)
    expect(drawnFonts.some((f) => f.includes('11px'))).toBe(true)
  })

  it('persists deterministic layout cache entries and classifies architectural layers without graphology', async () => {
    await clearAllCachedLayouts()

    const g = generateSyntheticCodeGraph(30)
    const scene = compileGraphScene(g.nodes, g.edges, g.clusters)
    const fpA = computeGraphFingerprint(scene.nodeIds, scene.edgeKeys)
    const fpB = computeGraphFingerprint(scene.nodeIds, scene.edgeKeys)
    const fpMutated = computeGraphFingerprint([...scene.nodeIds, 'extra_node'], scene.edgeKeys)

    expect(fpA).toBe(fpB)
    expect(fpA).not.toBe(fpMutated)

    const layout = computeHierarchicalLayout({
      nodes: g.layoutNodes,
      edges: g.layoutEdges,
      clusters: g.clusters.map((c) => ({ id: c.cluster_id, label: c.label })),
    })
    await saveCachedLayout(fpA, layout)

    const loaded = await loadCachedLayout(fpA, scene.nodeCount)
    expect(loaded).not.toBeNull()
    expect(loaded!.xs).toEqual(layout.xs)
    expect(loaded!.ys).toEqual(layout.ys)
    expect(loaded!.metrics.overlapPairs).toBe(0)

    // Mismatched node count safely misses cache
    expect(await loadCachedLayout(fpA, scene.nodeCount + 1)).toBeNull()

    await deleteCachedLayout(fpA)
    expect(await loadCachedLayout(fpA, scene.nodeCount)).toBeNull()

    // Pure layerClassifier helper check
    expect(
      classifyArchitecturalLayer({
        kind: 'route',
        name: 'GET /users',
        qualified_name: 'api.GET_users',
        language: 'typescript',
        file_path: 'src/api/users.ts',
      }),
    ).toBe('ROUTE')
    expect(
      classifyArchitecturalLayer({
        kind: 'class',
        name: 'AuthService',
        qualified_name: 'app.service.AuthService',
        language: 'java',
        file_path: 'src/service/AuthService.java',
      }),
    ).toBe('SERVICE')
    expect(
      classifyArchitecturalLayer({
        kind: 'class',
        name: 'OrderRepository',
        qualified_name: 'app.repository.OrderRepository',
        language: 'java',
        file_path: 'src/repository/OrderRepository.java',
      }),
    ).toBe('REPOSITORY')
  })

  it('scales cleanly to 50,000 nodes with strict zero overlap headroom', () => {
    const nodeTarget = 50_000
    const clusterCount = 420
    const layoutNodes: LayoutNodeInput[] = new Array(nodeTarget)
    const layoutEdges: LayoutEdgeInput[] = new Array(nodeTarget * 2)

    for (let i = 0; i < nodeTarget; i += 1) {
      const c = i % clusterCount
      layoutNodes[i] = {
        id: `n50k_${i}`,
        name: i % 10 === 0 ? `Cls_${i}` : `m_${i}`,
        kind: i % 10 === 0 ? 'class' : 'method',
        filePath: `packages/mod_${c % 24}/sub_${Math.floor(c / 24)}/file_${c}.ts`,
        clusterId: `c50k_${c}`,
      }
      layoutEdges[i * 2] = { sourceIdx: i, targetIdx: (i + 1) % nodeTarget, kind: 'calls' }
      layoutEdges[i * 2 + 1] = { sourceIdx: i, targetIdx: (i + 97) % nodeTarget, kind: 'imports' }
    }

    const res = computeHierarchicalLayout({ nodes: layoutNodes, edges: layoutEdges })
    expect(res.metrics.overlapPairs).toBe(0)
    expect(res.metrics.minGapRatio).toBeGreaterThan(0.05)
    expect(res.clusterTerritories.length).toBeLessThanOrEqual(210)
    expect(res.metrics.durationMs).toBeLessThan(6000)

    const chord50k = computeChordLayout({ nodes: layoutNodes, edges: layoutEdges })
    expect(chord50k.metrics.overlapPairs).toBe(0)
    expect(chord50k.metrics.durationMs).toBeLessThan(1200)

    console.info(
      '[graphEngine 50k headroom]',
      JSON.stringify({
        nodes: nodeTarget,
        edges: layoutEdges.length,
        macroTerritories: res.clusterTerritories.length,
        organicMs: res.metrics.durationMs,
        chordMs: chord50k.metrics.durationMs,
        iters: res.metrics.iterations,
        overlaps: res.metrics.overlapPairs,
        minGap: res.metrics.minGapRatio,
        aspect:
          Math.round(
            ((res.metrics.maxX - res.metrics.minX) / Math.max(1, res.metrics.maxY - res.metrics.minY)) * 100,
          ) / 100,
      }),
    )
  })

  it('produces widescreen non-circular organic archipelago shapes and breaks stiff circular daisies', () => {
    // 1. Multi-component disconnected polyglot archipelago (13 separate language folders -> ~312 nodes)
    const langs = [
      'rust',
      'java',
      'typescript',
      'python',
      'go',
      'csharp',
      'cpp',
      'ruby',
      'kotlin',
      'swift',
      'php',
      'scala',
      'elixir',
    ]
    const polyNodes: LayoutNodeInput[] = []
    const polyEdges: LayoutEdgeInput[] = []
    const polyClusters: Array<{ id: string; label: string }> = []

    for (let l = 0; l < langs.length; l += 1) {
      const lang = langs[l]
      const cid = `lang_${lang}`
      polyClusters.push({ id: cid, label: `examples/${lang}` })
      const baseIdx = polyNodes.length
      const folderNodes = 16 + (l % 4) * 5
      for (let k = 0; k < folderNodes; k += 1) {
        const isCls = k % 6 === 0
        const isRoute = k === 1
        polyNodes.push({
          id: `${lang}_n_${k}`,
          name: isCls ? `${lang}Engine${k}` : isRoute ? `GET /${lang}` : `op_${lang}_${k}`,
          kind: isCls ? 'class' : isRoute ? 'route' : 'method',
          filePath: `examples/${lang}/src/module_${Math.floor(k / 6)}.${lang}`,
          clusterId: cid,
        })
        if (k > 0) {
          const anchor = baseIdx + k - (k % 6)
          polyEdges.push({
            sourceIdx: anchor === baseIdx + k ? baseIdx : anchor,
            targetIdx: baseIdx + k,
            kind: isCls ? 'calls' : 'has_method',
          })
        }
        if (k >= 2 && k % 3 === 0) {
          polyEdges.push({ sourceIdx: baseIdx + k, targetIdx: baseIdx + k - 1, kind: 'calls' })
        }
      }
    }

    const polyRes = computeHierarchicalLayout({
      nodes: polyNodes,
      edges: polyEdges,
      clusters: polyClusters,
    })
    const polyW = polyRes.metrics.maxX - polyRes.metrics.minX
    const polyH = polyRes.metrics.maxY - polyRes.metrics.minY
    const polyAspect = polyW / Math.max(1, polyH)
    expect(polyRes.metrics.overlapPairs).toBe(0)
    expect(polyRes.metrics.minGapRatio).toBeGreaterThan(0.15)
    // Compact asymmetric Yifan Hu constellation: strong viewport fill (~28-55% fit zoom on 1160x840)
    const polyCam = new GraphCamera()
    polyCam.setViewportSize(1160, 840)
    const fitZoomFor = (m: typeof polyRes.metrics) =>
      polyCam.computeFitTarget({ minX: m.minX, maxX: m.maxX, minY: m.minY, maxY: m.maxY }).zoom
    const organicZoom = fitZoomFor(polyRes.metrics)
    const obsidianPoly = computeObsidianLayout({ nodes: polyNodes, edges: polyEdges, clusters: polyClusters })
    const cosmographPoly = computeCosmographLayout({ nodes: polyNodes, edges: polyEdges, clusters: polyClusters })
    const galaxyPoly = computeGalaxyLayout({ nodes: polyNodes, edges: polyEdges, clusters: polyClusters })
    const radialPoly = computeRadialLayout({ nodes: polyNodes, edges: polyEdges, clusters: polyClusters })
    const obsidianZoom = fitZoomFor(obsidianPoly.metrics)
    const cosmographZoom = fitZoomFor(cosmographPoly.metrics)
    const galaxyZoom = fitZoomFor(galaxyPoly.metrics)
    const radialZoom = fitZoomFor(radialPoly.metrics)
    expect(obsidianPoly.metrics.overlapPairs).toBe(0)
    expect(cosmographPoly.metrics.overlapPairs).toBe(0)
    expect(galaxyPoly.metrics.overlapPairs).toBe(0)
    expect(radialPoly.metrics.overlapPairs).toBe(0)
    expect(organicZoom).toBeGreaterThanOrEqual(0.28)
    expect(obsidianZoom).toBeGreaterThanOrEqual(0.26)
    expect(cosmographZoom).toBeGreaterThanOrEqual(0.26)
    expect(galaxyZoom).toBeGreaterThanOrEqual(0.26)
    expect(radialZoom).toBeGreaterThanOrEqual(0.26)
    expect(polyAspect).toBeGreaterThan(1.0)
    expect(polyAspect).toBeLessThan(2.4)

    // Verify 13 disconnected language islands are NOT pinned onto 3 rigid horizontal shelf rows:
    // compute per-island Y centroids and verify at least 6 distinct vertical elevations (organic scatter)
    const islandCy: number[] = []
    let polyOffset = 0
    for (let l = 0; l < langs.length; l += 1) {
      const folderNodes = 16 + (l % 4) * 5
      let sy = 0
      for (let k = 0; k < folderNodes; k += 1) sy += polyRes.ys[polyOffset + k]
      islandCy.push(sy / folderNodes)
      polyOffset += folderNodes
    }
    const yBins = new Set(islandCy.map((cy) => Math.round(((cy - polyRes.metrics.minY) / Math.max(1, polyH)) * 10)))
    expect(yBins.size).toBeGreaterThanOrEqual(5)

    // 2. Connected architectural graph (~320 nodes, 24 clusters): organic non-meatball cosmic nebula
    const conn = generateSyntheticCodeGraph(320)
    const connRes = computeHierarchicalLayout({
      nodes: conn.layoutNodes,
      edges: conn.layoutEdges,
      clusters: conn.clusters.map((c) => ({ id: c.cluster_id, label: c.label })),
    })
    const connW = connRes.metrics.maxX - connRes.metrics.minX
    const connH = connRes.metrics.maxY - connRes.metrics.minY
    const connAspect = connW / Math.max(1, connH)
    expect(connRes.metrics.overlapPairs).toBe(0)
    expect(connRes.metrics.minGapRatio).toBeGreaterThan(0.15)
    expect(connAspect).toBeGreaterThan(0.7)
    expect(connAspect).toBeLessThan(2.5)

    // 3. Anti-daisy check: 1 class with 12 direct leaf methods MUST NOT form an equal-radius ring!
    const daisyNodes: LayoutNodeInput[] = [
      { id: 'cls_0', name: 'LedgerService', kind: 'class', filePath: 'src/service/Ledger.ts', clusterId: 'c_ledger' },
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `m_${i}`,
        name: `recordEntry_${i}`,
        kind: 'method',
        filePath: 'src/service/Ledger.ts',
        clusterId: 'c_ledger',
      })),
    ]
    const daisyEdges: LayoutEdgeInput[] = Array.from({ length: 12 }, (_, i) => ({
      sourceIdx: 0,
      targetIdx: i + 1,
      kind: 'has_method',
    }))
    const daisyRes = computeHierarchicalLayout({ nodes: daisyNodes, edges: daisyEdges })
    expect(daisyRes.metrics.overlapPairs).toBe(0)
    let minDist = Infinity
    let maxDist = 0
    for (let i = 1; i <= 12; i += 1) {
      const d = Math.hypot(daisyRes.xs[i] - daisyRes.xs[0], daisyRes.ys[i] - daisyRes.ys[0])
      if (d < minDist) minDist = d
      if (d > maxDist) maxDist = d
    }
    expect(maxDist / Math.max(1, minDist)).toBeGreaterThan(1.25)

    console.info(
      '[graphEngine archipelago shape]',
      JSON.stringify({
        polyglotNodes: polyNodes.length,
        polyglotAspect: Math.round(polyAspect * 100) / 100,
        organicZoom: Math.round(organicZoom * 1000) / 1000,
        obsidianZoom: Math.round(obsidianZoom * 1000) / 1000,
        cosmographZoom: Math.round(cosmographZoom * 1000) / 1000,
        galaxyZoom: Math.round(galaxyZoom * 1000) / 1000,
        radialZoom: Math.round(radialZoom * 1000) / 1000,
        connectedNodes: conn.layoutNodes.length,
        connectedAspect: Math.round(connAspect * 100) / 100,
        antiDaisyRadiusRatio: Math.round((maxDist / Math.max(1, minDist)) * 100) / 100,
      }),
    )
  })

  it('defaults showArrows to false, uses v12-calibrated-eight mode-keyed cache, and separates parallel edges cleanly in Straight & Curved modes', () => {
    // 1. Default visual state has NO arrowheads, showClusterHulls false for default Obsidian, and bumped v12 cache version
    expect(DEFAULT_GRAPH_VISUAL_STATE.showArrows).toBe(false)
    expect(DEFAULT_GRAPH_VISUAL_STATE.showClusterHulls).toBe(false)
    expect(LAYOUT_CACHE_VERSION).toBe('v12-calibrated-eight')
    for (const mode of ALL_GRAPH_LAYOUT_MODES) {
      expect(buildLayoutCacheKey('fp_1', mode)).toBe(`fp_1:${mode}`)
    }
    // Chord inward hierarchical bundling sweeps control point toward (0, 0)
    const chordCurv = computeChordBundledCurvature(100, 0, 0, 100, false)
    expect(chordCurv).toBeCloseTo(0.21, 2)
    expect(computeChordBundledCurvature(0, 100, 100, 0, false)).toBeCloseTo(-0.21, 2)

    // 2. Refined curvature contract: Straight = 0 for single, ±0.10 for parallel; Curved = 0.095 single, ±0.14 parallel
    expect(resolveEdgeCurvature(false, false)).toBe(0)
    expect(resolveEdgeCurvature(true, false)).toBe(PARALLEL_STRAIGHT_EDGE_CURVATURE)
    expect(PARALLEL_STRAIGHT_EDGE_CURVATURE).toBeCloseTo(0.10, 4)
    expect(resolveEdgeCurvature(false, true)).toBe(SINGLE_CURVED_EDGE_CURVATURE)
    expect(SINGLE_CURVED_EDGE_CURVATURE).toBeGreaterThanOrEqual(0.08)
    expect(SINGLE_CURVED_EDGE_CURVATURE).toBeLessThanOrEqual(0.11)
    expect(resolveEdgeCurvature(true, true)).toBe(PARALLEL_CURVED_EDGE_CURVATURE)
    expect(PARALLEL_CURVED_EDGE_CURVATURE).toBeCloseTo(0.14, 4)

    // 3. Bidirectional parallel pair (A <-> B) + single edge (C -> A) in compileGraphScene + HiDpiLabelOverlay
    const nodes: GraphNodeInput[] = [
      { id: 'n_a', name: 'record_entry', kind: 'method', file_path: 'src/ledger.py', cluster_id: 'c1' },
      { id: 'n_b', name: 'record_entry_base', kind: 'method', file_path: 'src/base.py', cluster_id: 'c1' },
      { id: 'n_c', name: 'settle_entries', kind: 'method', file_path: 'src/settle.py', cluster_id: 'c1' },
    ]
    const edges: GraphEdgeInput[] = [
      { id: 'e_ov', source_id: 'n_a', target_id: 'n_b', kind: 'OVERRIDES' },
      { id: 'e_flow', source_id: 'n_b', target_id: 'n_a', kind: 'STEP_IN_FLOW' },
      { id: 'e_calls', source_id: 'n_c', target_id: 'n_a', kind: 'CALLS' },
    ]
    const scene = compileGraphScene(nodes, edges)
    const idxA = scene.nodeIdToIndex.get('n_a')!
    const idxB = scene.nodeIdToIndex.get('n_b')!
    const idxC = scene.nodeIdToIndex.get('n_c')!
    // Wide clean screen positions so all 3 dual-color pills fit comfortably
    scene.posX[idxA] = 160
    scene.posY[idxA] = 0
    scene.posX[idxB] = -160
    scene.posY[idxB] = -120
    scene.posX[idxC] = -180
    scene.posY[idxC] = 140
    scene.worldRadius.fill(12)

    let parallelCount = 0
    let singleCount = 0
    for (let e = 0; e < scene.edgeCount; e += 1) {
      if (scene.edgeIsParallel[e] === 1) {
        parallelCount += 1
        expect(scene.edgeCurvature[e]).toBeCloseTo(0.14, 4)
      } else {
        singleCount += 1
        expect(scene.edgeCurvature[e]).toBeCloseTo(0.095, 4)
      }
    }
    expect(parallelCount).toBe(2)
    expect(singleCount).toBe(1)

    const grid = new UniformSpatialGrid()
    grid.rebuild(scene.posX, scene.posY, scene.worldRadius, scene.nodeCount)
    const buffers = createVisualBuffers(scene.nodeCount, scene.edgeCount)

    const mockCtx = {
      font: '',
      textAlign: 'left' as CanvasTextAlign,
      textBaseline: 'alphabetic' as CanvasTextBaseline,
      lineJoin: 'miter' as CanvasLineJoin,
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
      setTransform: () => {},
      clearRect: () => {},
      measureText: (text: string) => ({ width: text.length * 58 }),
      strokeText: () => {},
      fillText: () => {},
      beginPath: () => {},
      arc: () => {},
      fill: () => {},
      stroke: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      closePath: () => {},
      save: () => {},
      translate: () => {},
      rotate: () => {},
      restore: () => {},
    } as unknown as CanvasRenderingContext2D

    const overlay = new HiDpiLabelOverlay(document.createElement('canvas'), mockCtx)
    overlay.resize(1200, 800, 2)
    const cam = new GraphCamera()
    cam.setViewportSize(1200, 800)
    cam.setState({ x: 0, y: 0, zoom: 1.25 })

    // Straight mode (showCurvedEdges: false, showArrows: false): all 3 pills draw with 0 collisions!
    const straightState: GraphVisualState = {
      ...DEFAULT_GRAPH_VISUAL_STATE,
      selectedNodeId: 'n_a',
      showCurvedEdges: false,
      showArrows: false,
    }
    evaluateGraphVisualState(scene, straightState, buffers)
    const straightStats = overlay.render(scene, straightState, buffers, cam, grid)
    expect(straightStats.visibleEdgeLabels).toBe(3)
    expect(straightStats.collidingLabels).toBe(0)

    // Curved mode (showCurvedEdges: true, showArrows: false): all 3 pills draw with 0 collisions!
    const curvedState: GraphVisualState = {
      ...DEFAULT_GRAPH_VISUAL_STATE,
      selectedNodeId: 'n_a',
      showCurvedEdges: true,
      showArrows: false,
    }
    evaluateGraphVisualState(scene, curvedState, buffers)
    const curvedStats = overlay.render(scene, curvedState, buffers, cam, grid)
    expect(curvedStats.visibleEdgeLabels).toBe(3)
    expect(curvedStats.collidingLabels).toBe(0)
  })

  it('computes deterministic zero-overlap layouts across all 8 modes and switches modes live in useGraphEngine', async () => {
    await clearAllCachedLayouts()
    const g = generateSyntheticCodeGraph(420)
    const clusters = g.clusters.map((c) => ({ id: c.cluster_id, label: c.label }))
    const modes: readonly GraphLayoutMode[] = ALL_GRAPH_LAYOUT_MODES
    expect(modes).toEqual([
      'organic',
      'obsidian',
      'cosmograph',
      'galaxy',
      'radial',
      'concentric',
      'layered',
      'chord',
    ])

    const resultsByMode = new Map<GraphLayoutMode, ReturnType<typeof computeHierarchicalLayout>>()
    const timings: Record<string, number> = {}
    for (const mode of modes) {
      const a = computeHierarchicalLayout({
        nodes: g.layoutNodes,
        edges: g.layoutEdges,
        clusters,
        mode,
      })
      const b = computeHierarchicalLayout({
        nodes: g.layoutNodes,
        edges: g.layoutEdges,
        clusters,
        mode,
      })
      expect(a.metrics.overlapPairs).toBe(0)
      expect(a.metrics.minGapRatio).toBeGreaterThan(0.1)
      expect(a.xs).toEqual(b.xs)
      expect(a.ys).toEqual(b.ys)
      const audit = auditNodeOverlaps(a.xs, a.ys, a.radii, g.layoutNodes.length)
      expect(audit.overlapPairs).toBe(0)
      resultsByMode.set(mode, a)
      timings[mode] = a.metrics.durationMs
    }

    // Verify all 8 direct mode entrypoints match dispatcher identically
    expect(computeYifanHuLayout({ nodes: g.layoutNodes, edges: g.layoutEdges, clusters }).xs).toEqual(
      resultsByMode.get('organic')!.xs,
    )
    expect(computeObsidianLayout({ nodes: g.layoutNodes, edges: g.layoutEdges, clusters }).xs).toEqual(
      resultsByMode.get('obsidian')!.xs,
    )
    expect(computeCosmographLayout({ nodes: g.layoutNodes, edges: g.layoutEdges, clusters }).xs).toEqual(
      resultsByMode.get('cosmograph')!.xs,
    )
    expect(computeGalaxyLayout({ nodes: g.layoutNodes, edges: g.layoutEdges, clusters }).xs).toEqual(
      resultsByMode.get('galaxy')!.xs,
    )
    expect(computeRadialLayout({ nodes: g.layoutNodes, edges: g.layoutEdges, clusters }).xs).toEqual(
      resultsByMode.get('radial')!.xs,
    )
    expect(computeConcentricLayout({ nodes: g.layoutNodes, edges: g.layoutEdges, clusters }).xs).toEqual(
      resultsByMode.get('concentric')!.xs,
    )
    expect(computeLayeredLayout({ nodes: g.layoutNodes, edges: g.layoutEdges, clusters }).xs).toEqual(
      resultsByMode.get('layered')!.xs,
    )
    expect(computeChordLayout({ nodes: g.layoutNodes, edges: g.layoutEdges, clusters }).xs).toEqual(
      resultsByMode.get('chord')!.xs,
    )

    // Verify every pair of modes produces distinct geometries
    for (let i = 0; i < modes.length; i += 1) {
      for (let j = i + 1; j < modes.length; j += 1) {
        expect(resultsByMode.get(modes[i])!.xs).not.toEqual(resultsByMode.get(modes[j])!.xs)
      }
    }

    // Verify Concentric Rings place inner structural kinds (files/routes) closer to origin than outer methods
    const conc = resultsByMode.get('concentric')!
    let fileR = 0
    let fileN = 0
    let methodR = 0
    let methodN = 0
    for (let i = 0; i < g.layoutNodes.length; i += 1) {
      const dist = Math.hypot(conc.xs[i], conc.ys[i])
      if (g.layoutNodes[i].kind === 'file' || g.layoutNodes[i].kind === 'route') {
        fileR += dist
        fileN += 1
      } else if (g.layoutNodes[i].kind === 'method') {
        methodR += dist
        methodN += 1
      }
    }
    expect(fileR / Math.max(1, fileN)).toBeLessThan(methodR / Math.max(1, methodN))

    // Verify Layered Flow places routes strictly above classes, and classes above methods
    const lay = resultsByMode.get('layered')!
    let routeY = 0
    let routeN = 0
    let classY = 0
    let classN = 0
    let methY = 0
    let methN = 0
    for (let i = 0; i < g.layoutNodes.length; i += 1) {
      const k = g.layoutNodes[i].kind
      if (k === 'route') {
        routeY += lay.ys[i]
        routeN += 1
      } else if (k === 'class' || k === 'interface') {
        classY += lay.ys[i]
        classN += 1
      } else if (k === 'method') {
        methY += lay.ys[i]
        methN += 1
      }
    }
    expect(routeY / Math.max(1, routeN)).toBeLessThan(classY / Math.max(1, classN))
    expect(classY / Math.max(1, classN)).toBeLessThan(methY / Math.max(1, methN))

    // Verify Chord / Holten Edge Bundling keeps an open hollow interior around (0, 0),
    // generates Holten β=0.85 cubic B-spline segments, and emits outer directory radial arcs
    const chord = resultsByMode.get('chord')!
    let chordMinR = Infinity
    for (let i = 0; i < g.layoutNodes.length; i += 1) {
      const r = Math.hypot(chord.xs[i], chord.ys[i])
      if (r < chordMinR) chordMinR = r
    }
    expect(chordMinR).toBeGreaterThan(200)
    expect(chord.bundledEdgeSegments).toBeDefined()
    expect(chord.bundledEdgeSegments!.length).toBeGreaterThan(0)
    expect(chord.bundledEdgeSegments!.length % 5).toBe(0)
    // Verify bundled spline interior bends deeply inward toward center (r < 0.85 * chordMinR)
    const segs = chord.bundledEdgeSegments!
    let minInteriorR = Infinity
    for (let s = 0; s < segs.length; s += 5) {
      const mx = (segs[s] + segs[s + 2]) * 0.5
      const my = (segs[s + 1] + segs[s + 3]) * 0.5
      const r = Math.hypot(mx, my)
      if (r < minInteriorR) minInteriorR = r
    }
    expect(minInteriorR).toBeLessThan(chordMinR * 0.72)
    expect(chord.clusterTerritories.some((c) => c.startAngle !== undefined && c.endAngle !== undefined && c.outerRadius !== undefined)).toBe(true)

    // Verify Layered emits compact architectural module frame bounds (`halfW`, `halfH`)
    expect(lay.clusterTerritories.some((c) => (c.halfW ?? 0) > 0 && (c.halfH ?? 0) > 0)).toBe(true)

    // Verify Barnes-Hut quadtree handles coincident coordinates & distanceMax cutoff without NaN
    const qt = new BarnesHutQuadtree(32)
    const qx = new Float32Array([0, 0, 0, 100, 5000])
    const qy = new Float32Array([0, 0, 0, 100, 5000])
    const qw = new Float32Array([1, 1, 1, 1, 1])
    const qfx = new Float32Array(5)
    const qfy = new Float32Array(5)
    qt.build(qx, qy, qw, 5)
    qt.accumulateRepulsion(qx, qy, qw, 5, 250, 16, 1.2, qfx, qfy, 300)
    for (let i = 0; i < 5; i += 1) {
      expect(Number.isFinite(qfx[i])).toBe(true)
      expect(Number.isFinite(qfy[i])).toBe(true)
    }
    // Faraway body at (5000, 5000) is strictly beyond distanceMax = 300 -> zero repulsion force
    expect(qfx[4]).toBe(0)
    expect(qfy[4]).toBe(0)

    // Verify live mode switching across all 8 modes in useGraphEngine (default = 'obsidian') + stale hover clearing + sync LRU cache hit
    const small = generateSyntheticCodeGraph(90)
    const seenAlgorithms: string[] = []
    const hoverClears: Array<string | null> = []
    let engineRef: ReturnType<typeof useGraphEngine> | null = null
    const Host = defineComponent({
      setup() {
        const box = ref<HTMLDivElement | null>(null)
        engineRef = useGraphEngine(box, {
          onLayoutStateChange: (s) => {
            if (!s.running) seenAlgorithms.push(s.algorithm)
          },
          onNodeHover: (id) => {
            hoverClears.push(id)
          },
        })
        return () => h('div', { ref: box, style: 'width: 800px; height: 600px;' })
      },
    })
    const wrapper = mount(Host, { attachTo: document.body })
    expect(engineRef!.getLayoutMode()).toBe('obsidian')

    engineRef!.setGraph(small.nodes, small.edges, small.clusters)
    await flushPromises()
    await new Promise((r) => setTimeout(r, 20))
    expect(engineRef!.getMetrics().overlapPairs).toBe(0)
    expect(engineRef!.getMetrics().layoutMode).toBe('obsidian')
    expect(seenAlgorithms).toContain(getLayoutAlgorithmName('obsidian'))

    // Simulate stale hover before switching layout mode -> MUST emit onNodeHover(null)
    engineRef!.setVisualState({ hoveredNodeId: small.nodes[0].id })
    hoverClears.length = 0
    for (const mode of modes.filter((m) => m !== 'obsidian')) {
      engineRef!.setLayoutMode(mode)
      expect(hoverClears[hoverClears.length - 1]).toBeNull()
      await flushPromises()
      await new Promise((r) => setTimeout(r, 20))
      expect(engineRef!.getLayoutMode()).toBe(mode)
      expect(engineRef!.getMetrics().overlapPairs).toBe(0)
      expect(engineRef!.getMetrics().layoutMode).toBe(mode)
      expect(seenAlgorithms).toContain(getLayoutAlgorithmName(mode))
    }

    // Switching back to cached 'obsidian' hits in-memory LRU synchronously (< 1ms)
    engineRef!.setLayoutMode('obsidian')
    expect(engineRef!.layoutRunning.value).toBe(false)
    expect(engineRef!.getMetrics().layoutMode).toBe('obsidian')
    expect(engineRef!.getMetrics().overlapPairs).toBe(0)

    wrapper.unmount()

    console.info('[graphEngine 8-mode benchmark 420n]', JSON.stringify(timings))
  })

  it('calibrates Obsidian star radii + zoom-fade labels, Galaxy pill LOD, Radial curved leaf fans, Organic cut-bridge attraction, and Chord radial arc labels', async () => {
    // 1. Authentic Obsidian degree-scaled star radii: r = 4.8 + sqrt(deg) * 3.6 clamped [4.8..24.5]
    expect(computeObsidianNodeRadius(0)).toBeCloseTo(4.8, 3)
    expect(computeObsidianNodeRadius(1)).toBeCloseTo(8.4, 3)
    expect(computeObsidianNodeRadius(9)).toBeCloseTo(15.6, 3)
    expect(computeObsidianNodeRadius(16)).toBeCloseTo(19.2, 3)
    expect(computeObsidianNodeRadius(64)).toBeCloseTo(24.5, 3)

    // 2. Radial large leaf cluster (> 5 direct leaves like order_service.py) fans along a curved staggered polar arc (NEVER a straight line!)
    const radialNodes: LayoutNodeInput[] = [
      { id: 'root_svc', name: 'order_service.py', kind: 'file', filePath: 'py/order_service.py', clusterId: 'c_py' },
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `leaf_${i}`,
        name: `helper_${i}`,
        kind: 'function',
        filePath: 'py/order_service.py',
        clusterId: 'c_py',
      })),
    ]
    const radialEdges: LayoutEdgeInput[] = Array.from({ length: 12 }, (_, i) => ({
      sourceIdx: 0,
      targetIdx: i + 1,
      kind: 'defines',
    }))
    const radialRes = computeRadialLayout({ nodes: radialNodes, edges: radialEdges })
    expect(radialRes.metrics.overlapPairs).toBe(0)
    // Verify leaves sit on staggered concentric radii (2+ distinct radii) and curve around root (non-collinear)
    const leafRadii: number[] = []
    let maxCollinearDev = 0
    const x1 = radialRes.xs[1]
    const y1 = radialRes.ys[1]
    const xLast = radialRes.xs[12]
    const yLast = radialRes.ys[12]
    const lineLen = Math.max(1e-3, Math.hypot(xLast - x1, yLast - y1))
    for (let i = 1; i <= 12; i += 1) {
      leafRadii.push(Math.hypot(radialRes.xs[i] - radialRes.xs[0], radialRes.ys[i] - radialRes.ys[0]))
      const dev = Math.abs((xLast - x1) * (radialRes.ys[i] - y1) - (yLast - y1) * (radialRes.xs[i] - x1)) / lineLen
      if (dev > maxCollinearDev) maxCollinearDev = dev
    }
    const minLeafR = Math.min(...leafRadii)
    const maxLeafR = Math.max(...leafRadii)
    expect(maxLeafR - minLeafR).toBeGreaterThan(20)
    expect(maxCollinearDev).toBeGreaterThan(14)

    // 3. Organic cut-bridge attraction: 2 dense clusters joined by a single 1-edge bridge stay compact (no stretched noodle!)
    const bridgeNodes: LayoutNodeInput[] = []
    const bridgeEdges: LayoutEdgeInput[] = []
    for (let b = 0; b < 2; b += 1) {
      const base = b * 12
      for (let k = 0; k < 12; k += 1) {
        bridgeNodes.push({
          id: `b${b}_${k}`,
          name: k === 0 ? `ClusterHub_${b}` : `fn_${b}_${k}`,
          kind: k === 0 ? 'class' : 'method',
          filePath: `mod_${b}/service.ts`,
          clusterId: `mod_${b}`,
        })
        if (k > 0) {
          bridgeEdges.push({ sourceIdx: base, targetIdx: base + k, kind: 'has_method' })
          if (k > 1) bridgeEdges.push({ sourceIdx: base + k - 1, targetIdx: base + k, kind: 'calls' })
        }
      }
    }
    // Single structural cut-bridge between hub 0 and hub 12
    bridgeEdges.push({ sourceIdx: 0, targetIdx: 12, kind: 'calls' })
    const bridgeRes = computeYifanHuLayout({ nodes: bridgeNodes, edges: bridgeEdges })
    expect(bridgeRes.metrics.overlapPairs).toBe(0)
    const bridgeDist = Math.hypot(bridgeRes.xs[12] - bridgeRes.xs[0], bridgeRes.ys[12] - bridgeRes.ys[0])
    const totalSpan = Math.max(
      bridgeRes.metrics.maxX - bridgeRes.metrics.minX,
      bridgeRes.metrics.maxY - bridgeRes.metrics.minY,
    )
    expect(bridgeDist).toBeLessThan(totalSpan * 0.72)

    // 4. Galaxy cluster pill LOD + Obsidian zoom-fade + Chord radial arc labels in HiDpiLabelOverlay
    const g = generateSyntheticCodeGraph(240)
    const scene = compileGraphScene(g.nodes, g.edges, g.clusters)
    const buffers = createVisualBuffers(scene.nodeCount, scene.edgeCount)
    const grid = new UniformSpatialGrid()
    const cam = new GraphCamera()
    cam.setViewportSize(1440, 900)

    const recordedAlphas: number[] = []
    const drawnTexts: string[] = []
    const spyCtx = {
      font: '',
      globalAlpha: 1,
      textAlign: 'left' as CanvasTextAlign,
      textBaseline: 'alphabetic' as CanvasTextBaseline,
      lineJoin: 'miter' as CanvasLineJoin,
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
      setTransform: () => {},
      clearRect: () => {},
      measureText: (text: string) => ({ width: text.length * 56 }),
      strokeText: () => {},
      fillText: (text: string) => {
        drawnTexts.push(text)
        recordedAlphas.push(spyCtx.globalAlpha)
      },
      beginPath: () => {},
      arc: () => {},
      fill: () => {},
      stroke: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      closePath: () => {},
      save: () => {},
      translate: () => {},
      rotate: () => {},
      restore: () => {},
    } as unknown as CanvasRenderingContext2D

    const overlay = new HiDpiLabelOverlay(document.createElement('canvas'), spyCtx)
    overlay.resize(1440, 900, 2)

    // 4a. Galaxy overview LOD: <= 16 prominent cluster pills (all memberCount >= 6) with 0 collisions
    const galLayout = computeGalaxyLayout({
      nodes: g.layoutNodes,
      edges: g.layoutEdges,
      clusters: g.clusters.map((c) => ({ id: c.cluster_id, label: c.label })),
    })
    scene.posX = galLayout.xs
    scene.posY = galLayout.ys
    scene.worldRadius = galLayout.radii
    scene.clusters = galLayout.clusterTerritories
    scene.layoutMode = 'galaxy'
    grid.rebuild(scene.posX, scene.posY, scene.worldRadius, scene.nodeCount)
    const overviewState: GraphVisualState = { ...DEFAULT_GRAPH_VISUAL_STATE, showClusterHulls: true }
    evaluateGraphVisualState(scene, overviewState, buffers)
    cam.setState({ x: 0, y: 0, zoom: 0.35 })
    drawnTexts.length = 0
    const galOverview = overlay.render(scene, overviewState, buffers, cam, grid)
    expect(galOverview.collidingLabels).toBe(0)
    const galPillTexts = drawnTexts.filter((t) => t.includes(' · '))
    expect(galPillTexts.length).toBeGreaterThan(0)
    expect(galPillTexts.length).toBeLessThanOrEqual(16)
    for (const pt of galPillTexts) {
      const cnt = Number(pt.split(' · ').pop())
      expect(cnt).toBeGreaterThanOrEqual(6)
    }

    // 4b. Obsidian zoom-fade overview labels (0.45..1.0) + crisp 1.0 hover spotlight
    const obsLayout = computeObsidianLayout({
      nodes: g.layoutNodes,
      edges: g.layoutEdges,
      clusters: g.clusters.map((c) => ({ id: c.cluster_id, label: c.label })),
    })
    scene.posX = obsLayout.xs
    scene.posY = obsLayout.ys
    scene.worldRadius = obsLayout.radii
    scene.clusters = obsLayout.clusterTerritories
    scene.layoutMode = 'obsidian'
    grid.rebuild(scene.posX, scene.posY, scene.worldRadius, scene.nodeCount)
    evaluateGraphVisualState(scene, overviewState, buffers)
    cam.setState({ x: 0, y: 0, zoom: 0.34 })
    drawnTexts.length = 0
    recordedAlphas.length = 0
    const obsOverview = overlay.render(scene, overviewState, buffers, cam, grid)
    expect(obsOverview.collidingLabels).toBe(0)
    expect(obsOverview.visibleLabels).toBeGreaterThan(0)
    expect(recordedAlphas.some((a) => a >= 0.44 && a < 0.75)).toBe(true)

    // Hovering a node illuminates it + neighbors at full 1.0 opacity
    const hoverState: GraphVisualState = { ...overviewState, hoveredNodeId: scene.nodeIds[0] }
    evaluateGraphVisualState(scene, hoverState, buffers)
    recordedAlphas.length = 0
    const obsHover = overlay.render(scene, hoverState, buffers, cam, grid)
    expect(obsHover.collidingLabels).toBe(0)
    expect(recordedAlphas.every((a) => a === 1)).toBe(true)

    // 4c. Chord radial perimeter directory arc labels render cleanly with 0 collisions,
    //     NEVER expose raw `cluster_<hex>` hashes, and use 24-segment silky Holten splines
    const rootHashNodes: LayoutNodeInput[] = [
      { id: 'r1', name: 'docA', kind: 'file', filePath: 'README.md', clusterId: 'cluster_13bb5345fc' },
      { id: 'r2', name: 'docB', kind: 'function', filePath: 'README.md', clusterId: 'cluster_13bb5345fc' },
      { id: 'm1', name: 'manifest', kind: 'file', filePath: 'expected_manifest.json', clusterId: 'cluster_6e3c9a7919' },
      { id: 'm2', name: 'maxEntry', kind: 'field', filePath: 'expected_manifest.json', clusterId: 'cluster_6e3c9a7919' },
      { id: 'm3', name: 'minEntry', kind: 'field', filePath: 'expected_manifest.json', clusterId: 'cluster_6e3c9a7919' },
      { id: 'j1', name: 'OrderCtrl', kind: 'class', filePath: 'java/OrderController.java', clusterId: 'cluster_aabbcc1122' },
      { id: 'j2', name: 'checkout', kind: 'method', filePath: 'java/OrderController.java', clusterId: 'cluster_aabbcc1122' },
      { id: 's1', name: 'Signer', kind: 'struct', filePath: 'rs/checkout.rs', clusterId: 'cluster_ddeeff3344' },
    ]
    const rootHashEdges: LayoutEdgeInput[] = [
      { sourceIdx: 0, targetIdx: 1, kind: 'defines' },
      { sourceIdx: 2, targetIdx: 3, kind: 'defines' },
      { sourceIdx: 2, targetIdx: 4, kind: 'defines' },
      { sourceIdx: 5, targetIdx: 6, kind: 'has_method' },
      { sourceIdx: 5, targetIdx: 7, kind: 'calls' },
      { sourceIdx: 2, targetIdx: 5, kind: 'imports' },
    ]
    const rootHashChord = computeChordLayout({ nodes: rootHashNodes, edges: rootHashEdges })
    expect(rootHashChord.metrics.overlapPairs).toBe(0)
    expect(rootHashChord.bundledEdgeSegments?.length).toBe(rootHashEdges.length * 24 * 5)
    for (const ct of rootHashChord.clusterTerritories) {
      expect(ct.label).not.toMatch(/^cluster_[0-9a-f]{6,}$/i)
      expect(ct.label.length).toBeLessThanOrEqual(16)
    }
    const rootHashLayered = computeLayeredLayout({ nodes: rootHashNodes, edges: rootHashEdges })
    expect(rootHashLayered.metrics.overlapPairs).toBe(0)
    expect(rootHashLayered.clusterTerritories.length).toBeGreaterThan(0)
    for (const ct of rootHashLayered.clusterTerritories) {
      expect(ct.label).not.toMatch(/^cluster_[0-9a-f]{6,}$/i)
      expect(ct.label.length).toBeLessThanOrEqual(16)
    }

    const chordLayout = computeChordLayout({
      nodes: g.layoutNodes,
      edges: g.layoutEdges,
      clusters: g.clusters.map((c) => ({ id: c.cluster_id, label: c.label })),
    })
    scene.posX = chordLayout.xs
    scene.posY = chordLayout.ys
    scene.worldRadius = chordLayout.radii
    scene.clusters = chordLayout.clusterTerritories
    scene.bundledEdgeSegments = chordLayout.bundledEdgeSegments
    scene.layoutMode = 'chord'
    grid.rebuild(scene.posX, scene.posY, scene.worldRadius, scene.nodeCount)
    evaluateGraphVisualState(scene, overviewState, buffers)
    const chordFit = cam.computeFitTarget(
      {
        minX: chordLayout.metrics.minX,
        maxX: chordLayout.metrics.maxX,
        minY: chordLayout.metrics.minY,
        maxY: chordLayout.metrics.maxY,
      },
      { top: 68, bottom: 56, left: 24, right: 24 },
      1.34,
    )
    cam.setState(chordFit)
    drawnTexts.length = 0
    const chordStats = overlay.render(scene, overviewState, buffers, cam, grid)
    expect(chordStats.collidingLabels).toBe(0)
    expect(chordStats.visibleLabels).toBeGreaterThan(0)
    expect(drawnTexts.some((t) => t.includes(' · '))).toBe(true)

    // Cache round-trip preserves bundledEdgeSegments cleanly
    await clearAllCachedLayouts()
    const chordFp = computeGraphFingerprint(scene.nodeIds, scene.edgeKeys, 'chord')
    await saveCachedLayout(chordFp, chordLayout)
    const hydratedChord = await loadCachedLayout(chordFp, scene.nodeCount)
    expect(hydratedChord?.bundledEdgeSegments).toEqual(chordLayout.bundledEdgeSegments)
  })

  it('fits selection and hover highlight rings flush to the node perimeter at every zoom level', () => {
    // WebGL2 SDF shader must hug r seamlessly (no floating detached gap or separated second ring)
    expect(NODE_FRAG_SHADER).toContain('float innerEdge = max(0.0, r - innerOverlap);')
    expect(NODE_FRAG_SHADER).toContain('float outerEdge = r + ringW;')
    expect(NODE_FRAG_SHADER).not.toContain('float innerR = r + gap;')
    expect(NODE_FRAG_SHADER).not.toContain('float outerR = innerR +')
    expect(NODE_VERT_SHADER).toContain('float ringPad = a_state.x > 0.01 ? clamp(')

    // Canvas2D fallback must likewise keep ring inner edge <= r across tiny..deep zoom levels
    const zooms = [0.12, 0.35, 1.0, 2.5, 5.0]
    for (const zoom of zooms) {
      const cam = new GraphCamera()
      cam.setViewportSize(1200, 800)
      cam.setState({ x: 0, y: 0, zoom })

      const arcs: Array<{ radius: number; lineWidth: number; isStroke: boolean }> = []
      let lastArcR = 0
      const mockCtx = {
        lineWidth: 1,
        fillStyle: '',
        strokeStyle: '',
        setTransform() {},
        fillRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        arc(_x: number, _y: number, radius: number) {
          lastArcR = radius
        },
        fill() {
          arcs.push({ radius: lastArcR, lineWidth: mockCtx.lineWidth, isStroke: false })
        },
        stroke() {
          arcs.push({ radius: lastArcR, lineWidth: mockCtx.lineWidth, isStroke: true })
        },
      } as unknown as CanvasRenderingContext2D

      const fgNodes = new Float32Array(NODE_STRIDE)
      fgNodes[0] = 0
      fgNodes[1] = 0
      fgNodes[2] = 14 // worldRadius
      fgNodes[3] = 0.94
      fgNodes[4] = 0.33
      fgNodes[5] = 0.31
      fgNodes[6] = 1.0
      fgNodes[7] = 1.0 // selected ringStrength
      fgNodes[8] = 1.12 // emphasis

      drawCanvas2dFallback(mockCtx, 1200, 800, 2, cam, DEFAULT_GRAPH_VISUAL_STATE, {
        bgEdges: new Float32Array(0),
        bgEdgeCount: 0,
        bgNodes: new Float32Array(0),
        bgNodeCount: 0,
        fgEdges: new Float32Array(0),
        fgEdgeCount: 0,
        fgNodes,
        fgNodeCount: 1,
      })

      const disc = arcs.find((a) => !a.isStroke)
      const ring = arcs.find((a) => a.isStroke)
      expect(disc).toBeDefined()
      expect(ring).toBeDefined()
      const ringInnerEdge = ring!.radius - ring!.lineWidth * 0.5
      // Ring inner edge must touch/overlap disc rim (zero floating gap)
      expect(ringInnerEdge).toBeLessThanOrEqual(disc!.radius)
      expect(ringInnerEdge).toBeGreaterThanOrEqual(disc!.radius - 1.0)
      expect(ring!.lineWidth).toBeGreaterThanOrEqual(1.1)
      expect(ring!.lineWidth).toBeLessThanOrEqual(2.5)
    }
  })

  it('renders frameless dual-color edge labels (0 pill boxes) and uses GPU uniform dimming + memoized visual state', () => {
    // 1. GPU spotlight dimming uniforms present on both edge and node vertex shaders
    expect(EDGE_VERT_SHADER).toContain('uniform float u_dimBlend;')
    expect(EDGE_VERT_SHADER).toContain('uniform vec3 u_dimTargetRgb;')
    expect(EDGE_VERT_SHADER).toContain('uniform float u_alphaScale;')
    expect(NODE_VERT_SHADER).toContain('uniform float u_dimBlend;')
    expect(NODE_VERT_SHADER).toContain('uniform vec3 u_dimTargetRgb;')
    expect(NODE_VERT_SHADER).toContain('uniform float u_alphaScale;')

    // 2. Frameless edge labels draw zero pill rectangles (fill/stroke) and use crisp halo strokeText + fillText
    const nodes: GraphNodeInput[] = [
      { id: 'f1', name: 'CheckoutController.cs', kind: 'file', file_path: 'cs/CheckoutController.cs', language: 'csharp' },
      { id: 'c1', name: 'TaxCheckoutController', kind: 'class', file_path: 'cs/CheckoutController.cs', language: 'csharp' },
      { id: 'm1', name: 'CalculateBatch', kind: 'method', file_path: 'cs/CheckoutController.cs', language: 'csharp' },
    ]
    const edges: GraphEdgeInput[] = [
      { id: 'e1', source_id: 'f1', target_id: 'c1', kind: 'defines' },
      { id: 'e2', source_id: 'c1', target_id: 'm1', kind: 'contains' },
      { id: 'e3', source_id: 'f1', target_id: 'm1', kind: 'defines' },
    ]
    const scene = compileGraphScene(nodes, edges)
    scene.posX.set([0, 260, -240])
    scene.posY.set([-180, 140, 180])
    scene.worldRadius.set([16, 15, 14])
    const grid = new UniformSpatialGrid()
    grid.rebuild(scene.posX, scene.posY, scene.worldRadius, scene.nodeCount)

    const buffers = createVisualBuffers(scene.nodeCount, scene.edgeCount)
    const state = {
      ...DEFAULT_GRAPH_VISUAL_STATE,
      theme: 'light' as const,
      selectedNodeId: 'm1',
      showEdgeLabels: true,
      showNodeKindOnEdges: true,
    }
    evaluateGraphVisualState(scene, state, buffers)
    expect(buffers.fgEdgeCount).toBe(2)
    expect(buffers.cachedNodeColorKey).toContain('light|kind|3')

    // Re-evaluating hover keeps cached color keys intact (0 hex reparsing)
    const prevKey = buffers.cachedNodeColorKey
    evaluateGraphVisualState(scene, { ...state, hoveredNodeId: 'c1' }, buffers)
    expect(buffers.cachedNodeColorKey).toBe(prevKey)

    let shapeFills = 0
    let shapeStrokes = 0
    const strokedTexts: string[] = []
    const filledTexts: string[] = []
    const mockCtx = {
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'miter',
      globalAlpha: 1,
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      closePath() {},
      arc() {},
      fill() {
        shapeFills += 1
      },
      stroke() {
        shapeStrokes += 1
      },
      measureText(t: string) {
        return { width: t.length * 60 }
      },
      strokeText(t: string) {
        strokedTexts.push(t)
      },
      fillText(t: string) {
        filledTexts.push(t)
      },
    } as unknown as CanvasRenderingContext2D

    const cam = new GraphCamera()
    cam.setViewportSize(1280, 800)
    cam.setState({ x: 0, y: 0, zoom: 1.4 })
    const overlay = new HiDpiLabelOverlay(document.createElement('canvas'), mockCtx)
    overlay.resize(1280, 800, 2)
    const stats = overlay.render(scene, state, buffers, cam, grid)

    expect(stats.visibleEdgeLabels).toBeGreaterThanOrEqual(2)
    expect(stats.collidingLabels).toBe(0)
    // ZERO pill box fills or strokes drawn for edge labels!
    expect(shapeFills).toBe(0)
    expect(shapeStrokes).toBe(0)
    expect(strokedTexts.some((t) => t === 'DEFINES' || t === 'CONTAINS')).toBe(true)
    expect(filledTexts.some((t) => t === 'Method')).toBe(true)
  })
})
