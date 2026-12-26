# Removes only the folders this kit made. Keeps a saved sign-in unless -RemoveLogin is given.
param([string]$InstallDir, [switch]$RemoveLogin)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $InstallDir) { $InstallDir = if (Test-Path (Join-Path (Split-Path $PSScriptRoot) 'data')) { Split-Path $PSScriptRoot } else { $DefaultInstallDir } }
$dir = Get-InstalledDir $InstallDir
$login = Read-JsonFile (Join-Path $dir 'data\credentials.json')
if ($login.refresh_token -and -not $RemoveLogin) { throw 'Still signed in to ChatGPT. Sign out on the helper page first, or add -RemoveLogin' }
& (Join-Path $PSScriptRoot 'stop.ps1') -InstallDir $dir
Set-Location $env:TEMP
[Environment]::CurrentDirectory = $env:TEMP
foreach ($name in 'app', 'runtime', 'data', 'scripts') {
  $folder = Join-Path $dir $name
  if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
}
foreach ($name in 'README.md', 'LICENSE') { $file = Join-Path $dir $name; if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force } }
if (Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1) { "Removed. Other files are still in $dir" }
else { Remove-Item -LiteralPath $dir -Force; 'Removed' }
