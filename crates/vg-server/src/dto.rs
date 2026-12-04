use serde::{Deserialize, Serialize};
use vg_core::RiskLevel;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthResponse {
    pub status: String,
    pub version: String,
    pub local_first: bool,
    pub low_memory: bool,
    pub rss_bytes: u64,
    pub rss_mb: f64,
    pub indexed_repos: usize,
    pub total_nodes: usize,
    pub total_edges: usize,
    pub index_memory_bytes: usize,
    pub repos: Vec<String>,
}

fn first_non_empty<const N: usize>(candidates: [Option<String>; N]) -> String {
    candidates
        .into_iter()
        .flatten()
        .find(|s| !s.trim().is_empty())
        .unwrap_or_default()
}

fn first_opt_non_empty<const N: usize>(candidates: [Option<String>; N]) -> Option<String> {
    candidates
        .into_iter()
        .flatten()
        .find(|s| !s.trim().is_empty())
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "AnalyzeRequestWire")]
pub struct AnalyzeRequest {
    #[serde(default)]
    pub repo_id: Option<String>,
    pub path: String,
    #[serde(default = "default_true")]
    pub incremental: bool,
    #[serde(default)]
    pub pdg: Option<bool>,
    #[serde(default)]
    pub languages: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
struct AnalyzeRequestWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    repo_path: Option<String>,
    #[serde(default = "default_true")]
    incremental: bool,
    #[serde(default)]
    pdg: Option<bool>,
    #[serde(default)]
    enable_pdg: Option<bool>,
    #[serde(default)]
    languages: Option<Vec<String>>,
}

impl From<AnalyzeRequestWire> for AnalyzeRequest {
    fn from(w: AnalyzeRequestWire) -> Self {
        Self {
            repo_id: w.repo_id,
            path: first_non_empty([w.path, w.repo_path]),
            incremental: w.incremental,
            pdg: w.pdg.or(w.enable_pdg),
            languages: w.languages,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "GraphQueryRequestWire")]
pub struct GraphQueryRequest {
    #[serde(default)]
    pub repo_id: Option<String>,
    #[serde(default)]
    pub center: Option<String>,
    #[serde(default)]
    pub hops: Option<usize>,
    #[serde(default)]
    pub max_nodes: Option<usize>,
    #[serde(default)]
    pub max_edges: Option<usize>,
    #[serde(default)]
    pub kinds: Option<String>,
    #[serde(default)]
    pub edge_kinds: Option<String>,
    #[serde(default)]
    pub languages: Option<String>,
    #[serde(default)]
    pub file_prefix: Option<String>,
    #[serde(default)]
    pub include_files: Option<bool>,
    #[serde(default)]
    pub compact: Option<bool>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub include_processes: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct GraphQueryRequestWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default, rename = "projectId")]
    project_id_camel: Option<String>,
    #[serde(default)]
    center: Option<String>,
    #[serde(default)]
    hops: Option<usize>,
    #[serde(default)]
    max_nodes: Option<usize>,
    #[serde(default, rename = "maxNodes")]
    max_nodes_camel: Option<usize>,
    #[serde(default)]
    max_edges: Option<usize>,
    #[serde(default, rename = "maxEdges")]
    max_edges_camel: Option<usize>,
    #[serde(default)]
    kinds: Option<String>,
    #[serde(default)]
    node_types: Option<String>,
    #[serde(default, rename = "nodeTypes")]
    node_types_camel: Option<String>,
    #[serde(default)]
    symbol_kinds: Option<String>,
    #[serde(default)]
    edge_kinds: Option<String>,
    #[serde(default)]
    edge_types: Option<String>,
    #[serde(default, rename = "edgeTypes")]
    edge_types_camel: Option<String>,
    #[serde(default)]
    relation_kinds: Option<String>,
    #[serde(default)]
    languages: Option<String>,
    #[serde(default)]
    file_prefix: Option<String>,
    #[serde(default, rename = "filePrefix")]
    file_prefix_camel: Option<String>,
    #[serde(default)]
    package_path: Option<String>,
    #[serde(default, rename = "packagePath")]
    package_path_camel: Option<String>,
    #[serde(default)]
    include_files: Option<bool>,
    #[serde(default, rename = "includeFiles")]
    include_files_camel: Option<bool>,
    #[serde(default)]
    compact: Option<bool>,
    #[serde(default)]
    format: Option<String>,
    #[serde(default)]
    include_processes: Option<bool>,
    #[serde(default, rename = "includeProcesses")]
    include_processes_camel: Option<bool>,
    #[serde(default)]
    include_flows: Option<bool>,
    #[serde(default, rename = "includeFlows")]
    include_flows_camel: Option<bool>,
}

