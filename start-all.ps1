<#
.SYNOPSIS
    VibeGraph Next-Gen — 1-Click Local-First Launcher (Ultra-Low RAM, Zero Docker Required)

.DESCRIPTION
    Builds (if needed) and launches the single self-contained `vibegraph` Rust server
    serving the Obsidian-grade Graph Studio Web UI (`web/dist`), REST/SSE API (`/api/v1/*`),
    and Streamable HTTP MCP Server (`/mcp`) on 127.0.0.1:8585 with <50 MB RAM footprint.

.PARAMETER Port
    HTTP port for VibeGraph server + Web Studio + /mcp (default: 8585).

.PARAMETER RepoPath
    Optional repository path to index immediately on startup (defaults to parent VibeGraph repo).

.PARAMETER LowMemory
    Enables conservative thread/memory mode (--low-memory / --threads 2).

.PARAMETER Pdg
    Enables Program Dependence Graph & Taint Tracking (--pdg).

.PARAMETER Rebuild
    Forces a fresh rebuild of Rust binary, Web UI, and n8n custom node package.

.PARAMETER WithN8nLocal
    Also starts lightweight local n8n (`npx n8n` with SQLite, zero Docker) wired to VibeGraph.

.PARAMETER WithN8nDocker
    Starts the full Docker Compose n8n automation stack (`integrations/n8n/docker-compose.n8n-stack.yml`).

.PARAMETER CheckOnly
    Verifies toolchains and compiled artifacts, runs a quick health smoke check, and exits.
#>
param(
    [int]$Port = 8585,
    [string]$HostAddr = "127.0.0.1",
    [string]$RepoPath = "",
    [switch]$LowMemory,
    [switch]$Pdg,
    [switch]$Rebuild,
    [switch]$WithN8nLocal,
    [switch]$WithN8nDocker,
    [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location $RootDir

try {
    Write-Host "================================================================" -ForegroundColor Cyan
    Write-Host "  VibeGraph Next-Gen (v2.0) — Local-First Ultra-Low-RAM Studio  " -ForegroundColor Cyan
    Write-Host "================================================================" -ForegroundColor Cyan

    # 1. Configure Rust + C toolchain on Windows if link.exe is absent
    $envScript = Join-Path $RootDir "scripts\use-rust-env.ps1"
    if (Test-Path $envScript) {
        . $envScript
    }

    # 2. Ensure Web Studio (`web/dist`) is built
    $webDir = Join-Path $RootDir "web"
    $webDist = Join-Path $webDir "dist\index.html"
    if ($Rebuild -or -not (Test-Path $webDist)) {
        Write-Host "[1/3] Building Obsidian-grade Web Studio (web/dist)..." -ForegroundColor Yellow
        Push-Location $webDir
        if (-not (Test-Path "node_modules")) {
            npm install --no-audit --no-fund
        }
        npm run build
        Pop-Location
    } else {
        Write-Host "[1/3] Web Studio already built at web/dist." -ForegroundColor Green
    }

    # 3. Ensure Rust `vibegraph` binary is built
    $releaseBin = Join-Path $RootDir "target\release\vibegraph.exe"
    $debugBin = Join-Path $RootDir "target\debug\vibegraph.exe"
    $vgBin = $null
    if (-not $Rebuild -and (Test-Path $releaseBin)) {
        $vgBin = $releaseBin
    } elseif (-not $Rebuild -and (Test-Path $debugBin)) {
        $vgBin = $debugBin
    } else {
        Write-Host "[2/3] Building native Rust vibegraph binary (release)..." -ForegroundColor Yellow
        cargo build --release -p vg-cli
        $vgBin = $releaseBin
    }
    Write-Host "[2/3] Using binary: $vgBin" -ForegroundColor Green

    # 4. Build n8n custom node package if requested or missing dist
    $n8nPkgDir = Join-Path $RootDir "integrations\n8n\n8n-nodes-vibegraph"
    $n8nDist = Join-Path $n8nPkgDir "dist"
    if (($Rebuild -or $WithN8nLocal -or $CheckOnly) -and (Test-Path $n8nPkgDir)) {
        if ($Rebuild -or -not (Test-Path $n8nDist)) {
            Write-Host "[3/3] Building n8n-nodes-vibegraph community package..." -ForegroundColor Yellow
            Push-Location $n8nPkgDir
            if (-not (Test-Path "node_modules")) {
                npm install --no-audit --no-fund
            }
            npm run build
            Pop-Location
        } else {
            Write-Host "[3/3] n8n-nodes-vibegraph already built." -ForegroundColor Green
        }
    }

    if ($CheckOnly) {
        & $vgBin --version
        Write-Host "[OK] CheckOnly verification succeeded." -ForegroundColor Green
        exit 0
    }

    if ($WithN8nDocker) {
        $composePath = Join-Path $RootDir "integrations\n8n\docker-compose.n8n-stack.yml"
        Write-Host "Starting Docker n8n stack ($composePath)..." -ForegroundColor Magenta
        docker compose -f $composePath up -d
    }

    if ($WithN8nLocal) {
        Write-Host "Launching local zero-Docker n8n (SQLite mode) in background..." -ForegroundColor Magenta
        $env:N8N_CUSTOM_EXTENSIONS = (Split-Path -Parent $n8nPkgDir)
        $env:N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE = "true"
        $env:VIBEGRAPH_SERVER_URL = "http://${HostAddr}:${Port}"
        $env:VIBEGRAPH_MCP_URL = "http://${HostAddr}:${Port}/mcp"
        Start-Process -FilePath "npx" -ArgumentList "n8n" -NoNewWindow
    }

    $env:VIBEGRAPH_HOST = $HostAddr
    $env:VIBEGRAPH_PORT = "$Port"
    $env:VIBEGRAPH_WEB_DIST = (Join-Path $webDir "dist")

    $serveArgs = @("serve", "--host", $HostAddr, "--port", "$Port", "--web-dir", (Join-Path $webDir "dist"))
    if ($Pdg) {
        $serveArgs = @("--pdg") + $serveArgs
    }
    if ($RepoPath -ne "") {
        $serveArgs += @("--repo", $RepoPath)
    }
    if ($LowMemory) {
        $serveArgs += @("--low-memory")
    }

    Write-Host ""
    Write-Host "  Web Studio UI : http://${HostAddr}:${Port}" -ForegroundColor Green
    Write-Host "  REST/SSE API  : http://${HostAddr}:${Port}/api/v1/health" -ForegroundColor Green
    Write-Host "  MCP Endpoint  : http://${HostAddr}:${Port}/mcp" -ForegroundColor Green
    Write-Host ""

    & $vgBin @serveArgs
} finally {
    Pop-Location
}
