use crate::engine::VibeGraphEngine;
use crate::legacy_suite;
use crate::protocol::{McpToolDefinition, ToolAnnotations};
use crate::task_dag::{AgentTask, TaskDagManager, TaskStatus};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::path::Path;
use vg_core::pdg::{PdgQueryMode, SinkKind};
use vg_core::{ImpactDirection, ImpactProfile};
use vg_index::SearchMode;

/// MCP tool catalog visibility profile (`B4` GraphRAG embed-readiness):
/// - `Full` (default): exposes all 29 first-class tools in `tools/list`.
/// - `Core`: exposes only the 7 canonical Next-Gen tools in `tools/list` (zero prompt bloat),
///   while all 29 tools and legacy aliases remain callable in `tools/call`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum McpProfile {
    Core,
    #[default]
    Full,
}

impl McpProfile {
    pub fn from_str_loose(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "core" | "minimal" | "compact" => Self::Core,
            _ => Self::Full,
        }
    }

    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Core => "core",
            Self::Full => "full",
        }
    }
}

const CORE_PROFILE_TOOL_NAMES: &[&str] = &[
    "vibegraph_query",
    "vibegraph_context",
    "vibegraph_impact",
    "vibegraph_detect_changes",
    "vibegraph_rename_plan",
    "vibegraph_list_repos",
    "vibegraph_analyze",
];

pub fn tool_definitions_for_profile(profile: McpProfile) -> Vec<McpToolDefinition> {
    let all = tool_definitions();
    match profile {
        McpProfile::Full => all,
        McpProfile::Core => all
            .into_iter()
            .filter(|t| CORE_PROFILE_TOOL_NAMES.contains(&t.name.as_str()))
            .collect(),
    }
}

