/**
 * Canonical VibeGraph Next-Gen Wire Models (#11, #12, #17) + Obsidian Vault Schemas.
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
  | 'unknown';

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
  | 'annotation';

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
  | 'step_in_flow';

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type ImpactDirection = 'upstream' | 'downstream' | 'both';

export type ImpactProfile =
  | 'call_graph'
  | 'dependency'
  | 'structural'
  | 'type_data_flow';

export interface SymbolNode {
  id: string;
  name: string;
  qualified_name: string;
  kind: SymbolKind | string;
  language: LanguageId | string;
  file_path: string;
  start_line: number;
  end_line: number;
  signature?: string | null;
  doc_comment?: string | null;
  visibility?: string | null;
  is_exported: boolean;
  cluster_id?: string | null;
  metadata?: Record<string, string>;
}

export interface RelationEdge {
  source_id: string;
  target_id: string;
  kind: RelationKind | string;
  confidence: number;
  line?: number | null;
  call_site?: string | null;
}

export interface FunctionalCluster {
  cluster_id: string;
  label: string;
  cohesion_score: number;
  member_ids: string[];
  dominant_files: string[];
  keywords: string[];
}

export interface ExecutionStep {
  step_index: number;
  symbol_id: string;
  qualified_name: string;
  file_path: string;
  line: number;
  confidence: number;
}

export interface ExecutionFlow {
  process_id: string;
  label: string;
  entry_point_id: string;
  entry_kind: string;
  steps: ExecutionStep[];
  cluster_span: string[];
}

export interface GraphResponse {
  repo_id: string;
  nodes: SymbolNode[];
  edges: RelationEdge[];
  clusters: FunctionalCluster[];
  processes: ExecutionFlow[];
  language_breakdown?: Record<string, number>;
}

export interface HealthResponse {
  status: string;
  version: string;
  repos: string[];
  memory_rss_bytes?: number;
  memory_rss_mb?: number;
}

export interface AnalyzeRequest {
  repo_id?: string;
  path: string;
  incremental?: boolean;
}

export interface AnalyzeResponse {
  repo_id: string;
  files_indexed: number;
  files_skipped: number;
  nodes: number;
  edges: number;
  clusters: number;
  processes: number;
  language_breakdown: Record<string, number>;
  duration_ms: number;
}

export interface ImpactRequest {
  repo_id?: string;
  target: string;
  direction?: ImpactDirection;
  max_depth?: number;
  min_confidence?: number;
  profile?: ImpactProfile | string;
}

export interface ImpactedSymbol {
  node: SymbolNode;
  depth: number;
  confidence: number;
  via_edge: RelationKind | string;
  path: string[];
}

export interface ImpactReport {
  repo_id: string;
  target: string;
  target_symbols: SymbolNode[];
  direction: ImpactDirection | string;
  max_depth: number;
  risk_level: RiskLevel;
  risk_score: number;
  blast_radius_count: number;
  affected_files: string[];
  affected_processes: string[];
  affected_clusters: string[];
  by_depth: Record<string, ImpactedSymbol[]>;
  summary: string;
}

export interface SseVibeGraphEvent {
  event_type:
    | 'blast_radius_alert'
    | 'index_completed'
    | 'architecture_drift'
    | 'architecture_drift_alert'
    | string;
  repo_id: string;
  timestamp: string;
  risk_level?: RiskLevel | null;
  summary: string;
  data?: unknown;
}

export interface ObsidianColorGroup {
  query: string;
  color: {
    a: number;
    rgb: number;
  };
}

export interface ObsidianGraphConfig {
  'collapse-filter': boolean;
  search: string;
  showTags: boolean;
  showAttachments: boolean;
  hideUnresolved: boolean;
  showOrphans: boolean;
  'collapse-color-group': boolean;
  colorGroups: ObsidianColorGroup[];
  'collapse-display': boolean;
  lineSizeMultiplier: number;
  nodeSizeMultiplier: number;
  showArrow: boolean;
  textFadeMultiplier: number;
  'collapse-forces': boolean;
  centerStrength: number;
  repelStrength: number;
  linkStrength: number;
  linkDistance: number;
}

export interface VaultRenderOptions {
  /** Optional subfolder inside an existing Obsidian vault (e.g. "VibeGraph"). Empty = vault root. */
  subfolder?: string;
  /** Include `.obsidian/graph.json`, `.obsidian/appearance.json`, and dark CSS snippet. Default true. */
  includeObsidianConfig?: boolean;
  /** Optional Blast-Radius report to overlay `#risk/*` tags and generate an `impact/` note. */
  impactReport?: ImpactReport;
  /** Skip low-signal `file` / `variable` structural wrapper nodes if desired. Default false. */
  excludeFileNodes?: boolean;
  /** Timestamp override for deterministic tests. */
  generatedAtIso?: string;
}

export interface VaultExportOptions extends VaultRenderOptions {
  /** Remove stale generated folders (`clusters/`, `flows/`, `symbols/`, `impact/`) before writing. */
  clean?: boolean;
}

export interface VaultExportStats {
  repoId: string;
  outDir: string;
  totalFilesWritten: number;
  symbolNotes: number;
  clusterNotes: number;
  flowNotes: number;
  impactNotes: number;
  edgesLinked: number;
}

/**
 * Convert a `#RRGGBB` hex color into Obsidian's 24-bit decimal RGB integer.
 */
export function hexToObsidianRgb(hex: string): number {
  const cleaned = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    throw new Error(`Invalid 6-digit hex color: "${hex}"`);
  }
  return Number.parseInt(cleaned, 16);
}
