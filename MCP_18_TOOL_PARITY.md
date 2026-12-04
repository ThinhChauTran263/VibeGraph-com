# VibeGraph Next-Gen — 18-Tool Legacy MCP + GitNexus Parity Specification

> **Purpose**: Guarantee **zero capability regression** when migrating from the Java/Spring Boot + Neo4j graduation project (`src/main/java/com/vibegraph/mcp/tool/*.java`, 18 tools) AND absorbing `abhigyanpatwari/GitNexus` (`docs/mcp-reference.md`, 19 tools + 10 resources) into the single-binary, local-first, ultra-low-RAM Rust `vg-mcp` server (`crates/vg-mcp` + `vg-server` `POST|GET /mcp`).

---

## 1. Why Consolidate 18 Verbose Java Tools into 6 High-Density Tools + 3 Instant Resources?

In legacy VibeGraph (`common/config/McpServerConfig.java`), agents faced **3 severe MCP ergonomics & token bottlenecks**:
1. **Tool-Schema Bloat on Every Turn**: Exporting 18 fine-grained tools injected ~4,500 tokens of JSON Schema descriptions into every LLM prompt turn before the agent even called a tool.
2. **Multi-Round-Trip Chatter**: Answering *"What breaks if I edit `OrderService.save` and what does it read/write?"* forced 4–5 sequential HTTP/Neo4j round-trips (`list_projects` -> `get_class_context` -> `get_method_source` -> `get_method_cpg_context` -> `get_impact_analysis`), each re-hydrating `new GraphView(...)` in JVM RAM.
3. **Java-Only Regex Lock-In**: `explain_compile_error` (`MAVEN_ERROR`/`JAVAC_ERROR`), `explain_failure_path` (`at pkg.Class.method(File.java:line)`), and `search_source` (`ALLOWED_EXTENSIONS` blocking `.ts/.py/.rs/.go/...`) failed completely on polyglot codebases.

`vg-mcp` adopts **GitNexus's consolidated, process-grouped, token-budgeted MCP philosophy** while preserving **100% of legacy VibeGraph's CPG, endpoint-trace, test-discovery, and stacktrace-triage intelligence** across all **13 languages** (`Java`, `TypeScript`, `JavaScript`, `Python`, `Rust`, `Go`, `C`, `Cpp`, `CSharp`, `Php`, `Ruby`, `Kotlin`, `Swift`).

---

## 2. Complete 18-Tool Legacy VibeGraph -> `vg-mcp` Parity Matrix

Every single `@Tool` in `src/main/java/com/vibegraph/mcp/tool/*.java` is accounted for below with exact parameter & output field mappings:

