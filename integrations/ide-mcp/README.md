# VibeGraph Next-Gen — IDE MCP Integrations, Skill Pack & Zero-Docker Local Launchers

Connect **Antigravity**, **Claude Code**, **Cursor**, **Windsurf**, and **Codex** directly to VibeGraph's multi-language Code Property Graph (`13` languages, `<40 MB` local RAM, zero Docker/Neo4j/Postgres required).

---

## 1. Quick Start (Zero-Docker Local-First Mode)

### Step 1 — Start the Local VibeGraph Studio + MCP Server (`127.0.0.1:8585`)
```powershell
# Windows PowerShell (auto-detects Rust/MinGW or release binary, builds web/dist if needed, logs live RAM)
.\scripts\run-local.ps1 -RepoPath . -OpenBrowser
```
```bash
# Linux / macOS / WSL2 / Git-Bash
./scripts/run-local.sh --repo .
```

### Step 2 — Install MCP Config + Agent Skill into Your IDE(s)
```powershell
# Install Streamable HTTP MCP (`http://127.0.0.1:8585/mcp`) + SKILL.md across all 5 IDEs
.\integrations\ide-mcp\install-ide-mcp.ps1 -Target all -Transport http

# Or install standalone stdio mode (`vibegraph mcp`) for a single IDE
.\integrations\ide-mcp\install-ide-mcp.ps1 -Target cursor -Transport stdio
```
```bash
# POSIX / Bash equivalent
./integrations/ide-mcp/install-ide-mcp.sh --target all --transport http
```

### Step 3 — (Optional) Launch Zero-Docker Local `n8n` Automation (`127.0.0.1:5678`)
```powershell
.\scripts\run-n8n-local.ps1 -WithVibeGraphServer -ImportWorkflows
```

### Step 4 — Run Empirical Multi-Repo Throughput, RAM & Latency Benchmarks
```powershell
.\scripts\benchmark-local.ps1
```

---

## 2. Supported IDEs & Exact Config Locations

| Agent / IDE | MCP Config Path | JSON/TOML Key | Agent Skill Install Path | Template File |
|---|---|---|---|---|
| **Antigravity** | `~/.gemini/antigravity/mcp_config.json` | `mcpServers.vibegraph` (`serverUrl`) | `~/.gemini/antigravity/skills/vibegraph-code-intelligence/SKILL.md` | `configs/antigravity.mcp_config.json` |
| **Claude Code** | `~/.claude.json` (or `.mcp.json`) | `mcpServers.vibegraph` (`type: "http"`, `url`) | `~/.claude/skills/vibegraph-code-intelligence/SKILL.md` | `configs/claude-code.mcp.json` |
| **Cursor** | `~/.cursor/mcp.json` (or `.cursor/mcp.json`) | `mcpServers.vibegraph` (`url`) | `~/.cursor/skills/vibegraph-code-intelligence/SKILL.md` | `configs/cursor.mcp.json` |
| **Windsurf** | `~/.codeium/windsurf/mcp_config.json` | `mcpServers.vibegraph` (`serverUrl`) | `~/.codeium/windsurf/skills/vibegraph-code-intelligence/SKILL.md` | `configs/windsurf.mcp_config.json` |
| **Codex** | `~/.codex/config.toml` | `[mcp_servers.vibegraph]` (`url`) | `~/.agents/skills/vibegraph-code-intelligence/SKILL.md` | `configs/codex.config.toml` |

> **Why Streamable HTTP (`http://127.0.0.1:8585/mcp`) is Default**: When multiple IDE windows, CLI sessions, and `n8n` AI Agents connect simultaneously, sharing the single `vibegraph serve` daemon avoids spawning duplicate indexers and keeps total system memory under `<40 MB` RSS while syncing live with the Obsidian Graph Studio UI. Standalone `stdio` (`vibegraph mcp`) is also included in every template and via `-Transport stdio`.

---

## 3. Exposed MCP Tools & Resources (`vg-mcp`)

### Tools
1. **`vibegraph_impact`** — Upstream/downstream BFS blast-radius analysis with `LOW | MEDIUM | HIGH | CRITICAL` risk scoring, `by_depth` callers, `affected_processes`, and `affected_clusters`.
2. **`vibegraph_query`** — Hybrid BM25 + semantic vector search (`RRF K=60`) grouped with matching execution flows (`processes`) and functional `clusters`.
3. **`vibegraph_context`** — 360-degree symbol inspection (`callers`, `callees`, `importers`, `type_refs`, `cluster`, `processes`, `source_snippet`).
4. **`vibegraph_detect_changes`** — Maps uncommitted or branch git diffs (`base_ref`..`head_ref`) to modified symbols, combined blast-radius risk, and `affected_tests`.
5. **`vibegraph_rename_plan`** — Multi-file semantic rename planner emitting exact line/column `PlannedEdit`s with `confidence` and `review_required` flags.
6. **`vibegraph_explain_failure_path`** — Parses multi-language stacktraces, resolves in-project frames to `SymbolNode`s, and ranks `root_cause_candidates` across execution flows.

### Resources
- `vibegraph://repo/{name}/context` — Repository overview, language breakdown, node/edge counts, and memory stats.
- `vibegraph://repo/{name}/clusters` — Functional domain clusters and cohesion scores.
- `vibegraph://repo/{name}/processes` — Entry-to-sink execution flow traces.