pub fn tool_definitions() -> Vec<McpToolDefinition> {
    vec![
        // ── Next-Gen VibeGraph 2.0 Tools (11) ─────────────────────────────────
        McpToolDefinition {
            name: "vibegraph_impact".to_string(),
            description: "Compute upstream/downstream blast radius, affected files, execution flows (processes), functional clusters, and LOW/MEDIUM/HIGH/CRITICAL risk level (or statement-level PDG slice with mode='pdg') before editing a symbol.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "repo_id": { "type": "string", "description": "Optional repository ID (defaults to active indexed repository)." },
                    "target": { "type": "string", "description": "Symbol name, qualified name, UID, or file path to analyze." },
                    "direction": { "type": "string", "enum": ["upstream", "downstream", "both"], "default": "upstream", "description": "Traversal direction: upstream callers/dependents, downstream callees, or both." },
                    "mode": { "type": "string", "enum": ["callgraph", "pdg"], "default": "callgraph", "description": "Use 'callgraph' for symbol blast radius or 'pdg' for statement-level CDG + Data-Flow + Taint slice." },
                    "line": { "type": "integer", "minimum": 1, "description": "Optional 1-based seed line inside target function when mode='pdg'." },
                    "max_depth": { "type": "integer", "minimum": 1, "maximum": 32, "default": 3, "description": "Maximum traversal depth (1-32)." },
                    "min_confidence": { "type": "number", "minimum": 0.0, "maximum": 1.0, "default": 0.0, "description": "Minimum edge confidence filter." },
                    "profile": { "type": "string", "enum": ["call_graph", "dependency", "structural", "type_data_flow"], "default": "call_graph", "description": "Edge traversal profile." },
                    "include_tests": { "type": "boolean", "default": true, "description": "Include test symbols in impacted results." }
                },
                "required": ["target"]
            }),
        },
        McpToolDefinition {
            name: "vibegraph_query".to_string(),
            description: "Hybrid BM25F lexical + dense vector Reciprocal Rank Fusion (RRF) search over symbols, docstrings, functional clusters, and execution flows.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "repo_id": { "type": "string", "description": "Optional repository ID." },
                    "query": { "type": "string", "description": "Keyword, identifier, or natural-language concept query." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 15, "description": "Maximum search hits to return." },
                    "mode": { "type": "string", "enum": ["hybrid", "bm25", "vector"], "default": "hybrid", "description": "Ranking engine mode." },
                    "include_source": { "type": "boolean", "default": false, "description": "Include bounded, secret-redacted source snippets for matching symbols." },
                    "include_flows": { "type": "boolean", "default": true, "description": "Include matching execution flows (processes)." }
                },
                "required": ["query"]
            }),
        },
        McpToolDefinition {
            name: "vibegraph_context".to_string(),
            description: "Retrieve 360-degree context for a symbol: declaration metadata, incoming callers, outgoing callees, importers, type references, functional cluster, execution flows, and redacted source snippet.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "repo_id": { "type": "string", "description": "Optional repository ID." },
                    "symbol": { "type": "string", "description": "Symbol name, qualified name, or deterministic ID." },
                    "file_path": { "type": "string", "description": "Optional file path hint to disambiguate common symbol names." },
                    "include_callers": { "type": "boolean", "default": true },
                    "include_callees": { "type": "boolean", "default": true },
                    "include_source": { "type": "boolean", "default": true, "description": "Include bounded, secret-redacted source code snippet." }
                },
                "required": ["symbol"]
            }),
        },
        McpToolDefinition {
            name: "vibegraph_detect_changes".to_string(),
            description: "Map uncommitted git changes, branch comparisons (base_ref..head_ref), raw unified diff_text, or changed_files to modified symbols, upstream blast-radius risk, and affected tests.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "repo_id": { "type": "string", "description": "Optional repository ID." },
                    "repo_path": { "type": "string", "description": "Optional working tree path override for git diff." },
                    "scope": { "type": "string", "enum": ["unstaged", "staged", "all", "compare"], "default": "all" },
                    "base_ref": { "type": "string", "description": "Base git ref for branch/PR diff comparison (e.g. 'main')." },
                    "head_ref": { "type": "string", "description": "Head git ref (defaults to 'HEAD')." },
                    "diff_text": { "type": "string", "description": "Optional raw unified git diff text." },
                    "changed_files": { "type": "array", "items": { "type": "string" }, "description": "Optional explicit list of changed file paths." },
                    "max_depth": { "type": "integer", "minimum": 1, "maximum": 32, "default": 3 }
                },
                "required": []
            }),
        },
        McpToolDefinition {
            name: "vibegraph_rename_plan".to_string(),
            description: "Build a graph-verified multi-file semantic rename plan with exact file/line edits, confidence scores, and review_required flags for dynamic or ambiguous sites.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "repo_id": { "type": "string", "description": "Optional repository ID." },
                    "symbol": { "type": "string", "description": "Current symbol name, qualified name, or ID to rename." },
                    "new_name": { "type": "string", "description": "New identifier name." },
                    "file_path": { "type": "string", "description": "Optional file path to disambiguate." }
                },
                "required": ["symbol", "new_name"]
            }),
        },
        McpToolDefinition {
            name: "vibegraph_explain_failure_path".to_string(),
            description: "Parse multi-language stack traces (Java, Rust, Python, TS/JS, Go, C#, Kotlin, PHP, Ruby) or compile/runtime errors, resolve frames to in-project symbols, identify root-cause candidates, and trace matching execution flows.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "repo_id": { "type": "string", "description": "Optional repository ID." },
                    "stacktrace": { "type": "string", "description": "Stack trace or compiler/test failure output." },
                    "error_message": { "type": "string", "description": "Optional top-level error/exception message." }
                },
                "required": ["stacktrace"]
            }),
        },
        McpToolDefinition {
            name: "vibegraph_list_repos".to_string(),
            description: "List all indexed repositories, language breakdowns, node/edge/cluster/process counts, and git HEAD staleness.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        McpToolDefinition {
            name: "vibegraph_analyze".to_string(),
            description: "Index or incrementally refresh a local multi-language repository into VibeGraph's Code Property Graph, Hybrid Search Index, and optional Program Dependence / Taint Graph (--pdg).".to_string(),
            annotations: ToolAnnotations::refresh_index(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Local filesystem path to the repository." },
                    "repo_id": { "type": "string", "description": "Optional repository identifier." },
                    "incremental": { "type": "boolean", "default": true, "description": "Reuse SHA-256 file digests to re-parse only modified files." },
                    "pdg": { "type": "boolean", "description": "Build Control-Flow BasicBlocks, Ferrante CDG, Reaching Definitions, and Taint Tracking layers." }
                },
                "required": ["path"]
            }),
        },
        McpToolDefinition {
            name: "vibegraph_pdg_query".to_string(),
            description: "Query intra-procedural Program Dependence Graph (Control-Flow blocks, Control-Dependence 'controls', or Reaching-Definitions 'flows') for a function or file when indexed with --pdg.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "repo_id": { "type": "string", "description": "Optional repository ID." },
                    "target": { "type": "string", "description": "Function name, qualified name, ID, or file path." },
                    "mode": { "type": "string", "enum": ["controls", "flows", "cfg", "all"], "default": "controls", "description": "PDG projection: controls (CDG), flows (Reaching Defs), cfg (BasicBlocks), or all." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 500, "default": 100 }
                },
                "required": ["target"]
            }),
        },
        McpToolDefinition {
            name: "vibegraph_taint_explain".to_string(),
            description: "Inspect intra- and inter-procedural taint paths (HTTP/DOM/CLI sources -> SQLi/Command/Code/Path/XSS sinks) and kind-aware sanitizer kills when indexed with --pdg.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "repo_id": { "type": "string", "description": "Optional repository ID." },
                    "target": { "type": "string", "description": "Optional filter matching function, file path, source, or sink." },
                    "sink_kind": { "type": "string", "enum": ["command-injection", "code-injection", "path-traversal", "sql-injection", "xss"], "description": "Optional vulnerability category filter." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 50 }
                },
                "required": []
            }),
        },
        McpToolDefinition {
            name: "vibegraph_task_dag".to_string(),
            description: "Transactional Multi-Agent Task DAG Orchestrator (ported from TaskDagManager): register tasks, link acyclic upstream->downstream dependencies, complete/merge-gate tasks, fail with atomic retry replacement re-pointing or downstream escalation blocking, rescue escalated tasks, and inspect live DAG status.".to_string(),
            annotations: ToolAnnotations::stateful(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["register", "link", "complete", "fail", "rescue", "merge_success", "status", "set_status"],
                        "description": "DAG operation to execute."
                    },
                    "task_id": { "type": "string", "description": "Task identifier (required for register, complete, fail, rescue, merge_success, set_status; optional filter for status)." },
                    "title": { "type": "string", "description": "Human-readable task title (used with register)." },
                    "owner_agent": { "type": "string", "description": "Owning agent identifier (used with register)." },
                    "max_retries": { "type": "integer", "minimum": 0, "default": 2, "description": "Retry replacement budget before escalation (used with register)." },
                    "upstream_task_id": { "type": "string", "description": "Upstream prerequisite task ID (used with link)." },
                    "downstream_task_id": { "type": "string", "description": "Downstream dependent task ID (used with link)." },
                    "reason": { "type": "string", "description": "Failure description (used with fail)." },
                    "status": { "type": "string", "enum": ["PENDING", "IN_PROGRESS", "BLOCKED_ON_MERGE"], "description": "Active status for register or set_status." }
                },
                "required": ["action"]
            }),
        },

        // ── Legacy VibeGraph v1 First-Class Senior MCP Suite (18) ─────────────
        McpToolDefinition {
            name: "list_projects".to_string(),
            description: "List all analyzed projects (projectId, name, analyzedAt, gitHead, staleness, node/edge/cluster/process counts, languageBreakdown).".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        McpToolDefinition {
            name: "get_project_architecture".to_string(),
            description: "Return project architecture layers (ROUTE/CONTROLLER/SERVICE/REPOSITORY/UI/CONFIG/DOMAIN/CORE), layer flows, patterns, naming conventions, functional clusters, execution flows, As-Built OMG UML 2.5.1 Use Case model (umlUseCase), and warnings.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect (optional when default repo is indexed)." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." }
                },
                "required": []
            }),
        },
        McpToolDefinition {
            name: "get_layer_pattern".to_string(),
            description: "Return examples, dependency patterns, naming conventions, do/dont rules, and warnings for an architecture layer (CONTROLLER, SERVICE, REPOSITORY, ROUTE, UI, CONFIG, DOMAIN, CORE, TEST).".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "layer": { "type": "string", "description": "Layer name such as CONTROLLER, SERVICE, REPOSITORY, CONFIG, UI, or ROUTE." }
                },
                "required": ["layer"]
            }),
        },
        McpToolDefinition {
            name: "get_project_conventions".to_string(),
            description: "Return durable repo conventions parsed from RULES.md, AGENTS.md, CLAUDE.md, GEMINI.md, ai-memory.md, and detected build manifests. Never returns secrets.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Optional project/repository identifier." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." }
                },
                "required": []
            }),
        },
        McpToolDefinition {
            name: "get_class_context".to_string(),
            description: "Return class/struct/interface/trait details, methods, fields, supertypes, subtypes, incoming relations, outgoing relations, candidates, and redacted source snippet.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "classQuery": { "type": "string", "description": "Class/type id, qualified name, or simple name to inspect." },
                    "filePath": { "type": "string", "description": "Optional file path hint to disambiguate." },
                    "includeSource": { "type": "boolean", "default": true, "description": "Include bounded, redacted source snippet." }
                },
                "required": ["classQuery"]
            }),
        },
        McpToolDefinition {
            name: "get_method_source".to_string(),
            description: "Read the exact bounded, secret-redacted source body of a single method, function, or constructor, plus signature metadata, docComment, and disambiguation candidates.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "methodQuery": { "type": "string", "description": "Method node id, qualified name, or unambiguous method name." },
                    "methodId": { "type": "string", "description": "Exact method node id." },
                    "className": { "type": "string", "description": "Owner class/struct name (used with methodName)." },
                    "methodName": { "type": "string", "description": "Method/function name." },
                    "filePath": { "type": "string", "description": "Optional file path hint." }
                },
                "required": []
            }),
        },
        McpToolDefinition {
            name: "get_method_cpg_context".to_string(),
            description: "Return a grouped Code Property Graph view of a method: signature, callers, callees, data flow (READS/WRITES/TYPE_OF/PARAMETER_TYPE/RETURNS/ReachingDefs/Taint), control flow (CALLS/CATCHES/STEP_IN_FLOW/CDG/CFG), counts, and optional bounded source.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "methodId": { "type": "string", "description": "Exact method node id." },
                    "className": { "type": "string", "description": "Owner class name (used with methodName)." },
                    "methodName": { "type": "string", "description": "Method name (used with className)." },
                    "query": { "type": "string", "description": "Free-form method query (id, qualified name, or simple name)." },
                    "filePath": { "type": "string", "description": "Optional file path hint." },
                    "includeSource": { "type": "boolean", "default": true, "description": "Include bounded, redacted source snippet." },
                    "maxRelations": { "type": "integer", "minimum": 1, "maximum": 500, "default": 100, "description": "Max relations per group (hard cap 500)." },
                    "profile": { "type": "string", "enum": ["summary", "data-flow", "control-flow", "full"], "default": "full", "description": "Detail profile." }
                },
                "required": []
            }),
        },
        McpToolDefinition {
            name: "get_source_file".to_string(),
            description: "Read a bounded, secret-redacted slice of any polyglot project source file. Accepts a project-relative file path or graph node id / qualified symbol name, returning content and declared symbols.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "filePathOrNodeId": { "type": "string", "description": "Project-relative file path, or a node id / qualified symbol name to resolve." },
                    "filePath": { "type": "string", "description": "Alias for filePathOrNodeId." },
                    "startLine": { "type": "integer", "minimum": 1, "default": 1, "description": "1-based first line to return." },
                    "endLine": { "type": "integer", "minimum": 1, "default": 200, "description": "1-based last line to return (capped to 250-line safe window)." }
                },
                "required": []
            }),
        },
        McpToolDefinition {
            name: "search_source".to_string(),
            description: "Case-insensitive literal text + hybrid semantic search across polyglot project source files, mapping matches to enclosing graph symbols with secret redaction.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "query": { "type": "string", "description": "Literal text or concept query to search for." },
                    "fileGlob": { "type": "string", "description": "Optional file filter/glob (e.g. **/*.rs or src/auth)." },
                    "filePattern": { "type": "string", "description": "Alias for fileGlob." },
                    "maxResults": { "type": "integer", "minimum": 1, "maximum": 100, "default": 25, "description": "Maximum literal matches to return (cap 100)." }
                },
                "required": ["query"]
            }),
        },
        McpToolDefinition {
            name: "find_references".to_string(),
            description: "Find incoming/outgoing graph references to a symbol across relationship types (CALLS, IMPORTS, INJECTS, IMPLEMENTS, EXTENDS, TYPE_OF, PARAMETER_TYPE, RETURNS, READS, WRITES, HANDLES_ROUTE).".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "symbolQuery": { "type": "string", "description": "Symbol id, qualified name, or simple name." },
                    "relationshipTypes": { "type": "array", "items": { "type": "string" }, "description": "Optional relationship type filter." },
                    "direction": { "type": "string", "enum": ["incoming", "outgoing", "both"], "default": "both", "description": "Edge direction." },
                    "filePath": { "type": "string", "description": "Optional file path hint." },
                    "maxResults": { "type": "integer", "minimum": 1, "maximum": 200, "default": 60, "description": "Maximum references to return (cap 200)." }
                },
                "required": ["symbolQuery"]
            }),
        },
        McpToolDefinition {
            name: "get_impact_analysis".to_string(),
            description: "Return directDependents, totalDependents, transitive blast radius by depth, risk level, relatedTests, and warnings for a graph node using dependency, structural, or type-data-flow profile.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "nodeQuery": { "type": "string", "description": "Target symbol name, qualified name, or identifier." },
                    "target": { "type": "string", "description": "Alias for nodeQuery." },
                    "depth": { "type": "integer", "minimum": 1, "maximum": 32, "default": 3, "description": "Impact traversal depth (e.g. 1, 2, 3, 5)." },
                    "direction": { "type": "string", "enum": ["upstream", "downstream", "both"], "default": "upstream" },
                    "profile": { "type": "string", "enum": ["dependency", "structural", "type-data-flow", "call_graph"], "default": "dependency", "description": "Impact traversal profile." },
                    "includeTests": { "type": "boolean", "default": true }
                },
                "required": []
            }),
        },
        McpToolDefinition {
            name: "trace_endpoint".to_string(),
            description: "Trace an HTTP endpoint from its Route node to the handler method, downstream STEP_IN_FLOW/CALLS execution flow, related data types, and PDG taint findings.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "httpMethod": { "type": "string", "description": "Optional HTTP method filter (GET, POST, PUT, DELETE, etc.)." },
                    "routePath": { "type": "string", "description": "Route path or substring (e.g. '/api/orders' or 'POST /api/orders')." },
                    "maxDepth": { "type": "integer", "minimum": 1, "maximum": 10, "default": 6, "description": "Maximum trace depth from handler." }
                },
                "required": ["routePath"]
            }),
        },
        McpToolDefinition {
            name: "find_related_tests".to_string(),
            description: "Find tests related to a target symbol or file via direct graph references (HIGH confidence) and polyglot naming conventions (MEDIUM confidence), plus OS-aware suggested test commands and gaps.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "nodeId": { "type": "string" },
                    "className": { "type": "string" },
                    "methodId": { "type": "string" },
                    "relativePath": { "type": "string" },
                    "query": { "type": "string", "description": "Free-form target symbol or file query." },
                    "maxResults": { "type": "integer", "minimum": 1, "maximum": 100, "default": 30 }
                },
                "required": []
            }),
        },
        McpToolDefinition {
            name: "suggest_test_plan".to_string(),
            description: "Suggest a layered test plan (unit, mcp-live/api, frontend-unit, pdg-taint-verification) with exact commands and rationale grounded in the described change and touched files.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "changeDescription": { "type": "string", "description": "Description of the intended change." },
                    "targetNodes": { "type": "array", "items": { "type": "string" } },
                    "files": { "type": "array", "items": { "type": "string" } },
                    "riskTolerance": { "type": "string", "enum": ["low", "medium", "high"], "default": "medium" }
                },
                "required": ["changeDescription"]
            }),
        },
        McpToolDefinition {
            name: "plan_code_change".to_string(),
            description: "Senior-style pre-edit reconnaissance: identifies candidate files & symbols via hybrid search, computes blast radius, proposes an edit sequence, and generates a layered test plan without modifying code.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "changeRequest": { "type": "string", "description": "The change request in plain language." },
                    "entrypoints": { "type": "array", "items": { "type": "string" } },
                    "targetNodes": { "type": "array", "items": { "type": "string" } },
                    "maxFiles": { "type": "integer", "minimum": 1, "maximum": 40, "default": 15 },
                    "includeSourceSnippets": { "type": "boolean", "default": false }
                },
                "required": ["changeRequest"]
            }),
        },
        McpToolDefinition {
            name: "verify_change".to_string(),
            description: "Pre-completion verification for edited files: returns changed symbols, affected HTTP routes, related tests, blast radius impact, and uncovered-change risk warnings.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "changedFiles": { "type": "array", "items": { "type": "string" }, "description": "Project-relative paths of edited files." }
                },
                "required": ["changedFiles"]
            }),
        },
        McpToolDefinition {
            name: "explain_failure_path".to_string(),
            description: "Map a polyglot stack trace, failing test name, or failing file to in-project symbols, root-cause candidates, downstream production targets, matching execution flows, and optional bounded source snippets.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "stackTrace": { "type": "string", "description": "Stack trace text (Java, Rust, Python, JS/TS, Go, C#, Ruby, PHP)." },
                    "testName": { "type": "string", "description": "Failing test name (simple or qualified)." },
                    "errorMessage": { "type": "string", "description": "Error/exception message text." },
                    "failingFile": { "type": "string", "description": "Project-relative failing file path." },
                    "includeSource": { "type": "boolean", "default": false },
                    "maxFrames": { "type": "integer", "minimum": 1, "maximum": 100, "default": 20 }
                },
                "required": []
            }),
        },
        McpToolDefinition {
            name: "explain_compile_error".to_string(),
            description: "Parse compiler diagnostics (rustc/Cargo, tsc/vue-tsc, javac/Maven, go, gcc/clang, Python) back to project symbols, caller blast-radius counts, and concrete fix hints.".to_string(),
            annotations: ToolAnnotations::read_only(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "projectId": { "type": "string", "description": "Project/repository identifier to inspect." },
                    "repo_id": { "type": "string", "description": "Alias for projectId." },
                    "compilerOutput": { "type": "string", "description": "Raw compiler/build output containing error diagnostics." },
                    "maxErrors": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 }
                },
                "required": ["compilerOutput"]
            }),
        },
    ]
}

