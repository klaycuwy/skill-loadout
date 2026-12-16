<#
.SYNOPSIS
  Syncs skills/ and meta.json from a remote Linux/macOS Orca server into the local Windows library.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\sync-from-server.ps1 -Server user@your-server

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\sync-from-server.ps1 -Server user@your-server -DryRun
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [string]$Server = $env:ORCA_SKILL_SYNC_SERVER,

  [string]$Identity = '',

  [string]$RemoteLibrary = '~/.orca-skill-library',

  [string]$LocalLibrary = '',

  # Forward --add-only to match sync-to-server.ps1 (v1.0.0 review C-1)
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

$scriptPath = Join-Path $PSScriptRoot 'sync-from-server.mjs'
if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
  Write-Error "Missing $scriptPath"
  exit 1
}

$argsList = @($scriptPath)
if ($Server) { $argsList += @('--server', $Server) }
if ($Identity) { $argsList += @('--identity', $Identity) }
if ($RemoteLibrary) { $argsList += @('--remote-library', $RemoteLibrary) }
if ($LocalLibrary) { $argsList += @('--local-library', $LocalLibrary) }
if ($AddOnly) { $argsList += '--add-only' }
if ($Prune) { $argsList += '--prune' }
if ($SyncGlobal) { $argsList += '--sync-global' }
if ($DryRun) { $argsList += '--dry-run' }

& $nodeCmd.Source @argsList
exit $LASTEXITCODE
