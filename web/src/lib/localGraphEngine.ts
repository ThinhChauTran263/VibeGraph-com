import type {
  ChangeImpactReport,
  ExecutionFlow,
  FailurePathReport,
  FunctionalCluster,
  GraphSnapshot,
  ImpactDirection,
  ImpactedSymbol,
  ImpactProfile,
  ImpactReport,
  PlannedEdit,
  QueryResponse,
  RelationEdge,
  RelationKind,
  RenamePlan,
  ResolvedFrame,
  RiskLevel,
  SearchHit,
  SymbolContext,
  SymbolNode,
} from '@/types/vibegraph'

const PROFILE_EDGE_ALLOWLIST: Record<ImpactProfile, Set<RelationKind>> = {
  call_graph: new Set(['calls', 'handles_route', 'instantiates', 'overrides', 'step_in_flow']),
  dependency: new Set([
    'calls',
    'imports',
    'extends',
    'implements',
    'overrides',
    'instantiates',
    'injects',
    'handles_route',
  ]),
  structural: new Set([
    'defines',
    'contains',
    'extends',
    'implements',
    'imports',
    'calls',
    'handles_route',
  ]),
  type_data_flow: new Set([
    'calls',
    'reads',
    'writes',
    'type_of',
    'returns',
    'parameter_type',
    'throws',
    'catches',
    'step_in_flow',
    'handles_route',
  ]),
}

export function resolveTargetSymbols(snapshot: GraphSnapshot, target: string): SymbolNode[] {
  const q = target.trim()
  if (!q) return snapshot.nodes.slice(0, 1)

  const exactId = snapshot.nodes.filter((n) => n.id === q)
  if (exactId.length > 0) return exactId

  const qLower = q.toLowerCase()
  const exactName = snapshot.nodes.filter(
    (n) =>
      n.name.toLowerCase() === qLower ||
      n.qualified_name.toLowerCase() === qLower ||
      n.file_path.toLowerCase() === qLower,
  )
  if (exactName.length > 0) return exactName

  const partial = snapshot.nodes.filter(
    (n) =>
      n.name.toLowerCase().includes(qLower) ||
      n.qualified_name.toLowerCase().includes(qLower) ||
      n.file_path.toLowerCase().includes(qLower),
  )
  return partial.slice(0, 3)
}

function classifyRisk(
  blastCount: number,
  fileCount: number,
  processCount: number,
  clusterCount: number,
): { level: RiskLevel; score: number } {
  const raw =
    blastCount * 6.5 + fileCount * 4.5 + processCount * 9.0 + Math.max(0, clusterCount - 1) * 7.5
  const score = Math.min(100, Math.round(raw * 10) / 10)
  if (score >= 70 || blastCount >= 9 || processCount >= 3) {
    return { level: 'CRITICAL', score }
  }
  if (score >= 45 || blastCount >= 5 || processCount >= 2) {
    return { level: 'HIGH', score }
  }
  if (score >= 20 || blastCount >= 2) {
    return { level: 'MEDIUM', score }
  }
  return { level: 'LOW', score }
}

