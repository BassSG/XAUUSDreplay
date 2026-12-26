# Stops only this helper.
param([string]$InstallDir)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = if (Test-Path (Join-Path (Split-Path $PSScriptRoot) 'data')) { Split-Path $PSScriptRoot } else { $DefaultInstallDir } }
$dir = Get-InstalledDir $InstallDir
if (-not (Get-HelperProcess $dir)) { 'Not running'; return }
# The helper sees this file, finishes a token renewal in progress, and exits.
$stopFile = Join-Path $dir 'data\stop'
[IO.File]::WriteAllText($stopFile, '')
for ($i = 0; $i -lt 60 -and (Get-HelperProcess $dir); $i++) { Start-Sleep -Milliseconds 250 }
$left = @(Get-HelperProcess $dir)
if ($left) {
  # The whole tree, so a Codex run cannot be left behind.
  $left | ForEach-Object { & "$env:SystemRoot\System32\taskkill.exe" /PID $_.ProcessId /T /F | Out-Null }
  Start-Sleep -Milliseconds 500
  if (Get-HelperProcess $dir) { throw 'Could not stop it' }
}
if (Test-Path -LiteralPath $stopFile) { Remove-Item -LiteralPath $stopFile -Force }
if ($left) { 'Stopped (it did not answer, so it was ended)' } else { 'Stopped' }
