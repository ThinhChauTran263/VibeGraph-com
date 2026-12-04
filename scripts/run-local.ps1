<#
.SYNOPSIS
    Zero-Docker Local-First Launcher for VibeGraph Next-Gen (Obsidian Graph UI + REST/SSE + Streamable HTTP MCP).

.DESCRIPTION
    Starts VibeGraph locally on 127.0.0.1:8585 with ultra-low RAM (<40 MB RSS, zero Neo4j/Postgres/JVM/Docker):
    1. Locates an existing `vibegraph.exe` binary OR auto-detects a working Rust >=1.90 + C toolchain
       (including automatic fallback to `1.97.1-x86_64-pc-windows-gnu` + MinGW GCC when MSVC `link.exe` is absent).
    2. Builds `web/dist` automatically if missing (unless `-SkipWebBuild` is set).
    3. Probes `vibegraph serve --help` so CLI flags align with any workspace build, sets low-memory env defaults,
       and serves `/`, `/api/v1/*`, and `/mcp` from a single native Rust process.
    4. Optionally triggers initial repository indexing (`-RepoPath`) and streams live `WorkingSet64` RAM telemetry.

.EXAMPLE
    .\scripts\run-local.ps1
    .\scripts\run-local.ps1 -RepoPath . -Port 8585 -OpenBrowser
    .\scripts\run-local.ps1 -SmokeTest
