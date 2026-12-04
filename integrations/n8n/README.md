# VibeGraph x n8n Workflow Automation & AI Agent Suite

Complete, production-ready **n8n Community Node Package (`n8n-nodes-vibegraph`)**, **4 AI Agent + MCP Workflows**, **Zero-Docker Ultra-Low-RAM Local Launcher**, and **Optional Docker Compose Team Stack** for `VibeGraph`.

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph DevOps["Git / CI / Observability"]
        GH["GitHub / GitLab PR & Push"]
        SN["Sentry / Alertmanager"]
        CH["Slack / Discord / Teams"]
    end

    subgraph N8N["n8n Automation Engine (Local SQLite or Team Stack)"]
        TR["VibeGraph Trigger Node\n(Webhook Push + Live SSE)"]
        VN["VibeGraph Action Node\n(6 CPG Operations)"]
        AG["n8n AI Agent\n(LangChain ReAct)"]
        MCPT["MCP Client Tool\n(Streamable HTTP v1.4)"]
    end

    subgraph VG["VibeGraph Rust Engine (<40 MB RSS)"]
        REST["vg-server REST + SSE\n127.0.0.1:8585/api/v1/*"]
        MCP["vg-mcp Streamable HTTP\n127.0.0.1:8585/mcp"]
        CPG["57-Language Tree-sitter + --pdg\nCode Property Graph + Snap"]
    end

    GH --> VN
    SN --> VN
    CH <--> AG
    VN <--> REST
    TR <-->|"SSE /api/v1/events/stream\nor Webhook Subscribe"| REST
    AG --> MCPT
    MCPT <-->|"JSON-RPC 2.0 Streamable HTTP"| MCP
    REST --> CPG
    MCP --> CPG
```

---

## Quickstart Mode A: Zero-Docker Ultra-Low-RAM Local Run (Recommended for Laptops)

No Docker, no PostgreSQL, no Qdrant, no Neo4j, and no JVM required. Runs smoothly on any laptop in **~210 MB combined RAM** (`~30 MB` Rust `vibegraph` server + `~180 MB` SQLite `n8n`):

### 1. Start `vibegraph` Local Server (`127.0.0.1:8585`)

```powershell
# Index your repository and serve REST + SSE + Streamable HTTP MCP + Obsidian Graph UI
vibegraph --pdg serve --port 8585 --low-memory
```

### 2. Build Nodes, Import All 4 Workflows & Launch Local `n8n` (SQLite)

**Windows (PowerShell):**
```powershell
cd integrations/n8n
.\start-local-n8n.ps1 -ImportWorkflows
```

**macOS / Linux (Bash):**
```bash
cd integrations/n8n
chmod +x start-local-n8n.sh
./start-local-n8n.sh --import-workflows
```

Open **`http://127.0.0.1:5678`**, create a **VibeGraph API** credential with default URL `http://127.0.0.1:8585`, and activate any workflow.
> **100% Local AI Option:** In any workflow's `OpenAI Chat Model` node, point Base URL to `http://127.0.0.1:11434/v1` (Ollama) with model `qwen2.5-coder:7b` for completely offline zero-API-cost code review and triage.

---

## Quickstart Mode B: Optional Team Server Stack (`docker-compose.n8n-stack.yml`)

For shared team deployments requiring multi-user persistence (`PostgreSQL 16`) and external vector storage (`Qdrant`):

```bash
cd integrations/n8n

# 1. Build the custom node dist/ bundle once (mounted into n8n)
cd n8n-nodes-vibegraph && npm install && npm run build && cd ..

# 2. Configure environment variables
cp .env.n8n.example .env.n8n

# 3. Launch vibegraph-server + n8n + PostgreSQL + Qdrant
docker compose --env-file .env.n8n -f docker-compose.n8n-stack.yml up -d --build
```

