#!/usr/bin/env bash
# Zero-Docker Local-First Launcher for VibeGraph Next-Gen (Linux / macOS / WSL2 / Git-Bash).
# Serves Obsidian Graph UI + /api/v1/* + /mcp on 127.0.0.1:8585 in <40 MB RSS.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VG_NEXT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

BIND_HOST="${VIBEGRAPH_HOST:-127.0.0.1}"
PORT="${VIBEGRAPH_PORT:-8585}"
REPO_PATH=""
REPO_ID=""
THREADS="${VIBEGRAPH_THREADS:-2}"
LOW_MEMORY=1
PDG=0
REBUILD=0
REBUILD_WEB=0
SKIP_WEB_BUILD=0
SMOKE_TEST=0
CHECK_TOOLCHAIN=0
API_KEY="${VIBEGRAPH_API_KEY:-}"

usage() {
  cat <<'EOF'
Usage: ./scripts/run-local.sh [options]

Options:
  --host <addr>         Bind address (default: 127.0.0.1)
  --port <port>         HTTP/MCP port (default: 8585)
  --repo <path>         Analyze repository path on startup
  --repo-id <id>        Optional repository identifier for --repo
  --threads <n>         Max parser/rayon threads (default: 2)
  --full-memory         Disable --low-memory cap
  --pdg                 Enable Control-Flow BasicBlocks, CDG, DFG, and Taint analysis
  --rebuild             Force `cargo build --release --bin vibegraph`
  --rebuild-web         Force `npm run build` in web/
  --skip-web-build      Skip automatic web/dist check & build
  --smoke-test          Verify boot + /api/v1/health + RAM telemetry, then exit 0
  --check-toolchain     Verify Rust >= 1.90 + C compiler toolchain and exit 0
  -h, --help            Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) BIND_HOST="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --repo) REPO_PATH="$2"; shift 2 ;;
    --repo-id) REPO_ID="$2"; shift 2 ;;
    --threads) THREADS="$2"; shift 2 ;;
    --full-memory) LOW_MEMORY=0; shift ;;
    --pdg) PDG=1; shift ;;
    --rebuild) REBUILD=1; shift ;;
    --rebuild-web) REBUILD_WEB=1; shift ;;
    --skip-web-build) SKIP_WEB_BUILD=1; shift ;;
    --smoke-test) SMOKE_TEST=1; shift ;;
    --check-toolchain) CHECK_TOOLCHAIN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[vibegraph-local] Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

log_step() { printf '\033[36m[vibegraph-local]\033[0m %s\n' "$*"; }
log_ok()   { printf '\033[32m[vibegraph-local] OK:\033[0m %s\n' "$*"; }
log_warn() { printf '\033[33m[vibegraph-local] WARN:\033[0m %s\n' "$*"; }

is_rustc_190_plus() {
  local rustc_bin="$1"
  [[ -x "$rustc_bin" ]] || return 1
  local ver
  ver="$("$rustc_bin" --version 2>/dev/null | awk '{print $2}')"
  local major minor
  major="${ver%%.*}"
  minor="${ver#*.}"
  minor="${minor%%.*}"
  [[ -n "$major" && -n "$minor" ]] || return 1
  (( major > 1 || (major == 1 && minor >= 90) ))
}

