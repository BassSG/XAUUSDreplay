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

function Get-HelperHealth([string]$Dir) {
  $config = Read-JsonFile (Join-Path $Dir 'data\config.json')
  try {
    $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:$($config.port)/health")
    $request.Proxy = $null
    $request.Timeout = 3000
    $response = $request.GetResponse()
    try { $health = [IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd() | ConvertFrom-Json } finally { $response.Close() }
    if ($health.ok -and $health.service -eq (Get-Kit).product) { $health }
  } catch { }
}
