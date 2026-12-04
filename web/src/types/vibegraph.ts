/**
 * Canonical TypeScript wire types for VibeGraph Next-Gen (`vg-core`, `vg-server`, `vg-mcp`)
 * Aligned 1:1 with the Unified Interface & Crate Contract (#11, #12, #13).
 */

export type LanguageId =
  | 'java'
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'rust'
  | 'go'
  | 'c'
  | 'cpp'
  | 'csharp'
  | 'php'
  | 'ruby'
  | 'kotlin'
  | 'swift'
  | 'dart'
  | 'zig'
  | 'objectivec'
  | 'cobol'
  | 'vue'
  | 'jupyter'
  | 'scala'
  | 'elixir'
  | 'lua'
  | 'sql'
  | 'bash'
  | 'hcl'
  | 'solidity'
  | 'haskell'
  | 'ocaml'
  | 'r'
  | 'julia'
  | 'groovy'
  | 'yaml'
  | 'toml'
  | 'json'
  | 'html'
  | 'css'
  | 'markdown'
  | 'dockerfile'
  | 'bsl'
  | 'powershell'
  | 'erlang'
  | 'fortran'
  | 'pascal'
  | 'verilog'
  | 'commonlisp'
  | 'svelte'
  | 'nix'
  | 'make'
  | 'cmake'
  | 'perl'
  | 'vbnet'
  | 'apex'
  | 'razor'
  | 'blade'
  | 'sln'
  | 'robot'
  | 'dm'
  | 'unknown'

export type SymbolKind =
  | 'file'
  | 'module'
  | 'namespace'
  | 'package'
  | 'class'
  | 'interface'
  | 'struct'
  | 'enum'
  | 'trait'
  | 'method'
  | 'function'
  | 'constructor'
  | 'field'
  | 'property'
  | 'constant'
  | 'variable'
  | 'route'
  | 'annotation'

export type RelationKind =
  | 'defines'
  | 'contains'
  | 'calls'
  | 'imports'
  | 'extends'
  | 'implements'
  | 'overrides'
  | 'type_of'
  | 'returns'
  | 'parameter_type'
  | 'instantiates'
  | 'injects'
  | 'handles_route'
  | 'reads'
  | 'writes'
  | 'throws'
  | 'catches'
  | 'step_in_flow'

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'

export type ImpactDirection = 'upstream' | 'downstream' | 'both'

export type ImpactProfile = 'call_graph' | 'dependency' | 'structural' | 'type_data_flow'

export interface SymbolNode {
  id: string
  name: string
  qualified_name: string
  kind: SymbolKind
  language: LanguageId
  file_path: string
  start_line: number
  end_line: number
  signature?: string | null
  doc_comment?: string | null
  visibility?: string | null
  is_exported: boolean
  cluster_id?: string | null
  metadata: Record<string, string>
}

export interface RelationEdge {
  id?: string
  source_id: string
  target_id: string
  kind: RelationKind
  confidence: number
  line?: number | null
  call_site?: string | null
}

export interface FileDigest {
  file_path: string
  sha256: string
  size_bytes: number
  language: LanguageId
  last_modified_ms: number
}

export interface ImpactedSymbol {
  node: SymbolNode
  depth: number
  confidence: number
  via_edge: RelationKind
  path: string[]
}

export interface ImpactReport {
  repo_id: string
  target: string
  target_symbols: SymbolNode[]
  direction: ImpactDirection
  max_depth: number
  risk_level: RiskLevel
  risk_score: number
  blast_radius_count: number
  affected_files: string[]
  affected_processes: string[]
  affected_clusters: string[]
  affected_edges?: RelationEdge[]
  by_depth: Record<string, ImpactedSymbol[]>
  summary: string
}

export interface FunctionalCluster {
  cluster_id: string
  label: string
  cohesion_score: number
  member_ids: string[]
  dominant_files: string[]
  keywords: string[]
}

export interface ExecutionStep {
  step_index: number
  symbol_id: string
  qualified_name: string
  name?: string | null
  kind?: string | null
  declaring_type?: string | null
  relation_from_prev?: string | null
  file_path: string
  line: number
  confidence: number
}

export interface ExecutionFlow {
  process_id: string
  label: string
  entry_point_id: string
  entry_kind: string
  http_method?: string | null
  route_path?: string | null
  domain?: string | null
  edge_ids?: string[]
  file_count?: number | null
  steps: ExecutionStep[]
  cluster_span: string[]
}

export interface GraphSnapshot {
  repo_id: string
  nodes: SymbolNode[]
  edges: RelationEdge[]
  clusters: FunctionalCluster[]
  processes: ExecutionFlow[]
  language_breakdown: Partial<Record<LanguageId, number>>
  node_stats?: Record<string, number>
  edge_stats?: Record<string, number>
  total_nodes?: number
  total_edges?: number
}

export interface RepoInfo {
  repo_id: string
  root_path?: string | null
  node_count: number
  edge_count: number
  files_count?: number
  cluster_count?: number
  process_count?: number
  status?: string
  storage_bytes?: number
  languages?: Partial<Record<LanguageId, number>>
  last_indexed_ms?: number | null
}

export interface SourceFileResponse {
  repo_id?: string
  path: string
  relative_path: string
  language?: string | null
  content: string
  start_line: number
  end_line: number
  total_lines: number
  found: boolean
  truncated?: boolean
  truncation_reason?: string | null
  warnings?: string[]
}

