import type {
  AnalyzeRequest,
  AnalyzeResponse,
  ArchitectureReport,
  ChangeImpactReport,
  ExecutionFlow,
  ExplorerFileEntry,
  ExplorerResponse,
  FailurePathReport,
  FunctionalCluster,
  GraphSnapshot,
  HealthResponse,
  ImpactDirection,
  ImpactProfile,
  ImpactReport,
  LanguageId,
  McpToolDefinition,
  PdgImpactReport,
  PdgIndexData,
  PdgQueryMode,
  PdgQueryReport,
  QueryResponse,
  RelationEdge,
  RelationKind,
  RenamePlan,
  RepoInfo,
  RiskLevel,
  SearchHit,
  SinkKind,
  SourceFileResponse,
  SymbolContext,
  SymbolNode,
  TaintExplainReport,
  TaskDagSnapshot,
  UmlActor,
  UmlRelation,
  UmlUseCaseElement,
  UmlUseCaseModel,
  UmlUseCaseView,
  VibeGraphSseEvent,
} from '@/types/vibegraph'

const STORAGE_URL_KEY = 'vibegraph.next.serverUrl'
const STORAGE_API_KEY = 'vibegraph.next.apiKey'

export interface ExtendedHealthResponse extends HealthResponse {
  rss_mb?: number
  memory_mb?: number
  node_count?: number
  edge_count?: number
  low_memory?: boolean
}

const SAFE_RELATIVE_API_BASE_RE = /^\/[a-zA-Z0-9/_-]*$/

export function isEmbeddedContext(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const val = new URLSearchParams(window.location.search).get('embed')
    return val === '1' || val === 'true'
  } catch {
    return false
  }
}

/**
 * Validates `?api_base=` query override strictly as a safe same-origin relative path.
 * Rejects absolute URLs (`http://`, `https://`, `//host`), traversal (`..`), and control chars.
 */
export function resolveSafeApiBaseParam(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('//') || trimmed.includes('..')) return null
  if (!SAFE_RELATIVE_API_BASE_RE.test(trimmed)) return null
  const normalized = trimmed.replace(/\/+$/, '')
  return normalized || '/'
}

function resolveSubpathBaseUrl(): string | null {
  if (typeof window === 'undefined') return null
  const { origin, protocol, pathname } = window.location
  if (!origin || !protocol.startsWith('http')) return null
  const cleanOrigin = origin.replace(/\/+$/, '')

  // 1. Explicit same-origin `?api_base=/vibegraph-api`
  try {
    const apiBase = resolveSafeApiBaseParam(new URLSearchParams(window.location.search).get('api_base'))
    if (apiBase) {
      return apiBase === '/' ? cleanOrigin : `${cleanOrigin}${apiBase}`
    }
  } catch {
    // ignore URL parse error
  }

  // 2. GraphRAG same-origin gateway convention (`/vibegraph-view/*` -> `/vibegraph-api`)
  if (pathname === '/vibegraph-view' || pathname.startsWith('/vibegraph-view/')) {
    return `${cleanOrigin}/vibegraph-api`
  }

  // 3. Direct Rust binary hosting (root or mounted `--base-path`, excluding Vite dev/preview ports)
  if (
    !origin.includes(':5177') &&
    !origin.includes(':4173') &&
    !origin.includes(':3000')
  ) {
    const stripped = pathname.replace(/\/index\.html$/i, '').replace(/\/+$/, '')
    if (stripped && SAFE_RELATIVE_API_BASE_RE.test(stripped)) {
      return `${cleanOrigin}${stripped}`
    }
    return cleanOrigin
  }
  return null
}

export function getDefaultServerUrl(): string {
  const embedded = isEmbeddedContext()

  // In embedded mode or explicit `?api_base=`, prefer same-origin proxy path over stale localStorage.
  if (typeof window !== 'undefined') {
    try {
      const apiBase = resolveSafeApiBaseParam(new URLSearchParams(window.location.search).get('api_base'))
      if (apiBase && window.location.origin && window.location.protocol.startsWith('http')) {
        const cleanOrigin = window.location.origin.replace(/\/+$/, '')
        return apiBase === '/' ? cleanOrigin : `${cleanOrigin}${apiBase}`
      }
    } catch {
      // ignore
    }
  }

  if (!embedded) {
    try {
      const stored = localStorage.getItem(STORAGE_URL_KEY)
      if (stored && stored.trim()) {
        const cleaned = stored.trim().replace(/\/+$/, '')
        if (cleaned === 'http://127.0.0.1:8080' || cleaned === 'http://localhost:8080') {
          return 'http://127.0.0.1:8585'
        }
        return cleaned
      }
    } catch {
      // ignore storage errors
    }
  }

  const envUrl = import.meta.env.VITE_API_URL
  if (typeof envUrl === 'string' && envUrl.trim()) {
    return envUrl.trim().replace(/\/+$/, '')
  }

  const subpathUrl = resolveSubpathBaseUrl()
  if (subpathUrl) return subpathUrl

  return 'http://127.0.0.1:8585'
}

export function getSavedApiKey(): string {
  // Never read or expose API keys from query string or localStorage when embedded;
  // the host reverse-proxy injects X-API-Key server-side.
  if (isEmbeddedContext()) return ''
  try {
    return localStorage.getItem(STORAGE_API_KEY) ?? ''
  } catch {
    return ''
  }
}

