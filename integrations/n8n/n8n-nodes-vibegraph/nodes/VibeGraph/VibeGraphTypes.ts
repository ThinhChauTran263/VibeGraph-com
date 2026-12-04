export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type ImpactDirection = 'upstream' | 'downstream' | 'both';

export type ImpactProfile = 'call_graph' | 'dependency' | 'structural' | 'type_data_flow';

export type SupportedLanguage =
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

export interface SymbolNode {
	id: string;
	name: string;
	qualified_name: string;
	kind: string;
	language: SupportedLanguage | string;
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
	kind: string;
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

export interface ImpactedSymbol {
	node: SymbolNode;
	depth: number;
	confidence: number;
	via_edge: string;
	path: string[];
}

export interface ImpactReport {
	repo_id: string;
	target: string;
	target_symbols: SymbolNode[];
	direction: ImpactDirection;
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

export interface SearchHit {
	score: number;
	symbol: SymbolNode;
	snippet?: string | null;
}

export interface QueryResponse {
	repo_id: string;
	query: string;
	hits: SearchHit[];
	processes: ExecutionFlow[];
	clusters: FunctionalCluster[];
}

export interface SymbolContextResponse {
	symbol: SymbolNode;
	callers: SymbolNode[];
	callees: SymbolNode[];
	importers: SymbolNode[];
	type_refs: SymbolNode[];
	cluster?: FunctionalCluster | null;
	processes: ExecutionFlow[];
	source_snippet?: string | null;
}

export interface ChangeImpactReport {
	repo_id: string;
	changed_files: string[];
	changed_symbols: SymbolNode[];
	impact: ImpactReport;
	affected_tests: string[];
}

export interface ResolvedFrame {
	raw_frame: string;
	file_path?: string | null;
	line?: number | null;
	function_name: string;
	resolved_symbol?: SymbolNode | null;
	is_in_project: boolean;
}

export interface FailurePathReport {
	frames: ResolvedFrame[];
	root_cause_candidates: SymbolNode[];
	execution_flows: ExecutionFlow[];
	summary: string;
}

export type CanonicalTriggerEventType =
	| 'blast_radius_alert'
	| 'index_completed'
	| 'architecture_drift';

export interface VibeGraphEventPayload {
	event_type: CanonicalTriggerEventType | 'architecture_drift_alert' | string;
	repo_id: string;
	timestamp: string;
	risk_level?: RiskLevel | null;
	summary: string;
	data?: Record<string, unknown>;
}