impl From<GraphQueryRequestWire> for GraphQueryRequest {
    fn from(w: GraphQueryRequestWire) -> Self {
        Self {
            repo_id: first_opt_non_empty([w.repo_id, w.project_id, w.project_id_camel]),
            center: w.center.filter(|s| !s.trim().is_empty()),
            hops: w.hops,
            max_nodes: w.max_nodes.or(w.max_nodes_camel),
            max_edges: w.max_edges.or(w.max_edges_camel),
            kinds: first_opt_non_empty([
                w.kinds,
                w.node_types,
                w.node_types_camel,
                w.symbol_kinds,
            ]),
            edge_kinds: first_opt_non_empty([
                w.edge_kinds,
                w.edge_types,
                w.edge_types_camel,
                w.relation_kinds,
            ]),
            languages: w.languages.filter(|s| !s.trim().is_empty()),
            file_prefix: first_opt_non_empty([
                w.file_prefix,
                w.file_prefix_camel,
                w.package_path,
                w.package_path_camel,
            ]),
            include_files: w.include_files.or(w.include_files_camel),
            compact: w.compact,
            format: w.format.filter(|s| !s.trim().is_empty()),
            include_processes: w
                .include_processes
                .or(w.include_processes_camel)
                .or(w.include_flows)
                .or(w.include_flows_camel),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "ImpactRequestWire")]
pub struct ImpactRequest {
    #[serde(default)]
    pub repo_id: Option<String>,
    pub target: String,
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default)]
    pub direction: Option<String>,
    #[serde(default)]
    pub max_depth: Option<usize>,
    #[serde(default)]
    pub min_confidence: Option<f32>,
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default)]
    pub include_tests: Option<bool>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub line: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct ImpactRequestWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default, rename = "projectId")]
    project_id_camel: Option<String>,
    #[serde(default)]
    target: Option<String>,
    #[serde(default)]
    symbol: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    node_query: Option<String>,
    #[serde(default, rename = "nodeQuery")]
    node_query_camel: Option<String>,
    #[serde(default, rename = "targetSymbol")]
    target_symbol: Option<String>,
    #[serde(default)]
    file_path: Option<String>,
    #[serde(default, rename = "filePath")]
    file_path_camel: Option<String>,
    #[serde(default)]
    direction: Option<String>,
    #[serde(default)]
    max_depth: Option<usize>,
    #[serde(default)]
    depth: Option<usize>,
    #[serde(default, rename = "maxDepth")]
    max_depth_camel: Option<usize>,
    #[serde(default)]
    min_confidence: Option<f32>,
    #[serde(default, rename = "minConfidence")]
    min_confidence_camel: Option<f32>,
    #[serde(default)]
    profile: Option<String>,
    #[serde(default)]
    include_tests: Option<bool>,
    #[serde(default, rename = "includeTests")]
    include_tests_camel: Option<bool>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    line: Option<u32>,
}

