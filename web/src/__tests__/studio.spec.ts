import { describe, expect, it, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { DEMO_GRAPH_SNAPSHOT, SAMPLE_STACKTRACE } from '@/data/demoWorkspace'
import {
  computeLocalChanges,
  computeLocalContext,
  computeLocalFailurePath,
  computeLocalImpact,
  computeLocalQuery,
  computeLocalRenamePlan,
} from '@/lib/localGraphEngine'
import { LANGUAGE_CATALOG } from '@/types/vibegraph'
import { buildFileTreeFromNodes } from '@/lib/fileTree'
import { buildUnifiedFlows } from '@/lib/flowTracer'
import {
  getDefaultServerUrl,
  normalizeUmlUseCaseModel,
  unpackGraphSnapshot,
  vgClient,
} from '@/services/vgApi'
import { useStudioStore } from '@/stores/studioStore'
import TopStudioBar from '@/components/TopStudioBar.vue'
import DiagramsView from '@/components/views/DiagramsView.vue'
import ExplorerPanel from '@/components/sidebar/ExplorerPanel.vue'
import PolyglotMatrixView from '@/components/PolyglotMatrixView.vue'
import BlastRadiusLabView from '@/components/BlastRadiusLabView.vue'
import N8nMcpPanel from '@/components/N8nMcpPanel.vue'

describe('VibeGraph Next-Gen Obsidian Graph Studio & Polyglot CPG Engine', () => {
  beforeEach(() => {
    try {
      localStorage.clear()
    } catch {
      // ignore
    }
    setActivePinia(createPinia())
  })

  it('ships complete 13-language polyglot demo workspace (Java, TS/JS, Python, Rust, Go, C/C++, C#, Kotlin, Ruby, PHP, Swift)', () => {
    const requiredLanguages = [
      'java',
      'typescript',
      'javascript',
      'python',
      'rust',
      'go',
      'c',
      'cpp',
      'csharp',
      'kotlin',
      'ruby',
      'php',
      'swift',
    ] as const

    const present = new Set(DEMO_GRAPH_SNAPSHOT.nodes.map((n) => n.language))
    for (const lang of requiredLanguages) {
      expect(present.has(lang)).toBe(true)
      expect(LANGUAGE_CATALOG[lang]).toBeDefined()
    }
    expect(DEMO_GRAPH_SNAPSHOT.clusters.length).toBeGreaterThanOrEqual(6)
    expect(DEMO_GRAPH_SNAPSHOT.processes.length).toBeGreaterThanOrEqual(5)
  })

  it('computes multi-hop blast-radius impact with LOW/MEDIUM/HIGH/CRITICAL risk scoring', () => {
    const report = computeLocalImpact(
      DEMO_GRAPH_SNAPSHOT,
      'c_dot_product_f32',
      'upstream',
      5,
      0.2,
      'dependency',
    )
    expect(report.blast_radius_count).toBeGreaterThanOrEqual(6)
    expect(['HIGH', 'CRITICAL']).toContain(report.risk_level)
    expect(report.affected_processes.length).toBeGreaterThanOrEqual(2)
    expect(Object.keys(report.by_depth).length).toBeGreaterThanOrEqual(2)
  })

  it('resolves 360-degree symbol context, callers, callees, cluster, and source snippet', () => {
    const ctx = computeLocalContext(DEMO_GRAPH_SNAPSHOT, 'LedgerEngine.commitAtomicJournal')
    expect(ctx).not.toBeNull()
    expect(ctx!.callers.length).toBeGreaterThanOrEqual(1)
    expect(ctx!.callees.length).toBeGreaterThanOrEqual(1)
    expect(ctx!.cluster?.cluster_id).toBe('cluster-jvm-domain')
    expect(ctx!.source_snippet).toContain('commitAtomicJournal')
  })

  it('runs hybrid lexical/symbol RRF query, git diff impact, stacktrace triage, and rename plan', () => {
    const q = computeLocalQuery(DEMO_GRAPH_SNAPSHOT, 'settlement ledger', 8)
    expect(q.hits.length).toBeGreaterThan(0)

    const diff = computeLocalChanges(DEMO_GRAPH_SNAPSHOT, ['native/crc-c/src/fast_math.c'])
    expect(diff.changed_symbols.length).toBeGreaterThan(0)
    expect(diff.affected_tests.length).toBeGreaterThan(0)

    const failure = computeLocalFailurePath(DEMO_GRAPH_SNAPSHOT, SAMPLE_STACKTRACE)
    expect(failure.frames.length).toBeGreaterThanOrEqual(4)
    expect(failure.root_cause_candidates.length).toBeGreaterThan(0)

    const rename = computeLocalRenamePlan(
      DEMO_GRAPH_SNAPSHOT,
      'LedgerEngine.commitAtomicJournal',
      'commitSealedJournal',
    )
    expect(rename.edits.length).toBeGreaterThanOrEqual(2)
  })

  it('supports Obsidian Global <-> Local ego-neighborhood graph toggle & 4-section filters', () => {
    const store = useStudioStore()
    const globalCount = store.filteredNodes.length
    expect(globalCount).toBe(DEMO_GRAPH_SNAPSHOT.nodes.length)

    // Switch to Obsidian Local Graph (1-hop neighborhood around selected node)
    store.graphScope = 'local'
    store.localGraphHops = 1
    const oneHopCount = store.filteredNodes.length
    expect(oneHopCount).toBeGreaterThanOrEqual(2)
    expect(oneHopCount).toBeLessThan(globalCount)

    // Expand to 2-hop neighborhood
    store.localGraphHops = 2
    expect(store.filteredNodes.length).toBeGreaterThanOrEqual(oneHopCount)
  })

  it('mounts TopStudioBar and switches Studio workspace views cleanly', () => {
    const store = useStudioStore()
    const wrapper = mount(TopStudioBar)
    expect(wrapper.text()).toContain('VibeGraph')
    expect(wrapper.text()).toContain('Dashboard')
    expect(wrapper.text()).toContain('Graph')
    expect(wrapper.text()).toContain('Diagrams')
    expect(store.snapshot.nodes.length).toBeGreaterThan(20)

    store.activeView = 'dashboard'
    store.dashboardTab = 'ops'
    expect(store.activeView).toBe('dashboard')
    expect(store.dashboardTab).toBe('ops')

    store.activeView = 'diagrams'
    expect(store.activeView).toBe('diagrams')
  })

  it('connects live /api/v1/* endpoints first on bootstrap and falls back to demo only when offline', async () => {
    const store = useStudioStore()
    const origFetch = globalThis.fetch

    // Mock live vg-server responding on /api/v1/health, /api/v1/graph, /api/v1/context, /api/v1/query, /mcp
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/v1/health')) {
        return new Response(
          JSON.stringify({ status: 'ok', version: '2.0.0', repos: ['live-rust-repo'], rss_mb: 28.4 }),
          { status: 200 },
        )
      }
      if (url.includes('/api/v1/graph')) {
        return new Response(
          JSON.stringify({
            ...DEMO_GRAPH_SNAPSHOT,
            repo_id: 'live-rust-repo',
          }),
          { status: 200 },
        )
      }
      if (url.includes('/api/v1/context')) {
        return new Response(
          JSON.stringify(computeLocalContext(DEMO_GRAPH_SNAPSHOT, DEMO_GRAPH_SNAPSHOT.nodes[0]!.id)),
          { status: 200 },
        )
      }
      if (url.includes('/api/v1/query')) {
        return new Response(
          JSON.stringify(computeLocalQuery(DEMO_GRAPH_SNAPSHOT, '', 8)),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ result: { tools: [{ name: 'vibegraph_impact' }] } }), {
        status: 200,
      })
    }) as typeof fetch

    try {
      await store.bootstrap()
      expect(store.connectionMode).toBe('live')
      expect(store.snapshot.repo_id).toBe('live-rust-repo')
      expect(store.serverRssMb).toBe(28.4)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('avoids empty /api/v1/query calls, normalizes 0..1 risk_score to 0..100, omits duplicate payload keys, and handles 0-based process steps', async () => {
    const store = useStudioStore()
    const origFetch = globalThis.fetch
    const observedRequests: Array<{ url: string; body?: Record<string, unknown> }> = []

    const zeroBasedSnap = {
      ...structuredClone(DEMO_GRAPH_SNAPSHOT),
      repo_id: 'live-rust-repo',
      processes: [
        {
          process_id: 'proc_live_0',
          label: 'Live 0-based flow',
          entry_point_id: DEMO_GRAPH_SNAPSHOT.nodes[0]!.id,
          entry_kind: 'route_handler',
          steps: [
            {
              step_index: 0,
              symbol_id: DEMO_GRAPH_SNAPSHOT.nodes[0]!.id,
              qualified_name: DEMO_GRAPH_SNAPSHOT.nodes[0]!.qualified_name,
              file_path: DEMO_GRAPH_SNAPSHOT.nodes[0]!.file_path,
              line: DEMO_GRAPH_SNAPSHOT.nodes[0]!.start_line,
              confidence: 0.96,
            },
            {
              step_index: 1,
              symbol_id: DEMO_GRAPH_SNAPSHOT.nodes[1]!.id,
              qualified_name: DEMO_GRAPH_SNAPSHOT.nodes[1]!.qualified_name,
              file_path: DEMO_GRAPH_SNAPSHOT.nodes[1]!.file_path,
              line: DEMO_GRAPH_SNAPSHOT.nodes[1]!.start_line,
              confidence: 0.96,
            },
          ],
          cluster_span: ['c1'],
        },
      ],
    }

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      let parsedBody: Record<string, unknown> | undefined
      if (typeof init?.body === 'string') {
        parsedBody = JSON.parse(init.body) as Record<string, unknown>
      }
      observedRequests.push({ url, body: parsedBody })

      if (url.includes('/api/v1/health')) {
        return new Response(
          JSON.stringify({ status: 'ok', version: '2.0.0', repos: ['live-rust-repo'], rss_mb: 31.2 }),
          { status: 200 },
        )
      }
      if (url.includes('/api/v1/graph')) {
        return new Response(JSON.stringify(zeroBasedSnap), { status: 200 })
      }
      if (url.includes('/api/v1/context')) {
        return new Response(
          JSON.stringify(computeLocalContext(zeroBasedSnap, zeroBasedSnap.nodes[0]!.id)),
          { status: 200 },
        )
      }
      if (url.includes('/api/v1/query')) {
        return new Response(
          JSON.stringify({
            repo_id: 'live-rust-repo',
            query: parsedBody?.query ?? '',
            hits: [
              {
                hit_kind: 'cluster',
                doc_id: 'cluster_billing',
                name: 'billing',
                file_path: 'cluster://billing',
                line: 1,
                score: 1.5,
              },
            ],
            processes: [],
            clusters: [],
          }),
          { status: 200 },
        )
      }
      if (url.includes('/api/v1/impact')) {
        return new Response(
          JSON.stringify({
            target_symbols: [zeroBasedSnap.nodes[0]!],
            risk_level: 'MEDIUM',
            risk_score: 0.42,
            blast_radius_count: 5,
            direct_count: 2,
            affected_files: ['src/pay.rs'],
            affected_processes: [],
            affected_clusters: [],
            by_depth: {},
            summary: 'Live impact',
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ result: { tools: [] } }), { status: 200 })
    }) as typeof fetch

    try {
      await store.bootstrap()
      // Empty query on bootstrap must NOT trigger /api/v1/query
      expect(observedRequests.some((r) => r.url.includes('/api/v1/query'))).toBe(false)

      // Live search hits without embedded symbol preserve hit_kind and don't fabricate language='rust'
      await store.executeHybridQuery('billing')
      expect(store.queryResponse?.hits[0]?.hit_kind).toBe('cluster')
      expect(store.queryResponse?.hits[0]?.node.language).toBe('unknown')

      // fetchImpact via store omits duplicate `symbol`/`depth` and scales `risk_score` 0.42 -> 42
      await store.runImpactSimulation(zeroBasedSnap.nodes[0]!.name)
      const impactReq = observedRequests.find((r) => r.url.includes('/api/v1/impact'))
      expect(impactReq?.body?.symbol).toBeUndefined()
      expect(impactReq?.body?.depth).toBeUndefined()
      expect(store.impactReport?.risk_score).toBe(42)

      // Process stepping handles 0-based `step_index` consistently
      store.focusProcess('proc_live_0')
      expect(store.activeProcessStepIndex).toBe(0)
      store.stepProcess(1)
      expect(store.activeProcessStepIndex).toBe(1)
      store.stepProcess(1)
      expect(store.activeProcessStepIndex).toBe(0)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('ships complete 57-language catalog, default port 8585, and interactive PDG/Taint views', async () => {
    const concreteLangs = Object.values(LANGUAGE_CATALOG).filter((m) => m.id !== 'unknown')
    expect(concreteLangs.length).toBe(57)
    for (const meta of concreteLangs) {
      expect(meta.badge.length).toBeGreaterThan(0)
      expect(meta.label.length).toBeGreaterThan(0)
      expect(meta.color).toMatch(/^#/)
    }

    expect(getDefaultServerUrl()).toBe('http://127.0.0.1:8585')

    const store = useStudioStore()
    await store.runPdgQuery('commitAtomicJournal', 'all')
    expect(store.pdgQueryReport?.pdg_enabled).toBe(true)
    expect(store.pdgQueryReport?.controls.length).toBeGreaterThan(0)
    expect(store.pdgQueryReport?.flows.length).toBeGreaterThan(0)
    expect(store.pdgQueryReport?.blocks.length).toBeGreaterThan(0)

    await store.runPdgImpact('commitAtomicJournal', 41)
    expect(store.pdgImpactReport?.affected_statement_count).toBeGreaterThan(0)

    await store.runTaintExplain(undefined, 'sql-injection')
    expect(store.taintReport?.total_findings).toBeGreaterThan(0)

    const polyglotWrapper = mount(PolyglotMatrixView)
    // Present-only by default: hides 0-count unsupported/inactive languages like COBOL & Solidity
    expect(polyglotWrapper.text()).toContain('Polyglot Language Matrix')
    expect(polyglotWrapper.text()).toContain('Show all 57 supported')
    expect(polyglotWrapper.text()).toContain('Rust')
    expect(polyglotWrapper.text()).not.toContain('COBOL')
    expect(polyglotWrapper.text()).not.toContain('Solidity')
    expect(polyglotWrapper.text()).not.toContain('0 files')

    // Opt-in secondary toggle reveals all 57 supported grammars and category tabs
    await polyglotWrapper.get('[data-testid="toggle-show-all-languages"]').trigger('click')
    expect(polyglotWrapper.text()).toContain('57 Supported')
    expect(polyglotWrapper.text()).toContain('Core Grammars (13)')
    expect(polyglotWrapper.text()).toContain('Extended Grammars (25)')
    expect(polyglotWrapper.text()).toContain('Hybrid SFC & Notebooks (3)')
    expect(polyglotWrapper.text()).toContain('Config & Docs (7)')
    expect(polyglotWrapper.text()).toContain('Domain & Legacy (9)')
    expect(polyglotWrapper.text()).toContain('COBOL')
    expect(polyglotWrapper.text()).toContain('Solidity')
    expect(polyglotWrapper.text()).not.toContain('0 files')
    polyglotWrapper.unmount()

    const labWrapper = mount(BlastRadiusLabView)
    expect(labWrapper.text()).toContain('Program Dependence Graph (PDG)')
    expect(labWrapper.text()).toContain('Sanitizer')
    labWrapper.unmount()

    const n8nWrapper = mount(N8nMcpPanel)
    expect(n8nWrapper.text()).toContain('29 TOOLS READY')
    expect(n8nWrapper.text()).toContain('vibegraph://repo/{name}/pdg')
    n8nWrapper.unmount()
  })

  it('normalizes Rust ExplorerFileEntry.path, clears stale explorerData on repo switch, and resolves ID-based UmlUseCaseView projections', async () => {
    const store = useStudioStore()
    const origFetch = globalThis.fetch

    // 1. Authentic fileTree builder preserves real nested folders (src > main > java > ...) without unwrapping or compacting
    const rawTree = buildFileTreeFromNodes(
      [],
      [
        {
          file_path: undefined as unknown as string,
          path: 'src/main/java/OrderController.java',
          language: 'java',
          symbol_count: 6,
        },
        { file_path: '', path: '', language: 'unknown', symbol_count: 0 },
      ],
      undefined,
      'order-service',
    )
    expect(rawTree).toHaveLength(1)
    expect(rawTree[0]!.name).toBe('order-service')
    expect(rawTree[0]!.isRoot).toBe(true)
    expect(rawTree[0]!.children[0]!.name).toBe('src')
    expect(rawTree[0]!.children[0]!.children[0]!.name).toBe('main')
    expect(rawTree[0]!.children[0]!.children[0]!.children[0]!.name).toBe('java')
    expect(rawTree[0]!.children[0]!.children[0]!.children[0]!.children[0]!.name).toBe('OrderController.java')

    // 2. normalizeUmlUseCaseModel resolves Rust ID-based views (`actorIds` / `useCaseIds` / `name` / `kind`)
    const normalizedUml = normalizeUmlUseCaseModel(
      {
        systemName: 'spx-tracking',
        actors: [{ id: 'actor:ops', name: 'Operations User', confidence: 0.9 }],
        useCases: [
          { id: 'uc:track', name: 'GET /api/orders/track', domain: 'Orders', confidence: 0.95 },
          { id: 'uc:cancel', name: 'POST /api/orders/cancel', domain: 'Orders', confidence: 0.92 },
        ],
        relations: [
          { from: 'actor:ops', to: 'uc:track', type: 'association', confidence: 0.9 },
          { from: 'actor:ops', to: 'uc:cancel', type: 'association', confidence: 0.9 },
        ],
        views: [
          {
            id: 'view:orders',
            kind: 'domain',
            name: 'Orders Domain',
            actorIds: [],
            useCaseIds: ['uc:track', 'uc:cancel'],
            relationCount: 2,
          } as unknown as import('@/types/vibegraph').UmlUseCaseView,
        ],
      },
      'spx-tracking',
    )
    expect(normalizedUml.views).toHaveLength(1)
    expect(normalizedUml.views![0]!.title).toBe('Orders Domain')
    expect(normalizedUml.views![0]!.viewType).toBe('domain')
    expect(normalizedUml.views![0]!.useCases).toHaveLength(2)
    expect(normalizedUml.views![0]!.actors).toHaveLength(1)
    expect(normalizedUml.views![0]!.relations).toHaveLength(2)

    // 3. Live fetchExplorer + fetchUseCaseDiagram + DiagramsView + ExplorerPanel + stale repo reset
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/v1/explorer')) {
        const isRepoB = url.includes('repo-b')
        return new Response(
          JSON.stringify({
            repo_id: isRepoB ? 'repo-b' : 'repo-a',
            total_files: 1,
            files: [
              {
                path: isRepoB ? 'src/RepoB.rs' : 'src/RepoA.java',
                language: isRepoB ? 'rust' : 'java',
                symbol_count: 4,
              },
            ],
            node_counts_by_kind: { method: 3, class: 1 },
            edge_counts_by_kind: { calls: 2 },
          }),
          { status: 200 },
        )
      }
      if (url.includes('/api/v1/diagrams/usecase')) {
        return new Response(
          JSON.stringify({
            systemName: 'repo-a',
            actors: [{ id: 'a1', name: 'API Client', confidence: 0.9 }],
            useCases: [{ id: 'uc1', name: 'GET /api/v1/items', domain: 'Items', confidence: 0.95 }],
            relations: [{ from: 'a1', to: 'uc1', type: 'association', confidence: 0.9 }],
            views: [
              {
                id: 'actor:a1',
                kind: 'actor',
                name: 'API Client',
                actorIds: ['a1'],
                useCaseIds: ['uc1'],
                relationCount: 1,
              },
            ],
            plantUmlSyntax: '@startuml\n@enduml',
          }),
          { status: 200 },
        )
      }
      if (url.includes('/api/v1/graph')) {
        const repoId = url.includes('repo-b') ? 'repo-b' : 'repo-a'
        return new Response(JSON.stringify({ ...DEMO_GRAPH_SNAPSHOT, repo_id: repoId }), {
          status: 200,
        })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }) as typeof fetch

    try {
      const exp = await vgClient.fetchExplorer('repo-a')
      expect(exp?.files[0]?.file_path).toBe('src/RepoA.java')
      expect(exp?.file_count).toBe(1)

      const diag = await vgClient.fetchUseCaseDiagram('repo-a', 'grouped')
      expect(diag?.views?.[0]?.useCases).toHaveLength(1)
      expect(diag?.views?.[0]?.title).toBe('API Client')

      store.connectionMode = 'live'
      store.explorerData = exp
      store.umlDiagramModel = diag

      const expWrapper = mount(ExplorerPanel)
      expect(expWrapper.text()).toContain('RepoA.java')
      expWrapper.unmount()

      const diagWrapper = mount(DiagramsView)
      expect(diagWrapper.html()).toContain('<svg')
      diagWrapper.unmount()

      // Switching repo resets stale explorerData immediately and loads repo-b's files
      await store.selectRepository('repo-b')
      expect(store.explorerData?.repo_id).toBe('repo-b')
      expect(store.explorerData?.files[0]?.file_path).toBe('src/RepoB.rs')
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('unpacks ?format=packed integer-indexed graphs and deduplicates flows with scannable handler titles', () => {
    const packed = unpackGraphSnapshot(
      {
        format: 'packed',
        repo_id: 'packed-repo',
        edge_kinds: ['calls', 'handles_route'],
        nodes: [
          {
            id: 'n-route',
            name: 'DELETE /api/admin/users/{userId}',
            qualified_name: 'AdminController.deleteUserRoute',
            kind: 'route',
            language: 'java',
            file_path: 'controller/AdminController.java',
            start_line: 42,
            end_line: 45,
            cluster_id: 'c-admin',
          } as unknown as import('@/types/vibegraph').SymbolNode,
          {
            id: 'n-handler',
            name: 'deleteUser',
            qualified_name: 'AdminController.deleteUser',
            kind: 'method',
            language: 'java',
            file_path: 'controller/AdminController.java',
            start_line: 46,
            end_line: 58,
            cluster_id: 'c-admin',
          } as unknown as import('@/types/vibegraph').SymbolNode,
        ],
        edges_packed: [[0, 1, 1, 95, 46, 'e_0123456789abcdef']],
        clusters: [
          {
            cluster_id: 'c-admin',
            label: 'Admin',
            cohesion_score: 0.9,
            member_ids: [],
            dominant_files: [],
            keywords: [],
          },
        ],
      },
      'packed-repo',
    )

    expect(packed.nodes).toHaveLength(2)
    expect(packed.nodes[0]!.metadata).toEqual({})
    expect(packed.nodes[0]!.is_exported).toBe(false)
    expect(packed.edges).toHaveLength(1)
    expect(packed.edges[0]).toEqual({
      id: 'e_0123456789abcdef',
      source_id: 'n-route',
      target_id: 'n-handler',
      kind: 'handles_route',
      confidence: 0.95,
      line: 46,
    })
    // Omitted cluster.member_ids reconstructed cleanly from node.cluster_id
    expect(packed.clusters[0]!.member_ids).toEqual(['n-route', 'n-handler'])

    // Duplicate flows with identical entry/route/steps deduplicate cleanly and lift handler to displayTitle
    const dupStep = [
      {
        step_index: 0,
        symbol_id: 'n-route',
        qualified_name: 'AdminController.deleteUserRoute',
        name: 'DELETE /api/admin/users/{userId}',
        kind: 'route',
        file_path: 'controller/AdminController.java',
        line: 42,
        confidence: 1,
      },
      {
        step_index: 1,
        symbol_id: 'n-handler',
        qualified_name: 'AdminController.deleteUser',
        name: 'deleteUser',
        kind: 'method',
        file_path: 'controller/AdminController.java',
        line: 46,
        confidence: 0.95,
      },
    ]
    const flows = buildUnifiedFlows(packed, [
      {
        process_id: 'flow-1',
        label: 'DELETE /api/admin/users/{userId} → deleteUser',
        entry_point_id: 'n-route',
        entry_kind: 'route',
        http_method: 'DELETE',
        route_path: '/api/admin/users/{userId}',
        domain: 'Admin',
        steps: dupStep,
        cluster_span: ['c-admin'],
      },
      {
        process_id: 'flow-2-duplicate',
        label: 'DELETE /api/admin/users/{userId} → deleteUser',
        entry_point_id: 'n-route',
        entry_kind: 'route',
        http_method: 'DELETE',
        route_path: '/api/admin/users/{userId}',
        domain: 'Admin',
        steps: dupStep,
        cluster_span: ['c-admin'],
      },
    ])
    expect(flows).toHaveLength(1)
    expect(flows[0]!.displayTitle).toBe('deleteUser')
    expect(flows[0]!.routePath).toBe('/api/admin/users/{userId}')
  })
})
