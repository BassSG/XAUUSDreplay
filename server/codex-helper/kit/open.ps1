# Double-click entry for a desktop: install once, start in Codex mode, open the helper page. No autostart.
param([string]$InstallDir, [switch]$NoBrowser)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = $DefaultInstallDir }
$marker = Read-JsonFile (Join-Path $InstallDir 'scripts\kit.json')
if ($marker.version -ne (Get-Kit).version) {
  if ($marker) {
    $oldState = Get-HelperState $InstallDir
    if ($oldState.state -eq 'slow') { throw 'The installed helper owns its port but /health is slow. Update paused without stopping it; check health.ps1 and retry later.' }
    if ($oldState.state -eq 'healthy') { & (Join-Path $InstallDir 'scripts\stop.ps1') -InstallDir $InstallDir }
  }
  & (Join-Path $PSScriptRoot 'install.ps1') -InstallDir $InstallDir
}
$state = Get-HelperState (Get-InstalledDir $InstallDir)
if ($state.state -eq 'slow') { throw 'Helper process and port are present but /health is slow. No process was stopped or started; check health.ps1 again.' }
if ($state.state -eq 'healthy' -and $state.health.mode -ne 'codex') { & (Join-Path $PSScriptRoot 'stop.ps1') -InstallDir $InstallDir }
& (Join-Path $PSScriptRoot 'start.ps1') -InstallDir $InstallDir -Mode codex
$port = (Read-JsonFile (Join-Path $InstallDir 'data\config.json')).port
if (-not $NoBrowser) { Start-Process "http://127.0.0.1:$port/" }