export interface ExplorerFileEntry {
  file_path: string
  path?: string
  language?: string | null
  symbol_count: number
  primary_node_id?: string | null
}

export interface ExplorerResponse {
  repo_id: string
  files: ExplorerFileEntry[]
  file_count: number
  total_files?: number
  node_counts_by_kind: Record<string, number>
  edge_counts_by_kind: Record<string, number>
}

export interface TypedConnection {
  other_node: SymbolNode
  relation_kind: RelationKind | string
  confidence?: number
  line?: number | null
  edge_id?: string | null
}

export interface AnalyzeRequest {
  repo_id?: string
  path: string
  incremental?: boolean
  pdg?: boolean
}

export interface AnalyzeResponse {
  repo_id: string
  files_indexed: number
  files_skipped: number
  nodes: number | SymbolNode[]
  edges: number | RelationEdge[]
  clusters: number | FunctionalCluster[]
  processes: number | ExecutionFlow[]
  language_breakdown: Partial<Record<LanguageId, number>>
  duration_ms: number
  pdg_enabled?: boolean
  pdg_stats?: PdgStats | null
}

export interface SearchHit {
  node: SymbolNode
  score: number
  snippet?: string | null
  match_kind?: string
  hit_kind?: 'symbol' | 'cluster' | 'process' | string
}

export interface QueryResponse {
  repo_id: string
  query: string
  hits: SearchHit[]
  processes: ExecutionFlow[]
  clusters: FunctionalCluster[]
}

export interface SymbolContext {
  symbol: SymbolNode
  callers: SymbolNode[]
  callees: SymbolNode[]
  importers: SymbolNode[]
  type_refs: SymbolNode[]
  incoming?: TypedConnection[]
  outgoing?: TypedConnection[]
  cluster: FunctionalCluster | null
  processes: ExecutionFlow[]
  source_snippet: string | null
  source_content?: string | null
}

export interface ChangeImpactReport {
  repo_id: string
  changed_files: string[]
  changed_symbols: SymbolNode[]
  impact: ImpactReport
  affected_tests: string[]
}

export interface PlannedEdit {
  file_path: string
  line: number
  column: number | null
  old_text: string
  new_text: string
  confidence: number
  review_required: boolean
  reason: string
}

export interface RenamePlan {
  symbol_id: string
  old_name: string
  new_name: string
  edits: PlannedEdit[]
  review_required_count: number
}

export interface ResolvedFrame {
  raw_frame: string
  file_path: string | null
  line: number | null
  function_name: string
  resolved_symbol: SymbolNode | null
  is_in_project: boolean
}

export interface FailurePathReport {
  frames: ResolvedFrame[]
  root_cause_candidates: SymbolNode[]
  execution_flows: ExecutionFlow[]
  summary: string
}

export interface HealthResponse {
  status: string
  version: string
  repos: string[]
}

export interface VibeGraphSseEvent {
  id: string
  event_type: 'blast_radius_alert' | 'index_completed' | 'architecture_drift' | string
  repo_id: string
  timestamp: string
  risk_level?: RiskLevel | null
  summary: string
  data?: unknown
}

// ── Program Dependence Graph (PDG) & Taint Analysis Wire Contracts ──────────

export type CfgEdgeKind =
  | 'seq'
  | 'cond-true'
  | 'cond-false'
  | 'loop-back'
  | 'break'
  | 'continue'
  | 'return'
  | 'throw'
  | 'switch-case'
  | 'fallthrough'
  | 'finally-return'
  | 'finally-break'
  | 'finally-continue'

export type BasicBlockKind =
  | 'entry'
  | 'normal'
  | 'exit'
  | 'branch'
  | 'loopheader'
  | 'catch'
  | 'finally'

export type SinkKind =
  | 'command-injection'
  | 'code-injection'
  | 'path-traversal'
  | 'sql-injection'
  | 'xss'

export type CdgLabel = 'T' | 'F'
export type PdgQueryMode = 'controls' | 'flows' | 'cfg' | 'all'

export interface BasicBlockData {
  id: string
  index: number
  kind: BasicBlockKind
  start_line: number
  end_line: number
  text: string
  callee_names?: string[]
  is_early_exit?: boolean
}

export interface CfgEdgeData {
  from: number
  to: number
  kind: CfgEdgeKind
}

export interface ControlDepEdge {
  function_id: string
  function_name: string
  file_path: string
  controller_block: number
  controller_line: number
  controller_text: string
  dependent_block: number
  dependent_line: number
  dependent_text: string
  label: CdgLabel
  guard: boolean
}

export interface ReachingDefEdge {
  function_id: string
  function_name: string
  file_path: string
  variable: string
  binding_idx: number
  from_block: number
  to_block: number
  def_line: number
  use_line: number
  reason: string
}

export interface TaintHop {
  line: number
  variable: string
  block_index: number
  via_call: boolean
  note: string
}

export interface TaintFinding {
  id: string
  function_id: string
  function_name: string
  file_path: string
  language: LanguageId
  sink_kind: SinkKind
  sink_name: string
  sink_line: number
  source_kind: string
  source_name: string
  source_line: number
  hops: TaintHop[]
  interprocedural: boolean
  cross_function_chain?: string[]
  confidence: number
}

export interface SanitizerKill {
  function_id: string
  function_name: string
  file_path: string
  variable: string
  sanitizer: string
  line: number
  neutralizes: SinkKind[]
}

