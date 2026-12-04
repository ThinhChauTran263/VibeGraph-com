#!/usr/bin/env bash
# Zero-Docker Ultra-Low-RAM Local Launcher for n8n + VibeGraph (SQLite mode)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_PKG_DIR="${SCRIPT_DIR}/n8n-nodes-vibegraph"
WORKFLOWS_DIR="${SCRIPT_DIR}/workflows"
CUSTOM_EXT_ROOT="${HOME}/.n8n/custom-vibegraph"

PORT="${N8N_PORT:-5678}"
VIBEGRAPH_URL="${VIBEGRAPH_URL:-http://127.0.0.1:8585}"
IMPORT_WORKFLOWS=false
DRY_RUN=false

for arg in "$@"; do
  case "$arg" in
    --import-workflows) IMPORT_WORKFLOWS=true ;;
    --dry-run) DRY_RUN=true ;;
    --port=*) PORT="${arg#*=}" ;;
    --vibegraph-url=*) VIBEGRAPH_URL="${arg#*=}" ;;
  esac
done

echo "==> [VibeGraph x n8n] Zero-Docker Ultra-Low-RAM Local Setup"

if [ ! -f "${NODE_PKG_DIR}/dist/index.js" ]; then
  echo " -> Building n8n-nodes-vibegraph TypeScript package..."
  (
    cd "${NODE_PKG_DIR}"
    [ -d node_modules ] || npm install
    npm run build
  )
fi

mkdir -p "${CUSTOM_EXT_ROOT}"
ln -sfn "${NODE_PKG_DIR}" "${CUSTOM_EXT_ROOT}/n8n-nodes-vibegraph"

NORMALIZED_VG_URL="${VIBEGRAPH_URL%/}"
if command -v curl >/dev/null 2>&1; then
  if curl -fsS --max-time 2 "${NORMALIZED_VG_URL}/api/v1/health" >/dev/null 2>&1; then
    echo " -> Connected to local vg-server (${NORMALIZED_VG_URL})"
  else
    echo " -> Note: vg-server not yet responding at ${NORMALIZED_VG_URL}/api/v1/health"
    echo "    Start it anytime: vibegraph serve --port 8585 --low-memory"
  fi
fi

export DB_TYPE="sqlite"
export N8N_PORT="${PORT}"
export N8N_HOST="127.0.0.1"
export N8N_LISTEN_ADDRESS="127.0.0.1"
export N8N_CUSTOM_EXTENSIONS="${CUSTOM_EXT_ROOT}"
export N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE="true"
export N8N_DIAGNOSTICS_ENABLED="false"
export N8N_VERSION_NOTIFICATIONS_ENABLED="false"
export N8N_TEMPLATES_ENABLED="false"
export N8N_HIRING_BANNER_ENABLED="false"
export NODE_OPTIONS="--max-old-space-size=512"
export VIBEGRAPH_URL="${NORMALIZED_VG_URL}"
export VIBEGRAPH_MCP_URL="${NORMALIZED_VG_URL}/mcp"

echo " -> Mode           : SQLite Local-First (Zero Docker)"
echo " -> n8n UI         : http://127.0.0.1:${PORT}"
echo " -> vg-server REST : ${VIBEGRAPH_URL}"
echo " -> vg-mcp HTTP    : ${VIBEGRAPH_MCP_URL}"

if [ "${DRY_RUN}" = "true" ]; then
  echo "==> Dry-run validation succeeded."
  exit 0
fi

if [ "${IMPORT_WORKFLOWS}" = "true" ]; then
  echo " -> Importing 4 VibeGraph workflows..."
  npx --yes n8n import:workflow --separate --input="${WORKFLOWS_DIR}"
fi

exec npx --yes n8n start
