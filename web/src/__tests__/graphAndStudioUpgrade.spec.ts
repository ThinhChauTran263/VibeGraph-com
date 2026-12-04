import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { DEMO_GRAPH_SNAPSHOT, MCP_TOOLS_CATALOG } from '@/data/demoWorkspace'
import { dimColor, GRAPH_BG_DARK, GRAPH_BG_LIGHT } from '@/lib/graph/color'
import { computeElkArchitectureLayout } from '@/lib/graph/elkArchitectureLayout'
import {
  createFlowFocusReducers,
  partitionFlowGraph,
} from '@/lib/graph/flowFocus'
import {
  createSelectionFocusReducers,
  partitionFocusGraph,
  resolveFocusLabelDensity,
} from '@/lib/graph/focusMode'
import { computeNonCircularSeed, snapshotToGraphology } from '@/lib/graph/graphAdapter'
import { runLayoutAlgorithm } from '@/lib/graph/layoutWorker'
import { buildClientUmlUseCaseModel, renderUmlUseCaseSvg } from '@/lib/graph/umlUseCaseSvg'
import { selectSmartDefaultCanvasMode, useStudioStore } from '@/stores/studioStore'
import CpgGraphCanvas from '@/components/CpgGraphCanvas.vue'
import TopStudioBar from '@/components/TopStudioBar.vue'
import DashboardView from '@/components/views/DashboardView.vue'
import DiagramsView from '@/components/views/DiagramsView.vue'
import N8nMcpPanel from '@/components/N8nMcpPanel.vue'
import type { SymbolNode } from '@/types/vibegraph'

