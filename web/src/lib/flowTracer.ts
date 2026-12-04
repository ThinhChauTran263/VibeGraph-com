/**
 * Unified Flow Tracer & HTTP Route Normalizer.
 *
 * Merges server-computed `ExecutionFlow[]` (from `/api/v1/flows` or `snapshot.processes`)
 * with client-side route/endpoint discovery from `route` / `handles_route` / `calls` edges
 * so every HTTP endpoint and execution entry spine displays crisp method badges, route paths,
 * humanized domain tags, ordered steps, and graph highlight sets.
 */
import type { ExecutionFlow, GraphSnapshot, RelationEdge, SymbolNode } from '@/types/vibegraph'

export interface UnifiedFlowStep {
  index: number
  nodeId: string
  name: string
  qualifiedName: string
  kind: string
  declaringType?: string
  springLayer?: string
  filePath: string
  line: number
  relationFromPrev?: string
}

export interface UnifiedFlowItem {
  id: string
  kind: 'endpoint' | 'process'
  httpMethod: string
  routePath: string
  title: string
  displayTitle: string
  domain: string
  entryId: string
  steps: UnifiedFlowStep[]
  edgeIds: string[]
  stepCount: number
  fileCount: number
  complete: boolean
}

const HTTP_VERBS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
const CLASS_SUFFIXES =
  /(Controller|RestController|Service|ServiceImpl|Impl|Repository|Repo|Manager|Component|Handler|Router|Endpoint)$/i

function humanize(identifier: string): string {
  const base = identifier.split(/[.:/]/).filter(Boolean).pop() ?? identifier
  const stripped = base.replace(CLASS_SUFFIXES, '') || base
  const spaced = stripped
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim()
  if (!spaced) return 'General'
  return spaced.replace(/\b\w/g, (c) => c.toUpperCase())
}

function parseHttpFromText(text: string): { method: string; path: string } {
  const clean = text.trim()
  const match = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+([^\s→>-]+)/i.exec(clean)
  if (match) {
    return { method: match[1]!.toUpperCase(), path: match[2]! }
  }
  const pathMatch = /(\/[a-zA-Z0-9_./:{}-]+)/.exec(clean)
  return { method: '', path: pathMatch?.[1] ?? '' }
}

function edgeKeyOf(edge: RelationEdge): string {
  return edge.id || `${edge.source_id}->${edge.target_id}::${edge.kind}`
}

function inferDomain(
  node: SymbolNode | undefined,
  routePath: string,
  explicit?: string | null,
): string {
  if (explicit && explicit.trim()) return explicit.trim()
  if (routePath) {
    const segs = routePath
      .split('/')
      .filter((s) => s && s !== 'api' && !/^v\d+$/i.test(s) && !s.startsWith('{') && !s.startsWith(':'))
    if (segs[0]) return humanize(segs[0])
  }
  if (node) {
    const parts = node.qualified_name.split(/[.:]/).filter(Boolean)
    const owner = parts.length >= 2 ? parts[parts.length - 2]! : node.name
    return humanize(owner)
  }
  return 'General'
}

function pickDisplayTitle(
  httpMethod: string,
  routePath: string,
  steps: UnifiedFlowStep[],
  rawLabel: string,
): string {
  // When HTTP method & route path are already shown on badge + mono line 2,
  // elevate the concrete handler/terminal symbol so card line 1 is instantly scannable.
  if (httpMethod && routePath) {
    const arrowParts = rawLabel.split(/\s*(?:→|->)\s*/).filter(Boolean)
    const fromArrow = arrowParts.length >= 2 ? arrowParts[arrowParts.length - 1]!.trim() : ''
    if (fromArrow && !fromArrow.startsWith('/')) {
      return fromArrow
    }
    const handler = steps.find((s) => s.kind !== 'route') ?? steps[steps.length - 1]
    if (handler && handler.name && !handler.name.startsWith('/') && handler.name !== routePath) {
      return handler.name
    }
    return routePath
  }
  return rawLabel
}