#>
[CmdletBinding()]
param(
    [string]$BindHost = $(if ($env:VIBEGRAPH_HOST) { $env:VIBEGRAPH_HOST } else { "127.0.0.1" }),
    [ValidateRange(1, 65535)]
    [int]$Port = $(if ($env:VIBEGRAPH_PORT) { [int]$env:VIBEGRAPH_PORT } else { 8585 }),
    [string]$RepoPath = "",
    [string]$RepoId = "",
    [ValidateRange(1, 64)]
    [int]$Threads = 2,
    [switch]$FullMemory,
    [switch]$Pdg,
    [switch]$Rebuild,
    [switch]$RebuildWeb,
    [switch]$SkipWebBuild,
    [switch]$SmokeTest,
    [switch]$CheckToolchainOnly,
    [switch]$OpenBrowser,
    [string]$ApiKey = $(if ($env:VIBEGRAPH_API_KEY) { $env:VIBEGRAPH_API_KEY } else { "" })
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$VibeGraphNextRoot = (Resolve-Path (Join-Path $ScriptDir "..")).Path
$WorkspaceParent = (Resolve-Path (Join-Path $VibeGraphNextRoot "..")).Path

function Write-Step([string]$Message) {
    Write-Host "[vibegraph-local] " -ForegroundColor Cyan -NoNewline
    Write-Host $Message
}

function Write-Ok([string]$Message) {
    Write-Host "[vibegraph-local] OK: " -ForegroundColor Green -NoNewline
    Write-Host $Message
}

function Write-Warn([string]$Message) {
    Write-Host "[vibegraph-local] WARN: " -ForegroundColor Yellow -NoNewline
    Write-Host $Message
}

function Resolve-MinGwBin {
    $gccCmd = Get-Command gcc.exe -ErrorAction SilentlyContinue
    if ($gccCmd) {
        return Split-Path -Parent $gccCmd.Source
    }

    $candidates = New-Object System.Collections.Generic.List[string]
    foreach ($drive in @("D:", "C:")) {
        foreach ($pf in @("$drive\Program Files", "$drive\Program Files (x86)")) {
            $jbDir = Join-Path $pf "JetBrains"
            if (Test-Path $jbDir) {
                Get-ChildItem -Path $jbDir -Directory -Filter "CLion*" -ErrorAction SilentlyContinue |
                    Sort-Object Name -Descending |
                    ForEach-Object {
                        $candidates.Add((Join-Path $_.FullName "bin\mingw\bin"))
                    }
            }
        }
    }
    $candidates.Add("C:\msys64\mingw64\bin")
    $candidates.Add("C:\msys64\ucrt64\bin")
    $candidates.Add("C:\ProgramData\mingw64\mingw64\bin")
    if ($env:USERPROFILE) {
        $candidates.Add((Join-Path $env:USERPROFILE "scoop\apps\mingw\current\bin"))
        $candidates.Add((Join-Path $env:USERPROFILE "scoop\apps\gcc\current\bin"))
    }

    foreach ($dir in $candidates) {
        if ($dir -and (Test-Path (Join-Path $dir "gcc.exe"))) {
            return $dir
        }
    }
    return $null
}

function Test-RustVersionAtLeast190([string]$RustcExe) {
    if (-not (Test-Path $RustcExe)) { return $false }
    try {
        $verLine = & $RustcExe --version 2>$null
        if ($verLine -match 'rustc\s+(\d+)\.(\d+)\.(\d+)') {
            $major = [int]$Matches[1]
            $minor = [int]$Matches[2]
            return ($major -gt 1) -or ($major -eq 1 -and $minor -ge 90)
        }
    } catch {}
    return $false
}

function Enable-RustToolchain {
    $defaultRustc = Get-Command rustc.exe -ErrorAction SilentlyContinue
    $hasMsvcLinker = [bool](Get-Command link.exe -ErrorAction SilentlyContinue)

    if ($defaultRustc -and (Test-RustVersionAtLeast190 $defaultRustc.Source)) {
        $hostInfo = (& $defaultRustc.Source -vV 2>$null) -join "`n"
        if ($hostInfo -match 'host:\s+\S+-pc-windows-gnu') {
            $mingwBin = Resolve-MinGwBin
            if ($mingwBin -and ($env:PATH -notlike "*$mingwBin*")) {
                $env:PATH = "$mingwBin;$env:PATH"
            }
            return @{
                CargoExe = (Join-Path (Split-Path -Parent $defaultRustc.Source) "cargo.exe")
                RustcExe = $defaultRustc.Source
                Mode     = "windows-gnu (active PATH)"
                MinGwBin = $mingwBin
            }
        }
        if ($hasMsvcLinker) {
            return @{
                CargoExe = (Join-Path (Split-Path -Parent $defaultRustc.Source) "cargo.exe")
                RustcExe = $defaultRustc.Source
                Mode     = "windows-msvc"
                MinGwBin = $null
            }
        }
    }

    $rustupRoot = if ($env:RUSTUP_HOME) {
        $env:RUSTUP_HOME
    } elseif ($env:USERPROFILE) {
        Join-Path $env:USERPROFILE ".rustup"
    } else {
        ""
    }

    $toolchainsDir = if ($rustupRoot) { Join-Path $rustupRoot "toolchains" } else { "" }
    if ($toolchainsDir -and (Test-Path $toolchainsDir)) {
        # Prefer GNU toolchains >= 1.90 when MSVC link.exe is unavailable
        $gnuCandidates = @(
            Get-ChildItem -Path $toolchainsDir -Directory -Filter "*-pc-windows-gnu" -ErrorAction SilentlyContinue |
                Sort-Object Name -Descending
        )
        foreach ($tc in $gnuCandidates) {
            $rustcPath = Join-Path $tc.FullName "bin\rustc.exe"
            $cargoPath = Join-Path $tc.FullName "bin\cargo.exe"
            if ((Test-RustVersionAtLeast190 $rustcPath) -and (Test-Path $cargoPath)) {
                $mingwBin = Resolve-MinGwBin
                if (-not $mingwBin) {
                    throw "Found Rust GNU toolchain '$($tc.Name)' at '$($tc.FullName)', but MinGW 'gcc.exe' was not found on PATH, CLion, MSYS2, or Scoop."
                }
                $tcBin = Join-Path $tc.FullName "bin"
                $env:PATH = "$tcBin;$mingwBin;$env:PATH"
                return @{
                    CargoExe = $cargoPath
                    RustcExe = $rustcPath
                    Mode     = "windows-gnu ($($tc.Name))"
                    MinGwBin = $mingwBin
                }
            }
        }

        # Fallback to any >= 1.90 MSVC toolchain if link.exe exists
        if ($hasMsvcLinker) {
            $msvcCandidates = @(
                Get-ChildItem -Path $toolchainsDir -Directory -Filter "*-pc-windows-msvc" -ErrorAction SilentlyContinue |
                    Sort-Object Name -Descending
            )
            foreach ($tc in $msvcCandidates) {
                $rustcPath = Join-Path $tc.FullName "bin\rustc.exe"
                $cargoPath = Join-Path $tc.FullName "bin\cargo.exe"
                if ((Test-RustVersionAtLeast190 $rustcPath) -and (Test-Path $cargoPath)) {
                    $tcBin = Join-Path $tc.FullName "bin"
                    $env:PATH = "$tcBin;$env:PATH"
                    return @{
                        CargoExe = $cargoPath
                        RustcExe = $rustcPath
                        Mode     = "windows-msvc ($($tc.Name))"
                        MinGwBin = $null
                    }
                }
            }
        }
    }

    throw "No compatible Rust >= 1.90 toolchain with C linker found. Install 'rustup toolchain install 1.97.1-x86_64-pc-windows-gnu' + MinGW GCC (or Visual Studio C++ Build Tools)."
}

function Find-VibeGraphBinary {
    $candidates = @(
        (Join-Path $VibeGraphNextRoot "target\release\vibegraph.exe"),
        (Join-Path $VibeGraphNextRoot "target\x86_64-pc-windows-gnu\release\vibegraph.exe"),
        (Join-Path $VibeGraphNextRoot "target\x86_64-pc-windows-msvc\release\vibegraph.exe"),
        (Join-Path $VibeGraphNextRoot "target\debug\vibegraph.exe"),
        (Join-Path $VibeGraphNextRoot "target\x86_64-pc-windows-gnu\debug\vibegraph.exe"),
        (Join-Path $VibeGraphNextRoot "target\x86_64-pc-windows-msvc\debug\vibegraph.exe"),
        (Join-Path $VibeGraphNextRoot "bin\vibegraph.exe")
    )
    foreach ($bin in $candidates) {
        if (Test-Path $bin) {
            return (Resolve-Path $bin).Path
        }
    }
    $pathCmd = Get-Command vibegraph.exe -ErrorAction SilentlyContinue
    if ($pathCmd) {
        return $pathCmd.Source
    }
    return $null
}

if ($CheckToolchainOnly) {
    $tc = Enable-RustToolchain
    $rustcVer = (& $tc.RustcExe --version) -join ""
    $cargoVer = (& $tc.CargoExe --version) -join ""
    Write-Ok "Toolchain ready [$($tc.Mode)]: $rustcVer | $cargoVer"
    if ($tc.MinGwBin) {
        Write-Ok "MinGW GCC bin: $($tc.MinGwBin)"
    }
    $existingBin = Find-VibeGraphBinary
    if ($existingBin) {
        Write-Ok "Existing vibegraph binary: $existingBin"
    } else {
        Write-Step "No prebuilt vibegraph.exe found yet (will compile when Cargo.toml is present)."
    }
    exit 0
}

# 1. Ensure Web UI static bundle (`web/dist`) exists when `web/package.json` is present
$WebDir = Join-Path $VibeGraphNextRoot "web"
$WebDistIndex = Join-Path $WebDir "dist\index.html"
if (-not $SkipWebBuild -and (Test-Path (Join-Path $WebDir "package.json"))) {
    if ($RebuildWeb -or -not (Test-Path $WebDistIndex)) {
        $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
        if (-not $npmCmd) { $npmCmd = Get-Command npm -ErrorAction SilentlyContinue }
        if (-not $npmCmd) {
            Write-Warn "npm not found on PATH; skipping web UI build ('vg-server' will serve API + fallback)."
        } else {
            Write-Step "Building Obsidian-grade Web Studio ('web/dist')..."
            Push-Location $WebDir
            try {
                if (-not (Test-Path (Join-Path $WebDir "node_modules"))) {
                    if (Test-Path (Join-Path $WebDir "package-lock.json")) {
                        & $npmCmd.Source ci --no-audit --no-fund
                    } else {
                        & $npmCmd.Source install --no-audit --no-fund
                    }
                    if ($LASTEXITCODE -ne 0) { throw "npm install failed in $WebDir" }
                }
                & $npmCmd.Source run build
                if ($LASTEXITCODE -ne 0) { throw "npm run build failed in $WebDir" }
                Write-Ok "Built web UI bundle at $WebDistIndex"
            } finally {
                Pop-Location
            }
        }
    } else {
        Write-Ok "Web UI bundle ready: $WebDistIndex"
    }
}

# 2. Locate or compile `vibegraph.exe`
$VibeGraphBin = if ($Rebuild) { $null } else { Find-VibeGraphBinary }
if (-not $VibeGraphBin) {
    $CargoToml = Join-Path $VibeGraphNextRoot "Cargo.toml"
    if (-not (Test-Path $CargoToml)) {
        throw "Neither a prebuilt 'vibegraph.exe' nor '$CargoToml' was found under '$VibeGraphNextRoot'. Run from the integrated workspace or build 'vg-cli' first."
    }
    $tc = Enable-RustToolchain
    Write-Step "Compiling release 'vibegraph' binary using $($tc.Mode)..."
    Push-Location $VibeGraphNextRoot
    try {
        & $tc.CargoExe build --release --bin vibegraph
        if ($LASTEXITCODE -ne 0) {
            throw "cargo build --release --bin vibegraph exited with code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
    $VibeGraphBin = Find-VibeGraphBinary
    if (-not $VibeGraphBin) {
        throw "Build succeeded, but 'vibegraph.exe' was not found in target/release."
    }
}

# Verify target TCP port is available (auto-increment in -SmokeTest mode if occupied)
function Test-TcpPortInUse([string]$Addr, [int]$CheckPort) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect($Addr, $CheckPort, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne(150, $false) -and $client.Connected) {
            return $true
        }
    } catch {} finally {
        $client.Close()
    }
    return $false
}

if (Test-TcpPortInUse $BindHost $Port) {
    if ($SmokeTest) {
        $origPort = $Port
        while (Test-TcpPortInUse $BindHost $Port) { $Port++ }
        Write-Warn "Port $origPort is in use; SmokeTest switched to free port $Port."
    } else {
        throw "TCP ${BindHost}:${Port} is already in use by another process. Stop the existing listener or pass '-Port <free_port>'."
    }
}

$binSizeMb = [Math]::Round(((Get-Item $VibeGraphBin).Length / 1MB), 2)
Write-Ok "Using binary: $VibeGraphBin ($binSizeMb MB)"

# 3. Probe `vibegraph serve --help` (<20ms) so CLI arguments match exact `vg-cli` clap flags
$serveHelp = ""
try {
    $serveHelp = (& $VibeGraphBin serve --help 2>&1) -join "`n"
} catch {
    $serveHelp = ""
}

$serveArgs = New-Object System.Collections.Generic.List[string]
$serveArgs.Add("serve")

if ($serveHelp -match '--host\b') {
    $serveArgs.Add("--host")
    $serveArgs.Add($BindHost)
}
if ($serveHelp -match '--port\b') {
    $serveArgs.Add("--port")
    $serveArgs.Add([string]$Port)
}
if (-not $FullMemory -and ($serveHelp -match '--low-memory\b')) {
    $serveArgs.Add("--low-memory")
}
if ($Pdg -and ($serveHelp -match '--pdg\b')) {
    $serveArgs.Add("--pdg")
}
if ($serveHelp -match '--threads\b') {
    $serveArgs.Add("--threads")
    $serveArgs.Add([string]$Threads)
}
if ((Test-Path (Join-Path $WebDir "dist")) -and ($serveHelp -match '--web-dir\b')) {
    $serveArgs.Add("--web-dir")
    $serveArgs.Add((Join-Path $WebDir "dist"))
} elseif ((Test-Path (Join-Path $WebDir "dist")) -and ($serveHelp -match '--static-dir\b')) {
    $serveArgs.Add("--static-dir")
    $serveArgs.Add((Join-Path $WebDir "dist"))
}

$ResolvedRepoPath = ""
if ($RepoPath) {
    $ResolvedRepoPath = (Resolve-Path $RepoPath).Path
    if ($serveHelp -match '--repo\b') {
        $serveArgs.Add("--repo")
        $serveArgs.Add($ResolvedRepoPath)
    } elseif ($serveHelp -match '--path\b') {
        $serveArgs.Add("--path")
        $serveArgs.Add($ResolvedRepoPath)
    }
}

# Set canonical environment variables honored by `vg-server` / `vg-cli`
$env:VIBEGRAPH_HOST = $BindHost
$env:VIBEGRAPH_PORT = [string]$Port
$env:VIBEGRAPH_LOW_MEMORY = if ($FullMemory) { "0" } else { "1" }
$env:VIBEGRAPH_THREADS = [string]$Threads
$env:RAYON_NUM_THREADS = [string]$Threads
$env:VIBEGRAPH_STORAGE_DIR = Join-Path $VibeGraphNextRoot ".vibegraph"
if ($Pdg) { $env:VIBEGRAPH_PDG = "1" }
if (Test-Path (Join-Path $WebDir "dist")) {
    $env:VIBEGRAPH_WEB_DIST = (Resolve-Path (Join-Path $WebDir "dist")).Path
}
if ($ApiKey) {
    $env:VIBEGRAPH_API_KEY = $ApiKey
}

$BaseUrl = "http://${BindHost}:${Port}"
$HealthUrl = "$BaseUrl/api/v1/health"
$McpUrl = "$BaseUrl/mcp"

Write-Step "Starting local VibeGraph server: $VibeGraphBin $($serveArgs -join ' ')"
$proc = Start-Process -FilePath $VibeGraphBin `
    -ArgumentList $serveArgs `
    -WorkingDirectory $VibeGraphNextRoot `
    -PassThru `
    -NoNewWindow

try {
    # 4. Poll `/api/v1/health` for readiness
    $ready = $false
    $healthData = $null
    $headers = @{}
    if ($ApiKey) {
        $headers["X-API-Key"] = $ApiKey
        $headers["Authorization"] = "Bearer $ApiKey"
    }

    $deadline = (Get-Date).AddSeconds(20)
    while ((Get-Date) -lt $deadline) {
        if ($proc.HasExited) {
            throw "vibegraph server exited prematurely with code $($proc.ExitCode)"
        }
        try {
            $healthData = Invoke-RestMethod -Uri $HealthUrl -Method Get -Headers $headers -TimeoutSec 2
            if ($null -ne $healthData) {
                $ready = $true
                break
            }
        } catch {
            Start-Sleep -Milliseconds 200
        }
    }

    if (-not $ready) {
        throw "Timed out waiting for $HealthUrl after 20s."
    }

    # Optional initial analyze via REST if `-RepoPath` was supplied and not auto-indexed at boot
    if ($ResolvedRepoPath) {
        Write-Step "Indexing repository '$ResolvedRepoPath' via POST $BaseUrl/api/v1/analyze ..."
        $analyzeBody = @{
            path        = $ResolvedRepoPath
            incremental = $true
        }
        if ($Pdg) { $analyzeBody["pdg"] = $true }
        if ($RepoId) { $analyzeBody["repo_id"] = $RepoId }
        $analyzeRes = Invoke-RestMethod `
            -Uri "$BaseUrl/api/v1/analyze" `
            -Method Post `
            -Headers $headers `
            -ContentType "application/json" `
            -Body ($analyzeBody | ConvertTo-Json -Depth 4) `
            -TimeoutSec 120
        Write-Ok ("Indexed repo '{0}': {1} files, {2} nodes, {3} edges, {4} clusters, {5} flows in {6} ms" -f `
            $analyzeRes.repo_id, $analyzeRes.files_indexed, $analyzeRes.nodes, $analyzeRes.edges, `
            $analyzeRes.clusters, $analyzeRes.processes, $analyzeRes.duration_ms)
    }

    $proc.Refresh()
    $wsMb = [Math]::Round($proc.WorkingSet64 / 1MB, 2)
    $peakWsMb = [Math]::Round($proc.PeakWorkingSet64 / 1MB, 2)
    $privMb = [Math]::Round($proc.PrivateMemorySize64 / 1MB, 2)

    Write-Host ""
    Write-Host "==================================================================" -ForegroundColor DarkCyan
    Write-Host "  VibeGraph Next-Gen — Local Zero-Docker Studio Ready" -ForegroundColor Green
    Write-Host "==================================================================" -ForegroundColor DarkCyan
    Write-Host ("  Web Studio (Obsidian Graph) : {0}" -f $BaseUrl)
    Write-Host ("  REST + SSE API              : {0}/api/v1  (SSE: /api/v1/events/stream)" -f $BaseUrl)
    Write-Host ("  Streamable HTTP MCP         : {0}" -f $McpUrl)
    Write-Host ("  Process PID                 : {0}" -f $proc.Id)
    Write-Host ("  Live RAM (WorkingSet64)     : {0} MB  (Peak: {1} MB | Private: {2} MB)" -f $wsMb, $peakWsMb, $privMb)
    Write-Host ("  Low-Memory Streaming Mode   : {0} (Threads: {1})" -f (-not $FullMemory), $Threads)
    Write-Host "==================================================================" -ForegroundColor DarkCyan
    Write-Host ""

    if ($OpenBrowser -and -not $SmokeTest) {
        Start-Process $BaseUrl | Out-Null
    }

    if ($SmokeTest) {
        Write-Ok "SmokeTest passed ($HealthUrl status=$($healthData.status), WorkingSet64=${wsMb} MB). Stopping server..."
        return
    }

    Write-Step "Press Ctrl+C to stop VibeGraph. Sampling process RAM every 15s..."
    while (-not $proc.HasExited) {
        Start-Sleep -Seconds 15
        if ($proc.HasExited) { break }
        $proc.Refresh()
        $liveWs = [Math]::Round($proc.WorkingSet64 / 1MB, 2)
        $livePeak = [Math]::Round($proc.PeakWorkingSet64 / 1MB, 2)
        $stamp = (Get-Date).ToString("HH:mm:ss")
        Write-Host "[$stamp] [ram] PID=$($proc.Id) WorkingSet=${liveWs} MB | Peak=${livePeak} MB" -ForegroundColor DarkGray
    }
} finally {
    if ($proc -and -not $proc.HasExited) {
        Write-Step "Stopping VibeGraph server (PID $($proc.Id))..."
        try {
            Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
            $proc.WaitForExit(5000) | Out-Null
        } catch {}
    }
}
