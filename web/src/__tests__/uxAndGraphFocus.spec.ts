import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { DEMO_GRAPH_SNAPSHOT } from '@/data/demoWorkspace'
import {
  createGlobalOverviewReducers,
  createNodeSetFocusReducers,
  createSelectionFocusReducers,
} from '@/lib/graph/focusMode'
import { snapshotToGraphology } from '@/lib/graph/graphAdapter'
import { renderUmlUseCaseSvg } from '@/lib/graph/umlUseCaseSvg'
import { applyEmbedCssVars, parseEmbedDeepLink } from '@/lib/embedBridge'
import { resolveSafeApiBaseParam } from '@/services/vgApi'
import { useStudioStore } from '@/stores/studioStore'
import VgSelect from '@/components/ui/VgSelect.vue'
import TopStudioBar from '@/components/TopStudioBar.vue'
import LeftExplorerRail from '@/components/LeftExplorerRail.vue'
import RightInspectorDock from '@/components/RightInspectorDock.vue'
import CpgGraphCanvas from '@/components/CpgGraphCanvas.vue'
import CanvasSettingsPopover from '@/components/CanvasSettingsPopover.vue'
import CodeViewerModal from '@/components/inspector/CodeViewerModal.vue'
import NodeDetailCard from '@/components/inspector/NodeDetailCard.vue'
import ImpactAnalysisCard from '@/components/inspector/ImpactAnalysisCard.vue'
import FiltersPanel from '@/components/sidebar/FiltersPanel.vue'
import ExplorerPanel from '@/components/sidebar/ExplorerPanel.vue'
import DashboardView from '@/components/views/DashboardView.vue'
import DiagramsView from '@/components/views/DiagramsView.vue'
import BlastRadiusLabView from '@/components/BlastRadiusLabView.vue'
import PolyglotMatrixView from '@/components/PolyglotMatrixView.vue'
import N8nMcpPanel from '@/components/N8nMcpPanel.vue'
import App from '@/App.vue'

