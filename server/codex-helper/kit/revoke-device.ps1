# Revokes one device (-DeviceId dev_xxxx) or all devices (-All) without affecting ChatGPT OAuth login.
param([string]$InstallDir, [string]$DeviceId, [switch]$All)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = if (Test-Path (Join-Path (Split-Path $PSScriptRoot) 'data')) { Split-Path $PSScriptRoot } else { $DefaultInstallDir } }
$dir = Get-InstalledDir $InstallDir
$node = Join-Path $dir 'runtime\node.exe'
if ($All) {
  & $node (Join-Path $dir 'app\devices.mjs') (Join-Path $dir 'data') revoke-all
} elseif ($DeviceId) {
  & $node (Join-Path $dir 'app\devices.mjs') (Join-Path $dir 'data') revoke $DeviceId
} else {
  throw 'Specify -DeviceId <dev_xxxx> or -All'
}
if ($LASTEXITCODE -ne 0) { throw 'Could not revoke device' }
