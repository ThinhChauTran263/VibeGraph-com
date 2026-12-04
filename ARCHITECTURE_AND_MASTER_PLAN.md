# VibeGraph v2 (`VibeGraph`): Architecture & Master Plan

> **Document Status:** Canonical Master Architecture, Comparative Dissection & Execution Blueprint  
> **Target Location:** `ARCHITECTURE_AND_MASTER_PLAN.md`  
> **Product North Star:** A **100% Local-First, Ultra-Low-RAM (`< 45 MB` RSS), Single-Binary Multi-Language Code Intelligence Platform** built around a **Rust Core Engine** (`vg-core`, `vg-lang`, `vg-graph`, `vg-snap`, `vg-index`, `vg-mcp`, `vg-server`, `vg-cli`), paired with a **TypeScript Obsidian-Grade Graph Studio & Bridge Wing** (`web/`, `integrations/obsidian-bridge/`, `integrations/n8n/n8n-nodes-vibegraph/`), **Tier-1 Python CPG Support + Contract-First Optional Python Ecosystem Wing** (ML embeddings/reranking, SCIP, multimodal evals over REST/MCP), and **License-Isolated Optional `n8n` + IDE MCP Automation** (`integrations/ide-mcp`).

---

## Table of Contents

1. [Executive Summary & Product Mandates](#1-executive-summary--product-mandates)
2. [Pillar A — Deep Three-Way Dissection: `VibeGraph` vs `graphity` vs `GitNexus`](#2-pillar-a--deep-three-way-dissection-vibegraph-vs-graphity-vs-gitnexus)
   - [2.1 Existing VibeGraph v1 Audit (Capabilities & Verified Bottlenecks)](#21-existing-vibegraph-v1-audit-capabilities--verified-bottlenecks)
   - [2.2 `berezinan/graphity` Dissection (Python + NetworkX + ArcadeDB + Rust `snap-core`)](#22-berezinangraphity-dissection-python--networkx--arcadedb--rust-snap-core)
   - [2.3 `abhigyanpatwari/GitNexus` Dissection (TypeScript + 19-Phase DAG + LadybugDB + MCP)](#23-abhigyanpatwarigitnexus-dissection-typescript--19-phase-dag--ladybugdb--mcp)
   - [2.4 Head-to-Head Architectural & Quantitative Matrix](#24-head-to-head-architectural--quantitative-matrix)
3. [Pillar B — Rigorous Runtime Evaluation: Python vs TypeScript vs Rust](#3-pillar-b--rigorous-runtime-evaluation-python-vs-typescript-vs-rust)
   - [3.1 First-Principles Systems & Memory Evaluation](#31-first-principles-systems--memory-evaluation)
   - [3.2 Empirical Proof from `graphity` and `GitNexus`'s Own Production Escape Hatches](#32-empirical-proof-from-graphity-and-gitnexuss-own-production-escape-hatches)
   - [3.3 Why Rust Core + TypeScript Web/`n8n` Edge Wins Decisively](#33-why-rust-core--typescript-webn8n-edge-wins-decisively)
4. [Pillar C — Multi-Language Tree-sitter `.scm` + Scope/Call Resolution + Local-First Low-RAM Architecture](#4-pillar-c--multi-language-tree-sitter-scm--scopecall-resolution--local-first-low-ram-architecture)
   - [4.1 Four-Layer Language-Agnostic CPG Pipeline & `O(1)`-File AST Memory Discipline](#41-four-layer-language-agnostic-cpg-pipeline--o1-file-ast-memory-discipline)
   - [4.2 Unified Semantic Capture Tags & Pluggable `.scm` Query Packs](#42-unified-semantic-capture-tags--pluggable-scm-query-packs)
   - [4.3 Language Coverage Matrix (13 Built-In Tier-1 Languages + Open Extension Protocol)](#43-language-coverage-matrix-13-built-in-tier-1-languages--open-extension-protocol)
   - [4.4 4-Tier Cross-File Scope, Import, Interface/Trait Dispatch & MRO Resolution](#44-4-tier-cross-file-scope-import-interfacetrait-dispatch--mro-resolution)
   - [4.5 Incremental SHA-256 Indexing, `vg-snap` Zero-Copy CSR Store & Obsidian-Grade Graph View](#45-incremental-sha-256-indexing-vg-snap-zero-copy-csr-store--obsidian-grade-graph-view)
5. [Pillar D — Live-Verified 2026 Library Stack & `n8n` AI Workflow Automation Blueprint](#5-pillar-d--live-verified-2026-library-stack--n8n-ai-workflow-automation-blueprint)
   - [5.1 Pinned 2026 Rust Crate Matrix & Engineering Guardrails](#51-pinned-2026-rust-crate-matrix--engineering-guardrails)
   - [5.2 Canonical Workspace Crate, REST/SSE & MCP Wire Contract](#52-canonical-workspace-crate-restsse--mcp-wire-contract)
   - [5.3 `n8n` (`2.48.x`) Custom Nodes (`n8n-nodes-vibegraph`) & Zero-Docker Local Mode](#53-n8n-248x-custom-nodes-n8n-nodes-vibegraph--zero-docker-local-mode)
   - [5.4 Four Production `n8n` + MCP AI Agent Workflows](#54-four-production-n8n--mcp-ai-agent-workflows)
6. [Pillar E — Unrestricted Phased Execution Roadmap](#6-pillar-e--unrestricted-phased-execution-roadmap)

---

## 1. Executive Summary & Product Mandates

`VibeGraph` v1 validated strong user demand for visual code property graphs, multi-profile blast-radius analysis, execution-flow tracing, and IDE MCP context tools. However, v1 is structurally constrained by a **Java-only parser (`com.github.javaparser` `3.28.0`)**, a **3–6 GB RAM multi-container footprint (`Spring Boot 4.0.6` + `Neo4j 5.26` + `PostgreSQL 16.11`)**, **destructive file-watcher incremental updates**, and **zero event-driven CI/CD or `n8n` automation**.

`VibeGraph` v2 re-architects VibeGraph from first principles around four non-negotiable mandates:
1. **100% Local-First & Ultra-Low RAM (`< 45 MB` RSS):** Zero mandatory external database daemons (no Neo4j, no Postgres, no JVM, no Docker required). A single native `vibegraph` Rust binary (with 44 tree-sitter grammars + 13 domain/SFC extractors compiled in) binds `127.0.0.1:8585` and simultaneously serves REST (`/api/v1/*`), real-time SSE (`/api/v1/events/stream`), Streamable HTTP MCP (`/mcp`), and the compiled Web Studio (`web/dist`, dev mode `127.0.0.1:5177`), backed by `.vibegraph/` snapshots (`vg-index` `.vgsnap.gz` + `vg-snap` zero-copy `memmap2` CSR).
2. **Polyglot Multi-Language CPG (57 Languages Out-of-the-Box + Dynamic `.scm` Query Packs + Optional `--pdg`):** Pluggable S-expression `.scm` query packs + trait-based cross-file scope/import/MRO/interface-dispatch resolution covering all 57 supported languages (`Java`, `TypeScript`, `JavaScript`, `Python`, `Rust`, `Go`, `C`, `C++`, `C#`, `PHP`, `Ruby`, `Kotlin`, `Swift`, plus 31 extended Tree-sitter grammars & 13 hybrid/domain extractors) plus intra/inter-procedural CFG/CDG/Reaching-Def/Taint tracking (`--pdg`).
3. **Obsidian-Grade Graph View UX & Performance:** Single HTML5 Canvas renderer (`0` DOM/SVG nodes), **Auto-Sleep Physics** dropping to **0% idle CPU/GPU**, deep Obsidian `#0d0f14` dark aesthetic with **Hover Spotlight** (dimming non-neighbors to `12%` opacity), **4-Section Floating Graph Settings** (*Filters*, *Groups*, *Display*, *Forces*), and **Global <-> Local Graph Toggle** (`1–5` hop neighborhood + Blast Radius).
4. **Active `n8n` + MCP AI Automation Platform:** Ships `n8n-nodes-vibegraph` (`VibeGraph` action node with `usableAsTool: true` + `VibeGraphTrigger` webhook/SSE trigger), 4 importable `n8n` AI Agent JSON workflows, IDE MCP configs/skills (`integrations/ide-mcp`), and a zero-Docker `npx n8n` SQLite local runner (SUL-separated external process).

```mermaid
flowchart TB
    subgraph Sources["Polyglot Codebases (13+ Languages)"]
        S1["Java / Kotlin / C#"]
        S2["TS / JS / Python / Ruby / PHP"]
        S3["Rust / Go / C / C++ / Swift"]
    end

    subgraph RustCore["VibeGraph Pure-Rust Core (Single Native Binary, <45 MB Local RSS, <10ms Cold Start)"]
        direction TB
        VGLang["vg-lang: ignore + rayon + O(1)-AST-RAM Tree-sitter .scm Packs + SHA-256 FileDigest"]
        VGCore["vg-core: Canonical CPG Models (SymbolNode, RelationEdge, ImpactReport, ExecutionFlow)"]
        VGGraph["vg-graph: petgraph DiGraph + 4-Tier Scope/MRO Resolver + Clusters + Processes"]
        VGSnap["vg-snap: Zero-Copy memmap2 CSR Snapshot (VGSNAP01 + SIMD String Pool)"]
        VGIndex["vg-index: Pure-Rust Okapi BM25F + Vector RRF (K=60) + .vgsnap.gz & .vgsnap CSR SnapshotStore"]
        VGMcp["vg-mcp: Pure-Rust JSON-RPC 2.0 Server (stdio + Streamable HTTP /mcp)"]
        VGServer["vg-server: Axum 0.8 REST (/api/v1/*) + SSE + Webhooks + ServeDir web/dist"]
        VGCli["vg-cli: clap CLI (analyze | serve | mcp | impact | query | watch --low-memory)"]

        VGLang --> VGCore --> VGGraph
        VGGraph --> VGSnap
        VGGraph --> VGIndex
        VGSnap --> VGIndex
        VGGraph --> VGMcp
        VGIndex --> VGMcp
        VGMcp --> VGServer --> VGCli
    end

    subgraph Edge["TypeScript UI & Automation Edge"]
        WebUI["web/: Obsidian-Grade Canvas/WebGL Studio (Auto-Sleep Physics + 4-Panel Controls, Dev :5177)"]
        N8nNodes["n8n-nodes-vibegraph: VibeGraph (usableAsTool) + VibeGraphTrigger (Webhook/SSE)"]
        N8nFlows["4 Turnkey n8n Workflows (Zero-Docker npx n8n SQLite or Docker Compose)"]
        IDEs["IDEs & Agents: Antigravity, Claude Code, Cursor, Windsurf, Codex"]
    end

    Sources --> VGLang
    VGServer <-->|"Embedded Static + REST + SSE"| WebUI
    VGServer <-->|"REST + HMAC Webhooks + SSE"| N8nNodes
    VGMcp <-->|"Streamable HTTP /mcp"| N8nFlows
    VGMcp <-->|"stdio / HTTP"| IDEs
    N8nNodes --> N8nFlows
```

---

## 2. Pillar A — Deep Three-Way Dissection: `VibeGraph` vs `graphity` vs `GitNexus`

Every claim below is verified directly against source files and symbols in `VibeGraph`, `.ref_repos/graphity`, and `.ref_repos/GitNexus`.

### 2.1 Existing VibeGraph v1 Audit (Capabilities & Verified Bottlenecks)

#### Verified Capabilities (`pom.xml`, `src/main/java/com/vibegraph/`, `vibegraph-web/`, `vibegraph-cli/`)
- **Backend & Persistence (`pom.xml:5-248`):** Single-module Maven (`com:VibeGraph:0.0.1-SNAPSHOT`), Spring Boot `4.0.6`, Java `21`, `javaparser-core` + `javaparser-symbol-solver-core` `3.28.0`, `spring-ai-starter-mcp-server-webmvc` + `spring-ai-starter-model-google-genai` `1.1.6`, raw Neo4j Driver against `neo4j:5.26-community` (enforced via ArchUnit `src/test/java/com/vibegraph/architecture/StorageAbstractionTest.java`), and PostgreSQL `16.11` + Flyway (`31` SQL migrations in `src/main/resources/db/migration/`) for SaaS auth/quotas/credits (`auth/`, `abuse/`, `infrastructure/`).
- **16-Label / 30-Edge Java CPG (`src/main/java/com/vibegraph/graph/model/GraphVocabulary.java`):**
  - *Nodes:* `Project`, `Package`, `File`, `Class`, `Interface`, `Enum`, `Record`, `DBModel`, `Method`, `Constructor`, `Field`, `Annotation`, `LocalVariable` (`methodId#name@line`), `Route`, `APIEndpoint`, `External`.
  - *Edges:* Structural (`CONTAINS`, `DEFINES`, `HAS_METHOD`, `HAS_FIELD`, `HAS_INNER`, `HAS_RELATION`), Type/Hierarchy (`EXTENDS`, `IMPLEMENTS`, `OVERRIDES`, `IMPORTS`, `TYPE_OF`, `RETURNS`, `PARAMETER_TYPE`, `THROWS`), Call/Spring (`CALLS`, `INSTANTIATES`, `INJECTS`, `HANDLES_ROUTE`, `ANNOTATED_BY`), Body-level Deep CPG (`READS`, `WRITES`, `CATCHES` in `src/main/java/com/vibegraph/parser/visitor/MethodVisitor.java:91-94,449-566`, enabled by default via `deep-cpg-enabled: true` in `application.yaml:361`), and Post-AST Whole-Project Inference (`AnalyzeServiceImpl.java:137-145`): `EventFlowResolver.inferTriggers` (`TRIGGERS`), `DynamicDispatchResolver.inferDispatch` (`RESOLVES_TO` / `DISPATCH_CANDIDATES`), and `FlowAnalyzer.inferStepInFlow` (`STEP_IN_FLOW` in `src/main/java/com/vibegraph/parser/flow/FlowAnalyzer.java:57-104`).
- **3-Profile Blast Radius & 18 MCP Tools:**
  - `ImpactProfile.java:5-9` defines `DEPENDENCY`, `STRUCTURAL`, and `TYPE_DATA_FLOW` exposed via `GraphController.getImpactAnalysis` (`src/main/java/com/vibegraph/graph/controller/GraphController.java:129-138`) with risk thresholds `LOW` (<5), `MEDIUM` (>=5), `HIGH` (>=15), `CRITICAL` (>=50 direct dependents in `Neo4jGraphRepository.java:649-660`).
  - `McpServerConfig.mcpToolCallbackProvider` (`src/main/java/com/vibegraph/common/config/McpServerConfig.java:50-115`) registers **18 MCP tools** (root `README.md` is stale at 15; `RULES.md` is absent, superseded by `VibeGraph-specs-2month/ai-memory.md`): `list_projects`, `get_project_conventions`, `get_project_architecture`, `get_class_context`, `get_impact_analysis`, `get_layer_pattern`, `trace_endpoint`, `find_references`, `get_source_file`, `search_source`, `get_method_source`, `get_method_cpg_context`, `find_related_tests`, `suggest_test_plan`, `plan_code_change`, `explain_failure_path`, `verify_change`, `explain_compile_error`.
- **Web UI (`vibegraph-web/package.json`):** Vue `3.5.32`, Vite `8.0.16`, TypeScript `~6.0.0`, `sigma` `3.0.3`, `graphology` `0.26.0`, Web Worker `d3-force` + `ngraph.forcelayout`, `GraphPayloadGuard` (`10k` nodes / `30k` edges cap), and SVG UML 2.5 Use Case generator (`umlUseCaseSvg.ts`).

#### Five Verified Architectural Bottlenecks in VibeGraph v1
1. **100% Java/Spring Monoculture:** `ParserServiceImpl.parseFileInternal` (`ParserServiceImpl.java:86`), `FileUtils.scanJavaFiles`, `WatcherProperties` (`[.java]`), `LocalPatchServiceImpl.enforceJavaSource` (`lines 403-409`), and `SourceFileServiceImpl.ALLOWED_EXTENSIONS` (`lines 50-51`) hard-reject all non-Java languages.
2. **3x Redundant File Reads, Dead Cache Config & 3–6 GB Multi-Container Footprint:** Full analysis parses/reads `.java` files across `ProjectSymbolRegistry.fromFiles` (`ParserServiceImpl.java:437`), `detectSourceRoots` (`lines 589-653`), and `parseFilesParallel` (`lines 460-540` with per-core `ThreadLocal<JavaParser>` + `JavaParserTypeSolver` duplicating resolved ASTs and polling via `Thread.sleep(100)` at `line 508`). `vibegraph.parser.use-cache` (`application.yaml:347-348`) is dead config. `Neo4jGraphRepository.upsertAnalysis` (`Neo4jGraphRepository.java:175-216`) buffers the entire graph in JVM heap for one single-transaction Neo4j write (`200k`-node / `600k`-edge hard ceiling).
3. **Destructive File-Watcher Incremental Updates:** On file edit, `FileChangeBroadcaster` (`lines 102-117`) calls `Neo4jGraphRepository.deleteFile` (`DETACH DELETE` on `{filePath}`), **wiping all inbound cross-file edges** (`CallerInA -[:CALLS]-> EditedInB`), then calls `ParserServiceImpl.parseFile` (`line 78`) with a single-file `ProjectSymbolRegistry` that drops outgoing cross-file edges too. `LocalPatchServiceImpl` (`line 53`) explicitly states *"there is no safe per-file incremental parser"* and forces a full project re-analysis on every CLI patch push.
4. **Java Lambda & Interface-Flow Blind Spots:** `MethodVisitor.isNestedExecutableBody` (`MethodVisitor.java:344-360`) returns `true` for `LambdaExpr`, dropping **100% of calls, method references, and instantiations inside Java lambdas**. Meanwhile, `FlowAnalyzer.inferStepInFlow` (`FlowAnalyzer.java:72`) traverses only `CALLS` and ignores `RESOLVES_TO` / `DISPATCH_CANDIDATES` / `TRIGGERS`, cutting off execution flows at Spring `Service` interfaces (`Controller -> ServiceInterface -X-> ServiceImpl`).
5. **Unindexed `O(V + E)` MCP Rebuilds & Zero Automation:** Every MCP call reconstructs `new GraphView(...)` (`src/main/java/com/vibegraph/mcp/source/GraphView.java:47-86`) in `O(V + E)` and `SourceFileServiceImpl.search` linearly reads up to 5,000 files from disk — with zero BM25/vector index, zero functional community clustering, zero multi-file `rename_plan`, and zero webhook/SSE bus for `n8n`.

---

### 2.2 `berezinan/graphity` Dissection (Python + NetworkX + ArcadeDB + Rust `snap-core`)

`berezinan/graphity` (`pyproject.toml:6-143`: `graphifyy==0.9.97`, CLI entrypoints `graphify`, `graphify-mcp`, `graphity`) is an enterprise scale-up fork of `Graphify-Labs/graphify` engineered against massive 5 GB+ corpora (`2.02M` nodes, `4.90M` edges on 1C:Enterprise ERP2).

- **7-Stage Pipeline (`.ref_repos/graphity/ARCHITECTURE.md:8-35`):** `detect.detect` -> `extract.extract` -> `build.build` (`networkx.Graph`) -> `cluster.cluster` -> `analyze.{god_nodes, surprising_connections, find_import_cycles, graph_diff}` -> `report.generate` -> `export.{to_json, to_html, to_obsidian, to_cypher}` + `serve.py` (7 MCP tools).
- **30+ Grammars via Imperative Walkers (`pyproject.toml:28-55,103-134`, `graphify/extractors/engine.py`):** Pins `tree-sitter>=0.25,<0.26` (ABI 15 floor) across 30+ languages, **but** implements extraction via a `10,869`-line imperative Python AST walker (`engine.py`) plus `graphify/extractors/*.py` rather than declarative `.scm` query packs. Cross-file passes register in `graphify/resolver_registry.py:29-88` (`LanguageResolver`, `run_language_resolvers`) using normalized label lookup (`graphify/symbol_resolution.py:59-93`) and confidence tags (`EXTRACTED`, `INFERRED`, `AMBIGUOUS`). Every extractor fix bumps `_AST_CACHE_SCHEMA` (already at `29` in `graphify/cache.py:41`) alongside `_grammar_fingerprint()` (`cache.py:49-80`).
- **Deterministic Leiden Clustering (`graphify/cluster.py:23-145`):** Calls Rust-backed `graspologic_native.leiden()` directly in `_native_leiden` to avoid `graspologic`'s `umap -> pynndescent -> numba` JIT import penalty (**7–19 s** saved per run, `cluster.py:28-34`), and canonicalizes edge pairs before sorting (`lines 132-138`) to defeat CPython `PYTHONHASHSEED` Louvain non-determinism.
- **Pluggable Backends & The Rust `snap-core` Breakthrough (`GRAPHBACKEND_CHANGES.md`, `native/`):**
  - `JsonBackend` (`graphify/query_backend.py`, `serve.py:44-99`) hits a `512 MiB` `graph.json` cap and huge `NetworkX` RAM overhead.
  - `ArcadeDBBackend` (`graphify/arcade_server.py`) achieves **510x less client RAM and ~48x faster queries on 1M nodes** (`GRAPHBACKEND_CHANGES.md:17-19`), incrementalized via `ArcadeDBBackend.sync_graph`, but requires a Java >=21 JVM server.
  - **`native/snap-core` + `native/graphify_snap` (`native/Cargo.toml`, `native/snap-core/src/{header,writer,reader,pool,encode,graph,graph_json}.rs`):** Implements a crash-safe zero-copy `memmap2` (`0.9`) CSR binary format (`GRAPHSNP` 4 KiB header + 4 KiB-aligned `Dict/Nodes/Edges/Adj/Index/Stats/Cold` sections + 32B `SNPCOMIT` FNV-1a64 footer), SIMD `memchr::memmem::Finder` over NUL-framed `Pool`s, varint front-coded `FcPool` (`FC_BLOCK = 16`, >50% ID compression), dual directed/undirected CSR (`o.off`/`i.off`/`t.off`), and Windows-safe `std::fs::rename` atomic publish (`writer.rs:publish`, avoiding `MoveFileExW` `ERROR_ACCESS_DENIED` on live-mmapped files).
  - **Crucial Benchmark Lesson (`spikes/snapshot/README.md` §1.2):** On ERP2 (`2.02M` nodes, `4.90M` edges), `SnapBackend` (`graphify/snap_backend.py:201-250`) answers queries in **13–37 ms** at **42 MB RSS** — yet building `graph.snap` still takes **753 s** because **564 s (75%)** is wasted in Python JSON parsing and `normalize_id`/tokenization vs only **42 s** in Rust `Encoder::finish`, and `SnapBackend` suffers `PORT_HASH` / `PortOutdated` lockstep fragility (`snap_backend.py:205-208`).

---

### 2.3 `abhigyanpatwari/GitNexus` Dissection (TypeScript + 19-Phase DAG + LadybugDB + MCP)

`abhigyanpatwari/GitNexus` (`gitnexus@1.6.12` in `.ref_repos/GitNexus/gitnexus/package.json:2-6`) is a 100% TypeScript / Node.js ESM (`>=22.18`) monorepo (`gitnexus/`, `gitnexus-shared/`, `gitnexus-web/`).

- **19-Phase Topological DAG (`21` with `--pdg`) (`.ref_repos/GitNexus/ARCHITECTURE.md:85-115`, `gitnexus/src/core/ingestion/pipeline.ts`, `pipeline-phases/runner.ts`):**
  Kahn-validated phase runner over a shared `KnowledgeGraph`:
  `scan -> structure -> [springConfig, markdown, cobol] -> parse -> [routes, tools, orm] -> crossFile -> scopeResolution -> [springAutoConfiguration, springAop] -> pruneLocalSymbols -> mro -> springAopInheritance -> di -> communities -> processes`.
- **18-Language `.scm` Queries & Ring-3 `ScopeResolver` (`gitnexus-shared/src/languages.ts:7-27`, `tree-sitter-queries.ts`, `scope-resolution/pipeline/run.ts`):**
  - Maps 18 languages via `satisfies Record<SupportedLanguages, LanguageProvider>` and unified capture tags (`@definition.class`, `@definition.interface`, `@definition.function`, `@definition.method`, `@definition.property`, `@definition.type`, `@call.name`, `@import.source`, `@reference.inherits` in `tree-sitter-queries.ts:21-180`).
  - `runScopeResolution` (`gitnexus/src/core/ingestion/scope-resolution/pipeline/run.ts:1-180`, `2,403` LOC) runs `finalizeScopeModel` -> `ImportVisibility` -> Tarjan-SCC `propagateImportedReturnTypes` -> `emitReceiverBoundCalls` (generic-instantiation-aware interface fan-out capped at `MAX_INTERFACE_DISPATCH_FANOUT = 32` + v2 compound receiver chains `2|<base>|<step>...` in `receiver-chain-codec.ts`) -> `emitFreeCallFallback` -> `emitPropertyDispatchCalls` -> `emitCallableValueFlow` -> `buildMro` (`first-wins`, `c3`, `ruby-mixin`).
  - Publishes epistemic uncertainty (`epistemic: 'exact' | 'lower-bound'` in `unresolved-receivers.ts` and `unresolved-overloads.ts`) rather than inventing ambiguous edges, and supports opt-in `--pdg` (`BasicBlock`, `CFG`, `REACHING_DEF`, Ferrante `CDG`, `TAINT_PATH`).
- **Communities, Processes, LadybugDB & 17 MCP Tools:**
  - `community-processor.ts:103-147` runs seeded Leiden (`LEIDEN_SEED = 0xc0de` on vendored `graphology`, pruning heuristic global-name edges on large graphs via `isLargeGraphEligible`).
  - `process-processor.ts:29-160` (`processProcesses`) scores entry points (`entry-point-scoring.ts`), traces forward `CALLS` (`maxTraceDepth: 10`, `maxBranching: 4`, `maxProcesses: 75`, `minSteps: 3`), and emits explicit `ProcessTruncationStats`.
  - Persists to `@ladybugdb/core@0.22.0` (`gitnexus/src/core/lbug/schema.ts:27-160`, replacing archived `kuzudb/kuzu`) + Snowflake `arctic-embed-xs` 384D ONNX embeddings (`onnxruntime-node`), merged with BM25 via RRF (`K = 60`).
  - Exposes 17+ MCP tools (`gitnexus/src/mcp/tools.ts`, `mcp/local/local-backend.ts`): `impact` (`gitnexus-shared/src/impact-risk.ts:35-52` `scoreImpactRisk`), `query`, `context`, `detect_changes` (`coalesceHunksByPath`), two-phase AST-verified `rename` (`mcp/local/rename/graph-rename.ts` re-running `runScopeResolution` before & after edits with `plan_token`), `trace` (including cross-repo `@group` `CONTRACT_LINK` hops), `route_map`, `shape_check`, `explain`, and `pdg_query`.
  - `gitnexus-web/` (`gitnexus-web/package.json`): React `19.3` + Sigma.js `3.0.3` + LangGraph ReAct agent (`[[path:START-END]]` live citations), falling back to Chat-Only mode (`decideSkipGraph` in `lib/graph-load-decision.ts`) on large graphs.
- **Verified Limitations of GitNexus:**
  1. **Non-Commercial License (`PolyForm-Noncommercial-1.0.0`, `gitnexus/package.json:6`):** Cannot be commercially deployed or embedded in enterprise products.
  2. **Severe Node.js V8 + Native Addon Complexity (`ARCHITECTURE.md:648,685-693`):** Non-GC-reclaimable C++ Tree-sitter buffers leaked main-thread RAM (`#2038`); native `Tree`s cannot cross `worker_threads` `MessageChannel`s (forcing V8 binary disk-pack serialization into `32 MiB` shards); V8 process heap flags override worker ceilings (requiring a 75% RAM admission supervisor in `analysis-resource-budget.ts`); `node-gyp-build` C++ prebuilds are brittle on Windows/Linux upgrades.
  3. **Heavy Local Footprint & Zero `n8n` Ecosystem:** Requires `@ladybugdb/core` + `onnxruntime-node` (~300–800 MB RAM during indexing) and has zero custom `n8n` action/trigger nodes or webhook/SSE governance pipelines.

---

### 2.4 Head-to-Head Architectural & Quantitative Matrix

| Dimension | `VibeGraph` v1 (Existing) | `berezinan/graphity` (`0.9.97`) | `abhigyanpatwari/GitNexus` (`1.6.12`) | `VibeGraph` v2 (Target Architecture) |
| :--- | :--- | :--- | :--- | :--- |
| **Core Runtime** | Java 21 / Spring Boot 4.0.6 | Python >=3.10 + Rust PyO3 `graphify_snap` | Node.js >=22.18 / TypeScript 7 | **Pure-Rust Workspace (`vg-*`)** + **TS Web/`n8n` Edge** |
| **License** | Proprietary / TBD | Apache-2.0 | **PolyForm-Noncommercial-1.0.0** | **100% Permissive (MIT / Apache-2.0 crates)** |
| **Local Idle / Query RAM** | **3,000 – 6,000 MB** (JVM + Neo4j + Postgres) | **450 MB – 11 GB** (`JsonBackend`) / **42 MB** (`SnapBackend` after 753s Python build) | **250 – 850 MB** (Node V8 + `@ladybugdb/core` + ONNX) | **`< 35 – 45 MB` RSS** (Single Rust binary + `vg-snap` mmap CSR, zero daemons) |
| **Cold Start Latency** | `4,000 – 12,000 ms` (Spring + Neo4j) | `400 – 2,500 ms` (Python imports) | `250 – 800 ms` (Node ESM + native dlopen) | **`< 10 ms`** (`vibegraph` native binary + `O(1)` mmap open) |
| **Language Coverage** | **1** (`.java` only) | **30+** (imperative `10.8k`-LOC `engine.py`) | **18** (`.scm` queries + `ScopeResolver`) | **13 Tier-1 built-in** + pluggable `.scm` packs for **any Tree-sitter language** |
| **AST Memory Model** | Multi-pass AST retention across `ThreadLocal<JavaParser>` | Per-file JSON dicts merged into giant Python lists | `20 MB` worker chunks spilled to `32 MiB` V8 disk packs | **Streaming `O(1)`-File AST RAM** (`Tree` + `source` dropped per file immediately) |
| **Cross-File Resolution** | `JavaSymbolSolver` (drops lambdas; halts flows at interfaces) | Suffix-gated `LanguageResolver` + normalized label index | Ring-3 `ScopeResolver` + SCC return types + MRO + epistemic receipts | **4-Tier Rust `ScopeResolver`** (Exact Import -> Typed Receiver/MRO/Interface Fan-out -> Sibling -> Unique Export) |
| **Incremental Watch** | **Broken** (`DETACH DELETE` wipes inbound cross-file edges) | `_AST_CACHE_SCHEMA=29` + `ArcadeDBBackend.sync_graph` | SHA-256 `parse-cache` + `resolution-groups.ts` + row digests | **SHA-256 `FileDigest` + Reverse-Importer Resolution Group Re-link** (`incremental == full`) |
| **Graph UI UX** | Sigma.js v3 (`10k` cap, continuous layout ticks) | Static D3/HTML export (`export.to_html`) | React + Sigma.js (`decideSkipGraph` drops graph on big repos) | **Obsidian-Grade Canvas/WebGL** (Auto-Sleep **0% idle CPU**, Hover Spotlight, 4-Panel Controls, Global/Local Toggle) |
| **Automation & `n8n`** | None | Skill `.md` files + git hooks | Skill `.md` files + GitHub Actions | **`n8n-nodes-vibegraph` (`usableAsTool` + Webhook/SSE Trigger) + 4 AI Workflows + Zero-Docker `npx n8n`** |

---

## 3. Pillar B — Rigorous Runtime Evaluation: Python vs TypeScript vs Rust

### 3.1 First-Principles Systems & Memory Evaluation

| Engineering Axis | Python (`3.10–3.13`) | TypeScript / Node.js (`v22–v25`) | Rust (`1.89–1.97+`) |
| :--- | :--- | :--- | :--- |
| **CPU Parallelism over C `libtree-sitter`** | Bound by GIL or expensive `multiprocessing` IPC pickling of AST dicts. | Requires `node:worker_threads`; native `Tree` handles cannot cross `MessageChannel`s. | **`rayon` shared-memory work-stealing:** thread-local `Parser` + `QueryCursor`, zero IPC serialization. |
| **Per-Node Heap Footprint (100k Symbols)** | `~450–900 MB` (`PyObject` + `dict` hash tables in `NetworkX`). | `~250–550 MB` (V8 hidden classes + pointer tagging + GC headroom). | **`~22–45 MB`** (packed `Vec<SymbolNode>` + 32-bit `NodeIndex` CSR/arena in `petgraph` / `vg-snap`). |
| **Peak AST Memory Bound** | GC-deferred `PyObject` wrappers spike RSS on multi-thousand-file repos. | Off-heap C++ Tree-sitter buffers are invisible to V8 GC (`#2038` OOMs). | **Deterministic RAII (`O(1)` file):** `Tree` and `String` drop at end of each `extract_source` call (`< 8 MB` peak AST RAM). |
| **Native Grammar Packaging** | PyPI wheel gaps + ABI 14 vs 15 runtime crashes (`graphity/pyproject.toml:21-28`). | `node-gyp-build` / N-API prebuild matrix breaks across Node/OS upgrades. | **Static C11 compilation (`cc` crate)** into one self-contained executable — zero runtime toolchain dependencies. |
| **UI & `n8n` Plugin Compatibility** | Cannot author native `n8n` nodes or browser WebGL UIs in Python. | **Native (`10/10`):** `n8n-workflow` requires TypeScript; Vue 3 / Vite / Canvas are native TS. | Not used for DOM styling or `n8n`'s Node host; pairs via clean REST/SSE/MCP (or optional `napi-rs` v3). |

### 3.2 Empirical Proof from `graphity` and `GitNexus`'s Own Production Escape Hatches

Both reference projects independently hit the ceiling of their host runtimes and left unmistakable architectural evidence in their own repositories:
1. **`graphity` proved Python cannot own the hot path:** In `.ref_repos/graphity/spikes/snapshot/README.md` (§1.2) and `GRAPHBACKEND_CHANGES.md:14-19`, Python `NetworkX` blew past `11 GB` JSON / `30 GB` dict footprints on 2M-node graphs, forcing the authors to write `native/snap-core` **in Rust** (`42 MB` query RSS, `13–37 ms` queries) — yet keeping extraction in Python still burned **564 seconds (75% of build time)** just parsing JSON and normalizing IDs before Rust `Encoder::finish` ran in `42 s`!
2. **`GitNexus` proved Node.js V8 fights native C++ AST/Graph engines at scale:** In `.ref_repos/GitNexus/ARCHITECTURE.md:648,685-693`, non-GC-reclaimable Tree-sitter C++ allocations and `MessageChannel` isolation forced GitNexus to build `32 MiB` V8 disk-spill packs, `20 MB` chunk schedulers, and a custom 75% container RAM admission supervisor, while upstream `kuzudb/kuzu`'s archival (Oct 2025) forced a migration to `@ladybugdb/core`.

### 3.3 Why Rust Core + TypeScript Web/`n8n` Edge Wins Decisively

Putting **100% of parsing, `.scm` query execution, cross-file resolution, `petgraph` analytics, `vg-snap` zero-copy persistence, `tantivy` search, `rmcp` MCP serving, and `axum` REST/SSE serving in Rust**, while putting **100% of the Obsidian-grade Studio UI (`web/`) and `n8n` workflow package (`n8n-nodes-vibegraph`) in TypeScript**, achieves the global optimum:
- **Laptop-friendly Local-First UX:** Runs effortlessly on an 8 GB student laptop (`~35 MB` RSS, `0%` idle CPU) with zero Docker containers required.
- **Enterprise-grade Throughput:** Indexes thousands of polyglot files per second across all CPU cores with zero GC pauses and permissive MIT/Apache-2.0 licensing.

---

## 4. Pillar C — Multi-Language Tree-sitter `.scm` + Scope/Call Resolution + Local-First Low-RAM Architecture

### 4.1 Four-Layer Language-Agnostic CPG Pipeline & `O(1)`-File AST Memory Discipline

```mermaid
flowchart LR
    subgraph L1["1. Streaming Discovery (vg-lang)"]
        W["ignore::WalkBuilder\n(.gitignore + .vibegraphignore)"]
        D["SHA-256 FileDigest\nSkip Unchanged Files"]
    end

    subgraph L2["2. O(1)-AST-RAM Extraction (vg-lang)"]
        TL["thread_local! Parser + QueryCursor\n(--threads / --low-memory)"]
        SCM["Compiled .scm Query Pack\n(StreamingIterator over &[u8])"]
        DROP["Drop tree_sitter::Tree + Source\nEmit Compact ExtractedFile"]
    end

    subgraph L3["3. 4-Tier Cross-File Linker (vg-graph)"]
        IDX["FxHashMap Symbol/Owner/Export Tables\n+ Open-Type Merge (impl/extension/partial)"]
        IMP["LanguageSpec Import & MRO Resolver\n+ Interface/Trait Subtype Closure"]
        RES["Confidence-Weighted Call/Ref Linker\n(1.0 Exact | 0.9 Receiver/MRO | 0.75 Pkg | 0.45 Unique)"]
    end

    subgraph L4["4. Analytics & Zero-Copy Store (vg-graph + vg-snap + vg-index)"]
        AN["Blast-Radius Impact + Leiden/Louvain Clusters\n+ Entry-Point ExecutionFlows + Failure/Rename"]
        SNAP["vg-snap (VGSNAP01 memmap2 CSR)\n+ Compact Hybrid BM25/Vector Index"]
    end

    W --> D --> TL --> SCM --> DROP --> IDX --> IMP --> RES --> AN --> SNAP
```

**Strict Low-RAM Invariants (`#17`):**
1. **Per-File Immediate Drop:** Inside `vg-lang`'s `rayon` worker closure, `source: String` and `tree_sitter::Tree` are stack-scoped and dropped **before** `ExtractedFile` (`Vec<SymbolNode>`, `Vec<UnresolvedRef>`, `Vec<RelationEdge>`) is returned. Peak AST memory is `O(threads × max_single_file_size)` (`< 8 MB`), never `O(repo)`.
2. **`--low-memory` Mode:** Caps worker threads (`num_threads = 2`), skips generated/minified files `> 1 MiB`, uses single-threaded `15 MB` arena budget if Tantivy writer is active, and backs cold reads via `vg-snap` `memmap2`.
3. **Viewport Budget Guard:** `GET /api/v1/graph` honors `?max_nodes=` / `?max_edges=` degree-prioritized slicing so the browser never chokes on 500k-node monorepos, and `GET /api/v1/health` reports live RSS / heap / node / snapshot telemetry (`GraphMemoryStats`).

### 4.2 Unified Semantic Capture Tags & Pluggable `.scm` Query Packs

Every built-in or user-supplied `.scm` query pack maps language-specific AST nodes onto one canonical capture vocabulary consumed via `streaming_iterator::StreamingIterator`:

- **Declarations:** `@def.class`, `@def.interface`, `@def.struct`, `@def.enum`, `@def.trait`, `@def.module`, `@def.namespace`, `@def.function`, `@def.method`, `@def.constructor`, `@def.field`, `@def.property`, `@def.constant`, `@def.annotation`, paired with `@name`, `@params`, `@return_type`, `@doc`.
- **Imports, Exports & Heritage:** `@import.source`, `@import.name`, `@import.alias`, `@import.wildcard`, `@export.name`, `@ref.extends`, `@ref.implements`.
- **Calls, Instantiations & Routes:** `@call.name`, `@call.receiver`, `@call.new`, `@route.decorator`, `@route.method`, `@route.path`, `@di.inject`.
- **Lambda-Transparent Enclosing Attribution:** Unlike VibeGraph v1's `MethodVisitor.isNestedExecutableBody` (`MethodVisitor.java:344-360`), `vg-lang` resolves every `@call.*` capture's byte/line span to its innermost named enclosing `Method` / `Function` / `Constructor`, preserving **100% of calls inside Java lambdas, JS/TS arrow callbacks, Python comprehensions/lambdas, Rust closures, and Go func literals**.

### 4.3 Language Coverage Matrix (13 Built-In Tier-1 Languages + Open Extension Protocol)

| # | `LanguageId` | Extensions | Pinned Crate (`ABI 13–15`) | Key Language Semantics Resolved |
| :-: | :--- | :--- | :--- | :--- |
| 1 | `java` | `.java` | `tree-sitter-java = "0.23.5"` | Package FQN, `import pkg.*` wildcard synthesis, classes/interfaces/enums/records/annotations, overloaded methods, lambda call capture, Spring `@*Mapping` routes & `@Autowired`/ctor `INJECTS`. |
| 2 | `typescript` | `.ts`, `.tsx`, `.mts`, `.cts` | `tree-sitter-typescript = "0.23.2"` | Dual `LANGUAGE_TYPESCRIPT` / `LANGUAGE_TSX` grammars, ESM named/barrel `index.ts` imports, interfaces, `type` aliases, `const fn = () =>` callables, NestJS/Express/Hono routes. |
| 3 | `javascript` | `.js`, `.jsx`, `.mjs`, `.cjs` | `tree-sitter-javascript = "0.25.0"` | ESM `import` + CommonJS `require()`, ES2022 `#private` methods, class/prototype/object-literal methods, Express/HTTP routes. |
| 4 | `python` | `.py`, `.pyi` | `tree-sitter-python = "0.25.0"` | PEP-328 relative (`.`/`..`) & package `__init__.py` imports, C3 MRO multiple inheritance, `self.attr` typing, `@property`/decorators, FastAPI/Flask routes. |
| 5 | `rust` | `.rs` | `tree-sitter-rust = "0.24.2"` | `mod` file hierarchy, `crate::`/`super::`/`self::` `use` trees, `struct`/`enum`/`trait`, `impl T` & `impl Trait for T` method ownership, `pub` visibility, `axum`/`actix` routes. |
| 6 | `go` | `.go` | `tree-sitter-go = "0.25.0"` | Same-directory package sibling visibility, module path suffixes, pointer/value receiver methods `func (s *Svc) M()`, uppercase export rule, `net/http`/`gin`/`chi` handlers. |
| 7 | `c` | `.c`, `.h` | `tree-sitter-c = "0.24.2"` | `#include` header-to-TU linking, `struct`/`enum`/`typedef`, prototype-to-definition linking with `static` file-local linkage isolation. |
| 8 | `cpp` | `.cpp`, `.cc`, `.cxx`, `.hpp`, `.hh` | `tree-sitter-cpp = "0.23.4"` | Nested `namespace A::B`, multiple inheritance, out-of-line `Class::method` owner attachment, templates & const overloads. |
| 9 | `csharp` | `.cs` | `tree-sitter-c-sharp = "0.23.5"` | File/block `namespace`, cross-file `partial class` merging, generic arity (`Type<T>`), interfaces/records/properties, ASP.NET `[Http*]` routes. |
| 10 | `php` | `.php` | `tree-sitter-php = "0.25.1"` | PSR-4 `namespace` + `use` aliases, classes/interfaces/traits, `->` & `::` member dispatch, Laravel/Symfony routes. |
| 11 | `ruby` | `.rb` | `tree-sitter-ruby = "0.23.1"` | Nested `module`/`class` constants, `require`/`require_relative`, `include`/`prepend` mixin MRO, `def self.m`, Rails controller actions. |
| 12 | `kotlin` | `.kt`, `.kts` | `tree-sitter-kotlin-ng = "1.1.0"` | Package sibling visibility, `class`/`interface`/`object`/`data class`, top-level & `fun Receiver.ext()` extension functions, Spring/Ktor routes. |
| 13 | `swift` | `.swift` | `tree-sitter-swift = "0.7.4"` | `class`/`struct`/`enum`/`protocol`/`actor`, cross-file `extension Type: Protocol` attachment, `init` & labeled methods. |

*Open Extension Protocol:* Additional languages (`Dart`, `Scala`, `Elixir`, `Zig`, `Lua`, `SQL`, `HCL`, `Solidity`) plug into `LanguageRegistry` by registering a `.scm` file (compiled-in or runtime-loaded from `.vibegraph/queries/<lang>.scm`) + `LanguageSpec` implementation.

### 4.4 4-Tier Cross-File Scope, Import, Interface/Trait Dispatch & MRO Resolution

`vg-graph::CodeGraph` links `ExtractedFile`s into `petgraph::stable_graph::StableDiGraph<SymbolNode, RelationEdge, u32>` in four deterministic passes:
1. **Symbol & Open-Container Registration:** Interns declarations into `FxHashMap` indices (`by_id`, `by_qualified`, `by_owner_member`, `by_short_name`) and attaches out-of-line/extension blocks (`Rust` `impl`, `Go` receivers, `C++` `Cls::m`, `C#` `partial`, `Swift` `extension`) to their canonical type node.
2. **Import Scope & MRO / Subtype Closure:** Resolves `RawImport`s to target files (`File -[:IMPORTS]-> File`), links `EXTENDS`/`IMPLEMENTS`, computes cycle-safe MRO chains (`FirstWins`, `C3`, `Mixin`), and materializes `implementors_of(interface_or_trait)`.
3. **Confidence-Scored Call & Reference Linking:**
   - **Tier 1 (`1.00`):** Same-file lexical callable, `this`/`self`/`super` member via MRO, or explicit named import binding.
   - **Tier 2 (`0.90` / `0.80`):** Typed receiver (`field`, `param`, or local constructor/factory assignment) resolved across MRO; when target owner is an `Interface` or `Trait`, links the interface method (`0.90`) **and** fans out (`0.80`, bounded `<= 16`) to concrete implementing methods — **fixing VibeGraph v1's interface flow cutoff!**
   - **Tier 3 (`0.75`):** Wildcard import (`import pkg.*`) or same-package/namespace sibling export.
   - **Tier 4 (`0.45`):** Unique workspace exported callable fallback (strictly refuses ambiguous `len > 1` matches to prevent false hub nodes).
4. **Modularity Clustering (`FunctionalCluster`) & Execution Flows (`ExecutionFlow`):**
   - Runs deterministic seeded Louvain/Leiden modularity clustering over structural + high-confidence (`>= 0.70`) call/import edges, computing `cohesion_score` and domain `keywords`.
   - Scores entry points (`Route`s, `main`s, exported handlers with zero internal callers) and traces cycle-safe forward `CALLS` + interface dispatch (`max_depth = 12`, `max_branching = 4`) to produce `ExecutionFlow`s (`steps`, `cluster_span`).

### 4.5 Incremental SHA-256 Indexing, `vg-snap` Zero-Copy CSR Store & Obsidian-Grade Graph View

1. **Mathematically Sound Incremental Updates (`apply_incremental`):**
   - `FileDigest` (`SHA-256` + `size_bytes` + `last_modified_ms`) skips unchanged files on disk.
   - Because `ExtractedFile` caches **unlinked** per-file `SymbolNode`s + `RawCallSite`s, editing file `B` re-parses only `B` (`< 2ms`), replaces `B`'s nodes, and re-links only `B ∪ reverse_importers(B) ∪ namespace_siblings(B)` — **preserving 100% of inbound `CallerInA -> EditedInB` edges**.
2. **`vg-snap` Zero-Copy `memmap2` CSR Store (`crates/vg-snap`):**
   - Persists `.vibegraph/graph.vgsnap` with an 8-byte-aligned `VGSNAP01` header, NUL-framed interned string pool scanned via SIMD `memchr::memmem`, compact POD node records, forward `out_csr` + reverse `in_csr` adjacency slices, and an FNV-1a/CRC64 integrity footer, published atomically via Windows-safe `std::fs::rename`. Cold start opens via `memmap2::Mmap` in **`< 5ms`** with near-zero heap allocation.
3. **Obsidian-Grade Graph Studio Architecture (`web/`):**
   - **Single HTML5 Canvas / WebGL Renderer:** Zero per-node DOM/SVG elements; maintains crisp 60 FPS across thousands of nodes.
   - **Auto-Sleep Physics Engine:** Force simulation (`center`, `repel`, `link`, `linkDistance`) decays alpha and **halts `requestAnimationFrame` completely (`0%` CPU/GPU)** once settled or backgrounded, waking instantaneously on pointer drag, zoom, pan, or filter mutation.
   - **Obsidian Aesthetic & Hover Spotlight:** Deep `#0d0f14` obsidian canvas, degree-scaled glowing circles, zoom-LOD label fade (`textFadeThreshold`), and 1-hop **Hover Spotlight** (non-neighbors dim to `12%` alpha; active incident edges & directional arrows illuminate).
   - **4-Section Floating Graph Controls + Global/Local Toggle:** Collapsible Obsidian-style *Filters*, *Groups* (Cluster / Language / Kind / Risk `LOW..CRITICAL`), *Display*, and *Forces* panels, plus 1-click toggle between **Global Repository Graph** and **Local N-Hop Neighborhood / Blast-Radius Simulator**.
   - **Native Obsidian Vault Bridge (`integrations/obsidian-bridge/`):** Exports `.obsidian/graph.json` (pre-configured color groups, physics forces, and dark theme) alongside interconnected `[[Symbol]]`, Cluster, and Execution Flow Markdown notes so developers can inspect the CPG either in `web/` or directly inside the native Obsidian desktop app (documented step-by-step in `docs/USER_GUIDE_VI.md`).

---

## 5. Pillar D — Live-Verified 2026 Library Stack & `n8n` AI Workflow Automation Blueprint

### 5.1 Pinned 2026 Rust Crate Matrix & Engineering Guardrails

Verified compiling cleanly against `rustc 1.97.1` (`x86_64-pc-windows-gnu` + GCC `13.1.0` on Windows, and standard Linux/macOS toolchains):

| Workspace Crate | Pinned 2026 Crates & Implementation | Key Engineering Guardrails Verified |
| :--- | :--- | :--- |
| `vg-core` | `serde = "1"`, `serde_json = "1"` | Canonical shared data model (`snake_case` fields, `UPPERCASE` `RiskLevel`, `#[serde(alias = ...)]` wire resilience, deterministic symbol IDs). |
| `vg-lang` | `tree-sitter = "0.25"`, `streaming-iterator = "0.1"`, 13 `tree-sitter-*` crates (`0.23` / `kotlin-ng 1.1` / `swift 0.7`), `ignore = "0.4"`, `rayon = "1.10"`, `sha2 = "0.10"` | `tree-sitter >= 0.25` required for ABI 15 grammars; `tree-sitter-kotlin-ng = "1.1"` replaces broken legacy `0.3`; `StreamingIterator` zero-alloc cursor loop; immediate `drop(tree)` + `drop(source)`. |
| `vg-graph` | `petgraph = "0.8"`, `rustc-hash = "2"`, `regex = "1.10"`, `sha2 = "0.10"` | `DiGraph<SymbolNode, RelationEdge>` with 4-tier scope/import/dispatch resolver, Louvain clustering, execution flows, blast radius, and stacktrace triage; avoids `kuzudb/kuzu` (archived Oct 2025) and `lancedb` (>150 MB idle RAM). |
| `vg-snap` | `memmap2 = "0.9"`, `memchr = "2.7"`, `rustc-hash = "2"` | `VGSNAP01` CSR binary store (4 KiB header + 8B-aligned POD sections + FNV-1a/CRC64 footer) + SIMD `memmem` search + Windows-safe `std::fs::rename` live-mmap publish. |
| `vg-index` | Pure-Rust code-aware Okapi BM25F (`bm25.rs`) + pluggable `FeatureHashEmbedder` / `HttpEmbeddingProvider` (`vector.rs`) + `flate2` `.vgsnap.gz` `SnapshotStore` | Zero heavy C++/ONNX/multi-arena traps; combines lexical + dense embeddings via Reciprocal Rank Fusion (`RRF_K = 60`) and atomic gzipped snapshot recovery. |
| `vg-mcp` | Pure-Rust JSON-RPC 2.0 `stdio` + Axum Streamable HTTP `/mcp` router (`protocol.rs`, `tools.rs`, `resources.rs`, `transport.rs`) | Exposes 8 canonical `vibegraph_*` tools + 18-tool VibeGraph v1 & GitNexus backward-compatible aliases + `vibegraph://repo/{name}/{context,clusters,processes}` resources with zero runtime bloat. |
| `vg-server` | `axum = "0.8"`, `tokio = "1"`, `tower-http = "0.6"`, `hmac = "0.12"`, `sha2 = "0.10"` | Uses Axum `0.8` `/{id}` path syntax (never `:id`), `tokio::sync::broadcast` SSE `/api/v1/events/stream`, HMAC-SHA256 webhooks, optional `X-API-Key`/`Bearer` auth, and `ServeDir` SPA fallback. |
| `vg-cli` | `clap = "4.5"`, `notify = "6.1"`, `rayon = "1.10"`, `tracing-subscriber = "0.3"` | Subcommands: `analyze <PATH>`, `serve`, `mcp`, `impact <TARGET>`, `query <QUERY>`, `watch [PATH]` with global `--low-memory` and `--threads`. |

#### Compliance & Polyglot / License Boundaries
1. **Attribution & Open-Source Integration:** `VibeGraph` integrates open-source multi-language `.scm` patterns and architectural designs inspired by `graphity` (`Apache-2.0`) and `GitNexus` across `crates/vg-*`, `web/`, `integrations/n8n/n8n-nodes-vibegraph/`, and `integrations/obsidian-bridge/`.
2. **`n8n` SUL License Separation:** External **`n8n`** is licensed under the **Sustainable Use License (SUL)** (source-available, not OSI Apache-2.0/MIT). `n8n` is **strictly decoupled** from `VibeGraph`: it is never compiled into or distributed inside the `vibegraph` binary. Our MIT-licensed `n8n-nodes-vibegraph` custom node package communicates solely over HTTP/REST/SSE/Webhook/MCP (`127.0.0.1:8585`), while users opt in externally via `npx n8n` (`scripts/run-n8n-local.ps1`) or an isolated container (`docker compose --profile n8n up`).
3. **Rust + TypeScript + Python Polyglot Contract:** Rust owns 100% of parsing/graph/CSR/search/serving; TypeScript owns `web/` Studio UI, `obsidian-bridge`, and `n8n-nodes-vibegraph`; Python is supported natively as a Tier-1 CPG target (`tree-sitter-python` + PEP-328 relative imports + FastAPI/Flask routes + Python tracebacks) while any optional Python ML/SCIP/multimodal/eval sidecar connects strictly across REST/MCP (zero Python runtime required locally).
4. **Exact Local Quick-Start Commands:**
   ```powershell
   # Windows one-command local boot (auto-configures Rust GNU/MinGW if needed, builds web/dist & release binary)
   .\scripts\run-local.ps1 -RepoPath .\fixtures\polyglot-showcase -OpenBrowser -Pdg

   # Direct CLI usage (note positional <PATH>, <TARGET>, <QUERY>)
   .\target\release\vibegraph.exe --low-memory --pdg analyze .\fixtures\polyglot-showcase --repo-id showcase
   .\target\release\vibegraph.exe impact charge --repo showcase --direction upstream --depth 3
   .\target\release\vibegraph.exe --low-memory --pdg serve --host 127.0.0.1 --port 8585 --web-dir .\web\dist
   ```

---

### 5.2 Canonical Workspace Crate, REST/SSE & MCP Wire Contract

All 8 Rust crates (`crates/vg-{core,lang,graph,snap,index,mcp,server,cli}`), `web/`, `integrations/n8n/`, `integrations/ide-mcp/`, and `fixtures/polyglot-showcase/` adhere to one unified contract:

1. **REST + SSE + Embedded Web Surface (`vg-server`, default `127.0.0.1:8585`):**
   - `GET /api/v1/health` -> `{ status: "ok", version: "2.0.0", repos, memory_stats }`
   - `POST /api/v1/analyze` -> `{ path | repo_path, repo_id?, incremental? }` -> `{ repo_id, files_indexed, files_skipped, nodes, edges, clusters, processes, language_breakdown, duration_ms }`
   - `GET /api/v1/graph` -> `?repo_id=&max_nodes=&max_edges=` -> `{ repo_id, nodes, edges, clusters, processes, language_breakdown }`
   - `POST|GET /api/v1/impact` -> `{ repo_id?, target | symbol, direction?, max_depth | depth?, min_confidence?, profile? }` -> `ImpactReport` (`risk_level: "LOW"|"MEDIUM"|"HIGH"|"CRITICAL"`, `risk_score`, `blast_radius_count`, `affected_files`, `affected_processes`, `affected_clusters`, `by_depth`, `summary`)
   - `POST|GET /api/v1/query` -> `{ repo_id?, query, limit?, include_source? }` -> `{ repo_id, query, hits, processes, clusters }`
   - `POST|GET /api/v1/context` -> `{ repo_id?, symbol, file_path?, include_source? }` -> `SymbolContext`
   - `POST|GET /api/v1/changes` -> `{ repo_id?, base_ref?, head_ref?, changed_files?, diff_text? }` -> `ChangeImpactReport`
   - `POST /api/v1/explain-failure` *(alias `/api/v1/failure-path`)* -> `{ repo_id?, stacktrace, error_message? }` -> `FailurePathReport`
   - `POST /api/v1/rename-plan` -> `{ repo_id?, symbol, new_name, file_path? }` -> `RenamePlan`
   - `POST /api/v1/webhooks/git` -> GitHub/GitLab Push/PR webhook ingestion -> incremental diff + SSE/webhook dispatch
   - `POST /api/v1/webhooks/subscribe` & `DELETE /api/v1/webhooks/subscribe/{id}` -> outbound HMAC-SHA256 webhook registration for `VibeGraphTrigger`
   - `GET /api/v1/events/stream` -> SSE stream (`blast_radius_alert`, `index_completed`, `architecture_drift` / `architecture_drift_alert`)
   - `POST|GET /mcp` -> Streamable HTTP MCP JSON-RPC 2.0 endpoint
   - `/*` fallback -> `ServeDir("web/dist")` serving the Obsidian-grade Graph Studio directly from the `vibegraph` binary.
2. **MCP Tools & Resources (`vg-mcp` — 100% Superset of Legacy VibeGraph's 18 Tools + GitNexus):**
   - **Tools:** `vibegraph_impact`, `vibegraph_query`, `vibegraph_context`, `vibegraph_detect_changes`, `vibegraph_rename_plan`, `vibegraph_explain_failure_path`, `vibegraph_pdg_query`, `vibegraph_taint_explain` (mapped 1:1 to all 18 legacy tools in `MCP_18_TOOL_PARITY.md`).
   - **Resources:** `vibegraph://repo/{name}/context`, `vibegraph://repo/{name}/clusters`, `vibegraph://repo/{name}/processes`, `vibegraph://repo/{name}/pdg`.

---

### 5.3 `n8n` (`2.48.x`) Custom Nodes (`n8n-nodes-vibegraph`) & Zero-Docker Local Mode

Verified against modern `n8n@2.48.x` (`n8n-workflow@2.16.0`, `@n8n/n8n-nodes-langchain@2.48.x`):
- **`VibeGraph.node.ts` (`INodeType`):** Sets `usableAsTool: true` on `INodeTypeDescription` and implements standard `execute(this: IExecuteFunctions)` across all 6 operations (`Analyze Repository`, `Impact Analysis (Blast Radius)`, `Query Execution Flows`, `Get Symbol Context`, `Detect Git Changes`, `Explain Failure Path`). Setting `usableAsTool: true` (without `supplyData()`, which breaks regular `execute()` nodes in `n8n 2.x`) lets `VibeGraph` work **both** as a deterministic pipeline step and as a `$fromAI(...)`-parameterized tool attached directly to an `n8n` AI Agent!
- **`VibeGraphTrigger.node.ts` (`INodeType`):** Implements `webhookMethods.default.{checkExists, create, delete}` against `/api/v1/webhooks/subscribe`, verifies `X-VibeGraph-Signature` HMAC-SHA256 signatures, and supports SSE event streaming (`/api/v1/events/stream`) filtered on `blast_radius_alert` (`HIGH`/`CRITICAL`), `index_completed`, and `architecture_drift`.
- **`VibeGraphApi.credentials.ts`:** Injects `X-API-Key` and `Authorization: Bearer` headers and validates connectivity via `GET /api/v1/health`.
- **Two Deployment Modes (Local-First Default + Team Docker Optional):**
  1. **Zero-Docker Ultra-Low-RAM Mode (`scripts/run-local.ps1` + `scripts/run-n8n-local.ps1`):** Starts `vibegraph serve --low-memory` (`~35 MB` RSS) + `N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE=true npx n8n` (SQLite `~/.n8n`, `~180 MB` RSS) — zero Docker, zero Postgres, zero Neo4j!
  2. **Team Stack (`integrations/n8n/docker-compose.n8n-stack.yml`):** Optional 1-command Compose wiring `vibegraph-server`, `n8n`, `postgres:16-alpine`, and `qdrant`.

### 5.4 Four Production `n8n` + MCP AI Agent Workflows

1. **`01-github-pr-blast-radius-gate.json`:** GitHub/GitLab PR Webhook -> `VibeGraph` (`Detect Git Changes` + `Impact Analysis`) -> `IF` `risk_level in ["HIGH", "CRITICAL"]` -> `@n8n/n8n-nodes-langchain.agent` + `mcpClientTool` (`vibegraph_context` on impacted hubs) -> Posts annotated blast-radius review comment on PR + blocks merge / alerts Slack on `CRITICAL`.
2. **`02-ai-agent-mcp-codebase-copilot.json`:** Chat / Slack / Discord Trigger -> `n8n` AI Agent + Window Buffer Memory + `mcpClientTool` (`typeVersion: 1.4` connected to `http://127.0.0.1:8585/mcp` exposing all 8 `vibegraph_*` tools) -> Answers cross-language architecture & execution-flow questions with exact `file:line` citations.
3. **`03-sentry-incident-root-cause-triager.json`:** Sentry / CI Failure Webhook -> `VibeGraph` (`Explain Failure Path` `/api/v1/explain-failure`) -> AI Agent correlates resolved stacktrace symbols with `vibegraph_context` & `vibegraph_detect_changes` -> Creates pre-triaged Linear/Jira root-cause ticket.
4. **`04-live-git-sync-and-architecture-digest.json`:** Git Push Webhook (`/api/v1/webhooks/git`) + `VibeGraphTrigger` (`index_completed` / `architecture_drift`) + Cron -> Incremental re-index -> Computes cluster cohesion & coupling drift digest.

---

## 6. Pillar E — Unrestricted Phased Execution Roadmap

```mermaid
flowchart LR
    P1["Phase 1\nvg-core + vg-lang\n(13-Lang .scm + O(1) AST RAM)"] --> P2["Phase 2\nvg-graph + vg-snap\n(4-Tier Linker + Mmap CSR)"]
    P2 --> P3["Phase 3\nvg-index + vg-mcp + vg-server + vg-cli\n(Single Binary + Embedded UI)"]
    P3 --> P4["Phase 4\nObsidian Web Studio + n8n Suite\n+ 13-Lang Benchmark Corpus"]
    P4 --> P5["Phase 5\n--pdg Taint/CDG + Cross-Repo\nContract Bridge + napi-rs v3"]
```

| Phase | Concrete Deliverables | Hard Verification Gate |
| :--- | :--- | :--- |
| **Phase 1: Core Schema & 13-Language `.scm` Engine (`vg-core`, `vg-lang`, `fixtures/`)** | `Cargo.toml` workspace; `vg-core` models (`SymbolNode`, `RelationEdge`, `ImpactReport`, `FunctionalCluster`, `ExecutionFlow`, `GraphMemoryStats`); `vg-lang` 13-language `.scm` packs, `O(1)`-AST-RAM `rayon` indexer, SHA-256 `FileDigest`; `fixtures/polyglot-showcase/` 13-language corpus. | `cargo test -p vg-core -p vg-lang` passes 100%; lambda-enclosed calls, routes, imports, and heritage verified across all 13 languages. |
| **Phase 2: Cross-File Graph & Zero-Copy CSR Store (`vg-graph`, `vg-snap`)** | `CodeGraph` 4-tier scope/import/MRO/interface-dispatch linker, `apply_incremental`, 4-profile `compute_impact` (`LOW..CRITICAL`), Leiden/Louvain `FunctionalCluster`s, `ExecutionFlow`s, `plan_rename`, multi-lang `explain_failure_path`; `vg-snap` `VGSNAP01` `memmap2` CSR snapshot store. | `cargo test -p vg-graph -p vg-snap` passes 100%; `Controller -> Interface -> Impl` flow continuity, `incremental == full` parity, and `< 5ms` mmap open verified. |
| **Phase 3: Hybrid Search, MCP, Axum Server & CLI (`vg-index`, `vg-mcp`, `vg-server`, `vg-cli`)** | Low-RAM hybrid BM25 + vector RRF index (`vg-index`); `stdio` + Streamable HTTP `/mcp` server (`vg-mcp` + `MCP_18_TOOL_PARITY.md`); `axum 0.8` REST `/api/v1/*` + SSE + Git/HMAC webhooks + `ServeDir("web/dist")` (`vg-server`); `vibegraph` CLI (`analyze`, `serve`, `mcp`, `impact`, `watch --low-memory`). | `cargo test --workspace` & release build pass with zero warnings/stubs; live CLI smoke-indexes `VibeGraph`, `.ref_repos/graphity`, and `.ref_repos/GitNexus` under `< 45 MB` RSS. |
| **Phase 4: Obsidian Studio UI, `n8n` Automation & Local Launchers (`web/`, `integrations/`, `scripts/`)** | `web/` (Canvas/WebGL renderer, Auto-Sleep **0% idle CPU** physics, Hover Spotlight, 4-panel Obsidian controls, Global/Local toggle, 57-lang Polyglot Matrix, PDG/Taint Lab); `n8n-nodes-vibegraph` (`usableAsTool` + `VibeGraphTrigger`) + 4 validated JSON workflows; `integrations/ide-mcp/` skills; `scripts/run-local.*` & `benchmark-local.ps1`. | `npm run build` succeeds cleanly in `web/` and `n8n-nodes-vibegraph/`; all 4 `n8n` JSON workflows validate; end-to-end REST/SSE/MCP contract verified. |
| **Phase 5: Deep PDG/Taint, Cross-Repo Microservice Contracts & `napi-rs` v3** | Opt-in `--pdg` (`BasicBlock` CFG, Reaching Definitions, Ferrante CDG, inter-procedural Source-to-Sink Taint), `@group` cross-repo HTTP/gRPC/Kafka `ContractLink` blast radius, SCIP compiler-index overlay, and `@napi-rs/cli` v3 Node/WASM bindings. | Multi-repo contract trace & taint precision validated against golden mutation suites on 1M+ LOC polyglot monorepos. |