| Service | Container | Internal URL | Host Loopback URL | Memory Limit |
|---|---|---|---|---|
| **VibeGraph Rust Server + MCP** | `vibegraph-server` | `http://vibegraph-server:8585` | `http://127.0.0.1:8585` | `512 MB` |
| **n8n Automation Studio** | `vibegraph-n8n` | `http://n8n:5678` | `http://127.0.0.1:5678` | `1 GB` |
| **PostgreSQL 16.11** | `vibegraph-n8n-postgres` | `postgres:5432` | `127.0.0.1:5434` | `512 MB` |
| **Qdrant Vector DB** | `vibegraph-qdrant` | `http://qdrant:6333` | `http://127.0.0.1:6333` | `512 MB` |

> Inside Docker Compose, `VIBEGRAPH_URL=http://vibegraph-server:8585` and `VIBEGRAPH_MCP_URL=http://vibegraph-server:8585/mcp` are pre-injected automatically. Set your `VibeGraph API` credential Base URL to `http://vibegraph-server:8585`.

---

## Custom Node Package (`n8n-nodes-vibegraph`)

Located in `./n8n-nodes-vibegraph/`:
- `credentials/VibeGraphApi.credentials.ts` — Supports `X-API-Key` and/or `Authorization: Bearer` headers, HMAC-SHA256 webhook signing secret, configurable timeouts, and built-in `/api/v1/health` credential test.
- `nodes/VibeGraph/VibeGraph.node.ts` — Deterministic CPG action node (`usableAsTool: true` for n8n AI Agents when `N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE=true`):

| Operation | `vg-server` Endpoint | Purpose |
|---|---|---|
| **Analyze Repository** (`analyzeRepository`) | `POST /api/v1/analyze` | Full or SHA-256 `FileDigest` incremental indexing across 57 languages (`java`, `typescript`, `javascript`, `python`, `rust`, `go`, `c`, `cpp`, `csharp`, `php`, `ruby`, `kotlin`, `swift`, +44 extended/structured grammars). |
| **Impact Analysis (Blast Radius)** (`impactAnalysis`) | `POST /api/v1/impact` | Upstream/downstream N-hop traversal returning `LOW` / `MEDIUM` / `HIGH` / `CRITICAL` risk, `blast_radius_count`, `affected_processes`, plus optional CI gate (`gate_blocked` / hard error stop). |
| **Query Execution Flows** (`queryExecutionFlows`) | `POST /api/v1/query` | Hybrid BM25 + semantic search over symbols, functional clusters, and end-to-end execution flows (`processes`). |
| **Get Symbol Context** (`getSymbolContext`) | `POST /api/v1/context` | 360-degree view of `callers`, `callees`, `importers`, `type_refs`, `cluster`, `processes`, and bounded `source_snippet`. |
| **Detect Git Changes** (`detectGitChanges`) | `POST /api/v1/changes` | Accepts `gitRefs` (`base_ref`..`head_ref`), explicit `changed_files`, or raw PR `unifiedDiff` (auto-extracting changed paths) -> impacted symbols, risk level, and `affected_tests`. |
| **Explain Failure Path** (`explainFailurePath`) | `POST /api/v1/explain-failure` | Maps multi-language stacktrace frames onto in-project `SymbolNode`s, `root_cause_candidates`, and `execution_flows` (with resilient fallback to `/api/v1/failure-path` and `/mcp` `vibegraph_explain_failure_path`). |

- `nodes/VibeGraphTrigger/VibeGraphTrigger.node.ts` — Dual-transport real-time event trigger:
  - **Webhook Push Mode (`webhook`)**: Auto-subscribes/unsubscribes on `vg-server` (`POST /api/v1/webhooks/subscribe` & `DELETE /api/v1/webhooks/subscribe/{id}`) and verifies `X-VibeGraph-Signature` (`HMAC-SHA256` with `crypto.timingSafeEqual`).
  - **Firewall-Friendly SSE Stream Mode (`sse`)**: Connects outbound to `GET /api/v1/events/stream` with RFC 8895 SSE parsing, `Last-Event-ID` resume, and exponential backoff reconnection.
  - **Supported Events**:
    1. `High/Critical Blast Radius Detected` (`blast_radius_alert`, configurable `HIGH` or `CRITICAL` threshold)
    2. `Index Completed` (`index_completed`)
    3. `Architecture Drift Alert` (`architecture_drift` / `architecture_drift_alert`)