function normalizeServerFlow(
  proc: ExecutionFlow,
  nodeById: Map<string, SymbolNode>,
  edgeIndex: Map<string, RelationEdge>,
): UnifiedFlowItem {
  const entryNode = nodeById.get(proc.entry_point_id) ?? nodeById.get(proc.steps[0]?.symbol_id ?? '')
  const parsed = parseHttpFromText(proc.label)

  const rawMethod =
    proc.http_method ||
    entryNode?.metadata?.httpMethod ||
    entryNode?.metadata?.http_method ||
    parsed.method ||
    ''
  const httpMethod = HTTP_VERBS.has(rawMethod.toUpperCase()) ? rawMethod.toUpperCase() : ''

  const routePath =
    proc.route_path ||
    entryNode?.metadata?.routePath ||
    entryNode?.metadata?.route_path ||
    parsed.path ||
    ''

  const steps: UnifiedFlowStep[] = proc.steps.map((s, idx) => {
    const node = nodeById.get(s.symbol_id)
    const shortName = s.name || node?.name || s.qualified_name.split(/[.:]/).pop() || s.symbol_id
    return {
      index: idx + 1,
      nodeId: s.symbol_id,
      name: shortName,
      qualifiedName: s.qualified_name || node?.qualified_name || shortName,
      kind: s.kind || node?.kind || 'method',
      declaringType: s.declaring_type ?? undefined,
      springLayer: node?.metadata?.springLayer ?? undefined,
      filePath: s.file_path || node?.file_path || '',
      line: s.line || node?.start_line || 1,
      relationFromPrev: s.relation_from_prev ?? undefined,
    }
  })

  const edgeIds: string[] = Array.isArray(proc.edge_ids) && proc.edge_ids.length > 0 ? [...proc.edge_ids] : []
  if (edgeIds.length === 0) {
    for (let i = 0; i < steps.length - 1; i++) {
      const a = steps[i]!.nodeId
      const b = steps[i + 1]!.nodeId
      const direct = edgeIndex.get(`${a}\0${b}`) ?? edgeIndex.get(`${b}\0${a}`)
      if (direct) edgeIds.push(edgeKeyOf(direct))
    }
  }

  const distinctFiles = new Set(steps.map((s) => s.filePath).filter(Boolean)).size
  const terminal = steps[steps.length - 1]
  const cleanTitle =
    httpMethod && routePath
      ? `${httpMethod} ${routePath}${terminal && !proc.label.includes('→') ? ` → ${terminal.name}` : ''}`
      : proc.label
  const displayTitle = pickDisplayTitle(httpMethod, routePath, steps, cleanTitle)

  return {
    id: proc.process_id,
    kind: httpMethod || proc.entry_kind === 'route' ? 'endpoint' : 'process',
    httpMethod,
    routePath,
    title: cleanTitle,
    displayTitle,
    domain: inferDomain(entryNode, routePath, proc.domain),
    entryId: proc.entry_point_id || steps[0]?.nodeId || proc.process_id,
    steps,
    edgeIds,
    stepCount: steps.length,
    fileCount: proc.file_count ?? distinctFiles,
    complete: steps.length >= 2,
  }
}

