# Exit code 0 = healthy, 1 = not healthy. Never prints email or secrets.
param([string]$InstallDir)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = if (Test-Path (Join-Path (Split-Path $PSScriptRoot) 'data')) { Split-Path $PSScriptRoot } else { $DefaultInstallDir } }
$dir = Get-InstalledDir $InstallDir
$config = Read-JsonFile (Join-Path $dir 'data\config.json')
$state = Get-HelperState $dir
$health = $state.health
$process = $state.processes
$addresses = @(Get-NetTCPConnection -State Listen -LocalPort $config.port -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalAddress -Unique)
$private = $addresses.Count -eq 1 -and $addresses[0] -eq '127.0.0.1'
if ($health -and $process.Count -eq 1 -and $process[0].ProcessId -eq $health.pid -and $private) {
  $memory = [math]::Round((Get-Process -Id $health.pid).WorkingSet64 / 1MB)
  "HEALTHY | v$($health.version) | port $($config.port) (127.0.0.1 only) | mode $($health.mode) | configured $($health.configuredModelId)/$($health.configuredEffort) | authType=$($health.authType) | accountLocked=$($health.accountLocked) accountVerified=$($health.accountVerified) | up $($health.uptimeSeconds)s | RAM $memory MB"
  exit 0
}
if ($state.state -eq 'slow') { "RUNNING_HEALTH_SLOW | process=$($process[0].ProcessId) owns configured port $($config.port), /health did not answer within 15s | not classified as stopped | log: $dir\data\helper.log"; exit 2 }
if ($process.Count -gt 0) { Get-NoPortMessage $dir $process[0].ProcessId $config.port; exit 1 }
"NOT RUNNING | no helper process owns configured port $($config.port) | processes: $($process.Count) | listening on: $($addresses -join ', ') | log: $dir\data\helper.log"
exit 1
