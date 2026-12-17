<#
.SYNOPSIS
  Installs the local `orca-skill` CLI on Windows into %USERPROFILE%\.orca-skill-library\bin\
  (or $env:ORCA_SKILL_LIBRARY\bin\) and creates an `orca-skill.cmd` wrapper.

.DESCRIPTION
  The Skill Loadout Orca plugin can already run cli\orca-skill.mjs directly from your plugin git clone,
  so this script is optional unless you also want `orca-skill` installed under .orca-skill-library\bin
  for direct PowerShell / CMD use. Only files under <library>\bin\ are written or removed;
  nothing under <library>\skills\ is ever touched.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-local.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-local.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [string]$Library = '',
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

# Use -LiteralPath so repo paths containing wildcard chars like [ or ] resolve safely (v1.0.0 review C-6)
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$cliSrc = Join-Path $repoRoot 'cli\orca-skill.mjs'

$libRoot = if ($Library) {
  $Library
} elseif ($env:ORCA_SKILL_LIBRARY) {
  $env:ORCA_SKILL_LIBRARY
} else {
  Join-Path $env:USERPROFILE '.orca-skill-library'
}

if ($libRoot -eq '~') {
  $libRoot = $env:USERPROFILE
} elseif ($libRoot.StartsWith('~/') -or $libRoot.StartsWith('~\')) {
  $libRoot = Join-Path $env:USERPROFILE $libRoot.Substring(2)
}

$binDir = Join-Path $libRoot 'bin'
$targetScript = Join-Path $binDir 'orca-skill.mjs'
$targetCmd = Join-Path $binDir 'orca-skill.cmd'

if ($Uninstall) {
  if (Test-Path -LiteralPath $libRoot) {
    $libRoot = (Resolve-Path -LiteralPath $libRoot).Path
  }
  $binDir = Join-Path $libRoot 'bin'
  $targetScript = Join-Path $binDir 'orca-skill.mjs'
  $targetCmd = Join-Path $binDir 'orca-skill.cmd'
  $removed = $false
  foreach ($f in @($targetScript, $targetCmd)) {
    if (Test-Path -LiteralPath $f -PathType Leaf) {
      Remove-Item -LiteralPath $f -Force
      Write-Host "Removed $f"
      $removed = $true
    }
  }
  if (-not $removed) {
    Write-Host "Nothing to remove under $binDir."
  }
  Write-Host "Skills under $(Join-Path $libRoot 'skills') were left untouched."
  exit 0
}

if (-not (Test-Path -LiteralPath $cliSrc -PathType Leaf)) {
  Write-Error "Missing $cliSrc. Run this script from a checkout of skill-loadout."
  exit 1
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error 'Node.js 20+ was not found on PATH. Install Node.js 20 or newer and retry.'
  exit 1
}

$nodeVersion = (& $nodeCmd.Source --version).Trim()
if ($nodeVersion -notmatch '^v(\d+)\.') {
  Write-Error "Could not parse Node.js version: $nodeVersion"
  exit 1
}
$major = [int]$Matches[1]
if ($major -lt 20) {
  Write-Error "Node.js 20 or newer is required, found $nodeVersion."
  exit 1
}

New-Item -ItemType Directory -Path $libRoot -Force | Out-Null
# Resolve relative -Library against PowerShell $PWD before .NET File.WriteAllText uses process CWD (v1.0.0 review C-6)
$libRoot = (Resolve-Path -LiteralPath $libRoot).Path
$binDir = Join-Path $libRoot 'bin'
$targetScript = Join-Path $binDir 'orca-skill.mjs'
$targetCmd = Join-Path $binDir 'orca-skill.cmd'

New-Item -ItemType Directory -Path $binDir -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $libRoot 'skills') -Force | Out-Null

Copy-Item -LiteralPath $cliSrc -Destination $targetScript -Force
$cmdContent = "@echo off`r`nnode `"%~dp0orca-skill.mjs`" %*`r`n"
[System.IO.File]::WriteAllText($targetCmd, $cmdContent, [System.Text.Encoding]::ASCII)

Write-Host "Library:   $libRoot"
Write-Host "Installed: $targetScript"
Write-Host "Wrapper:   $targetCmd"

& $nodeCmd.Source $targetScript --help | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Error "Smoke check failed for $targetScript."
  exit 1
}
$ver = (& $nodeCmd.Source $targetScript --version).Trim()
Write-Host "Smoke check: ok ($ver)"