export function persistConnectionSettings(serverUrl: string, apiKey: string): void {
  if (isEmbeddedContext()) return
  try {
    localStorage.setItem(STORAGE_URL_KEY, serverUrl.trim().replace(/\/+$/, ''))
    localStorage.setItem(STORAGE_API_KEY, apiKey.trim())
  } catch {
    // ignore storage errors
  }
}

function normalizeRiskLevel(raw: unknown): RiskLevel {
  const up = String(raw ?? 'LOW').toUpperCase()
  if (up === 'CRITICAL' || up === 'HIGH' || up === 'MEDIUM' || up === 'LOW') return up
  return 'LOW'
}

function normalizeRiskScore(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0
  const scaled = raw <= 1 ? raw * 100 : raw
  return Math.max(0, Math.min(100, Math.round(scaled * 10) / 10))
}

interface RawUmlViewWire {
  id?: string
  viewType?: string
  kind?: string
  title?: string
  name?: string
  actors?: UmlActor[]
  useCases?: UmlUseCaseElement[]
  relations?: UmlRelation[]
  actorIds?: string[]
  useCaseIds?: string[]
  relationCount?: number
}

export function normalizeUmlUseCaseModel(
  raw: Partial<UmlUseCaseModel> | null | undefined,
  fallbackName = 'System',
): UmlUseCaseModel {
  const actors: UmlActor[] = Array.isArray(raw?.actors) ? raw.actors : []
  const useCases: UmlUseCaseElement[] = Array.isArray(raw?.useCases) ? raw.useCases : []
  const relations: UmlRelation[] = Array.isArray(raw?.relations) ? raw.relations : []

  const actorById = new Map<string, UmlActor>(actors.map((a) => [a.id, a]))
  const ucById = new Map<string, UmlUseCaseElement>(useCases.map((u) => [u.id, u]))

  const rawViews = Array.isArray(raw?.views) ? (raw.views as unknown as RawUmlViewWire[]) : []
  const views: UmlUseCaseView[] = rawViews.map((v, idx) => {
    const viewType = String(v.viewType ?? v.kind ?? 'domain')
    const title = String(v.title ?? v.name ?? v.id ?? `View ${idx + 1}`)

    const resolvedUseCases: UmlUseCaseElement[] = Array.isArray(v.useCases)
      ? v.useCases
      : Array.isArray(v.useCaseIds)
        ? v.useCaseIds
            .map((id) => ucById.get(id))
            .filter((item): item is UmlUseCaseElement => Boolean(item))
        : []

    let resolvedActors: UmlActor[] = Array.isArray(v.actors)
      ? v.actors
      : Array.isArray(v.actorIds)
        ? v.actorIds
            .map((id) => actorById.get(id))
            .filter((item): item is UmlActor => Boolean(item))
        : []

    const ucIdSet = new Set(resolvedUseCases.map((u) => u.id))
    const actorIdSet = new Set(resolvedActors.map((a) => a.id))

    // If a domain view listed only useCaseIds without explicit actorIds, pull connected actors
    if (resolvedActors.length === 0 && ucIdSet.size > 0) {
      const inferredIds = new Set<string>()
      for (const rel of relations) {
        if (ucIdSet.has(rel.to) && actorById.has(rel.from)) inferredIds.add(rel.from)
        if (ucIdSet.has(rel.from) && actorById.has(rel.to)) inferredIds.add(rel.to)
      }
      resolvedActors = Array.from(inferredIds)
        .map((id) => actorById.get(id))
        .filter((item): item is UmlActor => Boolean(item))
      for (const a of resolvedActors) actorIdSet.add(a.id)
    }

    const memberIds = new Set<string>([...actorIdSet, ...ucIdSet])
    const resolvedRelations: UmlRelation[] = Array.isArray(v.relations)
      ? v.relations
      : relations.filter((rel) => memberIds.has(rel.from) && memberIds.has(rel.to))

    return {
      id: v.id,
      viewType,
      kind: v.kind,
      title,
      name: v.name,
      actors: resolvedActors,
      useCases: resolvedUseCases,
      relations: resolvedRelations,
      actorIds: Array.isArray(v.actorIds) ? v.actorIds : resolvedActors.map((a) => a.id),
      useCaseIds: Array.isArray(v.useCaseIds) ? v.useCaseIds : resolvedUseCases.map((u) => u.id),
      relationCount: typeof v.relationCount === 'number' ? v.relationCount : resolvedRelations.length,
    }
  })

  return {
    systemName: raw?.systemName || fallbackName,
    actors,
    useCases,
    relations,
    views,
    warnings: Array.isArray(raw?.warnings) ? raw.warnings : [],
    mermaidSyntax: typeof raw?.mermaidSyntax === 'string' ? raw.mermaidSyntax : undefined,
    plantUmlSyntax: typeof raw?.plantUmlSyntax === 'string' ? raw.plantUmlSyntax : undefined,
  }
}

