# Starts the helper. -Mode codex asks the Codex CLI signed in with ChatGPT; -Mode live uses the helper's own sign-in; mock never uses the network.
param([string]$InstallDir, [ValidateSet('mock', 'codex', 'live')][string]$Mode)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = if (Test-Path (Join-Path (Split-Path $PSScriptRoot) 'data')) { Split-Path $PSScriptRoot } else { $DefaultInstallDir } }
$dir = Get-InstalledDir $InstallDir
$configFile = Join-Path $dir 'data\config.json'
$config = Read-JsonFile $configFile
if (-not $config) { throw 'Install did not finish. Run install.ps1 again' }
if (Get-HelperProcess $dir) {
  $health = Get-HelperHealth $dir
  if ($Mode -and $health.mode -ne $Mode) { throw 'Already running in another mode. Run stop.ps1 first' }
  if (-not $health) { throw 'Running but not answering. Run stop.ps1, then start.ps1' }
  "Already running: http://127.0.0.1:$($config.port)/ ($($health.mode))"
  return
}
if (-not (Test-PortFree $config.port)) { throw "Port $($config.port) is used by another program. Nothing was started. Run install.ps1 -Port <free port>" }
if ($Mode -and $config.mode -ne $Mode) { $config.mode = $Mode; Write-JsonFile $configFile $config }

# Created by Windows itself, so it goes on after this window closes.
$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
  CommandLine = "`"$dir\runtime\node.exe`" `"$dir\app\helper.mjs`" `"$dir\data`""; CurrentDirectory = "$dir\app"; ProcessStartupInformation = $startup
}
if ($result.ReturnValue -ne 0) { throw "Windows could not start it (code $($result.ReturnValue))" }
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 250
  $health = Get-HelperHealth $dir
  if ($health -and $health.pid -eq $result.ProcessId) { "Started: http://127.0.0.1:$($config.port)/ ($($health.mode)) | pid $($health.pid)"; return }
  if (-not (Get-Process -Id $result.ProcessId -ErrorAction SilentlyContinue)) { break }
}
throw "It did not start. See $dir\data\helper.log"