describe('UX Polish, Zoom Label Visibility, Focus Exit & Custom Controls', () => {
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

  it('reveals neighbor and overview node labels when zoomed in', () => {
    const graph = snapshotToGraphology(
      DEMO_GRAPH_SNAPSHOT.nodes,
      DEMO_GRAPH_SNAPSHOT.edges,
      DEMO_GRAPH_SNAPSHOT.clusters,
      { colorMode: 'cluster', theme: 'dark' },
    )
    const targetId = DEMO_GRAPH_SNAPSHOT.nodes.find((n) => n.name.includes('commitAtomicJournal'))!.id
    const neighborId = graph.neighbors(targetId)[0]!

    // Minimal zoom out: neighbor defers label to threshold
    const minimalReducers = createSelectionFocusReducers(targetId, graph, null, 'minimal')
    expect(minimalReducers.nodeReducer(neighborId, graph.getNodeAttributes(neighborId)).forceLabel).toBe(
      false,
    )

    // Zoomed in ('nodes' / 'edges'): direct neighbors force labels ON
    const nodesReducers = createSelectionFocusReducers(targetId, graph, null, 'nodes')
    expect(nodesReducers.nodeReducer(neighborId, graph.getNodeAttributes(neighborId)).forceLabel).toBe(
      true,
    )

    // Node-set (cluster/blast radius) zoomed in: all foreground nodes force labels ON
    const focusSet = new Set([targetId, neighborId])
    const setReducers = createNodeSetFocusReducers(focusSet, graph, targetId, true, true)
    expect(setReducers.nodeReducer(neighborId, graph.getNodeAttributes(neighborId)).forceLabel).toBe(
      true,
    )

    // Global overview zoomed in past threshold: every node forces labels ON
    const globalZoomReducers = createGlobalOverviewReducers({
      graph,
      forceNodeLabels: true,
      forceEdgeLabels: true,
      theme: 'dark',
    })
    expect(
      globalZoomReducers.nodeReducer(neighborId, graph.getNodeAttributes(neighborId)).forceLabel,
    ).toBe(true)

    // Global overview hover highlights hovered node + neighbors
    const hoverReducers = createGlobalOverviewReducers({
      graph,
      forceNodeLabels: false,
      forceEdgeLabels: false,
      hoveredNodeId: targetId,
      theme: 'dark',
    })
    expect(hoverReducers.nodeReducer(targetId, graph.getNodeAttributes(targetId)).highlighted).toBe(true)
    expect(hoverReducers.nodeReducer(neighborId, graph.getNodeAttributes(neighborId)).forceLabel).toBe(
      true,
    )
  })

  it('does not trap live boot in hardcoded highlight and exits focus cleanly on clear/Escape', async () => {
    const store = useStudioStore()
    const origFetch = globalThis.fetch

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/v1/health')) {
        return new Response(
          JSON.stringify({ status: 'ok', version: '2.0.0', repos: ['repo-a', 'repo-b'] }),
          { status: 200 },
        )
      }
      if (url.includes('/api/v1/graph')) {
        return new Response(JSON.stringify({ ...DEMO_GRAPH_SNAPSHOT, repo_id: 'repo-a' }), {
          status: 200,
        })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }) as typeof fetch

    try {
      await store.bootstrap()
      expect(store.connectionMode).toBe('live')
      expect(store.selectedNodeId).toBeNull()
      expect(store.canvasFocusActive).toBe(false)

      // Switching to Ego mode when nothing selected auto-picks a hub symbol
      store.setGraphScope('local')
      expect(store.graphScope).toBe('local')
      expect(store.selectedNodeId).not.toBeNull()
      expect(store.canvasFocusActive).toBe(true)

      // Exiting selection restores global view and clears highlight completely
      store.clearSelection()
      expect(store.selectedNodeId).toBeNull()
      expect(store.canvasFocusActive).toBe(false)
      expect(store.graphScope).toBe('global')
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('exits focus via canvas Escape key, flow Exit button, Inspector close button, and supports CodeViewerModal', async () => {
    const store = useStudioStore()
    const canvasWrapper = mount(CpgGraphCanvas, { attachTo: document.body })
    const dockWrapper = mount(RightInspectorDock)
    const codeModalWrapper = mount(CodeViewerModal, { attachTo: document.body })
    await flushPromises()
    await nextTick()

    // Initially unfocused: no focus banner and right inspector stays hidden until selection
    expect(canvasWrapper.find('[data-testid="active-focus-pill"]').exists()).toBe(false)
    expect(dockWrapper.find('[data-testid="right-inspector-stack"]').exists()).toBe(false)

    // Independent Edge labels and Node kind toggles work cleanly
    expect(store.showEdgeLabels).toBe(true)
    expect(store.showNodeKindOnEdges).toBe(true)
    await canvasWrapper.get('[data-testid="toggle-edge-labels"]').trigger('click')
    expect(store.showEdgeLabels).toBe(false)
    await canvasWrapper.get('[data-testid="toggle-node-kind"]').trigger('click')
    expect(store.showNodeKindOnEdges).toBe(false)

    // Select a symbol -> right inspector opens with Node detail + Blast radius cards
    const node = DEMO_GRAPH_SNAPSHOT.nodes[0]!
    await store.selectNode(node.id, false)
    await flushPromises()
    await nextTick()

    expect(dockWrapper.find('[data-testid="node-detail-card"]').exists()).toBe(true)
    expect(dockWrapper.find('[data-testid="impact-analysis-card"]').exists()).toBe(true)
    expect(dockWrapper.find('[data-testid="close-inspector-btn"]').exists()).toBe(true)

    // Clicking "View source code" opens CodeViewerModal and Escape closes ONLY the modal
    await dockWrapper.get('[data-testid="view-source-btn"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(store.sourceViewerNode?.file_path).toBe(node.file_path)
    const codeModalEl = document.body.querySelector('[data-testid="code-viewer-modal"]')
    expect(codeModalEl).not.toBeNull()
    expect(codeModalEl?.className).toContain('bg-transparent')
    expect(codeModalEl?.className).not.toContain('backdrop-blur')
    expect(codeModalEl?.className).not.toContain('bg-[#05070B]')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(store.sourceViewerNode).toBeNull()
    expect(store.selectedNodeId).toBe(node.id)

    // Pressing Escape again clears selection and hides inspector
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(store.selectedNodeId).toBeNull()
    expect(store.canvasFocusActive).toBe(false)
    expect(dockWrapper.find('[data-testid="right-inspector-stack"]').exists()).toBe(false)

    // Re-select and exit via Inspector close button
    await store.selectNode(node.id, false)
    await flushPromises()
    await nextTick()
    await dockWrapper.get('[data-testid="close-inspector-btn"]').trigger('click')
    await nextTick()
    expect(store.selectedNodeId).toBeNull()
    expect(dockWrapper.find('[data-testid="right-inspector-stack"]').exists()).toBe(false)

    // Activate a Flow -> focus pill & FlowDetailCard appear, Exit button clears flow
    const firstFlow = store.unifiedFlows[0]!
    store.selectFlow(firstFlow)
    await nextTick()
    expect(canvasWrapper.find('[data-testid="active-focus-pill"]').exists()).toBe(true)
    expect(dockWrapper.find('[data-testid="flow-detail-card"]').exists()).toBe(true)
    await canvasWrapper.get('[data-testid="exit-focus-button"]').trigger('click')
    await nextTick()
    expect(store.activeFlowId).toBeNull()
    expect(canvasWrapper.find('[data-testid="active-focus-pill"]').exists()).toBe(false)

    // Keyboard [ and ] toggle sidebars cleanly
    expect(store.leftRailOpen).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[' }))
    expect(store.leftRailOpen).toBe(false)
    store.rightDockOpen = true
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ']' }))
    expect(store.rightDockOpen).toBe(false)

    codeModalWrapper.unmount()
    canvasWrapper.unmount()
    dockWrapper.unmount()
  })

  it('provides searchable keyboard-navigable VgSelect and zero native select elements across views', async () => {
    const selectWrapper = mount(VgSelect, {
      props: {
        modelValue: 'a',
        searchable: true,
        options: [
          { value: 'a', label: 'AlphaController', badge: 'JV', hint: 'src/Alpha.java' },
          { value: 'b', label: 'BetaGateway', badge: 'RS', hint: 'src/beta.rs' },
        ],
      },
      attachTo: document.body,
    })

    await selectWrapper.get('button[role="combobox"]').trigger('click')
    await nextTick()
    const input = document.body.querySelector('input[placeholder="Filter options..."]') as HTMLInputElement
    expect(input).not.toBeNull()
    input.value = 'Beta'
    input.dispatchEvent(new Event('input'))
    await nextTick()

    const optionBtn = document.body.querySelector('button[role="option"]') as HTMLButtonElement
    expect(optionBtn.textContent).toContain('BetaGateway')
    optionBtn.click()
    await nextTick()
    expect(selectWrapper.emitted('update:modelValue')?.[0]).toEqual(['b'])
    selectWrapper.unmount()

    // Ensure zero native <select> elements in all main studio components
    for (const Comp of [
      TopStudioBar,
      LeftExplorerRail,
      RightInspectorDock,
      CpgGraphCanvas,
      DashboardView,
      DiagramsView,
      BlastRadiusLabView,
      N8nMcpPanel,
    ]) {
      const w = mount(Comp)
      expect(w.findAll('select')).toHaveLength(0)
      w.unmount()
    }
  })

  it('respects layered Escape priority across VgSelect, Settings popover, and canvas focus', async () => {
    const store = useStudioStore()
    const canvasWrapper = mount(CpgGraphCanvas, { attachTo: document.body })
    const selectWrapper = mount(VgSelect, {
      props: {
        modelValue: 'a',
        options: [
          { value: 'a', label: 'Option A' },
          { value: 'b', label: 'Option B' },
        ],
      },
      attachTo: document.body,
    })
    await flushPromises()
    await nextTick()

    const node = DEMO_GRAPH_SNAPSHOT.nodes[0]!
    await store.selectNode(node.id, false)
    await nextTick()
    expect(store.canvasFocusActive).toBe(true)

    // 1. Open VgSelect and press Escape -> closes VgSelect ONLY, preserves canvas focus
    await selectWrapper.get('button[role="combobox"]').trigger('click')
    await nextTick()
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(store.canvasFocusActive).toBe(true)

    // 2. Open Settings popover and press Escape -> closes Settings ONLY, preserves canvas focus
    await canvasWrapper.get('[data-testid="graph-settings-toggle"]').trigger('click')
    await nextTick()
    expect(canvasWrapper.find('[data-testid="canvas-settings-popover"]').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(canvasWrapper.find('[data-testid="canvas-settings-popover"]').exists()).toBe(false)
    expect(store.canvasFocusActive).toBe(true)

    // 3. Press Escape again -> clears canvas focus
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(store.canvasFocusActive).toBe(false)
    expect(store.selectedNodeId).toBeNull()

    selectWrapper.unmount()
    canvasWrapper.unmount()
  })

  it('clears conflicting cluster spotlight when selecting an external symbol and keeps Blast Lab passive on mount', async () => {
    const store = useStudioStore()
    const cluster = DEMO_GRAPH_SNAPSHOT.clusters[0]!
    store.focusCluster(cluster.cluster_id)
    expect(store.activeClusterId).toBe(cluster.cluster_id)

    const outsideNode = DEMO_GRAPH_SNAPSHOT.nodes.find((n) => !cluster.member_ids.includes(n.id))!
    await store.selectNode(outsideNode.id, false)
    expect(store.activeClusterId).toBeNull()
    expect(store.selectedNodeId).toBe(outsideNode.id)

    // Clearing all focus resets both selection and overlays
    store.focusCluster(cluster.cluster_id)
    store.clearAllFocus()
    expect(store.activeClusterId).toBeNull()
    expect(store.selectedNodeId).toBeNull()
    expect(store.canvasFocusActive).toBe(false)

    // Mounting BlastRadiusLabView does NOT clobber canvasFocusActive or produce raw backtick UI strings
    const lab = mount(BlastRadiusLabView)
    await flushPromises()
    await nextTick()
    expect(store.canvasFocusActive).toBe(false)
    expect(store.impactReport?.target).not.toBe('')
    lab.unmount()

    // Multi-column OMG UML layout avoids skinny skyscraper aspect ratio for >24 use cases
    const largeUml = renderUmlUseCaseSvg(
      {
        systemName: 'polyglot-showcase',
        actors: [{ id: 'a1', name: 'API Consumer', confidence: 0.9 }],
        useCases: Array.from({ length: 30 }, (_, i) => ({
          id: `uc-${i}`,
          name: `POST /api/v1/resource/${i}`,
          domain: 'ROUTE',
          source: `Route${i}`,
          confidence: 0.9,
        })),
        relations: Array.from({ length: 30 }, (_, i) => ({
          from: 'a1',
          to: `uc-${i}`,
          type: 'association',
          confidence: 0.9,
        })),
      },
      { theme: 'dark' },
    )
    const widthMatch = /width="(\d+)"/.exec(largeUml)
    const heightMatch = /height="(\d+)"/.exec(largeUml)
    expect(Number(widthMatch?.[1] ?? 0)).toBeGreaterThan(800)
    expect(Number(heightMatch?.[1] ?? 9999)).toBeLessThan(1400)

    // No raw markdown backtick artifacts in settings/polyglot UI text & clean Straight|Curved edge controls
    expect(store.showArrows).toBe(false)
    const settingsWrapper = mount(CanvasSettingsPopover, { props: { availableKinds: ['method'] } })
    expect(settingsWrapper.text()).not.toContain('`')
    expect(settingsWrapper.find('[data-testid="edge-style-straight"]').exists()).toBe(true)
    expect(settingsWrapper.find('[data-testid="edge-style-curved"]').exists()).toBe(true)
    await settingsWrapper.get('[data-testid="edge-style-straight"]').trigger('click')
    expect(store.showCurvedEdges).toBe(false)
    await settingsWrapper.get('[data-testid="edge-style-curved"]').trigger('click')
    expect(store.showCurvedEdges).toBe(true)
    const arrowsInput = settingsWrapper.get('[data-testid="toggle-show-arrows"]').element as HTMLInputElement
    expect(arrowsInput.checked).toBe(false)
    settingsWrapper.unmount()

    const polyglotWrapper = mount(PolyglotMatrixView)
    expect(polyglotWrapper.text()).not.toContain('`.scm`')
    polyglotWrapper.unmount()
  })

  it('enforces app-wide present-only zero-clutter rules across Explorer, Filters, Inspector, Dashboard, Diagrams, Blast Lab, Ops, and Footer', async () => {
    const store = useStudioStore()

    // Single-language minimal repo with 0 edges, 0 clusters, 0 flows, 0 warnings, PDG disabled
    store.snapshot = {
      repo_id: 'clean-java-app',
      nodes: [
        {
          id: 'n1',
          name: 'OrderService',
          qualified_name: 'com.acme.OrderService',
          kind: 'class',
          language: 'java',
          file_path: 'src/main/java/com/acme/OrderService.java',
          start_line: 0,
          end_line: 0,
          is_exported: false,
          metadata: { emptyKey: '', zeroKey: '0', falseKey: 'false' },
        },
      ],
      edges: [],
      clusters: [],
      processes: [],
      language_breakdown: { java: 1, cobol: 0 },
    }
    store.explorerData = {
      repo_id: 'clean-java-app',
      file_count: 1,
      files: [{ file_path: 'src/main/java/com/acme/OrderService.java', language: 'java', symbol_count: 0 }],
      node_counts_by_kind: { class: 1, method: 0 },
      edge_counts_by_kind: { calls: 0 },
    }
    store.repoInfos = [
      {
        repo_id: 'clean-java-app',
        node_count: 1,
        edge_count: 0,
        files_count: 1,
        cluster_count: 0,
        process_count: 0,
        status: 'READY',
        languages: { java: 1 },
      },
    ]
    store.pdgOverview = {
      enabled: false,
      taint_model_version: '2.0',
      functions: [],
      taint_findings: [],
      sanitizer_kills: [],
      stats: {
        functions_analyzed: 0,
        basic_blocks: 0,
        cfg_edges: 0,
        cdg_edges: 0,
        reaching_def_edges: 0,
        taint_findings: 0,
        sanitizer_kills: 0,
      },
    }
    store.sseEvents = []
    store.tasksDag = { tasks: [], events: [] }
    store.umlDiagramModel = {
      systemName: 'clean-java-app',
      actors: [{ id: 'a1', name: 'Client', confidence: 0.9 }],
      useCases: [{ id: 'uc1', name: 'Create Order', domain: 'Orders', confidence: 0.9 }],
      relations: [{ from: 'a1', to: 'uc1', type: 'association', confidence: 0.9 }],
      views: [
        {
          viewType: 'domain',
          title: 'Orders',
          actors: [{ id: 'a1', name: 'Client', confidence: 0.9 }],
          useCases: [{ id: 'uc1', name: 'Create Order', domain: 'Orders', confidence: 0.9 }],
          relations: [{ from: 'a1', to: 'uc1', type: 'association', confidence: 0.9 }],
        },
      ],
      warnings: [],
    }

    // 1. Explorer preserves root project folder + exact nested src > main > java > com > acme and hides 0 count badge
    const expWrapper = mount(ExplorerPanel)
    expect(expWrapper.text()).toContain('clean-java-app')
    expect(expWrapper.text()).toContain('src')
    expect(expWrapper.text()).toContain('main')
    expect(expWrapper.text()).toContain('java')
    expect(expWrapper.text()).toContain('OrderService.java')
    expect(expWrapper.text()).not.toContain('src/main')
    expWrapper.unmount()

    // 2. Filters hides language dropdown for <=1 language and omits 0-count types
    const filtersWrapper = mount(FiltersPanel)
    expect(filtersWrapper.find('[data-testid="filters-language-select"]').exists()).toBe(false)
    expect(filtersWrapper.text()).toContain('Class')
    expect(filtersWrapper.text()).not.toContain('Method')
    expect(filtersWrapper.text()).not.toContain('Edge types')
    filtersWrapper.unmount()

    // 3. PolyglotMatrix hides 0-count languages & empty Cross-Language Bridges section
    const polyWrapper = mount(PolyglotMatrixView)
    expect(polyWrapper.find('[data-testid="lang-card-java"]').exists()).toBe(true)
    expect(polyWrapper.find('[data-testid="lang-card-cobol"]').exists()).toBe(false)
    expect(polyWrapper.find('[data-testid="cross-language-bridges-section"]').exists()).toBe(false)
    expect(polyWrapper.text()).not.toContain('0 rels')
    polyWrapper.unmount()

    // 4. Dashboard telemetry omits 0-count metrics (edges, clusters, flows)
    const dashWrapper = mount(DashboardView)
    expect(dashWrapper.find('[data-testid="telemetry-metric-nodes"]').exists()).toBe(true)
    expect(dashWrapper.find('[data-testid="telemetry-metric-edges"]').exists()).toBe(false)
    expect(dashWrapper.find('[data-testid="telemetry-metric-clusters"]').exists()).toBe(false)
    expect(dashWrapper.find('[data-testid="telemetry-metric-flows"]').exists()).toBe(false)
    dashWrapper.unmount()

    // 5. NodeDetailCard skips exported: false / 0 lines and hides empty Incoming / Outgoing / Flows
    store.selectedNodeId = 'n1'
    const nodeCard = mount(NodeDetailCard)
    expect(nodeCard.text()).not.toContain('exported')
    expect(nodeCard.text()).not.toContain('startLine')
    expect(nodeCard.text()).not.toContain('Incoming')
    expect(nodeCard.text()).not.toContain('Outgoing')
    expect(nodeCard.find('[data-testid="node-participating-flows"]').exists()).toBe(false)
    nodeCard.unmount()

    // 6. ImpactAnalysisCard skips empty depth buckets (0 items) and 0-count metric boxes
    store.impactReport = {
      repo_id: 'clean-java-app',
      target: 'OrderService',
      target_symbols: [store.snapshot.nodes[0]!],
      direction: 'upstream',
      max_depth: 2,
      risk_level: 'LOW',
      risk_score: 0,
      blast_radius_count: 0,
      affected_files: [],
      affected_processes: [],
      affected_clusters: [],
      by_depth: { '1': [], '2': [] },
      summary: 'No dependents affected.',
    }
    const impactCard = mount(ImpactAnalysisCard)
    expect(impactCard.text()).not.toContain('d=1 · Will break')
    expect(impactCard.text()).not.toContain('Direct')
    impactCard.unmount()

    // 7. BlastRadiusLabView renders single understated PDG notice (no 0 funcs / 0 CDG / 0 DFG tiles)
    const labWrapper = mount(BlastRadiusLabView)
    expect(labWrapper.find('[data-testid="pdg-disabled-notice"]').exists()).toBe(true)
    expect(labWrapper.text()).not.toContain('0 funcs')
    expect(labWrapper.text()).not.toContain('0 CDG')
    expect(labWrapper.text()).not.toContain('0 taint findings')
    labWrapper.unmount()

    // 8. DiagramsView hides Notes (0) and hides views selector when <= 1 view
    const diagWrapper = mount(DiagramsView)
    expect(diagWrapper.find('[data-testid="uml-notes-btn"]').exists()).toBe(false)
    expect(diagWrapper.find('[data-testid="uml-views-selector"]').exists()).toBe(false)
    diagWrapper.unmount()

    // 9. N8nMcpPanel hides 0 EVENTS / 0 TASKS tile and empty queues
    const opsWrapper = mount(N8nMcpPanel)
    expect(opsWrapper.find('[data-testid="ops-activity-tile"]').exists()).toBe(false)
    expect(opsWrapper.find('[data-testid="sse-events-feed"]').exists()).toBe(false)
    expect(opsWrapper.find('[data-testid="dag-audit-stream"]').exists()).toBe(false)
    opsWrapper.unmount()

    // 10. App footer hides 0 clusters / 0 flows / 0 edges
    const appWrapper = mount(App)
    const footerText = appWrapper.get('[data-testid="studio-status-footer"]').text()
    expect(footerText).not.toContain('0 clusters')
    expect(footerText).not.toContain('0 flows')
    expect(footerText).not.toContain('0 edges')
    appWrapper.unmount()
  })

  it('validates safe same-origin api_base, parses embed deep-links, sanitizes CSS overrides, and renders embed chrome', async () => {
    expect(resolveSafeApiBaseParam('/vibegraph-api')).toBe('/vibegraph-api')
    expect(resolveSafeApiBaseParam('/vibegraph-api/')).toBe('/vibegraph-api')
    expect(resolveSafeApiBaseParam('https://evil.example/api')).toBeNull()
    expect(resolveSafeApiBaseParam('//evil.example/api')).toBeNull()
    expect(resolveSafeApiBaseParam('/a/../b')).toBeNull()

    const parsed = parseEmbedDeepLink(
      '?embed=1&chrome=minimal&theme=light&api_base=/vibegraph-api&repo=demo&view=graph&node=LedgerEngine&depth=3&direction=both',
    )
    expect(parsed.embed).toBe(true)
    expect(parsed.chrome).toBe('minimal')
    expect(parsed.theme).toBe('light')
    expect(parsed.apiBase).toBe('/vibegraph-api')
    expect(parsed.repo).toBe('demo')
    expect(parsed.view).toBe('graph')
    expect(parsed.node).toBe('LedgerEngine')
    expect(parsed.depth).toBe(3)
    expect(parsed.direction).toBe('both')

    applyEmbedCssVars({
      '--vg-bg-canvas': '#0c0d11',
      '--vg-accent': 'url(javascript:alert(1))',
    })
    expect(document.documentElement.style.getPropertyValue('--vg-bg-canvas')).toBe('#0c0d11')
    expect(document.documentElement.style.getPropertyValue('--vg-accent')).toBe('')
    document.documentElement.style.removeProperty('--vg-bg-canvas')

    const store = useStudioStore()
    store.embedMode = true
    store.embedChrome = 'minimal'
    const topWrapper = mount(TopStudioBar)
    expect(topWrapper.find('[data-testid="embed-minimal-bar"]').exists()).toBe(true)
    expect(topWrapper.find('[data-testid="nav-dashboard"]').exists()).toBe(false)
    topWrapper.unmount()

    await store.selectNode(DEMO_GRAPH_SNAPSHOT.nodes[0]!.id, false)
    await flushPromises()
    const dockWrapper = mount(RightInspectorDock)
    expect(dockWrapper.find('[data-testid="embed-open-editor-btn"]').exists()).toBe(true)
    expect(dockWrapper.find('[data-testid="embed-ask-ai-btn"]').exists()).toBe(true)
    dockWrapper.unmount()
  })

  it('defaults graphLayoutMode to obsidian with cluster hulls off and switches all 8 grouped presets via toolbar picker, L hotkey, and CanvasSettingsPopover', async () => {
    const store = useStudioStore()
    expect(store.graphLayoutMode).toBe('obsidian')
    expect(store.showClusterHulls).toBe(false)

    const canvasWrapper = mount(CpgGraphCanvas, { attachTo: document.body })
    await flushPromises()
    await nextTick()

    const trigger = canvasWrapper.get('[data-testid="layout-picker-trigger"]')
    expect(trigger.text()).toContain('Obsidian')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(
      (window as unknown as { __vibegraph_graph_qa?: { layoutMode?: string } }).__vibegraph_graph_qa
        ?.layoutMode,
    ).toBe('obsidian')

    // Open <Teleport> layout picker popover and verify both group headings + all 8 modes in order
    await trigger.trigger('click')
    await nextTick()
    const popover = document.body.querySelector('[data-testid="layout-picker-popover"]')
    expect(popover).not.toBeNull()
    expect(popover?.textContent).toContain('Organic & Physics')
    expect(popover?.textContent).toContain('Structural & Geometric')
    expect(popover?.textContent).toContain('Obsidian')
    expect(popover?.textContent).toContain('Cohesive Verlet star-constellation (Default)')
    expect(popover?.textContent).toContain('Galaxy')
    expect(popover?.textContent).toContain('Community star-systems & halos')
    expect(popover?.textContent).toContain('Cosmograph')
    expect(popover?.textContent).toContain('Glowing additive filament nebula')
    expect(popover?.textContent).toContain('Yifan Hu (sfdp)')
    expect(popover?.textContent).toContain('Multilevel Gephi-style archipelago')
    expect(popover?.textContent).toContain('Edge Bundling')
    expect(popover?.textContent).toContain('Hierarchical B-spline bundles (β=0.85)')
    expect(popover?.textContent).not.toContain('Chord Ring')
    expect(popover?.textContent).toContain('Radial Tree')
    expect(popover?.textContent).toContain('Concentric Rings')
    expect(popover?.textContent).toContain('Layered Flow')
    expect(popover?.textContent).toContain('Module-grouped architectural tiers')

    const optionIds = Array.from(
      popover!.querySelectorAll<HTMLButtonElement>('button[role="option"]'),
    ).map((el) => el.dataset.testid)
    expect(optionIds).toEqual([
      'layout-picker-option-obsidian',
      'layout-picker-option-galaxy',
      'layout-picker-option-cosmograph',
      'layout-picker-option-organic',
      'layout-picker-option-chord',
      'layout-picker-option-radial',
      'layout-picker-option-concentric',
      'layout-picker-option-layered',
    ])

    // Switching from default Obsidian to Edge Bundling keeps hulls off & clears stale hover
    store.hoveredNodeId = DEMO_GRAPH_SNAPSHOT.nodes[0]!.id
    store.hoveredRelation = {
      edgeId: 'stale-edge',
      counterpartNodeId: DEMO_GRAPH_SNAPSHOT.nodes[1]!.id,
    }
    const chordOpt = document.body.querySelector(
      '[data-testid="layout-picker-option-chord"]',
    ) as HTMLButtonElement
    chordOpt.click()
    await nextTick()
    expect(store.graphLayoutMode).toBe('chord')
    expect(store.showClusterHulls).toBe(false)
    expect(store.hoveredNodeId).toBeNull()
    expect(store.hoveredRelation).toBeNull()
    expect(trigger.text()).toContain('Bundling')
    expect(document.body.querySelector('[data-testid="layout-picker-popover"]')).toBeNull()
    expect(
      (window as unknown as { __vibegraph_graph_qa?: { layoutMode?: string } }).__vibegraph_graph_qa
        ?.layoutMode,
    ).toBe('chord')

    // Switching to Galaxy via popover enables soft cluster halos automatically
    await trigger.trigger('click')
    await nextTick()
    ;(
      document.body.querySelector(
        '[data-testid="layout-picker-option-galaxy"]',
      ) as HTMLButtonElement
    ).click()
    await nextTick()
    expect(store.graphLayoutMode).toBe('galaxy')
    expect(store.showClusterHulls).toBe(true)
    expect(trigger.text()).toContain('Galaxy')

    // Switching away to Cosmograph restores auto-enabled cluster hulls to false
    await trigger.trigger('click')
    await nextTick()
    ;(
      document.body.querySelector(
        '[data-testid="layout-picker-option-cosmograph"]',
      ) as HTMLButtonElement
    ).click()
    await nextTick()
    expect(store.graphLayoutMode).toBe('cosmograph')
    expect(store.showClusterHulls).toBe(false)
    expect(trigger.text()).toContain('Cosmograph')

    // Manual hull preference outside Galaxy is preserved across a Galaxy round-trip
    store.showClusterHulls = true
    store.setGraphLayoutMode('galaxy')
    expect(store.showClusterHulls).toBe(true)
    store.setGraphLayoutMode('radial')
    expect(store.showClusterHulls).toBe(true)
    store.showClusterHulls = false

    // Escape closes layout picker without clearing active node focus
    await store.selectNode(DEMO_GRAPH_SNAPSHOT.nodes[0]!.id, false)
    await nextTick()
    await trigger.trigger('click')
    await nextTick()
    expect(document.body.querySelector('[data-testid="layout-picker-popover"]')).not.toBeNull()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(document.body.querySelector('[data-testid="layout-picker-popover"]')).toBeNull()
    expect(store.selectedNodeId).toBe(DEMO_GRAPH_SNAPSHOT.nodes[0]!.id)

    // Hotkey L cycles cleanly through all 8 modes starting from Obsidian in catalog order
    store.setGraphLayoutMode('obsidian')
    expect(store.showClusterHulls).toBe(false)
    const expectedCycle = [
      'galaxy',
      'cosmograph',
      'organic',
      'chord',
      'radial',
      'concentric',
      'layered',
      'obsidian',
    ] as const
    for (const expectedMode of expectedCycle) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
      await nextTick()
      expect(store.graphLayoutMode).toBe(expectedMode)
      expect(store.showClusterHulls).toBe(expectedMode === 'galaxy')
    }

    canvasWrapper.unmount()

    // CanvasSettingsPopover renders all 8 synced presets under the 2 headings with Obsidian active
    const settingsWrapper = mount(CanvasSettingsPopover, { props: { availableKinds: ['class', 'method'] } })
    expect(settingsWrapper.text()).toContain('Organic & Physics')
    expect(settingsWrapper.text()).toContain('Structural & Geometric')
    expect(settingsWrapper.get('[data-testid="layout-mode-obsidian"]').attributes('aria-pressed')).toBe(
      'true',
    )
    const chordSettingsBtn = settingsWrapper.get('[data-testid="layout-mode-chord"]')
    expect(chordSettingsBtn.text()).toContain('Bundling')
    expect(chordSettingsBtn.attributes('title')).toContain('Edge Bundling')
    expect(chordSettingsBtn.attributes('title')).toContain('β=0.85')

    const allModes = [
      'obsidian',
      'galaxy',
      'cosmograph',
      'organic',
      'chord',
      'radial',
      'concentric',
      'layered',
    ] as const
    for (const mode of allModes) {
      const btn = settingsWrapper.get(`[data-testid="layout-mode-${mode}"]`)
      await btn.trigger('click')
      expect(store.graphLayoutMode).toBe(mode)
      expect(btn.attributes('aria-pressed')).toBe('true')
    }
    await settingsWrapper.get('[data-testid="layout-mode-obsidian"]').trigger('click')
    expect(store.graphLayoutMode).toBe('obsidian')
    expect(store.showClusterHulls).toBe(false)

    // Existing controls remain intact and directional arrowheads stay OFF by default
    expect(settingsWrapper.find('[data-testid="edge-style-straight"]').exists()).toBe(true)
    expect(settingsWrapper.find('[data-testid="edge-style-curved"]').exists()).toBe(true)
    expect(
      (settingsWrapper.get('[data-testid="toggle-show-arrows"]').element as HTMLInputElement).checked,
    ).toBe(false)
    settingsWrapper.unmount()
  })
})