/** Build the deduplicated, sorted flow list from live backend flows + snapshot routes. */
export function buildUnifiedFlows(
  snapshot: GraphSnapshot,
  backendFlows?: ExecutionFlow[] | null,
): UnifiedFlowItem[] {
  const nodeById = new Map<string, SymbolNode>()
  for (const n of snapshot.nodes) nodeById.set(n.id, n)

  const edgeIndex = new Map<string, RelationEdge>()
  const outCalls = new Map<string, RelationEdge[]>()
  for (const e of snapshot.edges) {
    edgeIndex.set(`${e.source_id}\0${e.target_id}`, e)
    if (
      e.kind === 'calls' ||
      e.kind === 'handles_route' ||
      e.kind === 'implements' ||
      e.kind === 'overrides' ||
      e.kind === 'returns' ||
      e.kind === 'reads' ||
      e.kind === 'writes'
    ) {
      const list = outCalls.get(e.source_id)
      if (list) list.push(e)
      else outCalls.set(e.source_id, [e])
    }
  }

  const sourceFlows =
    backendFlows && backendFlows.length > 0 ? backendFlows : snapshot.processes

  const items: UnifiedFlowItem[] = []
  const seenEntries = new Set<string>()
  const seenSignatures = new Set<string>()

  for (const proc of sourceFlows) {
    if (!proc.steps || proc.steps.length === 0) continue
    const item = normalizeServerFlow(proc, nodeById, edgeIndex)
    const stepSeqSig = `${item.entryId}::${item.steps.map((s) => s.nodeId).join('>')}`
    const terminalName = item.steps[item.steps.length - 1]?.name ?? ''
    const semanticSig = item.routePath
      ? `${item.httpMethod}|${item.routePath}|${terminalName}|${item.stepCount}`
      : `${item.entryId}|${terminalName}|${item.stepCount}`
    if (seenSignatures.has(stepSeqSig) || seenSignatures.has(semanticSig)) {
      continue
    }
    seenSignatures.add(stepSeqSig)
    seenSignatures.add(semanticSig)
    items.push(item)
    seenEntries.add(item.entryId)
    if (item.routePath) seenEntries.add(`${item.httpMethod} ${item.routePath}`)
  }

  // Supplement with any `route` nodes in the graph not already covered by server flows
  for (const node of snapshot.nodes) {
    if (node.kind !== 'route') continue
    const parsed = parseHttpFromText(node.name)
    const method = (node.metadata?.httpMethod || node.metadata?.http_method || parsed.method || '').toUpperCase()
    const path = node.metadata?.routePath || node.metadata?.route_path || parsed.path || node.name
    const sig = `${method} ${path}`
    if (seenEntries.has(node.id) || (path && seenEntries.has(sig))) continue
    seenEntries.add(node.id)
    seenEntries.add(sig)

    // Trace up to 8 hops forward via BFS
    const visited = new Set<string>([node.id])
    const steps: UnifiedFlowStep[] = [
      {
        index: 1,
        nodeId: node.id,
        name: node.name,
        qualifiedName: node.qualified_name,
        kind: node.kind,
        filePath: node.file_path,
        line: node.start_line,
      },
    ]
    const edgeIds: string[] = []
    let cursor = node.id
    for (let depth = 0; depth < 7; depth++) {
      const nextEdge = (outCalls.get(cursor) ?? []).find((e) => !visited.has(e.target_id))
      if (!nextEdge) break
      const nextNode = nodeById.get(nextEdge.target_id)
      if (!nextNode) break
      visited.add(nextNode.id)
      edgeIds.push(edgeKeyOf(nextEdge))
      steps.push({
        index: steps.length + 1,
        nodeId: nextNode.id,
        name: nextNode.name,
        qualifiedName: nextNode.qualified_name,
        kind: nextNode.kind,
        springLayer: nextNode.metadata?.springLayer,
        filePath: nextNode.file_path,
        line: nextNode.start_line,
        relationFromPrev: nextEdge.kind,
      })
      cursor = nextNode.id
    }

    const terminal = steps[steps.length - 1]
    const files = new Set(steps.map((s) => s.filePath).filter(Boolean)).size
    const cleanMethod = HTTP_VERBS.has(method) ? method : ''
    const fullTitle = `${cleanMethod ? `${cleanMethod} ` : ''}${path}${terminal && terminal.nodeId !== node.id ? ` → ${terminal.name}` : ''}`
    items.push({
      id: `route-${node.id}`,
      kind: 'endpoint',
      httpMethod: cleanMethod,
      routePath: path,
      title: fullTitle,
      displayTitle: pickDisplayTitle(cleanMethod, path, steps, fullTitle),
      domain: inferDomain(node, path),
      entryId: node.id,
      steps,
      edgeIds,
      stepCount: steps.length,
      fileCount: files,
      complete: steps.length >= 2,
    })
  }

  return items.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'endpoint' ? -1 : 1
    if (a.httpMethod !== b.httpMethod) {
      if (!a.httpMethod) return 1
      if (!b.httpMethod) return -1
      return a.httpMethod.localeCompare(b.httpMethod)
    }
    return a.title.localeCompare(b.title)
  })
}

export function describeUnifiedFlow(item: UnifiedFlowItem): string {
  const first = item.steps[0]
  const last = item.steps[item.steps.length - 1]
  if (!first || !last) return 'No steps recorded for this flow.'
  const entry =
    item.kind === 'endpoint' && item.routePath
      ? `${item.httpMethod || 'HTTP'} ${item.routePath}`
      : `${first.name}()`
  const tail = last.nodeId !== first.nodeId ? ` ending at ${last.name}` : ''
  return `Traces ${entry} across ${item.stepCount} step${item.stepCount === 1 ? '' : 's'} in ${item.fileCount} file${item.fileCount === 1 ? '' : 's'}${tail}.`
}
