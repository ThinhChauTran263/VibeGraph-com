# VibeGraph Obsidian Vault Bridge & Desktop Plugin (`vibegraph-obsidian-bridge`)

View and explore any 57-language codebase analyzed by `vibegraph` **both** in VibeGraph's built-in Web Studio (`http://127.0.0.1:8585`) **and** inside the native **Obsidian Desktop** Graph View with zero bloat!

## Features

1. **Standalone CLI Vault Exporter (`vibegraph-obsidian-export`)**:
   - Pulls `/api/v1/graph` (and optional `/api/v1/analyze` + `/api/v1/impact`) from your local `<40 MB` `vibegraph` Rust binary, or works 100% offline via `--from-json`.
   - Generates interconnected `[[wikilink]]` Markdown notes across:
     - `00-MOC-Overview.md` (Master Map of Content + Language Breakdown)
     - `clusters/*.md` (`FunctionalCluster` hubs with cohesion scores & member links)
     - `flows/*.md` (`ExecutionFlow` end-to-end call traces + embedded `mermaid` flowcharts)
     - `symbols/<language>/*.md` (Per-symbol signatures, docstrings, callers, callees, and `[EXTRACTED]`/`[INFERRED]` confidence tags)
     - `impact/*.md` (Blast-Radius `LOW`..`CRITICAL` reports & `#risk/*` tag overlays)
   - Pre-configures `.obsidian/graph.json`, `.obsidian/appearance.json`, and `.obsidian/snippets/vibegraph-obsidian.css` (`#0d0f14` dark theme, directional arrows, calibrated physics forces, and 18 automatic color groups covering `CRITICAL`/`HIGH`/`MEDIUM` risk, Flows, Clusters, HTTP Routes, and all 13 programming languages).

2. **Native Obsidian Community Plugin (`dist/main.js` + `manifest.json` + `styles.css`)**:
   - **Ribbon Button & Command**: `Sync Codebase Graph from Local VibeGraph Server`
   - **Analyze Modal**: `Analyze Local Repository Path & Sync Vault`
   - **Active-Note Blast Radius**: `Run Blast-Radius Impact Analysis on Active Symbol Note` (opens live impact breakdown in a split pane)
   - **Live SSE Auto-Sync**: Subscribes to `GET /api/v1/events/stream` to refresh notes on `index_completed` and surface `Notice` alerts on `HIGH`/`CRITICAL` `blast_radius_alert`.

## Quick Start

### 1. Build & Test
```bash
cd integrations/obsidian-bridge
npm install
npm run build
npm test
```

### 2. Export a Vault via CLI
```bash
# Live against local VibeGraph Rust server (http://127.0.0.1:8585)
node ./dist/export-vault.js --url http://127.0.0.1:8585 --out ./my-code-vault

# Trigger incremental indexing + overlay Blast-Radius for a target symbol
node ./dist/export-vault.js \
  --analyze D:/Projects/my-app \
  --impact "OrderService::checkout" \
  --max-nodes 5000 \
  --out ./my-code-vault

# Offline from a saved /api/v1/graph JSON payload
node ./dist/export-vault.js --from-json ./graph-snapshot.json --out ./my-code-vault
```
Then open `./my-code-vault` in **Obsidian Desktop** and press `Ctrl+G` (`Cmd+G` on macOS) to launch the Graph View!

### 3. Install as an Obsidian Plugin inside an Existing Vault
Copy `dist/main.js`, `dist/manifest.json`, and `dist/styles.css` into:
```text
<your-vault>/.obsidian/plugins/vibegraph-obsidian-bridge/
```
Enable **VibeGraph Code Intelligence Bridge** under **Settings → Community plugins** in Obsidian.