function normalizeSearchHit(raw: Record<string, unknown>, idx: number): SearchHit {
  const embedded = (raw.node ?? raw.symbol) as Partial<SymbolNode> | undefined
  const hitKind = typeof raw.hit_kind === 'string' ? raw.hit_kind : undefined
  const rawLang = typeof raw.language === 'string' && raw.language.trim() ? raw.language : 'unknown'
  const node: SymbolNode =
    embedded && embedded.id
      ? (embedded as SymbolNode)
      : {
          id: String(raw.doc_id ?? raw.id ?? `hit-${idx}`),
          name: String(raw.name ?? ''),
          qualified_name: String(raw.qualified_name ?? raw.name ?? ''),
          kind: (raw.symbol_kind ?? raw.kind ?? hitKind ?? 'function') as SymbolNode['kind'],
          language: rawLang as LanguageId,
          file_path: String(raw.file_path ?? ''),
          start_line: typeof raw.line === 'number' ? raw.line : 1,
          end_line: typeof raw.line === 'number' ? raw.line : 1,
          signature: null,
          doc_comment: typeof raw.doc_excerpt === 'string' ? raw.doc_excerpt : null,
          visibility: null,
          is_exported: true,
          cluster_id: typeof raw.cluster_id === 'string' ? raw.cluster_id : null,
          metadata: {},
        }
  return {
    node,
    score: typeof raw.score === 'number' ? raw.score : Math.max(0.1, 1 - idx * 0.05),
    snippet:
      typeof raw.source_snippet === 'string'
        ? raw.source_snippet
        : typeof raw.snippet === 'string'
          ? raw.snippet
          : typeof raw.doc_excerpt === 'string'
            ? raw.doc_excerpt
            : null,
    match_kind: typeof raw.match_kind === 'string' ? raw.match_kind : 'hybrid',
    hit_kind: hitKind,
  }
}

export type PackedEdgeTuple = [
  srcIdx: number,
  dstIdx: number,
  kindIdx: number,
  confPct?: number,
  lineOr0?: number,
  id?: string,
]

export interface PackedGraphSnapshotWire extends Partial<GraphSnapshot> {
  format?: string
  edge_kinds?: string[]
  edge_kinds_table?: string[]
  edges_packed?: PackedEdgeTuple[]
}

/**
 * Unpacks both `?format=packed` integer-indexed graph snapshots (11x smaller JSON)
 * and standard unpacked snapshots into a normalized `GraphSnapshot` in O(N + E).
 * Safely defaults omitted `skip_serializing_if` node/cluster fields (`metadata`, `is_exported`, `member_ids`).
 */
export function unpackGraphSnapshot(
  raw: PackedGraphSnapshotWire,
  fallbackRepoId?: string,
): GraphSnapshot {
  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : []
  const nodeCount = rawNodes.length
  const nodes: SymbolNode[] = new Array(nodeCount)
  const membersByCluster = new Map<string, string[]>()

  for (let i = 0; i < nodeCount; i += 1) {
    const n = rawNodes[i]!
    const normalized: SymbolNode = {
      ...n,
      qualified_name: n.qualified_name || n.name,
      file_path: n.file_path ?? '',
      start_line: typeof n.start_line === 'number' ? n.start_line : 0,
      end_line:
        typeof n.end_line === 'number'
          ? n.end_line
          : typeof n.start_line === 'number'
            ? n.start_line
            : 0,
      is_exported: Boolean(n.is_exported),
      metadata: n.metadata ?? {},
    }
    nodes[i] = normalized
    if (normalized.cluster_id) {
      let list = membersByCluster.get(normalized.cluster_id)
      if (!list) {
        list = []
        membersByCluster.set(normalized.cluster_id, list)
      }
      list.push(normalized.id)
    }
  }

  let edges: RelationEdge[]
  if (raw.format === 'packed' && Array.isArray(raw.edges_packed)) {
    const packed = raw.edges_packed
    const kindTable = raw.edge_kinds ?? raw.edge_kinds_table ?? []
    const out: RelationEdge[] = []
    for (let i = 0; i < packed.length; i += 1) {
      const tuple = packed[i]
      if (!Array.isArray(tuple) || tuple.length < 3) continue
      const src = nodes[tuple[0]!]
      const dst = nodes[tuple[1]!]
      if (!src || !dst) continue
      const kind = (kindTable[tuple[2]!] ?? 'calls') as RelationKind
      const confRaw = tuple[3]
      const confidence =
        typeof confRaw === 'number' ? (confRaw > 1 ? confRaw / 100 : confRaw) : 1.0
      const lineRaw = tuple[4]
      const line = typeof lineRaw === 'number' && lineRaw > 0 ? lineRaw : null
      const id = typeof tuple[5] === 'string' && tuple[5].length > 0 ? tuple[5] : undefined
      out.push({
        ...(id ? { id } : {}),
        source_id: src.id,
        target_id: dst.id,
        kind,
        confidence,
        line,
      })
    }
    edges = out
  } else {
    edges = Array.isArray(raw.edges) ? raw.edges : []
  }

  const rawClusters = Array.isArray(raw.clusters) ? raw.clusters : []
  const clusters: FunctionalCluster[] = rawClusters.map((c) => {
    const existingMembers = Array.isArray(c.member_ids) ? c.member_ids : []
    const memberIds =
      existingMembers.length > 0 ? existingMembers : (membersByCluster.get(c.cluster_id) ?? [])
    return {
      ...c,
      cohesion_score: typeof c.cohesion_score === 'number' ? c.cohesion_score : 0,
      member_ids: memberIds,
      dominant_files: Array.isArray(c.dominant_files) ? c.dominant_files : [],
      keywords: Array.isArray(c.keywords) ? c.keywords : [],
    }
  })

  return {
    repo_id: raw.repo_id ?? fallbackRepoId ?? 'default',
    nodes,
    edges,
    clusters,
    processes: Array.isArray(raw.processes) ? raw.processes : [],
    language_breakdown: (raw.language_breakdown ?? {}) as Partial<Record<LanguageId, number>>,
    node_stats: raw.node_stats,
    edge_stats: raw.edge_stats,
    total_nodes: raw.total_nodes,
    total_edges: raw.total_edges,
  }
}

