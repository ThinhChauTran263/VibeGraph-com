# VibeGraph Next-Gen v2.0

**Next-generation multi-language Code Property Graph (CPG), Program Dependence Graph (`--pdg`), & Security Taint engine.** Single native Rust binary, 100% local-first, `< 45 MB` RSS, zero mandatory Docker/JVM/Neo4j/Postgres daemons. Features 57-language AST + `.scm` & structured extraction (44 Tree-sitter grammars + Vue/Jupyter + 11 domain extractors + custom `.scm` packs), Cooper-Harvey-Kennedy Post-Dominators, Ferrante CDG, Reaching Definitions & Taint Tracking (`--pdg`), `petgraph`-powered 4-tier resolution, Louvain clustering, execution flow tracing, zero-copy `memmap2` CSR snapshots (`vg-snap`), an Obsidian-grade Web Studio (`web/`), and optional `n8n` + IDE MCP automation.

---

## Quick Start (Zero-Docker Local-First)

### Windows (PowerShell)

```powershell
# 1. One-click local launcher (auto-configures Rust GNU/MinGW if needed, builds web/dist & release binary, prints live RAM)
.\scripts\run-local.ps1 -RepoPath .\fixtures\polyglot-showcase -OpenBrowser

# Or run the all-in-one wrapper from repo root
.\start-all.ps1 -LowMemory -Pdg
```

Manual build & CLI workflow (if MSVC `link.exe` is absent on Windows, `. .\scripts\use-rust-env.ps1` prepends `1.97.1-x86_64-pc-windows-gnu` + MinGW GCC):

```powershell
. .\scripts\use-rust-env.ps1

# Build release CLI + Web Studio
cargo build --release -p vg-cli
cd web; npm ci; npm run build; cd ..

# Index a repository (<PATH> is positional; use --pdg for Control/Data-Flow & Taint analysis)
.\target\release\vibegraph.exe --low-memory --pdg analyze .\fixtures\polyglot-showcase --repo-id showcase

# Query / Blast-radius / PDG & Taint directly from CLI
.\target\release\vibegraph.exe query "charge payment" --repo showcase
.\target\release\vibegraph.exe impact charge --repo showcase --direction upstream --depth 3
.\target\release\vibegraph.exe pdg charge --repo showcase --mode controls
.\target\release\vibegraph.exe taint --repo showcase

# Serve REST/SSE + Streamable HTTP MCP (/mcp) + Obsidian Web Studio (/)
.\target\release\vibegraph.exe --low-memory --pdg serve --host 127.0.0.1 --port 8585 --web-dir .\web\dist --repo .\fixtures\polyglot-showcase
# -> Web Studio : http://127.0.0.1:8585/ (Vite dev UI: http://127.0.0.1:5177/)
# -> REST + SSE : http://127.0.0.1:8585/api/v1/health
# -> MCP HTTP   : http://127.0.0.1:8585/mcp
```

### Linux / macOS / WSL2

```bash
chmod +x ./scripts/run-local.sh ./start-all.sh
./scripts/run-local.sh --repo ./fixtures/polyglot-showcase
```

### Optional Docker Stack

```bash
docker compose up                 # vg-server + web/dist
docker compose --profile n8n up   # + external opt-in n8n container
```

---

## Rust + TypeScript + Python Polyglot Architecture

VibeGraph separates hot-path systems work in **Rust** from UI/plugin edges in **TypeScript**, while supporting all **57 programming, markup, config & domain languages** inside its CPG:

```text
VibeGraph/
├── crates/                                  # Pure-Rust Core Engine (Apache-2.0, single `vibegraph` binary)
│   ├── vg-core    — Canonical CPG & PDG/Taint models (57 LanguageIds, 18 SymbolKinds, 18 RelationKinds)
│   ├── vg-lang    — 44 Tree-sitter grammars + hybrid Vue/Jupyter + 11 domain extractors + CFG builder + custom `.scm` loader
│   ├── vg-graph   — petgraph CodeGraph: 4-tier resolution, Louvain clusters, ExecutionFlows, PDG/CDG/ReachingDefs & Taint
│   ├── vg-snap    — Zero-copy memmap2 CSR binary snapshot + SIMD string-pool store (VGSNAP01 format)
│   ├── vg-index   — Hybrid BM25F + dense vector RRF search (K=60) + gzipped .vgsnap.gz & .vgsnap CSR (vg-snap) SnapshotStore
│   ├── vg-mcp     — Shared VibeGraphEngine + JSON-RPC 2.0 MCP server (stdio & Streamable HTTP /mcp)
│   ├── vg-server  — Axum 0.8 REST (/api/v1/*) + SSE + HMAC/Git webhooks + static web/dist hosting
│   └── vg-cli     — clap + notify CLI (`analyze`, `serve`, `mcp`, `impact`, `query`, `watch`, `pdg`, `taint`)
├── web/                                     # TypeScript Wing: Obsidian-Grade Graph Studio (Vue 3 + Canvas + Vite :5177)
├── integrations/
│   ├── n8n/                                 # TypeScript Wing: `n8n-nodes-vibegraph` (MIT) + 4 workflows + zero-Docker SQLite scripts
│   ├── obsidian-bridge/                     # TypeScript Wing: Obsidian Desktop plugin & CLI vault exporter (MIT)
│   └── ide-mcp/                             # IDE MCP configs + skill pack (Antigravity, Claude Code, Cursor, Windsurf, Codex)
├── fixtures/polyglot-showcase/              # Polyglot CPG, lambda/closure, route & stacktrace validation corpus
├── legacy-v1-java/                          # Archived VibeGraph v1 Java/Spring graduation files
├── scripts/                                 # `run-local.*`, `run-n8n-local.*`, `use-rust-env.ps1`, `benchmark-local.ps1`
└── docs/USER_GUIDE_VI.md                    # Vietnamese Operations & Obsidian/n8n/MCP Guide
```

- **Rust Core Wing (`crates/vg-*`):** Sole owner of parsing, `.scm` extraction, cross-file scope/MRO/interface-dispatch linking, BFS blast-radius scoring, Louvain clustering, execution-flow tracing, `memmap2` CSR persistence, hybrid BM25F+vector search, and REST/SSE/MCP serving. Zero JS/Python callbacks on query hot paths.
- **TypeScript Wing (`web/`, `integrations/n8n/n8n-nodes-vibegraph/`, `integrations/obsidian-bridge/`):** Zero Node.js N-API native AST/DB addons. Consumes the local Rust server over REST/SSE/MCP (`web` includes an offline 57-language + PDG demo fallback).
- **Python Polyglot & Ecosystem Integration:**
  1. **Tier-1 Python Codebase Intelligence:** `vg-lang` + `vg-graph` parse and resolve Python `.py`/`.pyi`/`.pyw` PEP-328 relative imports (`from .ledger import ...`), class inheritance/MRO, `self.*` calls, lambdas/comprehensions, FastAPI/Flask `@router.*` routes, and Python `Traceback` frames natively in Rust.
  2. **Contract-First Optional Python Wing:** Offline multimodal document/diagram extractors, custom ML embedding/reranking models, SCIP adapters, and differential QA harnesses integrate strictly across the REST / JSON-RPC `/mcp` (or optional coarse-grained `PyO3` batch) boundary — zero Python runtime required for local Rust CLI/Studio operation (`0 MB` idle overhead).

---

## Licensing, Clean-Room Compliance & `n8n` SUL Isolation

