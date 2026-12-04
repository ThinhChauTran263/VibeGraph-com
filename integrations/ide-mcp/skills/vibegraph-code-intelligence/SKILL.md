---
name: vibegraph-code-intelligence
description: "Graph-powered multi-language code intelligence, blast-radius impact gating, execution flow discovery, semantic rename planning, git-diff risk checks, and stacktrace root-cause triage via VibeGraph MCP. Activate whenever exploring architecture, planning edits, refactoring symbols, reviewing diffs/PRs, or debugging runtime/CI failures."
---

# VibeGraph Code Intelligence — Agent Workflow Skill

VibeGraph indexes polyglot codebases across **57 languages** (`java`, `typescript`, `javascript`, `python`, `rust`, `go`, `c`, `cpp`, `csharp`, `php`, `ruby`, `kotlin`, `swift`, `dart`, `zig`, `scala`, `elixir`, `solidity`, `vue`, `jupyter`, `cobol`, etc.) into a unified Code Property Graph (CPG), functional **Clusters**, **Execution Flows (`Processes`)**, and optional Program Dependence & Taint Graphs (`--pdg`).

> **Core Discipline**: Graph first; `grep`/text search second. Never guess blast radius, call chains, or cross-file symbol usages from grep alone when the graph index is available.

---

## 1. Mandatory Engineering Guardrails

1. **Bind the Repository & Verify Index Freshness First**:
   - Read `vibegraph://repo/{name}/context` (or check `/api/v1/health`) to confirm the target `repo_id` is indexed.
   - If the repository is unindexed or behind recent edits, trigger incremental indexing via `vibegraph analyze <path>` (or `vibegraph --pdg analyze <path>`) or `POST http://127.0.0.1:8585/api/v1/analyze` (`{"path": "<repo>", "incremental": true, "pdg": true}`).
2. **Pre-Edit Blast-Radius Gate (`MUST` run before modifying shared code)**:
   - Run `vibegraph_impact({ target: "<symbol>", direction: "upstream", max_depth: 3 })` before changing any function, method, class, interface, trait, or route signature/behavior.
   - Inspect **depth `1` (`d=1`)** callers/importers first — these **WILL BREAK** on incompatible signature or contract changes.
   - Honor `risk_level`:
     - **`CRITICAL` / `HIGH`**: Warn the user explicitly with exact `d=1` callers, `affected_processes`, and `affected_clusters` before editing.
     - **`MEDIUM`**: Verify all `d=1` callers and update call sites/tests in the same change.
     - **`LOW` with `0` upstream callers**: Treat an empty caller set as *unverified for dynamic dispatch* (reflection, DI/events, untyped callbacks, cross-service HTTP) — corroborate with a targeted text search before deleting or renaming an exported symbol.
3. **Semantic Rename Planning (`NEVER` blind find-and-replace)**:
   - Always call `vibegraph_rename_plan({ symbol: "<oldName>", new_name: "<newName>", file_path: "<optional>" })` first.
   - Review `edits[]` and inspect every entry marked `review_required: true` (lower-confidence or polymorphic sites) before applying file edits.
4. **Pre-Commit Diff Impact Check (`MUST` run before committing or opening a PR)**:
   - Run `vibegraph_detect_changes({ repo_id: "<repo>" })` (or pass `base_ref` / `head_ref` for branch comparison).
   - Review `changed_symbols`, `impact.risk_level`, `impact.affected_processes`, and `affected_tests` — run `affected_tests` before declaring work complete.

---

## 2. MCP Tool & Resource Routing Matrix

