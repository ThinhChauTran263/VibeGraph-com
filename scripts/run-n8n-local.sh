#!/usr/bin/env bash
# Zero-Docker Lightweight Local n8n Starter pre-wired with `n8n-nodes-vibegraph` + MCP Client Tool.
# Runs `npx n8n` in SQLite mode (~180 MB RAM, zero Postgres/Qdrant/Docker required).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VG_NEXT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
N8N_INT_DIR="${VG_NEXT_ROOT}/integrations/n8n"
NODE_PKG_DIR="${N8N_INT_DIR}/n8n-nodes-vibegraph"
WORKFLOWS_DIR="${N8N_INT_DIR}/workflows"

VIBEGRAPH_URL="${VIBEGRAPH_URL:-http://127.0.0.1:8585}"
N8N_PORT="${N8N_PORT:-5678}"
N8N_HOST="${N8N_HOST:-127.0.0.1}"
USE_GLOBAL_HOME=0
WITH_SERVER=0
IMPORT_WORKFLOWS=0
REBUILD_NODES=0
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: ./scripts/run-n8n-local.sh [options]

Options:
  --vibegraph-url <url>   VibeGraph server base URL (default: http://127.0.0.1:8585)
  --port <port>           n8n HTTP port (default: 5678)
  --host <addr>           n8n bind host (default: 127.0.0.1)
  --global-home           Use ~/.n8n instead of isolated .vibegraph/n8n-home
  --with-server           Auto-start `./run-local.sh` in the background if not running
  --import-workflows      Pre-import all 4 workflows from integrations/n8n/workflows/
  --rebuild-nodes         Force rebuild of n8n-nodes-vibegraph
  --dry-run               Validate Node >=20, build/stage custom nodes, print config, and exit 0
  -h, --help              Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --vibegraph-url) VIBEGRAPH_URL="$2"; shift 2 ;;
    --port) N8N_PORT="$2"; shift 2 ;;
    --host) N8N_HOST="$2"; shift 2 ;;
    --global-home) USE_GLOBAL_HOME=1; shift ;;
    --with-server) WITH_SERVER=1; shift ;;
    --import-workflows) IMPORT_WORKFLOWS=1; shift ;;
    --rebuild-nodes) REBUILD_NODES=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[vibegraph-n8n] Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

log_step() { printf '\033[35m[vibegraph-n8n]\033[0m %s\n' "$*"; }
log_ok()   { printf '\033[32m[vibegraph-n8n] OK:\033[0m %s\n' "$*"; }
log_warn() { printf '\033[33m[vibegraph-n8n] WARN:\033[0m %s\n' "$*"; }

command -v node >/dev/null 2>&1 || { echo "[vibegraph-n8n] ERROR: node (>=20) is required." >&2; exit 1; }
command -v npm  >/dev/null 2>&1 || { echo "[vibegraph-n8n] ERROR: npm is required." >&2; exit 1; }
command -v npx  >/dev/null 2>&1 || { echo "[vibegraph-n8n] ERROR: npx is required." >&2; exit 1; }

NODE_VER="$(node -v)"
NODE_MAJOR="${NODE_VER#v}"
NODE_MAJOR="${NODE_MAJOR%%.*}"
if (( NODE_MAJOR < 20 )); then
  echo "[vibegraph-n8n] ERROR: Node.js >= 20.0.0 is required (found ${NODE_VER})." >&2
  exit 1
fi
log_ok "Node runtime verified: ${NODE_VER}"

# Build n8n-nodes-vibegraph if needed
DIST_NODE_JS="${NODE_PKG_DIR}/dist/nodes/VibeGraph/VibeGraph.node.js"
if [[ -f "${NODE_PKG_DIR}/package.json" ]]; then
  if (( REBUILD_NODES == 1 )) || [[ ! -f "$DIST_NODE_JS" ]]; then
    log_step "Building n8n-nodes-vibegraph..."
    (
      cd "$NODE_PKG_DIR"
      if [[ ! -d node_modules ]]; then
        if [[ -f package-lock.json ]]; then
          npm ci --no-audit --no-fund
        else
          npm install --no-audit --no-fund
        fi
      fi
      npm run build
    )
  fi
  log_ok "Custom node package ready: ${NODE_PKG_DIR}"
else
  log_warn "Package ${NODE_PKG_DIR}/package.json not yet present; staging directory prepared."
fi

STATE_ROOT="${VG_NEXT_ROOT}/.vibegraph"
CUSTOM_EXT_ROOT="${STATE_ROOT}/n8n-custom"
mkdir -p "${CUSTOM_EXT_ROOT}/node_modules"

