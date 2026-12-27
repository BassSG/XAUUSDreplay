# Installs into one folder. Does not touch PATH, services, the firewall or an existing Node.
param([string]$InstallDir, [int]$Port, [string]$NodeExe, [string]$Account, [string]$TailscaleHost, [string]$TailscaleOwner)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = $DefaultInstallDir }
$kit = Get-Kit
$dir = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
$source = Split-Path $PSScriptRoot
if ($dir -eq $source) { throw 'Run install.ps1 from the unpacked kit, not from the installed folder' }
if ($dir -match '[''"*?\[\]]' -or $dir.Split('\').Count -lt 3) { throw "Choose a folder such as $DefaultInstallDir" }
$exists = Test-Path -LiteralPath $dir
$backup = $null
$envFile = Join-Path $dir 'app\env.mjs'
$preserveEnv = $exists -and (Test-Path -LiteralPath $envFile -PathType Leaf)
$settingsPath = Join-Path $dir 'data\runtime-settings.json'
$config = Read-JsonFile (Join-Path $dir 'data\config.json')
if ($config -and (-not $config.port -or -not $config.mode)) { throw 'Existing data\config.json is not a recognized helper config. Back it up and repair it manually before install.' }
if ($exists -and (Test-Path -LiteralPath $settingsPath)) { $null = Get-RuntimeSettings $dir }

# Preflight the complete known EBot layout before creating a backup or writing any files.
# Do not parse env.mjs and never inspect CODEX_HOME or its contents.
if ($preserveEnv) {
  $launchDir = Join-Path $dir 'codex-launch'
  $cli = Join-Path $launchDir 'node_modules\@openai\codex\bin\codex.js'
  $codexDir = Join-Path $dir 'codex'
  if (-not (Test-Path -LiteralPath $launchDir -PathType Container) -or
      -not (Test-Path -LiteralPath $cli -PathType Leaf) -or
      -not (Test-Path -LiteralPath $codexDir -PathType Container) -or
      -not (Get-ChildItem -LiteralPath $codexDir -Force -ErrorAction Stop | Select-Object -First 1)) {
    throw 'Custom app\env.mjs found but the expected codex, codex-launch, or codex.js layout is incomplete. Nothing was modified; inspect the layout and configure runtime-settings.json manually.'
  }
}
if ($exists -and (Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1)) {
  $null = Get-InstalledDir $dir
  if (Get-HelperProcess $dir) { throw 'The helper is running. Run stop.ps1 first' }
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
  $backup = Join-Path $dir "data\backups\$stamp"
  $null = New-Item -ItemType Directory -Force -Path $backup
  foreach ($name in 'app','scripts','README.md','LICENSE') {
    $item = Join-Path $dir $name
    if (Test-Path -LiteralPath $item) { Copy-Item -LiteralPath $item -Destination $backup -Recurse -Force }
  }
  foreach ($name in 'config.json','runtime-settings.json') {
    $item = Join-Path $dir "data\$name"
    if (Test-Path -LiteralPath $item) { Copy-Item -LiteralPath $item -Destination $backup -Force }
  }
  "Backup created: $backup"
}
if ($preserveEnv -and -not (Test-Path -LiteralPath $settingsPath)) {
  # EBot's preserved launcher sets CODEX_HOME and CODEX_SQLITE_HOME itself. Leave both
  # unset here so the helper does not replace values the launcher supplies.
  $settings = [ordered]@{ schemaVersion=1; codexCliPath=$cli; pathPrefix=$launchDir; nodeImportPath=$envFile }
  Write-JsonFile $settingsPath $settings
}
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
if ($preserveEnv -and $backup) { Copy-Item -LiteralPath (Join-Path $backup 'app\env.mjs') -Destination (Join-Path $dir 'app\env.mjs') -Force }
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
# The one ChatGPT account allowed to answer. Configured on VPS at install time; never shipped in the ZIP.
if ($Account) { $config | Add-Member -NotePropertyName account -NotePropertyValue $Account.Trim() -Force }
if ($TailscaleHost) {
  if (-not $config.tailscale) { $config | Add-Member -NotePropertyName tailscale -NotePropertyValue ([ordered]@{ host = ''; owner = '' }) -Force }
  $config.tailscale.host = $TailscaleHost.Trim().ToLower()
}
if ($TailscaleOwner) {
  if (-not $config.tailscale) { $config | Add-Member -NotePropertyName tailscale -NotePropertyValue ([ordered]@{ host = ''; owner = '' }) -Force }
  $config.tailscale.owner = $TailscaleOwner.Trim().ToLower()
}
Write-JsonFile (Join-Path $dir 'data\config.json') $config
"Installed $($kit.version) in $dir | port $Port (this machine only) | not started"
