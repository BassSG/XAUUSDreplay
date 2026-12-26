# Double-click entry for a desktop: install once, start in Codex mode, open the helper page. No autostart.
param([string]$InstallDir, [switch]$NoBrowser)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = $DefaultInstallDir }
$marker = Read-JsonFile (Join-Path $InstallDir 'scripts\kit.json')
if ($marker.version -ne (Get-Kit).version) {
  if ($marker) { & (Join-Path $InstallDir 'scripts\stop.ps1') -InstallDir $InstallDir }
  & (Join-Path $PSScriptRoot 'install.ps1') -InstallDir $InstallDir
}
$running = Get-HelperProcess (Get-InstalledDir $InstallDir)
if ($running -and (Get-HelperHealth (Get-InstalledDir $InstallDir)).mode -ne 'codex') { & (Join-Path $PSScriptRoot 'stop.ps1') -InstallDir $InstallDir }
& (Join-Path $PSScriptRoot 'start.ps1') -InstallDir $InstallDir -Mode codex
$port = (Read-JsonFile (Join-Path $InstallDir 'data\config.json')).port
if (-not $NoBrowser) { Start-Process "http://127.0.0.1:$port/" }
