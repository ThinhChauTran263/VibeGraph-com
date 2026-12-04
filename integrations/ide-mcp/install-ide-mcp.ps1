<#
.SYNOPSIS
    Cross-IDE MCP Configuration & Agent Skill Installer for VibeGraph Next-Gen.

.DESCRIPTION
    Non-destructively installs (or uninstalls) VibeGraph's MCP server configuration and the
    `vibegraph-code-intelligence` agent skill across:
      - Antigravity (`~/.gemini/antigravity/mcp_config.json` + `~/.gemini/antigravity/skills/`)
      - Claude Code (`~/.claude.json` or `$env:CLAUDE_CONFIG_DIR/.claude.json` + `~/.claude/skills/`)
      - Cursor      (`~/.cursor/mcp.json` + `~/.cursor/skills/`)
      - Windsurf    (`~/.codeium/windsurf/mcp_config.json` + `~/.codeium/windsurf/skills/`)
      - Codex       (`~/.codex/config.toml` `[mcp_servers.vibegraph]` + `~/.agents/skills/`)

    Supports both:
      - `http`  (Recommended Local-First mode: connects to `http://127.0.0.1:8585/mcp` — zero per-IDE RAM duplication!)
      - `stdio` (Standalone binary mode: spawns `vibegraph mcp` directly over stdin/stdout)

.EXAMPLE
    .\integrations\ide-mcp\install-ide-mcp.ps1 -Target all -Transport http
    .\integrations\ide-mcp\install-ide-mcp.ps1 -Target cursor,claude -Transport stdio
    .\integrations\ide-mcp\install-ide-mcp.ps1 -Target all -DryRun
    .\integrations\ide-mcp\install-ide-mcp.ps1 -Target all -Uninstall
