# Starts the helper. -Mode codex asks the Codex CLI signed in with ChatGPT; -Mode live uses the helper's own sign-in; mock never uses the network.
param([string]$InstallDir, [ValidateSet('mock', 'codex', 'live')][string]$Mode)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = if (Test-Path (Join-Path (Split-Path $PSScriptRoot) 'data')) { Split-Path $PSScriptRoot } else { $DefaultInstallDir } }
$dir = Get-InstalledDir $InstallDir
$configFile = Join-Path $dir 'data\config.json'
$config = Read-JsonFile $configFile
if (-not $config) { throw 'Install did not finish. Run install.ps1 again' }
if (Get-HelperProcess $dir) {
  $state = Get-HelperState $dir
  if ($state.state -eq 'healthy') {
    if ($Mode -and $state.health.mode -ne $Mode) { throw 'Already running in another mode. Run stop.ps1 first' }
    "Already running: http://127.0.0.1:$($config.port)/ ($($state.health.mode))"
  } elseif ($state.state -eq 'slow') {
    'HELPER_RUNNING_HEALTH_SLOW | process and configured port ownership verified; no second process started. Check again later.'
  } else { throw (Get-NoPortMessage $dir $state.processes[0].ProcessId $config.port) }
  return
}
if (-not (Test-PortFree $config.port)) { throw "Port $($config.port) is used by another program. Nothing was started. Run install.ps1 -Port <free port>" }
$settings = Get-RuntimeSettings $dir
if ($Mode -and $config.mode -ne $Mode) { $config.mode = $Mode; Write-JsonFile $configFile $config }

# Created by Windows itself, so it goes on after this window closes.
$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
$nodeImportUrl = if ($settings.nodeImportPath) { ([Uri][IO.Path]::GetFullPath($settings.nodeImportPath)).AbsoluteUri } else { $null }
$nodeArgs = if ($nodeImportUrl) { '--import "' + $nodeImportUrl + '" ' } else { '' }
$commandLine = '"' + $dir + '\runtime\node.exe" ' + $nodeArgs + '"' + $dir + '\app\helper.mjs" "' + $dir + '\data"'
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
  CommandLine = $commandLine; CurrentDirectory = "$dir\app"; ProcessStartupInformation = $startup
}
if ($result.ReturnValue -ne 0) { throw "Windows could not start it (code $($result.ReturnValue))" }
 $startupBudget = [TimeSpan]::FromSeconds(25)
 $startupClock = [Diagnostics.Stopwatch]::StartNew()
 while ($startupClock.Elapsed -lt $startupBudget) {
  $remainingMs = [int][math]::Floor(($startupBudget - $startupClock.Elapsed).TotalMilliseconds)
  if ($remainingMs -le 0) { break }
  Start-Sleep -Milliseconds ([math]::Min(250, $remainingMs))
  $remainingMs = [int][math]::Floor(($startupBudget - $startupClock.Elapsed).TotalMilliseconds)
  if ($remainingMs -le 0) { break }
  $health = Get-HelperHealth $dir ([math]::Min(15000, $remainingMs))
  if ($health -and $health.pid -eq $result.ProcessId) { "Started: http://127.0.0.1:$($config.port)/ ($($health.mode)) | pid $($health.pid)"; return }
  if (-not (Get-Process -Id $result.ProcessId -ErrorAction SilentlyContinue)) { break }
}
$processes = @(Get-HelperProcess $dir)
$listeners = @(Get-NetTCPConnection -State Listen -LocalPort $config.port -ErrorAction SilentlyContinue)
$ownsPort = @($listeners | Where-Object { $_.OwningProcess -eq $result.ProcessId }).Count -gt 0
if ($ownsPort -and $processes.ProcessId -contains $result.ProcessId) { 'HELPER_RUNNING_HEALTH_SLOW | process and configured port ownership verified within 25s startup budget; no second process started.'; return }
# Still alive without the port: slow or stuck. Say so and leave it alone; calling it "not started" makes the next start fail without a reason.
if ($processes.ProcessId -contains $result.ProcessId) { throw (Get-NoPortMessage $dir $result.ProcessId $config.port) }
throw "It did not start. See $dir\data\helper.log"
