# Exit code 0 = healthy, 1 = not healthy.
param([string]$InstallDir)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = if (Test-Path (Join-Path (Split-Path $PSScriptRoot) 'data')) { Split-Path $PSScriptRoot } else { $DefaultInstallDir } }
$dir = Get-InstalledDir $InstallDir
$config = Read-JsonFile (Join-Path $dir 'data\config.json')
$health = Get-HelperHealth $dir
$process = @(Get-HelperProcess $dir)
$addresses = @(Get-NetTCPConnection -State Listen -LocalPort $config.port -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalAddress -Unique)
$private = $addresses.Count -eq 1 -and $addresses[0] -eq '127.0.0.1'
if ($health -and $process.Count -eq 1 -and $process[0].ProcessId -eq $health.pid -and $private) {
  $memory = [math]::Round((Get-Process -Id $health.pid).WorkingSet64 / 1MB)
  "HEALTHY | port $($config.port), this machine only | mode $($health.mode) | signed in: $($health.signedIn) | up $($health.uptimeSeconds)s | RAM $memory MB"
  exit 0
}
"NOT HEALTHY | port $($config.port) | processes: $($process.Count) | answering: $([bool]$health) | listening on: $($addresses -join ', ') | log: $dir\data\helper.log"
exit 1