export interface PdgStats {
  functions_analyzed: number
  basic_blocks: number
  cfg_edges: number
  cdg_edges: number
  reaching_def_edges: number
  taint_findings: number
  sanitizer_kills: number
}

export interface FunctionPdgSummary {
  function_id: string
  function_name: string
  qualified_name: string
  file_path: string
  language: LanguageId
  start_line: number
  end_line: number
  entry_index: number
  exit_index: number
  block_count: number
  cfg_edge_count: number
  blocks: BasicBlockData[]
  cfg_edges: CfgEdgeData[]
  cdg_edges: ControlDepEdge[]
  reaching_defs: ReachingDefEdge[]
  post_dom_ipdom: number[]
}

export interface PdgIndexData {
  enabled: boolean
  taint_model_version: string
  functions: FunctionPdgSummary[]
  taint_findings: TaintFinding[]
  sanitizer_kills: SanitizerKill[]
  stats: PdgStats
}

export interface FunctionPdgFunctionMeta {
  function_id: string
  function_name: string
  qualified_name: string
  file_path: string
  start_line: number
  end_line: number
  block_count: number
  cfg_edge_count: number
  cdg_count: number
  reaching_def_count: number
}

export interface PdgQueryReport {
  pdg_enabled: boolean
  note?: string | null
  mode: PdgQueryMode
  target: string
  matched_functions: number
  total_edges: number
  truncated: boolean
  controls: ControlDepEdge[]
  flows: ReachingDefEdge[]
  blocks: BasicBlockData[]
  cfg_edges: CfgEdgeData[]
  function_summaries: FunctionPdgFunctionMeta[]
}

export interface PdgStatementImpact {
  line: number
  file_path: string
  text: string
  scope: string
  reason: string
  block_index: number
}

export interface PdgImpactReport {
  pdg_result_version: number
  mode: string
  pdg_enabled: boolean
  risk: RiskLevel
  target_id?: string | null
  target_name?: string | null
  line?: number | null
  affected_statement_count: number
  affected_statements: PdgStatementImpact[]
  by_depth: Record<string, string[]>
  interprocedural_callees: string[]
  taint_findings_in_target: TaintFinding[]
  note?: string | null
}

export interface TaintExplainReport {
  pdg_enabled: boolean
  note?: string | null
  target?: string | null
  total_findings: number
  truncated: boolean
  findings: TaintFinding[]
  sanitizer_kills: SanitizerKill[]
  stats: PdgStats
}

export type StudioTheme = 'dark' | 'light'
export type CanvasLayoutMode = 'elk' | 'd3-collide' | 'ngraph-hybrid' | 'uml'
export type GraphLayoutMode =
  | 'obsidian'
  | 'galaxy'
  | 'cosmograph'
  | 'organic'
  | 'chord'
  | 'radial'
  | 'concentric'
  | 'layered'

export type GraphLayoutGroup = 'organic-physics' | 'structural-geometric'

export interface GraphLayoutModeMeta {
  id: GraphLayoutMode
  label: string
  shortLabel: string
  subtitle: string
  group: GraphLayoutGroup
}

export const GRAPH_LAYOUT_MODES: readonly GraphLayoutModeMeta[] = [
  {
    id: 'obsidian',
    label: 'Obsidian',
    shortLabel: 'Obsidian',
    subtitle: 'Cohesive Verlet star-constellation (Default)',
    group: 'organic-physics',
  },
  {
    id: 'galaxy',
    label: 'Galaxy',
    shortLabel: 'Galaxy',
    subtitle: 'Community star-systems & halos',
    group: 'organic-physics',
  },
  {
    id: 'cosmograph',
    label: 'Cosmograph',
    shortLabel: 'Cosmograph',
    subtitle: 'Glowing additive filament nebula',
    group: 'organic-physics',
  },
  {
    id: 'organic',
    label: 'Yifan Hu (sfdp)',
    shortLabel: 'Yifan Hu',
    subtitle: 'Multilevel Gephi-style archipelago',
    group: 'organic-physics',
  },
  {
    id: 'chord',
    label: 'Edge Bundling',
    shortLabel: 'Bundling',
    subtitle: 'Hierarchical B-spline bundles (β=0.85)',
    group: 'structural-geometric',
  },
  {
    id: 'radial',
    label: 'Radial Tree',
    shortLabel: 'Radial',
    subtitle: 'Hub-rooted dependency sunburst',
    group: 'structural-geometric',
  },
  {
    id: 'concentric',
    label: 'Concentric Rings',
    shortLabel: 'Concentric',
    subtitle: 'GitNexus code-layer rings',
    group: 'structural-geometric',
  },
  {
    id: 'layered',
    label: 'Layered Flow',
    shortLabel: 'Layered',
    subtitle: 'Module-grouped architectural tiers',
    group: 'structural-geometric',
  },
] as const

export type StudioViewTab = 'dashboard' | 'graph' | 'diagrams'
export type DashboardSubTab = 'overview' | 'polyglot' | 'blast-radius' | 'ops'
export type SidebarTab = 'explorer' | 'filters' | 'flows'
export type CanvasColorMode = 'language' | 'cluster' | 'kind' | 'risk'

// ── Architecture & As-Built UML Wire Contracts (/api/v1/architecture) ────────

export interface ArchitectureLayerSummary {
  name: string
  count: number
  examples: string[]
}

export interface UmlActor {
  id: string
  name: string
  source?: string
  confidence?: number
}

export interface UmlUseCaseElement {
  id: string
  name: string
  domain?: string
  level?: string
  source?: string
  sourceEndpoint?: string | null
  confidence?: number
}

