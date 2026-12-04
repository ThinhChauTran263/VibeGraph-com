#!/usr/bin/env bash
# Cross-IDE MCP Configuration & Agent Skill Installer for VibeGraph Next-Gen.
# Supports Antigravity, Claude Code, Cursor, Windsurf, and Codex (macOS / Linux / WSL2 / Git-Bash).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VG_NEXT_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
SKILL_SRC_DIR="${SCRIPT_DIR}/skills/vibegraph-code-intelligence"

TARGETS="all"
TRANSPORT="http"
SERVER_URL="http://127.0.0.1:8585/mcp"
VG_COMMAND=""
API_KEY=""
HOME_ROOT="${HOME}"
SKIP_SKILLS=0
DRY_RUN=0
UNINSTALL=0

usage() {
  cat <<'EOF'
Usage: ./integrations/ide-mcp/install-ide-mcp.sh [options]

Options:
  --target <list>         Comma-separated IDs: all,antigravity,claude,cursor,windsurf,codex (default: all)
  --transport <mode>      http (default, zero-RAM shared server) or stdio (`vibegraph mcp`)
  --server-url <url>      Streamable HTTP MCP endpoint (default: http://127.0.0.1:8585/mcp)
  --command <path>        Explicit path to `vibegraph` binary for stdio mode
  --api-key <key>         Optional X-API-Key / VIBEGRAPH_API_KEY
  --home-root <dir>       Override user home directory (for sandboxed testing)
  --skip-skills           Install MCP server entries only (skip SKILL.md copy)
  --dry-run               Preview operations without modifying disk
  --uninstall             Remove VibeGraph MCP entries & installed skill folders
  -h, --help              Show help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) TARGETS="$2"; shift 2 ;;
    --transport) TRANSPORT="$2"; shift 2 ;;
    --server-url) SERVER_URL="$2"; shift 2 ;;
    --command) VG_COMMAND="$2"; shift 2 ;;
    --api-key) API_KEY="$2"; shift 2 ;;
    --home-root) HOME_ROOT="$2"; shift 2 ;;
    --skip-skills) SKIP_SKILLS=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[vibegraph-ide] Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ "$TRANSPORT" != "http" && "$TRANSPORT" != "stdio" ]]; then
  echo "[vibegraph-ide] ERROR: --transport must be 'http' or 'stdio'" >&2
  exit 1
fi

command -v node >/dev/null 2>&1 || {
  echo "[vibegraph-ide] ERROR: node is required for lossless JSON/TOML config merging." >&2
  exit 1
}