fn str_arg<'a>(args: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = args.get(*k).and_then(|v| v.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn usize_arg(args: &Value, keys: &[&str], default: usize) -> usize {
    for k in keys {
        if let Some(n) = args.get(*k).and_then(|v| v.as_u64()) {
            if n > 0 {
                return n as usize;
            }
        }
    }
    default
}

fn u32_arg_allow_zero(args: &Value, keys: &[&str], default: u32) -> u32 {
    for k in keys {
        if let Some(n) = args.get(*k).and_then(|v| v.as_u64()) {
            return n.min(u32::MAX as u64) as u32;
        }
    }
    default
}

fn bool_arg(args: &Value, keys: &[&str], default: bool) -> bool {
    for k in keys {
        if let Some(b) = args.get(*k).and_then(|v| v.as_bool()) {
            return b;
        }
    }
    default
}

pub fn summarize_tasks(tasks: &[AgentTask]) -> Value {
    let mut pending = 0usize;
    let mut in_progress = 0usize;
    let mut blocked_on_merge = 0usize;
    let mut completed = 0usize;
    let mut superseded = 0usize;
    let mut blocked_escalated = 0usize;
    let mut blocked_upstream_escalation = 0usize;

    for t in tasks {
        match t.status {
            TaskStatus::Pending => pending += 1,
            TaskStatus::InProgress => in_progress += 1,
            TaskStatus::BlockedOnMerge => blocked_on_merge += 1,
            TaskStatus::Completed => completed += 1,
            TaskStatus::Superseded => superseded += 1,
            TaskStatus::BlockedEscalated => blocked_escalated += 1,
            TaskStatus::BlockedUpstreamEscalation => blocked_upstream_escalation += 1,
        }
    }

    json!({
        "total": tasks.len(),
        "pending": pending,
        "in_progress": in_progress,
        "blocked_on_merge": blocked_on_merge,
        "completed": completed,
        "superseded": superseded,
        "blocked_escalated": blocked_escalated,
        "blocked_upstream_escalation": blocked_upstream_escalation,
    })
}