impl From<ImpactRequestWire> for ImpactRequest {
    fn from(w: ImpactRequestWire) -> Self {
        Self {
            repo_id: first_opt_non_empty([w.repo_id, w.project_id, w.project_id_camel]),
            target: first_non_empty([
                w.target,
                w.symbol,
                w.name,
                w.node_query,
                w.node_query_camel,
                w.target_symbol,
            ]),
            file_path: first_opt_non_empty([w.file_path, w.file_path_camel]),
            direction: w.direction,
            max_depth: w.max_depth.or(w.depth).or(w.max_depth_camel),
            min_confidence: w.min_confidence.or(w.min_confidence_camel),
            profile: w.profile,
            include_tests: w.include_tests.or(w.include_tests_camel),
            mode: w.mode,
            line: w.line,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "QueryRequestWire")]
pub struct QueryRequest {
    #[serde(default)]
    pub repo_id: Option<String>,
    pub query: String,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub include_source: Option<bool>,
    #[serde(default)]
    pub include_flows: Option<bool>,
    #[serde(default)]
    pub kinds: Option<String>,
    #[serde(default)]
    pub languages: Option<String>,
    #[serde(default)]
    pub file_glob: Option<String>,
}

#[derive(Debug, Deserialize)]
struct QueryRequestWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default, rename = "projectId")]
    project_id_camel: Option<String>,
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    search_query: Option<String>,
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    include_source: Option<bool>,
    #[serde(default)]
    include_content: Option<bool>,
    #[serde(default, rename = "includeSource")]
    include_source_camel: Option<bool>,
    #[serde(default)]
    include_flows: Option<bool>,
    #[serde(default)]
    kinds: Option<String>,
    #[serde(default)]
    languages: Option<String>,
    #[serde(default)]
    file_glob: Option<String>,
    #[serde(default, rename = "fileGlob")]
    file_glob_camel: Option<String>,
    #[serde(default)]
    file_pattern: Option<String>,
}

impl From<QueryRequestWire> for QueryRequest {
    fn from(w: QueryRequestWire) -> Self {
        Self {
            repo_id: first_opt_non_empty([w.repo_id, w.project_id, w.project_id_camel]),
            query: first_non_empty([w.query, w.search_query, w.q]),
            limit: w.limit,
            mode: w.mode,
            include_source: w
                .include_source
                .or(w.include_content)
                .or(w.include_source_camel),
            include_flows: w.include_flows,
            kinds: w.kinds.filter(|s| !s.trim().is_empty()),
            languages: w.languages.filter(|s| !s.trim().is_empty()),
            file_glob: first_opt_non_empty([w.file_glob, w.file_glob_camel, w.file_pattern]),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "ContextRequestWire")]
pub struct ContextRequest {
    #[serde(default)]
    pub repo_id: Option<String>,
    pub symbol: String,
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default)]
    pub include_callers: Option<bool>,
    #[serde(default)]
    pub include_callees: Option<bool>,
    #[serde(default)]
    pub include_source: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct ContextRequestWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    symbol: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    uid: Option<String>,
    #[serde(default)]
    target: Option<String>,
    #[serde(default)]
    file_path: Option<String>,
    #[serde(default)]
    file: Option<String>,
    #[serde(default, rename = "filePath")]
    file_path_camel: Option<String>,
    #[serde(default)]
    include_callers: Option<bool>,
    #[serde(default)]
    include_callees: Option<bool>,
    #[serde(default)]
    include_source: Option<bool>,
    #[serde(default)]
    include_content: Option<bool>,
    #[serde(default, rename = "includeSource")]
    include_source_camel: Option<bool>,
}

