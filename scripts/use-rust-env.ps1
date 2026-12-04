# Configures Rust >= 1.90 + C/C++ toolchain on Windows when MSVC link.exe or Rust >= 1.90 is absent.
$_vgPrevErrorAction = $ErrorActionPreference
$ErrorActionPreference = "Stop"

try {
    $gnuToolchainDir = Join-Path $env:USERPROFILE ".rustup\toolchains\1.97.1-x86_64-pc-windows-gnu"
    $gnuToolchainBin = Join-Path $gnuToolchainDir "bin"
    $clionMingwBins = @(
        "D:\Program Files\JetBrains\CLion 2024.3.4\bin\mingw\bin",
        "C:\Program Files\JetBrains\CLion 2024.3.4\bin\mingw\bin"
    )

    $rustcVer = (& rustc --version 2>$null) -join ""
    $hasRust190 = $false
    if ($rustcVer -match 'rustc\s+(\d+)\.(\d+)') {
        $hasRust190 = ([int]$Matches[1] -gt 1) -or ([int]$Matches[1] -eq 1 -and [int]$Matches[2] -ge 90)
    }
    $linkCmd = Get-Command link.exe -ErrorAction SilentlyContinue
    $hasMsvcLink = $linkCmd -and ($linkCmd.Source -notlike "*\Git\*") -and ($linkCmd.Source -notlike "*\msys*")

    if ((-not $hasRust190 -or -not $hasMsvcLink) -and (Test-Path $gnuToolchainBin)) {
        foreach ($mingw in $clionMingwBins) {
            if (Test-Path $mingw) {
                $env:PATH = "$gnuToolchainBin;$mingw;$env:USERPROFILE\.cargo\bin;$env:PATH"
                $env:RUSTUP_TOOLCHAIN = "1.97.1-x86_64-pc-windows-gnu"
                break
            }
        }
    }

    Write-Host "[vibegraph-env] rustc: $(rustc --version)" -ForegroundColor Cyan
    Write-Host "[vibegraph-env] cargo: $(cargo --version)" -ForegroundColor Cyan
} finally {
    $ErrorActionPreference = $_vgPrevErrorAction
    Remove-Variable -Name _vgPrevErrorAction -ErrorAction SilentlyContinue
}