export interface UmlRelation {
  from: string
  to: string
  type: 'association' | 'include' | 'extend' | 'generalization' | string
  label?: string | null
  confidence?: number
}

export interface UmlUseCaseView {
  id?: string
  viewType: 'actor' | 'domain' | string
  kind?: string
  title: string
  name?: string
  actors: UmlActor[]
  useCases: UmlUseCaseElement[]
  relations: UmlRelation[]
  actorIds?: string[]
  useCaseIds?: string[]
  relationCount?: number
}

export interface UmlUseCaseModel {
  systemName: string
  actors: UmlActor[]
  useCases: UmlUseCaseElement[]
  relations: UmlRelation[]
  views?: UmlUseCaseView[]
  warnings?: string[]
  mermaidSyntax?: string
  plantUmlSyntax?: string
}

export interface ArchitectureReport {
  projectId: string
  repo_id: string
  summaryCounts: Record<string, number>
  layers: ArchitectureLayerSummary[]
  layerFlows: Record<string, number>
  patterns: Record<string, string>
  namingConventions: Record<string, string>
  clusters: FunctionalCluster[]
  processes: ExecutionFlow[]
  languageBreakdown: Partial<Record<LanguageId, number>>
  umlUseCase: UmlUseCaseModel
  warnings: string[]
}

// ── MCP & Agent Task DAG Contracts (/mcp, /api/v1/tasks) ─────────────────────

export interface McpToolDefinition {
  name: string
  description: string
  inputSchema?: Record<string, unknown>
}

export type TaskStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'BLOCKED_ON_MERGE'
  | 'COMPLETED'
  | 'SUPERSEDED'
  | 'BLOCKED_ESCALATED'
  | 'BLOCKED_UPSTREAM_ESCALATION'

export interface AgentTask {
  id: string
  title: string
  owner_agent: string
  status: TaskStatus
  retry_count: number
  max_retries: number
  depends_on: string[]
  dependents: string[]
  replacement_task_id?: string | null
  failure_reason?: string | null
  updated_at: string
}

export interface TaskDagEvent {
  event_type: string
  task_id: string
  replacement_task_id?: string | null
  details: string
  timestamp: string
}

export interface TaskDagSnapshot {
  tasks: AgentTask[]
  events: TaskDagEvent[]
}

export type LanguageFamilyCategory =
  | 'tree_sitter_core'
  | 'tree_sitter_extended'
  | 'hybrid_sfc_notebook'
  | 'structured_config_and_docs'
  | 'structured_domain'

export interface LanguageMeta {
  id: LanguageId
  label: string
  badge: string
  family: string
  category: LanguageFamilyCategory
  color: string
  grammarCrate: string
  extensions: string[]
}

/**
 * Complete 57-language polyglot metadata catalog (+ `unknown` fallback),
 * matching `vg_core::LanguageId::ALL_SUPPORTED` 1:1.
 */
