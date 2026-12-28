param([Parameter(Mandatory=$true)][string]$KitDir)
$ErrorActionPreference = 'Stop'
. (Join-Path $KitDir 'common.ps1')
$kitVersion = (Get-Content -LiteralPath (Join-Path $KitDir 'kit.json') -Raw | ConvertFrom-Json).version
$node=(Get-Command node.exe -ErrorAction Stop).Source
function Get-FreePort { $s=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0);$s.Start();$p=([Net.IPEndPoint]$s.LocalEndpoint).Port;$s.Stop();$p }
foreach($case in @(@{delay=4;slow=$false},@{delay=12;slow=$false},@{delay=22;slow=$true})){
  $delay=[int]$case.delay;$slow=[bool]$case.slow
  $fixture=Join-Path $env:TEMP ('xau-health-test-' + [guid]::NewGuid().ToString('N'));$data=Join-Path $fixture 'data';$app=Join-Path $fixture 'app';$scripts=Join-Path $fixture 'scripts'
  New-Item -ItemType Directory -Force -Path $data,$app,$scripts | Out-Null
  Copy-Item -LiteralPath (Join-Path $KitDir 'kit.json') -Destination (Join-Path $scripts 'kit.json')
  $port=Get-FreePort;Write-JsonFile (Join-Path $data 'config.json') ([pscustomobject]@{port=$port;mode='codex';account='health-test@example.invalid';tailscale=[pscustomobject]@{host='test.invalid';owner='health-test@example.invalid'}})
  $server=@"
import http from 'node:http';const port=Number(process.argv[2]);let n=0;http.createServer((q,r)=>{const requestNo=++n;const wait=${delay}===22?22:(requestNo===1?${delay}:0);setTimeout(()=>{const b=JSON.stringify({ok:true,service:'xauusd-tv-codex-helper',version:'${kitVersion}',pid:process.pid,mode:'codex',configuredModelId:'gpt-6.2-sol',configuredEffort:'high',verificationScope:'config_default',authType:'chatgpt_oauth',accountLocked:true,accountVerified:true,ready:true});r.writeHead(200,{'Content-Length':Buffer.byteLength(b)}).end(b)},wait*1000)}).listen(port,'127.0.0.1');
"@
  $serverFile=Join-Path $app 'delayed-health.mjs';[IO.File]::WriteAllText($serverFile,$server,[Text.UTF8Encoding]::new($false))
  $proc=$null
  try {
    $proc=Start-Process -FilePath $node -ArgumentList @($serverFile,[string]$port) -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $fixture 'stdout.txt') -RedirectStandardError (Join-Path $fixture 'stderr.txt')
    Start-Sleep -Milliseconds 750
    $global:MockPid=$proc.Id;$global:MockExe=Join-Path $fixture 'runtime\node.exe';$global:MockCmd=Join-Path $fixture 'app\helper.mjs';$global:LaunchCalls=0
    function global:Get-CimInstance { param($ClassName,$Filter);if($ClassName -eq 'Win32_Process' -and $global:MockPid){[pscustomobject]@{ProcessId=$global:MockPid;ExecutablePath=$global:MockExe;CommandLine=$global:MockCmd}} }
    function global:Get-NetTCPConnection { param($State,$LocalPort);[pscustomobject]@{LocalAddress='127.0.0.1';OwningProcess=$global:MockPid;State='Listen';LocalPort=$LocalPort} }
    function global:Invoke-CimMethod { $global:LaunchCalls++;[pscustomobject]@{ReturnValue=0;ProcessId=654321} }
    $verifyText=& (Join-Path $KitDir 'verify-vps.ps1') -InstallDir $fixture | Out-String
    $verifyExit=$LASTEXITCODE
    $verify=$verifyText|ConvertFrom-Json
    if($slow){
      if($verifyExit -ne 1 -or -not $verify.running -or $verify.healthResponded -or $verify.processState -ne 'slow' -or $verify.verificationScope -ne 'health_timeout_process_and_port_verified' -or $verify.code -ne 'health_timeout_process_and_port_verified'){throw "Slow /health verify misclassified: exit=$verifyExit json=$verifyText"}
      $output=& (Join-Path $KitDir 'start.ps1') -InstallDir $fixture -Mode codex | Out-String
      if($output -notmatch 'HELPER_RUNNING_HEALTH_SLOW' -or $global:LaunchCalls -ne 0){throw "Slow health caused a duplicate launch: $output"}
      "PASS verify timeout delay=${delay}s | running=true | healthResponded=false | state=slow | exit=$verifyExit | duplicateLaunches=0"
    } else {
      if($verifyExit -ne 0 -or -not $verify.running -or -not $verify.healthResponded -or $verify.healthState -ne 'responding' -or $verify.version -ne $kitVersion){throw "Healthy /health verify failed: exit=$verifyExit json=$verifyText"}
      $output=& (Join-Path $KitDir 'start.ps1') -InstallDir $fixture -Mode codex | Out-String
      if($output -notmatch 'Already running' -or $global:LaunchCalls -ne 0){throw "Delay $delay opened another process: $output"}
      $health=& (Join-Path $KitDir 'health.ps1') -InstallDir $fixture | Out-String
      if($LASTEXITCODE -ne 0 -or $health -notmatch 'HEALTHY'){throw "Delay $delay health check failed: $health"}
      "PASS verify delay=${delay}s | running=true | healthResponded=true | exit=$verifyExit | duplicateLaunches=0"
    }
  } finally {
    if($proc -and -not $proc.HasExited){Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue}
    Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction SilentlyContinue
  }
}
'PASS stopped-process classification is covered by real start/stop in codex-vps-kit-install.ps1'
