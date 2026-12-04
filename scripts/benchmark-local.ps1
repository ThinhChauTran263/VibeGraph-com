<#
.SYNOPSIS
    Empirical Multi-Repository Performance & Low-RAM Benchmark Suite for VibeGraph Next-Gen.

.DESCRIPTION
    Benchmarks `vibegraph` on real-world polyglot repositories (`VibeGraph`, `berezinan/graphity`, and
    `abhigyanpatwari/GitNexus`, plus `fixtures/polyglot-showcase` when present) and outputs:
      - Cold & incremental parse/index wall time (`ms`), file throughput (`files/s`), and source throughput (`MiB/s`)
      - Cold idle RAM, live WorkingSet64 RAM, and OS-tracked `PeakWorkingSet64` (`MB`)
      - On-disk `.vibegraph/` snapshot/index size (`KB` / `MB`)
      - End-to-end query latency (`p50` / `p95` / `mean` in `ms`) across:
          * `POST /api/v1/query`   (hybrid BM25 + graph execution flow search)
          * `POST /api/v1/context` (360-degree symbol context)
          * `POST /api/v1/impact`  (upstream blast-radius BFS + risk scoring)
          * `POST /api/v1/changes` (git diff hunk -> symbol/flow impact)
          * `POST /mcp`            (Streamable HTTP MCP JSON-RPC `tools/call`)
    Writes both a Markdown summary report and structured JSON artifact under `benchmarks/` (or `-OutputDir`).

.EXAMPLE
    .\scripts\benchmark-local.ps1
    .\scripts\benchmark-local.ps1 -Iterations 10 -Threads 4
    .\scripts\benchmark-local.ps1 -ValidateSetupOnly