| Engineering Question / Task | Primary MCP Tool / Resource | Follow-Up Step |
|---|---|---|
| *"What repos/languages/stats are indexed?"* | `READ vibegraph://repo/{name}/context` | `READ .../clusters` or `.../processes` |
| *"How is this codebase organized by domain?"* | `READ vibegraph://repo/{name}/clusters` | `vibegraph_query` on a specific domain |
| *"How does feature X / auth / checkout work?"* | `vibegraph_query({ query: "checkout payment" })` | `vibegraph_context` on top-ranked symbol |
| *"Who calls X, what does X call, where is X?"* | `vibegraph_context({ symbol: "X", include_source: true })` | `vibegraph_impact` before editing `X` |
| *"What breaks if I change or delete X?"* | `vibegraph_impact({ target: "X", direction: "upstream" })` | Inspect `d=1` callers & `affected_processes` |
| *"What did my uncommitted/PR git changes touch?"* | `vibegraph_detect_changes({ base_ref: "HEAD" })` | Run `affected_tests` & inspect `HIGH` risk hits |
| *"Safely rename symbol X to Y across files"* | `vibegraph_rename_plan({ symbol: "X", new_name: "Y" })` | Apply verified edits -> `vibegraph_detect_changes` |
| *"Why did this stacktrace / CI test fail?"* | `vibegraph_explain_failure_path({ stacktrace: "..." })` | `vibegraph_context` on `root_cause_candidates[0]` |

For complete JSON input/output contracts and CLI/REST fallbacks, read [references/tool-contracts.md](references/tool-contracts.md).

---

## 3. Task Playbooks

### Playbook A — Exploring Unfamiliar Architecture
1. Read `vibegraph://repo/{name}/context` and `vibegraph://repo/{name}/clusters` to map functional modules and cohesion scores without burning tokens on directory walks.
2. Call `vibegraph_query({ query: "<concept>", limit: 10, include_source: false })` to retrieve hybrid BM25 + graph-ranked symbols alongside the end-to-end `processes` (`ExecutionFlow`s) they participate in.
3. Call `vibegraph_context({ symbol: "<entryOrCoreSymbol>", include_source: true })` on the 1–3 highest-signal symbols to ground exact signatures, `callers`, `callees`, `importers`, and `source_snippet`.

### Playbook B — Safe Feature Modification & Refactoring
1. **Locate**: `vibegraph_context({ symbol: "<target>", file_path: "<hint>", include_source: true })`.
2. **Gate Blast Radius**: `vibegraph_impact({ target: "<target>", direction: "upstream", max_depth: 3 })`.
   - Record `risk_level`, `blast_radius_count`, `d=1` direct dependents, `affected_processes`, and `affected_clusters`.
3. **Plan Rename (if renaming)**: `vibegraph_rename_plan({ symbol: "<old>", new_name: "<new>", file_path: "<path>" })`; verify every `review_required: true` edit span in source.
4. **Edit & Verify**: Apply changes, run `vibegraph_detect_changes({})` to confirm no unintended execution flows were broken, and execute all reported `affected_tests`.

### Playbook C — Incident & Stacktrace Root-Cause Triage
1. Pass the raw exception/panic trace (Java, TypeScript/Node, Python, Rust, Go, C#/C++, Ruby, PHP, Kotlin, Swift) directly to:
   ```json
   {
     "stacktrace": "<raw stacktrace>",
     "error_message": "<optional error headline>"
   }
   ```
   via `vibegraph_explain_failure_path`.
2. Inspect `frames` (`is_in_project: true` frames mapped to exact `SymbolNode`s), `root_cause_candidates`, and matching `execution_flows`.
3. Call `vibegraph_context({ symbol: "<candidate>", include_source: true })` on top `root_cause_candidates` and `vibegraph_detect_changes` to correlate recent code edits with the failing call chain.

---

## 4. Offline CLI & Local HTTP Fallbacks

When running inside a shell environment without MCP attached:
- **CLI Direct**:
  - `vibegraph analyze .`
  - `vibegraph impact <symbol> --direction upstream --depth 3`
- **Local Zero-Docker Server (`127.0.0.1:8585`)**:
  - Start: `./scripts/run-local.sh` (or `.\scripts\run-local.ps1`)
  - Query REST: `curl -sS -X POST http://127.0.0.1:8585/api/v1/impact -H "Content-Type: application/json" -d '{"target":"<symbol>","direction":"upstream","max_depth":3}'`
