# Generates a 10-minute single-use pairing code for one mobile/browser device. Plaintext code is never saved on disk.
param([string]$InstallDir, [string]$Label = 'Mobile')
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = if (Test-Path (Join-Path (Split-Path $PSScriptRoot) 'data')) { Split-Path $PSScriptRoot } else { $DefaultInstallDir } }
$dir = Get-InstalledDir $InstallDir
$node = Join-Path $dir 'runtime\node.exe'
$raw = & $node (Join-Path $dir 'app\devices.mjs') (Join-Path $dir 'data') pair $Label
if ($LASTEXITCODE -ne 0) { throw 'Could not create pairing code' }
$item = $raw | ConvertFrom-Json
$expires = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$item.expiresAt).ToLocalTime().ToString('yyyy-MM-dd HH:mm:ss')
"PAIRING CODE (one-time, expires $expires): $($item.code)"
"Label: $($item.label) | PairId: $($item.id)"
