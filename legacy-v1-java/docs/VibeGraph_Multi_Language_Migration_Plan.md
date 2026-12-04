# VibeGraph Multi-Language Migration Plan & Architectural Advisory

**Target Architecture:** **Local-First Rust Core + Contract-First Polyglot Wing** (`Rust` Single-Binary Engine + `TypeScript` Obsidian-Grade Web/`n8n`/IDE Wing + `Python` Multimodal/ML/SCIP/Eval Wing)  
**Primary Deployment & Footprint:** **Local-First on Any Laptop (Zero Cloud Deploy, Zero Mandatory Docker/JVM/Neo4j/Postgres)** · `<150 MB` Steady-State RSS · **Obsidian-Grade 60 FPS WebGL Graph View** *(SaaS/Postgres/Neo4j retained strictly as Optional Legacy/Enterprise Mode)*  
**Target Scale:** 48+ Programming Languages & Formats · 2M+ Node Graphs · 100-Engineer Parallel Delivery · Opt-In `n8n` Automation Plane  
**Status:** Comprehensive Research, Architectural Advisory & Unrestricted Implementation Plan (Zero Source Modifications)

---

## 1. Executive Summary & Provenance

### 1.1 Baseline Repositories & Verified Provenance

All architectural claims, file paths, symbol names, schema definitions, and empirical benchmarks in this report were verified directly against the local workspace and cleanly cloned reference repositories:

| Repository | Local Path | Git Remote / Baseline | Verified Commit / State |
|---|---|---|---|
| **VibeGraph** *(target)* | `d:\Users\User\IdeaProjects\VibeGraph` | Graduation project codebase (`pom.xml`, `vibegraph-web/`, `vibegraph-cli/`, `VibeGraph-specs-2month/`) | Pre-existing workspace; **zero** tracked or existing files modified |
| **`graphity`** *(reference)* | `d:\Users\User\IdeaProjects\VibeGraph\.ref_repos\graphity` | `https://github.com/berezinan/graphity.git` (excluded via `.git/info/exclude:10:.ref_repos/`) | `eb84f7375d78e68aaf622c7e82212c3b509f7e39` (clean working tree) |
| **`GitNexus`** *(reference)* | `d:\Users\User\IdeaProjects\VibeGraph\.ref_repos\GitNexus` | `https://github.com/abhigyanpatwari/GitNexus.git` (excluded via `.git/info/exclude:10:.ref_repos/`) | `85e7d8403f1f7feaf3caca9bb687550487cd7bcf` (clean working tree) |

### 1.2 Core Conclusion

1. **Why VibeGraph is Currently Locked to Java — And Too Heavy for Local Laptops:** VibeGraph already separates its storage boundary (`GraphRepository` -> `Neo4jGraphRepository`, enforced by `StorageAbstractionTest` ArchUnit rules), Vue 3.5 / Sigma.js 3 frontend (`vibegraph-web/`), and Postgres Control Plane (`V1..V32`). However, VibeGraph suffers from two compounding barriers:
   - **5 Java-only choke points:** ingestion/CLI `.java` filters, `JavaParser 3.28.0` + `JavaSymbolSolver` AST parsing, Spring/JPA-hardcoded layer & flow inference, Java-only MCP developer tools (`CompileErrorExplainerImpl`, `FailureExplainerImpl`, `TestIntelligenceAnalyzerImpl`), and `SourceFileServiceImpl.ALLOWED_EXTENSIONS`.
   - **Heavy 4-container server footprint (`~2.5–4.5 GB` baseline RAM) & static Graph UI:** `docker-compose.yml` requires `postgres`, `neo4j` (`2g` `mem_limit` + `1G` heap + `512M` pagecache), `cadvisor`, and a JVM backend (`-XX:MaxRAMPercentage=75.0`), while `CachingGraphRepository` caches up to 32 full snapshots in JVM heap and `d3LayoutWorker.ts` + `ghostLayer.ts` produce a static, 2D-canvas-redrawn graph view lacking Obsidian's live organic physics, hover spotlight, and Local Graph mode.
2. **What `graphity` and `GitNexus` Prove Empirically:**
   - **`graphity`** proves that **40+ languages** are practical via a **hybrid Tree-sitter + bespoke extractor + `LanguageResolver` + SCIP + LLM** pipeline, and that moving graph storage/querying into a **Rust memory-mapped snapshot engine (`native/snap-core` + `memmap2`)** cuts 2M-node `ERP2` memory from ~25 GB (OOM in `JsonBackend`) / 386s timeout (`ArcadeDBBackend`) down to **42–135 MB RSS and 0.42 ms open / 37 ms warm p50**. Simultaneously, `graphity` proves that leaving extraction and traversal partially in Python creates a **`PORT_HASH` split-brain tax** (40 Python functions checksummed to keep Rust aligned) and a **12.3–17.6 GB `json.load`/Python-writer RAM spike**.
   - **`GitNexus`** proves that a **two-layer extraction/resolution split** (`LanguageProvider` -> language-agnostic `ParsedFile` IR -> Tarjan SCC `finalize` -> `ScopeResolver` hooks) achieves compiler-adjacent precision (MRO/C3, Rust `impl T for S`, Go structural interfaces, Java JLS overload narrowing, `--pdg` CFG/taint, and `epistemic: 'exact' | 'lower-bound'`) across **18 languages**, while its `gitnexus-web` Sigma v3 pipeline proves pure WebGL `dimColor()` spotlighting + 24-frame velocity auto-sleep eliminates 2D overlay jank. Simultaneously, `GitNexus` proves that hosting C/C++ native engines (`tree-sitter`, `@ladybugdb/core`) inside **Node.js worker threads via N-API** incurs severe OS/memory fragility (`CallbackInput` native leaks invisible to V8 GC, `SIGABRT` on worker termination, Windows `EPERM` symlink errors, `CreateFileA` non-ASCII crashes, `granuleRatio` up to `16×` buffer amplification, `19.5 GiB` 80%-RAM pool spikes, and `DEFAULT_POOL_SIZE_CAP = 16`).
3. **Recommended Architecture — "Local-First Rust Core + Contract-First Polyglot Wing":**
   - **Primary Deployment Mode — Local-First on Any Personal Machine/Laptop:** VibeGraph runs primarily as a **single statically-linked Rust binary (`vibegraph`)** embedding `axum` + `rmcp` + `rust-embed` static `vibegraph-web` UI assets — **NO mandatory cloud deploy, NO mandatory Docker, NO JVM, NO Neo4j, and NO Postgres**. Targeting **`<150 MB` steady-state RSS** (matching `graphity`'s `graph.snap` `42–135 MB` RSS on 2M-node `ERP2` vs VibeGraph's `~2.5–4.5 GB` 4-container baseline) with bounded Rayon threads, immediate `drop(tree)`, `lasso` string interning, `redb` + `memmap2` CSR snapshots (`graph.vgs`), and `--max-memory 512M` laptop guardrails.
   - **Obsidian-Grade Graph View Upgrade (`vibegraph-web/`):** Upgrades existing Sigma.js v3 with dual-tier WebGL physics (`graphology-layout-forceatlas2/worker` + `noverlap` for `<=15k` nodes; lazy `@cosmos.gl/graph` GPU layout for `>15k`; `GRAPH_SAFE_NODE_LIMIT = 3000` / community meta-graph fallback for weak GPUs), **24-frame Velocity Auto-Sleep** (0% CPU/GPU at rest), pure WebGL `nodeReducer`/`edgeReducer` Hover Spotlight retiring `ghostLayer.ts`, continuous `Text fade threshold` semantic zoom LOD, **Obsidian 4-Group Floating Drawer** (`Filters`, `Groups`, `Display`, `Forces`), and **Global <-> Local Graph (Depth 1–5)** + Blast-Radius + docked `CodeViewerModal.vue` Code Inspector.
   - **Yes to Rust Core + Running All 3 Languages in Parallel (`"cả 3 cùng làm luôn"`, up to 100 engineers) Strictly Across Clean Contract Boundaries:**
     - **Rust Core Wing (44 engineers):** Owns 100% of deterministic Tree-sitter/bespoke parsing (`rayon` bounded pool, immediate `drop(tree)`), `lasso` interning, `ParsedUnit` IR, `ScopeResolver` + CPG/PDG, embedded local storage (`redb` + `memmap2` `graph.vgs` CSR + optional bounded `ladybugdb` + `tantivy` + `fastembed`), `axum` + `rmcp` + `rust-embed` single binary, and thin `PyO3` (`maturin`) batch bindings.
     - **TypeScript Wing (30 engineers):** Owns `vibegraph-web` (Obsidian-grade Vue 3.5 + Sigma.js 3 + ForceAtlas2/Cosmos + skeleton-only `useGraphData`), the **opt-in** `n8n-nodes-vibegraph` custom package (`@n8n/node-cli`, `pnpm`, `n8n-workflow`, 0 MB idle when disabled locally) & 4 automation workflows (`mcpClientTool`), IDE extensions, and thin `npx` CLI wrapper (zero Node N-API addons).
     - **Python Wing (20 engineers):** Owns optional offline/batch multimodal & non-code semantic extraction (`litellm`, `langgraph`, `pydantic-ai`, `pypdf`/`pymupdf`, `faster-whisper`), ML embedding/reranking, SCIP/LSP adapters, and automated 48-language accuracy/parity/fuzzing harnesses (`pytest`, `hypothesis`) calling Rust via coarse-grained `PyO3` batch calls.
     - **Architecture & Contracts Cell (6 engineers):** Freezes Day-1 contracts (`utoipa` OpenAPI 3.1 -> `openapi-typescript` & `pydantic` codegen, `ParsedUnit` JSON Schema/Arrow, 18+ MCP tool schemas, STOMP/Webhook/SSE schemas) and enforces CI boundary gates.
   - **Optional Legacy / Enterprise Mode (Zero-Breakage Strangler-Fig Seam):** Preserves VibeGraph's PostgreSQL Control Plane (`V1..V32`, multi-user JWT/OAuth2/API-key auth, credits, admin ops), optional Neo4j mirror, and exact REST/STOMP/MCP wire contracts for teams opting into centralized multi-user server deployments, while local laptop users run zero-DB single-binary mode out of the box.

---

## 2. Part I — Three-Way Architectural Dissection & Multi-Language Mechanisms (R1)

### 2.1 VibeGraph As-Built Architecture

#### 2.1.1 Tech Stack & Deployment Footprint
VibeGraph is a single-module Spring Boot monolith paired with a Vue 3 SPA and a zero-dependency Node CLI:

| Layer | Verified Stack & Versions | Source Evidence |
|---|---|---|
| **Backend Runtime** | Java 21 (`<java.version>21</java.version>`), Maven (`pom.xml`), Spring Boot `4.0.6`, packaged as `app.jar` | `pom.xml:5-14,29-32,253`, `Dockerfile:4,13,22` |
| **AST & Symbol Engine** | `com.github.javaparser:javaparser-core:3.28.0`, `javaparser-symbol-solver-core:3.28.0` | `pom.xml:147-158` |
| **Data Plane (Graph)** | Neo4j `5.26-community` + `apoc`, accessed via raw `org.neo4j.driver.Driver` (`spring-boot-starter-data-neo4j`; NO OGM/`@Node` entities) | `pom.xml:63-65`, `docker-compose.yml:26,35`, `RULES.md:83-84`, `Neo4jGraphRepository.java:10,60` |
| **Control Plane (RDBMS)** | PostgreSQL `16.11-alpine`, Spring Data JPA (`ddl-auto: validate`), Flyway (`V1..V32`, excluding missing `V16` = 31 SQL scripts), optional Supabase `vibegraph_realtime` offload (`V1`) | `pom.xml:94-109`, `docker-compose.yml:3`, `application.yaml:21-36,137-153` |
| **Security & Auth** | Spring Security, OAuth2 Client (Google/GitHub), `jjwt` `0.12.6` (HS512), AES-256/BCrypt API keys (`vbg_...`), Caffeine rate-limiting/IP blocking | `pom.xml:86-92,113-128,185-187`, `SecurityConfig.java:66-228` |
| **MCP & Optional LLM** | Spring AI `1.1.6` (`spring-ai-starter-mcp-server-webmvc`, Streamable HTTP `/mcp`, server `VibeGraph` `1.0.0`) + `spring-ai-starter-model-google-genai:1.1.6` (chat OFF by default: `spring.ai.model.chat=none`) | `pom.xml:161-173`, `application.yaml:85-103,253-271`, `McpServerConfig.java:41-115` |
| **Realtime & Telemetry** | `spring-boot-starter-websocket` (STOMP + SockJS `/ws/graph-updates`), `commons-compress:1.26.0`, `mapstruct:1.6.3`, `micrometer-registry-prometheus` | `pom.xml:57-73,137-140,177-180,237-240`, `WebSocketConfig.java:52-62` |
| **Quality Gates** | JUnit 5, Mockito, AssertJ, `archunit-junit5:1.3.0` (`StorageAbstractionTest`), Testcontainers `1.21.4` (`neo4j`, `postgresql`), JaCoCo `0.8.12` (70% `BUNDLE` line coverage) | `pom.xml:31,191-233,256-322` |
| **Frontend (`vibegraph-web/`)** | Vue `^3.5.32`, Vite `^8.0.16`, TypeScript `~6.0.0`, Pinia `^3.0.4`, Vue Router `^5.0.4`, `sigma` `^3.0.3`, `graphology` `^0.26.0`, `@sigma/edge-curve` `^3.1.0`, `d3-force` `^3.0.0`, `ngraph.graph` `^20.1.2`, `ngraph.forcelayout` `^3.3.1`, `echarts` `^6.1.0`, `@stomp/stompjs` `^7.3.0`, `sockjs-client` `^1.6.1`, Vitest `^4.1.4`, `oxlint` `~1.60.0` | `vibegraph-web/package.json:1-64` |
| **CLI (`vibegraph-cli/`)** | Zero-dependency Node.js (`>=20.0.0`, ESM) v`0.1.14`: `push`, `watch`, `login`, `mcp install/doctor`, `mcp-proxy --stdio` | `vibegraph-cli/package.json:1-27`, `vibegraph-cli/bin/vibegraph.js:1-190,975-1099` |
| **Container Topology** | 5 containers (`docker-compose.yml`): `postgres`, `neo4j` (1G heap + 512M pagecache, 2G `mem_limit`), `cadvisor` (`0.54.0`), `backend` (`-XX:MaxRAMPercentage=75.0`), `frontend` (Nginx SPA) | `docker-compose.yml:1-275`, `Dockerfile:13-29` |

#### 2.1.2 Control Plane vs. Data Plane Separation
A crucial discovery from inspecting `SecurityConfig.java`, `McpServerConfig.java`, and `src/main/resources/db/migration/` is that VibeGraph already exhibits a clean logical split:
- **PostgreSQL Control Plane (`auth/`, `abuse/`, `infrastructure/`, `V1..V32`)**: Owns `users`, `user_identities`, `refresh_sessions`, `projects` (`deleted_at`, `source_ref`, `source_branch`), `project_usage`, `api_keys` (12-char `keyPrefix` + BCrypt `key_hash` + AES-GCM `secret_cipher` + `project_id`), `cli_device_authorizations`, `plans`, `user_account_settings`, `user_credit_balances`, `credit_pricing_rules`, `credit_ledger`, `import_pricing_tiers`, `feature_flags`, `audit_logs`, `feedback_reports`, `announcements`, `user_notifications`, `security_events`, `request_events`, `ip_blocks`, `infrastructure_operation_history`, and `agent_tasks` (`V28`, `V30`, `V31`).
- **Code-Intel Data Plane (`parser/`, `graph/`, `mcp/`, `diagram/`, `watcher/`, `patch/`)**: Touches the Control Plane strictly through narrow ports (`CurrentUser`, `ProjectOwnershipGuard/Query/Registrar`, `ProjectDeletionOrchestrator`, `AccountSettingsService`, `FeatureGateService`, `CreditPricingService`/`CreditBalanceService`, `ApiKeyRequestContextAccessor`, `OperationTelemetryRecorder`), and isolates Neo4j inside `graph/repository/impl/neo4j/` (`StorageAbstractionTest`).