export function computeLocalImpact(
  snapshot: GraphSnapshot,
  target: string,
  direction: ImpactDirection = 'upstream',
  maxDepth = 3,
  minConfidence = 0.3,
  profile: ImpactProfile = 'dependency',
): ImpactReport {
  const clampedDepth = Math.max(1, Math.min(6, maxDepth))
  const seeds = resolveTargetSymbols(snapshot, target)
  const nodeMap = new Map<string, SymbolNode>(snapshot.nodes.map((n) => [n.id, n]))
  const allowedKinds = PROFILE_EDGE_ALLOWLIST[profile] ?? PROFILE_EDGE_ALLOWLIST.dependency

  const visited = new Set<string>(seeds.map((s) => s.id))
  const byDepth: Record<string, ImpactedSymbol[]> = {}
  const allImpacted: ImpactedSymbol[] = []

  interface QueueEntry {
    nodeId: string
    depth: number
    confidence: number
    path: string[]
  }

  const queue: QueueEntry[] = seeds.map((s) => ({
    nodeId: s.id,
    depth: 0,
    confidence: 1.0,
    path: [s.name],
  }))

  while (queue.length > 0) {
    const current = queue.shift()!
    if (current.depth >= clampedDepth) continue

    for (const edge of snapshot.edges) {
      if (!allowedKinds.has(edge.kind)) continue

      let nextId: string | null = null
      if ((direction === 'upstream' || direction === 'both') && edge.target_id === current.nodeId) {
        nextId = edge.source_id
      } else if (
        (direction === 'downstream' || direction === 'both') &&
        edge.source_id === current.nodeId
      ) {
        nextId = edge.target_id
      }

      if (!nextId || visited.has(nextId)) continue
      const nextNode = nodeMap.get(nextId)
      if (!nextNode) continue

      const nextConf = Math.round(current.confidence * edge.confidence * 1000) / 1000
      if (nextConf < minConfidence) continue

      visited.add(nextId)
      const nextDepth = current.depth + 1
      const nextPath = [...current.path, nextNode.name]

      const item: ImpactedSymbol = {
        node: nextNode,
        depth: nextDepth,
        confidence: nextConf,
        via_edge: edge.kind,
        path: nextPath,
      }

      const key = String(nextDepth)
      if (!byDepth[key]) byDepth[key] = []
      byDepth[key].push(item)
      allImpacted.push(item)

      queue.push({
        nodeId: nextId,
        depth: nextDepth,
        confidence: nextConf,
        path: nextPath,
      })
    }
  }

  const touchedIds = new Set<string>([
    ...seeds.map((s) => s.id),
    ...allImpacted.map((item) => item.node.id),
  ])

  const affectedFiles = Array.from(
    new Set(allImpacted.map((i) => i.node.file_path).filter(Boolean)),
  )
  const affectedClusters = Array.from(
    new Set(
      allImpacted
        .map((i) => i.node.cluster_id)
        .filter((cid): cid is string => typeof cid === 'string' && cid.length > 0),
    ),
  )
  const affectedProcesses = snapshot.processes
    .filter((proc) => proc.steps.some((step) => touchedIds.has(step.symbol_id)))
    .map((proc) => proc.label)

  const { level, score } = classifyRisk(
    allImpacted.length,
    affectedFiles.length,
    affectedProcesses.length,
    affectedClusters.length,
  )

  const targetLabel = seeds[0]?.name ?? target
  const summary =
    allImpacted.length === 0
      ? `No ${direction} symbols impacted within ${clampedDepth} hops for ${targetLabel} (${profile} profile).`
      : `${level} blast radius (${score}/100): ${allImpacted.length} impacted symbols across ${affectedFiles.length} files, ${affectedClusters.length} clusters, and ${affectedProcesses.length} execution flows.`

  return {
    repo_id: snapshot.repo_id,
    target,
    target_symbols: seeds,
    direction,
    max_depth: clampedDepth,
    risk_level: level,
    risk_score: score,
    blast_radius_count: allImpacted.length,
    affected_files: affectedFiles,
    affected_processes: affectedProcesses,
    affected_clusters: affectedClusters,
    by_depth: byDepth,
    summary,
  }
}

function tokenizeQuery(input: string): string[] {
  return input
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9#+]+/)
    .filter((t) => t.length >= 1)
}