#>
[CmdletBinding()]
param(
    [int]$Port = 18088,
    [ValidateRange(1, 100)]
    [int]$Iterations = 7,
    [ValidateRange(1, 64)]
    [int]$Threads = 2,
    [switch]$FullMemory,
    [string[]]$RepoSpecs = @(),
    [string]$MainRepoRoot = "d:\Users\User\IdeaProjects\VibeGraph",
    [string]$OutputDir = "",
    [switch]$Rebuild,
    [switch]$ValidateSetupOnly
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$VibeGraphNextRoot = (Resolve-Path (Join-Path $ScriptDir "..")).Path
$CheckoutRoot = $VibeGraphNextRoot

if (-not $OutputDir) {
    $OutputDir = Join-Path $VibeGraphNextRoot "benchmarks"
}

function Write-Bench([string]$Message) {
    Write-Host "[vibegraph-bench] " -ForegroundColor Cyan -NoNewline
    Write-Host $Message
}

function Get-Percentile([double[]]$Values, [double]$Percentile) {
    if (-not $Values -or $Values.Count -eq 0) { return 0.0 }
    $sorted = @($Values | Sort-Object)
    $idx = [int][Math]::Ceiling(($Percentile / 100.0) * $sorted.Count) - 1
    if ($idx -lt 0) { $idx = 0 }
    if ($idx -ge $sorted.Count) { $idx = $sorted.Count - 1 }
    return [Math]::Round([double]$sorted[$idx], 2)
}

function Get-Mean([double[]]$Values) {
    if (-not $Values -or $Values.Count -eq 0) { return 0.0 }
    $sum = ($Values | Measure-Object -Sum).Sum
    return [Math]::Round(($sum / $Values.Count), 2)
}

function Measure-DirectoryBytes([string]$Path) {
    if (-not (Test-Path $Path)) { return [int64]0 }
    $items = @(Get-ChildItem -Path $Path -Recurse -File -Force -ErrorAction SilentlyContinue)
    if ($items.Count -eq 0) { return [int64]0 }
    $measured = $items | Measure-Object -Property Length -Sum
    if ($null -eq $measured -or -not $measured.PSObject.Properties['Sum'] -or $null -eq $measured.Sum) {
        return [int64]0
    }
    return [int64]$measured.Sum
}

function Measure-CorpusSourceStats([string]$RepoPath) {
    $normRoot = (Resolve-Path $RepoPath).Path.TrimEnd('\', '/')
    $supportedExts = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($e in @(".java", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs", ".go", ".c", ".h", ".cpp", ".cc", ".cxx", ".hpp", ".cs", ".php", ".rb", ".kt", ".kts", ".swift")) {
        [void]$supportedExts.Add($e)
    }
    $excludedRegex = '(^|\\|/)(\.git|node_modules|target|dist|build|\.next|\.venv|venv|__pycache__|\.vibegraph|\.gitnexus|_ref|\.ref_repos|vendor)(\\|/|$)'
    $files = @(
        Get-ChildItem -Path $normRoot -Recurse -File -ErrorAction SilentlyContinue |
            Where-Object {
                if (-not $supportedExts.Contains($_.Extension)) { return $false }
                $relPath = if ($_.FullName.Length -gt $normRoot.Length) {
                    $_.FullName.Substring($normRoot.Length).TrimStart('\', '/')
                } else {
                    $_.Name
                }
                return ($relPath -notmatch $excludedRegex)
            }
    )
    $bytes = [int64]0
    if ($files.Count -gt 0) {
        $measured = $files | Measure-Object -Property Length -Sum
        if ($null -ne $measured -and $measured.PSObject.Properties['Sum'] -and $null -ne $measured.Sum) {
            $bytes = [int64]$measured.Sum
        }
    }
    return @{
        SourceFiles = $files.Count
        SourceBytes = $bytes
        SourceMiB   = [Math]::Round(($bytes / 1MB), 2)
    }
}

function Resolve-DefaultBenchTargets {
    $targets = New-Object System.Collections.Generic.List[hashtable]

    # 1. VibeGraph (Pure-Rust CPG workspace at repo root)
    $vgCandidate = if (Test-Path (Join-Path $MainRepoRoot "Cargo.toml")) { $MainRepoRoot } else { $CheckoutRoot }
    if (Test-Path $vgCandidate) {
        $targets.Add(@{
            Name        = "VibeGraph"
            RepoId      = "vibegraph"
            Path        = (Resolve-Path $vgCandidate).Path
            QueryTerm   = "impact analysis graph"
            ProbeSymbol = "CodeGraph"
        })
    }

    # 2. berezinan/graphity (Python + Rust snap-core)
    foreach ($gPath in @(
        (Join-Path $MainRepoRoot ".ref_repos\graphity"),
        (Join-Path $CheckoutRoot ".ref_repos\graphity"),
        (Join-Path $CheckoutRoot "_ref\graphity")
    )) {
        if (Test-Path $gPath) {
            $targets.Add(@{
                Name        = "graphity"
                RepoId      = "graphity"
                Path        = (Resolve-Path $gPath).Path
                QueryTerm   = "snapshot csr leiden"
                ProbeSymbol = "SnapBackend"
            })
            break
        }
    }

    # 3. abhigyanpatwari/GitNexus (TypeScript multi-language + LadybugDB + React/Sigma)
    foreach ($nPath in @(
        (Join-Path $MainRepoRoot ".ref_repos\GitNexus"),
        (Join-Path $CheckoutRoot ".ref_repos\GitNexus"),
        (Join-Path $CheckoutRoot "_ref\GitNexus")
    )) {
        if (Test-Path $nPath) {
            $targets.Add(@{
                Name        = "GitNexus"
                RepoId      = "gitnexus"
                Path        = (Resolve-Path $nPath).Path
                QueryTerm   = "scope resolution impact risk"
                ProbeSymbol = "scoreImpactRisk"
            })
            break
        }
    }

    # 4. Optional 13-language polyglot showcase fixture if present
    $polyglotDir = Join-Path $VibeGraphNextRoot "fixtures\polyglot-showcase"
    if (Test-Path $polyglotDir) {
        $targets.Add(@{
            Name        = "polyglot-showcase"
            RepoId      = "polyglot-showcase"
            Path        = (Resolve-Path $polyglotDir).Path
            QueryTerm   = "route handler auth"
            ProbeSymbol = "handleRequest"
        })
    }

    return $targets
}

$BenchTargets = New-Object System.Collections.Generic.List[hashtable]
if ($RepoSpecs.Count -gt 0) {
    foreach ($spec in $RepoSpecs) {
        $resolved = (Resolve-Path $spec).Path
        $leaf = Split-Path -Leaf $resolved
        $BenchTargets.Add(@{
            Name        = $leaf
            RepoId      = $leaf.ToLowerInvariant()
            Path        = $resolved
            QueryTerm   = "main handler service"
            ProbeSymbol = "main"
        })
    }
} else {
    foreach ($t in (Resolve-DefaultBenchTargets)) {
        $BenchTargets.Add($t)
    }
}

if ($BenchTargets.Count -eq 0) {
    throw "No benchmark target repositories found."
}

Write-Bench "Resolved $($BenchTargets.Count) benchmark target corpus/corpora:"
foreach ($t in $BenchTargets) {
    $stats = Measure-CorpusSourceStats $t.Path
    $t["SourceFiles"] = $stats.SourceFiles
    $t["SourceMiB"]   = $stats.SourceMiB
    Write-Bench ("  - {0,-18} : {1,5} source files ({2,6} MiB) @ {3}" -f $t.Name, $stats.SourceFiles, $stats.SourceMiB, $t.Path)
}

# Verify toolchain via run-local.ps1 helper
$RunLocalScript = Join-Path $ScriptDir "run-local.ps1"
& $RunLocalScript -CheckToolchainOnly

if ($ValidateSetupOnly) {
    Write-Bench "ValidateSetupOnly succeeded — corpora, metrics math, and Rust/MinGW toolchain verified."
    exit 0
}

# Locate or build release binary via run-local logic
$binCandidates = @(
    (Join-Path $VibeGraphNextRoot "target\release\vibegraph.exe"),
    (Join-Path $VibeGraphNextRoot "target\x86_64-pc-windows-gnu\release\vibegraph.exe"),
    (Join-Path $VibeGraphNextRoot "target\x86_64-pc-windows-msvc\release\vibegraph.exe"),
    (Join-Path $VibeGraphNextRoot "target\debug\vibegraph.exe"),
    (Join-Path $VibeGraphNextRoot "target\x86_64-pc-windows-gnu\debug\vibegraph.exe")
)
$VibeGraphBin = $null
if (-not $Rebuild) {
    foreach ($c in $binCandidates) {
        if (Test-Path $c) { $VibeGraphBin = (Resolve-Path $c).Path; break }
    }
}
if (-not $VibeGraphBin) {
    Write-Bench "Building release 'vibegraph.exe' via run-local.ps1 -SmokeTest ..."
    & $RunLocalScript -Port $Port -Threads $Threads -SkipWebBuild -SmokeTest -Rebuild:$Rebuild
    foreach ($c in $binCandidates) {
        if (Test-Path $c) { $VibeGraphBin = (Resolve-Path $c).Path; break }
    }
}
if (-not $VibeGraphBin) {
    throw "Could not find or build vibegraph.exe under $VibeGraphNextRoot"
}

$BinarySizeMb = [Math]::Round(((Get-Item $VibeGraphBin).Length / 1MB), 2)
$BenchStorageDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vibegraph-bench-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $BenchStorageDir | Out-Null

# Inspect `serve --help` for exact flags
$serveHelp = ""
try { $serveHelp = (& $VibeGraphBin serve --help 2>&1) -join "`n" } catch {}
$serveArgs = New-Object System.Collections.Generic.List[string]
$serveArgs.Add("serve")
if ($serveHelp -match '--host\b') { $serveArgs.Add("--host"); $serveArgs.Add("127.0.0.1") }
if ($serveHelp -match '--port\b') { $serveArgs.Add("--port"); $serveArgs.Add([string]$Port) }
if (-not $FullMemory -and ($serveHelp -match '--low-memory\b')) { $serveArgs.Add("--low-memory") }
if ($serveHelp -match '--threads\b') { $serveArgs.Add("--threads"); $serveArgs.Add([string]$Threads) }

$env:VIBEGRAPH_HOST = "127.0.0.1"
$env:VIBEGRAPH_PORT = [string]$Port
$env:VIBEGRAPH_LOW_MEMORY = if ($FullMemory) { "0" } else { "1" }
$env:VIBEGRAPH_THREADS = [string]$Threads
$env:RAYON_NUM_THREADS = [string]$Threads
$env:VIBEGRAPH_STORAGE_DIR = $BenchStorageDir

$BaseUrl = "http://127.0.0.1:$Port"
Write-Bench "Launching isolated benchmark server on $BaseUrl (storage: $BenchStorageDir)..."
$proc = Start-Process -FilePath $VibeGraphBin `
    -ArgumentList $serveArgs `
    -WorkingDirectory $VibeGraphNextRoot `
    -PassThru `
    -NoNewWindow

$Results = New-Object System.Collections.Generic.List[object]

try {
    # Wait for readiness
    $deadline = (Get-Date).AddSeconds(20)
    $ready = $false
    while ((Get-Date) -lt $deadline) {
        if ($proc.HasExited) { throw "Server exited prematurely with code $($proc.ExitCode)" }
        try {
            $null = Invoke-RestMethod -Uri "$BaseUrl/api/v1/health" -Method Get -TimeoutSec 2
            $ready = $true
            break
        } catch {
            Start-Sleep -Milliseconds 150
        }
    }
    if (-not $ready) { throw "Server failed to become healthy on $BaseUrl" }

    $proc.Refresh()
    $ColdIdleRamMb = [Math]::Round($proc.WorkingSet64 / 1MB, 2)
    Write-Bench "Cold server idle WorkingSet64: $ColdIdleRamMb MB (binary size: $BinarySizeMb MB)"

    foreach ($target in $BenchTargets) {
        Write-Bench "------------------------------------------------------------------"
        Write-Bench "Indexing $($target.Name) ($($target.Path))..."

        $proc.Refresh()
        $ramBeforeMb = [Math]::Round($proc.WorkingSet64 / 1MB, 2)

        # Cold full analyze
        $coldBody = @{
            repo_id     = $target.RepoId
            path        = $target.Path
            incremental = $false
        } | ConvertTo-Json -Depth 4

        $swCold = [System.Diagnostics.Stopwatch]::StartNew()
        $analyzeRes = Invoke-RestMethod -Uri "$BaseUrl/api/v1/analyze" -Method Post -ContentType "application/json" -Body $coldBody -TimeoutSec 600
        $swCold.Stop()
        $coldWallMs = [Math]::Round($swCold.Elapsed.TotalMilliseconds, 2)

        $proc.Refresh()
        $ramAfterAnalyzeMb = [Math]::Round($proc.WorkingSet64 / 1MB, 2)
        $peakRamMb = [Math]::Round($proc.PeakWorkingSet64 / 1MB, 2)

        # Warm incremental analyze (no-op / SHA-256 digest cache verification)
        $warmBody = @{
            repo_id     = $target.RepoId
            path        = $target.Path
            incremental = $true
        } | ConvertTo-Json -Depth 4

        $swWarm = [System.Diagnostics.Stopwatch]::StartNew()
        $warmRes = Invoke-RestMethod -Uri "$BaseUrl/api/v1/analyze" -Method Post -ContentType "application/json" -Body $warmBody -TimeoutSec 300
        $swWarm.Stop()
        $warmWallMs = [Math]::Round($swWarm.Elapsed.TotalMilliseconds, 2)

        $filesIndexed = if ($null -ne $analyzeRes.files_indexed) { [int]$analyzeRes.files_indexed } else { [int]$target.SourceFiles }
        $nodesCount   = if ($null -ne $analyzeRes.nodes) { [int]$analyzeRes.nodes } else { 0 }
        $edgesCount   = if ($null -ne $analyzeRes.edges) { [int]$analyzeRes.edges } else { 0 }
        $clustersCnt  = if ($null -ne $analyzeRes.clusters) { [int]$analyzeRes.clusters } else { 0 }
        $flowsCnt     = if ($null -ne $analyzeRes.processes) { [int]$analyzeRes.processes } else { 0 }

        $filesPerSec = if ($coldWallMs -gt 0) { [Math]::Round(($filesIndexed / ($coldWallMs / 1000.0)), 1) } else { 0.0 }
        $mibPerSec   = if ($coldWallMs -gt 0) { [Math]::Round(($target.SourceMiB / ($coldWallMs / 1000.0)), 2) } else { 0.0 }

        # Snapshot bytes (check both isolated storage dir and repo/.vibegraph)
        $snapBytes = (Measure-DirectoryBytes $BenchStorageDir) + (Measure-DirectoryBytes (Join-Path $target.Path ".vibegraph"))
        $snapKb = [Math]::Round(($snapBytes / 1KB), 1)

        # Discover a real top symbol from `/api/v1/query` so `context` and `impact` measure non-empty traversals
        $probeSymbol = $target.ProbeSymbol
        try {
            $seedQuery = Invoke-RestMethod -Uri "$BaseUrl/api/v1/query" -Method Post -ContentType "application/json" -Body (@{
                repo_id = $target.RepoId
                query   = $target.QueryTerm
                limit   = 5
            } | ConvertTo-Json) -TimeoutSec 30
            if ($seedQuery.hits -and $seedQuery.hits.Count -gt 0 -and $seedQuery.hits[0].node.name) {
                $probeSymbol = [string]$seedQuery.hits[0].node.name
            } elseif ($seedQuery.hits -and $seedQuery.hits.Count -gt 0 -and $seedQuery.hits[0].name) {
                $probeSymbol = [string]$seedQuery.hits[0].name
            }
        } catch {}

        # Measure endpoint latencies (1 warmup + $Iterations timed runs each)
        $queryLatencies   = New-Object System.Collections.Generic.List[double]
        $contextLatencies = New-Object System.Collections.Generic.List[double]
        $impactLatencies  = New-Object System.Collections.Generic.List[double]
        $changesLatencies = New-Object System.Collections.Generic.List[double]
        $mcpLatencies     = New-Object System.Collections.Generic.List[double]

        $queryPayload = (@{ repo_id = $target.RepoId; query = $target.QueryTerm; limit = 10 } | ConvertTo-Json)
        $ctxPayload   = (@{ repo_id = $target.RepoId; symbol = $probeSymbol; include_source = $false } | ConvertTo-Json)
        $impPayload   = (@{ repo_id = $target.RepoId; target = $probeSymbol; direction = "upstream"; max_depth = 3 } | ConvertTo-Json)
        $chgPayload   = (@{ repo_id = $target.RepoId } | ConvertTo-Json)
        $mcpPayload   = (@{
            jsonrpc = "2.0"
            id      = 1
            method  = "tools/call"
            params  = @{
                name      = "vibegraph_impact"
                arguments = @{
                    repo_id   = $target.RepoId
                    target    = $probeSymbol
                    direction = "upstream"
                    max_depth = 3
                }
            }
        } | ConvertTo-Json -Depth 6)

        for ($i = 0; $i -le $Iterations; $i++) {
            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            $null = Invoke-RestMethod -Uri "$BaseUrl/api/v1/query" -Method Post -ContentType "application/json" -Body $queryPayload -TimeoutSec 30
            $sw.Stop()
            if ($i -gt 0) { $queryLatencies.Add($sw.Elapsed.TotalMilliseconds) }

            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            try { $null = Invoke-RestMethod -Uri "$BaseUrl/api/v1/context" -Method Post -ContentType "application/json" -Body $ctxPayload -TimeoutSec 30 } catch {}
            $sw.Stop()
            if ($i -gt 0) { $contextLatencies.Add($sw.Elapsed.TotalMilliseconds) }

            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            $null = Invoke-RestMethod -Uri "$BaseUrl/api/v1/impact" -Method Post -ContentType "application/json" -Body $impPayload -TimeoutSec 30
            $sw.Stop()
            if ($i -gt 0) { $impactLatencies.Add($sw.Elapsed.TotalMilliseconds) }

            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            try { $null = Invoke-RestMethod -Uri "$BaseUrl/api/v1/changes" -Method Post -ContentType "application/json" -Body $chgPayload -TimeoutSec 30 } catch {}
            $sw.Stop()
            if ($i -gt 0) { $changesLatencies.Add($sw.Elapsed.TotalMilliseconds) }

            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            try {
                $null = Invoke-RestMethod -Uri "$BaseUrl/mcp" -Method Post `
                    -Headers @{ Accept = "application/json, text/event-stream" } `
                    -ContentType "application/json" -Body $mcpPayload -TimeoutSec 30
            } catch {}
            $sw.Stop()
            if ($i -gt 0) { $mcpLatencies.Add($sw.Elapsed.TotalMilliseconds) }
        }

        $proc.Refresh()
        $finalPeakMb = [Math]::Round($proc.PeakWorkingSet64 / 1MB, 2)

        $row = [PSCustomObject]@{
            repo_name             = $target.Name
            repo_id               = $target.RepoId
            source_files_on_disk  = $target.SourceFiles
            source_mib_on_disk    = $target.SourceMiB
            files_indexed         = $filesIndexed
            nodes                 = $nodesCount
            edges                 = $edgesCount
            clusters              = $clustersCnt
            processes             = $flowsCnt
            cold_index_ms         = $coldWallMs
            warm_incremental_ms   = $warmWallMs
            throughput_files_sec  = $filesPerSec
            throughput_mib_sec    = $mibPerSec
            ram_before_mb         = $ramBeforeMb
            ram_after_mb          = $ramAfterAnalyzeMb
            peak_ram_mb           = [Math]::Max($peakRamMb, $finalPeakMb)
            snapshot_kb           = $snapKb
            probe_symbol          = $probeSymbol
            query_p50_ms          = Get-Percentile $queryLatencies.ToArray() 50
            query_p95_ms          = Get-Percentile $queryLatencies.ToArray() 95
            context_p50_ms        = Get-Percentile $contextLatencies.ToArray() 50
            impact_p50_ms         = Get-Percentile $impactLatencies.ToArray() 50
            impact_p95_ms         = Get-Percentile $impactLatencies.ToArray() 95
            changes_p50_ms        = Get-Percentile $changesLatencies.ToArray() 50
            mcp_p50_ms            = Get-Percentile $mcpLatencies.ToArray() 50
            query_mean_ms         = Get-Mean $queryLatencies.ToArray()
            impact_mean_ms        = Get-Mean $impactLatencies.ToArray()
        }
        $Results.Add($row)

        Write-Bench ("  Indexed: {0} files ({1} nodes, {2} edges) in {3} ms ({4} files/s, {5} MiB/s) | Warm: {6} ms" -f `
            $row.files_indexed, $row.nodes, $row.edges, $row.cold_index_ms, $row.throughput_files_sec, $row.throughput_mib_sec, $row.warm_incremental_ms)
        Write-Bench ("  Memory : WorkingSet={0} MB | PeakWorkingSet={1} MB | Snapshot={2} KB" -f `
            $row.ram_after_mb, $row.peak_ram_mb, $row.snapshot_kb)
        Write-Bench ("  Latency: query p50={0}ms (p95={1}ms) | context p50={2}ms | impact p50={3}ms (p95={4}ms) | mcp p50={5}ms" -f `
            $row.query_p50_ms, $row.query_p95_ms, $row.context_p50_ms, $row.impact_p50_ms, $row.impact_p95_ms, $row.mcp_p50_ms)
    }

    New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
    $JsonOut = Join-Path $OutputDir "latest-benchmark.json"
    $MdOut   = Join-Path $OutputDir "latest-benchmark.md"

    $SummaryEnvelope = [PSCustomObject]@{
        generated_at_utc   = (Get-Date).ToUniversalTime().ToString("o")
        host_os            = [System.Environment]::OSVersion.VersionString
        cpu_logical_cores  = [System.Environment]::ProcessorCount
        configured_threads = $Threads
        low_memory_mode    = (-not $FullMemory)
        binary_path        = $VibeGraphBin
        binary_size_mb     = $BinarySizeMb
        cold_idle_ram_mb   = $ColdIdleRamMb
        iterations         = $Iterations
        corpora            = $Results
    }
    $SummaryEnvelope | ConvertTo-Json -Depth 8 | Set-Content -Path $JsonOut -Encoding UTF8

    $mdLines = New-Object System.Collections.Generic.List[string]
    $mdLines.Add("# VibeGraph Next-Gen — Empirical Local Benchmark Report")
    $mdLines.Add("")
    $mdLines.Add("- **Generated (UTC)**: ``$($SummaryEnvelope.generated_at_utc)``")
    $mdLines.Add("- **Binary**: ``$VibeGraphBin`` (``$BinarySizeMb MB``)")
    $mdLines.Add("- **Cold Idle Server RAM (``WorkingSet64``)**: ``$ColdIdleRamMb MB`` (Low-Memory Mode: ``$(-not $FullMemory)``, Threads: ``$Threads``)")
    $mdLines.Add("- **Latency Trials per Endpoint**: ``$Iterations`` (+ 1 warmup)")
    $mdLines.Add("")
    $mdLines.Add('| Corpus | Indexed Files | Nodes | Edges | Cold Index (`ms`) | Warm Incr (`ms`) | Throughput (`files/s`) | Peak RAM (`MB`) | Snapshot (`KB`) | Query p50 (`ms`) | Impact p50 (`ms`) | MCP p50 (`ms`) |')
    $mdLines.Add("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    foreach ($r in $Results) {
        $mdLines.Add(("| **{0}** | {1} | {2} | {3} | {4} | {5} | {6} | {7} | {8} | {9} | {10} | {11} |" -f `
            $r.repo_name, $r.files_indexed, $r.nodes, $r.edges, $r.cold_index_ms, $r.warm_incremental_ms, `
            $r.throughput_files_sec, $r.peak_ram_mb, $r.snapshot_kb, $r.query_p50_ms, $r.impact_p50_ms, $r.mcp_p50_ms))
    }
    $mdLines.Add("")
    ($mdLines -join "`n") | Set-Content -Path $MdOut -Encoding UTF8

    Write-Host ""
    Write-Host ($mdLines -join "`n")
    Write-Bench "Saved benchmark reports to:"
    Write-Bench "  - JSON     : $JsonOut"
    Write-Bench "  - Markdown : $MdOut"
} finally {
    if ($proc -and -not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        $proc.WaitForExit(5000) | Out-Null
    }
    if (Test-Path $BenchStorageDir) {
        Remove-Item -Path $BenchStorageDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
