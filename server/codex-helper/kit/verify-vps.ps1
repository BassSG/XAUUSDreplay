# Read-only verification of version, configured model/effort, OAuth authType, account lock/verification,
# loopback isolation, and Tailscale configuration. Never prints emails or secrets.
# Exit code 0 ONLY when EVERY requirement passes.
param([string]$InstallDir)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = if (Test-Path (Join-Path (Split-Path $PSScriptRoot) 'data')) { Split-Path $PSScriptRoot } else { $DefaultInstallDir } }
$dir = Get-InstalledDir $InstallDir
$kit = Get-Kit
$config = Read-JsonFile (Join-Path $dir 'data\config.json')
$state = Get-HelperState $dir
$health = $state.health
$addresses = @(Get-NetTCPConnection -State Listen -LocalPort $config.port -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalAddress -Unique)
$tsConfigured = [bool]($config.tailscale -and $config.tailscale.host -and $config.tailscale.host.Trim() -and $config.tailscale.owner -and $config.tailscale.owner.Trim())
$accConfigured = [bool]($config.account -and $config.account.Trim())
$result = [ordered]@{
  expectedVersion = $kit.version
  version = if ($health) { $health.version } else { $null }
  running = [bool]$state.ownsPort
  healthResponded = [bool]$health
  healthState = if ($health) { 'responding' } elseif ($state.state -eq 'slow') { 'slow_or_timeout' } else { 'not_running' }
  processState = $state.state
  mode = if ($health) { $health.mode } else { $config.mode }
  port = $config.port
  loopbackOnly = ($addresses.Count -eq 1 -and $addresses[0] -eq '127.0.0.1')
  configuredModelId = if ($health) { $health.configuredModelId } else { $null }
  configuredEffort = if ($health) { $health.configuredEffort } else { $null }
  verificationScope = if ($health) { $health.verificationScope } elseif ($state.state -eq 'slow') { 'health_timeout_process_and_port_verified' } else { 'not_running' }
  authType = if ($health) { $health.authType } else { $null }
  accountConfigured = $accConfigured
  accountLocked = if ($health) { [bool]$health.accountLocked } else { $false }
  accountVerified = if ($health) { [bool]$health.accountVerified } else { $false }
  tailscaleConfigured = $tsConfigured
  ready = if ($health) { [bool]$health.ready } else { $false }
  code = if ($health) { $health.code } elseif ($state.state -eq 'slow') { 'health_timeout_process_and_port_verified' } else { 'not_running_process_or_port_missing' }
}
$result | ConvertTo-Json
$ok = (
  $result.running -and
  $result.version -eq $kit.version -and
  $result.loopbackOnly -and
  $result.mode -eq 'codex' -and
  $result.configuredModelId -eq 'gpt-6.2-sol' -and
  $result.configuredEffort -eq 'high' -and
  $result.authType -eq 'chatgpt_oauth' -and
  $result.accountConfigured -and
  $result.accountLocked -and
  $result.accountVerified -and
  $result.tailscaleConfigured -and
  $result.ready
)
if ($ok) { exit 0 }
exit 1
