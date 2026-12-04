<#
.SYNOPSIS
    Zero-Docker Lightweight Local n8n Starter pre-wired with `n8n-nodes-vibegraph` + MCP Client Tool support.

.DESCRIPTION
    Runs `npx n8n` locally in SQLite mode (~180 MB RAM, zero Postgres/Qdrant/Docker required):
    1. Builds `integrations/n8n/n8n-nodes-vibegraph` (`dist/`) if not yet compiled.
    2. Stages/links `n8n-nodes-vibegraph` into `<n8n-custom>/node_modules/n8n-nodes-vibegraph` and sets
       `N8N_CUSTOM_EXTENSIONS` + `N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE=true` so both `VibeGraph`
       (usable as an AI Agent tool!) and `VibeGraphTrigger` load automatically.
    3. Wires `VIBEGRAPH_URL=http://127.0.0.1:8585` and `VIBEGRAPH_MCP_URL=http://127.0.0.1:8585/mcp`,
       checks if `vg-server` is online (or starts it automatically with `-WithVibeGraphServer`),
       and optionally imports the 4 turnkey VibeGraph workflows (`-ImportWorkflows`).

.EXAMPLE
    .\scripts\run-n8n-local.ps1
    .\scripts\run-n8n-local.ps1 -WithVibeGraphServer -ImportWorkflows
    .\scripts\run-n8n-local.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [string]$VibeGraphUrl = $(if ($env:VIBEGRAPH_URL) { $env:VIBEGRAPH_URL } else { "http://127.0.0.1:8585" }),
    [ValidateRange(1, 65535)]
    [int]$N8nPort = $(if ($env:N8N_PORT) { [int]$env:N8N_PORT } else { 5678 }),
    [string]$N8nHost = "127.0.0.1",
    [switch]$UseGlobalN8nHome,
    [switch]$WithVibeGraphServer,
    [switch]$ImportWorkflows,
    [switch]$RebuildNodes,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$VibeGraphNextRoot = (Resolve-Path (Join-Path $ScriptDir "..")).Path
$N8nIntegrationDir = Join-Path $VibeGraphNextRoot "integrations\n8n"
$NodePkgDir = Join-Path $N8nIntegrationDir "n8n-nodes-vibegraph"
$WorkflowsDir = Join-Path $N8nIntegrationDir "workflows"

function Write-Step([string]$Message) {
    Write-Host "[vibegraph-n8n] " -ForegroundColor Magenta -NoNewline
    Write-Host $Message
}

function Write-Ok([string]$Message) {
    Write-Host "[vibegraph-n8n] OK: " -ForegroundColor Green -NoNewline
    Write-Host $Message
}

function Write-Warn([string]$Message) {
    Write-Host "[vibegraph-n8n] WARN: " -ForegroundColor Yellow -NoNewline
    Write-Host $Message
}

# 1. Verify Node.js >= 20 & npx
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) { $nodeCmd = Get-Command node -ErrorAction SilentlyContinue }
$npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCmd) { $npmCmd = Get-Command npm -ErrorAction SilentlyContinue }
$npxCmd = Get-Command npx.cmd -ErrorAction SilentlyContinue
if (-not $npxCmd) { $npxCmd = Get-Command npx -ErrorAction SilentlyContinue }

if (-not $nodeCmd -or -not $npmCmd -or -not $npxCmd) {
    throw "Node.js (>=20) and npm/npx are required for zero-Docker n8n mode. Install Node LTS from https://nodejs.org"
}

$nodeVerRaw = (& $nodeCmd.Source -v).Trim()
if ($nodeVerRaw -match '^v(\d+)\.') {
    if ([int]$Matches[1] -lt 20) {
        throw "Node.js >= 20.0.0 is required by n8n 2.x (detected $nodeVerRaw)."
    }
}
Write-Ok "Node runtime verified: $nodeVerRaw"