fn parse_active_status(raw: &str) -> Result<TaskStatus> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "PENDING" => Ok(TaskStatus::Pending),
        "IN_PROGRESS" | "INPROGRESS" | "RUNNING" => Ok(TaskStatus::InProgress),
        "BLOCKED_ON_MERGE" | "BLOCKEDONMERGE" | "MERGE_GATE" => Ok(TaskStatus::BlockedOnMerge),
        other => bail!(
            "unsupported active task status '{}' (expected PENDING, IN_PROGRESS, or BLOCKED_ON_MERGE)",
            other
        ),
    }
}

/// Shared Task DAG action executor used by both MCP (`vibegraph_task_dag`) and REST (`POST /api/v1/tasks`).
pub fn execute_task_dag_action(dag: &TaskDagManager, args: &Value) -> Result<Value> {
    let raw_action = str_arg(args, &["action", "op", "operation"]).unwrap_or_else(|| {
        if str_arg(args, &["upstream_task_id", "upstreamTaskId", "upstream_id", "upstream"]).is_some()
            && str_arg(args, &["downstream_task_id", "downstreamTaskId", "downstream_id", "downstream"]).is_some()
        {
            "link"
        } else if str_arg(args, &["task_id", "taskId", "id"]).is_some() {
            "register"
        } else {
            "status"
        }
    });
    let action = raw_action.trim().to_ascii_lowercase();

    match action.as_str() {
        "register" => {
            let task_id = str_arg(args, &["task_id", "taskId", "id"])
                .ok_or_else(|| anyhow!("missing required parameter 'task_id' for action 'register'"))?;
            let title = str_arg(args, &["title", "name"]);
            let owner_agent = str_arg(args, &["owner_agent", "ownerAgent", "agent", "owner"]);
            let max_retries = u32_arg_allow_zero(args, &["max_retries", "maxRetries"], 2);
            let mut task = dag.register_task(task_id, title, owner_agent, max_retries)?;
            if let Some(status_raw) = str_arg(args, &["status"]) {
                let target_status = parse_active_status(status_raw)?;
                if target_status != task.status {
                    task = dag.set_active_status(&task.id, target_status)?;
                }
            }
            let (tasks, events) = dag.snapshot();
            Ok(json!({
                "action": "register",
                "task": task,
                "total": tasks.len(),
                "summary": summarize_tasks(&tasks),
                "tasks": tasks,
                "events": events,
            }))
        }
        "link" => {
            let up = str_arg(
                args,
                &["upstream_task_id", "upstreamTaskId", "upstream_id", "upstream"],
            )
            .ok_or_else(|| anyhow!("missing required parameter 'upstream_task_id' for action 'link'"))?;
            let down = str_arg(
                args,
                &["downstream_task_id", "downstreamTaskId", "downstream_id", "downstream"],
            )
            .ok_or_else(|| anyhow!("missing required parameter 'downstream_task_id' for action 'link'"))?;
            dag.link_dependency(up, down)?;
            let (tasks, events) = dag.snapshot();
            Ok(json!({
                "action": "link",
                "upstream_task_id": up,
                "downstream_task_id": down,
                "total": tasks.len(),
                "summary": summarize_tasks(&tasks),
                "tasks": tasks,
                "events": events,
            }))
        }
        "complete" => {
            let task_id = str_arg(args, &["task_id", "taskId", "id"])
                .ok_or_else(|| anyhow!("missing required parameter 'task_id' for action 'complete'"))?;
            let task = dag.handle_task_success(task_id)?;
            let (tasks, events) = dag.snapshot();
            Ok(json!({
                "action": "complete",
                "task": task,
                "total": tasks.len(),
                "summary": summarize_tasks(&tasks),
                "tasks": tasks,
                "events": events,
            }))
        }
        "fail" => {
            let task_id = str_arg(args, &["task_id", "taskId", "id"])
                .ok_or_else(|| anyhow!("missing required parameter 'task_id' for action 'fail'"))?;
            let reason = str_arg(args, &["reason", "failure_reason", "failureReason", "error"]);
            let task = dag.handle_task_failure(task_id, reason)?;
            let (tasks, events) = dag.snapshot();
            Ok(json!({
                "action": "fail",
                "task": task,
                "total": tasks.len(),
                "summary": summarize_tasks(&tasks),
                "tasks": tasks,
                "events": events,
            }))
        }
        "rescue" => {
            let task_id = str_arg(args, &["task_id", "taskId", "id"])
                .ok_or_else(|| anyhow!("missing required parameter 'task_id' for action 'rescue'"))?;
            let task = dag.handle_task_rescue(task_id)?;
            let (tasks, events) = dag.snapshot();
            Ok(json!({
                "action": "rescue",
                "task": task,
                "total": tasks.len(),
                "summary": summarize_tasks(&tasks),
                "tasks": tasks,
                "events": events,
            }))
        }
        "merge_success" | "merge-success" => {
            let task_id = str_arg(args, &["task_id", "taskId", "id"])
                .ok_or_else(|| anyhow!("missing required parameter 'task_id' for action 'merge_success'"))?;
            let task = dag.handle_merge_success(task_id)?;
            let (tasks, events) = dag.snapshot();
            Ok(json!({
                "action": "merge_success",
                "task": task,
                "total": tasks.len(),
                "summary": summarize_tasks(&tasks),
                "tasks": tasks,
                "events": events,
            }))
        }
        "set_status" | "start" | "block_on_merge" => {
            let task_id = str_arg(args, &["task_id", "taskId", "id"])
                .ok_or_else(|| anyhow!("missing required parameter 'task_id' for action '{}'", action))?;
            let status = match action.as_str() {
                "start" => TaskStatus::InProgress,
                "block_on_merge" => TaskStatus::BlockedOnMerge,
                _ => {
                    let s = str_arg(args, &["status"])
                        .ok_or_else(|| anyhow!("missing required parameter 'status' for action 'set_status'"))?;
                    parse_active_status(s)?
                }
            };
            let task = dag.set_active_status(task_id, status)?;
            let (tasks, events) = dag.snapshot();
            Ok(json!({
                "action": action,
                "task": task,
                "total": tasks.len(),
                "summary": summarize_tasks(&tasks),
                "tasks": tasks,
                "events": events,
            }))
        }
        "status" => {
            let task = if let Some(tid) = str_arg(args, &["task_id", "taskId", "id"]) {
                Some(
                    dag.get_task(tid)
                        .ok_or_else(|| anyhow!("task not found: {}", tid))?,
                )
            } else {
                None
            };
            let (tasks, events) = dag.snapshot();
            Ok(json!({
                "action": "status",
                "task": task,
                "total": tasks.len(),
                "summary": summarize_tasks(&tasks),
                "tasks": tasks,
                "events": events,
            }))
        }
        other => bail!(
            "unknown task_dag action '{}' (expected register, link, complete, fail, rescue, merge_success, status, or set_status)",
            other
        ),
    }
}

