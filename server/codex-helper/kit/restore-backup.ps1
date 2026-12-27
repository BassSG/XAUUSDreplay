param([string]$InstallDir, [Parameter(Mandatory=$true)][string]$BackupDir)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = $DefaultInstallDir }
$dir = Get-InstalledDir $InstallDir
$backup = [IO.Path]::GetFullPath($BackupDir)
$allowed = [IO.Path]::GetFullPath((Join-Path $dir 'data\backups'))
if (-not $backup.StartsWith($allowed, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath (Join-Path $backup 'scripts\kit.json'))) { throw 'BackupDir must be a verified backup under data\backups.' }
if (Get-HelperProcess $dir) { throw 'Stop the helper before restoring. This script never terminates it.' }
foreach ($name in 'app','scripts') {
  $target = Join-Path $dir $name
  if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
  Copy-Item -LiteralPath (Join-Path $backup $name) -Destination $dir -Recurse -Force
}
foreach ($name in 'config.json','runtime-settings.json') {
  $source = Join-Path $backup $name
  if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination (Join-Path $dir "data\$name") -Force }
  elseif ($name -eq 'runtime-settings.json') { Remove-Item -LiteralPath (Join-Path $dir "data\$name") -Force -ErrorAction SilentlyContinue }
}
'Restored the selected program backup and its settings. Start manually after checking its version.'
