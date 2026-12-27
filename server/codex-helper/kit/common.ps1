# Shared by the other scripts. PowerShell 5.1, plain ASCII so any console can show it.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$DefaultInstallDir = 'C:\XAUUSD.TV\codex-helper'

function Read-JsonFile([string]$Path) {
  if (Test-Path -LiteralPath $Path) { [IO.File]::ReadAllText($Path) | ConvertFrom-Json }
}
function Write-JsonFile([string]$Path, $Value) {
  [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
}
function Get-Kit { Read-JsonFile (Join-Path $PSScriptRoot 'kit.json') }

# Every listener counts, also one on another address, so the price feed ports can never be shared.
function Test-PortFree([int]$Port) {
  if ((Get-Kit).reservedPorts -contains $Port) { return $false }
  if (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) { return $false }
  $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
  try { $listener.ExclusiveAddressUse = $true; $listener.Start(); $true } catch { $false } finally { $listener.Stop() }
}

function Get-InstalledDir([string]$InstallDir) {
  $full = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
  $marker = Read-JsonFile (Join-Path $full 'scripts\kit.json')
  if (-not $marker -or $marker.product -ne (Get-Kit).product) { throw "Not installed in $full" }
  $full
}

# Only a process that runs our own node.exe with our own data folder is ours.
function Get-HelperProcess([string]$Dir) {
  $node = Join-Path $Dir 'runtime\node.exe'
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.ExecutablePath -eq $node -and $_.CommandLine -like "*$Dir\app\helper.mjs*" }
}

function Get-HelperHealth([string]$Dir, [int]$TimeoutMilliseconds = 15000) {
  $config = Read-JsonFile (Join-Path $Dir 'data\config.json')
  try {
    $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:$($config.port)/health")
    $request.Proxy = $null
    $request.Timeout = [math]::Max(1, $TimeoutMilliseconds)
    $request.ReadWriteTimeout = [math]::Max(1, $TimeoutMilliseconds)
    $response = $request.GetResponse()
    try { $health = [IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd() | ConvertFrom-Json } finally { $response.Close() }
    if ($health.ok -and $health.service -eq (Get-Kit).product) { $health }
  } catch { }
}

function Get-HelperState([string]$Dir) {
  $config = Read-JsonFile (Join-Path $Dir 'data\config.json')
  if (-not $config -or -not $config.port) { return [pscustomobject]@{ state='stopped'; health=$null; processes=@(); ownsPort=$false } }
  $processes = @(Get-HelperProcess $Dir)
  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $config.port -ErrorAction SilentlyContinue)
  $owners = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
  $own = @($processes | Where-Object { $owners -contains $_.ProcessId })
  if ($processes.Count -eq 0 -or $own.Count -eq 0) { return [pscustomobject]@{ state='stopped'; health=$null; processes=$processes; ownsPort=$false } }
  $health = Get-HelperHealth $Dir
  if ($health -and $own.ProcessId -eq $health.pid) { return [pscustomobject]@{ state='healthy'; health=$health; processes=$processes; ownsPort=$true } }
  [pscustomobject]@{ state='slow'; health=$null; processes=$processes; ownsPort=$true }
}

function Get-NoPortMessage([string]$Dir, [int]$HelperPid, [int]$Port) {
  "HELPER_NO_PORT | helper process $HelperPid is running but has not opened port $Port, so it is not ready. No second process was started. Run health.ps1 again in a minute; if it still says HELPER_NO_PORT, run stop.ps1 and then start.ps1. Log: $Dir\data\helper.log"
}

function Get-RuntimeSettings([string]$Dir) {
  $path = Join-Path $Dir 'data\runtime-settings.json'
  if (-not (Test-Path -LiteralPath $path)) { return [pscustomobject]@{} }
  try { $s = Read-JsonFile $path } catch { throw 'Invalid data\runtime-settings.json. Repair or move it aside only after a manual backup.' }
  if (-not $s -or $s.schemaVersion -ne 1) { throw 'Unsupported data\runtime-settings.json schema. Do not overwrite it; back it up and repair it manually.' }
  foreach ($key in 'codexHome','codexSqliteHome','codexCliPath','nodeImportPath','pathPrefix') {
    if ($s.$key -and (([string]$s.$key).Contains([char]10) -or ([string]$s.$key).Contains([char]13))) { throw "Invalid newline in runtime setting $key" }
  }
  $s
}