export const LANGUAGE_CATALOG: Record<LanguageId, LanguageMeta> = {
  rust: {
    id: 'rust',
    label: 'Rust',
    badge: 'RS',
    family: 'Systems',
    category: 'tree_sitter_core',
    color: '#f97316',
    grammarCrate: 'tree-sitter-rust',
    extensions: ['.rs'],
  },
  typescript: {
    id: 'typescript',
    label: 'TypeScript',
    badge: 'TS',
    family: 'Web / JS',
    category: 'tree_sitter_core',
    color: '#3b82f6',
    grammarCrate: 'tree-sitter-typescript',
    extensions: ['.ts', '.tsx', '.mts', '.cts'],
  },
  javascript: {
    id: 'javascript',
    label: 'JavaScript',
    badge: 'JS',
    family: 'Web / JS',
    category: 'tree_sitter_core',
    color: '#eab308',
    grammarCrate: 'tree-sitter-javascript',
    extensions: ['.js', '.jsx', '.mjs', '.cjs'],
  },
  java: {
    id: 'java',
    label: 'Java',
    badge: 'JV',
    family: 'JVM',
    category: 'tree_sitter_core',
    color: '#ef4444',
    grammarCrate: 'tree-sitter-java',
    extensions: ['.java'],
  },
  python: {
    id: 'python',
    label: 'Python',
    badge: 'PY',
    family: 'Scripting',
    category: 'tree_sitter_core',
    color: '#22c55e',
    grammarCrate: 'tree-sitter-python',
    extensions: ['.py', '.pyi'],
  },
  go: {
    id: 'go',
    label: 'Go',
    badge: 'GO',
    family: 'Systems',
    category: 'tree_sitter_core',
    color: '#06b6d4',
    grammarCrate: 'tree-sitter-go',
    extensions: ['.go'],
  },
  cpp: {
    id: 'cpp',
    label: 'C++',
    badge: 'C++',
    family: 'Systems',
    category: 'tree_sitter_core',
    color: '#8b5cf6',
    grammarCrate: 'tree-sitter-cpp',
    extensions: ['.cpp', '.hpp', '.cc', '.cxx', '.hh'],
  },
  c: {
    id: 'c',
    label: 'C',
    badge: 'C',
    family: 'Systems',
    category: 'tree_sitter_core',
    color: '#6366f1',
    grammarCrate: 'tree-sitter-c',
    extensions: ['.c', '.h'],
  },
  csharp: {
    id: 'csharp',
    label: 'C#',
    badge: 'C#',
    family: '.NET',
    category: 'tree_sitter_core',
    color: '#a855f7',
    grammarCrate: 'tree-sitter-c-sharp',
    extensions: ['.cs'],
  },
  kotlin: {
    id: 'kotlin',
    label: 'Kotlin',
    badge: 'KT',
    family: 'JVM',
    category: 'tree_sitter_core',
    color: '#ec4899',
    grammarCrate: 'tree-sitter-kotlin-ng',
    extensions: ['.kt', '.kts'],
  },
  ruby: {
    id: 'ruby',
    label: 'Ruby',
    badge: 'RB',
    family: 'Scripting',
    category: 'tree_sitter_core',
    color: '#f43f5e',
    grammarCrate: 'tree-sitter-ruby',
    extensions: ['.rb', '.rake'],
  },
  php: {
    id: 'php',
    label: 'PHP',
    badge: 'PHP',
    family: 'Web / Backend',
    category: 'tree_sitter_core',
    color: '#64748b',
    grammarCrate: 'tree-sitter-php',
    extensions: ['.php', '.phtml'],
  },
  swift: {
    id: 'swift',
    label: 'Swift',
    badge: 'SW',
    family: 'Apple / Mobile',
    category: 'tree_sitter_core',
    color: '#fb923c',
    grammarCrate: 'tree-sitter-swift',
    extensions: ['.swift'],
  },
  dart: {
    id: 'dart',
    label: 'Dart',
    badge: 'DT',
    family: 'Mobile / Web',
    category: 'tree_sitter_extended',
    color: '#0ea5e9',
    grammarCrate: 'tree-sitter-dart',
    extensions: ['.dart'],
  },
  zig: {
    id: 'zig',
    label: 'Zig',
    badge: 'ZIG',
    family: 'Systems',
    category: 'tree_sitter_extended',
    color: '#f59e0b',
    grammarCrate: 'tree-sitter-zig',
    extensions: ['.zig'],
  },
  objectivec: {
    id: 'objectivec',
    label: 'Objective-C',
    badge: 'OC',
    family: 'Apple / Mobile',
    category: 'tree_sitter_extended',
    color: '#38bdf8',
    grammarCrate: 'tree-sitter-objc',
    extensions: ['.m', '.mm'],
  },
  scala: {
    id: 'scala',
    label: 'Scala',
    badge: 'SC',
    family: 'JVM',
    category: 'tree_sitter_extended',
    color: '#dc2626',
    grammarCrate: 'tree-sitter-scala',
    extensions: ['.scala', '.sc'],
  },
  elixir: {
    id: 'elixir',
    label: 'Elixir',
    badge: 'EX',
    family: 'BEAM / FP',
    category: 'tree_sitter_extended',
    color: '#9333ea',
    grammarCrate: 'tree-sitter-elixir',
    extensions: ['.ex', '.exs'],
  },
  lua: {
    id: 'lua',
    label: 'Lua',
    badge: 'LUA',
    family: 'Scripting',
    category: 'tree_sitter_extended',
    color: '#2563eb',
    grammarCrate: 'tree-sitter-lua',
    extensions: ['.lua'],
  },
  sql: {
    id: 'sql',
    label: 'SQL',
    badge: 'SQL',
    family: 'Data / Query',
    category: 'tree_sitter_extended',
    color: '#0284c7',
    grammarCrate: 'tree-sitter-sequel',
    extensions: ['.sql'],
  },
  bash: {
    id: 'bash',
    label: 'Bash / Shell',
    badge: 'SH',
    family: 'Shell / DevOps',
    category: 'tree_sitter_extended',
    color: '#4ade80',
    grammarCrate: 'tree-sitter-bash',
    extensions: ['.sh', '.bash', '.zsh'],
  },
  hcl: {
    id: 'hcl',
    label: 'HCL / Terraform',
    badge: 'TF',
    family: 'Shell / DevOps',
    category: 'tree_sitter_extended',
    color: '#7c3aed',
    grammarCrate: 'tree-sitter-hcl',
    extensions: ['.tf', '.tfvars', '.hcl'],
  },
  solidity: {
    id: 'solidity',
    label: 'Solidity',
    badge: 'SOL',
    family: 'Smart Contracts',
    category: 'tree_sitter_extended',
    color: '#475569',
    grammarCrate: 'tree-sitter-solidity',
    extensions: ['.sol'],
  },
  haskell: {
    id: 'haskell',
    label: 'Haskell',
    badge: 'HS',
    family: 'BEAM / FP',
    category: 'tree_sitter_extended',
    color: '#6d28d9',
    grammarCrate: 'tree-sitter-haskell',
    extensions: ['.hs', '.lhs'],
  },
  ocaml: {
    id: 'ocaml',
    label: 'OCaml',
    badge: 'ML',
    family: 'BEAM / FP',
    category: 'tree_sitter_extended',
    color: '#ea580c',
    grammarCrate: 'tree-sitter-ocaml',
    extensions: ['.ml', '.mli'],
  },
  r: {
    id: 'r',
    label: 'R',
    badge: 'R',
    family: 'Scientific',
    category: 'tree_sitter_extended',
    color: '#2563eb',
    grammarCrate: 'tree-sitter-r',
    extensions: ['.r', '.R'],
  },
  julia: {
    id: 'julia',
    label: 'Julia',
    badge: 'JL',
    family: 'Scientific',
    category: 'tree_sitter_extended',
    color: '#a855f7',
    grammarCrate: 'tree-sitter-julia',
    extensions: ['.jl'],
  },
  groovy: {
    id: 'groovy',
    label: 'Groovy / Gradle',
    badge: 'GRV',
    family: 'JVM',
    category: 'tree_sitter_extended',
    color: '#0d9488',
    grammarCrate: 'tree-sitter-groovy',
    extensions: ['.groovy', '.gradle'],
  },
  fortran: {
    id: 'fortran',
    label: 'Fortran',
    badge: 'F90',
    family: 'Scientific',
    category: 'tree_sitter_extended',
    color: '#4f46e5',
    grammarCrate: 'tree-sitter-fortran',
    extensions: ['.f90', '.f95', '.f03', '.f'],
  },
  erlang: {
    id: 'erlang',
    label: 'Erlang',
    badge: 'ERL',
    family: 'BEAM / FP',
    category: 'tree_sitter_extended',
    color: '#be123c',
    grammarCrate: 'tree-sitter-erlang',
    extensions: ['.erl', '.hrl'],
  },
  pascal: {
    id: 'pascal',
    label: 'Pascal / Delphi',
    badge: 'PAS',
    family: 'Systems',
    category: 'tree_sitter_extended',
    color: '#0369a1',
    grammarCrate: 'tree-sitter-pascal',
    extensions: ['.pas', '.dpr'],
  },
  powershell: {
    id: 'powershell',
    label: 'PowerShell',
    badge: 'PS1',
    family: 'Shell / DevOps',
    category: 'tree_sitter_extended',
    color: '#1d4ed8',
    grammarCrate: 'tree-sitter-powershell',
    extensions: ['.ps1', '.psm1'],
  },
  verilog: {
    id: 'verilog',
    label: 'Verilog / SV',
    badge: 'SV',
    family: 'Hardware / HDL',
    category: 'tree_sitter_extended',
    color: '#059669',
    grammarCrate: 'tree-sitter-verilog',
    extensions: ['.v', '.sv', '.svh'],
  },
  bsl: {
    id: 'bsl',
    label: '1C / BSL',
    badge: 'BSL',
    family: 'Enterprise / ERP',
    category: 'tree_sitter_extended',
    color: '#eab308',
    grammarCrate: 'tree-sitter-bsl',
    extensions: ['.bsl', '.os'],
  },
  commonlisp: {
    id: 'commonlisp',
    label: 'Common Lisp',
    badge: 'CL',
    family: 'BEAM / FP',
    category: 'tree_sitter_extended',
    color: '#c026d3',
    grammarCrate: 'tree-sitter-commonlisp',
    extensions: ['.lisp', '.lsp', '.cl'],
  },
  nix: {
    id: 'nix',
    label: 'Nix',
    badge: 'NIX',
    family: 'Shell / DevOps',
    category: 'tree_sitter_extended',
    color: '#60a5fa',
    grammarCrate: 'tree-sitter-nix',
    extensions: ['.nix'],
  },
  make: {
    id: 'make',
    label: 'Makefile',
    badge: 'MK',
    family: 'Build',
    category: 'tree_sitter_extended',
    color: '#84cc16',
    grammarCrate: 'tree-sitter-make',
    extensions: ['Makefile', '.mk'],
  },
  cmake: {
    id: 'cmake',
    label: 'CMake',
    badge: 'CMK',
    family: 'Build',
    category: 'tree_sitter_extended',
    color: '#ef4444',
    grammarCrate: 'tree-sitter-cmake',
    extensions: ['CMakeLists.txt', '.cmake'],
  },
  html: {
    id: 'html',
    label: 'HTML',
    badge: 'HTM',
    family: 'Web Markup',
    category: 'structured_config_and_docs',
    color: '#e34f26',
    grammarCrate: 'tree-sitter-html',
    extensions: ['.html', '.htm'],
  },
  css: {
    id: 'css',
    label: 'CSS / SCSS',
    badge: 'CSS',
    family: 'Web Markup',
    category: 'structured_config_and_docs',
    color: '#2965f1',
    grammarCrate: 'tree-sitter-css',
    extensions: ['.css', '.scss', '.less'],
  },
  yaml: {
    id: 'yaml',
    label: 'YAML',
    badge: 'YML',
    family: 'Config',
    category: 'structured_config_and_docs',
    color: '#f43f5e',
    grammarCrate: 'tree-sitter-yaml',
    extensions: ['.yml', '.yaml'],
  },
  toml: {
    id: 'toml',
    label: 'TOML',
    badge: 'TML',
    family: 'Config',
    category: 'structured_config_and_docs',
    color: '#9c4221',
    grammarCrate: 'tree-sitter-toml-ng',
    extensions: ['.toml'],
  },
  json: {
    id: 'json',
    label: 'JSON',
    badge: 'JSN',
    family: 'Config',
    category: 'structured_config_and_docs',
    color: '#f59e0b',
    grammarCrate: 'tree-sitter-json',
    extensions: ['.json', '.jsonc'],
  },
  svelte: {
    id: 'svelte',
    label: 'Svelte / Astro',
    badge: 'SVL',
    family: 'Web SFC',
    category: 'hybrid_sfc_notebook',
    color: '#ff3e00',
    grammarCrate: 'tree-sitter-svelte-ng',
    extensions: ['.svelte', '.astro'],
  },
  vue: {
    id: 'vue',
    label: 'Vue SFC',
    badge: 'VUE',
    family: 'Web SFC',
    category: 'hybrid_sfc_notebook',
    color: '#42b883',
    grammarCrate: 'hybrid-ts-vue-sfc',
    extensions: ['.vue'],
  },
  jupyter: {
    id: 'jupyter',
    label: 'Jupyter (.ipynb)',
    badge: 'IPY',
    family: 'Notebooks',
    category: 'hybrid_sfc_notebook',
    color: '#f37626',
    grammarCrate: 'hybrid-ipynb-python',
    extensions: ['.ipynb'],
  },
  markdown: {
    id: 'markdown',
    label: 'Markdown',
    badge: 'MD',
    family: 'Docs',
    category: 'structured_config_and_docs',
    color: '#94a3b8',
    grammarCrate: 'structured-markdown',
    extensions: ['.md', '.mdx'],
  },
  dockerfile: {
    id: 'dockerfile',
    label: 'Dockerfile',
    badge: 'DCK',
    family: 'Shell / DevOps',
    category: 'structured_config_and_docs',
    color: '#2496ed',
    grammarCrate: 'structured-dockerfile',
    extensions: ['Dockerfile', '.dockerfile'],
  },
  cobol: {
    id: 'cobol',
    label: 'COBOL',
    badge: 'CBL',
    family: 'Mainframe',
    category: 'structured_domain',
    color: '#0284c7',
    grammarCrate: 'structured-cobol',
    extensions: ['.cbl', '.cob', '.cpy'],
  },
  perl: {
    id: 'perl',
    label: 'Perl',
    badge: 'PL',
    family: 'Scripting',
    category: 'structured_domain',
    color: '#39457e',
    grammarCrate: 'structured-perl',
    extensions: ['.pl', '.pm'],
  },
  vbnet: {
    id: 'vbnet',
    label: 'VB.NET',
    badge: 'VB',
    family: '.NET',
    category: 'structured_domain',
    color: '#7c3aed',
    grammarCrate: 'structured-vbnet',
    extensions: ['.vb'],
  },
  apex: {
    id: 'apex',
    label: 'Apex (Salesforce)',
    badge: 'APX',
    family: 'Enterprise / CRM',
    category: 'structured_domain',
    color: '#00a1e0',
    grammarCrate: 'structured-apex',
    extensions: ['.cls', '.trigger'],
  },
  razor: {
    id: 'razor',
    label: 'Razor (.cshtml)',
    badge: 'RZR',
    family: '.NET',
    category: 'structured_domain',
    color: '#6366f1',
    grammarCrate: 'structured-razor',
    extensions: ['.razor', '.cshtml'],
  },
  blade: {
    id: 'blade',
    label: 'Laravel Blade',
    badge: 'BLD',
    family: 'Web / Backend',
    category: 'structured_domain',
    color: '#ef4444',
    grammarCrate: 'structured-blade',
    extensions: ['.blade.php'],
  },
  sln: {
    id: 'sln',
    label: 'MSBuild / .sln',
    badge: 'SLN',
    family: 'Build',
    category: 'structured_domain',
    color: '#8b5cf6',
    grammarCrate: 'structured-sln',
    extensions: ['.sln', '.csproj', '.xaml'],
  },
  robot: {
    id: 'robot',
    label: 'Robot Framework',
    badge: 'RBT',
    family: 'QA / Test',
    category: 'structured_domain',
    color: '#10b981',
    grammarCrate: 'structured-robot',
    extensions: ['.robot', '.resource'],
  },
  dm: {
    id: 'dm',
    label: 'BYOND DM',
    badge: 'DM',
    family: 'Domain DSL',
    category: 'structured_domain',
    color: '#f59e0b',
    grammarCrate: 'structured-dm',
    extensions: ['.dm', '.dme'],
  },
  unknown: {
    id: 'unknown',
    label: 'Other',
    badge: '??',
    family: 'Other',
    category: 'structured_domain',
    color: '#94a3b8',
    grammarCrate: 'generic-fallback',
    extensions: [],
  },
}