# 2. Build `n8n-nodes-vibegraph` if present and `dist/` is missing or `-RebuildNodes` is set
$DistNodeJs = Join-Path $NodePkgDir "dist\nodes\VibeGraph\VibeGraph.node.js"
if (Test-Path (Join-Path $NodePkgDir "package.json")) {
    if ($RebuildNodes -or -not (Test-Path $DistNodeJs)) {
        Write-Step "Building custom community node package 'n8n-nodes-vibegraph'..."
        Push-Location $NodePkgDir
        try {
            if (-not (Test-Path (Join-Path $NodePkgDir "node_modules"))) {
                if (Test-Path (Join-Path $NodePkgDir "package-lock.json")) {
                    & $npmCmd.Source ci --no-audit --no-fund
                } else {
                    & $npmCmd.Source install --no-audit --no-fund
                }
                if ($LASTEXITCODE -ne 0) { throw "npm install failed in $NodePkgDir" }
            }
            & $npmCmd.Source run build
            if ($LASTEXITCODE -ne 0) { throw "npm run build failed in $NodePkgDir" }
        } finally {
            Pop-Location
        }
    }
    Write-Ok "Custom node package ready: $NodePkgDir"
} else {
    Write-Warn "Package '$NodePkgDir\package.json' not yet present in this workspace; staging directory prepared for integration."
}

# 3. Stage `<CustomRoot>/node_modules/n8n-nodes-vibegraph` junction so n8n's custom extension loader discovers it cleanly
$LocalStateRoot = Join-Path $VibeGraphNextRoot ".vibegraph"
$CustomExtRoot = Join-Path $LocalStateRoot "n8n-custom"
$CustomNodeModules = Join-Path $CustomExtRoot "node_modules"
$LinkedPkgPath = Join-Path $CustomNodeModules "n8n-nodes-vibegraph"

New-Item -ItemType Directory -Force -Path $CustomNodeModules | Out-Null
if ((Test-Path $NodePkgDir) -and -not (Test-Path $LinkedPkgPath)) {
    try {
        New-Item -ItemType Junction -Path $LinkedPkgPath -Target $NodePkgDir | Out-Null
    } catch {
        Copy-Item -Path $NodePkgDir -Destination $LinkedPkgPath -Recurse -Force
    }
}

$N8nUserFolder = if ($UseGlobalN8nHome) {
    $env:USERPROFILE
} else {
    $p = Join-Path $LocalStateRoot "n8n-home"
    New-Item -ItemType Directory -Force -Path $p | Out-Null
    $p
}

$NormalizedVgUrl = $VibeGraphUrl.TrimEnd("/")
$CustomExtensionsValue = if (Test-Path $NodePkgDir) {
    "$CustomExtRoot;$NodePkgDir"
} else {
    $CustomExtRoot
}

# Configure zero-Docker SQLite + VibeGraph environment variables
$env:DB_TYPE = "sqlite"
$env:N8N_USER_FOLDER = $N8nUserFolder
$env:N8N_HOST = $N8nHost
$env:N8N_PORT = [string]$N8nPort
$env:N8N_PROTOCOL = "http"
$env:WEBHOOK_URL = "http://${N8nHost}:${N8nPort}/"
$env:N8N_CUSTOM_EXTENSIONS = $CustomExtensionsValue
$env:N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE = "true"
$env:N8N_DIAGNOSTICS_ENABLED = "false"
$env:N8N_PERSONALIZATION_ENABLED = "false"
$env:N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS = "false"
$env:VIBEGRAPH_URL = $NormalizedVgUrl
$env:VIBEGRAPH_API_URL = "$NormalizedVgUrl/api/v1"
$env:VIBEGRAPH_MCP_URL = "$NormalizedVgUrl/mcp"

# 4. Probe VibeGraph backend health (or launch background `run-local.ps1` when requested)
$vgServerProc = $null
$vgReachable = $false
try {
    $health = Invoke-RestMethod -Uri "$NormalizedVgUrl/api/v1/health" -Method Get -TimeoutSec 2
    if ($null -ne $health) { $vgReachable = $true }
} catch {
    $vgReachable = $false
}

