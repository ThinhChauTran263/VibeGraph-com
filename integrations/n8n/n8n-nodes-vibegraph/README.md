# n8n-nodes-vibegraph

Official n8n community node package for **VibeGraph Next-Gen** (`vg-server` REST/SSE + `vg-mcp` fallback):

- **Credentials**: `VibeGraphApi` (`X-API-Key` + `Authorization: Bearer`, HMAC-SHA256 webhook signature secret, `/api/v1/health` connection check).
- **Action Node**: `VibeGraph` (`usableAsTool: true`)
  - `Analyze Repository` (`POST /api/v1/analyze`)
  - `Impact Analysis (Blast Radius)` (`POST /api/v1/impact`)
  - `Query Execution Flows` (`POST /api/v1/query`)
  - `Get Symbol Context` (`POST /api/v1/context`)
  - `Detect Git Changes` (`POST /api/v1/changes`)
  - `Explain Failure Path` (`POST /api/v1/explain-failure` with `/api/v1/failure-path` & `/mcp` JSON-RPC 2.0 fallback)
- **Trigger Node**: `VibeGraphTrigger`
  - Webhook Push (`POST /api/v1/webhooks/subscribe` auto-registration + HMAC-SHA256 verification)
  - Firewall-friendly Server-Sent Events stream (`GET /api/v1/events/stream`)
  - Fires on `High/Critical Blast Radius Detected`, `Index Completed`, and `Architecture Drift Alert`.

## Build & Test

```bash
npm install
npm run build
npm test
```

See [`../README.md`](../README.md) for Zero-Docker local `npx n8n` setup, optional Docker Compose stack, and the 4 pre-built AI Agent + MCP workflows.