export const RISK_PALETTE: Record<
  RiskLevel,
  { color: string; bg: string; border: string; glow: string; label: string }
> = {
  LOW: {
    color: '#34C77B',
    bg: 'rgba(52, 199, 123, 0.13)',
    border: 'rgba(52, 199, 123, 0.34)',
    glow: 'none',
    label: 'LOW',
  },
  MEDIUM: {
    color: '#E5A93C',
    bg: 'rgba(229, 169, 60, 0.14)',
    border: 'rgba(229, 169, 60, 0.36)',
    glow: 'none',
    label: 'MEDIUM',
  },
  HIGH: {
    color: '#F07C42',
    bg: 'rgba(240, 124, 66, 0.15)',
    border: 'rgba(240, 124, 66, 0.4)',
    glow: 'none',
    label: 'HIGH',
  },
  CRITICAL: {
    color: '#DC3E42',
    bg: 'rgba(220, 62, 66, 0.16)',
    border: 'rgba(220, 62, 66, 0.44)',
    glow: 'none',
    label: 'CRITICAL',
  },
}

/** Calibrated, luminance-balanced functional cluster palette for dark obsidian canvas. */
export const CLUSTER_COLORS = [
  '#4C8DFF', // precision cobalt
  '#22C55E', // emerald
  '#F59E0B', // amber gold
  '#EC4899', // rose magenta
  '#2DD4BF', // teal
  '#F07C42', // warm orange
  '#38BDF8', // sky
  '#B794F6', // soft iris
  '#A3E635', // lime olive
  '#FB7185', // coral
]