- **100% Permissive Core & Extensions:** All `VibeGraph` Rust crates (`Apache-2.0`), Web Studio (`@vibegraph/web-studio`), `n8n-nodes-vibegraph` (`MIT`), and `vibegraph-obsidian-bridge` (`MIT`) are permissively licensed.
- **Open-Source Attribution:** `VibeGraph` incorporates open-source multi-language `.scm` patterns and architectural designs inspired by `graphity` and `GitNexus`, compiled into a unified Rust + TypeScript workspace (`crates/vg-*`, `web/`, `integrations/`).
- **`n8n` SUL License Separation:** External **`n8n`** is licensed under the **Sustainable Use License (SUL)** (source-available, not OSI permissive). Accordingly, `n8n` is **never embedded, linked, or redistributed inside the `vibegraph` binary or workspace**:
  - `n8n` runs solely as an **optional, standalone external process** (`npx n8n` via `scripts/run-n8n-local.ps1` in local SQLite mode, or the optional `n8n` container in `docker-compose.yml`).
  - Our MIT-licensed `integrations/n8n/n8n-nodes-vibegraph` package communicates with `vg-server` exclusively across documented HTTP/REST/Webhook/SSE/MCP network boundaries.

---

## Supported Languages (57)

- **Core Tree-sitter (13):** `Java`, `TypeScript` (`.ts`/`.tsx`), `JavaScript`, `Python`, `Rust`, `Go`, `C`, `C++`, `C#`, `PHP`, `Ruby`, `Kotlin`, `Swift`
- **Extended Tree-sitter (31):** `Dart`, `Zig`, `Objective-C`, `Scala`, `Elixir`, `Lua`, `SQL`, `Bash`, `HCL/Terraform`, `Solidity`, `Haskell`, `OCaml`, `R`, `Julia`, `Groovy/Gradle`, `Fortran`, `Erlang`, `Pascal`, `PowerShell`, `Verilog/SV`, `1C/BSL`, `Common Lisp`, `Svelte/Astro`, `Nix`, `Make`, `CMake`, `YAML`, `TOML`, `JSON`, `HTML`, `CSS/SCSS`
- **Hybrid SFC/Notebooks & Domain Extractors (13):** `Vue`, `Jupyter (.ipynb)`, `Markdown`, `Dockerfile`, `COBOL`, `Perl`, `VB.NET`, `Apex`, `Razor`, `Blade`, `MSBuild/.sln`, `Robot Framework`, `BYOND DM`

---

## CLI Commands

```text
vibegraph [--data-dir .vibegraph] [--low-memory] [--threads N] [--pdg] <COMMAND>

  analyze <PATH>   [--repo-id <id>] [--full] [--json]
  serve            [--host 127.0.0.1] [--port 8585] [--web-dir web/dist] [--repo <dir>] [--repo-id <id>] [--api-key <k>]
  mcp              [--transport stdio|http] [--host 127.0.0.1] [--port 8586] [--repo <dir>] [--repo-id <id>]
  impact <TARGET>  [--repo <id_or_dir>] [--direction upstream|downstream|both] [--depth 3] [--mode callgraph|pdg] [--line N] [--profile call_graph|dependency|structural|type_data_flow] [--fail-on low|medium|high|critical] [--json]
  query <QUERY>    [--repo <id_or_dir>] [--limit 10] [--mode hybrid|bm25|vector] [--include-source] [--json]
  pdg <TARGET>     [--mode controls|flows|cfg] [--repo <id_or_dir>] [--limit 100] [--json]
  taint            [--target <filter>] [--sink-kind <kind>] [--repo <id_or_dir>] [--limit 50] [--fail-on-finding] [--json]
  watch [PATH]     [--repo-id <id>] [--debounce-ms 300] [--serve] [--host 127.0.0.1] [--port 8585]
```

