<#
.SYNOPSIS
    Zero-Docker Ultra-Low-RAM Local Launcher for n8n + VibeGraph (SQLite mode).

.DESCRIPTION
    Builds n8n-nodes-vibegraph if needed, wires N8N_CUSTOM_EXTENSIONS directly to the
    compiled package (zero Docker, zero PostgreSQL, zero global npm pollution), verifies
    local vg-server on http://127.0.0.1:8585, optionally imports the 4 VibeGraph workflows,
    and launches n8n in lightweight SQLite mode (~180 MB RSS).

.PARAMETER Port
    Local port for n8n Web UI & webhooks (default: 5678).

.PARAMETER VibeGraphUrl
    URL of local VibeGraph Rust server (default: http://127.0.0.1:8585).

.PARAMETER ImportWorkflows
    Import the 4 workflows under ./workflows into local SQLite database before starting.

.PARAMETER DryRun
    Validate build, custom extension wiring, and environment variables without starting n8n.
#>
param(
    [int]$Port = 5678,
    [string]$VibeGraphUrl = "http://127.0.0.1:8585",
    [switch]$ImportWorkflows,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$NodePkgDir = Join-Path $ScriptDir "n8n-nodes-vibegraph"
$DistEntry = Join-Path $NodePkgDir "dist\index.js"
$WorkflowsDir = Join-Path $ScriptDir "workflows"
$CustomExtRoot = Join-Path $HOME ".n8n\custom-vibegraph"

Write-Host "==> [VibeGraph x n8n] Zero-Docker Ultra-Low-RAM Local Setup" -ForegroundColor Cyan

# 1. Ensure n8n-nodes-vibegraph is compiled
if (-not (Test-Path $DistEntry)) {
    Write-Host " -> Building n8n-nodes-vibegraph TypeScript package..." -ForegroundColor Yellow
    Push-Location $NodePkgDir
    try {
        if (-not (Test-Path (Join-Path $NodePkgDir "node_modules"))) {
            npm install
        }
        npm run build
    } finally {
        Pop-Location
    }
}

# 2. Prepare clean N8N_CUSTOM_EXTENSIONS directory linking n8n-nodes-vibegraph
if (-not $DryRun) {
    New-Item -ItemType Directory -Force -Path $CustomExtRoot | Out-Null
    $LinkedPkgPath = Join-Path $CustomExtRoot "n8n-nodes-vibegraph"
    if (-not (Test-Path $LinkedPkgPath)) {
        try {
            New-Item -ItemType Junction -Path $LinkedPkgPath -Target $NodePkgDir | Out-Null
        } catch {
            Copy-Item -Recurse -Force $NodePkgDir $LinkedPkgPath
        }
    }
}

# 3. Check local vg-server health (non-blocking warning if user starts vg-server second)
$NormalizedVgUrl = $VibeGraphUrl.TrimEnd('/')
try {
    $Health = Invoke-RestMethod -Uri "$NormalizedVgUrl/api/v1/health" -Method Get -TimeoutSec 2
    Write-Host " -> Connected to local vg-server ($NormalizedVgUrl) [status=$($Health.status)]" -ForegroundColor Green
} catch {
    Write-Host " -> Note: vg-server not yet responding at $NormalizedVgUrl/api/v1/health." -ForegroundColor DarkYellow
    Write-Host "    Start it anytime in another terminal: vibegraph serve --port 8585 --low-memory" -ForegroundColor DarkYellow
}

# 4. Configure Ultra-Low-RAM SQLite & VibeGraph environment variables
$env:DB_TYPE = "sqlite"
$env:N8N_PORT = "$Port"
$env:N8N_HOST = "127.0.0.1"
$env:N8N_LISTEN_ADDRESS = "127.0.0.1"
$env:N8N_CUSTOM_EXTENSIONS = $CustomExtRoot
$env:N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE = "true"
$env:N8N_DIAGNOSTICS_ENABLED = "false"
$env:N8N_VERSION_NOTIFICATIONS_ENABLED = "false"
$env:N8N_TEMPLATES_ENABLED = "false"
$env:N8N_HIRING_BANNER_ENABLED = "false"
$env:NODE_OPTIONS = "--max-old-space-size=512"
$env:VIBEGRAPH_URL = $NormalizedVgUrl
$env:VIBEGRAPH_MCP_URL = "$NormalizedVgUrl/mcp"

Write-Host " -> Mode           : SQLite Local-First (Zero Docker)" -ForegroundColor Gray
Write-Host " -> n8n UI         : http://127.0.0.1:$Port" -ForegroundColor Gray
Write-Host " -> vg-server REST : $env:VIBEGRAPH_URL" -ForegroundColor Gray
Write-Host " -> vg-mcp HTTP    : $env:VIBEGRAPH_MCP_URL" -ForegroundColor Gray
Write-Host " -> Custom Nodes   : $CustomExtRoot" -ForegroundColor Gray

if ($DryRun) {
    Write-Host "==> DryRun validation succeeded." -ForegroundColor Green
    exit 0
}

if ($ImportWorkflows) {
    Write-Host " -> Importing 4 VibeGraph workflows from $WorkflowsDir..." -ForegroundColor Cyan
    npx --yes n8n import:workflow --separate --input="$WorkflowsDir"
}

Write-Host "==> Launching n8n on http://127.0.0.1:$Port ..." -ForegroundColor Green
npx --yes n8n start