/** Calibrated semantic node palette (DESIGN_SPEC.md §2.3). */
export const SYMBOL_KIND_COLORS: Record<SymbolKind, string> = {
  method: '#3B82F6',
  function: '#3B82F6',
  class: '#F59E0B',
  struct: '#F59E0B',
  file: '#EF5350',
  interface: '#22C55E',
  trait: '#22C55E',
  route: '#EC4899',
  constructor: '#2DD4BF',
  enum: '#B794F6',
  package: '#6366F1',
  module: '#6366F1',
  namespace: '#6366F1',
  field: '#38BDF8',
  property: '#38BDF8',
  constant: '#A3E635',
  annotation: '#84CC16',
  variable: '#94A3B8',
}

/** Calibrated semantic edge palette (DESIGN_SPEC.md §2.3). */
export const RELATION_KIND_COLORS: Record<RelationKind, string> = {
  calls: '#F0646B',
  imports: '#4C9AFF',
  defines: '#34D399',
  contains: '#A3B847',
  implements: '#F59E0B',
  extends: '#FB923C',
  overrides: '#9B87F5',
  handles_route: '#EC4899',
  injects: '#6EE7B7',
  instantiates: '#E879A9',
  returns: '#5EEAD4',
  type_of: '#38BDF8',
  parameter_type: '#FBBF24',
  reads: '#4ADE80',
  writes: '#F87171',
  throws: '#FB7185',
  catches: '#C084FC',
  step_in_flow: '#38BDF8',
}

