# Reads this machine and changes nothing.
param([switch]$NoNetwork, [switch]$Json)
. (Join-Path $PSScriptRoot 'common.ps1')
$kit = Get-Kit
$os = Get-CimInstance Win32_OperatingSystem
$cpu = @(Get-CimInstance Win32_Processor)
$drive = $env:SystemDrive.TrimEnd(':')
$disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}:'"
$listeners = @(Get-NetTCPConnection -State Listen | Sort-Object LocalPort, LocalAddress | ForEach-Object {
  [pscustomobject]@{ Port = $_.LocalPort; Address = $_.LocalAddress; Process = (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName }
})
$nodes = @(Get-Command node.exe -All -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ Path = $_.Source; Version = $_.Version.ToString() } })
$browser = @('msedge.exe', 'chrome.exe', 'firefox.exe' | Where-Object {
  (Test-Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$_") -or (Test-Path "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$_")
})
$free = @($kit.ports[0]..$kit.ports[1] | Where-Object { Test-PortFree $_ })
$reach = [ordered]@{}
if (-not $NoNetwork) {
  foreach ($name in 'nodejs.org', 'auth.openai.com', 'api.openai.com') {
    $client = [Net.Sockets.TcpClient]::new()
    try { $reach[$name] = $client.ConnectAsync($name, 443).Wait(5000) } catch { $reach[$name] = $false } finally { $client.Dispose() }
  }
}
$report = [ordered]@{
  Computer = $env:COMPUTERNAME; OS = $os.Caption; Build = [int]$os.BuildNumber; Is64Bit = [Environment]::Is64BitOperatingSystem
  PowerShell = $PSVersionTable.PSVersion.ToString()
  Cpu = $cpu[0].Name.Trim(); LogicalCores = ($cpu | Measure-Object NumberOfLogicalProcessors -Sum).Sum; CpuLoadPercent = [math]::Round(($cpu | Measure-Object LoadPercentage -Average).Average)
  RamTotalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1); RamFreeGB = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
  DiskFreeGB = [math]::Round($disk.FreeSpace / 1GB, 1); DiskTotalGB = [math]::Round($disk.Size / 1GB, 1)
  NodeOnPath = $nodes; Browsers = $browser; Reachable = $reach; HelperPortsFree = $free
  PriceFeedPorts = @($listeners | Where-Object { $kit.reservedPorts -contains $_.Port }); Listeners = $listeners
}
$checks = @(
  [pscustomobject]@{ Check = 'Windows 10 / Server 2016 or newer, 64-bit'; Pass = $report.Is64Bit -and $report.Build -ge 14393 }
  [pscustomobject]@{ Check = 'Free RAM at least 0.5 GB'; Pass = $report.RamFreeGB -ge 0.5 }
  [pscustomobject]@{ Check = 'Free disk at least 0.5 GB'; Pass = $report.DiskFreeGB -ge 0.5 }
  [pscustomobject]@{ Check = "Free port in $($kit.ports[0])-$($kit.ports[1])"; Pass = $free.Count -gt 0 }
  [pscustomobject]@{ Check = 'Edge, Chrome or Firefox for the sign-in'; Pass = $browser.Count -gt 0 }
)
foreach ($name in $reach.Keys) { $checks += [pscustomobject]@{ Check = "Can reach $name"; Pass = $reach[$name] } }
$report.Checks = $checks
if ($Json) { $report | ConvertTo-Json -Depth 4; return }
"Computer : $($report.Computer) | $($report.OS) build $($report.Build)"
"CPU      : $($report.Cpu) | $($report.LogicalCores) cores | load $($report.CpuLoadPercent)%"
"RAM      : $($report.RamFreeGB) GB free of $($report.RamTotalGB) GB"
"Disk ${drive}:  : $($report.DiskFreeGB) GB free of $($report.DiskTotalGB) GB"
"Node     : $(if ($nodes) { ($nodes | ForEach-Object { "$($_.Version) ($($_.Path))" }) -join ', ' } else { 'none on PATH (fine, the kit brings its own)' })"
"Browser  : $(if ($browser) { $browser -join ', ' } else { 'none found' })"
''
$checks | ForEach-Object { '{0}  {1}' -f $(if ($_.Pass) { 'PASS' } else { 'FAIL' }), $_.Check }
''
'Ports in use:'
$listeners | Format-Table -AutoSize | Out-String
