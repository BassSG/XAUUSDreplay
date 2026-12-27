# Configures VPS account lock and Tailscale Serve identity in data\config.json. Stop the helper first.
param([string]$InstallDir, [string]$Account, [string]$TailscaleHost, [string]$TailscaleOwner)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = if (Test-Path (Join-Path (Split-Path $PSScriptRoot) 'data')) { Split-Path $PSScriptRoot } else { $DefaultInstallDir } }
$dir = Get-InstalledDir $InstallDir
if (Get-HelperProcess $dir) { throw 'The helper is running. Run stop.ps1 first' }
$configFile = Join-Path $dir 'data\config.json'
$config = Read-JsonFile $configFile
if (-not $config) { throw 'Install did not finish. Run install.ps1 again' }
if (-not $config.tailscale) { $config | Add-Member -NotePropertyName tailscale -NotePropertyValue ([ordered]@{ host = ''; owner = '' }) -Force }
if ($Account) { $config | Add-Member -NotePropertyName account -NotePropertyValue $Account.Trim() -Force }
if ($TailscaleHost) { $config.tailscale.host = $TailscaleHost.Trim().ToLower() }
if ($TailscaleOwner) { $config.tailscale.owner = $TailscaleOwner.Trim().ToLower() }
Write-JsonFile $configFile $config
$accSet = [bool]($config.account -and $config.account.Trim())
$tsSet = [bool]($config.tailscale.host -and $config.tailscale.owner)
"Updated config.json | accountConfigured=$accSet | tailscaleConfigured=$tsSet (values not printed)"