if [[ -d "$NODE_PKG_DIR" && ! -e "${CUSTOM_EXT_ROOT}/node_modules/n8n-nodes-vibegraph" ]]; then
  ln -s "$NODE_PKG_DIR" "${CUSTOM_EXT_ROOT}/node_modules/n8n-nodes-vibegraph" 2>/dev/null || \
    cp -R "$NODE_PKG_DIR" "${CUSTOM_EXT_ROOT}/node_modules/n8n-nodes-vibegraph"
fi

if (( USE_GLOBAL_HOME == 1 )); then
  N8N_USER_FOLDER="${HOME}"
else
  N8N_USER_FOLDER="${STATE_ROOT}/n8n-home"
  mkdir -p "$N8N_USER_FOLDER"
fi

NORM_VG_URL="${VIBEGRAPH_URL%/}"
if [[ -d "$NODE_PKG_DIR" ]]; then
  CUSTOM_EXT_VAL="${CUSTOM_EXT_ROOT};${NODE_PKG_DIR}"
else
  CUSTOM_EXT_VAL="${CUSTOM_EXT_ROOT}"
fi

export DB_TYPE="sqlite"
export N8N_USER_FOLDER="$N8N_USER_FOLDER"
export N8N_HOST="$N8N_HOST"
export N8N_PORT="$N8N_PORT"
export N8N_PROTOCOL="http"
export WEBHOOK_URL="http://${N8N_HOST}:${N8N_PORT}/"
export N8N_CUSTOM_EXTENSIONS="$CUSTOM_EXT_VAL"
export N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE="true"
export N8N_DIAGNOSTICS_ENABLED="false"
export N8N_PERSONALIZATION_ENABLED="false"
export N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS="false"
export VIBEGRAPH_URL="$NORM_VG_URL"
export VIBEGRAPH_API_URL="${NORM_VG_URL}/api/v1"
export VIBEGRAPH_MCP_URL="${NORM_VG_URL}/mcp"

VG_BG_PID=""
cleanup() {
  if [[ -n "$VG_BG_PID" ]] && kill -0 "$VG_BG_PID" 2>/dev/null; then
    log_step "Stopping companion VibeGraph server (PID ${VG_BG_PID})..."
    kill "$VG_BG_PID" 2>/dev/null || true
    wait "$VG_BG_PID" 2>/dev/null || true
  fi
}
trap cleanup INT TERM EXIT

if curl -fsS --max-time 2 "${NORM_VG_URL}/api/v1/health" >/dev/null 2>&1; then
  log_ok "Connected to live VibeGraph server at ${NORM_VG_URL}"
elif (( WITH_SERVER == 1 && DRY_RUN == 0 )); then
  log_step "Starting companion VibeGraph server via run-local.sh..."
  "${SCRIPT_DIR}/run-local.sh" &
  VG_BG_PID=$!
  for _ in $(seq 1 80); do
    if curl -fsS --max-time 2 "${NORM_VG_URL}/api/v1/health" >/dev/null 2>&1; then
      log_ok "Companion VibeGraph server online at ${NORM_VG_URL}"
      break
    fi
    sleep 0.25
  done
else
  log_warn "VibeGraph server not currently listening at ${NORM_VG_URL}. Start it via: ./scripts/run-local.sh"
fi

WF_COUNT=0
if [[ -d "$WORKFLOWS_DIR" ]]; then
  WF_COUNT="$(find "$WORKFLOWS_DIR" -maxdepth 1 -name '*.json' | wc -l | tr -d ' ')"
fi

cat <<EOF

==================================================================
  VibeGraph x n8n — Zero-Docker SQLite Automation Stack
==================================================================
  n8n Editor URL              : http://${N8N_HOST}:${N8N_PORT}
  Database Mode               : SQLite (${N8N_USER_FOLDER}/.n8n/database.sqlite)
  N8N_CUSTOM_EXTENSIONS       : ${N8N_CUSTOM_EXTENSIONS}
  Allow AI Agent Tool Usage   : ${N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE}
  VIBEGRAPH_URL               : ${VIBEGRAPH_URL}
  VIBEGRAPH_MCP_URL           : ${VIBEGRAPH_MCP_URL}
  Bundled Workflows Found     : ${WF_COUNT}
==================================================================

EOF

if (( DRY_RUN == 1 )); then
  log_ok "Dry-run validation complete."
  exit 0
fi

if (( IMPORT_WORKFLOWS == 1 && WF_COUNT > 0 )); then
  for wf in "${WORKFLOWS_DIR}"/*.json; do
    [[ -f "$wf" ]] || continue
    log_step "Importing workflow $(basename "$wf")..."
    npx --yes n8n import:workflow "--input=${wf}"
  done
  log_ok "Imported ${WF_COUNT} VibeGraph workflows."
fi

log_step "Starting npx n8n (SQLite mode)..."
exec npx --yes n8n start