export function computeLocalQuery(
  snapshot: GraphSnapshot,
  query: string,
  limit = 12,
): QueryResponse {
  const trimmed = query.trim()
  if (!trimmed) {
    return {
      repo_id: snapshot.repo_id,
      query,
      hits: snapshot.nodes.slice(0, limit).map((node, idx) => ({
        node,
        score: Math.round((1 - idx * 0.03) * 100) / 100,
        snippet: node.signature ?? node.doc_comment ?? null,
        match_kind: 'top_rank',
      })),
      processes: snapshot.processes.slice(0, 4),
      clusters: snapshot.clusters.slice(0, 4),
    }
  }

  const tokens = tokenizeQuery(trimmed)
  const hits: SearchHit[] = []

  for (const node of snapshot.nodes) {
    const hayName = node.name.toLowerCase()
    const hayQual = node.qualified_name.toLowerCase()
    const hayDoc = (node.doc_comment ?? '').toLowerCase()
    const haySig = (node.signature ?? '').toLowerCase()
    const hayFile = node.file_path.toLowerCase()
    const hayLang = node.language.toLowerCase()

    let score = 0
    for (const tok of tokens) {
      if (hayName === tok) score += 4.2
      else if (hayName.includes(tok)) score += 2.6
      if (hayQual.includes(tok)) score += 1.8
      if (hayLang === tok) score += 2.2
      if (hayFile.includes(tok)) score += 1.2
      if (haySig.includes(tok)) score += 1.0
      if (hayDoc.includes(tok)) score += 0.9
    }

    if (score > 0) {
      hits.push({
        node,
        score: Math.round(score * 100) / 100,
        snippet: node.metadata?.source?.split('\n').slice(0, 3).join('\n') ?? node.signature ?? null,
        match_kind: hayName.includes(tokens[0] ?? '') ? 'lexical+symbol' : 'hybrid_rrf',
      })
    }
  }

  hits.sort((a, b) => b.score - a.score)
  const topHits = hits.slice(0, limit)
  const hitIds = new Set(topHits.map((h) => h.node.id))

  const matchedProcesses = snapshot.processes.filter(
    (p) =>
      tokens.some((tok) => p.label.toLowerCase().includes(tok)) ||
      p.steps.some((s) => hitIds.has(s.symbol_id)),
  )

  const matchedClusters = snapshot.clusters.filter(
    (c) =>
      tokens.some(
        (tok) =>
          c.label.toLowerCase().includes(tok) ||
          c.keywords.some((kw) => kw.toLowerCase().includes(tok)),
      ) || c.member_ids.some((id) => hitIds.has(id)),
  )

  return {
    repo_id: snapshot.repo_id,
    query: trimmed,
    hits: topHits,
    processes: matchedProcesses,
    clusters: matchedClusters,
  }
}

export function computeLocalContext(
  snapshot: GraphSnapshot,
  symbolOrId: string,
  filePath?: string,
): SymbolContext | null {
  let candidates = resolveTargetSymbols(snapshot, symbolOrId)
  if (filePath) {
    const fileFiltered = candidates.filter((n) => n.file_path === filePath)
    if (fileFiltered.length > 0) candidates = fileFiltered
  }
  const symbol = candidates[0]
  if (!symbol) return null

  const nodeMap = new Map<string, SymbolNode>(snapshot.nodes.map((n) => [n.id, n]))
  const callers: SymbolNode[] = []
  const callees: SymbolNode[] = []
  const importers: SymbolNode[] = []
  const typeRefs: SymbolNode[] = []

  const pushUnique = (arr: SymbolNode[], item: SymbolNode | undefined) => {
    if (item && !arr.some((existing) => existing.id === item.id)) {
      arr.push(item)
    }
  }

  for (const edge of snapshot.edges) {
    if (edge.target_id === symbol.id) {
      const src = nodeMap.get(edge.source_id)
      if (edge.kind === 'imports') pushUnique(importers, src)
      else if (edge.kind === 'type_of' || edge.kind === 'extends' || edge.kind === 'implements')
        pushUnique(typeRefs, src)
      else pushUnique(callers, src)
    }
    if (edge.source_id === symbol.id) {
      const dst = nodeMap.get(edge.target_id)
      if (edge.kind === 'type_of' || edge.kind === 'returns' || edge.kind === 'parameter_type')
        pushUnique(typeRefs, dst)
      else pushUnique(callees, dst)
    }
  }

  const cluster: FunctionalCluster | null =
    snapshot.clusters.find(
      (c) => c.cluster_id === symbol.cluster_id || c.member_ids.includes(symbol.id),
    ) ?? null

  const processes: ExecutionFlow[] = snapshot.processes.filter((p) =>
    p.steps.some((s) => s.symbol_id === symbol.id),
  )

  const sourceSnippet =
    symbol.metadata?.source ??
    (symbol.signature
      ? `// ${symbol.file_path}:${symbol.start_line}-${symbol.end_line}\n${symbol.signature} {\n  // ...\n}`
      : null)

  return {
    symbol,
    callers,
    callees,
    importers,
    type_refs: typeRefs,
    cluster,
    processes,
    source_snippet: sourceSnippet,
  }
}