#### 2.1.3 Parsing, Persistence, & The 5 Java-Only Choke Points
In `ParserServiceImpl.parseProject` (`ParserServiceImpl.java:423-540`), VibeGraph walks `*.java` (`FileUtils.scanJavaFiles`), builds `ProjectSymbolRegistry.fromFiles` (`ProjectSymbolRegistry.java:50-91`), detects `*/src/main/java` and `*/src/test/java` roots (`detectSourceRoots`), and spawns an `ExecutorService` (`min(files, availableProcessors)`) where each worker allocates a **`ThreadLocal<JavaParser>` + `CombinedTypeSolver(ReflectionTypeSolver, JavaParserTypeSolver...)`** because `JavaParser` is not thread-safe. Six visitors (`ClassVisitor`, `MethodVisitor`, `FieldVisitor`, `SpringAnnotationVisitor`, `SpringImplicitFlowVisitor`, `ImportVisitor`) emit `NodeData` and `EdgeData` records, bounded by `max-nodes=200000` and `max-edges=600000`. Global post-processors (`AnalyzeServiceImpl.java:127-145`) then run `EventFlowResolver`, `DynamicDispatchResolver`, and `FlowAnalyzer`, and `Neo4jGraphRepository.upsertAnalysis` (`lines 187-236`) performs a single-transaction `DETACH DELETE` + batched `UNWIND` `MERGE` on `:Symbol {projectId, fullName}`.

**The 5 Hard Java-Only Choke Points:**
1. **Ingestion & CLI Filtering:** `FileUtils.scanJavaFiles` (`FileUtils.java:25-47`), `ArchiveExtractor.materializeIfJava` (`ArchiveExtractor.java:144-160`, throws `EMPTY_ARCHIVE` if zero `.java` files), `JavaFileCounter.count` (`JavaFileCounter.java:24-38`), `LocalPatchServiceImpl.enforceJavaSource` (`LocalPatchServiceImpl.java:64,131,403-409`, `NOT_JAVA_SOURCE`), `FileWatcherServiceImpl` (`watched-extensions: [.java]`, `application.yaml:319-320`), and `vibegraph-cli/lib/scanner.js:129-134` all hardcode `.java`.
2. **AST & Symbol Resolution (`parser/`):** 100% bound to `com.github.javaparser.*` AST classes, `JAVA_LANG_TYPES` (`MethodVisitor.java:688-693`), `<init>` constructors (line `762`), and Java container unwrapping (`ResponseEntity`, `Optional`, `CompletableFuture`, `Mono`, `Flux`, `Page` in `TypeReferenceSupport.java:25-43`).
3. **Framework & Architecture Classification:** `SpringAnnotationVisitor`, `SpringImplicitFlowVisitor`, `ClassVisitor:178-221` (`@Entity`/`@Node`/`@Document`/`@Table` -> `DBModel`), `FieldVisitor:26-30` (`@OneToMany` etc. -> `HAS_RELATION`), `NodeLayerClassifier`, `ArchitectureAnalyzerImpl`, `LayerPatternAnalyzerImpl`, `UseCaseEndpointRules`, and frontend `vibegraph-web/src/lib/dataFlow.ts:116-135,409-410,491` all assume Spring MVC + JPA + `*Controller`/`*ServiceImpl`/`*Repository` naming.
4. **MCP Developer-Loop Tools:** `CompileErrorExplainerImpl.java:42-48,154-189` matches only Maven/javac errors; `FailureExplainerImpl.java:36-40,344-412` parses only JVM stack traces (`Outer$Inner`, `lambda$foo$0`, `NoSuchBeanDefinitionException`, `LazyInitializationException`); `TestIntelligenceAnalyzerImpl.java:41,202-271,435-445` detects only Maven/Gradle and `*Test.java` / `*IT.java`.
5. **Source Viewer & Schema Whitelists:** `SourceFileServiceImpl.ALLOWED_EXTENSIONS` (`lines 50-51,446-458`) permits only `{java, xml, properties, yml, yaml, md, txt, sql, kt, gradle}` — refusing `.py`, `.ts`, `.tsx`, `.rs`, `.go`, `.c`, `.cpp`, while `GraphVocabulary.java:21-25` and `vibegraph-web/src/types/graph.ts:11-28` only allow 16 JVM-centric node labels.

#### 2.1.4 Spec-vs-Code Drifts, Incremental Sync Gaps, & Runtime Bottlenecks
- **Spec-vs-Code Drifts:**
  1. **18 MCP Tools vs. "15" in Docs:** `README.md:21` and `VibeGraph-specs-2month/architecture.md:20` state "15" tools, while `McpServerConfig.java:51-100` and the tool table in `docs/mcp-integration.md:75-95` register **18 `@Tool` beans** (adding `list_projects`, `verify_change`, `explain_compile_error`).
  2. **`deep-cpg-enabled` Default:** `neo4j-schema.md:322` and `requirements-trimmed.md:235` document `VIBEGRAPH_PARSER_DEEP_CPG` as default `false`, whereas `application.yaml:361` ships `deep-cpg-enabled: ${VIBEGRAPH_PARSER_DEEP_CPG:true}` (ON by default, emitting `LocalVariable`, `READS`, `WRITES`, `CATCHES`).
  3. **`/diagrams/class` vs. `/diagrams/usecase`:** `requirements-trimmed.md:72-78` claims `GET /api/projects/{id}/diagrams/class` exists, but `DiagramController.java:38-80` only exposes `GET /api/projects/{projectId}/diagrams/usecase`.
  4. **`/graph/neighbors` Active:** `requirements-trimmed.md:124` marks `/graph/neighbors` removed, yet `GraphController.java:140-156` exposes both `/graph/neighbors/{nodeId}` and `/graph/neighbors?nodeId=...&hops=...`, actively consumed by `vibegraph-web/src/lib/api.ts:456-459`.
  5. **Unused Vocabulary & Configs:** `GraphVocabulary` defines `OWNS`, `ANNOTATED_BY`, `CALLS_DYNAMIC`, `Route`, `External` with no active parser emitters; `vibegraph.parser.use-cache`/`cache-dir` in `application.yaml:347-348` are unimplemented; `vibegraph-web/src/lib/graphSanitizer.ts` strips `Package` nodes (`withoutPackageNodes`) on the client.
- **Divergent Incremental Sync Paths:**
  - `FileChangeBroadcaster.onFileChange` (`lines 85-124`) calls `parserService.parseFile(absolutePath)` with a single-directory `JavaParserTypeSolver` and single-file `ProjectSymbolRegistry`, degrading cross-package resolution and **skipping** `FlowAnalyzer`, `DynamicDispatchResolver`, and `EventFlowResolver`.
  - Conversely, `LocalPatchServiceImpl.java:52-55` acknowledges *"there is no safe per-file incremental parser"* and triggers a full project re-analysis on `vibegraph push`/`watch`.
- **Memory & Process Footprint:** Running JVM + Neo4j 5.26 (2G `mem_limit`) + Postgres 16 consumes ~2–3+ GB RAM baseline; `GraphView` loads full project graphs into JVM heap (`100k`/`200k` cap for MCP, `10k`/`30k` for HTTP); `useGraphData.ts:82-85` fetches both `mode=baseline` and `mode=deep` in parallel on every graph page load; `ProjectServiceImpl`, `CachingGraphRepository`, `FileWatcherServiceImpl`, and `SimpleBroker` hold single-replica JVM-local state (`application.yaml:282-284`).

---

### 2.2 `graphity` Dissection

`graphity` (`graphifyy` v`0.9.97`, `pyproject.toml:1-205`) is a Python 3.10+ multi-modal knowledge graph CLI/MCP engine whose query runtime was re-engineered around an embedded Rust memory-mapped snapshot store (`native/snap-core` + `native/graphify_snap`).

#### 2.2.1 Four-Layer Extraction Pipeline (40+ Languages)
1. **Layer 1 — Discovery, Content Sniffing & Overrides (`detect.py`, `rcfile.py`, `extract.py`)**:
   - `detect.py:48` defines `CODE_EXTENSIONS` (~90–120+ extensions across ~40 languages/formats); `extract.py:8889-9015` maps `_DISPATCH` (~125 extension entries) and `_SHEBANG_DISPATCH` (15 interpreters, `9059-9075`).
   - `_get_extractor(path)` (`extract.py:9153-9202`) resolves in strict order: compound suffixes (`.blade.php`) -> special filenames (`is_mcp_config_path`, `is_package_manifest_path`) -> `.graphifyrc` overrides (`rcfile.py:effective_suffix` validated against `LANGUAGE_ALIASES`) -> content sniffers for ambiguous extensions (`.h` distinguishes Objective-C `@interface`/`@import` vs C++ `class`/`template`/`::` vs C; `.m` guards Objective-C vs MATLAB) -> shebang fallback -> case-sensitive/lowercase `_DISPATCH`.
2. **Layer 2 — Config-Driven Generic Tree-sitter Engine (`extractors/models.py`, `extractors/engine.py`)**:
   - `LanguageConfig` (`models.py:13-58`) parameterizes `ts_module`, `class_types`, `function_types`, `import_types`, `call_types`, `static_prop_types`, `function_boundary_types`, field/fallback selectors, and hooks (`import_handler`, `resolve_function_name_fn`, `sanitize_symbol_name_fn`, `extra_walk_fn`).
   - `_extract_generic(path, config, *, source_override=None, scan_root=None)` (`engine.py:6090+`) normalizes multi-encoding files (`_read_source_bytes`: UTF-8/16/32 BOM/cp1252/latin-1) and drives 15 mainstream language configs (`Python`, `JS`, `TS`, `TSX`, `Java`, `Groovy`, `C`, `C++`, `Ruby`, `C#`, `Kotlin`, `Scala`, `PHP`, `Lua`, `Swift`). Container formats (`.vue`, `.svelte`, `.astro`, `.ejs`) mask non-script HTML (`_vue_mask_non_script`) and pass `source_override` to `_extract_generic`.
3. **Layer 3 — Bespoke Extractors, Language Packs, Non-TS & SCIP (`graphify/extractors/`)**:
   - `extractors/__init__.py:51-92` (`LANGUAGE_EXTRACTORS`, 29 submodules across 40 registry entries; 38 `.py` files total in `graphify/extractors/`): standalone Tree-sitter grammars (`apex`, `bash`, `blade`, `bsl` + 1C:EDT XML/JSON, `cobol`, `commonlisp`, `dart`, `dm`/`dme` + `dmi`/`dmm`/`dmf`, `elixir`, `fortran` with `_cpp_preprocess`, `go`, `objc`, `ocaml`, `powershell`, `razor`, `rust`, `solidity`, `sql`, `terraform`, `vbnet`, `verilog`, `zig`), bundled `tree-sitter-language-pack==0.11.0` (`erlang.py:80`, `r.py`), non-Tree-sitter parsers (`robot.py:114` using `robot.api`, `pascal.py` with full regex fallback, XXE-safe `csproj`/`slnx`/`sln`/`xaml`), and introspection/index adapters (`scip_ingest.py:42` 2-pass JSON SCIP loader, `pg_introspect.py`, `cargo_introspect.py`, `manifest_ingest.py`, `mcp_ingest.py`).