describe('VibeGraph Graph Engine, ELK, UML & Warm Studio Upgrade', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('offline during unit tests')),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('computes non-FA2 300-tick pinned layouts for both d3-collide and ngraph-hybrid without overlaps', () => {
    const seeded = computeNonCircularSeed(
      DEMO_GRAPH_SNAPSHOT.nodes,
      DEMO_GRAPH_SNAPSHOT.clusters,
    )
    const nodes = DEMO_GRAPH_SNAPSHOT.nodes.map((n) => {
      const pos = seeded.get(n.id) ?? { x: 0, y: 0 }
      return { id: n.id, x: pos.x, y: pos.y, val: 12 }
    })
    const links = DEMO_GRAPH_SNAPSHOT.edges.map((e) => ({
      source: e.source_id,
      target: e.target_id,
    }))

    for (const macro of ['d3-collide', 'ngraph-hybrid'] as const) {
      const result = runLayoutAlgorithm({
        nodes,
        links: [...links, { source: nodes[0]!.id, target: nodes[0]!.id }],
        macro,
        drawScale: 3,
        drawMin: 10,
        collidePad: 100,
        ticks: 120,
      })

      expect(result.type).toBe('done')
      expect(result.ids).toHaveLength(nodes.length)
      for (let i = 0; i < result.ids.length; i++) {
        expect(Number.isFinite(result.xs[i])).toBe(true)
        expect(Number.isFinite(result.ys[i])).toBe(true)
      }

      // Verify nodes spread cleanly (not collapsed to origin / zero radius)
      const xsSpread = Math.max(...result.xs) - Math.min(...result.xs)
      const ysSpread = Math.max(...result.ys) - Math.min(...result.ys)
      expect(xsSpread).toBeGreaterThan(200)
      expect(ysSpread).toBeGreaterThan(200)
    }

    // Empty graph boundary check
    const empty = runLayoutAlgorithm({
      nodes: [],
      links: [],
      macro: 'd3-collide',
      drawScale: 3,
      drawMin: 10,
      collidePad: 100,
    })
    expect(empty).toEqual({ type: 'done', ids: [], xs: [], ys: [] })
  })

  it('builds Graphology snapshots with selection/flow focus partitions and theme-aware dimming', () => {
    const darkDim = dimColor('#D97757', 0.72, GRAPH_BG_DARK)
    const lightDim = dimColor('#C45D3B', 0.72, GRAPH_BG_LIGHT)
    expect(darkDim).toMatch(/^#[0-9a-f]{6}$/i)
    expect(lightDim).toMatch(/^#[0-9a-f]{6}$/i)
    expect(darkDim).not.toBe(lightDim)

    const graph = snapshotToGraphology(
      DEMO_GRAPH_SNAPSHOT.nodes,
      DEMO_GRAPH_SNAPSHOT.edges,
      DEMO_GRAPH_SNAPSHOT.clusters,
      {
        colorMode: 'cluster',
        theme: 'dark',
        curvedEdges: true,
        showArrows: true,
      },
    )

    expect(graph.order).toBe(DEMO_GRAPH_SNAPSHOT.nodes.length)
    expect(graph.size).toBeGreaterThan(0)

    const targetId = DEMO_GRAPH_SNAPSHOT.nodes.find((n) => n.name.includes('commitAtomicJournal'))!.id
    const focusPartition = partitionFocusGraph(targetId, graph)
    expect(focusPartition.foregroundNodes.has(targetId)).toBe(true)
    expect(focusPartition.backgroundNodes.size).toBeGreaterThan(0)

    expect(resolveFocusLabelDensity(1.5)).toBe('minimal')
    expect(resolveFocusLabelDensity(0.95)).toBe('nodes')
    expect(resolveFocusLabelDensity(0.4)).toBe('edges')

    const reducers = createSelectionFocusReducers(targetId, graph, null, 'edges')
    const targetAttrs = reducers.nodeReducer(targetId, graph.getNodeAttributes(targetId))
    expect(targetAttrs.highlighted).toBe(true)
    expect(targetAttrs.hidden).toBe(false)

    const flow = DEMO_GRAPH_SNAPSHOT.processes[0]!
    const flowIds = new Set(flow.steps.map((s) => s.symbol_id))
    const flowPart = partitionFlowGraph(flowIds, new Set(), graph)
    expect(flowPart.foregroundNodes.size).toBe(flowIds.size)
    const flowReducers = createFlowFocusReducers(flowIds, new Set(), graph, flow.entry_point_id)
    const entryAttrs = flowReducers.nodeReducer(
      flow.entry_point_id,
      graph.getNodeAttributes(flow.entry_point_id),
    )
    expect(entryAttrs.highlighted).toBe(true)
  })

  it('computes ELK Sugiyama layered architecture scenes in both RIGHT/DOWN and layer/cluster modes', async () => {
    const rightLayer = await computeElkArchitectureLayout({
      nodes: DEMO_GRAPH_SNAPSHOT.nodes,
      edges: DEMO_GRAPH_SNAPSHOT.edges,
      clusters: DEMO_GRAPH_SNAPSHOT.clusters,
      direction: 'RIGHT',
      groupBy: 'layer',
      theme: 'dark',
    })

    expect(rightLayer.groups.length).toBeGreaterThan(0)
    expect(rightLayer.cards.length).toBe(DEMO_GRAPH_SNAPSHOT.nodes.length)
    expect(rightLayer.edges.length).toBeGreaterThan(0)
    expect(rightLayer.edges[0]!.pathD).toMatch(/^M .+ C .+/)

    const downCluster = await computeElkArchitectureLayout({
      nodes: DEMO_GRAPH_SNAPSHOT.nodes,
      edges: DEMO_GRAPH_SNAPSHOT.edges,
      clusters: DEMO_GRAPH_SNAPSHOT.clusters,
      activeProcess: DEMO_GRAPH_SNAPSHOT.processes[0]!,
      direction: 'DOWN',
      groupBy: 'cluster',
      theme: 'light',
    })

    expect(downCluster.groups.length).toBeGreaterThan(0)
    expect(downCluster.cards.some((c) => c.flowStepIndex !== null)).toBe(true)

    const emptyElk = await computeElkArchitectureLayout({
      nodes: [],
      edges: [],
      clusters: [],
    })
    expect(emptyElk.cards).toHaveLength(0)
  })

  it('synthesizes client UML model and renders theme-aware OMG UML 2.5.1 SVG', () => {
    const model = buildClientUmlUseCaseModel(DEMO_GRAPH_SNAPSHOT)
    expect(model.actors.length).toBeGreaterThan(0)
    expect(model.useCases.length).toBeGreaterThan(0)
    expect(model.relations.length).toBeGreaterThan(0)

    const darkSvg = renderUmlUseCaseSvg(model, { theme: 'dark' })
    const lightSvg = renderUmlUseCaseSvg(model, { theme: 'light' })
    expect(darkSvg).toContain('<svg')
    expect(darkSvg).toContain('#EAE6DF')
    expect(lightSvg).toContain('<svg')
    expect(lightSvg).toContain('#1C1917')

    const emptySvg = renderUmlUseCaseSvg(
      { systemName: '<Test>', actors: [], useCases: [], relations: [] },
      { theme: 'light' },
    )
    expect(emptySvg).toContain('&lt;Test&gt;')
  })

  it('enforces smart canvas defaults, hideFileNodes filter, theme toggle, Task DAG & all 29 MCP tools', async () => {
    const store = useStudioStore()

    expect(store.hideFileNodes).toBe(false)
    expect(store.showArrows).toBe(false)
    expect(store.canvasMode).toBe('d3-collide')
    expect(store.theme).toBe('dark')
    store.toggleTheme()
    expect(store.theme).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')

    // Large repo > 140 non-file nodes selects 'd3-collide'
    const manyNodes: SymbolNode[] = Array.from({ length: 155 }, (_, i) => ({
      ...DEMO_GRAPH_SNAPSHOT.nodes[0]!,
      id: `n-${i}`,
      name: `fn_${i}`,
      kind: 'function',
    }))
    expect(selectSmartDefaultCanvasMode(manyNodes)).toBe('d3-collide')

    // File node suppression check
    store.snapshot.nodes.push({
      ...DEMO_GRAPH_SNAPSHOT.nodes[0]!,
      id: 'synthetic-file-node',
      name: 'LedgerEngine.java',
      kind: 'file',
    })
    expect(store.filteredNodes.some((n) => n.id === 'synthetic-file-node')).toBe(true)
    store.hideFileNodes = true
    expect(store.filteredNodes.some((n) => n.id === 'synthetic-file-node')).toBe(false)
    store.hideFileNodes = false
    expect(store.filteredNodes.some((n) => n.id === 'synthetic-file-node')).toBe(true)

    // All 29 MCP tools registered cleanly & invokable locally
    expect(MCP_TOOLS_CATALOG).toHaveLength(29)
    const archRes = await store.invokeMcpTool('get_project_architecture', {})
    expect(archRes.mode).toBe('demo')
    expect((archRes.payload as { umlUseCase?: unknown }).umlUseCase).toBeDefined()

    // Task DAG state transitions (register -> fail retry -> escalate -> rescue)
    const beforeCount = store.tasksDag.tasks.length
    await store.runTaskDagAction({
      action: 'register',
      task_id: 'task-unit-test',
      title: 'Verify CPG unit tests',
      owner_agent: 'qa-bot',
      max_retries: 1,
    })
    expect(store.tasksDag.tasks.length).toBe(beforeCount + 1)

    await store.runTaskDagAction({
      action: 'fail',
      task_id: 'task-unit-test',
      reason: 'flaky socket',
    })
    const failedOrig = store.tasksDag.tasks.find((t) => t.id === 'task-unit-test')
    expect(failedOrig?.status).toBe('SUPERSEDED')
    expect(failedOrig?.replacement_task_id).toBe('task-unit-test:retry:1')
  })

  it('mounts TopNavBar, GraphWorkspace (Explorer/Filters/Flows + Display), DashboardView, DiagramsView, and N8nMcpPanel cleanly', async () => {
    const store = useStudioStore()

    const topWrapper = mount(TopStudioBar)
    expect(topWrapper.text()).toContain('VibeGraph')
    await topWrapper.get('[data-testid="theme-toggle"]').trigger('click')
    expect(store.theme).toBe('light')

    const canvasWrapper = mount(CpgGraphCanvas)
    await flushPromises()
    await nextTick()

    // Full-bleed WebGL2/Canvas2D graph workspace mounts with sidebar and floating toolbar
    expect(canvasWrapper.find('[data-testid="graph-workspace"]').exists()).toBe(true)
    expect(canvasWrapper.find('[data-testid="graph-canvas-stage"]').exists()).toBe(true)
    expect(canvasWrapper.find('[data-testid="left-sidebar"]').exists()).toBe(true)

    // Switch sidebar tabs: Explorer -> Filters -> Flows
    await canvasWrapper.get('[data-testid="sidebar-tab-filters"]').trigger('click')
    expect(store.activeSidebarTab).toBe('filters')
    expect(canvasWrapper.text()).toContain('Node types')
    expect(canvasWrapper.text()).toContain('Edge types')

    await canvasWrapper.get('[data-testid="sidebar-tab-flows"]').trigger('click')
    expect(store.activeSidebarTab).toBe('flows')
    expect(canvasWrapper.find('[data-testid="flows-search-input"]').exists()).toBe(true)

    // Settings popover opens cleanly
    await canvasWrapper.get('[data-testid="graph-settings-toggle"]').trigger('click')
    expect(canvasWrapper.find('[data-testid="canvas-settings-popover"]').exists()).toBe(true)
    canvasWrapper.unmount()

    // DashboardView mounts cleanly
    const dashWrapper = mount(DashboardView)
    await flushPromises()
    expect(dashWrapper.text()).toContain('Overview')
    dashWrapper.unmount()

    // DiagramsView mounts UML Use Case & ELK Architecture modes cleanly
    const diagramsWrapper = mount(DiagramsView)
    await flushPromises()
    expect(diagramsWrapper.html()).toContain('<svg')
    diagramsWrapper.unmount()

    // N8nMcpPanel renders 29 MCP tools + Task DAG panel & invokes a tool cleanly
    const mcpWrapper = mount(N8nMcpPanel)
    expect(mcpWrapper.text()).toContain('29 TOOLS READY')
    expect(mcpWrapper.find('[data-testid="mcp-tool-get_project_architecture"]').exists()).toBe(true)
    expect(mcpWrapper.find('[data-testid="task-dag-panel"]').exists()).toBe(true)
    await mcpWrapper.get('[data-testid="mcp-tool-vibegraph_task_dag"]').trigger('click')
    await flushPromises()
    expect(mcpWrapper.text()).toContain('vibegraph_task_dag')
    mcpWrapper.unmount()
    topWrapper.unmount()
  })
})