export function computeLocalChanges(
  snapshot: GraphSnapshot,
  changedFiles: string[],
): ChangeImpactReport {
  const cleanFiles = changedFiles.map((f) => f.trim()).filter(Boolean)
  const effectiveFiles =
    cleanFiles.length > 0
      ? cleanFiles
      : [snapshot.nodes[snapshot.nodes.length - 5]?.file_path ?? 'native/crc-c/src/fast_math.c']

  const changedSymbols = snapshot.nodes.filter((node) =>
    effectiveFiles.some(
      (cf) =>
        node.file_path.toLowerCase() === cf.toLowerCase() ||
        node.file_path.toLowerCase().endsWith(cf.toLowerCase()),
    ),
  )

  const primaryTarget = changedSymbols[0]?.id ?? effectiveFiles[0] ?? ''
  const baseImpact = computeLocalImpact(snapshot, primaryTarget, 'upstream', 4, 0.25, 'dependency')

  // Merge additional changed symbols if multiple files modified
  if (changedSymbols.length > 1) {
    for (const sym of changedSymbols.slice(1)) {
      if (!baseImpact.target_symbols.some((t) => t.id === sym.id)) {
        baseImpact.target_symbols.push(sym)
      }
    }
  }

  const affectedTests = Array.from(
    new Set([
      ...effectiveFiles.map((file) => {
        const stem = file.split('/').pop()?.replace(/\.[^.]+$/, '') ?? 'module'
        return `tests/${stem}_integration_test`
      }),
      ...baseImpact.affected_processes.map(
        (proc) => `e2e/${proc.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.spec`,
      ),
    ]),
  ).slice(0, 6)

  return {
    repo_id: snapshot.repo_id,
    changed_files: effectiveFiles,
    changed_symbols: changedSymbols,
    impact: baseImpact,
    affected_tests: affectedTests,
  }
}