---

## Included Importable Workflows (`./workflows/`)

### 1. `01-github-pr-blast-radius-gate.json`
**GitHub/GitLab PR Webhook -> VibeGraph Change & Blast-Radius Gate -> AI Reviewer -> PR Comment / Slack Block**
- Normalizes both GitHub `pull_request` and GitLab `Merge Request Hook` webhooks.
- Runs `Detect Git Changes` + hotspot `Impact Analysis (Blast Radius)`.
- Uses an `n8n` AI Agent + `vg-mcp` (`vibegraph_context`, `vibegraph_impact`, `vibegraph_query`) to author a file/line-cited Markdown PR review.
- Posts the review comment and **blocks merge (`HTTP 422` + Slack alert)** when `risk_level === 'CRITICAL'`.

```bash
curl -X POST http://127.0.0.1:5678/webhook/vibegraph-pr-gate \
  -H "Content-Type: application/json" \
  -d '{"action":"opened","repo_id":"vibegraph","pr_number":42,"title":"Refactor compute_impact","base_ref":"HEAD~1","head_ref":"HEAD"}'
```

### 2. `02-ai-agent-mcp-codebase-copilot.json`
**Engineering Q&A Copilot Connected Directly to `vg-mcp` Streamable HTTP (`/mcp`)**
- Dual entry points: built-in **n8n Studio Chat** (`@n8n/n8n-nodes-langchain.chatTrigger`) and **Slack / Discord / Microsoft Teams Slash Webhook** (`POST /webhook/vibegraph-copilot`, including automatic Slack `url_verification` handshake).
- Connects `@n8n/n8n-nodes-langchain.mcpClientTool` (`typeVersion: 1.4`, `httpStreamable`) to `http://127.0.0.1:8585/mcp` exposing `vibegraph_query`, `vibegraph_context`, `vibegraph_impact`, `vibegraph_detect_changes`, `vibegraph_rename_plan`, `vibegraph_explain_failure_path`, `vibegraph_pdg_query`, and `vibegraph_taint_explain`.

### 3. `03-sentry-incident-root-cause-triager.json`
**Sentry / Runtime Error Webhook -> Failure Path + Symbol Context + Blast Radius -> Structured AI RCA -> Jira/Linear**
- Parses structured Sentry exception frames or raw multi-language stacktraces.
- Executes `Explain Failure Path` -> `Get Symbol Context` -> `Impact Analysis` to compute customer blast radius (`P0`..`P3` severity).
- Enforces a deterministic JSON schema via `Structured Output Parser` (`severity`, `suspect_symbol`, `suspect_file_line`, `root_cause_summary`, `proposed_fix_hint`, `regression_tests`, `ticket_title`, `ticket_markdown`) and creates a Jira/Linear engineering issue.

### 4. `04-live-git-sync-and-architecture-digest.json`
**Git Push Webhook / Daily Cron / Live Drift SSE -> Incremental SHA-256 Re-Index -> Cluster Cohesion & Tech-Debt Delta Report**
- Triggered by Git push (`POST /webhook/vibegraph-git-push`), daily `08:00` Cron, or live `VibeGraph Trigger` SSE events (`index_completed`, `architecture_drift`, `blast_radius_alert`).
- Runs incremental `Analyze Repository` (`incremental: true`), fetches a bounded graph snapshot (`?max_nodes=2500`), computes low-cohesion clusters (`cohesion_score < 0.45`), cross-cluster coupling ratios, and god-symbol fan-in hotspots against the previous run's baseline, and publishes a sprint refactoring digest.

---

## Development & Verification

```bash
cd integrations/n8n/n8n-nodes-vibegraph
npm install
npm run build
npm test
```