/// Executes all 11 next-gen `vibegraph_*` MCP tools AND all 18 first-class legacy VibeGraph v1 tools
/// routed to `crate::legacy_suite::*` and `engine.task_dag`.
pub fn execute_tool(engine: &VibeGraphEngine, name: &str, args: &Value) -> Result<Value> {
    let repo_id = str_arg(args, &["repo_id", "repo", "projectId", "project_id"]);

    match name {
        // ── Next-Gen Tools (11) ───────────────────────────────────────────────
        "vibegraph_impact" | "impact" => {
            let target = str_arg(args, &["target", "symbol", "name", "nodeQuery", "target_uid"])
                .ok_or_else(|| anyhow!("missing required parameter 'target' (or 'symbol')"))?;
            let max_depth = usize_arg(args, &["max_depth", "maxDepth", "depth"], 3);
            if str_arg(args, &["mode"]).is_some_and(|m| m.eq_ignore_ascii_case("pdg")) {
                let line = args
                    .get("line")
                    .and_then(|v| v.as_u64())
                    .filter(|&n| n > 0)
                    .map(|n| n as u32);
                let report = engine.pdg_impact(repo_id, target, line, max_depth)?;
                return Ok(serde_json::to_value(report)?);
            }
            let direction = str_arg(args, &["direction"])
                .map(ImpactDirection::from_str_loose)
                .unwrap_or(ImpactDirection::Upstream);
            let min_confidence = args
                .get("min_confidence")
                .or_else(|| args.get("minConfidence"))
                .and_then(|v| v.as_f64())
                .map(|f| f as f32)
                .unwrap_or(0.0);
            let profile = str_arg(args, &["profile"])
                .map(ImpactProfile::from_str_loose)
                .unwrap_or(ImpactProfile::CallGraph);
            let file_path = str_arg(args, &["file_path", "filePath", "file"]);
            let include_tests = bool_arg(args, &["include_tests", "includeTests"], true);

            let report = engine.impact_with_file(
                repo_id,
                target,
                file_path,
                direction,
                max_depth,
                min_confidence,
                profile,
                include_tests,
            )?;
            Ok(serde_json::to_value(report)?)
        }

        "vibegraph_query" | "query" => {
            let query = str_arg(args, &["query", "search_query", "pattern"])
                .ok_or_else(|| anyhow!("missing required parameter 'query'"))?;
            let limit = usize_arg(args, &["limit", "maxResults"], 15);
            let mode = str_arg(args, &["mode"])
                .map(SearchMode::from_str_loose)
                .unwrap_or(SearchMode::Hybrid);
            let include_source = bool_arg(args, &["include_source", "include_content"], false);
            let include_flows = bool_arg(args, &["include_flows"], true);

            let res = engine.query(repo_id, query, limit, mode, include_source, include_flows)?;
            Ok(serde_json::to_value(res)?)
        }

        "vibegraph_context" | "context" => {
            let symbol = str_arg(args, &["symbol", "name", "uid", "target"])
                .ok_or_else(|| anyhow!("missing required parameter 'symbol'"))?;
            let file_path = str_arg(args, &["file_path", "file", "filePath"]);
            let include_callers = bool_arg(args, &["include_callers"], true);
            let include_callees = bool_arg(args, &["include_callees"], true);
            let include_source = bool_arg(args, &["include_source", "include_content"], true);

            let ctx = engine.context(
                repo_id,
                symbol,
                file_path,
                include_callers,
                include_callees,
                include_source,
            )?;
            Ok(serde_json::to_value(ctx)?)
        }

        "vibegraph_detect_changes" | "detect_changes" => {
            let repo_path = str_arg(args, &["repo_path", "worktree"]);
            let scope = str_arg(args, &["scope"]);
            let base_ref = str_arg(args, &["base_ref", "baseRef"]);
            let head_ref = str_arg(args, &["head_ref", "headRef"]);
            let diff_text = str_arg(args, &["diff_text", "diff"]);
            let max_depth = usize_arg(args, &["max_depth", "depth"], 3);

            let explicit_files: Option<Vec<String>> = args
                .get("changed_files")
                .or_else(|| args.get("changedFiles"))
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                });

            let report = engine.detect_changes(
                repo_id,
                repo_path,
                scope,
                base_ref,
                head_ref,
                diff_text,
                explicit_files.as_deref(),
                max_depth,
            )?;
            Ok(serde_json::to_value(report)?)
        }

        "vibegraph_rename_plan" | "rename" | "rename_plan" => {
            let symbol = str_arg(args, &["symbol", "symbol_name", "symbol_uid", "target"])
                .ok_or_else(|| anyhow!("missing required parameter 'symbol'"))?;
            let new_name = str_arg(args, &["new_name", "newName"])
                .ok_or_else(|| anyhow!("missing required parameter 'new_name'"))?;
            let file_path = str_arg(args, &["file_path", "filePath"]);

            let plan = engine.rename_plan(repo_id, symbol, new_name, file_path)?;
            Ok(serde_json::to_value(plan)?)
        }

        "vibegraph_explain_failure_path" => {
            let stacktrace = str_arg(
                args,
                &[
                    "stacktrace",
                    "stack_trace",
                    "stackTrace",
                    "compilerOutput",
                    "failingFile",
                    "testName",
                ],
            )
            .ok_or_else(|| anyhow!("missing required parameter 'stacktrace'"))?;
            let error_message = str_arg(args, &["error_message", "errorMessage"]);

            let report = engine.explain_failure_path(repo_id, stacktrace, error_message)?;
            Ok(serde_json::to_value(report)?)
        }

        "vibegraph_list_repos" | "list_repos" => {
            let repos = engine.list_repos();
            Ok(json!({
                "repos": repos,
                "total": repos.len(),
            }))
        }

        "vibegraph_analyze" => {
            let path_str = str_arg(args, &["path", "repo_path"])
                .ok_or_else(|| anyhow!("missing required parameter 'path'"))?;
            let incremental = bool_arg(args, &["incremental"], true);
            let pdg_override = args.get("pdg").and_then(|v| v.as_bool());
            let summary = engine.analyze_with_options(
                repo_id,
                Path::new(path_str),
                incremental,
                pdg_override,
            )?;
            Ok(serde_json::to_value(summary)?)
        }

        "vibegraph_pdg_query" | "pdg_query" => {
            let target = str_arg(args, &["target", "symbol", "function", "file_path"])
                .ok_or_else(|| anyhow!("missing required parameter 'target'"))?;
            let mode = match str_arg(args, &["mode"])
                .map(|s| s.to_ascii_lowercase())
                .as_deref()
            {
                Some("all") => PdgQueryMode::All,
                Some("flows" | "dataflow" | "reaching_defs") => PdgQueryMode::Flows,
                Some("cfg" | "blocks") => PdgQueryMode::Cfg,
                _ => PdgQueryMode::Controls,
            };
            let limit = usize_arg(args, &["limit"], 100);
            let report = engine.pdg_query(repo_id, target, mode, limit)?;
            Ok(serde_json::to_value(report)?)
        }

        "vibegraph_taint_explain" | "taint_explain" | "explain_taint" => {
            let target = str_arg(args, &["target", "symbol", "function", "file_path"]);
            let sink_kind = str_arg(args, &["sink_kind", "sinkKind"]).and_then(parse_sink_kind);
            let limit = usize_arg(args, &["limit"], 50);
            let report = engine.explain_taint(repo_id, target, sink_kind, limit)?;
            Ok(serde_json::to_value(report)?)
        }

        "vibegraph_task_dag" | "task_dag" => execute_task_dag_action(&engine.task_dag, args),

        // ── Legacy VibeGraph v1 Senior MCP Suite (18) ─────────────────────────
        "list_projects" => Ok(legacy_suite::tool_list_projects(engine)),
        "get_project_architecture" => {
            legacy_suite::tool_get_project_architecture(engine, repo_id)
        }
        "get_layer_pattern" => {
            let layer = str_arg(args, &["layer", "layerName", "name"])
                .ok_or_else(|| anyhow!("missing required parameter 'layer'"))?;
            legacy_suite::tool_get_layer_pattern(engine, repo_id, layer)
        }
        "get_project_conventions" => {
            legacy_suite::tool_get_project_conventions(engine, repo_id)
        }
        "get_class_context" => legacy_suite::tool_get_class_context(engine, repo_id, args),
        "get_method_source" => legacy_suite::tool_get_method_source(engine, repo_id, args),
        "get_method_cpg_context" => {
            legacy_suite::tool_get_method_cpg_context(engine, repo_id, args)
        }
        "get_source_file" => legacy_suite::tool_get_source_file(engine, repo_id, args),
        "search_source" => legacy_suite::tool_search_source(engine, repo_id, args),
        "find_references" => legacy_suite::tool_find_references(engine, repo_id, args),
        "get_impact_analysis" => legacy_suite::tool_get_impact_analysis(engine, repo_id, args),
        "trace_endpoint" => legacy_suite::tool_trace_endpoint(engine, repo_id, args),
        "find_related_tests" => legacy_suite::tool_find_related_tests(engine, repo_id, args),
        "suggest_test_plan" => legacy_suite::tool_suggest_test_plan(engine, repo_id, args),
        "plan_code_change" => legacy_suite::tool_plan_code_change(engine, repo_id, args),
        "verify_change" => legacy_suite::tool_verify_change(engine, repo_id, args),
        "explain_failure_path" => legacy_suite::tool_explain_failure_path(engine, repo_id, args),
        "explain_compile_error" => legacy_suite::tool_explain_compile_error(engine, repo_id, args),

        other => Err(anyhow!("unknown MCP tool '{}'", other)),
    }
}

pub fn parse_sink_kind(raw: &str) -> Option<SinkKind> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "command-injection" | "command_injection" | "cmd" => Some(SinkKind::CommandInjection),
        "code-injection" | "code_injection" | "eval" => Some(SinkKind::CodeInjection),
        "path-traversal" | "path_traversal" | "path" => Some(SinkKind::PathTraversal),
        "sql-injection" | "sql_injection" | "sqli" => Some(SinkKind::SqlInjection),
        "xss" => Some(SinkKind::Xss),
        _ => None,
    }
}
