param([Parameter(Mandatory=$true)][string]$OldZip,[Parameter(Mandatory=$true)][string]$NewZip,[Parameter(Mandatory=$true)][string]$NodeExe)
$ErrorActionPreference = 'Stop'
function Get-FreePort { $s=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0);$s.Start();$p=([Net.IPEndPoint]$s.LocalEndpoint).Port;$s.Stop();$p }
function Get-Hash([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }
$root=Split-Path (Split-Path ([IO.Path]::GetFullPath($NewZip)));$fixture=Join-Path $root ('upgrade-simulation-' + [guid]::NewGuid().ToString('N'));$install=Join-Path $fixture 'installed-0.5.0';$new=Join-Path $fixture 'kit-new';New-Item -ItemType Directory -Force -Path $install,$new | Out-Null
Expand-Archive -LiteralPath $OldZip -DestinationPath $install
Expand-Archive -LiteralPath $NewZip -DestinationPath $new
$kit=Join-Path $new 'scripts';$expectedVersion=(Get-Content -LiteralPath (Join-Path $kit 'kit.json') -Raw|ConvertFrom-Json).version;$data=Join-Path $install 'data';$launch=Join-Path $install 'codex-launch';$codex=Join-Path $install 'codex';$cli=Join-Path $launch 'node_modules\@openai\codex\bin\codex.js';$envModule=Join-Path $install 'app\env.mjs';$sim=Join-Path $codex 'codex-sim.cjs';$capture=Join-Path $data 'codex-env-capture.json';$codexHome=Join-Path $codex 'isolated-home';$sqlite=Join-Path $data 'codex-state'
# Incomplete custom layouts must fail before changing even the old marker or env.mjs.
$preflight=Join-Path $fixture 'incomplete-layout';$preflightData=Join-Path $preflight 'data';New-Item -ItemType Directory -Force -Path $preflight | Out-Null;Expand-Archive -LiteralPath $OldZip -DestinationPath $preflight
$preflightEnv=Join-Path $preflight 'app\env.mjs';[IO.File]::WriteAllText($preflightEnv,"process.env.PATH = 'custom';`n",[Text.UTF8Encoding]::new($false));$preflightHash=Get-Hash $preflightEnv;$preflightMarker=Get-Hash (Join-Path $preflight 'scripts\kit.json');$preflightFailed=$false
try { & (Join-Path $kit 'install.ps1') -InstallDir $preflight -NodeExe $NodeExe } catch { $preflightFailed=$true }
if(-not $preflightFailed -or (Get-Hash $preflightEnv) -ne $preflightHash -or (Get-Hash (Join-Path $preflight 'scripts\kit.json')) -ne $preflightMarker -or (Test-Path (Join-Path $preflightData 'backups'))){throw 'Incomplete-layout preflight modified files or created a backup'}
New-Item -ItemType Directory -Force -Path $launch,$codex,$codexHome,$sqlite,(Split-Path $cli) | Out-Null
$packageJson=Join-Path (Split-Path (Split-Path (Split-Path $cli))) 'package.json';[IO.File]::WriteAllText($packageJson,'{"name":"@openai/codex","version":"test"}',[Text.UTF8Encoding]::new($false))
$launchLiteral=ConvertTo-Json -InputObject $launch -Compress
$envSource="process.env.PATH = $launchLiteral + ';' + process.env.PATH;`n"
[IO.File]::WriteAllText($envModule,$envSource,[Text.UTF8Encoding]::new($false))
$simSource=@'
const fs=require('node:fs');const readline=require('node:readline');fs.writeFileSync(process.env.XAU_TEST_CAPTURE,JSON.stringify({CODEX_HOME:process.env.CODEX_HOME,CODEX_SQLITE_HOME:process.env.CODEX_SQLITE_HOME,PATH:process.env.PATH}));const args=process.argv.slice(2);if(args[0]==='login'&&args[1]==='status'){if(process.env.XAU_TEST_DELAY_LOGIN==='1')setTimeout(()=>console.log('Logged in using ChatGPT'),20000);else console.log('Logged in using ChatGPT');process.exitCode=0;}else if(args[0]==='features'&&args[1]==='list'){process.exitCode=0;}else if(args[0]==='app-server'){const rl=readline.createInterface({input:process.stdin});rl.on('line',line=>{let m;try{m=JSON.parse(line)}catch{return}if(m.id===1)process.stdout.write(JSON.stringify({id:1,result:{}})+'\n');if(m.id===2)process.stdout.write(JSON.stringify({id:2,result:{account:{type:'chatgpt',email:'helper-test@example.invalid'}}})+'\n')})}else {console.log('codex-sim');}
'@
$homeLiteral=ConvertTo-Json -InputObject $codexHome -Compress;$sqliteLiteral=ConvertTo-Json -InputObject $sqlite -Compress;$captureLiteral=ConvertTo-Json -InputObject $capture -Compress;$simLiteral=ConvertTo-Json -InputObject $sim -Compress
$launchSource=@"
const cp=require('node:child_process');process.env.CODEX_HOME=$homeLiteral;process.env.CODEX_SQLITE_HOME=$sqliteLiteral;process.env.XAU_TEST_CAPTURE=$captureLiteral;const r=cp.spawnSync(process.execPath,[$simLiteral,...process.argv.slice(2)],{stdio:'inherit',env:process.env});process.exit(r.status??1);
"@
[IO.File]::WriteAllText($sim,$simSource,[Text.UTF8Encoding]::new($false));[IO.File]::WriteAllText($cli,$launchSource,[Text.UTF8Encoding]::new($false))
$envHash=Get-Hash $envModule;$cliHash=Get-Hash $cli;$simHash=Get-Hash $sim;$port=Get-FreePort
[IO.File]::WriteAllText((Join-Path $data 'config.json'),(@{port=$port;mode='codex';account='helper-test@example.invalid';tailscale=@{host='';owner=''}}|ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
& (Join-Path $kit 'install.ps1') -InstallDir $install -NodeExe $NodeExe
$backup=(Get-ChildItem (Join-Path $data 'backups') -Directory | Sort-Object Name | Select-Object -First 1).FullName
if(-not $backup -or (Get-Content (Join-Path $backup 'scripts\kit.json') -Raw|ConvertFrom-Json).version -ne '0.5.0'){throw '0.5.0 backup was not created before upgrade'}
$settingsPath=Join-Path $data 'runtime-settings.json';$settings=Get-Content -LiteralPath $settingsPath -Raw|ConvertFrom-Json
if($settings.codexHome -or $settings.codexSqliteHome){throw 'Migration must leave Codex homes unset when the preserved launcher sets them'}
foreach($pair in @(@('codexCliPath',$cli),@('pathPrefix',$launch),@('nodeImportPath',$envModule))){$actual=[string]$settings.PSObject.Properties.Item([string]$pair[0]).Value;if([IO.Path]::GetFullPath($actual) -ne [IO.Path]::GetFullPath($pair[1])){throw "Migrated setting $($pair[0]) mismatch"}}
if((Get-Hash $envModule) -ne $envHash -or (Get-Hash $cli) -ne $cliHash -or (Get-Hash $sim) -ne $simHash){throw 'Custom env/launcher/isolated Codex file hash changed during upgrade'}
# A missing profile path must be rejected, never created.
$missingHome=Join-Path $fixture 'must-not-be-created';$configure=Join-Path $install 'scripts\configure-runtime.ps1';$configureFailed=$false
try { & $configure -InstallDir $install -CodexHome $missingHome } catch { $configureFailed=$true }
if(-not $configureFailed -or (Test-Path $missingHome)){throw 'configure-runtime accepted or created a missing CODEX_HOME'}
# Start the real installed helper with the real start.ps1 and packaged Node.
& (Join-Path $install 'scripts\start.ps1') -InstallDir $install -Mode codex
$health=$null;for($i=0;$i -lt 10 -and -not $health;$i++){try{$health=Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 3}catch{Start-Sleep -Milliseconds 250}}
if(-not $health -or $health.version -ne $expectedVersion -or -not $health.ready){throw "Started helper did not return a ready $expectedVersion health response"}
for($i=0;$i -lt 20 -and -not (Test-Path $capture);$i++){Start-Sleep -Milliseconds 100}
$seen=Get-Content -LiteralPath $capture -Raw|ConvertFrom-Json
if([IO.Path]::GetFullPath($seen.CODEX_HOME) -ne [IO.Path]::GetFullPath($codexHome) -or [IO.Path]::GetFullPath($seen.CODEX_SQLITE_HOME) -ne [IO.Path]::GetFullPath($sqlite) -or -not $seen.PATH.StartsWith($launch,[StringComparison]::OrdinalIgnoreCase)){throw 'Simulated Codex did not receive launcher values and helper PATH'}
# Stop only the process started above; prove it exited before the repeated upgrade.
& (Join-Path $install 'scripts\stop.ps1') -InstallDir $install
. (Join-Path $install 'scripts\common.ps1')
if((Get-HelperProcess $install)){throw 'The helper test process is still running after stop.ps1'}
& (Join-Path $kit 'install.ps1') -InstallDir $install -NodeExe $NodeExe
$settingsAgain=Get-Content -LiteralPath $settingsPath -Raw|ConvertFrom-Json
if($settingsAgain.codexCliPath -ne $cli -or (Get-Hash $envModule) -ne $envHash -or (Get-Hash $cli) -ne $cliHash -or (Get-Hash $sim) -ne $simHash){throw 'Repeated install changed preserved settings or files'}
& (Join-Path $install 'scripts\restore-backup.ps1') -InstallDir $install -BackupDir $backup
$restored=Get-Content (Join-Path $install 'scripts\kit.json') -Raw|ConvertFrom-Json
if($restored.version -ne '0.5.0' -or (Test-Path $settingsPath) -or (Get-Hash $envModule) -ne $envHash -or (Get-Hash $cli) -ne $cliHash -or (Get-Hash $sim) -ne $simHash){throw 'Rollback did not restore 0.5.0 while preserving original files'}
"PASS real ZIP upgrade | 0.5.0 backup | env.mjs/launcher/Codex hashes stable | actual start.ps1 + helper + simulated Codex received PATH/CODEX_HOME/CODEX_SQLITE_HOME | stopped owned process | repeat install | rollback 0.5.0"
"EVIDENCE $fixture"