## REST, SSE & MCP Endpoints (`vg-server`)

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Health + live process `WorkingSet`/RSS telemetry (`local_first`, `low_memory`, `repos`) |
| `GET` | `/api/v1/repos` | Indexed repository metadata, language breakdowns, PDG status, and git `HEAD` staleness |
| `GET\|POST` | `/api/v1/graph` | Obsidian Graph Studio payload (`?repo_id=&center=&hops=2&max_nodes=&max_edges=`) |
| `POST` | `/api/v1/analyze` | Index or incrementally refresh a repository (`{ path \| repo_path, repo_id?, incremental?, pdg? }`) |
| `GET\|POST` | `/api/v1/impact` | Multi-hop callgraph or statement PDG impact (`LOW \| MEDIUM \| HIGH \| CRITICAL`) |
| `GET` | `/api/v1/pdg` | Program Dependence & Taint overview (functions, blocks, CDG, reaching defs, taint stats) |
| `GET\|POST` | `/api/v1/pdg/query` | Intra-procedural `controls` (CDG), `flows` (Reaching Defs), or `cfg` BasicBlocks |
| `GET\|POST` | `/api/v1/pdg/impact` | Statement-level forward CDG + Reaching-Def + inter-procedural impact slice |
| `GET\|POST` | `/api/v1/taint` | Security source-to-sink taint paths & sanitizer kills (alias `/api/v1/pdg/taint`) |
| `GET\|POST` | `/api/v1/query` | Hybrid BM25F + dense vector RRF search grouped with flows & clusters |
| `GET\|POST` | `/api/v1/context` | 360° symbol context (`callers`, `callees`, `importers`, `type_refs`, redacted `source_snippet`) |
| `GET\|POST` | `/api/v1/changes` | Git diff / branch ref / `diff_text` / `changed_files` risk & `affected_tests` |
| `POST` | `/api/v1/explain-failure` | Polyglot stacktrace root-cause triager (alias `/api/v1/failure-path`) |
| `POST` | `/api/v1/rename-plan` | Graph-verified multi-file semantic rename plan |
| `POST` | `/api/v1/webhooks/git` | Inbound GitHub/GitLab push/PR webhook with optional HMAC-SHA256 verification |
| `POST\|GET\|DELETE` | `/api/v1/webhooks/subscribe` | Outbound HMAC-signed webhook registration for `n8n` `VibeGraphTrigger` |
| `GET` | `/api/v1/events/stream` | Real-time SSE (`index_completed`, `blast_radius_alert`, `architecture_drift`) |
| `POST\|GET\|DELETE` | `/mcp` | Streamable HTTP MCP JSON-RPC 2.0 endpoint (`Mcp-Session-Id`) |

## MCP Tools & Resources (`vg-mcp`)

- **Canonical Exposed Tools (8):** `vibegraph_impact`, `vibegraph_query`, `vibegraph_context`, `vibegraph_detect_changes`, `vibegraph_rename_plan`, `vibegraph_explain_failure_path`, `vibegraph_list_repos`, `vibegraph_analyze`
- **Legacy Parity Aliases:** Dispatches all 18 legacy VibeGraph v1 `@Tool` names (e.g. `get_impact_analysis`, `get_class_context`, `verify_change`, `explain_compile_error`, `trace_endpoint`, `list_projects`) and GitNexus aliases seamlessly — see [`MCP_18_TOOL_PARITY.md`](./MCP_18_TOOL_PARITY.md).
- **MCP Resources:** `vibegraph://repos`, `vibegraph://repo/{name}/context`, `vibegraph://repo/{name}/clusters`, `vibegraph://repo/{name}/processes`.

## Documentation

- [Architecture & Master Plan](./ARCHITECTURE_AND_MASTER_PLAN.md) — Comparative dissection, runtime analysis, crate contracts, and licensing isolation
- [User Guide (Vietnamese)](./docs/USER_GUIDE_VI.md) — Hướng dẫn vận hành Local-First, Obsidian Graph View, MCP & `n8n`
- [MCP Tool Parity](./MCP_18_TOOL_PARITY.md) — Legacy 18-tool + GitNexus parity specification
- [n8n Integration](./integrations/n8n/README.md) — `n8n-nodes-vibegraph` & 4 AI Agent workflows
- [Obsidian Bridge](./integrations/obsidian-bridge/README.md) — Vault exporter CLI & native Obsidian Desktop plugin
- [IDE MCP Setup](./integrations/ide-mcp/README.md) — Antigravity, Claude Code, Cursor, Windsurf & Codex installer

## License

Apache-2.0 (`crates/`, `web/`), MIT (`integrations/n8n/n8n-nodes-vibegraph/`, `integrations/obsidian-bridge/`). External `n8n` runtime (SUL) is strictly optional and decoupled over HTTP/MCP.
