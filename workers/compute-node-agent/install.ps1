[CmdletBinding()]
param([string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\Axyron\ComputeNodeAgent'))
$ErrorActionPreference = 'Stop'
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw 'Node.js 20 or newer is required.' }
$nodeVersion = [version]((& node --version).TrimStart('v'))
if ($nodeVersion.Major -lt 20) { throw "Node.js 20 or newer is required; found $nodeVersion." }
$sourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not (Test-Path (Join-Path $sourceDir 'package.json')) -or -not (Test-Path (Join-Path $sourceDir 'src'))) { throw 'Run from extracted agent directory.' }
New-Item -ItemType Directory -Force -Path (Join-Path $InstallDir 'src') | Out-Null
Copy-Item -Force (Join-Path $sourceDir 'package.json') (Join-Path $InstallDir 'package.json')
Get-ChildItem (Join-Path $sourceDir 'src') -Filter '*.mjs' -File | ForEach-Object { Copy-Item -Force $_.FullName (Join-Path (Join-Path $InstallDir 'src') $_.Name) }
Write-Host "Installed at: $InstallDir"
Write-Host "Profile: node `"$InstallDir\src\cli.mjs`" profile"
Write-Host "Status:  node `"$InstallDir\src\cli.mjs`" status"
Write-Host 'No Windows service or remote connection was enabled.'
