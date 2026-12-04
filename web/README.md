# VibeGraph Next-Gen Obsidian Web Studio (`@vibegraph/web-studio`)

Local-first, ultra-low-RAM **Code Property Graph (CPG) & Polyglot Blast-Radius Studio** built with **Vite 6 + Vue 3 + TypeScript + Tailwind CSS v4 + High-DPI HTML5 Canvas (`d3-force`)**.

## Highlights

1. **Obsidian-Grade Graph View & 0% Idle CPU Auto-Sleep Engine**:
   - Single High-DPI HTML5 `<canvas>` renderer (`#0d0f14` deep obsidian aesthetic, zero SVG/DOM node overhead).
   - **Auto-Sleep Physics**: `requestAnimationFrame` automatically halts at **0% idle CPU/GPU** once layout alpha settles (`<= 0.008`) or when the browser tab is hidden, waking instantly on hover, drag, pan, zoom, or force adjustment.
   - **Hover Spotlight**: Hovering any symbol illuminates its 1-hop incoming/outgoing call neighborhood while smoothly dimming unrelated symbols to `12%` opacity.
   - **Global Graph <-> Local Graph Toggle**: Switch seamlessly between the full repository CPG and an Obsidian-style `1..5`-hop ego neighborhood synced with the 360° Symbol Context inspector.
   - **4-Section Floating Graph Settings Panel**:
     - **Filters**: Live name/path filter, 13-language filter, symbol kind filter, and `Hide orphan nodes`.
     - **Groups**: Color by `Functional Cluster`, `Language`, `Symbol Kind`, or `Blast-Radius Risk`.
     - **Display**: `Node size`, `Link thickness`, `Text fade threshold` (zoom LOD), `Arrows`, `Flow pulse`, `Cluster hulls`, and `Edge kinds`.
     - **Forces**: Live sliders for `Center force`, `Repel force`, `Link force`, `Link distance`, plus `Freeze` and `Reheat`.

2. **Full `vg-server` REST, SSE & `vg-mcp` Integration + Standalone Fallback**:
   - Auto-detects same-origin when `dist/` is served directly by the self-contained Rust `vibegraph` binary (`http://127.0.0.1:8585`), or connects from Vite dev (`http://127.0.0.1:5177`) / `VITE_API_URL`.
   - Consumes `GET /api/v1/health`, `GET /api/v1/graph?max_nodes=...`, `POST /api/v1/analyze`, `POST /api/v1/impact`, `GET /api/v1/pdg`, `POST /api/v1/pdg/query`, `POST /api/v1/pdg/impact`, `POST /api/v1/taint`, `POST /api/v1/query`, `POST /api/v1/context`, `POST /api/v1/changes`, `POST /api/v1/explain-failure`, `POST /api/v1/rename-plan`, `POST /api/v1/webhooks/git`, `GET /api/v1/events/stream` (SSE), and `POST /mcp` (JSON-RPC 2.0).
   - **Zero-Daemon Standalone Demo Fallback**: Works out-of-the-box offline with an embedded polyglot CPG + PDG/Taint model and real client-side BFS/RRF graph algorithms.

3. **4 Integrated Studio Views**:
   - **CPG Studio**: Interactive Canvas + Left Explorer (Symbols, Louvain Clusters, Execution Flows, Languages) + Right 360° Context, Safe Rename Planner, Blast-Radius Simulator, PDG/Taint & Live SSE Feed.
   - **Blast-Radius Lab**: Multi-hop propagation waterfall (`LOW`/`MEDIUM`/`HIGH`/`CRITICAL`), Git PR Diff Gate, Stacktrace Failure Path Triager, and Program Dependence Graph (`--pdg`) & Security Taint Explorer.
   - **Polyglot Matrix**: Breakdown across all 57 supported languages + cross-language call/FFI bridge explorer.
   - **n8n & MCP Ops**: Live `n8n-nodes-vibegraph` workflow simulator (4 pipelines), interactive `vg-mcp` JSON-RPC tool runner, and copyable MCP client configuration.

## Build & Verify

```bash
npm install
npm test
npm run build
```
