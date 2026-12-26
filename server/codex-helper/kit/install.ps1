# Installs into one folder. Does not touch PATH, services, the firewall or an existing Node.
param([string]$InstallDir, [int]$Port, [string]$NodeExe, [string]$Account)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = $DefaultInstallDir }
$kit = Get-Kit
$dir = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
$source = Split-Path $PSScriptRoot
if ($dir -eq $source) { throw 'Run install.ps1 from the unpacked kit, not from the installed folder' }
if ($dir -match '[''"*?\[\]]' -or $dir.Split('\').Count -lt 3) { throw "Choose a folder such as $DefaultInstallDir" }
$exists = Test-Path -LiteralPath $dir
if ($exists -and (Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1)) {
  $null = Get-InstalledDir $dir
  if (Get-HelperProcess $dir) { throw 'The helper is running. Run stop.ps1 first' }
}
$config = Read-JsonFile (Join-Path $dir 'data\config.json')
if ($Port) {
  if (-not (Test-PortFree $Port)) { throw "Port $Port is in use or reserved" }
} elseif ($config) { $Port = $config.port
} else {
  $Port = $kit.ports[0]..$kit.ports[1] | Where-Object { Test-PortFree $_ } | Select-Object -First 1
  if (-not $Port) { throw "No free port in $($kit.ports[0])-$($kit.ports[1])" }
}

$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$null = New-Item -ItemType Directory -Force -Path $dir
# Owner, SYSTEM and Administrators only. The data folder, which will hold the sign-in, drops Administrators too.
& icacls.exe $dir /inheritance:r /grant:r "*${user}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /Q | Out-Null
if ($LASTEXITCODE) { throw 'Could not lock the folder' }
foreach ($name in 'app', 'runtime', 'scripts', 'data') { $null = New-Item -ItemType Directory -Force -Path (Join-Path $dir $name) }
& icacls.exe (Join-Path $dir 'data') /inheritance:r /grant:r "*${user}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' /Q | Out-Null
if ($LASTEXITCODE) { throw 'Could not lock the data folder' }

# Written first, so a half-finished install can be repeated or removed.
Copy-Item -Path (Join-Path $PSScriptRoot '*') -Destination (Join-Path $dir 'scripts') -Force
Copy-Item -Path (Join-Path $source 'app\*') -Destination (Join-Path $dir 'app') -Force
Copy-Item -Path (Join-Path $source 'README.md'), (Join-Path $source 'LICENSE') -Destination $dir -Force

$node = Join-Path $dir 'runtime\node.exe'
if (-not (Test-Path -LiteralPath $node) -or (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash -ne $kit.node.sha256) {
  $download = "$node.download"
  if ($NodeExe) { Copy-Item -LiteralPath $NodeExe -Destination $download -Force }
  else {
    "Downloading Node $($kit.node.version) from nodejs.org ..."
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing -Uri $kit.node.url -OutFile $download
  }
  if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $kit.node.sha256) {
    Remove-Item -LiteralPath $download -Force
    throw 'node.exe is not the expected file. Nothing was started'
  }
  Move-Item -LiteralPath $download -Destination $node -Force
}
if ($config) { $config.port = $Port } else {
  # Tailscale stays closed while either value is empty.
  $config = [pscustomobject]@{ port = $Port; mode = 'mock'; tailscale = [ordered]@{ host = ''; owner = '' } }
}
# The one ChatGPT account allowed to answer. -Account, or account.txt beside this kit; empty allows any.
$accountFile = Join-Path $source 'account.txt'
if (-not $Account -and (Test-Path -LiteralPath $accountFile)) { $Account = [IO.File]::ReadAllText($accountFile).Trim() }
if ($Account) { $config | Add-Member -NotePropertyName account -NotePropertyValue $Account -Force }
Write-JsonFile (Join-Path $dir 'data\config.json') $config
"Installed $($kit.version) in $dir | port $Port (this machine only) | not started"
