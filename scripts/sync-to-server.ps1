<#
.SYNOPSIS
  Pushes local Windows skills/ and meta.json into a remote Linux/macOS Orca server library.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\sync-to-server.ps1 -Server klaycuwy@100.119.10.86

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\sync-to-server.ps1 -Server klaycuwy@100.119.10.86 -DryRun
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [string]$Server = $env:ORCA_SKILL_SYNC_SERVER,

  [string]$Identity = '',

  [string]$LocalLibrary = '',

  [string]$RemoteLibrary = '~/.orca-skill-library',

  [switch]$AddOnly,

  [switch]$Prune,

  [switch]$SyncGlobal,

  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error 'Node.js 20+ was not found on PATH. Install Node.js first and retry.'
  exit 1
}

$scriptPath = Join-Path $PSScriptRoot 'sync-to-server.mjs'
if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
  Write-Error "Missing $scriptPath"
  exit 1
}

$argsList = @($scriptPath)
if ($Server) { $argsList += @('--server', $Server) }
if ($Identity) { $argsList += @('--identity', $Identity) }
if ($LocalLibrary) { $argsList += @('--local-library', $LocalLibrary) }
if ($RemoteLibrary) { $argsList += @('--remote-library', $RemoteLibrary) }
if ($AddOnly) { $argsList += '--add-only' }
if ($Prune) { $argsList += '--prune' }
if ($SyncGlobal) { $argsList += '--sync-global' }
if ($DryRun) { $argsList += '--dry-run' }

& $nodeCmd.Source @argsList
exit $LASTEXITCODE