| # | Legacy VibeGraph `@Tool` (`mcp/tool/*.java`) | Legacy Inputs | Canonical `vg-mcp` Tool / Resource | Exact Mapping & Next-Gen Upgrade in `vg-mcp` |
|---|---|---|---|---|
| 1 | `list_projects` (`ListProjectsTool.java`) | *(none)* | Resource `vibegraph://repo/{name}/context` + `GET /api/v1/health` (`repos`) (+ optional `vibegraph_list_repos` alias) | Lists all indexed local repositories (`repo_id`, `files_indexed`, `nodes`, `edges`, `language_breakdown`) with zero Neo4j/Postgres dependency; single-repo workspaces auto-default `repo_id` so agents don't waste a discovery turn. |
| 2 | `get_project_conventions` (`ProjectConventionsTool.java`) | *(none)* | Resource `vibegraph://repo/{name}/context` | Embeds repo conventions (`CLAUDE.md`, `AGENTS.md`, `RULES.md`, `ai-memory.md` summary), language breakdown, staleness status, and available MCP tool guidance directly in the instant context resource. |
| 3 | `get_project_architecture` (`ArchitectureTool.java`) | `projectId` | Resource `vibegraph://repo/{name}/clusters` + `vibegraph://repo/{name}/context` | Replaces Spring-only `CONTROLLER/SERVICE/REPOSITORY` counts with **language-agnostic `FunctionalCluster` community detection** (`cohesion_score`, `dominant_files`, `keywords`), `language_breakdown`, and entrypoint counts across all 13 languages. |
| 4 | `get_layer_pattern` (`LayerPatternTool.java`) | `projectId`, `layer` | `vibegraph_query` + `vibegraph://repo/{name}/clusters` | Querying a layer/module or reading its `FunctionalCluster` returns representative `SymbolNode` members, cohesion metrics, cross-cluster dependency patterns, and `ExecutionFlow` participation without Spring stereotype hardcoding. |
| 5 | `get_class_context` (`ClassContextTool.java`) | `projectId`, `classQuery` | **`vibegraph_context`** (`symbol`, `file_path?`, `include_source?`) | Returns 360-degree `SymbolContext`: matched `SymbolNode` (`Class`, `Interface`, `Struct`, `Trait`, `Enum`, `Module`), `callers`, `callees`, `importers`, `type_refs`, owning `FunctionalCluster`, participating `ExecutionFlow`s, and optional source snippet. Ambiguous queries return ranked candidates. |
| 6 | `get_method_source` (`MethodSourceTool.java`) | `projectId`, `methodQuery` | **`vibegraph_context`** (`symbol`, `file_path?`, `include_source: true`) | Resolves `Method`/`Function`/`Constructor` by qualified name, `id`, or `(symbol, file_path)`, returning exact `start_line..end_line` redacted `source_snippet`, `signature`, `callers`, `callees`, and `type_refs` in **one** call instead of two. |
| 7 | `get_method_cpg_context` (`MethodCpgTool.java`) | `projectId`, `methodId?`, `className?`, `methodName?`, `query?`, `includeSource?`, `maxRelations?`, `profile?` | **`vibegraph_context`** + **`vibegraph_impact`** (`profile: "type_data_flow"`) | `SymbolContext` surfaces `signature`, `callers`, `callees`, `type_refs` (`TypeOf`, `Returns`, `ParameterType`, `Reads`, `Writes`, `Throws`, `Catches`), and `processes` (`StepInFlow` / `ExecutionFlow`), while fixing legacy `MethodVisitor`'s Java lambda blind spot! |
| 8 | `get_source_file` (`SourceFileTool.java`) | `projectId`, `filePathOrNodeId`, `startLine?`, `endLine?` | **`vibegraph_context`** (`symbol` or `file_path`, `include_source: true`) | Reads bounded, secret-redacted source slices for **all 13+ languages** (removing `SourceFileServiceImpl.ALLOWED_EXTENSIONS`'s Java-only blocklist while preserving path-confinement & secret redaction). |
| 9 | `search_source` (`SearchSourceTool.java`) | `projectId`, `query`, `fileGlob?`, `nodeType?`, `maxResults?` | **`vibegraph_query`** (`query`, `limit?`, `include_source?`) | Replaces `SourceFileServiceImpl`'s O(N) 5,000-file `Files.readAllLines` disk walk with **sub-10ms BM25/IDF hybrid lexical + optional semantic index (`vg-index`)** grouped by `ExecutionFlow`s (`processes`) and `FunctionalCluster`s! |
| 10 | `find_references` (`FindReferencesTool.java`) | `projectId`, `symbolQuery`, `relationshipTypes?`, `direction?`, `maxResults?` | **`vibegraph_context`** & **`vibegraph_impact`** (`direction: "upstream"\|"downstream"\|"both"`) | `vibegraph_context` categorizes direct incoming/outgoing refs (`callers`, `callees`, `importers`, `type_refs`); `vibegraph_impact` walks N-hop transitive references filtered by `ImpactDirection` and `ImpactProfile`. |
| 11 | `get_impact_analysis` (`ImpactAnalysisTool.java`) | `projectId`, `nodeQuery`, `depth` (`1,2,3,5`), `profile?` (`dependency\|structural\|type-data-flow`) | **`vibegraph_impact`** (`target`, `direction?`, `max_depth?`, `min_confidence?`, `profile?`) | Preserves all 3 legacy profiles (`dependency`, `structural`, `type_data_flow`) + adds `call_graph`, confidence filtering (`min_confidence`), polymorphic interface/trait dispatch traversal, `affected_processes`, `affected_clusters`, `by_depth` (`1` = WILL BREAK, `2` = LIKELY AFFECTED, `3+` = MAY NEED TESTING), and `RiskLevel` (`LOW\|MEDIUM\|HIGH\|CRITICAL`). |
| 12 | `trace_endpoint` (`TraceEndpointTool.java`) | `projectId`, `httpMethod`, `routePath`, `maxDepth?` | Resource `vibegraph://repo/{name}/processes` + **`vibegraph_query`** / **`vibegraph_context`** | `vg-lang` extracts `SymbolKind::Route` + `HandlesRoute` across 13 languages (Spring, Express, FastAPI, Axum, `net/http`, ASP.NET, Laravel, Sinatra, Vapor, etc.), and `vg-graph` precomputes `ExecutionFlow`s (`processes`) that **cross interface/trait boundaries** (fixing legacy `FlowAnalyzer.inferStepInFlow` halting at `Service` interfaces!). |
| 13 | `find_related_tests` (`FindRelatedTestsTool.java`) | `projectId`, `nodeId?`, `className?`, `methodId?`, `relativePath?`, `query?`, `maxResults?` | **`vibegraph_detect_changes`** (`affected_tests`) + **`vibegraph_impact`** | Identifies direct graph-linked test callers (`*_test.rs`, `*.spec.ts`, `*.test.js`, `test_*.py`, `*Test.java`, `*_test.go`, `*Tests.cs`) plus naming-convention matches across all 13 ecosystems. |
| 14 | `suggest_test_plan` (`SuggestTestPlanTool.java`) | `projectId`, `changeDescription`, `targetNodes?`, `files?`, `riskTolerance?` | **`vibegraph_detect_changes`** + **`vibegraph_impact`** | Combines `RiskLevel` (`LOW..CRITICAL`), `affected_tests`, `affected_processes` (API E2E targets), and `affected_files` so agents & CI gates derive deterministic unit + integration + route-level test plans. |
| 15 | `plan_code_change` (`PlanCodeChangeTool.java`) | `projectId`, `changeRequest`, `entrypoints?`, `targetNodes?`, `maxFiles?`, `includeSourceSnippets?` | **`vibegraph_query`** (`include_source: true`) + **`vibegraph_impact`** | `vibegraph_query` ranks candidate symbols, `ExecutionFlow`s, and `FunctionalCluster`s via BM25/hybrid scoring (instead of naive 6-keyword substring scans in `CodeChangePlannerImpl`), paired with `vibegraph_impact` blast-radius verification. |
| 16 | `verify_change` (`VerifyChangeTool.java`) | `projectId`, `changedFiles` | **`vibegraph_detect_changes`** (`repo_id?`, `base_ref?`, `head_ref?`, `changed_files?`, `diff_text?`) | Strict superset of `VerifyChangeTool`: accepts explicit `changed_files`, git refs (`base_ref..head_ref`), OR raw `diff_text` (auto-computing git working-tree diff when omitted), returning `changed_symbols`, full `ImpactReport` (`risk_level`, `affected_processes`/routes), and `affected_tests`. |
| 17 | `explain_failure_path` (`ExplainFailureTool.java`) | `projectId`, `stackTrace?`, `testName?`, `errorMessage?`, `failingFile?`, `includeSource?`, `maxFrames?` | **`vibegraph_explain_failure_path`** (`repo_id?`, `stacktrace`, `error_message?`) | Upgrades Java-only stacktrace regexes to **polyglot stacktrace & compiler-diagnostic parsing** (Java `at pkg.Cls.m(F.java:L)` + `Caused by:` + `lambda$`, JS/TS V8 `(file.ts:L:C)`, Python `File "x.py", line L, in fn`, Rust panic backtraces `at ./src/x.rs:L:C`, Go `file.go:L +0x..`, C#/PHP/Ruby/C++ `file:line`), mapping frames to `ResolvedFrame`s, `root_cause_candidates`, and `execution_flows`! |
| 18 | `explain_compile_error` (`ExplainCompileErrorTool.java`) | `projectId`, `compilerOutput`, `maxErrors?` | **`vibegraph_explain_failure_path`** (`stacktrace` = build/compiler output) + **`vibegraph_context`** | `explain_failure_path`'s `file:line[:col]` frame extractor resolves `javac`/Maven, `rustc`/`cargo check`, `tsc`, `go build`, `gcc`/`clang`, `dotnet build`, and `kotlinc` error locations to their enclosing `SymbolNode` + caller blast radius! |

---

## 3. GitNexus (19 Tools + 10 Resources) -> `vg-mcp` Parity Matrix

| GitNexus Surface (`docs/mcp-reference.md`) | `vg-mcp` Equivalent (`#11`, `#13`) | Parity & Local-First Advantage |
|---|---|---|
| `impact` (`target`, `direction`, `maxDepth`, `minConfidence`, `includeTests`) | **`vibegraph_impact`** | 1:1 parity + VibeGraph's 4 `ImpactProfile`s (`call_graph`, `dependency`, `structural`, `type_data_flow`) + `RiskLevel` (`LOW\|MEDIUM\|HIGH\|CRITICAL`). |
| `query` (`search_query`, `repo`, `limit`, `include_content`) | **`vibegraph_query`** | 1:1 process-grouped + cluster-grouped hybrid BM25/lexical + vector search (`hits`, `processes`, `clusters`) in pure Rust (`<50 MB` RAM, no Node/LadybugDB/Kuzu native addon crashes). |
| `context` (`name`/`uid`, `file_path`, `include_content`) | **`vibegraph_context`** | 1:1 360-degree `SymbolContext` (`callers`, `callees`, `importers`, `type_refs`, `cluster`, `processes`, `source_snippet`). |
| `detect_changes` (`scope`, `base_ref`) | **`vibegraph_detect_changes`** | 1:1 git-diff + explicit `changed_files` + `diff_text` -> `ChangeImpactReport` (`changed_symbols`, `impact`, `affected_tests`). |
| `rename` (`symbol_name`, `new_name`, `dry_run`) | **`vibegraph_rename_plan`** | Safe, graph-backed multi-file `RenamePlan` (`edits: Vec<PlannedEdit>` with `confidence`, `review_required`, `reason`, `review_required_count`). |
| `trace` / `route_map` / `api_impact` | **`vibegraph_impact`** + `vibegraph://repo/{name}/processes` | Route nodes (`SymbolKind::Route` + `HandlesRoute`) + `ExecutionFlow` traces + `vibegraph_impact` on route/handler symbols. |
| `explain` / `pdg_query` | **`vibegraph_explain_failure_path`** + **`vibegraph_impact`** (`type_data_flow`) | Adds **polyglot runtime stacktrace & build-error root-cause triage** (which GitNexus lacks!) alongside `Reads`/`Writes`/`Throws`/`Catches` CPG edges. |
| `read_file` / `grep` / `list_repos` | **`vibegraph_context`** (`include_source: true`), **`vibegraph_query`**, `GET /api/v1/health` | Covered with path-traversal confinement & secret redaction. |
| `gitnexus://repo/{name}/{context,clusters,processes}` | **`vibegraph://repo/{name}/{context,clusters,processes}`** | Exact 1:1 URI resource parity for zero-turn context loading. |

---

## 4. Backward-Compatible Alias Dispatcher Recommendation (`vg-mcp`)

To allow existing IDE configurations (`Cursor`, `Claude Code`, `Windsurf`, `Kiro`, `n8n` `@n8n/n8n-nodes-langchain.mcpClientTool`) written for either **Legacy VibeGraph** or **GitNexus** to work seamlessly without prompt rewrites:

1. **`tools/list` Primary Surface (6 Canonical Tools — Lean Prompt Budget)**:
   - `vibegraph_impact`
   - `vibegraph_query`
   - `vibegraph_context`
   - `vibegraph_detect_changes`
   - `vibegraph_rename_plan`
   - `vibegraph_explain_failure_path`
2. **`tools/call` Permissive Dispatch Aliases (Zero Extra Schema Tokens!)**:
   In `vg-mcp`'s `tools/call` router, match incoming `params.name` with zero-cost alias arms:
   - `"impact" | "get_impact_analysis"` -> `vibegraph_impact` (mapping `nodeQuery` -> `target`, `depth` -> `max_depth`, `projectId` -> `repo_id`)
   - `"query" | "search_source" | "plan_code_change"` -> `vibegraph_query` (mapping `search_query` / `changeRequest` -> `query`)
   - `"context" | "get_class_context" | "get_method_source" | "get_method_cpg_context" | "get_source_file" | "find_references"` -> `vibegraph_context` (mapping `classQuery` / `methodQuery` / `symbolQuery` / `filePathOrNodeId` -> `symbol`)
   - `"detect_changes" | "verify_change" | "find_related_tests" | "suggest_test_plan"` -> `vibegraph_detect_changes` (mapping `changedFiles` -> `changed_files`)
   - `"rename" | "rename_plan"` -> `vibegraph_rename_plan` (mapping `symbol_name` -> `symbol`)
   - `"explain_failure_path" | "explain_compile_error"` -> `vibegraph_explain_failure_path` (mapping `stackTrace` / `compilerOutput` -> `stacktrace`, `errorMessage` -> `error_message`)
   - `"list_projects" | "list_repos"` -> return `vibegraph://repo/{default}/context` + indexed repo list.
