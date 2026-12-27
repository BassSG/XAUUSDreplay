param([string]$InstallDir, [string]$CodexHome, [string]$CodexSqliteHome, [string]$CodexCliPath, [string]$PathPrefix, [string]$NodeImportPath)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = $DefaultInstallDir }
$dir = Get-InstalledDir $InstallDir
$existing = Get-RuntimeSettings $dir
$settings = [ordered]@{ schemaVersion=1 }
foreach ($key in 'CodexHome','CodexSqliteHome','CodexCliPath','PathPrefix','NodeImportPath') {
  $value = Get-Variable -Name $key -ValueOnly
  $prop = $key.Substring(0,1).ToLower() + $key.Substring(1)
  if ($value) { $settings[$prop] = [IO.Path]::GetFullPath($value) } elseif ($existing.$prop) { $settings[$prop] = $existing.$prop }
}
if ($settings.codexHome -and -not (Test-Path -LiteralPath $settings.codexHome -PathType Container)) { throw 'CODEX_HOME must already exist. No folder was created; check the path without changing the Codex profile.' }
if ($settings.codexSqliteHome -and -not (Test-Path -LiteralPath $settings.codexSqliteHome -PathType Container)) { throw 'CODEX_SQLITE_HOME must already exist. Create or select its intended helper data folder first.' }
if ($settings.codexCliPath -and -not (Test-Path -LiteralPath $settings.codexCliPath -PathType Leaf)) { throw 'Codex CLI path does not exist.' }
if ($settings.nodeImportPath -and -not (Test-Path -LiteralPath $settings.nodeImportPath -PathType Leaf)) { throw 'Node import module path does not exist.' }
Write-JsonFile (Join-Path $dir 'data\runtime-settings.json') $settings
'Saved process-local Codex settings. Restart the helper to apply. Global Windows environment and PATH were not changed.'
