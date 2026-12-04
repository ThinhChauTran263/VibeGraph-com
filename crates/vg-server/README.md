# VibeGraph Next-Gen — `vg-index`, `vg-mcp`, `vg-server`, `vg-cli`

Local-first, ultra-low-RAM (`<40 MB` RSS, zero external DB/JVM/Docker daemons) Rust server, Model Context Protocol (MCP) 2025-03-26 engine, hybrid BM25F + vector search index, and `clap` + `notify` CLI.

## Crate Responsibilities

| Crate | Purpose |
| --- | --- |
| `vg-index` | Code-aware tokenizer (`camelCase`/`snake_case`/paths), weighted Okapi BM25F inverted index, pluggable `EmbeddingProvider` (`FeatureHashEmbedder` 256d/64d + `HttpEmbeddingProvider`), Reciprocal Rank Fusion (`RRF_K = 60`), and atomic SHA-256 gzip `.vgsnap.gz` `SnapshotStore`. |
| `vg-mcp` | Shared `VibeGraphEngine` multi-repo registry + MCP JSON-RPC 2.0 server over both `stdio` and Streamable HTTP/SSE (`/mcp`), exposing 6 canonical `vibegraph_*` tools (+ discovery/analyze tools and 18-tool VibeGraph v1 + GitNexus alias compatibility) and `vibegraph://repo/{name}/{context,clusters,processes}` resources. |
| `vg-server` | `axum 0.8` REST + SSE + Git/n8n Webhook + Static Obsidian Web Studio (`ServeDir`) server with optional `X-API-Key` / `Authorization: Bearer` authentication and HMAC-SHA256 webhook signing. |
| `vg-cli` | Single self-contained `vibegraph` binary (`analyze`, `serve`, `mcp`, `impact`, `query`, `watch`) with `--low-memory` and `--threads` discipline. |

## REST & SSE Endpoints (`vg-server`)

- `GET /api/v1/health` (alias `GET /health`) — Live status, version, `local_first`, `low_memory`, `rss_bytes` / `rss_mb`, `total_nodes`, `total_edges`, `repos`.
- `GET /api/v1/repos` — Indexed repository metadata, language breakdowns, and git `HEAD` staleness.
- `POST /api/v1/analyze` — Full or SHA-256 incremental directory indexing (`{ path | repo_path, repo_id?, incremental? }`).
- `GET|POST /api/v1/graph` — Obsidian Studio CPG payload with viewport budget (`?repo_id=&center=&hops=2&max_nodes=5000&max_edges=15000`).
- `GET|POST /api/v1/impact` — Blast-radius traversal (`{ target | symbol, direction?, max_depth | depth?, min_confidence?, profile?, include_tests? }`) returning `LOW|MEDIUM|HIGH|CRITICAL` `risk_level`.
- `GET|POST /api/v1/query` — Hybrid BM25F + dense vector RRF search (`{ query | search_query, limit?, mode?, include_source?, include_flows? }`).
- `GET|POST /api/v1/context` — 360-degree symbol context (`callers`, `callees`, `importers`, `type_refs`, `cluster`, `processes`, secret-redacted `source_snippet`).
- `GET|POST /api/v1/changes` — Git diff / branch ref / `diff_text` / `changed_files` impact & `affected_tests`.
- `POST /api/v1/explain-failure` (alias `POST /api/v1/failure-path`) — Polyglot stacktrace frame resolver (Java, Rust, Python, TS/JS, Go, C#, Kotlin, PHP, Ruby).
- `POST /api/v1/rename-plan` — Graph-verified multi-file semantic rename planner (`PlannedEdit`s + `review_required_count`).
- `POST /api/v1/webhooks/git` — GitHub/GitLab push & PR webhook ingestion with optional `X-Hub-Signature-256` verification, incremental re-index, and alert dispatch.
- `POST /api/v1/webhooks/subscribe`, `GET /api/v1/webhooks/subscriptions`, `GET|DELETE /api/v1/webhooks/subscribe/{id}` — Dynamic `n8n` `VibeGraphTrigger` webhook registration with outbound `X-VibeGraph-Signature` (`sha256=<hex>`).
- `GET /api/v1/events/stream` — Real-time Server-Sent Events (`blast_radius_alert`, `index_completed`, `architecture_drift`).
- `POST|GET|DELETE /mcp` — Streamable HTTP MCP JSON-RPC 2.0 endpoint (`Mcp-Session-Id`).