#>
[CmdletBinding()]
param(
    [ValidateSet("all", "antigravity", "claude", "cursor", "windsurf", "codex")]
    [string[]]$Target = @("all"),
    [ValidateSet("http", "stdio")]
    [string]$Transport = "http",
    [string]$ServerUrl = "http://127.0.0.1:8585/mcp",
    [string]$VibeGraphCommand = "",
    [string]$ApiKey = "",
    [string]$HomeRoot = "",
    [switch]$SkipSkills,
    [switch]$DryRun,
    [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$VibeGraphNextRoot = (Resolve-Path (Join-Path $ScriptDir "..\..")).Path
$SkillSourceDir = Join-Path $ScriptDir "skills\vibegraph-code-intelligence"

$EffectiveHome = if ($HomeRoot) {
    New-Item -ItemType Directory -Force -Path $HomeRoot | Out-Null
    (Resolve-Path $HomeRoot).Path
} elseif ($env:USERPROFILE) {
    $env:USERPROFILE
} else {
    [Environment]::GetFolderPath("UserProfile")
}

function Write-Ide([string]$Message) {
    Write-Host "[vibegraph-ide] " -ForegroundColor Cyan -NoNewline
    Write-Host $Message
}

function Resolve-VibeGraphCommandPath {
    if ($VibeGraphCommand) { return $VibeGraphCommand }
    foreach ($candidate in @(
        (Join-Path $VibeGraphNextRoot "target\release\vibegraph.exe"),
        (Join-Path $VibeGraphNextRoot "target\x86_64-pc-windows-gnu\release\vibegraph.exe"),
        (Join-Path $VibeGraphNextRoot "target\debug\vibegraph.exe"),
        (Join-Path $VibeGraphNextRoot "target\x86_64-pc-windows-gnu\debug\vibegraph.exe")
    )) {
        if (Test-Path $candidate) { return (Resolve-Path $candidate).Path }
    }
    $cmd = Get-Command vibegraph.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return "vibegraph"
}

$ResolvedBin = Resolve-VibeGraphCommandPath

# Expand targets
$SelectedTargets = New-Object System.Collections.Generic.HashSet[string]([System.StringComparer]::OrdinalIgnoreCase)
foreach ($t in $Target) {
    if ($t -eq "all") {
        foreach ($id in @("antigravity", "claude", "cursor", "windsurf", "codex")) {
            [void]$SelectedTargets.Add($id)
        }
    } else {
        [void]$SelectedTargets.Add($t.ToLowerInvariant())
    }
}

$ClaudeRoot = if (-not $HomeRoot -and $env:CLAUDE_CONFIG_DIR) {
    $env:CLAUDE_CONFIG_DIR
} else {
    Join-Path $EffectiveHome ".claude"
}
$ClaudeMcpFile = if (-not $HomeRoot -and $env:CLAUDE_CONFIG_DIR) {
    Join-Path $env:CLAUDE_CONFIG_DIR ".claude.json"
} else {
    Join-Path $EffectiveHome ".claude.json"
}
$CodexHome = if (-not $HomeRoot -and $env:CODEX_HOME) {
    $env:CODEX_HOME
} else {
    Join-Path $EffectiveHome ".codex"
}

function ConvertTo-HashtableRecursive($InputObject) {
    if ($null -eq $InputObject) { return $null }
    if ($InputObject -is [System.Collections.IDictionary]) {
        $ht = [ordered]@{}
        foreach ($k in $InputObject.Keys) {
            $ht[$k] = ConvertTo-HashtableRecursive $InputObject[$k]
        }
        return $ht
    }
    if ($InputObject -is [PSCustomObject]) {
        $ht = [ordered]@{}
        foreach ($prop in $InputObject.PSObject.Properties) {
            $ht[$prop.Name] = ConvertTo-HashtableRecursive $prop.Value
        }
        return $ht
    }
    if (($InputObject -is [System.Collections.IEnumerable]) -and -not ($InputObject -is [string])) {
        $arr = New-Object System.Collections.Generic.List[object]
        foreach ($item in $InputObject) {
            $arr.Add((ConvertTo-HashtableRecursive $item))
        }
        return ,$arr.ToArray()
    }
    return $InputObject
}

function Build-JsonServerEntry([string]$EditorId) {
    if ($Transport -eq "stdio") {
        $entry = [ordered]@{}
        if ($EditorId -eq "claude") {
            $entry["type"] = "stdio"
        }
        $entry["command"] = $ResolvedBin
        $entry["args"]    = @("mcp")
        $envMap = [ordered]@{
            "VIBEGRAPH_LOW_MEMORY" = "1"
        }
        if ($ApiKey) { $envMap["VIBEGRAPH_API_KEY"] = $ApiKey }
        $entry["env"] = $envMap
        return $entry
    }

    # Streamable HTTP transport
    switch ($EditorId) {
        "claude" {
            $entry = [ordered]@{
                "type" = "http"
                "url"  = $ServerUrl
            }
            if ($ApiKey) {
                $entry["headers"] = [ordered]@{ "X-API-Key" = $ApiKey }
            }
            return $entry
        }
        "cursor" {
            $entry = [ordered]@{
                "url" = $ServerUrl
            }
            if ($ApiKey) {
                $entry["headers"] = [ordered]@{ "X-API-Key" = $ApiKey }
            }
            return $entry
        }
        default {
            # Antigravity & Windsurf use `serverUrl`
            $entry = [ordered]@{
                "serverUrl" = $ServerUrl
            }
            if ($ApiKey) {
                $entry["headers"] = [ordered]@{ "X-API-Key" = $ApiKey }
            }
            return $entry
        }
    }
}

function Update-JsonMcpConfig([string]$EditorId, [string]$Label, [string]$FilePath) {
    $rootObj = [ordered]@{}
    if (Test-Path $FilePath) {
        $raw = Get-Content -Path $FilePath -Raw -Encoding UTF8
        if ($raw -and $raw.Trim().Length -gt 0) {
            try {
                $parsed = $raw | ConvertFrom-Json
            } catch {
                Add-Type -AssemblyName System.Web.Extensions
                $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
                $ser.MaxJsonLength = 67108864
                $parsed = $ser.DeserializeObject($raw)
            }
            $rootObj = ConvertTo-HashtableRecursive $parsed
        }
    }

    if (-not $rootObj.Contains("mcpServers") -or -not ($rootObj["mcpServers"] -is [System.Collections.IDictionary])) {
        $rootObj["mcpServers"] = [ordered]@{}
    }

    if ($Uninstall) {
        if ($rootObj["mcpServers"].Contains("vibegraph")) {
            $rootObj["mcpServers"].Remove("vibegraph")
        }
        if ($DryRun) {
            Write-Ide "[DRY-RUN] Would remove mcpServers.vibegraph from $Label ($FilePath)"
            return
        }
        if (Test-Path $FilePath) {
            ($rootObj | ConvertTo-Json -Depth 32) | Set-Content -Path $FilePath -Encoding UTF8
            Write-Ide "Removed mcpServers.vibegraph from $Label ($FilePath)"
        }
        return
    }

    $rootObj["mcpServers"]["vibegraph"] = Build-JsonServerEntry $EditorId
    $jsonOut = $rootObj | ConvertTo-Json -Depth 32

    if ($DryRun) {
        Write-Ide "[DRY-RUN] Would upsert mcpServers.vibegraph ($Transport) in $Label ($FilePath)"
        return
    }

    $parent = Split-Path -Parent $FilePath
    if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    $jsonOut | Set-Content -Path $FilePath -Encoding UTF8
    Write-Ide "Configured $Label MCP ($Transport) -> $FilePath"
}

function Remove-CodexSection([string]$Content, [string]$SectionName) {
    if (-not $Content) { return "" }
    $escaped = [Regex]::Escape($SectionName)
    # Strip `[mcp_servers.vibegraph]` (and nested `[mcp_servers.vibegraph.*]`) up to the next TOML `[section]`
    $pattern = "(?ms)^\[$escaped(?:\.[^\]]+)?\]\r?\n.*?(?=^\[|\z)"
    $cleaned = [Regex]::Replace($Content, $pattern, "")
    return ($cleaned.TrimEnd() + $(if ($cleaned.Trim().Length -gt 0) { "`n" } else { "" }))
}

function Update-CodexTomlConfig([string]$ConfigFile) {
    $existing = if (Test-Path $ConfigFile) { Get-Content -Path $ConfigFile -Raw -Encoding UTF8 } else { "" }
    $withoutVg = Remove-CodexSection $existing "mcp_servers.vibegraph"

    if ($Uninstall) {
        if ($DryRun) {
            Write-Ide "[DRY-RUN] Would remove [mcp_servers.vibegraph] from Codex ($ConfigFile)"
            return
        }
        if (Test-Path $ConfigFile) {
            Set-Content -Path $ConfigFile -Value $withoutVg -NoNewline -Encoding UTF8
            Write-Ide "Removed [mcp_servers.vibegraph] from Codex ($ConfigFile)"
        }
        return
    }

    $escapedBin = $ResolvedBin.Replace('\', '\\')
    $blockLines = New-Object System.Collections.Generic.List[string]
    $blockLines.Add("[mcp_servers.vibegraph]")
    if ($Transport -eq "stdio") {
        $blockLines.Add("command = `"$escapedBin`"")
        $blockLines.Add("args = [`"mcp`"]")
        $blockLines.Add("")
        $blockLines.Add("[mcp_servers.vibegraph.env]")
        $blockLines.Add("VIBEGRAPH_LOW_MEMORY = `"1`"")
        if ($ApiKey) {
            $blockLines.Add("VIBEGRAPH_API_KEY = `"$ApiKey`"")
        }
    } else {
        $blockLines.Add("url = `"$ServerUrl`"")
        if ($ApiKey) {
            $blockLines.Add("http_headers = { `"X-API-Key`" = `"$ApiKey`" }")
        }
    }
    $tomlBlock = ($blockLines -join "`n") + "`n"
    $merged = if ($withoutVg.Trim().Length -gt 0) {
        $withoutVg.TrimEnd() + "`n`n" + $tomlBlock
    } else {
        $tomlBlock
    }

    if ($DryRun) {
        Write-Ide "[DRY-RUN] Would upsert [mcp_servers.vibegraph] ($Transport) in Codex ($ConfigFile)"
        return
    }

    $parent = Split-Path -Parent $ConfigFile
    if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    Set-Content -Path $ConfigFile -Value $merged -NoNewline -Encoding UTF8
    Write-Ide "Configured Codex MCP ($Transport) -> $ConfigFile"
}

function Sync-SkillPack([string]$Label, [string]$SkillsRootDir) {
    if ($SkipSkills) { return }
    $destDir = Join-Path $SkillsRootDir "vibegraph-code-intelligence"

    if ($Uninstall) {
        if ($DryRun) {
            Write-Ide "[DRY-RUN] Would remove skill from $Label ($destDir)"
            return
        }
        if (Test-Path $destDir) {
            Remove-Item -Path $destDir -Recurse -Force
            Write-Ide "Removed skill pack from $Label ($destDir)"
        }
        return
    }

    if ($DryRun) {
        Write-Ide "[DRY-RUN] Would install skill pack to $Label ($destDir)"
        return
    }

    New-Item -ItemType Directory -Force -Path $destDir | Out-Null
    Copy-Item -Path (Join-Path $SkillSourceDir "*") -Destination $destDir -Recurse -Force
    Write-Ide "Installed skill pack for $Label -> $destDir\SKILL.md"
}

$JsonTargets = @(
    @{ Id = "antigravity"; Label = "Antigravity"; McpFile = (Join-Path $EffectiveHome ".gemini\antigravity\mcp_config.json"); SkillsDir = (Join-Path $EffectiveHome ".gemini\antigravity\skills") },
    @{ Id = "claude";      Label = "Claude Code"; McpFile = $ClaudeMcpFile;                                                    SkillsDir = (Join-Path $ClaudeRoot "skills") },
    @{ Id = "cursor";      Label = "Cursor";      McpFile = (Join-Path $EffectiveHome ".cursor\mcp.json");                     SkillsDir = (Join-Path $EffectiveHome ".cursor\skills") },
    @{ Id = "windsurf";    Label = "Windsurf";    McpFile = (Join-Path $EffectiveHome ".codeium\windsurf\mcp_config.json");    SkillsDir = (Join-Path $EffectiveHome ".codeium\windsurf\skills") }
)

foreach ($jt in $JsonTargets) {
    if ($SelectedTargets.Contains($jt.Id)) {
        Update-JsonMcpConfig -EditorId $jt.Id -Label $jt.Label -FilePath $jt.McpFile
        Sync-SkillPack -Label $jt.Label -SkillsRootDir $jt.SkillsDir
    }
}

if ($SelectedTargets.Contains("codex")) {
    Update-CodexTomlConfig -ConfigFile (Join-Path $CodexHome "config.toml")
    Sync-SkillPack -Label "Codex" -SkillsRootDir (Join-Path $EffectiveHome ".agents\skills")
}

Write-Ide "Completed IDE MCP $(if ($Uninstall) { 'uninstall' } else { 'installation' }) across: $($SelectedTargets -join ', ')."
