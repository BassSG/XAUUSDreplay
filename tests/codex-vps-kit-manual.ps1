# Runs the manual's own Codex CLI upgrade and rollback commands in a throwaway install, with a fake npm.cmd. No network.
param([Parameter(Mandatory=$true)][string]$Manual,[Parameter(Mandatory=$true)][string]$Zip,[Parameter(Mandatory=$true)][string]$NodeExe)
$ErrorActionPreference='Stop'
$root=Join-Path $env:TEMP ('xau-manual-test-' + [guid]::NewGuid().ToString('N'));$dir=Join-Path $root 'codex-helper';$bin=Join-Path $root 'bin'
$text=[IO.File]::ReadAllText($Manual);$oldPath=$env:PATH;$here=Get-Location;$tick='```'
function Get-Block([string]$Name) {
  $m=[regex]::Match($text,"<!-- $Name -->\r?\n${tick}powershell\r?\n([\s\S]*?)$tick");if(-not $m.Success){throw "The manual has no $Name block"}
  $code=$m.Groups[1].Value.Replace('C:\XAUUSD.TV\codex-helper',$dir);if(-not $code.Contains($dir)){throw "$Name does not go to the install folder first"}
  $code
}
function Assert([bool]$Ok,[string]$Message) { if(-not $Ok){throw $Message} }
function Get-CodexVersion { (& (Join-Path $dir 'runtime\node.exe') (Join-Path $dir 'codex\node_modules\@openai\codex\bin\codex.js') --version | Out-String).Trim() }
try {
  New-Item -ItemType Directory -Force -Path $dir,$bin | Out-Null
  Expand-Archive -LiteralPath $Zip -DestinationPath $dir
  $cliDir=Join-Path $dir 'codex\node_modules\@openai\codex\bin';$launch=Join-Path $dir 'codex-launch'
  New-Item -ItemType Directory -Force -Path $cliDir,$launch,(Join-Path $dir 'runtime'),(Join-Path $dir 'data') | Out-Null
  Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $dir 'runtime\node.exe')
  [IO.File]::WriteAllText((Join-Path $cliDir 'codex.js'),"console.log('codex-cli 0.160.0')");[IO.File]::WriteAllText((Join-Path $launch 'keep.txt'),'launcher')
  $s=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0);$s.Start();$port=([Net.IPEndPoint]$s.LocalEndpoint).Port;$s.Stop()
  [IO.File]::WriteAllText((Join-Path $dir 'data\config.json'),(@{port=$port;mode='mock';account='';tailscale=@{host='';owner=''}}|ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
  # Fake npm: answers --version, and on install writes the new version into the given prefix.
  [IO.File]::WriteAllText((Join-Path $bin 'npm.cmd'),"@echo off`r`nif `"%~1`"==`"--version`" (echo 11.0.0& exit /b 0)`r`nif not `"%~4`"==`"@openai/codex@0.180.0`" exit /b 9`r`n> `"%~3\node_modules\@openai\codex\bin\codex.js`" echo console.log('codex-cli 0.180.0')`r`nexit /b 0`r`n",[Text.Encoding]::ASCII)
  $env:PATH="$bin;$env:PATH"
  . (Join-Path $dir 'scripts\common.ps1')
  $null=& (Join-Path $dir 'scripts\start.ps1') -InstallDir $dir -Mode mock
  Assert (@(Get-HelperProcess $dir).Count -eq 1) 'The test helper did not start'
  Set-Location $root
  $out=& ([scriptblock]::Create((Get-Block 'codex-upgrade'))) | Out-String
  Assert (-not (Get-HelperProcess $dir)) 'The upgrade commands left the helper running'
  Assert ((Get-CodexVersion) -match '0\.180\.0') "Upgrade failed: $out"
  $backup=[regex]::Match($out,'Backup: (\S+)').Groups[1].Value;Assert ([bool]$backup) "No backup name was shown: $out"
  'PASS manual upgrade | helper stopped first | 0.160.0 kept in a backup | 0.180.0 active'
  $null=& (Join-Path $dir 'scripts\start.ps1') -InstallDir $dir -Mode mock
  Set-Location $root
  $code=Get-Block 'codex-rollback';$filled=[regex]::Replace($code,"(?m)^\`$backup = '.*?'",{"`$backup = '$backup'"});Assert ($filled -ne $code) 'The rollback block has no $backup line to fill in'
  $out=& ([scriptblock]::Create($filled)) | Out-String
  Assert (-not (Get-HelperProcess $dir)) 'The rollback commands left the helper running'
  Assert ((Get-CodexVersion) -match '0\.160\.0') "Rollback failed: $out"
  Assert ((Get-Content (Join-Path $dir 'data\backups\codex-replaced-*\node_modules\@openai\codex\bin\codex.js') -Raw) -match '0\.180\.0') 'The replaced version was not kept'
  Assert ((Get-Content (Join-Path $launch 'keep.txt') -Raw) -eq 'launcher') 'codex-launch changed'
  'PASS manual rollback | helper stopped first | 0.160.0 active | 0.180.0 kept | codex-launch unchanged'
} finally {
  $env:PATH=$oldPath;Set-Location $here
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -eq (Join-Path $dir 'runtime\node.exe') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 500;Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