export const KIND_DISPLAY_LABELS: Record<string, string> = {
  method: 'Method',
  function: 'Function',
  class: 'Class',
  struct: 'Struct',
  file: 'File',
  interface: 'Interface',
  trait: 'Trait',
  route: 'APIEndpoint',
  constructor: 'Constructor',
  enum: 'Enum',
  package: 'Package',
  module: 'Module',
  namespace: 'Namespace',
  field: 'Field',
  property: 'Property',
  constant: 'Constant',
  annotation: 'Annotation',
  variable: 'Variable',
  db_model: 'DBModel',
  project: 'Project',
}

export const RELATION_DISPLAY_LABELS: Record<string, string> = {
  calls: 'CALLS',
  imports: 'IMPORTS',
  defines: 'DEFINES',
  contains: 'CONTAINS',
  implements: 'IMPLEMENTS',
  extends: 'EXTENDS',
  overrides: 'OVERRIDES',
  handles_route: 'HANDLES_ROUTE',
  injects: 'INJECTS',
  instantiates: 'INSTANTIATES',
  returns: 'RETURNS',
  type_of: 'TYPE_OF',
  parameter_type: 'PARAMETER_TYPE',
  reads: 'READS',
  writes: 'WRITES',
  throws: 'THROWS',
  catches: 'CATCHES',
  step_in_flow: 'STEP_IN_FLOW',
}

export const DEFAULT_HIDDEN_NODE_KINDS: ReadonlySet<string> = new Set([
  'field',
  'property',
  'variable',
  'annotation',
])

export const DEFAULT_HIDDEN_EDGE_KINDS: ReadonlySet<string> = new Set([
  'type_of',
  'parameter_type',
  'reads',
  'writes',
  'throws',
  'catches',
])

export function formatKindLabel(kind: string): string {
  return KIND_DISPLAY_LABELS[kind.toLowerCase()] ?? kind
}

export function formatRelationLabel(kind: string): string {
  return RELATION_DISPLAY_LABELS[kind.toLowerCase()] ?? kind.toUpperCase()
}

export function getSymbolKindColor(kind: string): string {
  const key = kind.toLowerCase()
  if (key === 'db_model' || key === 'dbmodel') return '#CA8A04'
  if (key === 'apiendpoint' || key === 'api_endpoint') return '#EC4899'
  if (key === 'project') return '#818CF8'
  return SYMBOL_KIND_COLORS[key as SymbolKind] ?? '#94A3B8'
}

export function getRelationKindColor(kind: string): string {
  const key = kind.toLowerCase()
  if (key === 'has_method') return '#20B28F'
  return RELATION_KIND_COLORS[key as RelationKind] ?? '#64748B'
}

export interface HttpMethodBadgeStyle {
  text: string
  bg: string
  border: string
}

export function getHttpMethodStyle(method: string): HttpMethodBadgeStyle {
  switch (method.toUpperCase()) {
    case 'GET':
      return {
        text: 'var(--vg-success-text)',
        bg: 'var(--vg-success-soft)',
        border: 'var(--vg-success-border)',
      }
    case 'POST':
      return {
        text: '#93C5FD',
        bg: 'var(--vg-accent-soft)',
        border: 'var(--vg-accent-border)',
      }
    case 'PUT':
      return {
        text: 'var(--vg-warning-text)',
        bg: 'var(--vg-warning-soft)',
        border: 'var(--vg-warning-border)',
      }
    case 'PATCH':
      return {
        text: '#5EEAD4',
        bg: 'rgba(45, 212, 191, 0.14)',
        border: 'rgba(45, 212, 191, 0.28)',
      }
    case 'DELETE':
      return {
        text: 'var(--vg-danger-text)',
        bg: 'var(--vg-danger-soft)',
        border: 'var(--vg-danger-border)',
      }
    default:
      return {
        text: 'var(--vg-ink-secondary)',
        bg: 'var(--vg-surface-3)',
        border: 'var(--vg-border-default)',
      }
  }
}
