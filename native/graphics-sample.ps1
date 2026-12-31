param(
    [Parameter(Mandatory = $true)][ValidateRange(1, 2147483647)][int]$TargetId,
    [ValidateRange(1, 60)][int]$SampleCount = 6,
    [ValidateRange(250, 5000)][int]$IntervalMs = 1000
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if ($PSVersionTable.PSVersion.Major -lt 7 -or -not [Environment]::Is64BitProcess) {
    throw 'Live observations require 64-bit PowerShell 7.'
}
if (-not [Diagnostics.Stopwatch]::IsHighResolution) { throw 'Raw performance counter timing is unavailable.' }
if (($SampleCount - 1) * $IntervalMs -gt 120000) { throw 'Capture interval exceeds 120 seconds.' }

$targetProcess = Get-Process -Id $TargetId
$start = $targetProcess.StartTime.ToUniversalTime()
$identity = $targetProcess.ProcessName + '.exe'
$points = [Collections.Generic.List[object]]::new()
$state = 'complete'
$gpuClass = 'Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine'
$gpuAvailable = $true

for ($i = 0; $i -lt $SampleCount; $i++) {
    $process = Get-Process -Id $TargetId -ErrorAction SilentlyContinue
    if (-not $process) { $state = 'process-exited'; break }
    try { $currentStart = $process.StartTime.ToUniversalTime() }
    catch {
        if ($process.HasExited) { $state = 'process-exited'; break }
        throw
    }
    if ($currentStart -ne $start) { $state = 'pid-reused'; break }
    $begin = [Diagnostics.Stopwatch]::GetTimestamp().ToString([Globalization.CultureInfo]::InvariantCulture)

    $modules = $null
    try {
        $names = @($process.Modules | ForEach-Object { $_.ModuleName } | Where-Object { $_ })
        if ($names.Count -gt 0) { $modules = $names }
    } catch { }

    $hasMainWindow = $null
    try { $hasMainWindow = $process.MainWindowHandle -ne [IntPtr]::Zero } catch { }

    $gpuEnginePercent = $null
    if ($gpuAvailable) {
        try {
            $instances = Get-CimInstance -ClassName $gpuClass -Filter "Name LIKE 'pid_${TargetId}_%'" -OperationTimeoutSec 3
            $gpuEnginePercent = @($instances | Where-Object { $_.Name -match "^pid_${TargetId}_" } | ForEach-Object {
                [double]$_.UtilizationPercentage
            })
        } catch {
            $gpuAvailable = $false
        }
    }

    $process.Refresh()
    if ($process.HasExited) { $state = 'process-exited'; break }
    $finish = [Diagnostics.Stopwatch]::GetTimestamp().ToString([Globalization.CultureInfo]::InvariantCulture)
    $points.Add([ordered]@{
        qpcBegin = $begin
        qpcEnd = $finish
        modules = $modules
        gpuEnginePercent = $gpuEnginePercent
        hasMainWindow = $hasMainWindow
    })
    if ($i + 1 -lt $SampleCount) { Start-Sleep -Milliseconds $IntervalMs }
}

[ordered]@{
    schema = 1
    pid = $TargetId
    executable = $identity
    startedAt = $start.ToString('o')
    state = $state
    samples = $points.ToArray()
} | ConvertTo-Json -Depth 5 -Compress