4. **Layer 4 — Cross-File `LanguageResolver` Registry & Semantic Fallback (`resolver_registry.py`, `llm.py`)**:
   - Normalizes IDs via `ids.normalize_id()` (`ids.py:50-93`, 6-pass `casefold` + `NFKC` fixpoint + Unicode `\w+` sanitization), merges split declarations (`_merge_decl_def_classes`, `_merge_go_package_types`, `_merge_swift_extensions`, `_merge_csharp_partial_class_nodes`), resolves JS/TS `tsconfig.json`/`package.json` workspaces (`resolution.py:124-300`), runs conservative `raw_calls` resolution (refusing ambiguous bare names), executes **28 `LanguageResolver` instances** (`extract.py:7714-7887`, `resolver_registry.py:29-88`, including C#/Swift interface/protocol dispatch, BSL, Pascal, Kotlin, Go, Rust, Python, Ruby), and parks cross-repo calls in `metadata.unresolved_calls` (`cross_repo_calls.py`).
   - Non-code media (Markdown, PDFs, Office docs, images, `faster-whisper` audio/video transcripts) uses 9 LLM backends (`llm.py`) with `<untrusted_source>` prompt sandboxing and `_extract_with_adaptive_retry` bisection, outputting epistemic tags (`confidence`: `EXTRACTED` | `INFERRED` | `AMBIGUOUS`; discrete `confidence_score`; `_origin`: `"ast"` | `"semantic"`).

#### 2.2.2 `GRAPHSNP` Rust Mmap Engine, Benchmarks, & The `PORT_HASH` Lesson
To overcome NetworkX `graph.json` OOM (~25 GB on 2M-node 1C `ERP2`) and `ArcadeDBBackend` HTTP latency/parity drift (diverged on 63/112 queries on `psn_diadoc`, timed out at 386s on `ERP2`), `graphity` introduced `native/snap-core` (`memmap2 = "0.9"`, `memchr = "2"`, `rustc-hash = "2"`, `sha2 = "0.10"`, `windows-sys = "0.59"`) and `native/graphify_snap` (`pyo3 = "0.25"`, exposing `PyEncoder`, `Snap`, `Block` buffer protocol, `PyGraphJson`, `publish()`, `API_VERSION = 2`).
- **Format (`header.rs:13-32`, `graph.rs:15-667`):** `GRAPHSNP` 4 KiB page-aligned binary + 32-byte `SNPCOMIT` FNV-1a footer, 7 `SectionKind`s (`Dict`, `Nodes`, `Edges`, `Adj`, `Index`, `Stats`, `Cold`), front-coded ID pools (`FC_BLOCK=16`), SIMD `memchr::memmem` search, columnar CSR/CSC adjacency (`o.off`/`o.link`, `i.off`/`i.link`, `t.off`/`t.nbr`/`t.pair`, `p.loff`/`p.links`).
- **Empirical Benchmarks (`spikes/snapshot/README.md:12-491`, `spikes/arcade/README.md:30-45`):**
  - `psn_diadoc`: `graph.snap` is **17.8%** of `graph.json`; cold first query **1.2–1.5s** (vs JSON 14.5–16.8s, ArcadeDB 24.4–26.7s); warm p50 **15 ms**; RSS **35–62 MB** (JSON 320–470 MB); **112/112** exact parity with `JsonBackend` (ArcadeDB 49/112).
  - `Buh30` (885,006 nodes, 1,716,200 links, 4,094 MB `graph.json`): `graph.snap` **505 MB** (11.8%); open **0.6–0.7s** (JSON 72–119s). However, Python writer peaked at **12.3 GB** working set on `json.load` + **247s** encode.
  - `ERP2` (2,019,923 nodes, 4,903,605 links, 11,047 MB `graph.json`): `graph.snap` **10.5%** of `graph.json`; open **0.42 ms**; cold query **1.3s** (ArcadeDB 386s timeout; JSON ~25 GB OOM); warm p50/p95 **37 ms / 4.4s**; RSS **42 MB** on open / **135 MB** after query series; Python streaming writer took **564s** and **17.6 GB** peak private bytes (`spikes/snapshot/README.md:343-349` concludes a 6M-node graph requires moving the writer into Rust).
  - **`winfs_probe` Windows Atomic Replace (`spikes/snapshot/README.md:423-491`):** Rust `std::fs::rename` passed **1,000/1,000** replaces under 4 concurrent mmap readers with **0 errors / 0 torn reads**, while CPython `os.replace` (`MoveFileExW`) failed with **Windows error 5** on every attempt.
- **Architectural Pain Points Exposed:**
  1. **`PORT_HASH` Split-Brain (`snap_store.py:141-178`):** Because traversal (`_bfs_core`/`_dfs_core`), scoring, and `serve.py` semantics stayed in Python while `snap-core` mirrored data layouts, `snap_store.py` had to SHA-256 checksum **40 upstream Python functions (`PORT_FUNCS`)** at open time (`PortOutdated` guard) and cross `PyO3` + `json.loads` per node on warm `path`/`explain` (making `SnapBackend` 3 ms / 2.5 ms slower than `JsonBackend` 1.1 ms / 0.6 ms on small `psn_diadoc`).
  2. **`engine.py` Branch Bloat:** Despite `MIGRATION.md`, `engine.py` (`10,869` lines; `_extract_generic` starts at line `6090`) and `extract.py` (`11,541` lines) accumulated per-language `if config.ts_module == ...` branches, and `graphity` builds a symbol/concept graph without intra-procedural CFG/PDG/taint slicing.

---

### 2.3 `GitNexus` Dissection

`GitNexus` (`gitnexus` v`1.6.12`, TypeScript/Node `>=22.18.0 || >=24.11.0` monorepo: `gitnexus`, `gitnexus-shared`, `gitnexus-web`) implements a 19-phase (21 with `--pdg`) topological ingestion DAG (`pipeline.ts:347-387`) backed by `@ladybugdb/core` `0.22.0` (KuzuDB-lineage embedded property graph + BM25 FTS + HNSW vector search).

#### 2.3.1 Two-Contract Multi-Language Architecture (`LanguageProvider` -> `ParsedFile` -> `ScopeResolver`)
1. **Language Coverage (18 Languages, `gitnexus-shared/src/languages.ts:7-27`):** `JavaScript`, `TypeScript`, `Python`, `Java`, `C`, `CPlusPlus`, `ObjectiveC`, `CSharp`, `Go`, `Ruby`, `Rust`, `PHP`, `Kotlin`, `Swift`, `Dart`, `Vue` (SFC `<script>` via `vue-sfc-extractor.ts`), `Cobol` (`parseStrategy: 'standalone'`), and `Zig` (plus `.ipynb` in Python). Compile-time exhaustiveness is enforced by `satisfies Record<SupportedLanguages, LanguageProvider>` (`languages/index.ts:35-54`).
2. **Per-File Extraction (`LanguageProvider` + `ScopeExtractor` -> `ParsedFile`):**
   - `LanguageProvider` (`language-provider.ts:264+`) pairs declarative S-expression queries (`tree-sitter-queries.ts`, 3,096 lines) and generic extractors (`createClassExtractor`, `createMethodExtractor`, etc.) with hooks (`preprocessSource` preserving UTF-16 offsets, `classifyFileContent`, `typeConfig`, `exportChecker`, `callRouter`, `emitScopeCaptures`, `cfgVisitor`).
   - `ScopeExtractor.extract` (`scope-extractor.ts:161-284`) runs 7 language-agnostic passes over unified capture tags (`@scope.*`, `@declaration.*`, `@import.*`, `@type-binding.*`, `@reference.*`, `@callable-flow.*`, `@call-result-assignment.*`) — even standalone COBOL regex processors emit `CaptureMatch[]` into this contract.
   - Output is a pure, structured-clone-safe `ParsedFile` (`gitnexus-shared/src/scope-resolution/parsed-file.ts:61-133`): `scopes`, `parsedImports`, `localDefs`, `referenceSites` (v2 receiver chains `2|<base>|<step>...`), `callableFlowSites`, `callResultAssignmentSites`, `captureSideChannel`, and `--pdg` `cfgSideChannel` (`FunctionCfg[]`).
3. **Workspace-Wide Resolution (`finalize` + `ScopeResolver`):**
   - Pure shared algorithms in `gitnexus-shared/src/scope-resolution/` compute file import graphs, **Tarjan SCCs** in reverse-topological order, iterative re-export closures, `ambiguousWildcardExports` refusals, and bounded per-SCC linking (`finalize-algorithm.ts:297-606`).
   - `runScopeResolution` (`scope-resolution/pipeline/run.ts`) applies language-specific `ScopeResolver` hooks (`scope-resolver.ts:394+`): Python LEGB `mergeBindings` & `c3LinearizeStrategy` MRO, Rust `emitRustTraitImplEdges`, Go structural `detectGoInterfaceImplementations` + `UndecidedSatisfaction`, Java JLS 15.12.2 3-valued overload resolution (`overload-resolution.ts`), TypeScript `tsconfig.json`/Nuxt auto-imports, and `callable-value-flow.ts`.
   - Emits edges in strict 4-step order (`emitReceiverBoundCalls` 8-step cascade -> `emitFreeCallFallback` -> `emitReferencesViaLookup` -> `emitImportEdges`), surfacing `epistemic: 'exact' | 'lower-bound'` (`ResolutionOutcome`, `UndecidedSatisfaction`).
   - Receiver-resolution audit (`docs/languages/receiver-resolution-audit.md:11-46,55`, `BASELINE.md:3-15`) measured **93/110** executed shape tests reaching exact target declarations, **14** visible gaps (**15** including untyped controls in `BASELINE.md`; e.g., indexed receivers, C++ template `T` return, Dart `await`), **1** invisible gap, **1** wrong-target false positive (Dart `awaitParen`), and **138** conservative call drops rather than guessing on unresolved receivers.

#### 2.3.2 Polymorphic Graph Schema, `--pdg`, & MCP Surface
- **LadybugDB Schema (`schema-constants.ts:11-98`, `schema.ts:27-793`):** **35 `NODE_TABLES`** (including `Function`, `Struct`, `Trait`, `Protocol`, `Category`, `Module`, `Namespace`, `TypeAlias`, `Macro`, `Route`, `Tool`, `Destination`, `BasicBlock`, `Community`, `Process`) + `CodeEmbedding` (`FLOAT[N]` Snowflake `arctic-embed-xs` 384D) + **1 polymorphic `CodeRelation` edge table** across **33 `REL_TYPES`** (including `--pdg` `CFG`, `REACHING_DEF`, `CDG`, `POST_DOMINATE`, `TAINTED`, `SANITIZES`, `TAINT_PATH`) with 509 `FROM..TO` pair DDLs, guarded by a 12-hex `SCHEMA_FINGERPRINT` DDL hash (`schema.ts:832-835`).
- **Query & MCP (`http-transport.ts`, `server.ts`, `tools.ts`):** **20 MCP tools** (including two-phase `rename` with `plan_token`, `detect_changes`, `impact`, `pdg_query`, `cypher`, `route_map`, `tool_map`) over stdio, `POST /mcp` Streamable HTTP (`SESSION_TTL_MS=30m`, `MAX_SESSIONS=1000`, `timingSafeEqual` Bearer auth), and legacy `GET /sse`, plus BM25 + HNSW `mergeWithRRF` (`RRF_K=60`). `gitnexus-web` is a thin React 19 / Sigma 3 HTTP/SSE client (zero browser Tree-sitter WASM imports).

#### 2.3.3 N-API, V8 Memory, & Windows Platform Pain Points
Hosting C/C++ native engines (`tree-sitter` `0.25.1` + `@ladybugdb/core` `0.22.0` + `onnxruntime-node`) inside Node.js `worker_threads` forced `GitNexus` to build heavy defensive scaffolding:
1. **Native Leaks & `SIGABRT`:** `tree-sitter` `0.21.1` (`CallbackInput`) leaked `TSTree` memory invisible to V8 GC (`parsedfile-store.ts`), forcing Linux-kernel-scale (~5M nodes / ~65k files, ~1,600 B/node) parses to flush `ParsedFile` shards to disk (`persistParsedFileShardSync`), intern strings (`makeInterningReviver`: ~15 GB -> ~7.6 GB), and force `--expose-gc`. Terminating a worker inside C++ N-API causes `std::terminate` -> `SIGABRT`, requiring `shutdownDrainMs = 30000`, `quarantine.ts`, and `DEFAULT_POOL_SIZE_CAP = 16` (`worker-pool.ts:318-493`).
2. **Windows Native Bugs:** Copying grammars into `node_modules` triggered `EPERM` symlink (`-4048`) and `npm` arborist pruning, forcing `vendor/` absolute loads (`vendored-grammars.ts:33-47`); LadybugDB's C++ `CreateFileA` ANSI bug on non-ASCII paths required 8.3 short paths and NTFS junctions (`lbug-config.ts:11-22`).
3. **Mmap & Page-Size Crashes:** Unbounded LadybugDB defaults (`maxDBSize: 0` = 8 TB virtual mmap; `bufferManagerSize: 0` = 80% RAM -> 19.5 GiB RSS on a 105 MiB index) and 16 KiB/64 KiB OS pages vs 4 KiB frames (`granuleRatio` 4×–16× pool exhaustion, `madvise` `EINVAL`) required defensive runtime overrides (`lbug-config.ts:377-408`).

---

### 2.4 Comparative Matrix & Gap Analysis

| Dimension | VibeGraph (As-Built) | `graphity` (`eb84f737`) | `GitNexus` (`85e7d840`) |
|---|---|---|---|
| **Primary Runtime** | Java 21 / Spring Boot `4.0.6` + Neo4j `5.26` + Postgres `16` + Vue `3.5` + Node CLI | Python `3.10+` + Rust (`native/snap-core` + `PyO3`) + optional Java ArcadeDB | TypeScript / Node `>=22.18` + N-API (`tree-sitter`, `@ladybugdb/core`) + React `19` |
| **Language Coverage** | **1** (Java 21 only; 5 hard Java choke points) | **40+** (15 `LanguageConfig` + 29 submodules across 40 registry entries, 38 `.py` files in `graphify/extractors/` + `robot.api`/regex + SCIP + LLM) | **18** (`SupportedLanguages`: 16 TS + Vue SFC + COBOL regex; `.ipynb` in Python) |
| **Extraction Architecture** | `JavaParser` + `JavaSymbolSolver` (`ThreadLocal`) -> 6 AST visitors -> `NodeData`/`EdgeData` | 4-layer: `detect` + `rcfile` -> `_extract_generic` / bespoke -> `LanguageResolver` (28 instances; `extract.py:7714-7887`, `resolver_registry.py:29-88`) -> `llm.py` | 2-contract: `LanguageProvider` -> `ScopeExtractor` -> `ParsedFile` IR -> Tarjan SCC `finalize` -> `ScopeResolver` |
| **Analysis Depth** | Deep Java CPG (`LocalVariable`, `READS`/`WRITES`/`CATCHES`, `STEP_IN_FLOW`, `DynamicDispatch`, Spring events) | Symbol/module/file/concept graph (`EXTRACTED`/`INFERRED`/`AMBIGUOUS`); no CFG/PDG | Compiler-grade lexical/MRO/overload/trait/structural resolution + `--pdg` (`BasicBlock`, `CFG`, `REACHING_DEF`, `CDG`, `TAINTED`, `CALL_SUMMARY`) + `epistemic` tag |
| **Storage & Scale** | External Neo4j 5 (2G Docker limit) + JVM heap `GraphView` (`100k`/`200k` MCP cap) | Rust mmap `GRAPHSNP` (2M `ERP2` = **42–135 MB RSS**, `0.42 ms` open, `37 ms` warm p50) | Embedded `@ladybugdb/core` (HNSW + BM25 FTS + polymorphic `CodeRelation`); Linux-kernel ~5M nodes w/ disk sharding |
| **API / MCP / Auth** | **18 MCP tools** (`/mcp` Streamable HTTP), **23 REST controllers**, STOMP `/ws/graph-updates`, full **multi-user Postgres Control Plane** (`V1..V32`) | **10 MCP tools** + **6 resources** (stdio/Starlette HTTP), rich CLI exports (`html`, `callflow-html`, `obsidian`, `wiki`, `neo4j`), 20+ IDE `hook-guard`s | **20 MCP tools** (Streamable HTTP + legacy `/sse` + stdio, `Bearer` auth), Express 5 + SSE, `gitnexus-hook` |
| **Critical Flaw** | Java lock-in, heavy 3-service RAM, broken single-file incremental sync | `PORT_HASH` Python<->Rust split-brain + 12.3–17.6 GB Python `json.load`/writer spike | N-API/V8 memory leaks, `SIGABRT` worker drains, Windows `EPERM`/`CreateFileA`/`granuleRatio` tax |

#### Exact VibeGraph Schema, IR, & Pipeline Gap Checklist
1. **22 Missing Structural/Polyglot Node Labels** (`GraphVocabulary.java:21-25` vs `GitNexus` `schema-constants.ts` & `graphity`): `Folder`, `Module`, `Namespace`, `Function` (free functions), `Struct`, `Trait`, `Protocol`, `Category`, `TypeAlias`, `Typedef`, `Union`, `Impl`, `Macro`, `Const`, `Static`, `Variable`, `Property`, `Delegate`, `Template`, `Section`, `Concept`, `Rationale`.
2. **5 Missing Overlay & PDG Node Labels:** `BasicBlock`, `Destination` (Kafka/RabbitMQ/JMS), `Tool` (MCP/AI tools), `Community`, `Process`.
3. **Missing PDG/Taint/Polyglot Edge Types:** `CFG`, `REACHING_DEF`, `CDG`, `POST_DOMINATE`, `TAINTED`, `SANITIZES`, `TAINT_PATH`, `CALL_SUMMARY`, `ACCESSES`, `USES`, `INDIRECT_CALL`, `MIXES_IN`, `DEPENDS_ON` (manifest deps), `DECORATES`, `ADVISED_BY`, `CONDITIONAL_ON`, `PUBLISHES_TO`, `CONSUMES_FROM`, `MEMBER_OF`, `STEP_IN_PROCESS`, `ENTRY_POINT_OF`, `MENTIONS`.
4. **Missing Metadata & Epistemic Provenance:** `NodeData` (`NodeData.java:14-22`) lacks `language` (causing `ParserServiceImpl` to hardcode `.java`) and `isExported` / `declaredType` / `typeParameters`; `EdgeData` (`EdgeData.java:13-18`) lacks mandatory `confidenceTier` (`EXTRACTED | INFERRED | AMBIGUOUS`), `origin` (`AST | SCIP | RESOLVER | LLM | RUNTIME`), `reason`, `evidence[]`, and `staticGated`.
5. **Identity & Multi-Flow Collisions:** `V1__init_schema.cypher:59` declares `:Method(projectId, fullName, paramTypes)`, yet `Neo4jGraphRepository.runNodeGroupUpsert` (`lines 271-288`) MERGEs on `:Symbol {projectId, fullName}` alone (forcing signature baking in `Signatures.method`, which breaks dynamic languages). Meanwhile, `ParserServiceImpl.aggregateEdges` (`lines 323-415`) and `FlowAnalyzer` (`lines 36-39`) collapse distinct flows onto a single `(from, to)` `STEP_IN_FLOW` edge.

---

## 3. Part II — Language Change / Refactoring Advisory: Python vs. TypeScript vs. Rust vs. All-3-Parallel (R2)

### 3.1 Evaluation of Each Single-Language Option (Local-First Laptop Lens)

For a developer running VibeGraph **locally on an ordinary 8–16 GB laptop without cloud deployment**, the baseline to beat is VibeGraph's current 4-container stack (`docker-compose.yml:1-284`, `Dockerfile:29`): `postgres:16.11-alpine` + `neo4j:5.26-community` (`1G` heap + `512M` pagecache, `mem_limit: 2g`) + `cadvisor:0.54.0` + Spring Boot JVM (`-XX:MaxRAMPercentage=75.0`), compounded by `ThreadLocal<JavaParser>` + `JavaParserTypeSolver` per worker thread retaining `List<ParseResult>` (`ParserServiceImpl.java:460-540`, `AnalyzeServiceImpl.java:107-162`) and `CachingGraphRepository` holding up to `MAX_ENTRIES = 32` full `GraphDataResponse` snapshots in JVM heap (`CachingGraphRepository.java:50-104`) — a **`~2.5–4.5 GB` baseline RAM tax** before analyzing a single user repository.

#### Option A: Python (e.g., FastAPI + `tree-sitter` + `NetworkX`/`PyO3`)
- **Strengths (from `graphity`):** Unmatched velocity for optional non-code/AI ingestion (`pypdf`/`pymupdf`, `faster-whisper`, `litellm`, `langgraph`, `pydantic-ai`, `scip_ingest`) and immediate access to `tree-sitter-language-pack` (`1.25.0`, 370+ grammars) and `hypothesis` property testing.
- **Disqualifying Bottlenecks for Local-First Low-RAM Laptops:**
  - **GIL & `ProcessPoolExecutor` Serialization Tax:** Multi-core AST parsing and cross-file SCC resolution in Python require multiprocessing (`spawn` on Windows, hitting `graphity`'s `_spawn_cannot_reimport_main` workarounds and `msvcrt` vs `fcntl` split locking), multiplying interpreter RSS per worker core on an 8 GB laptop.
  - **Memory & Writer Spike Wall:** `graphity`'s `ERP2` (2M nodes) benchmark (`spikes/snapshot/README.md:17-21,218-299,316-349`) proved Python object/JSON graphs need **~25 GB RAM** (`JsonBackend` OOM) and even Python's streaming snapshot writer peaked at **12.3 GB** working set on `Buh30` (`json.load`) and **17.6 GB private bytes / 564s** on `ERP2` — completely unusable on an 8–16 GB laptop.
  - **Eventual Rust Rewrite Forced Anyway:** `graphity` itself had to drop pure Python and introduce `native/snap-core` (`Rust`) — creating the `PORT_HASH` (40 mirrored functions) tax and forcing bounded Python wrapper caches (`_ID_CACHE=50_000`, `_NODE_CACHE=10_000`, `_VAL_CACHE=50_000` in `snap_backend.py:97-99`) that raised steady RSS from **42 MB to 135 MB** (and `612 MB` unbounded) while slowing warm `path`/`explain` calls via per-record `PyO3` + `json.loads` FFI crossings.

#### Option B: TypeScript / Node.js (e.g., Express/Hono + `tree-sitter` N-API + `@ladybugdb/core`)
- **Strengths (from `GitNexus` & `vibegraph-web`):** Unified language across web UI (`vibegraph-web`), optional `n8n` custom nodes (`n8n-workflow` is TypeScript-native), CLI (`vibegraph-cli`), and shared schema packages (`gitnexus-shared`), plus fast JS/TS parsing (`oxc-parser`).
- **Disqualifying Bottlenecks for Local-First Low-RAM Laptops:**
  - **N-API & V8 Memory Ceiling (`CallbackInput` & `granuleRatio` OOMs):** `GitNexus` documents that `tree-sitter` `0.21.1` `CallbackInput` native memory leaks are invisible to V8 GC (`storage/parsedfile-store.ts:1-204,297-404`, #1983), forcing `.v8` disk sharding, string-interning revivers (`makeInterningReviver` ~15 GB -> ~7.6 GB on Linux kernel), and manual `forceGc()` every `128 MiB`. Simultaneously, `core/lbug/lbug-config.ts:228-483` reveals `@ladybugdb/core` `bufferManagerSize = 0` defaulted to **80% of physical RAM** (inflating a 105 MiB DB to **19.5 GiB RSS** and OOM-killing #2557), `maxDBSize = 0` attempted an **8 TB mmap**, and non-4K OS pages (16 KiB Apple Silicon / 64 KiB ARM64) amplified buffer-pool billing up to **`16×`** (`granuleRatio` at lines `405-408`, #2631).
  - **C++ Worker Fragility & Windows Hostile Behavior:** Terminating worker threads inside N-API throws `SIGABRT` (`worker-pool.ts:318-493`, capping `DEFAULT_POOL_SIZE_CAP = 16`); npm arborist throws Windows `EPERM` symlinks requiring `vendor/` prebuild hacks (`vendored-grammars.ts`); LadybugDB N-API triggered `CreateFileA` non-ASCII path crashes (`lbug-config.ts:11-22`).
  - **Missing Ecosystem:** `graphology-communities-leiden` is unpublished on npm (forcing vendored CJS), and Python remains superior for optional multimodal PDF/audio/LLM extraction.

#### Option C: Single Statically-Linked Rust Core (`axum` + `rmcp` + `rust-embed` + `redb` + `memmap2` CSR)
- **Strengths (aligned with user's `"ideally Rust"` + verified across `graphity` & `GitNexus`):**
  - **Meets the `<150 MB` Laptop Steady-State RSS Target Without Docker:** A single statically-linked Rust binary (`~15–25 MB`) embeds `axum` HTTP/WS + `rmcp` MCP + `rust-embed` static `vibegraph-web` UI, completely eliminating Docker Desktop, JVM, Neo4j, and Postgres for local laptop users (**`~2.5–4.5 GB` -> `<150 MB` RSS**).
  - **Eliminates Both Python & Node N-API Failure Modes Simultaneously:** In-process `tree-sitter` (`0.27.2`) in a bounded `rayon` pool (`--threads`, default `min(cores, 4)`) parses 1 file, interns strings via `lasso::Rodeo` (`u32` `Spur`s), extracts `ParsedUnit`, and **`drop(tree)` immediately** — zero V8 GC blindness, zero `CallbackInput` leaks, zero `SIGABRT` worker drains, and zero Python `spawn`/`json.load` 12–17 GB writer spikes.
  - **Sub-Millisecond Memory-Mapped Scale (`graph.vgs` + `redb`):** Proven by `graphity/native/snap-core`: **0.42 ms** cold open, **42–135 MB RSS** on 2M nodes (`ERP2`, even lower in pure Rust without Python's `SnapBackend` dict overhead), **1,000/1,000** zero-error Windows concurrent reader/writer replaces via `std::fs::rename` (`winfs_probe`), and SIMD `memchr::memmem` search over 16-entry front-coded `FcPool`s. Pairing immutable `memmap2` CSR (`graph.vgs`) with `redb` (~10–20 MB cache) for mutable hashes/metadata and an explicit `--max-memory 512M` cap keeps 8 GB laptops completely responsive.
- **Limitation if Used *Exclusively* (Without TS/Python Wings):**
  - Writing Vue 3.5 / Sigma.js 3 Obsidian-grade WebGL UIs and optional `n8n` custom nodes (`n8n-workflow` requires Node.js TypeScript packages) in Rust/WASM adds friction, and Rust lacks Python's mature optional multimodal ecosystem (`faster-whisper`, `pypdf`/`pymupdf`, `litellm`, `langgraph`).
  - With **up to 100 engineers** and a hard speed mandate, forcing 30 frontend/`n8n` TS engineers and 20 AI/ML Python engineers to rewrite everything in Rust would create a massive onboarding and compile-time bottleneck.

---

### 3.2 Evaluating "All 3 in Parallel" (`"cả 3 cùng làm luôn"`, 100 Engineers)

The user's follow-up directive explicitly prioritizes **maximum parallel velocity across all three languages (`Rust + TypeScript + Python`) with up to 100 engineers**, while keeping the **shipped local runtime ultra-lightweight (`<150 MB` RSS, single binary, zero mandatory cloud/Docker)**. Empirical evidence from `graphity` and `GitNexus` proves **two opposite ways** to run 3 languages in parallel:

| Architecture Pattern | How It Splits Rust / TS / Python | Empirical Failure / Success Mode | Verdict |
|---|---|---|---|
| **Anti-Pattern 1: Split Graph Logic (`graphity`-style)** | Python owns AST/traversal/scoring; Rust owns mmap store (`PORT_HASH`); TS owns UI/`n8n`. | **REJECT:** Duplicates 40+ traversal functions (`PORT_FUNCS`), forces per-node FFI `json.loads`, hits 12–17 GB Python writer RAM, and causes semantic drift between Python and Rust. | **Fail** |
| **Anti-Pattern 2: Node N-API Core (`GitNexus`-style)** | TS owns ingestion/N-API `tree-sitter`/`@ladybugdb/core`; Rust/C++ wrapped in N-API; Python sidecar for AI. | **REJECT:** Suffers V8 OOMs, `19.5 GiB` / `16× granuleRatio` buffer spikes, `SIGABRT` worker drains, Windows `EPERM`/`CreateFileA`, and duplicate `parse-worker.ts` grammar tables. | **Fail** |
| **Recommended: Local-First Rust Core + Contract-First Polyglot Wing** | **Rust** ships as a single self-contained binary (`rust-embed` UI + `axum` + `rmcp` + `redb` + `memmap2` CSR) owning 100% of parsing, `ParsedUnit`, `ScopeResolver`, CPG/PDG, storage, and HTTP/WS/MCP. **TS** builds `vibegraph-web` (compiled into `rust-embed` static assets), opt-in `n8n-nodes-vibegraph`, IDE extensions, and thin `npx` wrapper. **Python** is strictly an optional batch/eval/multimodal sidecar (`vibegraph-py` coarse `PyO3`) — **0 MB overhead when unused locally**. | **OPTIMAL:** `<150 MB` steady-state RSS on any laptop, zero duplicated graph traversal (no `PORT_HASH`), zero Node N-API crashes, 100 engineers decoupled on Day 1 via `utoipa` OpenAPI + `ParsedUnit` JSON Schema/Arrow + MCP HTTP. | **Adopt** |

### 3.3 Architectural Decision Matrix

| Criterion | Pure Python | Pure TS + N-API | Pure Rust | **Local-First Rust Core + TS/Python Wings (Chosen)** |
|---|---|---|---|---|
| **Local-First Laptop RSS (Zero Cloud/Docker)** | Poor (12–17.6 GB writer spikes, multi-process GIL) | Poor-Medium (`CallbackInput` leaks, `19.5 GiB` / `16× granuleRatio`) | **Excellent** (`<150 MB` RSS single binary, 42–135 MB on 2M nodes) | **Excellent** (`<150 MB` RSS single binary; TS UI embedded via `rust-embed`; Python/n8n 0 MB idle) |
| **Windows Reliability** | Poor (`os.replace` err 5, `spawn`) | Poor (`EPERM` symlinks, `CreateFileA`) | **Excellent** (`winfs_probe` 1000/1000) | **Excellent** (Zero Node N-API; Rust FS ops) |
| **48+ Lang & Multimodal Depth** | Good (`370+` TS + LLM/media) | Medium (18 langs, no media/SCIP) | Medium-High (`tree-sitter-language-pack`) | **Maximum** (Rust TS + optional Python multimodal/SCIP) |
| **Obsidian Graph View & `n8n` Fit** | Poor (must bridge to TS) | **Native** (Sigma v3 + ForceAtlas2/Cosmos + `n8n-workflow`) | Poor (no native `n8n` SDK or Sigma v3) | **Native** (TS Wing owns Obsidian WebGL UI + opt-in `n8n`) |
| **100-Engineer Parallel Velocity** | Medium (single-lang, GIL contention) | Medium (single-lang, N-API churn) | Medium (borrow-checker bottleneck on UI/AI) | **Maximum** (44 Rust + 30 TS + 20 Python + 6 Contracts) |
| **Optional Enterprise / SaaS Mode** | Moderate | Moderate | High (`axum` + `rmcp`) | **Seamless** (Opt-in Postgres Control Plane `V1..V32` + Neo4j mirror) |

### 3.4 Key Architectural Trade-Offs (FFI, Windows FS, ABI 15, Laptop Budgets, & Strangler-Fig)

1. **FFI Boundaries (`PyO3` Coarse-Grained vs. Node N-API Banned):** Keep FFI strictly coarse-grained (`vibegraph-py` batch ingestion `ingest_parsed_units` + Arrow/buffer views, loaded only when Python multimodal/eval tools run) and ban Node N-API native addons entirely. As `graphity` (`snap_backend.py`) demonstrated, per-node FFI + `json.loads` crossings make warm `path`/`explain` slower than in-memory JSON (3 ms vs 1.1 ms on `psn_diadoc`), whereas `GitNexus` demonstrated that Node N-API addons trigger `SIGABRT` worker drains and V8-invisible leaks.
2. **Windows File Semantics:** On Windows, CPython `os.replace` (`MoveFileExW`) fails with error 5 over active memory maps (`winfs_probe`), and `@ladybugdb/core` C++ `CreateFileA` breaks on non-ASCII paths. Centralizing all filesystem, lock, and atomic snapshot swaps inside Rust (`std::fs::rename` + wide-char `std::path::Path`) guarantees 1,000/1,000 zero-error concurrent reads/writes on any Windows/macOS/Linux laptop.
3. **Tree-sitter ABI 15 & Offline Self-Contained Binaries:** Modern grammars (`tree-sitter-javascript` `0.25.0`, `tree-sitter-powershell` `0.26.x`) emit ABI 15 and fail with `"Incompatible Language version 15"` on runtimes `<0.25`. Pinning `tree-sitter 0.27.2` (Rust) and `>=0.25` (Python) plus compiling core Cargo grammar features directly into the `vibegraph` binary (with on-demand cache for exotic Tier-1 packs) ensures local laptops work offline with zero runtime build tools.
4. **Local Laptop Memory Guardrails vs. Unbounded Native Caches:** Learning directly from `GitNexus`'s `lbug-config.ts` (`bufferManagerSize = 0` eating 80% RAM / `16× granuleRatio`) and VibeGraph's `CachingGraphRepository` (32 heap snapshots) + `useGraphData.loadGraph()` (dual `baseline+deep` fetch), the Rust engine defaults to immutable `memmap2` CSR (`graph.vgs`) + bounded `redb` (`~10–20 MB` cache) + `--max-memory 512M` + `--threads min(cores, 4)` + `50k` chunked streaming flushes, keeping steady-state RSS `<150 MB`.
5. **Local-First Zero-Config vs. Optional Enterprise SaaS Seam:** Requiring Postgres (`V1..V32`), Neo4j, and Docker Desktop for a single developer on a laptop is the #1 adoption killer. Therefore, **Local-First single-binary mode (`redb` + `graph.vgs` + `rust-embed` UI, zero external DB)** is the default; Enterprise/SaaS deployments opt into the Strangler-Fig Postgres Control Plane (`V1..V32`, OAuth2, JWT refresh rotation, billing, anti-abuse, optional Neo4j mirror) via `--control-plane-url` / config profile.

---

## 4. Part III — Target Unified Architecture & Latest Technology Stack (R3)

### 4.1 Target Two-Layer Multi-Language Engine

Synthesizing `GitNexus`'s `ParsedFile` + `ScopeExtractor` + Tarjan SCC `finalize` + `ScopeResolver` with `graphity`'s declarative `LanguageConfig` + bespoke extractors + `LanguageResolver` + SCIP + LLM fallback + VibeGraph's intra-procedural CPG/flow analyzers yields a clean two-layer Rust pipeline:

```text
  [Layer 1: Parallel Per-File Extraction (Rust rayon + Python Tier-4/SCIP Sidecar)]
    ├── Tier 1: Declarative Tree-sitter Engine (.scm query pack + LanguageSpec TOML/Rust)
    ├── Tier 2: SFC Maskers (Vue/Svelte/Astro/Blade/Razor), Bespoke/Regex, Manifests, SCIP
    ├── Tier 3: Intra-procedural CfgVisitor (BasicBlock, LocalVariable, READS/WRITES/CATCHES)
    └── Tier 4: Python Multimodal/LLM Semantic Worker (PDF, Office, Audio/Video, Docs, Configs)
          │
          ▼  ParsedUnit (Contract-Frozen JSON Schema / Arrow / Rust struct)
          │  { fileMeta(language), scopes[], defs[], imports[], typeBindings[],
          │    refs[], flowSites[], cfgData?, frameworkFacts[], rawNodes?, rawEdges? }
          │
  [Layer 2: Deterministic Workspace Resolution & Graph Synthesis (Pure Rust Core)]
    ├── Pass 1: Canonical ID Normalization & Salt Disambiguation
    ├── Pass 2: Import Graph + Tarjan SCC Reverse-Topo Fixpoint (re-export & wildcard closures)
    ├── Pass 3: Scope & Type Materialization (LEGB/block precedence, C3/trait/structural MRO)
    ├── Pass 4: Ordered Reference Resolution (receiver-bound -> free -> import-gated -> plugins)
    ├── Pass 5: Framework, Dispatch & Flow Overlays (Routes, DI, TRIGGERS, STEP_IN_FLOW, Leiden)
    └── Pass 6: Inter-procedural PDG/Taint & Epistemic Scoring (REACHING_DEF, CDG, TAINTED)
          │
          ▼  Unified KnowledgeGraph (snap-core mmap + LadybugDB/Neo4j + Tantivy + HNSW)
```

#### Core Contracts of `ParsedUnit`
- **File Metadata:** `relativePath`, `language` (canonical string, e.g., `"rust"`, `"typescript"`, `"java"`, `"bsl"`, `"markdown"`), `contentHash`, `byteLen`.
- **Lexical & Symbol IR:** `scopes[]` (lexical/namespace/module ranges), `defs[]` (`kind`, `name`, `qualifiedName`, `disambiguator` = normalized param types or `(startLine, startCol)`, `isExported`, `declaredType`, `typeParameters`), `parsedImports[]` (explicit, wildcard, namespace, re-export), `typeBindings[]`, `referenceSites[]` (structured receiver chains), `callableFlowSites[]`, `callResultAssignmentSites[]`.
- **CPG & Framework Side-Channels:** `cfgData` (`BasicBlock`s, `LocalVariable`s, `READS`/`WRITES`/`CATCHES` sites), `frameworkFacts[]` (HTTP routes, DI injections, pub/sub topics, MCP tools, ORM entities), and `rawNodes`/`rawEdges` for Tier 2/4 adapters.

### 4.2 4-Tier Universal Language Matrix (48+ Languages & Formats)

| Tier | Extraction Mechanism | Covered Languages & Formats (48+) | Emitted Capabilities |
|---|---|---|---|
| **Tier 1: Declarative Tree-sitter Engine** | Single Rust driver (`tree-sitter` `0.27.2` + `tree-sitter-language-pack` `1.25.0` + `tree-sitter-tags` `0.27.1`) executing `.scm` capture packs (`@scope.*`, `@declaration.*`, `@import.*`, `@type-binding.*`, `@reference.*`, `@call.*`) + declarative `LanguageSpec`. Zero per-language AST walker boilerplate. | **Systems (5):** C, C++, Rust, Zig, Objective-C<br>**JVM & .NET (5):** Java, Kotlin, Scala, Groovy, C#<br>**Web & Scripting (7):** TypeScript, TSX, JavaScript/JSX, Python, Ruby, PHP, Lua/Luau<br>**Mobile & Cloud (3):** Swift, Dart, Go<br>**Functional & Scientific (5):** Elixir, Erlang, OCaml, Julia, R<br>**Infra, Query & Shell (4):** Bash/Shell, SQL, Terraform/HCL, Solidity | Scopes, defs, imports, calls, member calls, heritage (`EXTENDS`/`IMPLEMENTS`), type refs, `LocalVariable`/`Property`, `isExported`, `language`. |
| **Tier 2: SFC, Bespoke, Manifest & SCIP Adapters** | **2A. SFC Maskers:** Preserve byte/line offsets for `<script>`/`@code` -> feed Tier 1.<br>**2B. Bespoke/Regex/Non-TS:** Grammars where Tree-sitter is weak or domain-specific.<br>**2C. Manifests:** Package/MCP dependency graphs.<br>**2D. SCIP Protobuf/JSON Adapter:** Official `scip.proto` 2-pass doc + global index ingestion (`origin: SCIP`, `confidence: 1.0`). | **SFC/Templates (6):** Vue, Svelte, Astro, EJS, Laravel Blade, Razor/CSHTML<br>**Legacy/ERP/DSL (12):** COBOL/JCL, Pascal/Delphi/DFM/LFM, 1C:BSL + 1C:EDT XML, Fortran (w/ CPP pass), Common Lisp, VB.NET, PowerShell, Robot Framework, Verilog/SystemVerilog, BYOND DM, Salesforce Apex, MSBuild/XAML<br>**Manifests & SCIP:** `Cargo.toml`, `package.json`, `pom.xml`, `build.gradle`, `go.mod`, `pyproject.toml`, `.mcp.json`, plus `scip-typescript`, `rust-analyzer scip`, `scip-java`, `scip-go`, `scip-python`, `scip-clang` | Template event bindings, legacy `CALL`/`COPY`/`PERFORM`, `DEPENDS_ON` package graph, compiler-exact `CALLS`/`IMPLEMENTS`/`TYPE_OF` upgrading Tier 1. |
| **Tier 3: Deep CPG/PDG & Framework Plugins** | **3A. `CfgVisitor`:** `BasicBlock`, `CFG`, `READS`/`WRITES`/`CATCHES`, iterative `REACHING_DEF`, post-dominator `CDG`, `CALL_SUMMARY`, taint (`TAINTED`/`SANITIZES`/`TAINT_PATH`).<br>**3B. `ScopeResolver` + `FrameworkOverlay`:** MRO/C3, Go structural interfaces, Rust `impl T for S`, Java JLS overload narrowing, C++ SFINAE, plus multi-framework route/DI/event plugins. | **Priority PDG/DFG (10):** Java, TypeScript/JS, Python, Go, Rust, C#, C, C++, PHP, Kotlin<br>**Frameworks:** Spring Boot/Cloud, NestJS/Next.js/Express/tRPC/Nuxt, FastAPI/Django/Flask, Gin/Echo, Laravel, ASP.NET Core, MCP servers | `BasicBlock`, `LocalVariable`, `CFG`, `REACHING_DEF`, `CDG`, `TAINTED`, `Route`, `Destination`, `Tool`, `INJECTS`, `ADVISED_BY`, `TRIGGERS`, `STEP_IN_FLOW`. |
| **Tier 4: Python Multimodal & LLM Fallback** | Sandboxed `<untrusted_source>`, schema-validated (`pydantic` + `normalize_id`), adaptive bisection (`_extract_with_adaptive_retry`), plus Leiden community labeling. | **Docs & Media (6+):** Markdown/MDX/RST, PDF papers, DOCX/XLSX, Images/Diagrams (VLM), Audio/Video (`faster-whisper`)<br>**Structured Configs:** JSON, YAML/Helm/K8s/Actions, TOML/INI, OpenAPI/Protobuf/GraphQL<br>**Fallback:** Unknown extensions or syntax-broken files | `Section`, `Concept`, `Rationale`, `REFERENCES`/`MENTIONS` (`origin: LLM`, `confidenceTier: INFERRED | AMBIGUOUS`), `Community` labels. |

*(Discovery rules inherited from `graphity`: `.vibegraphrc` language/extension overrides, content sniffing for `.h` ObjC/C++/C and `.m` ObjC/MATLAB, shebang dispatch, layered `.vibegraphignore`, and 3-stage secret/credential filtering.)*

### 4.3 Unified Graph Vocabulary & Embedded Hybrid Storage

#### Unified Storage-Neutral Schema
- **43 Canonical Node Kinds:** Keep VibeGraph's 16 (`Project`, `Package`, `File`, `Class`, `Interface`, `Enum`, `Record`, `DBModel`, `Method`, `Constructor`, `Field`, `Annotation`, `LocalVariable`, `Route`, `APIEndpoint`, `External`) and add **27 universal kinds**: `Folder`, `Module`, `Namespace`, `Function`, `Struct`, `Trait`, `Protocol`, `Category`, `TypeAlias`, `Typedef`, `Union`, `Impl`, `Macro`, `Const`, `Static`, `Variable`, `Property`, `Delegate`, `Template`, `Section`, `Concept`, `Rationale`, `BasicBlock`, `Destination`, `Tool`, `Community`, `Process`.
- **50+ Edge Types:** Keep VibeGraph's 30 (retaining `STEP_IN_FLOW`, `TRIGGERS`, `RESOLVES_TO`, `DISPATCH_CANDIDATES`, `HANDLES_ROUTE`, `READS`/`WRITES`/`CATCHES`) and add **PDG/Taint** (`CFG`, `REACHING_DEF`, `CDG`, `POST_DOMINATE`, `TAINTED`, `SANITIZES`, `TAINT_PATH`, `CALL_SUMMARY`), **Polyglot** (`ACCESSES`, `USES`, `INDIRECT_CALL`, `MIXES_IN`, `DEPENDS_ON`, `DECORATES`, `DECLARES`, `MENTIONS`), and **Overlays** (`MEMBER_OF`, `STEP_IN_PROCESS`, `ENTRY_POINT_OF`, `PUBLISHES_TO`, `CONSUMES_FROM`, `HANDLES_TOOL`, `CONDITIONAL_ON`, `ADVISED_BY`).
- **Mandatory Properties & Identity:** Every `File` and symbol node carries `language: String` and `isExported: Option<bool>`. Every edge carries `confidenceTier: Extracted | Inferred | Ambiguous`, `confidenceScore: f32`, `origin: Ast | Scip | Resolver | Llm | Runtime`, `reason: String`, `evidence: Vec<Evidence>`, and `staticGated: bool`. Node identity uses `canonical_id(project_id, kind, rel_path, qualified_name, disambiguator)` rather than Neo4j `{projectId, fullName}` alone; logical multi-edges key on `(source_id, type, target_id, flow_id/call_site_key)` so overlapping `STEP_IN_FLOW` traces never collide.

#### Storage Engine Architecture (Local-First `<150 MB` RSS Primary + Optional Enterprise Mode)
- **Primary Local-First Embedded Data Plane (Zero Docker, Zero Neo4j, Zero Postgres):**
  - **Immutable Read/Query Snapshots (`vibegraph-snap` (`graph.vgs`) via `memmap2` `0.9.12`):** Evolved directly from `graphity`'s `GRAPHSNP` CSR/CSC columnar format (`memchr::memmem` SIMD search, 16-entry front-coded `FcPool` + `lasso` string interning, atomic `std::fs::rename` publication proven by `winfs_probe`), removing Python completely from the writer/reader path (`<50 MB` RSS on 100k–2M nodes).
  - **Mutable Local Metadata & Incremental AST Cache (`redb` `4.6.0`):** Pure-Rust ACID B-tree (`~10–20 MB` bounded cache, zero mmap/page-size hazards) storing local project registry, file content hashes, incremental `ParsedUnit` cache, and user workspace preferences — replacing both Postgres and `CachingGraphRepository` for local single-user operation.
  - **On-Demand Bounded Cypher/PDG & Hybrid Search (`ladybugdb` `0.22.3`, `tantivy` `0.26.2`, `fastembed` `5.0.0`/`ort` `2.0.0-rc.15`):** `ladybugdb` replaces archived `kuzu` `0.11.3` only when deep Cypher/PDG graph queries are invoked, strictly clamped via explicit `buffer_manager_size`, `max_db_size`, `granuleRatio`-safe page sizing, and Unicode-safe paths (never `GitNexus`'s unbounded 80%-RAM / 8 TB defaults); `tantivy` + optional `fastembed` provide in-process BM25 + dense semantic search (`RRF_K = 60`).
- **Optional Legacy / Enterprise SaaS Mode:** Retain a `GraphSink` adapter for Neo4j 5.26 (`neo4rs`) and `sqlx` binding to the PostgreSQL Control Plane (`V1..V32`) strictly for teams opting into centralized multi-user SaaS or clustered Neo4j deployments.

### 4.4 Latest Verified Tri-Language Technology Stack

| Wing | Component | Verified Library & Version | Purpose & Key Caveat |
|---|---|---|---|
| **Rust Core** | Parsing & Grammars | `tree-sitter` `0.27.2`, `tree-sitter-language-pack` `1.25.0`, `tree-sitter-highlight` `0.27.2`, `tree-sitter-tags` `0.27.1`, `libloading` `0.9.1` | 370+ grammars (`ABI 15` compatible; compile core grammars statically or pre-warm `~/.cache/tree-sitter-language-pack/` for offline laptops) |
| **Rust Core** | Concurrency, Memory & FS | `rayon` `1.13.0`, `lasso` (`Rodeo` -> `RodeoResolver`), `tokio` `1.54.1`, `notify`, `memmap2` `0.9.12`, `memchr` `2`, `windows-sys` `0.59` | Bounded parallel parsing (`--threads min(cores,4)`), `u32` `Spur` string interning, OS file watcher, atomic `std::fs::rename` mmap swap |
| **Rust Core** | Graph, KV & Search | `redb` `4.6.0`, `memmap2` CSR (`graph.vgs`), `ladybugdb` `0.22.3` *(NOT archived `kuzu`)*, `petgraph` `0.8.3`, `fjall` `3.1.13`, `tantivy` `0.26.2`, `lancedb` `0.41.0`, `fastembed` `5.0.0`, `ort` `2.0.0-rc.15` | Bounded local ACID KV cache, zero-copy CSR snapshot, bounded Cypher/PDG engine, Tarjan SCC/Leiden/flow kernels, BM25, vector DB (`ort` pinned to `-rc.15`) |
| **Rust Core** | Single-Binary Server & MCP | `axum` `0.8.9`, `rmcp` `3.10.0`, `rust-embed`, `utoipa` `6.0.0`, optional `sqlx` `0.9.0` | Self-contained binary (`vibegraph`) serving embedded `vibegraph-web` UI + REST/WS/SSE + Streamable HTTP/stdio MCP; `sqlx` only active in Enterprise Postgres mode |
| **Rust Core** | FFI Bridges | `pyo3` `0.30.1`, `maturin` `1.16.0`, `napi` `3.16.1` | Thin batch `PyO3` wheels (`buffer` protocol without `abi3` on Python <3.11); never N-API Tree-sitter/LadybugDB in Node |
| **TypeScript** | Obsidian Graph View & Web UI | `vue` `^3.5.32`, `vite` `^8.0.16`, `sigma` `3.0.3` *(v4 is preview)*, `@sigma/edge-curve` `^3.1.0`, `graphology` `0.26.0`, `graphology-layout-forceatlas2`, `graphology-layout-noverlap`, `@cosmos.gl/graph` (lazy Tier-2), `oxc-parser` `0.159.0`, `@biomejs/biome` `2.6.8`, `vitest` `5.1.0` | Upgrades `vibegraph-web/` to interactive WebGL ForceAtlas2 + 24-frame auto-sleep + optional GPU Cosmos (`>15k` nodes); Leiden clustering runs in Rust core |
| **TypeScript** | Contracts, MCP & `n8n` | `openapi-typescript` `7.13.0`, `orval` `8.48.0`, `@modelcontextprotocol/sdk` `1.32.2`, `n8n-workflow`, `n8n-core`, `@n8n/node-cli`, `pnpm` | Auto-generated TS clients from `utoipa` `openapi.json`; opt-in `n8n-nodes-vibegraph` (`pnpm` required; 0 MB idle when unused locally) |
| **Python** | Grammars, AI & Eval *(Optional)* | `tree-sitter-language-pack` `1.25.0`, `tree-sitter>=0.25`, `pydantic` `2.14.3`, `litellm` `1.109.1`, `langgraph` `1.2.22`, `pydantic-ai` `2.68.0`, `pypdf`/`pymupdf`, `faster-whisper`, `uv` `0.13.8`, `ruff` `0.17.4`, `pytest` `9.2.0`, `hypothesis` `6.170.15`, `maturin` `1.16.0` | Optional Tier-4 multimodal/LLM batch pipelines, SCIP adapters, and 48-language golden-corpus/fuzzing harnesses (`tree-sitter <0.25` fails ABI 15) |

---

## Architectural Deep-Dive: Local-First Low-RAM Engine & Obsidian-Grade Graph View Architecture

### A. Local-First Ultra-Low RAM/CPU Engine (`<150 MB` Steady-State RSS on Any Laptop)

#### A.1 Quantifying the Current VibeGraph Local Footprint Problem
Running VibeGraph locally today requires provisioning a 4-container server stack (`docker-compose.yml:1-284`, `Dockerfile:29`): `postgres:16.11-alpine`, `neo4j:5.26-community` (`1G` heap + `512M` pagecache + `mem_limit: 2g`), `cadvisor:0.54.0`, and the Spring Boot `backend` (`-XX:MaxRAMPercentage=75.0`) + `frontend` Nginx. Before parsing a single repository file, this imposes a **`~2.5–4.5 GB` baseline RAM tax**. During ingestion and serving, three additional memory multipliers trigger laptop swap/OOM:
1. **Per-Thread Parser & AST Accumulation (`ParserServiceImpl.java:460-540`, `AnalyzeServiceImpl.java:107-162`):** Spawns `min(totalFiles, availableProcessors)` worker threads, each allocating a `ThreadLocal<JavaParser>` with its own `CombinedTypeSolver` + `JavaParserTypeSolver`, and buffers all `List<ParseResult>` / `allNodes` (`<=200,000`) / `allEdges` (`<=600,000`) in JVM heap before flushing one Neo4j transaction.
2. **32-Snapshot JVM Heap Cache (`CachingGraphRepository.java:50-104`):** Retains up to `MAX_ENTRIES = 32` full-project `GraphDataResponse` object graphs on the JVM heap (`TTL_MILLIS = 5 min`).
3. **Redundant Dual Frontend Payload (`useGraphData.ts:82-90`, `stores/graph.ts:13-25`):** `useGraphData.loadGraph()` fires **two concurrent full-graph HTTP requests** (`mode: 'baseline'` AND `mode: 'deep'`) on initial page open, merges them, and retains `baselineGraphData`, `deepGraphData`, and `graphData` simultaneously in browser Pinia memory.

#### A.2 Single-Binary Rust Architecture & Memory Budget Controls
To run smoothly on any 8 GB laptop with **zero Docker, zero JVM, zero Neo4j, and zero Postgres**, VibeGraph consolidates into a single statically-linked Rust binary (`vibegraph`, `~15–25 MB`):

```text
  $ vibegraph open . --max-memory 512M --threads 4
  ┌──────────────────────────────────────────────────────────────────────┐
  │ Single Rust Binary (`vibegraph`, ~15–25 MB)                          │
  │  ├── Embedded UI (`rust-embed`): static `vibegraph-web/` dist        │
  │  ├── `axum` HTTP/WS + `rmcp` MCP (stdio / Streamable HTTP / SSE)     │
  │  ├── Bounded Rayon Pool (`--threads min(cores, 4)`):                 │
  │  │     parse 1 file ─▶ extract `ParsedUnit` ─▶ `drop(tree)` ASAP     │
  │  ├── String Interner (`lasso::Rodeo` ─▶ `lasso::RodeoResolver`):      │
  │  │     deduplicates paths/names/types into `u32` `Spur` IDs          │
  │  ├── Chunked Streaming Ingestion (`50k` batch flush, `--max-memory`) │
  │  └── Dual Local Store (`<150 MB` Steady-State RSS):                  │
  │        ├── `redb` (~10–20 MB cache): mutable metadata, hashes, ASTs  │
  │        └── `graph.vgs` (`memmap2` CSR + 16-entry `FcPool` + SIMD)    │
  └──────────────────────────────────────────────────────────────────────┘
```

1. **Single-Binary Delivery (`axum` + `rmcp` + `rust-embed`):** Running `vibegraph serve` or `vibegraph open <repo>` binds `127.0.0.1:8080`, serves the compiled Vue 3.5 SPA directly from memory via `rust-embed`, and exposes MCP over `stdio` or `POST /mcp`. Zero container daemon overhead.
2. **Bounded Rayon Parse Pool & Immediate `drop(tree)`:** Default `--threads` is capped at `min(num_cpus, 4)` to prevent CPU thermal throttling and stack/arena bloat on thin laptops. Each worker parses one file at a time with `tree-sitter`, extracts `ParsedUnit` facts, and executes **`drop(tree)` immediately** — never retaining CSTs in memory and never suffering Node/C++ `CallbackInput` leaks (`GitNexus/src/storage/parsedfile-store.ts`).
3. **`lasso::Rodeo` -> `lasso::RodeoResolver` Interning & `FcPool` Serialization:** Repeating package prefixes, file paths, and type signatures are interned during ingestion into compact `u32` `Spur` keys via `lasso::Rodeo`, frozen read-only into `lasso::RodeoResolver` post-parse, and serialized into `graph.vgs`'s NUL-delimited `Pool` (with SIMD `memchr::memmem` substring scan) + **16-entry front-coded `FcPool`** (modeled directly on `graphity/native/snap-core/src/pool.rs:63-210`).
4. **Dual-Layer Storage (`redb` + `memmap2` CSR `graph.vgs`):**
   - **`redb` (`~10–20 MB` cache):** Pure-Rust ACID B-tree holding mutable project metadata, incremental file hashes, and compressed per-file `ParsedUnit` records. Zero external DB process and immune to C++ `mmap`/`CreateFileA` pitfalls.
   - **`memmap2` Immutable CSR Snapshot (`graph.vgs`):** Modeled on `snap-core` (`header.rs:13-32`, `reader.rs:9-44`, `graph.rs:507-576`) with 4 KiB-aligned sections, CSR/CSC adjacency arrays, and atomic `std::fs::rename` swaps (`winfs_probe` 1,000/1,000 pass). Because `graphity`'s `snap-core` measured **`42 MB` private bytes after open / `135 MB` after queries** on 2M-node `ERP2` (even *with* Python `SnapBackend` dict caches), a pure Rust `graph.vgs` + `redb` runtime comfortably achieves **`<150 MB` steady-state RSS** (typically `~45–90 MB` on 100k–2M nodes).
5. **CLI Resource Guardrails (`--max-memory 512M`), Layer-2 Spill-to-Disk, & Chunked Streaming (`50k` Flush):** Exposes `--max-memory <MB>` (default `512M` on 8 GB laptops) and `--threads <N>`, flushing intermediate edges/symbols in **`50k`-item chunks** to disk/staging buffers rather than accumulating `200k`/`600k` monolith transactions in RAM. During workspace-wide Layer-2 resolution (`Tarjan SCC` / `ScopeResolver`) on 2M–5M-node monorepos, a tracking allocator / memory budget monitor enforces `--max-memory 512M` by triggering `redb`-backed per-SCC symbol sharding and reverse-topological SCC streaming (loading only the active SCC's exported symbol tables and releasing resolved SCC arenas before loading downstream SCCs). Optional `ladybugdb` Cypher queries enforce strict bounded `buffer_manager_size` + `granuleRatio`-safe page checks (`GitNexus/src/core/lbug/lbug-config.ts:405-408`).
6. **Frontend Skeleton-Only Fetch (`useGraphData.loadGraph()` Fix):** Eliminate the dual concurrent `baseline` + `deep` fetch in `vibegraph-web/src/composables/useGraphData.ts:82-90` and triple-copy retention in `stores/graph.ts:13-25`. Initial load fetches **`mode=baseline` skeleton only** (or top-K architectural hubs), while `deep` CPG nodes, `Local Graph` neighborhoods, and `Source` slices load lazily on demand.

---

### B. Obsidian-Grade Graph View Upgrade (`vibegraph-web/`)

#### B.1 Verified Current Graph View Bottlenecks
Direct inspection of `vibegraph-web/src/` reveals why the current graph view feels rigid and heavy compared to Obsidian Graph View:
- **Static Pinned 300-Tick Layout (`lib/layout/d3LayoutWorker.ts:60-169`, `composables/useSigma.ts:461-485`):** Runs a fixed `TICKS = 300` loop (`ALPHA_DECAY = 0.02`, `VELOCITY_DECAY = 0.3`, `CHARGE_STRENGTH = -3000`, `CHARGE_DISTANCE_MAX = 5000`, `LINK_DISTANCE = 150`, `CENTER_STRENGTH = 0.02`, `forceCollide(drawRadius + 100)`), then hard-pins every node (`n.fx = n.x; n.fy = n.y` at `lines 160-168`). There is no live organic settling, no velocity auto-sleep, and no interactive force sliders.
- **2D `<canvas>` Per-Frame Ghost Redraw (`lib/ghostLayer.ts:51-168`, `lib/focusMode.ts:279-363`):** On hover/selection, `createSelectionFocusReducers` hides unrelated nodes/edges in Sigma WebGL (`hidden: true`) and `attachGhostLayer` spins up a separate 2D `<canvas>` (`beforeLayer: 'edges'`) that iterates `partition.backgroundEdges` and `partition.backgroundNodes` via `sigma.graphToViewport()` + `context.arc()`/`lineTo()` on **every `afterRender` frame** (`ghostLayer.ts:152`).
- **Straight Lines & No Motion Culling (`composables/useSigma.ts:126,134-135`):** Configures `defaultEdgeType: 'line'` even though `@sigma/edge-curve ^3.1.0` is already installed (`package.json:20`), and sets `hideEdgesOnMove: false`.
- **Binary Label Cutoff (`lib/sigmaRenderers.ts:123-167`):** `drawTextOnlyNodeLabel` scales font size piecewise without continuous alpha fading, causing labels to pop abruptly at `SIGMA_LABEL_RENDERED_SIZE_THRESHOLD = 8`.
- **Missing Controls & Local Graph (`FilterPanel.vue`, `graphFilters.ts:53`, `GraphCanvas.vue:325-329`):** `FilterPanel.vue` does not expose `hideIsolatedNodes` even though `graphFilters.ts:53` already implements it, and double-clicking a node (`GraphCanvas.vue:325-329`) merges 1-hop neighbors into the global graph (`expandNode(projectId, nodeId, 1)`) instead of opening an Obsidian-style isolated Local Graph.

#### B.2 The 5-Part Obsidian-Grade Upgrade Blueprint

| # | Upgrade Pillar | Exact Implementation in `vibegraph-web/src/` | Performance & UX Outcome |
|---|---|---|---|
| **1** | **Dual-Tier WebGL Engine + 24-Frame Velocity Auto-Sleep** | **Tier 1 (`<= 15,000` nodes):** Replace `d3LayoutWorker.ts` 300 static ticks with **`graphology-layout-forceatlas2/worker`** (Barnes-Hut $O(N \log N)$) + **`graphology-layout-noverlap`** post-pass (matching `GitNexus/gitnexus-web/src/hooks/useSigma.ts:93-130, 1439-1477`). Track max/avg node displacement per tick; when displacement `< epsilon` for **`24` consecutive frames** (`TREE_LAYOUT_STABILITY_FRAMES = 24` pattern at `GitNexus useSigma.ts:135, 1061-1078`), `kill()` the worker and stop `requestAnimationFrame`. Auto-wake on node drag or `Forces` slider change.<br>**Tier 2 (`> 15,000` nodes):** Lazy-load **`@cosmos.gl/graph`** (`Float32Array` GPU layout) for `15k–200k` nodes on discrete/capable GPUs via an opt-in Local-First streaming/un-clamped endpoint (`GET /api/projects/{id}/graph/stream?unclamped=true` or local `nodeLimit=-1` override) triggered **only when the user explicitly exits Safe Mode** (`GRAPH_SAFE_NODE_LIMIT = 3000` / community meta-graph aggregation inspired by `graphity/exporters/html.py:534-586`), while default `GET /api/projects/{id}/graph` preserves the `10,000`/`30,000` clamp when `nodeLimit=0&edgeLimit=0`. | Live organic Obsidian physics when interacting; **0% CPU/GPU at rest** on laptops; scales from 500 to 200k nodes smoothly. |
| **2** | **Pure WebGL Hover Spotlight (Retire `ghostLayer.ts`)** | Delete `attachGhostLayer` (`ghostLayer.ts:51-168`) and stop setting `hidden: true` on non-focused nodes in `focusMode.ts`. Adopt GitNexus's pure WebGL `nodeReducer` + `edgeReducer` (`useSigma.ts:471-679`) with `zIndex: true`: dim unrelated nodes/edges toward canvas background (`#0f172a`) via `dimColor()` + `0.6x` size, promote hovered/selected node (`1.5x` + soft halo ring in `drawHighlightNodeHover`, `zIndex: 2`) and 1-hop/flow neighbors (`1.2x`), enable `@sigma/edge-curve` curved/arrow edges, and set `hideEdgesOnMove: true` above threshold. | Eliminates per-frame JS 2D `<canvas>` `graphToViewport()` + `arc()` overhead; silky 60 FPS pan/zoom/hover. |
| **3** | **Semantic Zoom LOD (`Text fade threshold`)** | Upgrade `drawTextOnlyNodeLabel` (`sigmaRenderers.ts:123`) from binary `SIGMA_LABEL_RENDERED_SIZE_THRESHOLD = 8` culling to a continuous alpha curve: `alpha = clamp((renderedNodePx - fadeThreshold) / fadeRange, 0, 1)` driven by the `Text fade threshold` slider; skip `strokeText`/`fillText` completely when `alpha <= 0.02`. | Smooth Obsidian-style label emergence as you zoom in; zero visual popping or frame spikes at fit zoom. |
| **4** | **Obsidian 4-Group Floating Drawer** | Consolidate `FilterPanel.vue` + `LegendPanel.vue` into a sleek collapsible top-right glassmorphic drawer with Obsidian's exact 4 groups:<br>• **Filters:** Search box (`path:`, `type:`, `tag:`, `-exclude`), Node/Edge type toggles, **Orphans** (`hideIsolatedNodes`, wiring `graphFilters.ts:53`), **Hide Tests/Generated**.<br>• **Groups:** Dynamic query-to-color rules (e.g. `path:controller -> #F59E0B`, `community:* -> COMMUNITY_COLORS[10]`, live swatch counts).<br>• **Display:** **Arrows** toggle, **Text fade threshold** slider, **Node size** slider, **Link thickness** slider, **Edge labels** toggle, **Animate** button (BFS wave-front reveal).<br>• **Forces:** Live **Center force**, **Repel force** (`scalingRatio`), **Link force** (`edgeWeightInfluence`), **Link distance** sliders wired to the ForceAtlas2 WebWorker (+ **Reset defaults**). | Full Obsidian parity inside a clean workspace without cluttering the canvas. |
| **5** | **Global <-> Local Graph (Depth 1–5) + Blast Radius + Code Inspector** | Add a **Global \| Local** mode pill in `GraphCanvas.vue` top bar (plus node double-click / context action option). In **Local Graph** mode, query `graphApi.getNeighbors(projectId, nodeId, depth)` (`depth = 1..5`) or `graphApi.getImpact(projectId, nodeId, depth, profile)` (`api.ts:456-476`), render a focused subgraph colored by hop distance / Blast-Radius severity (`willBreak` red, `likelyAffected` orange, `mayNeedTesting` amber), settle with local ForceAtlas2 (`<50 ms`), and dock `CodeViewerModal.vue` as a toggleable split-pane Code Inspector beside the canvas. | Instant local neighborhood exploration, impact triage, and source reading in one unified view. |

---

## 5. Part IV — Opt-In `n8n` Workflow Automation & AI Agent Integration Blueprint (R3)

### 5.1 Local-First Default (`0 MB` Idle) & Two-Tier `n8n` Architecture

On personal laptops, **`n8n` is strictly opt-in (`0 MB` idle RSS by default)**: the `vibegraph` Rust binary does not bundle, spawn, or require `n8n`, Redis, or Docker Compose. Local users who want automation can bridge on demand via:
- **Zero-Footprint Bridge:** Pass `--webhook-url <URL>` on `vibegraph watch` / `vibegraph analyze`, or point an existing `n8n` instance at VibeGraph's embedded MCP Streamable HTTP endpoint (`POST http://127.0.0.1:8080/mcp`).
- **Optional Lightweight Local `n8n` Profile:** When running `n8n` locally alongside `vibegraph`, launch a single ephemeral process (`npx n8n`) or capped single container (`docker run --memory=512m ...`) — never a mandatory multi-container stack.
- **Local vs. Enterprise Auth:** In default Local-First single-user mode (`127.0.0.1`), local `/mcp` and `n8n` calls require zero Postgres tables (optional local `--mcp-token` bearer secret). In Optional Enterprise/SaaS mode, `X-API-Key` + org-scoped `Authorization: Bearer` authenticate against the Postgres Control Plane (`V1..V32`).

To eliminate manual CI glue and empower AI DevOps agents when `n8n` is enabled, VibeGraph exposes a **two-tier `n8n` architecture**:

#### Tier A — Zero-Code AI Agent MCP Connection (`mcpClientTool`)
- **Node:** `@n8n/n8n-nodes-langchain.mcpClientTool` (`toolmcp`) connected to `n8n` AI Agent `ai_tool` ports.
- **Verified Transport Requirement:** Must use **`typeVersion >= 1.1`** with `serverTransport: "httpStreamable"` pointing at `POST {baseUrl}/mcp`. (`typeVersion === 1` only supports legacy `sse` / `sseEndpoint`, which fails against VibeGraph's `protocol: STREAMABLE` `/mcp` endpoint in `application.yaml:101`). We also add optional legacy `GET /sse` + `POST /messages` fallback in Rust `rmcp` (mirroring `GitNexus/src/mcp/http-transport.ts`) for older `n8n` self-hosted instances.
- **Auth Parity Gap & Fix:** Currently, `ApiKeyAuthFilter.java:41,77,96,141-151` authenticates `X-API-Key: vbg_...` bound to a *single* `projectId` (`hasValidProjectBinding`), causing `n8n` `bearerAuth` to fail `401`.
  - **Immediate Workaround:** Configure `mcpClientTool` with `headerAuth` (`X-API-Key: vbg_...`) per project in Enterprise mode.
  - **Target Upgrade (Phase 1):** Support **both** local `--mcp-token` (Local-First mode) and `X-API-Key` / org-scoped `Authorization: Bearer` (`timingSafeEqual` + multi-project `projectIds[]` claim in Enterprise mode) so a single `n8n` credential handles multi-repo workflows.

#### Tier B — Official Custom Package: `n8n-nodes-vibegraph`
- **Toolchain:** Scaffolded with `pnpm` + `@n8n/node-cli` (`n8n-node dev|build|lint|release`) + `n8n-workflow` + `n8n-core`, adhering to `"n8n"` `package.json` registration (`dist/nodes/*/*.node.js`, `dist/credentials/*.credentials.js`).
- **Node 1 — `VibeGraph` Action Node (Declarative + `usableAsTool: true`):**
  - Declarative `requestDefaults` + `routing` auto-generated from `utoipa` `openapi.json` (`Import GitHub`, `Import Archive`, `Analyze Project`, `Push Patch`, `Get Impact`, `Get Neighbors`, `Trace Endpoint`, `Verify Change`, `Explain Failure`, `Get Architecture`, `Export Report`).
  - `usableAsTool: true` exposes deterministic actions directly to `n8n` AI Agents (requiring self-hosted `N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE=true` documented in setup).
- **Node 2 — `VibeGraphTrigger` (Webhook + Poll Triggers):**
  - **Webhook (`IWebhookFunctions` + `webhookMethods.default.{checkExists, create, delete}`):** Registers signed HMAC-SHA256 webhooks on VibeGraph (`axum` event bus) for `analysis.completed`, `analysis.failed`, `patch.applied`, `drift.detected`, and `impact.high_risk`.
  - **Poll (`IPollFunctions`):** Fallback polling via `GET /api/projects/{id}` (`lastAnalyzedAt` cursor in workflow static data) for firewalled environments.
- **Sticky-Session Note for `n8n` `MCP Server Trigger` (`mcptrigger`):** If teams also expose `n8n` workflows outward as MCP servers in queue mode, load balancers MUST enable sticky-session routing on `mcp-session-id`.

### 5.2 Four End-to-End Enterprise `n8n` Workflow Blueprints

#### Workflow 1: PR Impact & Risk Gate
```text
[GitHub/GitLab Trigger: pull_request.opened | synchronize]
  ──(HMAC verified)──▶ [VibeGraph Node: Push Patch / Import GitHub Ref (202)]
                            │
                            ▼ (Wait for VibeGraphTrigger: analysis.completed)
                       [VibeGraph Node: verify_change(changedFiles)]
                            │
                            ▼
                       [n8n AI Agent + mcpClientTool (/mcp httpStreamable)]
                         ├── calls get_impact_analysis(depth=3, profiles: dependency, structural, type-data-flow)
                         ├── calls plan_code_change(changeRequest, targetNodes)
                         └── calls find_related_tests(files)
                            │
                            ▼
                       [IF riskLevel == HIGH/CRITICAL or affectedRoutes > 0]
                         ├── True  ──▶ [GitHub PR Comment (Markdown blast radius + test cmds) + Commit Status: failure/review_required]
                         └── False ──▶ [GitHub PR Comment (summary) + Commit Status: success]
```

#### Workflow 2: Incremental Auto-Indexing & Drift Sync
```text
[Git Push Webhook / Local Chokidar Webhook]
  ──▶ [Compute added/modified/deleted files]
  ──▶ [VibeGraph Node: POST /api/projects/{id}/patch (or /current/patch)]
         ├── if requiresAnalyze == true ──▶ [POST /api/projects/{id}/analyze]
         └── wait for status == ANALYZED (handle 402 credit exhausted / 409 concurrent limit via alert branch)
  ──▶ [Diff graph nodeStats/edgeStats & newly exposed APIEndpoints]
  ──▶ [Slack / Discord Digest: new routes, changed symbols, PDG taint alerts]
```

#### Workflow 3: Production Incident Root-Cause Triage
```text
[Sentry / PagerDuty Webhook]
  ──▶ [Redis/Static-Data Deduplication by stack fingerprint]
  ──▶ [n8n AI Agent + mcpClientTool (/mcp httpStreamable)]
         ├── calls explain_failure_path(stackTrace, includeSource=true, maxFrames=20)
         ├── calls get_method_cpg_context(profile="full", includeSource=true)
         └── calls find_related_tests(methodId)
  ──▶ [Branch: if projectFrameCount == 0 -> post external-only diagnostic note; never hallucinate]
  ──▶ [Create Jira / Linear Incident Ticket with CPG trace & reproduction commands]
  ──▶ [Slack Interactive Escalation (Human Approval Gate)] ──(Approved)──▶ [Open Draft Fix PR]
```

#### Workflow 4: Scheduled Architecture Drift Audit
```text
[n8n Cron Schedule Trigger (e.g., weekly Monday 07:00)]
  ──▶ [VibeGraph Node / MCP: list_projects]
  ──▶ [Loop Over Projects]
         ├── calls get_project_architecture(projectId)
         ├── calls get_layer_pattern(layer: PRESENTATION|SERVICE|DATA_ACCESS|DOMAIN)
         └── compares layer counts, cyclic dependencies, & taint sink changes vs stored baseline
  ──▶ [Generate Markdown + Mermaid Architecture Drift Report]
  ──▶ [Email / Slack Executive Digest + Auto-create Jira Tech-Debt Epic on threshold breach]
```

---

## 6. Part V — Unrestricted 100-Engineer Parallel Implementation Plan (R3)

### 6.1 100-Engineer Squad Topology & Day-1 Contract Freeze

To ship at maximum velocity without cross-language merge conflicts, `PORT_HASH` duplication, or laptop memory regressions, organize the 100 engineers into **1 Contract Cell + 3 Language Wings** (embedding dedicated **Local-First Memory/Perf** and **Obsidian Graph View** pods):

| Wing / Squad | Headcount | Sub-Pods & Ownership | Hard Boundary Rules (CI-Enforced) |
|---|---:|---|---|
| **0. Architecture & Contracts Cell** | **6** | `schemas/` (OpenAPI 3.1 via `utoipa`, `ParsedUnit` JSON Schema + Arrow/Protobuf, 18+ MCP tool JSON Schemas, STOMP/Webhook/SSE schemas, Golden 48-lang test corpus, `<150 MB` RSS & 60 FPS WebGL perf budgets) | **Day-1 Freeze:** Every schema change generates Rust (`utoipa`), TS (`openapi-typescript` + `orval`), and Python (`pydantic` v2) types in CI. Breaking changes or RSS budget regressions fail PRs. |
| **1. Rust Core Engine Wing** | **44** | **Pod 1A (14) — Tier 1–2 Extraction:** `vibegraph-parse` (`tree-sitter` `0.27.2` + `language-pack` `1.25.0`, `.scm` packs, SFC maskers, bespoke/regex, `scip.proto`, bounded `rayon` pool w/ immediate `drop(tree)`).<br>**Pod 1B (11) — `ScopeResolver` & CPG/PDG:** `vibegraph-resolve` (`ScopeExtractor`, Tarjan SCC `finalize`, MRO/traits/overloads, `CfgVisitor` PDG/taint, `FlowAnalyzer`, framework overlays).<br>**Pod 1C (11) — Local-First Memory/Perf & Storage Pod:** `vibegraph-store` (`lasso` `Rodeo`/`RodeoResolver` string interning, `redb` `4.6.0` ~10–20 MB cache, `memmap2` CSR `graph.vgs` w/ 16-entry `FcPool` + SIMD `memchr`, `--max-memory 512M` / `--threads` guardrails, `50k` chunked streaming flush, bounded `ladybugdb` `0.22.3`, `tantivy`, `fastembed`/`ort`, Leiden clustering).<br>**Pod 1D (8) — Single-Binary Server, Auth & PyO3:** `vibegraph-server` (`axum` `0.8.9`, `rmcp` `3.10.0` `/mcp` + `/sse`, `rust-embed` static `vibegraph-web`, STOMP/SSE, `notify` watcher, optional `sqlx` Postgres port) + `vibegraph-py` (`pyo3` `0.30.1`/`maturin`). | **Sole owner** of AST extraction, scope resolution, traversal, impact/scoring, persistence, and HTTP/WS/MCP endpoints. Zero JS/Python callbacks on query hot paths. Zero `CreateFileA`/ANSI Windows APIs. Zero mandatory Docker/JVM/DB processes in local mode. |
| **2. TypeScript Web, `n8n` & IDE Wing** | **30** | **Pod 2A (14) — Obsidian Graph View & Web UI Pod:** `vibegraph-web` upgrade (`graphology-layout-forceatlas2/worker` + `noverlap` + 24-frame Velocity Auto-Sleep, lazy `@cosmos.gl/graph` GPU Tier-2 + `GRAPH_SAFE_NODE_LIMIT = 3000` / community meta-graph fallback, pure WebGL `dimColor()` spotlight retiring `ghostLayer.ts`, `@sigma/edge-curve` arrows, continuous `Text fade threshold` LOD, Obsidian 4-Group Floating Drawer, Global <-> Local Depth 1–5 + Blast-Radius + docked `CodeViewerModal.vue` split-pane, skeleton-only `useGraphData.loadGraph()`, generated `openapi-typescript` client).<br>**Pod 2B (8) — Opt-In `n8n` Automation:** `n8n-nodes-vibegraph` (`pnpm`, `@n8n/node-cli`, declarative REST + Webhook/Poll triggers + `usableAsTool`), 4 workflow JSON templates, `mcpClientTool` docs/setup (0 MB idle by default).<br>**Pod 2C (8) — CLI & IDE:** Thin `vibegraph-cli` (`npx` wrapper downloading prebuilt single Rust binary + polyglot `scanner.js` + `mcp-proxy`), VS Code / Cursor / JetBrains thin MCP/LSP extensions. | **Zero Node.js N-API native addons** (`tree-sitter`/`@ladybugdb/core` banned in Node). **Zero graph traversal algorithms** duplicated in TS (consume Rust REST/MCP/SSE). **Zero 2D `<canvas>` per-frame ghost redraws**. |
| **3. Python Multimodal, ML & Eval Wing** *(Optional Sidecar / QA)* | **20** | **Pod 3A (8) — Tier-4 Multimodal/LLM:** `vibegraph-multimodal` (`litellm`, `langgraph`, `pydantic-ai`, `pypdf`/`pymupdf`, `faster-whisper`, `<untrusted_source>` bisection).<br>**Pod 3B (6) — SCIP & ML Rerankers:** `vibegraph-scip` (orchestrates `scip-*` indexers -> `ParsedUnit`/`SCIP` batches) & custom embedding/reranking models.<br>**Pod 3C (6) — 48-Lang Eval, RSS & Chaos QA:** `vibegraph-eval` (`pytest`, `hypothesis`, receiver-resolution shape matrix, parity differential tests, `<150 MB` RSS & `--max-memory` laptop stress benchmarks). | **Coarse-grained `PyO3` only** (`ingest_parsed_units`, `query_subgraph_arrow`); **zero `PORT_HASH` duplication** of BFS/DFS/scoring in Python; **0 MB runtime dependency** for default local Rust CLI/UI users. |

### 6.2 Local-First Default & Optional Enterprise Strangler-Fig Seam

VibeGraph decouples **Local-First single-user execution (Default)** from **Optional Legacy/Enterprise SaaS execution** across 4 clean contract seams verified across `SecurityConfig.java`, `McpServerConfig.java`, `WebSocketConfig.java`, `GraphController.java`, and `src/main/resources/db/migration/`:

1. **Local-First Zero-DB Mode (Default) vs. Optional PostgreSQL Control Plane (`V1..V32`):** On any personal machine/laptop, `vibegraph` boots directly from a single Rust binary backed by `redb` + `graph.vgs` (`memmap2` CSR) + `rust-embed` UI — requiring **zero Postgres, zero Neo4j, and zero Docker**. For centralized Enterprise/SaaS deployments, Flyway migrations `V1..V32` (and optional Supabase `V1`) remain intact behind an `axum` + `sqlx` (or Spring Security) gateway enforcing JWT HS512 / BCrypt `vbg_...` API-key / `ip_blocks` / `credit_ledger` tables.
2. **Exact REST Data-Plane Envelopes (`ApiResponse<T>`):** Preserve `{ "success", "data", "error": { "code", "message", "details" } }`, `204 No Content` deletes, `202 Accepted` async import/analyze, `ProjectResponse` (`@JsonIgnore rootPath`), `GET /api/projects/{id}/graph` preserving the `10,000`/`30,000` default clamp when `nodeLimit=0&edgeLimit=0` (with `mode=baseline` skeleton default for `useGraphData`), while Local-First mode exposes an opt-in streaming/un-clamped endpoint (`GET /api/projects/{id}/graph/stream?unclamped=true` or local `nodeLimit=-1` override) only when the user explicitly exits Safe Mode (`GRAPH_SAFE_NODE_LIMIT = 3000`) to inspect `15k–200k` nodes in Tier-2 `@cosmos.gl/graph`; also preserve `GET /graph/neighbors`, `GET /graph/impact`, `POST /patch` (`PatchRequest`/`PatchResult`), and `GET /source` secret redaction. Add new fields (`language`, `confidenceTier`, `origin`) as backward-compatible optional/additive JSON properties.
3. **Exact STOMP & SSE Realtime Seam:** Preserve `/ws/graph-updates` (SockJS + STOMP `/topic/projects/{id}/updates` emitting `FULL_UPDATE` / `INCREMENTAL`, and `/topic/projects/{id}/status` emitting `ANALYZING` `0..100` / `ANALYZED` / `FAILED`), while adding opt-in `--webhook-url` Webhook + SSE streams for `n8n`.
4. **Exact 18 MCP Tool Contracts (`POST /mcp`):** Preserve all 18 registered `@Tool` names and `@ToolParam` / DTO response schemas from `McpServerConfig.java:51-100` (`list_projects`, `get_project_architecture`, `get_class_context`, `get_impact_analysis`, `get_layer_pattern`, `trace_endpoint`, `find_references`, `get_source_file`, `search_source`, `get_method_source`, `get_method_cpg_context`, `find_related_tests`, `suggest_test_plan`, `plan_code_change`, `explain_failure_path`, `get_project_conventions`, `verify_change`, `explain_compile_error`), including `MeteredToolCallback`'s critical behavior: **removing `projectId` from JSON Schema `required` and injecting it from `X-API-Key` context** (or active local workspace in Local-First mode). Extend with new polyglot/GitNexus-inspired tools (`pdg_query`, `detect_changes`, `cypher`, `graph_rename`) and org-scoped `Authorization: Bearer` support.

### 6.3 Unrestricted Phased Roadmap (Phases 0–7)

| Phase | Parallel Streams Across Wings | Concrete Deliverables | Mandatory Exit Gate (Verification) |
|---|---|---|---|
| **Phase 0: Contract Freeze & Workspace Bootstrap** | **Contracts Cell + All Leads (6 + Wing Leads)** | - Initialize `vibegraph-rs` Cargo workspace (`utoipa` OpenAPI + `ParsedUnit` JSON Schema + MCP 18+4 schemas).<br>- Auto-generate TS (`openapi-typescript`) & Python (`pydantic`) packages.<br>- Stand up Mock OpenAPI/MCP Server so TS & Python wings start Day 2 unblocked.<br>- Freeze `<150 MB` RSS budget harness (`--max-memory 512M` / `--threads`) and 60 FPS WebGL perf test suite. | `openapi-diff` passes; `cargo check`, `pnpm type-check`, `pytest` smoke green; 48-language golden corpus checked into eval repo. |
| **Phase 1: Local-First Single-Binary Core & Storage Foundation** | **Rust (Pods 1C, 1D) + TS (Pod 2B) + Python (Pod 3C)** | - Single-binary `vibegraph` (`axum` + `rmcp` + `rust-embed` placeholder UI, zero Docker/JVM/Postgres locally) + optional Enterprise Postgres gateway.<br>- `vibegraph-snap` (`graph.vgs` via `memmap2`, 16-entry `FcPool`, SIMD `memchr`, `std::fs::rename`), `lasso::Rodeo`/`RodeoResolver` string interning, `redb` (`~10–20 MB` cache), `--max-memory` / `--threads` flags, `50k` chunked flush, and bounded `ladybugdb` `0.22.3`.<br>- `n8n-nodes-vibegraph` scaffold (`pnpm`, `@n8n/node-cli`, opt-in `--webhook-url` / MCP bridge). | `winfs_probe` 1,000/1,000 concurrent Windows mmap replace passes; MCP 18-tool contract tests pass 100% parity; idle binary RSS `<40 MB` on laptop. |
| **Phase 2: Tier-1 Universal Tree-sitter + `ParsedUnit` IR (29 Languages)** | **Rust (Pod 1A, 1B, 1C) + Python (Pod 3C)** | - `tree-sitter` `0.27.2` + `tree-sitter-language-pack` `1.25.0` + bounded `rayon` pool (`min(cores, 4)`, immediate `drop(tree)`) + `ScopeExtractor` -> `ParsedUnit`.<br>- Tarjan SCC `finalize` + `ScopeResolver` trait.<br>- **29 Tier-1 Languages** in 4 parallel pods: Systems (C/C++/Rust/Zig/ObjC), JVM/.NET (Java/Kotlin/Scala/Groovy/C#), Web/Script (TS/TSX/JS/Python/Ruby/PHP/Lua), Mobile/Func/Infra (Swift/Dart/Go/Elixir/Erlang/OCaml/Julia/R/Bash/SQL/HCL/Solidity). | 100% of 29 Tier-1 languages parse golden fixtures into `ParsedUnit`; Java golden parity >= JavaParser baseline; ingestion of 100k-node repo stays `<512 MB` peak under `--max-memory 512M` and `<150 MB` steady RSS. |
| **Phase 3: Cross-File Resolution, Tier-2 SFC/Bespoke/SCIP, & Tier-3 CPG/PDG** | **Rust (Pod 1A, 1B) + Python (Pod 3B, 3C)** | - Language-specific `ScopeResolver`s (Python LEGB+C3, Rust `impl T for S`, Go structural interfaces, Java JLS overload narrowing, TS `tsconfig`/barrel resolution).<br>- **18+ Tier-2 Adapters:** SFC maskers (Vue/Svelte/Astro/EJS/Blade/Razor), bespoke/regex (COBOL, Pascal/Delphi, 1C:BSL/EDT, Fortran, Common Lisp, VB.NET, PowerShell, Robot, Verilog, DM, Apex, MSBuild/XAML), manifests, & `scip.proto` 2-pass adapter.<br>- **Tier-3 Deep CPG/PDG:** `CfgVisitor` (`BasicBlock`, `CFG`, `READS`/`WRITES`/`CATCHES`, iterative `REACHING_DEF`, post-dominator `CDG`, `TAINTED`, `SANITIZES`, `CALL_SUMMARY`) for top 10 languages + multi-framework plugins. | Receiver-resolution shape matrix >= 95% exactness on static langs, zero false positives (`epistemic: 'lower-bound'` emitted on ambiguous); `--pdg` taint suite green. |
| **Phase 4: Incremental Watch/Patch Fix, Search, & Optional Multimodal Tier-4** | **Rust (Pod 1A, 1C, 1D) + Python (Pod 3A, 3B)** | - Fix VibeGraph's broken incremental sync: file-level `redb` `ParsedUnit` cache + `resolution_context` SCC partial re-resolution + re-running `FlowAnalyzer`/`DynamicDispatch`/`EventFlow` on affected subgraph + atomic `graph.vgs` swap + STOMP `INCREMENTAL` diff.<br>- `tantivy` `0.26.2` BM25 + optional `fastembed` `5.0.0` HNSW `RRF_K=60` hybrid search.<br>- Optional Python `vibegraph-multimodal` (`litellm`, `pymupdf`, `faster-whisper`) via `vibegraph-py` (`PyO3`) bulk batches.<br>- Polyglot `ExplainFailureTool`, `ExplainCompileErrorTool`, `FindRelatedTestsTool`. | Incremental single-file edit updates `STEP_IN_FLOW` and `DynamicDispatch` in `<500 ms` with `<150 MB` steady RSS; multimodal batch ingest verified via `PyO3`. |
| **Phase 5: Obsidian-Grade Graph View (`vibegraph-web`), Opt-In `n8n`, & Thin CLI/IDE** | **TS Wing (Pods 2A, 2B, 2C)** | - **Obsidian Graph View (`vibegraph-web/`):** (1) Replace `d3LayoutWorker.ts` 300 ticks with `graphology-layout-forceatlas2/worker` + `noverlap` + **24-frame Velocity Auto-Sleep** (`<=15k`), lazy `@cosmos.gl/graph` (`>15k`), `GRAPH_SAFE_NODE_LIMIT = 3000` / community meta-graph fallback; (2) Pure WebGL `nodeReducer`/`edgeReducer` Hover Spotlight (`dimColor()`, `zIndex: 2`, `1.5x` + halo, `@sigma/edge-curve`, `hideEdgesOnMove: true`), **deleting `ghostLayer.ts`**; (3) Continuous `Text fade threshold` alpha ramp in `drawTextOnlyNodeLabel`; (4) **Obsidian 4-Group Floating Drawer** (`Filters` w/ `path:`/`type:`/`tag:`/`-exclude` + Orphans, `Groups`, `Display` w/ BFS `Animate`, `Forces` live sliders); (5) **Global <-> Local Graph (Depth 1–5)** wired to `getNeighbors`/`getImpact` + Blast Radius + docked split-pane `CodeViewerModal.vue`; (6) Fix `useGraphData.loadGraph()` to fetch `baseline` skeleton only.<br>- **Opt-in `n8n` & Thin CLI:** Publish `n8n-nodes-vibegraph` + 4 workflow JSONs (0 MB idle locally); `vibegraph-cli` polyglot `scanner.js` + Rust binary launcher. | `vitest` + `vue-tsc` + `oxlint` green; Playwright/DevTools perf suite confirms **60 FPS pan/zoom/hover**, **0% CPU/GPU after 24-frame auto-sleep**, single-request baseline load, and end-to-end `n8n` `/mcp` workflow tests. |
| **Phase 6: Laptop RSS (`<150 MB`), 2M-Node Scale, & Windows `winfs_probe` Hardening** | **All Wings (100 engineers)** | - Benchmark on 8 GB laptop profile (`--max-memory 512M --threads 4`, enforced during Layer-2 `Tarjan SCC`/`ScopeResolver` via tracking allocator + `redb` per-SCC symbol sharding and reverse-topological SCC streaming that frees resolved SCC arenas before loading downstream SCCs) across 100k–2M-node `ERP2`-class & 5M-node polyglot monorepos.<br>- Run `hypothesis` fuzzing, non-ASCII Windows path tests, `winfs_probe` 1,000-replace concurrent stress, weak-GPU WebGL Safe Mode (`3,000`-node / meta-graph) verification, and 48-language Golden Corpus parity audit. | 2M-node `graph.vgs` opens `<5 ms`, **`<150 MB` steady-state RSS**, peak Layer-2 resolution stays `<= 512 MB`, warm query p50 `<50 ms`; 60 FPS WebGL + 0% idle CPU verified on integrated laptop GPU; 100% Golden Corpus parity green. |
| **Phase 7: Single-Binary Local GA & Optional Enterprise Canary Cutover** | **Rust (Pod 1D) + TS (Pod 2A, 2C) + Contracts Cell** | - Compile production `vibegraph-web` bundle into `vibegraph` via `rust-embed` and ship standalone signed binaries (`Windows`, `macOS`, `Linux`) + `npx vibegraph` launcher (zero Docker/JVM/Neo4j/Postgres required).<br>- For Enterprise SaaS deployments: canary cutover (10% -> 50% -> 100%) preserving Postgres Control Plane (`V1..V32`) and optional Neo4j mirror; decommission JavaParser & mandatory Neo4j/cAdvisor from default `docker-compose.yml`.<br>- Release opt-in `n8n-nodes-vibegraph` + lightweight `--memory=512m` local `n8n` profile. | Local laptop steady-state RSS drops from `~2.5–4.5 GB` (4-container stack) to **`<150 MB` single binary**; 0% idle physics CPU; zero regression on all 18+ MCP tools, REST envelopes, and STOMP updates. |

### 6.4 Key Risks & Mitigations

| Risk | Evidence / Root Cause | Concrete Mitigation |
|---|---|---|
| **Laptop OOM / `ladybugdb` Page-Size Amplification** | `GitNexus` `lbug-config.ts` hit **19.5 GiB RSS** (`bufferManagerSize = 0` = 80% RAM) & **`16×` `granuleRatio`**; VibeGraph `CachingGraphRepository` + `useGraphData` cached 32 snapshots + dual payloads. | Default local reads to immutable `memmap2` CSR (`graph.vgs`) + bounded `redb` (`~10–20 MB`); clamp optional `ladybugdb` buffers explicitly; enforce `--max-memory 512M` + `50k` batch flush + skeleton-only `useGraphData.loadGraph()`. |
| **Weak Integrated-GPU WebGL Lag on Large Repos** | `vibegraph-web` caps at `GRAPH_SAFE_NODE_LIMIT = 3000`; `ghostLayer.ts` 2D `<canvas>` redraws every frame; `>15k` nodes overwhelm CPU ForceAtlas2. | Delete `ghostLayer.ts` for pure WebGL `dimColor()` reducers + `hideEdgesOnMove: true`; enforce 24-frame Velocity Auto-Sleep (`0%` idle CPU/GPU); keep `3,000`-node Safe Mode / community meta-graph fallback on weak GPUs while lazy-loading `@cosmos.gl/graph` for `>15k` on capable GPUs. |
| **Cross-Language Semantic Drift (`PORT_HASH` repeat)** | `graphity/snap_store.py` had to hash 40 Python functions to prevent drift vs Rust. | Enforce CI AST/lint rule: **zero** BFS/DFS/impact/scoring implementations in Python or TS; Rust crate is the sole query/traversal binary. |
| **Tree-sitter ABI 15 / Offline Laptop Failures** | `graphity/pyproject.toml` warns `<0.25` fails ABI 15; `language-pack` downloads at runtime. | Pin `tree-sitter 0.27.2` (Rust) & `>=0.25` (Python); compile core Cargo grammar features directly into the `vibegraph` binary for offline laptop execution. |
| **Windows File Locking & Non-ASCII Paths** | `winfs_probe` (`os.replace` error 5) & `GitNexus` `CreateFileA` ANSI failures. | Use Rust `std::fs::rename` + wide-char `std::path::Path` exclusively; run Windows CI matrix (`winfs_probe` + Unicode path tests) on every storage PR. |
| **`n8n` Auth & Transport Mismatch** | VibeGraph `X-API-Key` is single-project; `mcpClientTool` v1 lacks `httpStreamable`. | Support zero-DB local `--mcp-token` for Local-First mode plus `X-API-Key` / org-scoped `Authorization: Bearer` for Enterprise; enforce `mcpClientTool` `typeVersion >= 1.1`; serve `/sse` fallback. |
| **Pre-release / Unpublished Dependencies** | `ort` `2.0.0-rc.15` is RC; `graphology-communities-leiden` is not on npm. | Pin exact `ort` RC in `Cargo.lock` behind a trait seam; run Leiden clustering in Rust (`petgraph`/native) and serve community IDs to `vibegraph-web`. |