impl From<ContextRequestWire> for ContextRequest {
    fn from(w: ContextRequestWire) -> Self {
        Self {
            repo_id: w.repo_id,
            symbol: first_non_empty([w.symbol, w.name, w.uid, w.target]),
            file_path: first_opt_non_empty([w.file_path, w.file, w.file_path_camel]),
            include_callers: w.include_callers,
            include_callees: w.include_callees,
            include_source: w
                .include_source
                .or(w.include_content)
                .or(w.include_source_camel),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "ChangesRequestWire")]
pub struct ChangesRequest {
    #[serde(default)]
    pub repo_id: Option<String>,
    #[serde(default)]
    pub repo_path: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub base_ref: Option<String>,
    #[serde(default)]
    pub head_ref: Option<String>,
    #[serde(default)]
    pub diff_text: Option<String>,
    #[serde(default)]
    pub changed_files: Option<Vec<String>>,
    /// Query-string friendly comma-separated fallback for `GET /api/v1/changes?files=a.rs,b.rs`
    #[serde(default)]
    pub files: Option<String>,
    #[serde(default)]
    pub include_impact: Option<bool>,
    #[serde(default)]
    pub max_depth: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct ChangesRequestWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    repo_path: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    base_ref: Option<String>,
    #[serde(default, rename = "baseRef")]
    base_ref_camel: Option<String>,
    #[serde(default)]
    head_ref: Option<String>,
    #[serde(default, rename = "headRef")]
    head_ref_camel: Option<String>,
    #[serde(default)]
    diff_text: Option<String>,
    #[serde(default, rename = "diffText")]
    diff_text_camel: Option<String>,
    #[serde(default)]
    changed_files: Option<Vec<String>>,
    #[serde(default)]
    files: Option<String>,
    #[serde(default)]
    include_impact: Option<bool>,
    #[serde(default)]
    max_depth: Option<usize>,
    #[serde(default)]
    depth: Option<usize>,
}

impl From<ChangesRequestWire> for ChangesRequest {
    fn from(w: ChangesRequestWire) -> Self {
        Self {
            repo_id: w.repo_id,
            repo_path: w.repo_path,
            scope: w.scope,
            base_ref: first_opt_non_empty([w.base_ref, w.base_ref_camel]),
            head_ref: first_opt_non_empty([w.head_ref, w.head_ref_camel]),
            diff_text: first_opt_non_empty([w.diff_text, w.diff_text_camel]),
            changed_files: w.changed_files,
            files: w.files,
            include_impact: w.include_impact,
            max_depth: w.max_depth.or(w.depth),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "ExplainFailureRequestWire")]
pub struct ExplainFailureRequest {
    #[serde(default)]
    pub repo_id: Option<String>,
    pub stacktrace: String,
    #[serde(default)]
    pub error_message: Option<String>,
    #[serde(default)]
    pub max_hops: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct ExplainFailureRequestWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    stacktrace: Option<String>,
    #[serde(default)]
    stack_trace: Option<String>,
    #[serde(default, rename = "stackTrace")]
    stack_trace_camel: Option<String>,
    #[serde(default)]
    error_message: Option<String>,
    #[serde(default, rename = "errorMessage")]
    error_message_camel: Option<String>,
    #[serde(default)]
    max_hops: Option<usize>,
    #[serde(default, rename = "maxHops")]
    max_hops_camel: Option<usize>,
}

impl From<ExplainFailureRequestWire> for ExplainFailureRequest {
    fn from(w: ExplainFailureRequestWire) -> Self {
        Self {
            repo_id: w.repo_id,
            stacktrace: first_non_empty([w.stacktrace, w.stack_trace, w.stack_trace_camel]),
            error_message: first_opt_non_empty([w.error_message, w.error_message_camel]),
            max_hops: w.max_hops.or(w.max_hops_camel),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "RenamePlanRequestWire")]
pub struct RenamePlanRequest {
    #[serde(default)]
    pub repo_id: Option<String>,
    pub symbol: String,
    pub new_name: String,
    #[serde(default)]
    pub file_path: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RenamePlanRequestWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    symbol: Option<String>,
    #[serde(default)]
    symbol_name: Option<String>,
    #[serde(default)]
    target: Option<String>,
    #[serde(default)]
    new_name: Option<String>,
    #[serde(default, rename = "newName")]
    new_name_camel: Option<String>,
    #[serde(default)]
    file_path: Option<String>,
    #[serde(default, rename = "filePath")]
    file_path_camel: Option<String>,
}

impl From<RenamePlanRequestWire> for RenamePlanRequest {
    fn from(w: RenamePlanRequestWire) -> Self {
        Self {
            repo_id: w.repo_id,
            symbol: first_non_empty([w.symbol, w.symbol_name, w.target]),
            new_name: first_non_empty([w.new_name, w.new_name_camel]),
            file_path: first_opt_non_empty([w.file_path, w.file_path_camel]),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EventStreamQuery {
    #[serde(default)]
    pub repo_id: Option<String>,
    #[serde(default)]
    pub events: Option<String>,
    #[serde(default)]
    pub unnamed: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebhookSubscribeRequest {
    pub callback_url: String,
    #[serde(default)]
    pub events: Vec<String>,
    #[serde(default)]
    pub repo_id: Option<String>,
    #[serde(default)]
    pub secret: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebhookSubscription {
    pub subscription_id: String,
    pub callback_url: String,
    pub events: Vec<String>,
    pub repo_id: Option<String>,
    #[serde(skip_serializing)]
    pub secret: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitWebhookResponse {
    pub accepted: bool,
    pub repo_id: String,
    pub risk_level: RiskLevel,
    pub blast_radius_count: usize,
    pub event_type: String,
    pub changed_files: Vec<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PdgOverviewQuery {
    #[serde(default)]
    pub repo_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "PdgQueryRequestWire")]
pub struct PdgQueryRequest {
    #[serde(default)]
    pub repo_id: Option<String>,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct PdgQueryRequestWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    target: Option<String>,
    #[serde(default)]
    symbol: Option<String>,
    #[serde(default)]
    function: Option<String>,
    #[serde(default)]
    file_path: Option<String>,
    #[serde(default, rename = "filePath")]
    file_path_camel: Option<String>,
    #[serde(default)]
    file: Option<String>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
}

impl From<PdgQueryRequestWire> for PdgQueryRequest {
    fn from(w: PdgQueryRequestWire) -> Self {
        Self {
            repo_id: w.repo_id,
            target: first_non_empty([
                w.target,
                w.symbol,
                w.function,
                w.file_path,
                w.file_path_camel,
                w.file,
            ]),
            mode: w.mode,
            limit: w.limit,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "PdgImpactRequestWire")]
pub struct PdgImpactRequest {
    #[serde(default)]
    pub repo_id: Option<String>,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub line: Option<u32>,
    #[serde(default)]
    pub max_depth: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct PdgImpactRequestWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    target: Option<String>,
    #[serde(default)]
    symbol: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    function: Option<String>,
    #[serde(default)]
    file_path: Option<String>,
    #[serde(default, rename = "filePath")]
    file_path_camel: Option<String>,
    #[serde(default)]
    file: Option<String>,
    #[serde(default)]
    line: Option<u32>,
    #[serde(default)]
    max_depth: Option<usize>,
    #[serde(default, rename = "maxDepth")]
    max_depth_camel: Option<usize>,
    #[serde(default)]
    depth: Option<usize>,
}

impl From<PdgImpactRequestWire> for PdgImpactRequest {
    fn from(w: PdgImpactRequestWire) -> Self {
        Self {
            repo_id: w.repo_id,
            target: first_non_empty([
                w.target,
                w.symbol,
                w.name,
                w.function,
                w.file_path,
                w.file_path_camel,
                w.file,
            ]),
            line: w.line,
            max_depth: w.max_depth.or(w.max_depth_camel).or(w.depth),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TaintExplainRequest {
    #[serde(default)]
    pub repo_id: Option<String>,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub sink_kind: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "ArchitectureQueryWire")]
pub struct ArchitectureQuery {
    #[serde(default)]
    pub repo_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ArchitectureQueryWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default, rename = "projectId")]
    project_id_camel: Option<String>,
}

impl From<ArchitectureQueryWire> for ArchitectureQuery {
    fn from(w: ArchitectureQueryWire) -> Self {
        Self {
            repo_id: first_opt_non_empty([w.repo_id, w.project_id, w.project_id_camel]),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "TasksQueryWire")]
pub struct TasksQuery {
    #[serde(default)]
    pub task_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TasksQueryWire {
    #[serde(default)]
    task_id: Option<String>,
    #[serde(default, rename = "taskId")]
    task_id_camel: Option<String>,
    #[serde(default)]
    id: Option<String>,
}

impl From<TasksQueryWire> for TasksQuery {
    fn from(w: TasksQueryWire) -> Self {
        Self {
            task_id: first_opt_non_empty([w.task_id, w.task_id_camel, w.id]),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "TaskDagRequestWire")]
pub struct TaskDagRequest {
    #[serde(default)]
    pub action: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub owner_agent: Option<String>,
    #[serde(default)]
    pub max_retries: Option<u32>,
    #[serde(default)]
    pub upstream_task_id: Option<String>,
    #[serde(default)]
    pub downstream_task_id: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TaskDagRequestWire {
    #[serde(default)]
    action: Option<String>,
    #[serde(default)]
    op: Option<String>,
    #[serde(default)]
    operation: Option<String>,
    #[serde(default)]
    task_id: Option<String>,
    #[serde(default, rename = "taskId")]
    task_id_camel: Option<String>,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    owner_agent: Option<String>,
    #[serde(default, rename = "ownerAgent")]
    owner_agent_camel: Option<String>,
    #[serde(default)]
    agent: Option<String>,
    #[serde(default)]
    max_retries: Option<u32>,
    #[serde(default, rename = "maxRetries")]
    max_retries_camel: Option<u32>,
    #[serde(default)]
    upstream_task_id: Option<String>,
    #[serde(default, rename = "upstreamTaskId")]
    upstream_task_id_camel: Option<String>,
    #[serde(default)]
    upstream_id: Option<String>,
    #[serde(default)]
    upstream: Option<String>,
    #[serde(default)]
    downstream_task_id: Option<String>,
    #[serde(default, rename = "downstreamTaskId")]
    downstream_task_id_camel: Option<String>,
    #[serde(default)]
    downstream_id: Option<String>,
    #[serde(default)]
    downstream: Option<String>,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    failure_reason: Option<String>,
    #[serde(default, rename = "failureReason")]
    failure_reason_camel: Option<String>,
    #[serde(default)]
    status: Option<String>,
}

impl From<TaskDagRequestWire> for TaskDagRequest {
    fn from(w: TaskDagRequestWire) -> Self {
        Self {
            action: first_opt_non_empty([w.action, w.op, w.operation]),
            task_id: first_opt_non_empty([w.task_id, w.task_id_camel, w.id]),
            title: first_opt_non_empty([w.title, w.name]),
            owner_agent: first_opt_non_empty([w.owner_agent, w.owner_agent_camel, w.agent]),
            max_retries: w.max_retries.or(w.max_retries_camel),
            upstream_task_id: first_opt_non_empty([
                w.upstream_task_id,
                w.upstream_task_id_camel,
                w.upstream_id,
                w.upstream,
            ]),
            downstream_task_id: first_opt_non_empty([
                w.downstream_task_id,
                w.downstream_task_id_camel,
                w.downstream_id,
                w.downstream,
            ]),
            reason: first_opt_non_empty([w.reason, w.failure_reason, w.failure_reason_camel]),
            status: w.status,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "ReanalyzeRequestWire")]
pub struct ReanalyzeRequest {
    #[serde(default = "default_true")]
    pub incremental: bool,
    #[serde(default)]
    pub pdg: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct ReanalyzeRequestWire {
    #[serde(default = "default_true")]
    incremental: bool,
    #[serde(default)]
    pdg: Option<bool>,
    #[serde(default)]
    enable_pdg: Option<bool>,
}

impl From<ReanalyzeRequestWire> for ReanalyzeRequest {
    fn from(w: ReanalyzeRequestWire) -> Self {
        Self {
            incremental: w.incremental,
            pdg: w.pdg.or(w.enable_pdg),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "SourceFileQueryWire")]
pub struct SourceFileQuery {
    #[serde(default)]
    pub repo_id: Option<String>,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub start_line: Option<u32>,
    #[serde(default)]
    pub end_line: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct SourceFileQueryWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default, rename = "projectId")]
    project_id_camel: Option<String>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    file_path: Option<String>,
    #[serde(default, rename = "filePath")]
    file_path_camel: Option<String>,
    #[serde(default, rename = "relativePath")]
    relative_path: Option<String>,
    #[serde(default)]
    node_id: Option<String>,
    #[serde(default, rename = "nodeId")]
    node_id_camel: Option<String>,
    #[serde(default)]
    start_line: Option<u32>,
    #[serde(default, rename = "startLine")]
    start_line_camel: Option<u32>,
    #[serde(default)]
    end_line: Option<u32>,
    #[serde(default, rename = "endLine")]
    end_line_camel: Option<u32>,
}

impl From<SourceFileQueryWire> for SourceFileQuery {
    fn from(w: SourceFileQueryWire) -> Self {
        Self {
            repo_id: first_opt_non_empty([w.repo_id, w.project_id, w.project_id_camel]),
            target: first_non_empty([
                w.path,
                w.file_path,
                w.file_path_camel,
                w.relative_path,
                w.node_id,
                w.node_id_camel,
            ]),
            start_line: w.start_line.or(w.start_line_camel),
            end_line: w.end_line.or(w.end_line_camel),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "ExplorerQueryWire")]
pub struct ExplorerQuery {
    #[serde(default)]
    pub repo_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ExplorerQueryWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default, rename = "projectId")]
    project_id_camel: Option<String>,
}

impl From<ExplorerQueryWire> for ExplorerQuery {
    fn from(w: ExplorerQueryWire) -> Self {
        Self {
            repo_id: first_opt_non_empty([w.repo_id, w.project_id, w.project_id_camel]),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "FlowsQueryWire")]
pub struct FlowsQuery {
    #[serde(default)]
    pub repo_id: Option<String>,
    #[serde(default)]
    pub q: Option<String>,
    #[serde(default)]
    pub entry_kind: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct FlowsQueryWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default, rename = "projectId")]
    project_id_camel: Option<String>,
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    search: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    entry_kind: Option<String>,
    #[serde(default, rename = "entryKind")]
    entry_kind_camel: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
}

impl From<FlowsQueryWire> for FlowsQuery {
    fn from(w: FlowsQueryWire) -> Self {
        Self {
            repo_id: first_opt_non_empty([w.repo_id, w.project_id, w.project_id_camel]),
            q: first_opt_non_empty([w.q, w.query, w.search]),
            entry_kind: first_opt_non_empty([w.entry_kind, w.entry_kind_camel, w.kind]),
            limit: w.limit,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "NeighborsQueryWire")]
pub struct NeighborsQuery {
    #[serde(default)]
    pub repo_id: Option<String>,
    #[serde(default)]
    pub node_id: Option<String>,
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default)]
    pub hops: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct NeighborsQueryWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default, rename = "projectId")]
    project_id_camel: Option<String>,
    #[serde(default)]
    node_id: Option<String>,
    #[serde(default, rename = "nodeId")]
    node_id_camel: Option<String>,
    #[serde(default)]
    symbol: Option<String>,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    file_path: Option<String>,
    #[serde(default, rename = "filePath")]
    file_path_camel: Option<String>,
    #[serde(default)]
    hops: Option<usize>,
    #[serde(default)]
    depth: Option<usize>,
}

impl From<NeighborsQueryWire> for NeighborsQuery {
    fn from(w: NeighborsQueryWire) -> Self {
        Self {
            repo_id: first_opt_non_empty([w.repo_id, w.project_id, w.project_id_camel]),
            node_id: first_opt_non_empty([w.node_id, w.node_id_camel, w.symbol, w.id]),
            file_path: first_opt_non_empty([w.file_path, w.file_path_camel]),
            hops: w.hops.or(w.depth),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "UseCaseDiagramQueryWire")]
pub struct UseCaseDiagramQuery {
    #[serde(default)]
    pub repo_id: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UseCaseDiagramQueryWire {
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default, rename = "projectId")]
    project_id_camel: Option<String>,
    #[serde(default)]
    mode: Option<String>,
}

impl From<UseCaseDiagramQueryWire> for UseCaseDiagramQuery {
    fn from(w: UseCaseDiagramQueryWire) -> Self {
        Self {
            repo_id: first_opt_non_empty([w.repo_id, w.project_id, w.project_id_camel]),
            mode: w.mode.filter(|s| !s.trim().is_empty()),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(from = "SyncFilesRequestWire")]
pub struct SyncFilesRequest {
    #[serde(default)]
    pub paths: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct SyncFilesRequestWire {
    #[serde(default)]
    paths: Option<Vec<String>>,
    #[serde(default)]
    files: Option<Vec<String>>,
    #[serde(default)]
    changed_files: Option<Vec<String>>,
}

impl From<SyncFilesRequestWire> for SyncFilesRequest {
    fn from(w: SyncFilesRequestWire) -> Self {
        let paths = w
            .paths
            .or(w.files)
            .or(w.changed_files)
            .unwrap_or_default()
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        Self { paths }
    }
}