export function computeLocalFailurePath(
  snapshot: GraphSnapshot,
  stacktrace: string,
  errorMessage?: string,
): FailurePathReport {
  const lines = stacktrace
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

  const frames: ResolvedFrame[] = []
  const matchedSymbols: SymbolNode[] = []

  for (const raw of lines) {
    if (!raw.startsWith('at ') && !raw.startsWith('Caused by:')) continue

    let matched: SymbolNode | null = null
    let extractedFile: string | null = null
    let extractedLine: number | null = null

    const locMatch = raw.match(/\(([^():]+):(\d+)\)/)
    if (locMatch) {
      extractedFile = locMatch[1] ?? null
      extractedLine = locMatch[2] ? Number(locMatch[2]) : null
    }

    for (const node of snapshot.nodes) {
      const shortName = node.name.split(/[.:#]/).pop() ?? node.name
      if (
        raw.includes(node.qualified_name) ||
        raw.includes(node.name) ||
        (extractedFile && node.file_path.endsWith(extractedFile) && raw.includes(shortName))
      ) {
        matched = node
        break
      }
    }

    if (matched && !matchedSymbols.some((m) => m.id === matched.id)) {
      matchedSymbols.push(matched)
    }

    frames.push({
      raw_frame: raw,
      file_path: matched?.file_path ?? extractedFile,
      line: extractedLine ?? matched?.start_line ?? null,
      function_name: matched?.name ?? raw.replace(/^at\s+/, '').split('(')[0]?.trim() ?? 'unknown',
      resolved_symbol: matched,
      is_in_project: Boolean(matched),
    })
  }

  // Deepest resolved symbols are primary root cause candidates, plus their direct callees
  const rootCauseCandidates = [...matchedSymbols].reverse()
  if (rootCauseCandidates.length > 0) {
    const deepest = rootCauseCandidates[0]!
    const calleeEdges: RelationEdge[] = snapshot.edges.filter((e) => e.source_id === deepest.id)
    for (const ce of calleeEdges) {
      const callee = snapshot.nodes.find((n) => n.id === ce.target_id)
      if (callee && !rootCauseCandidates.some((c) => c.id === callee.id)) {
        rootCauseCandidates.push(callee)
      }
    }
  }

  const matchedIds = new Set(rootCauseCandidates.map((n) => n.id))
  const executionFlows = snapshot.processes.filter((proc) =>
    proc.steps.some((step) => matchedIds.has(step.symbol_id)),
  )

  const headline = errorMessage || lines[0] || 'Unhandled exception trace'
  const summary =
    rootCauseCandidates.length > 0
      ? `Resolved ${matchedSymbols.length}/${frames.length} stack frames across ${executionFlows.length} execution flows. Primary root-cause candidate: ${rootCauseCandidates[0]!.qualified_name} (${rootCauseCandidates[0]!.file_path}:${rootCauseCandidates[0]!.start_line}). Error: ${headline}`
      : `Parsed ${frames.length} frames for "${headline}"; no exact in-repo symbols matched.`

  return {
    frames,
    root_cause_candidates: rootCauseCandidates,
    execution_flows: executionFlows,
    summary,
  }
}

export function computeLocalRenamePlan(
  snapshot: GraphSnapshot,
  symbolOrId: string,
  newName: string,
): RenamePlan {
  const target = resolveTargetSymbols(snapshot, symbolOrId)[0]
  const cleanNew = newName.trim() || 'renamedSymbol'
  if (!target) {
    return {
      symbol_id: symbolOrId,
      old_name: symbolOrId,
      new_name: cleanNew,
      edits: [],
      review_required_count: 0,
    }
  }

  const shortOld = target.name.split(/[:.#]/).pop() ?? target.name
  const edits: PlannedEdit[] = [
    {
      file_path: target.file_path,
      line: target.start_line,
      column: 1,
      old_text: target.signature ?? shortOld,
      new_text: (target.signature ?? shortOld).replace(shortOld, cleanNew),
      confidence: 1.0,
      review_required: false,
      reason: 'Primary symbol declaration',
    },
  ]

  const nodeMap = new Map(snapshot.nodes.map((n) => [n.id, n]))
  for (const edge of snapshot.edges) {
    if (edge.target_id === target.id) {
      const caller = nodeMap.get(edge.source_id)
      if (!caller) continue
      const requiresReview = caller.language !== target.language || edge.confidence < 0.93
      edits.push({
        file_path: caller.file_path,
        line: edge.line ?? caller.start_line,
        column: 4,
        old_text: edge.call_site ?? `${shortOld}(...)`,
        new_text: (edge.call_site ?? `${shortOld}(...)`).replace(shortOld, cleanNew),
        confidence: edge.confidence,
        review_required: requiresReview,
        reason: requiresReview
          ? `Cross-language / dynamic ${edge.kind} boundary (${caller.language} -> ${target.language})`
          : `Resolved ${edge.kind} call site`,
      })
    }
  }

  return {
    symbol_id: target.id,
    old_name: shortOld,
    new_name: cleanNew,
    edits,
    review_required_count: edits.filter((e) => e.review_required).length,
  }
}