export class VgServerClient {
  private baseUrl: string
  private apiKey: string

  constructor(baseUrl = getDefaultServerUrl(), apiKey = getSavedApiKey()) {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.apiKey = apiKey
  }

  setConfig(baseUrl: string, apiKey = ''): void {
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '')
    this.apiKey = apiKey.trim()
    persistConnectionSettings(this.baseUrl, this.apiKey)
  }

  getBaseUrl(): string {
    return this.baseUrl
  }

  getApiKey(): string {
    return this.apiKey
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...extra,
    }
    if (this.apiKey) {
      headers['X-API-Key'] = this.apiKey
      headers['Authorization'] = `Bearer ${this.apiKey}`
    }
    return headers
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
    timeoutMs = 6000,
  ): Promise<T> {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: this.buildHeaders(
          init.body
            ? { 'Content-Type': 'application/json', ...(init.headers as Record<string, string>) }
            : (init.headers as Record<string, string>),
        ),
        signal: controller.signal,
      })
      if (!response.ok) {
        const text = await response.text().catch(() => response.statusText)
        throw new Error(`HTTP ${response.status}: ${text || response.statusText}`)
      }
      return (await response.json()) as T
    } finally {
      window.clearTimeout(timer)
    }
  }

  async checkHealth(): Promise<{ health: ExtendedHealthResponse; latencyMs: number }> {
    const t0 = performance.now()
    const raw = await this.requestJson<Partial<ExtendedHealthResponse>>(
      '/api/v1/health',
      { method: 'GET' },
      2800,
    )
    const latencyMs = Math.max(1, Math.round(performance.now() - t0))
    return {
      health: {
        status: raw.status ?? 'ok',
        version: raw.version ?? '2.0.0',
        repos: Array.isArray(raw.repos) ? raw.repos : [],
        rss_mb: typeof raw.rss_mb === 'number' ? raw.rss_mb : raw.memory_mb,
        node_count: raw.node_count,
        edge_count: raw.edge_count,
        low_memory: raw.low_memory,
      },
      latencyMs,
    }
  }

  async fetchGraph(
    repoId?: string,
    maxNodes = 25000,
    options: { compact?: boolean; includeFiles?: boolean; packed?: boolean } = {},
  ): Promise<GraphSnapshot> {
    const params = new URLSearchParams()
    if (repoId) params.set('repo_id', repoId)
    if (maxNodes >= 0) params.set('max_nodes', String(maxNodes))
    if (options.compact !== false) params.set('compact', 'true')
    if (options.packed !== false) params.set('format', 'packed')
    if (options.includeFiles !== undefined) {
      params.set('include_files', String(options.includeFiles))
    }
    const qs = params.toString() ? `?${params.toString()}` : ''
    const raw = await this.requestJson<PackedGraphSnapshotWire>(
      `/api/v1/graph${qs}`,
      { method: 'GET' },
      25_000,
    )
    return unpackGraphSnapshot(raw, repoId)
  }

  async listRepos(): Promise<RepoInfo[]> {
    const raw = await this.requestJson<{ repos?: Array<Record<string, unknown>> }>(
      '/api/v1/repos',
      { method: 'GET' },
      5000,
    )
    const list = Array.isArray(raw.repos) ? raw.repos : []
    return list.map((item) => ({
      repo_id: String(item.repo_id ?? item.id ?? 'default'),
      root_path: typeof item.root_path === 'string' ? item.root_path : null,
      node_count: Number(item.node_count ?? item.nodes ?? 0),
      edge_count: Number(item.edge_count ?? item.edges ?? 0),
      files_count: typeof item.files_count === 'number' ? item.files_count : undefined,
      cluster_count: typeof item.cluster_count === 'number' ? item.cluster_count : undefined,
      process_count: typeof item.process_count === 'number' ? item.process_count : undefined,
      status: typeof item.status === 'string' ? item.status : 'READY',
      storage_bytes: typeof item.storage_bytes === 'number' ? item.storage_bytes : undefined,
      languages: (item.languages ?? item.language_breakdown) as
        | Partial<Record<LanguageId, number>>
        | undefined,
      last_indexed_ms: typeof item.last_indexed_ms === 'number' ? item.last_indexed_ms : null,
    }))
  }

  async deleteRepo(repoId: string): Promise<{ deleted: boolean; repo_id: string }> {
    return await this.requestJson(
      `/api/v1/repos/${encodeURIComponent(repoId)}`,
      { method: 'DELETE' },
      8000,
    )
  }

  async reindexRepo(
    repoId: string,
    opts: { incremental?: boolean; pdg?: boolean } = {},
  ): Promise<AnalyzeResponse> {
    return await this.requestJson<AnalyzeResponse>(
      `/api/v1/repos/${encodeURIComponent(repoId)}/analyze`,
      {
        method: 'POST',
        body: JSON.stringify({
          incremental: opts.incremental ?? true,
          ...(opts.pdg !== undefined ? { pdg: opts.pdg } : {}),
        }),
      },
      45_000,
    )
  }

  async fetchExplorer(repoId?: string): Promise<ExplorerResponse | null> {
    const qs = repoId ? `?repo_id=${encodeURIComponent(repoId)}` : ''
    try {
      const raw = await this.requestJson<
        Partial<ExplorerResponse> & {
          total_files?: number
          files?: Array<Partial<ExplorerFileEntry> & { path?: string; nodes?: number }>
        }
      >(`/api/v1/explorer${qs}`, { method: 'GET' }, 8000)

      const rawFiles = Array.isArray(raw.files) ? raw.files : []
      const files: ExplorerFileEntry[] = rawFiles
        .map((item: Partial<ExplorerFileEntry> & { path?: string; nodes?: number }): ExplorerFileEntry | null => {
          const filePath = String(item?.file_path ?? item?.path ?? '').trim()
          if (!filePath) return null
          return {
            file_path: filePath,
            path: filePath,
            language: item?.language ?? null,
            symbol_count: Number(item?.symbol_count ?? item?.nodes ?? 0),
            primary_node_id: item?.primary_node_id ?? null,
          }
        })
        .filter((x): x is ExplorerFileEntry => x !== null)

      return {
        repo_id: raw.repo_id ?? repoId ?? 'default',
        files,
        file_count:
          typeof raw.file_count === 'number'
            ? raw.file_count
            : typeof raw.total_files === 'number'
              ? raw.total_files
              : files.length,
        total_files: typeof raw.total_files === 'number' ? raw.total_files : files.length,
        node_counts_by_kind: raw.node_counts_by_kind ?? {},
        edge_counts_by_kind: raw.edge_counts_by_kind ?? {},
      }
    } catch {
      return null
    }
  }

  async fetchFlows(params: {
    repo_id?: string
    q?: string
    limit?: number
  } = {}): Promise<ExecutionFlow[] | null> {
    const sp = new URLSearchParams()
    if (params.repo_id) sp.set('repo_id', params.repo_id)
    if (params.q) sp.set('q', params.q)
    if (params.limit) sp.set('limit', String(params.limit))
    const qs = sp.toString() ? `?${sp.toString()}` : ''
    try {
      const raw = await this.requestJson<{ flows?: ExecutionFlow[]; processes?: ExecutionFlow[] }>(
        `/api/v1/flows${qs}`,
        { method: 'GET' },
        8000,
      )
      const list = raw.flows ?? raw.processes
      return Array.isArray(list) ? list : null
    } catch {
      return null
    }
  }

  async fetchSource(params: {
    repo_id?: string
    path: string
    start_line?: number
    end_line?: number
  }): Promise<SourceFileResponse | null> {
    const sp = new URLSearchParams()
    if (params.repo_id) sp.set('repo_id', params.repo_id)
    sp.set('path', params.path)
    if (params.start_line && params.start_line > 0) sp.set('start_line', String(params.start_line))
    if (params.end_line && params.end_line > 0) sp.set('end_line', String(params.end_line))
    try {
      const raw = await this.requestJson<Partial<SourceFileResponse>>(
        `/api/v1/source?${sp.toString()}`,
        { method: 'GET' },
        8000,
      )
      return {
        repo_id: raw.repo_id ?? params.repo_id,
        path: raw.path ?? params.path,
        relative_path: raw.relative_path ?? raw.path ?? params.path,
        language: raw.language ?? null,
        content: typeof raw.content === 'string' ? raw.content : '',
        start_line: typeof raw.start_line === 'number' ? raw.start_line : (params.start_line ?? 1),
        end_line: typeof raw.end_line === 'number' ? raw.end_line : 0,
        total_lines: typeof raw.total_lines === 'number' ? raw.total_lines : 0,
        found: raw.found !== false,
        truncated: Boolean(raw.truncated),
        truncation_reason: raw.truncation_reason ?? null,
        warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
      }
    } catch {
      return null
    }
  }

  async fetchUseCaseDiagram(
    repoId?: string,
    mode: 'detailed' | 'grouped' = 'detailed',
  ): Promise<UmlUseCaseModel | null> {
    const sp = new URLSearchParams()
    if (repoId) sp.set('repo_id', repoId)
    sp.set('mode', mode)
    try {
      const raw = await this.requestJson<Partial<UmlUseCaseModel>>(
        `/api/v1/diagrams/usecase?${sp.toString()}`,
        { method: 'GET' },
        10_000,
      )
      return normalizeUmlUseCaseModel(raw, repoId ?? 'System')
    } catch {
      return null
    }
  }

  async analyzeRepository(
    req: AnalyzeRequest,
    maxNodes = 25000,
  ): Promise<{
    summary: AnalyzeResponse
    snapshot?: GraphSnapshot
  }> {
    const payload = {
      repo_id: req.repo_id,
      path: req.path,
      incremental: req.incremental ?? true,
      ...(req.pdg !== undefined ? { pdg: req.pdg } : {}),
    }
    const raw = await this.requestJson<AnalyzeResponse>(
      '/api/v1/analyze',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      30_000,
    )

    if (Array.isArray(raw.nodes) && Array.isArray(raw.edges)) {
      return {
        summary: raw,
        snapshot: {
          repo_id: raw.repo_id,
          nodes: raw.nodes as SymbolNode[],
          edges: raw.edges as RelationEdge[],
          clusters: Array.isArray(raw.clusters) ? (raw.clusters as FunctionalCluster[]) : [],
          processes: Array.isArray(raw.processes) ? (raw.processes as ExecutionFlow[]) : [],
          language_breakdown: raw.language_breakdown ?? {},
        },
      }
    }

    const snapshot = await this.fetchGraph(raw.repo_id, maxNodes).catch(() => undefined)
    return { summary: raw, snapshot }
  }

  async fetchImpact(params: {
    repo_id?: string
    target: string
    file_path?: string
    direction?: ImpactDirection
    max_depth?: number
    min_confidence?: number
    profile?: ImpactProfile
  }): Promise<ImpactReport> {
    const payload = {
      repo_id: params.repo_id,
      target: params.target,
      ...(params.file_path ? { file_path: params.file_path } : {}),
      direction: params.direction ?? 'upstream',
      max_depth: params.max_depth ?? 3,
      min_confidence: params.min_confidence ?? 0.3,
      profile: params.profile ?? 'dependency',
    }
    const raw = await this.requestJson<ImpactReport>('/api/v1/impact', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
    return {
      ...raw,
      risk_level: normalizeRiskLevel(raw.risk_level),
      risk_score: normalizeRiskScore(raw.risk_score),
      blast_radius_count: typeof raw.blast_radius_count === 'number' ? raw.blast_radius_count : 0,
      target_symbols: Array.isArray(raw.target_symbols) ? raw.target_symbols : [],
      affected_files: Array.isArray(raw.affected_files) ? raw.affected_files : [],
      affected_processes: Array.isArray(raw.affected_processes) ? raw.affected_processes : [],
      affected_clusters: Array.isArray(raw.affected_clusters) ? raw.affected_clusters : [],
      affected_edges: Array.isArray(raw.affected_edges) ? raw.affected_edges : [],
      by_depth: raw.by_depth ?? {},
      summary: raw.summary ?? '',
    }
  }

  async queryGraph(params: {
    repo_id?: string
    query: string
    limit?: number
  }): Promise<QueryResponse> {
    const payload = {
      repo_id: params.repo_id,
      query: params.query,
      limit: params.limit ?? 12,
      include_source: true,
      include_flows: true,
    }
    const raw = await this.requestJson<{
      repo_id?: string
      query?: string
      hits?: Array<Record<string, unknown>>
      processes?: ExecutionFlow[]
      clusters?: FunctionalCluster[]
    }>('/api/v1/query', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
    return {
      repo_id: raw.repo_id ?? params.repo_id ?? 'default',
      query: raw.query ?? params.query,
      hits: Array.isArray(raw.hits) ? raw.hits.map(normalizeSearchHit) : [],
      processes: Array.isArray(raw.processes) ? raw.processes : [],
      clusters: Array.isArray(raw.clusters) ? raw.clusters : [],
    }
  }

  async fetchContext(params: {
    repo_id?: string
    symbol: string
    file_path?: string
  }): Promise<SymbolContext> {
    const payload = {
      repo_id: params.repo_id,
      symbol: params.symbol,
      file_path: params.file_path,
      include_source: true,
      include_callers: true,
      include_callees: true,
    }
    const raw = await this.requestJson<SymbolContext>('/api/v1/context', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
    return {
      symbol: raw.symbol,
      callers: Array.isArray(raw.callers) ? raw.callers : [],
      callees: Array.isArray(raw.callees) ? raw.callees : [],
      importers: Array.isArray(raw.importers) ? raw.importers : [],
      type_refs: Array.isArray(raw.type_refs) ? raw.type_refs : [],
      incoming: Array.isArray(raw.incoming) ? raw.incoming : undefined,
      outgoing: Array.isArray(raw.outgoing) ? raw.outgoing : undefined,
      cluster: raw.cluster ?? null,
      processes: Array.isArray(raw.processes) ? raw.processes : [],
      source_snippet: raw.source_snippet ?? null,
      source_content: raw.source_content ?? null,
    }
  }

  async detectChanges(params: {
    repo_id?: string
    base_ref?: string
    head_ref?: string
    changed_files?: string[]
  }): Promise<ChangeImpactReport> {
    const payload = {
      repo_id: params.repo_id,
      base_ref: params.base_ref,
      head_ref: params.head_ref,
      changed_files: params.changed_files,
      include_impact: true,
    }
    const raw = await this.requestJson<ChangeImpactReport>('/api/v1/changes', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
    const impact = raw.impact
      ? {
          ...raw.impact,
          risk_level: normalizeRiskLevel(raw.impact.risk_level),
          risk_score: normalizeRiskScore(raw.impact.risk_score),
          blast_radius_count:
            typeof raw.impact.blast_radius_count === 'number' ? raw.impact.blast_radius_count : 0,
          target_symbols: Array.isArray(raw.impact.target_symbols) ? raw.impact.target_symbols : [],
          affected_files: Array.isArray(raw.impact.affected_files) ? raw.impact.affected_files : [],
          affected_processes: Array.isArray(raw.impact.affected_processes)
            ? raw.impact.affected_processes
            : [],
          affected_clusters: Array.isArray(raw.impact.affected_clusters)
            ? raw.impact.affected_clusters
            : [],
          by_depth: raw.impact.by_depth ?? {},
          summary: raw.impact.summary ?? '',
        }
      : raw.impact
    return {
      ...raw,
      impact,
    }
  }

  async explainFailure(params: {
    repo_id?: string
    stacktrace: string
    error_message?: string
  }): Promise<FailurePathReport> {
    const payload = {
      repo_id: params.repo_id,
      stacktrace: params.stacktrace,
      error_message: params.error_message,
    }
    try {
      return await this.requestJson<FailurePathReport>('/api/v1/explain-failure', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    } catch {
      return await this.requestJson<FailurePathReport>('/api/v1/failure-path', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    }
  }

  async planRename(params: {
    repo_id?: string
    symbol: string
    new_name: string
    file_path?: string
  }): Promise<RenamePlan> {
    return await this.requestJson<RenamePlan>('/api/v1/rename-plan', {
      method: 'POST',
      body: JSON.stringify(params),
    })
  }

  async fetchPdgOverview(repoId?: string): Promise<PdgIndexData> {
    const qs = repoId ? `?repo_id=${encodeURIComponent(repoId)}` : ''
    const raw = await this.requestJson<Partial<PdgIndexData>>(`/api/v1/pdg${qs}`, {
      method: 'GET',
    })
    return {
      enabled: Boolean(raw.enabled),
      taint_model_version: raw.taint_model_version ?? 'vg-pdg-taint-v3',
      functions: Array.isArray(raw.functions) ? raw.functions : [],
      taint_findings: Array.isArray(raw.taint_findings) ? raw.taint_findings : [],
      sanitizer_kills: Array.isArray(raw.sanitizer_kills) ? raw.sanitizer_kills : [],
      stats: raw.stats ?? {
        functions_analyzed: 0,
        basic_blocks: 0,
        cfg_edges: 0,
        cdg_edges: 0,
        reaching_def_edges: 0,
        taint_findings: 0,
        sanitizer_kills: 0,
      },
    }
  }

  async queryPdg(params: {
    repo_id?: string
    target: string
    mode?: PdgQueryMode
    limit?: number
  }): Promise<PdgQueryReport> {
    const raw = await this.requestJson<Partial<PdgQueryReport>>('/api/v1/pdg/query', {
      method: 'POST',
      body: JSON.stringify({
        repo_id: params.repo_id,
        target: params.target,
        mode: params.mode ?? 'controls',
        limit: params.limit ?? 100,
      }),
    })
    return {
      pdg_enabled: Boolean(raw.pdg_enabled),
      note: raw.note ?? null,
      mode: raw.mode ?? params.mode ?? 'controls',
      target: raw.target ?? params.target,
      matched_functions: raw.matched_functions ?? 0,
      total_edges: raw.total_edges ?? 0,
      truncated: Boolean(raw.truncated),
      controls: Array.isArray(raw.controls) ? raw.controls : [],
      flows: Array.isArray(raw.flows) ? raw.flows : [],
      blocks: Array.isArray(raw.blocks) ? raw.blocks : [],
      cfg_edges: Array.isArray(raw.cfg_edges) ? raw.cfg_edges : [],
      function_summaries: Array.isArray(raw.function_summaries) ? raw.function_summaries : [],
    }
  }

  async fetchPdgImpact(params: {
    repo_id?: string
    target: string
    line?: number
    max_depth?: number
  }): Promise<PdgImpactReport> {
    const raw = await this.requestJson<Partial<PdgImpactReport>>('/api/v1/pdg/impact', {
      method: 'POST',
      body: JSON.stringify({
        repo_id: params.repo_id,
        target: params.target,
        ...(params.line ? { line: params.line } : {}),
        max_depth: params.max_depth ?? 3,
      }),
    })
    return {
      pdg_result_version: raw.pdg_result_version ?? 3,
      mode: raw.mode ?? 'pdg',
      pdg_enabled: Boolean(raw.pdg_enabled),
      risk: normalizeRiskLevel(raw.risk),
      target_id: raw.target_id ?? null,
      target_name: raw.target_name ?? params.target,
      line: raw.line ?? params.line ?? null,
      affected_statement_count: raw.affected_statement_count ?? 0,
      affected_statements: Array.isArray(raw.affected_statements) ? raw.affected_statements : [],
      by_depth: raw.by_depth ?? {},
      interprocedural_callees: Array.isArray(raw.interprocedural_callees)
        ? raw.interprocedural_callees
        : [],
      taint_findings_in_target: Array.isArray(raw.taint_findings_in_target)
        ? raw.taint_findings_in_target
        : [],
      note: raw.note ?? null,
    }
  }

  async explainTaint(params: {
    repo_id?: string
    target?: string
    sink_kind?: SinkKind
    limit?: number
  } = {}): Promise<TaintExplainReport> {
    const raw = await this.requestJson<Partial<TaintExplainReport>>('/api/v1/taint', {
      method: 'POST',
      body: JSON.stringify({
        repo_id: params.repo_id,
        ...(params.target ? { target: params.target } : {}),
        ...(params.sink_kind ? { sink_kind: params.sink_kind } : {}),
        limit: params.limit ?? 50,
      }),
    })
    return {
      pdg_enabled: Boolean(raw.pdg_enabled),
      note: raw.note ?? null,
      target: raw.target ?? params.target ?? null,
      total_findings: raw.total_findings ?? 0,
      truncated: Boolean(raw.truncated),
      findings: Array.isArray(raw.findings) ? raw.findings : [],
      sanitizer_kills: Array.isArray(raw.sanitizer_kills) ? raw.sanitizer_kills : [],
      stats: raw.stats ?? {
        functions_analyzed: 0,
        basic_blocks: 0,
        cfg_edges: 0,
        cdg_edges: 0,
        reaching_def_edges: 0,
        taint_findings: 0,
        sanitizer_kills: 0,
      },
    }
  }

  async triggerGitWebhook(params: {
    repo_id: string
    changed_files: string[]
    ref?: string
  }): Promise<{
    accepted: boolean
    repo_id: string
    risk_level: RiskLevel
    blast_radius_count: number
    event_type: string
  }> {
    return await this.requestJson('/api/v1/webhooks/git', {
      method: 'POST',
      body: JSON.stringify({
        repo_id: params.repo_id,
        changed_files: params.changed_files,
        ref: params.ref ?? 'refs/pull/418/head',
      }),
    })
  }

  async fetchArchitecture(repoId?: string): Promise<ArchitectureReport> {
    const qs = repoId ? `?repo_id=${encodeURIComponent(repoId)}` : ''
    const raw = await this.requestJson<Partial<ArchitectureReport>>(`/api/v1/architecture${qs}`, {
      method: 'GET',
    })
    return {
      projectId: raw.projectId ?? raw.repo_id ?? repoId ?? 'default',
      repo_id: raw.repo_id ?? raw.projectId ?? repoId ?? 'default',
      summaryCounts: raw.summaryCounts ?? {},
      layers: Array.isArray(raw.layers) ? raw.layers : [],
      layerFlows: raw.layerFlows ?? {},
      patterns: raw.patterns ?? {},
      namingConventions: raw.namingConventions ?? {},
      clusters: Array.isArray(raw.clusters) ? raw.clusters : [],
      processes: Array.isArray(raw.processes) ? raw.processes : [],
      languageBreakdown: raw.languageBreakdown ?? {},
      umlUseCase: normalizeUmlUseCaseModel(
        raw.umlUseCase,
        raw.repo_id ?? raw.projectId ?? repoId ?? 'System',
      ),
      warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
    }
  }

  async fetchTasks(repoId?: string): Promise<TaskDagSnapshot> {
    const qs = repoId ? `?repo_id=${encodeURIComponent(repoId)}` : ''
    const raw = await this.requestJson<Partial<TaskDagSnapshot>>(`/api/v1/tasks${qs}`, {
      method: 'GET',
    })
    return {
      tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
      events: Array.isArray(raw.events) ? raw.events : [],
    }
  }

  async postTaskAction(payload: Record<string, unknown>): Promise<TaskDagSnapshot & { task?: unknown }> {
    const raw = await this.requestJson<Partial<TaskDagSnapshot> & { task?: unknown }>(
      '/api/v1/tasks',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    )
    return {
      tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
      events: Array.isArray(raw.events) ? raw.events : [],
      task: raw.task,
    }
  }

  async probeMcpTools(): Promise<{
    reachable: boolean
    toolNames: string[]
    tools: McpToolDefinition[]
    latencyMs: number
  }> {
    const t0 = performance.now()
    const rpc = await this.requestJson<{
      result?: { tools?: McpToolDefinition[] }
    }>(
      '/mcp',
      {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {},
        }),
      },
      3000,
    )
    const latencyMs = Math.max(1, Math.round(performance.now() - t0))
    const tools = Array.isArray(rpc.result?.tools) ? rpc.result.tools : []
    return {
      reachable: true,
      toolNames: tools.map((t) => t.name),
      tools,
      latencyMs,
    }
  }

  async callMcpTool(
    name: string,
    args: Record<string, unknown> = {},
    id: number | string = Date.now(),
  ): Promise<{
    jsonrpc: string
    id: number | string
    result?: {
      content?: Array<{ type: string; text: string }>
      structuredContent?: unknown
      isError?: boolean
    }
    error?: { code: number; message: string }
  }> {
    return await this.requestJson(
      '/mcp',
      {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: {
            name,
            arguments: args,
          },
        }),
      },
      12_000,
    )
  }

  async syncFiles(
    repoId: string,
    changedFiles: string[],
    removedFiles: string[] = [],
  ): Promise<boolean> {
    try {
      await this.requestJson<unknown>(
        `/api/v1/repos/${encodeURIComponent(repoId)}/sync-files`,
        {
          method: 'POST',
          body: JSON.stringify({
            paths: changedFiles,
            changed_files: changedFiles,
            removed_files: removedFiles,
          }),
        },
        30000,
      )
      return true
    } catch {
      return false
    }
  }

  subscribeEvents(
    onEvent: (evt: VibeGraphSseEvent) => void,
    onStatusChange?: (connected: boolean) => void,
  ): () => void {
    const baseOrigin =
      typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
        ? window.location.origin
        : 'http://127.0.0.1:8585'
    const streamUrl = new URL(`${this.baseUrl}/api/v1/events/stream`, baseOrigin)
    if (this.apiKey) {
      streamUrl.searchParams.set('api_key', this.apiKey)
    }

    let es: EventSource | null = null
    try {
      es = new EventSource(streamUrl.toString())
    } catch {
      onStatusChange?.(false)
      return () => {}
    }

    const handleRawEvent = (eventName: string) => (msg: MessageEvent) => {
      try {
        const parsed = JSON.parse(msg.data) as Partial<VibeGraphSseEvent>
        onEvent({
          id: parsed.id ?? `sse-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          event_type: parsed.event_type ?? eventName,
          repo_id: parsed.repo_id ?? 'default',
          timestamp: parsed.timestamp ?? new Date().toISOString(),
          risk_level: parsed.risk_level ? normalizeRiskLevel(parsed.risk_level) : null,
          summary: parsed.summary ?? `Event ${parsed.event_type ?? eventName}`,
          data: parsed.data,
        })
      } catch {
        // ignore heartbeat frames
      }
    }

    es.onopen = () => {
      onStatusChange?.(true)
    }

    es.onerror = () => {
      onStatusChange?.(false)
    }

    const eventNames = [
      'message',
      'vibegraph_event',
      'blast_radius_alert',
      'index_completed',
      'architecture_drift',
      'architecture_drift_alert',
    ]
    for (const name of eventNames) {
      es.addEventListener(name, handleRawEvent(name) as EventListener)
    }

    return () => {
      es?.close()
      onStatusChange?.(false)
    }
  }
}

export const vgClient = new VgServerClient()
