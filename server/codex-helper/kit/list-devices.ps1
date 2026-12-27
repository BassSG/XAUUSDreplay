# Lists paired devices (non-secret metadata only).
param([string]$InstallDir)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = if (Test-Path (Join-Path (Split-Path $PSScriptRoot) 'data')) { Split-Path $PSScriptRoot } else { $DefaultInstallDir } }
$dir = Get-InstalledDir $InstallDir
$node = Join-Path $dir 'runtime\node.exe'
& $node (Join-Path $dir 'app\devices.mjs') (Join-Path $dir 'data') list
if ($LASTEXITCODE -ne 0) { throw 'Could not list devices' }