if ($vgReachable) {
    Write-Ok "Connected to live VibeGraph server at $NormalizedVgUrl"
} elseif ($WithVibeGraphServer -and -not $DryRun) {
    $runLocalScript = Join-Path $ScriptDir "run-local.ps1"
    Write-Step "Starting background VibeGraph server via $runLocalScript ..."
    $pwshExe = (Get-Process -Id $PID).Path
    $vgServerProc = Start-Process -FilePath $pwshExe `
        -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $runLocalScript) `
        -PassThru `
        -NoNewWindow
    $deadline = (Get-Date).AddSeconds(25)
    while ((Get-Date) -lt $deadline) {
        try {
            $health = Invoke-RestMethod -Uri "$NormalizedVgUrl/api/v1/health" -Method Get -TimeoutSec 2
            if ($null -ne $health) { $vgReachable = $true; break }
        } catch {
            Start-Sleep -Milliseconds 300
        }
    }
    if ($vgReachable) {
        Write-Ok "Background VibeGraph server online at $NormalizedVgUrl (PID $($vgServerProc.Id))"
    } else {
        Write-Warn "VibeGraph server did not respond yet at $NormalizedVgUrl; n8n will still launch."
    }
} else {
    Write-Warn "VibeGraph server not currently listening at $NormalizedVgUrl. Start it in another terminal with: .\scripts\run-local.ps1"
}

$workflowFiles = @()
if (Test-Path $WorkflowsDir) {
    $workflowFiles = @(Get-ChildItem -Path $WorkflowsDir -Filter "*.json" -File | Sort-Object Name)
}

Write-Host ""
Write-Host "==================================================================" -ForegroundColor DarkMagenta
Write-Host "  VibeGraph x n8n — Zero-Docker SQLite Automation Stack" -ForegroundColor Green
Write-Host "==================================================================" -ForegroundColor DarkMagenta
Write-Host ("  n8n Editor URL              : http://{0}:{1}" -f $N8nHost, $N8nPort)
Write-Host ("  Database Mode               : SQLite ({0}\.n8n\database.sqlite)" -f $N8nUserFolder)
Write-Host ("  N8N_CUSTOM_EXTENSIONS       : {0}" -f $env:N8N_CUSTOM_EXTENSIONS)
Write-Host ("  Allow AI Agent Tool Usage   : {0}" -f $env:N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE)
Write-Host ("  VIBEGRAPH_URL               : {0}" -f $env:VIBEGRAPH_URL)
Write-Host ("  VIBEGRAPH_MCP_URL           : {0}" -f $env:VIBEGRAPH_MCP_URL)
Write-Host ("  Bundled Workflows Found     : {0}" -f $workflowFiles.Count)
Write-Host "==================================================================" -ForegroundColor DarkMagenta
Write-Host ""

if ($DryRun) {
    Write-Ok "DryRun complete — environment, custom extension junction, and Node runtime validated."
    exit 0
}

try {
    if ($ImportWorkflows -and $workflowFiles.Count -gt 0) {
        foreach ($wf in $workflowFiles) {
            Write-Step "Importing workflow: $($wf.Name)..."
            & $npxCmd.Source --yes n8n import:workflow "--input=$($wf.FullName)"
        }
        Write-Ok "Imported $($workflowFiles.Count) VibeGraph workflows into SQLite."
    }

    Write-Step "Launching 'npx n8n start' (SQLite mode)..."
    & $npxCmd.Source --yes n8n start
} finally {
    if ($vgServerProc -and -not $vgServerProc.HasExited) {
        Write-Step "Stopping companion VibeGraph server (PID $($vgServerProc.Id))..."
        Stop-Process -Id $vgServerProc.Id -Force -ErrorAction SilentlyContinue
    }
}
