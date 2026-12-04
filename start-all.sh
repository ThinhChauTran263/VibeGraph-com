#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

HOST_ADDR="${VIBEGRAPH_HOST:-127.0.0.1}"
PORT="${VIBEGRAPH_PORT:-8585}"

echo "================================================================"
echo "  VibeGraph Next-Gen (v2.0) — Local-First Ultra-Low-RAM Studio  "
echo "================================================================"

if [ ! -f "web/dist/index.html" ]; then
  echo "[1/2] Building Obsidian-grade Web Studio (web/dist)..."
  (cd web && npm install --no-audit --no-fund && npm run build)
fi

if [ ! -f "target/release/vibegraph" ]; then
  echo "[2/2] Building native Rust vibegraph binary (release)..."
  cargo build --release -p vg-cli
fi

echo "  Web Studio UI : http://${HOST_ADDR}:${PORT}"
echo "  REST/SSE API  : http://${HOST_ADDR}:${PORT}/api/v1/health"
echo "  MCP Endpoint  : http://${HOST_ADDR}:${PORT}/mcp"

exec ./target/release/vibegraph serve --host "$HOST_ADDR" --port "$PORT" --web-dir "$ROOT_DIR/web/dist" "$@"
