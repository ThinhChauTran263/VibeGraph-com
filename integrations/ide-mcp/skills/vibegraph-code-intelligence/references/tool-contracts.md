# VibeGraph MCP Tool & Resource Contracts (`vg-mcp` / `vg-server` v2.0)

Canonical schemas for MCP tools (`vibegraph_impact`, `vibegraph_query`, `vibegraph_context`, `vibegraph_detect_changes`, `vibegraph_rename_plan`, `vibegraph_explain_failure_path`, `vibegraph_pdg_query`, `vibegraph_taint_explain`, `vibegraph_list_repos`, `vibegraph_analyze`) and 4 MCP resources exposed over **stdio** (`vibegraph mcp`) and **Streamable HTTP** (`http://127.0.0.1:8585/mcp`).

---

## 1. MCP Tools

### 1.1 `vibegraph_impact` — Upstream/Downstream Blast-Radius Analysis
- **Arguments**:
  - `target` (`string`, required; alias `symbol` / `name`): Symbol name, qualified name, or deterministic symbol ID.
  - `repo_id` (`string`, optional): Repository ID when multiple repositories are loaded.
  - `file_path` (`string`, optional): File path hint to disambiguate overloaded/common names.
  - `direction` (`"upstream" | "downstream" | "both"`, default `"upstream"`): `"upstream"` finds callers/importers that break; `"downstream"` finds dependencies.
  - `max_depth` (`integer`, default `3`; alias `depth`): BFS hop depth (`1..10`).
  - `min_confidence` (`number`, default `0.0`): Edge confidence floor (`0.0..1.0`).
  - `profile` (`"call_graph" | "dependency" | "structural" | "type_data_flow"`, optional).
  - `include_tests` (`boolean`, default `false`).
- **Key Response Fields (`ImpactReport`)**:
  - `risk_level`: `"LOW" | "MEDIUM" | "HIGH" | "CRITICAL"`
  - `blast_radius_count`: Total impacted symbols across all depths
  - `by_depth`: Map of depth (`1`, `2`, `3`...) to `ImpactedSymbol[]` (`{ node, depth, confidence, via_edge, path }`)
  - `affected_processes`: `ExecutionFlow[]`
  - `affected_clusters`: `FunctionalCluster[]`

### 1.2 `vibegraph_query` — Hybrid BM25 + Execution-Flow Search
- **Arguments**:
  - `query` (`string`, required; alias `search_query`): Keyword or natural-language concept query.
  - `repo_id` (`string`, optional).
  - `limit` (`integer`, default `10`).
  - `include_source` (`boolean`, default `false`; alias `include_content`).
- **Key Response Fields**:
  - `hits`: `SearchHit[]` (`{ node, score, bm25_score, vector_score, snippet }`)
  - `processes`: Matching `ExecutionFlow[]` (`{ id, name, entry_point, terminal_node, steps, is_cross_cluster }`)
  - `clusters`: Matching `FunctionalCluster[]` (`{ id, label, cohesion, symbol_count, dominant_language }`)

### 1.3 `vibegraph_context` — 360-Degree Symbol Context
- **Arguments**:
  - `symbol` (`string`, required; alias `name` / `target`): Symbol name or ID.
  - `repo_id` (`string`, optional).
  - `file_path` (`string`, optional).
  - `include_source` (`boolean`, default `true`).
- **Key Response Fields (`SymbolContext`)**:
  - `symbol`: `SymbolNode` (`id`, `name`, `qualified_name`, `kind`, `language`, `file_path`, `start_line`, `end_line`, `signature`, `doc_comment`, `is_exported`)
  - `callers`, `callees`, `importers`, `type_refs`: `SymbolNode[]`
  - `cluster`: `FunctionalCluster | null`
  - `processes`: `ExecutionFlow[]`
  - `source_snippet`: `string | null`

### 1.4 `vibegraph_detect_changes` — Git Diff -> Symbol & Process Risk Mapping
- **Arguments**:
  - `repo_id` (`string`, optional).
  - `repo_path` (`string`, optional).
  - `base_ref` (`string`, optional, e.g. `"main"` or `"HEAD~1"`).
  - `head_ref` (`string`, optional, e.g. `"HEAD"`).
  - `diff_text` (`string`, optional raw unified diff).
  - `changed_files` (`string[]`, optional explicit file list).
- **Key Response Fields (`ChangeImpactReport`)**:
  - `changed_files`: `string[]`
  - `changed_symbols`: `SymbolNode[]`
  - `impact`: Combined `ImpactReport` (`risk_level`, `by_depth`, `affected_processes`)
  - `affected_tests`: `string[]`

### 1.5 `vibegraph_rename_plan` — Multi-File Graph-Backed Rename Planner
- **Arguments**:
  - `symbol` (`string`, required): Symbol name or ID to rename.
  - `new_name` (`string`, required): Replacement identifier.
  - `repo_id` (`string`, optional).
  - `file_path` (`string`, optional).
- **Key Response Fields (`RenamePlan`)**:
  - `symbol_id`, `old_name`, `new_name`
  - `edits`: `PlannedEdit[]` (`{ file_path, line, column, old_text, new_text, confidence, review_required, reason }`)
  - `review_required_count`: Number of edits requiring manual verification before apply.

### 1.6 `vibegraph_explain_failure_path` — Multi-Language Stacktrace Root-Cause Triager
- **Arguments**:
  - `stacktrace` (`string`, required; alias `stack_trace`): Raw stacktrace text from any supported language runtime.
  - `error_message` (`string`, optional).
  - `repo_id` (`string`, optional).
  - `max_hops` (`integer`, optional, default `3`).
- **Key Response Fields (`FailurePathReport`)**:
  - `frames`: `ResolvedFrame[]` (`{ raw_frame, file_path, line, function_name, resolved_symbol, is_in_project }`)
  - `root_cause_candidates`: Ranked in-project `SymbolNode[]`
  - `execution_flows`: `ExecutionFlow[]` containing the failure chain
  - `summary`: Actionable diagnosis narrative

---

## 2. MCP Resources

| Resource URI | Payload Summary |
|---|---|
| `vibegraph://repo/{name}/context` | Repository summary: file/node/edge counts, language breakdown, memory stats, index timestamp |
| `vibegraph://repo/{name}/clusters` | All detected `FunctionalCluster` modules with cohesion scores and dominant languages |
| `vibegraph://repo/{name}/processes` | All entry-to-sink `ExecutionFlow` call traces (`intra_cluster` & `cross_cluster`) |