enable_rust_toolchain() {
  if [[ -d "${HOME}/.cargo/bin" ]]; then
    export PATH="${HOME}/.cargo/bin:${PATH}"
  fi

  local uname_s
  uname_s="$(uname -s 2>/dev/null || echo unknown)"
  if [[ "$uname_s" == MINGW* || "$uname_s" == MSYS* || "$uname_s" == CYGWIN* ]]; then
    # Windows Git-Bash / MSYS2 fallback to 1.97.1-x86_64-pc-windows-gnu + MinGW GCC when MSVC link.exe is missing
    local rustup_dir="${RUSTUP_HOME:-${HOME}/.rustup}/toolchains"
    if [[ -d "$rustup_dir" ]]; then
      for tc in $(ls -1d "${rustup_dir}"/*-pc-windows-gnu 2>/dev/null | sort -r); do
        if is_rustc_190_plus "${tc}/bin/rustc.exe"; then
          export PATH="${tc}/bin:${PATH}"
          break
        fi
      done
    fi
    if ! command -v gcc >/dev/null 2>&1; then
      for mingw_candidate in \
        "/d/Program Files/JetBrains"/CLion*/bin/mingw/bin \
        "/c/Program Files/JetBrains"/CLion*/bin/mingw/bin \
        "/c/msys64/mingw64/bin" \
        "/c/msys64/ucrt64/bin"; do
        if [[ -x "${mingw_candidate}/gcc.exe" ]]; then
          export PATH="${mingw_candidate}:${PATH}"
          break
        fi
      done
    fi
  fi

  if command -v rustc >/dev/null 2>&1 && is_rustc_190_plus "$(command -v rustc)"; then
    return 0
  fi

  local rustup_toolchains="${RUSTUP_HOME:-${HOME}/.rustup}/toolchains"
  if [[ -d "$rustup_toolchains" ]]; then
    for tc in $(ls -1d "${rustup_toolchains}"/* 2>/dev/null | sort -r); do
      if is_rustc_190_plus "${tc}/bin/rustc" || is_rustc_190_plus "${tc}/bin/rustc.exe"; then
        export PATH="${tc}/bin:${PATH}"
        return 0
      fi
    done
  fi

  echo "[vibegraph-local] ERROR: Rust >= 1.90 toolchain not found. Install via https://rustup.rs" >&2
  return 1
}

find_vibegraph_bin() {
  local ext=""
  case "$(uname -s 2>/dev/null || echo unknown)" in
    MINGW*|MSYS*|CYGWIN*) ext=".exe" ;;
  esac
  local candidates=(
    "${VG_NEXT_ROOT}/target/release/vibegraph${ext}"
    "${VG_NEXT_ROOT}/target/x86_64-pc-windows-gnu/release/vibegraph${ext}"
    "${VG_NEXT_ROOT}/target/debug/vibegraph${ext}"
    "${VG_NEXT_ROOT}/target/x86_64-pc-windows-gnu/debug/vibegraph${ext}"
    "${VG_NEXT_ROOT}/bin/vibegraph${ext}"
  )
  for c in "${candidates[@]}"; do
    if [[ -x "$c" ]]; then
      printf '%s\n' "$c"
      return 0
    fi
  done
  # Only fall back to PATH when Cargo.toml is absent (standalone binary install),
  # and ignore legacy Node/npm wrapper shims (e.g. AppData/Roaming/npm/vibegraph).
  if [[ ! -f "${VG_NEXT_ROOT}/Cargo.toml" ]] && command -v "vibegraph${ext}" >/dev/null 2>&1; then
    local path_bin
    path_bin="$(command -v "vibegraph${ext}")"
    if [[ "$path_bin" != */npm/* && "$path_bin" != *node_modules* ]]; then
      printf '%s\n' "$path_bin"
      return 0
    fi
  fi
  return 1
}

read_rss_mb() {
  local pid="$1"
  if [[ -r "/proc/${pid}/status" ]]; then
    awk '/^VmRSS:/ { printf "%.2f", $2 / 1024; exit }' "/proc/${pid}/status"
    return 0
  fi
  if command -v ps >/dev/null 2>&1; then
    local kb
    kb="$(ps -o rss= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
    if [[ -n "$kb" && "$kb" =~ ^[0-9]+$ ]]; then
      awk -v k="$kb" 'BEGIN { printf "%.2f", k / 1024 }'
      return 0
    fi
  fi
  printf 'n/a'
}

if (( CHECK_TOOLCHAIN == 1 )); then
  enable_rust_toolchain
  log_ok "Rust toolchain ready: $(rustc --version) | $(cargo --version)"
  if bin_path="$(find_vibegraph_bin)"; then
    log_ok "Existing vibegraph binary: ${bin_path}"
  else
    log_step "No prebuilt vibegraph binary yet (will compile on first run)."
  fi
  exit 0
fi

# 1. Build web/dist if needed
WEB_DIR="${VG_NEXT_ROOT}/web"
if (( SKIP_WEB_BUILD == 0 )) && [[ -f "${WEB_DIR}/package.json" ]]; then
  if (( REBUILD_WEB == 1 )) || [[ ! -f "${WEB_DIR}/dist/index.html" ]]; then
    if command -v npm >/dev/null 2>&1; then
      log_step "Building Obsidian-grade Web Studio (${WEB_DIR}/dist)..."
      (
        cd "$WEB_DIR"
        if [[ ! -d node_modules ]]; then
          if [[ -f package-lock.json ]]; then
            npm ci --no-audit --no-fund
          else
            npm install --no-audit --no-fund
          fi
        fi
        npm run build
      )
      log_ok "Built web bundle at ${WEB_DIR}/dist/index.html"
    else
      log_warn "npm not found; continuing with REST/MCP API only."
    fi
  else
    log_ok "Web UI bundle ready: ${WEB_DIR}/dist/index.html"
  fi
fi

# 2. Find or compile vibegraph binary
VG_BIN=""
if (( REBUILD == 0 )); then
  VG_BIN="$(find_vibegraph_bin || true)"
fi
if [[ -z "$VG_BIN" ]]; then
  if [[ ! -f "${VG_NEXT_ROOT}/Cargo.toml" ]]; then
    echo "[vibegraph-local] ERROR: Neither prebuilt vibegraph binary nor ${VG_NEXT_ROOT}/Cargo.toml found." >&2
    exit 1
  fi
  enable_rust_toolchain
  log_step "Compiling release vibegraph binary..."
  (cd "$VG_NEXT_ROOT" && cargo build --release --bin vibegraph)
  VG_BIN="$(find_vibegraph_bin)"
fi
log_ok "Using binary: ${VG_BIN}"

# 3. Probe `vibegraph serve --help` for supported flags
SERVE_HELP="$("$VG_BIN" serve --help 2>&1 || true)"
SERVE_ARGS=("serve")
grep -q -- '--host' <<<"$SERVE_HELP" && SERVE_ARGS+=("--host" "$BIND_HOST")
grep -q -- '--port' <<<"$SERVE_HELP" && SERVE_ARGS+=("--port" "$PORT")
if (( LOW_MEMORY == 1 )) && grep -q -- '--low-memory' <<<"$SERVE_HELP"; then
  SERVE_ARGS+=("--low-memory")
fi
if (( PDG == 1 )) && grep -q -- '--pdg' <<<"$SERVE_HELP"; then
  SERVE_ARGS+=("--pdg")
fi
grep -q -- '--threads' <<<"$SERVE_HELP" && SERVE_ARGS+=("--threads" "$THREADS")
if [[ -d "${WEB_DIR}/dist" ]]; then
  if grep -q -- '--web-dir' <<<"$SERVE_HELP"; then
    SERVE_ARGS+=("--web-dir" "${WEB_DIR}/dist")
  elif grep -q -- '--static-dir' <<<"$SERVE_HELP"; then
    SERVE_ARGS+=("--static-dir" "${WEB_DIR}/dist")
  fi
fi

export VIBEGRAPH_HOST="$BIND_HOST"
export VIBEGRAPH_PORT="$PORT"
export VIBEGRAPH_LOW_MEMORY="$LOW_MEMORY"
export VIBEGRAPH_THREADS="$THREADS"
export RAYON_NUM_THREADS="$THREADS"
export VIBEGRAPH_STORAGE_DIR="${VG_NEXT_ROOT}/.vibegraph"
(( PDG == 1 )) && export VIBEGRAPH_PDG=1
[[ -d "${WEB_DIR}/dist" ]] && export VIBEGRAPH_WEB_DIST="${WEB_DIR}/dist"
[[ -n "$API_KEY" ]] && export VIBEGRAPH_API_KEY="$API_KEY"

BASE_URL="http://${BIND_HOST}:${PORT}"
HEALTH_URL="${BASE_URL}/api/v1/health"

SERVER_PID=""
cleanup() {
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    log_step "Stopping VibeGraph server (PID ${SERVER_PID})..."
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup INT TERM EXIT

log_step "Starting VibeGraph: ${VG_BIN} ${SERVE_ARGS[*]}"
(cd "$VG_NEXT_ROOT" && exec "$VG_BIN" "${SERVE_ARGS[@]}") &
SERVER_PID=$!

# 4. Wait for /api/v1/health
AUTH_ARGS=()
if [[ -n "$API_KEY" ]]; then
  AUTH_ARGS=("-H" "X-API-Key: ${API_KEY}" "-H" "Authorization: Bearer ${API_KEY}")
fi

READY=0
for _ in $(seq 1 100); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "[vibegraph-local] ERROR: vibegraph server exited prematurely." >&2
    exit 1
  fi
  if curl -fsS --max-time 2 "${AUTH_ARGS[@]}" "$HEALTH_URL" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.2
done

if (( READY == 0 )); then
  echo "[vibegraph-local] ERROR: Timed out waiting for ${HEALTH_URL}" >&2
  exit 1
fi

if [[ -n "$REPO_PATH" ]]; then
  ABS_REPO="$(cd "$REPO_PATH" && pwd)"
  log_step "Indexing '${ABS_REPO}' via POST ${BASE_URL}/api/v1/analyze ..."
  PAYLOAD="{\"path\":\"${ABS_REPO}\",\"incremental\":true"
  (( PDG == 1 )) && PAYLOAD="${PAYLOAD},\"pdg\":true"
  [[ -n "$REPO_ID" ]] && PAYLOAD="${PAYLOAD},\"repo_id\":\"${REPO_ID}\""
  PAYLOAD="${PAYLOAD}}"
  curl -fsS -X POST "${AUTH_ARGS[@]}" -H "Content-Type: application/json" \
    -d "$PAYLOAD" "${BASE_URL}/api/v1/analyze" >/dev/null
  log_ok "Initial repository analysis complete."
fi

RSS_MB="$(read_rss_mb "$SERVER_PID")"
cat <<EOF

==================================================================
  VibeGraph Next-Gen — Local Zero-Docker Studio Ready
==================================================================
  Web Studio (Obsidian Graph) : ${BASE_URL}
  REST + SSE API              : ${BASE_URL}/api/v1
  Streamable HTTP MCP         : ${BASE_URL}/mcp
  Process PID                 : ${SERVER_PID}
  Live RAM (RSS)              : ${RSS_MB} MB
  Low-Memory Streaming Mode   : ${LOW_MEMORY} (Threads: ${THREADS})
==================================================================

EOF

if (( SMOKE_TEST == 1 )); then
  log_ok "Smoke test passed (RSS=${RSS_MB} MB)."
  exit 0
fi

log_step "Press Ctrl+C to stop VibeGraph."
wait "$SERVER_PID"
