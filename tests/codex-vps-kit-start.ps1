# start.ps1 must tell "still running without its port" from "did not start". Uses a fake helper on a free loopback port only.
param([Parameter(Mandatory=$true)][string]$Zip,[Parameter(Mandatory=$true)][string]$NodeExe)
$ErrorActionPreference = 'Stop'
$root=Join-Path $env:TEMP ('xau-start-test-' + [guid]::NewGuid().ToString('N'))
function New-Fixture([string]$Name,[string]$Helper) {
  $dir=Join-Path $root $Name;New-Item -ItemType Directory -Force -Path $dir | Out-Null
  Expand-Archive -LiteralPath $Zip -DestinationPath $dir
  New-Item -ItemType Directory -Force -Path (Join-Path $dir 'runtime'),(Join-Path $dir 'data') | Out-Null
  Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $dir 'runtime\node.exe')
  $s=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0);$s.Start();$port=([Net.IPEndPoint]$s.LocalEndpoint).Port;$s.Stop()
  [IO.File]::WriteAllText((Join-Path $dir 'data\config.json'),(@{port=$port;mode='mock';account='';tailscale=@{host='';owner=''}}|ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
  [IO.File]::WriteAllText((Join-Path $dir 'app\helper.mjs'),$Helper.Replace('__PORT__',[string]$port),[Text.UTF8Encoding]::new($false))
  $dir
}
function Get-Failure([string]$Dir) { try { $null=& (Join-Path $Dir 'scripts\start.ps1') -InstallDir $Dir -Mode mock;'' } catch { $_.Exception.Message } }
function Assert([bool]$Ok,[string]$Message) { if(-not $Ok){throw $Message} }
$late=$dead=$null
try {
  # Opens its port after 40 seconds, past the 25-second budget, and ignores the stop file.
  $late=New-Fixture 'late' "import http from 'node:http';setTimeout(()=>http.createServer((q,r)=>r.end(JSON.stringify({ok:true,service:'xauusd-tv-codex-helper',version:'0.6.1',pid:process.pid,mode:'mock'}))).listen(__PORT__,'127.0.0.1'),40000);"
  . (Join-Path $late 'scripts\common.ps1')
  $first=Get-Failure $late;$alive=@(Get-HelperProcess $late)
  Assert ($alive.Count -eq 1) "Expected the fake helper to be alive, found $($alive.Count)"
  Assert ($first -match 'HELPER_NO_PORT' -and $first -match "process $($alive[0].ProcessId) " -and $first -match 'stop\.ps1' -and $first -notmatch 'did not start') "start.ps1 misreported a live helper: $first"
  $health=& (Join-Path $late 'scripts\health.ps1') -InstallDir $late | Out-String
  Assert ($LASTEXITCODE -eq 1 -and $health -match 'HELPER_NO_PORT' -and $health -notmatch 'NOT RUNNING') "health.ps1 misreported a live helper: $health"
  $second=Get-Failure $late
  Assert ($second -match 'HELPER_NO_PORT' -and @(Get-HelperProcess $late).Count -eq 1) "Second start gave no way forward or launched again: $second"
  'PASS alive without port | start, health and second start all say HELPER_NO_PORT | duplicateLaunches=0'
  $port=(Read-JsonFile (Join-Path $late 'data\config.json')).port
  for($i=0;$i -lt 60 -and -not (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue);$i++){Start-Sleep -Milliseconds 500}
  $third=& (Join-Path $late 'scripts\start.ps1') -InstallDir $late -Mode mock | Out-String
  Assert ($third -match 'Already running' -and @(Get-HelperProcess $late)[0].ProcessId -eq $alive[0].ProcessId) "A late helper was not recognised: $third"
  'PASS late port | the same process is accepted once its port opens'
  $null=& (Join-Path $late 'scripts\stop.ps1') -InstallDir $late
  Assert (-not (Get-HelperProcess $late)) 'stop.ps1 left the helper running'
  'PASS stop.ps1 ends a helper that does not answer'
  $dead=New-Fixture 'dead' 'process.exit(1);'
  $gone=Get-Failure $dead
  Assert ($gone -match 'It did not start' -and -not (Get-HelperProcess $dead)) "A helper that exited was misreported: $gone"
  'PASS exited helper | It did not start'
} finally {
  foreach($dir in $late,$dead){ if($dir){ Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -eq (Join-Path $dir 'runtime\node.exe') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } } }
  Start-Sleep -Milliseconds 500;Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