if [[ -z "$VG_COMMAND" ]]; then
  for c in \
    "${VG_NEXT_ROOT}/target/release/vibegraph" \
    "${VG_NEXT_ROOT}/target/release/vibegraph.exe" \
    "${VG_NEXT_ROOT}/target/x86_64-pc-windows-gnu/release/vibegraph.exe" \
    "${VG_NEXT_ROOT}/target/debug/vibegraph" \
    "${VG_NEXT_ROOT}/target/debug/vibegraph.exe"; do
    if [[ -x "$c" ]]; then VG_COMMAND="$c"; break; fi
  done
  if [[ -z "$VG_COMMAND" ]]; then
    CANDIDATE_PATH="$(command -v vibegraph 2>/dev/null || true)"
    if [[ -n "$CANDIDATE_PATH" && "$CANDIDATE_PATH" != */npm/* && "$CANDIDATE_PATH" != *node_modules* ]]; then
      VG_COMMAND="$CANDIDATE_PATH"
    else
      VG_COMMAND="vibegraph"
    fi
  fi
fi

log_ide() { printf '\033[36m[vibegraph-ide]\033[0m %s\n' "$*"; }

has_target() {
  local needle="$1"
  [[ ",${TARGETS}," == *",all,"* || ",${TARGETS}," == *",${needle},"* ]]
}

upsert_json_mcp() {
  local editor_id="$1"
  local label="$2"
  local file_path="$3"

  if (( DRY_RUN == 1 )); then
    if (( UNINSTALL == 1 )); then
      log_ide "[DRY-RUN] Would remove mcpServers.vibegraph from ${label} (${file_path})"
    else
      log_ide "[DRY-RUN] Would upsert mcpServers.vibegraph (${TRANSPORT}) in ${label} (${file_path})"
    fi
    return 0
  fi

  mkdir -p "$(dirname "$file_path")"
  EDITOR_ID="$editor_id" FILE_PATH="$file_path" TRANSPORT="$TRANSPORT" \
  SERVER_URL="$SERVER_URL" VG_COMMAND="$VG_COMMAND" API_KEY="$API_KEY" UNINSTALL="$UNINSTALL" \
  node -e '
    const fs = require("fs");
    const file = process.env.FILE_PATH;
    const uninstall = process.env.UNINSTALL === "1";
    const transport = process.env.TRANSPORT;
    const editor = process.env.EDITOR_ID;
    const url = process.env.SERVER_URL;
    const cmd = process.env.VG_COMMAND;
    const apiKey = process.env.API_KEY;

    let doc = {};
    if (fs.existsSync(file)) {
      const raw = fs.readFileSync(file, "utf8").trim();
      if (raw) doc = JSON.parse(raw);
    } else if (uninstall) {
      process.exit(0);
    }
    if (!doc.mcpServers || typeof doc.mcpServers !== "object") doc.mcpServers = {};

    if (uninstall) {
      delete doc.mcpServers.vibegraph;
    } else if (transport === "stdio") {
      const entry = editor === "claude" ? { type: "stdio" } : {};
      entry.command = cmd;
      entry.args = ["mcp"];
      entry.env = { VIBEGRAPH_LOW_MEMORY: "1", ...(apiKey ? { VIBEGRAPH_API_KEY: apiKey } : {}) };
      doc.mcpServers.vibegraph = entry;
    } else if (editor === "claude") {
      doc.mcpServers.vibegraph = { type: "http", url, ...(apiKey ? { headers: { "X-API-Key": apiKey } } : {}) };
    } else if (editor === "cursor") {
      doc.mcpServers.vibegraph = { url, ...(apiKey ? { headers: { "X-API-Key": apiKey } } : {}) };
    } else {
      doc.mcpServers.vibegraph = { serverUrl: url, ...(apiKey ? { headers: { "X-API-Key": apiKey } } : {}) };
    }
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
  '
  if (( UNINSTALL == 1 )); then
    log_ide "Cleaned mcpServers.vibegraph from ${label} (${file_path})"
  else
    log_ide "Configured ${label} MCP (${TRANSPORT}) -> ${file_path}"
  fi
}

upsert_codex_toml() {
  local config_file="$1"
  if (( DRY_RUN == 1 )); then
    log_ide "[DRY-RUN] Would update [mcp_servers.vibegraph] in Codex (${config_file})"
    return 0
  fi
  mkdir -p "$(dirname "$config_file")"
  CONFIG_FILE="$config_file" TRANSPORT="$TRANSPORT" SERVER_URL="$SERVER_URL" \
  VG_COMMAND="$VG_COMMAND" API_KEY="$API_KEY" UNINSTALL="$UNINSTALL" \
  node -e '
    const fs = require("fs");
    const file = process.env.CONFIG_FILE;
    const uninstall = process.env.UNINSTALL === "1";
    const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const stripped = existing.replace(/^\[mcp_servers\.vibegraph(?:\.[^\]]+)?\]\r?\n[\s\S]*?(?=^\[|\z)/gm, "").trimEnd();
    if (uninstall) {
      if (fs.existsSync(file)) fs.writeFileSync(file, stripped ? stripped + "\n" : "", "utf8");
      process.exit(0);
    }
    const lines = ["[mcp_servers.vibegraph]"];
    if (process.env.TRANSPORT === "stdio") {
      lines.push(`command = ${JSON.stringify(process.env.VG_COMMAND)}`);
      lines.push(`args = ["mcp"]`, "", "[mcp_servers.vibegraph.env]", `VIBEGRAPH_LOW_MEMORY = "1"`);
      if (process.env.API_KEY) lines.push(`VIBEGRAPH_API_KEY = ${JSON.stringify(process.env.API_KEY)}`);
    } else {
      lines.push(`url = ${JSON.stringify(process.env.SERVER_URL)}`);
      if (process.env.API_KEY) lines.push(`http_headers = { "X-API-Key" = ${JSON.stringify(process.env.API_KEY)} }`);
    }
    const out = (stripped ? stripped + "\n\n" : "") + lines.join("\n") + "\n";
    fs.writeFileSync(file, out, "utf8");
  '
  log_ide "Updated Codex TOML MCP config -> ${config_file}"
}

sync_skill() {
  local label="$1"
  local skills_dir="$2"
  (( SKIP_SKILLS == 1 )) && return 0
  local dest="${skills_dir}/vibegraph-code-intelligence"

  if (( UNINSTALL == 1 )); then
    if (( DRY_RUN == 1 )); then
      log_ide "[DRY-RUN] Would remove skill from ${label} (${dest})"
    elif [[ -d "$dest" ]]; then
      rm -rf "$dest"
      log_ide "Removed skill pack from ${label} (${dest})"
    fi
    return 0
  fi

  if (( DRY_RUN == 1 )); then
    log_ide "[DRY-RUN] Would install skill pack to ${label} (${dest})"
    return 0
  fi
  mkdir -p "$dest"
  cp -R "${SKILL_SRC_DIR}/." "$dest/"
  log_ide "Installed skill pack for ${label} -> ${dest}/SKILL.md"
}

CLAUDE_DIR="${HOME_ROOT}/.claude"
CLAUDE_MCP="${HOME_ROOT}/.claude.json"
CODEX_DIR="${HOME_ROOT}/.codex"

if has_target "antigravity"; then
  upsert_json_mcp "antigravity" "Antigravity" "${HOME_ROOT}/.gemini/antigravity/mcp_config.json"
  sync_skill "Antigravity" "${HOME_ROOT}/.gemini/antigravity/skills"
fi
if has_target "claude"; then
  upsert_json_mcp "claude" "Claude Code" "$CLAUDE_MCP"
  sync_skill "Claude Code" "${CLAUDE_DIR}/skills"
fi
if has_target "cursor"; then
  upsert_json_mcp "cursor" "Cursor" "${HOME_ROOT}/.cursor/mcp.json"
  sync_skill "Cursor" "${HOME_ROOT}/.cursor/skills"
fi
if has_target "windsurf"; then
  upsert_json_mcp "windsurf" "Windsurf" "${HOME_ROOT}/.codeium/windsurf/mcp_config.json"
  sync_skill "Windsurf" "${HOME_ROOT}/.codeium/windsurf/skills"
fi
if has_target "codex"; then
  upsert_codex_toml "${CODEX_DIR}/config.toml"
  sync_skill "Codex" "${HOME_ROOT}/.agents/skills"
fi

log_ide "Completed IDE MCP setup."
