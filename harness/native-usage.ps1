param(
    [Parameter(Mandatory)][string[]]$Roots,
    [Parameter(Mandatory)][string]$Report,
    [ValidateRange(1, 86400)][int]$Seconds = 3600,
    [ValidateRange(1, 60)][int]$Interval = 5,
    [string]$StopOnReport,
    [int]$ParentPid = 0
)
$ErrorActionPreference = 'Stop'
if ($Roots.Count -gt 32) { throw 'Expected at most 32 distinct test roots.' }
$executables = @{}
foreach ($directory in $Roots) {
    $file = Get-Item -LiteralPath (Join-Path $directory 'bin\AnomalyDX11.exe')
    if ($file.PSIsContainer -or $executables.ContainsKey($file.FullName)) { throw 'Invalid or duplicate game directory.' }
    $executables[$file.FullName] = $executables.Count
}
$stream = [System.IO.File]::Open($Report, 'CreateNew', 'Write', 'Read')
try {
    $writer = [System.IO.StreamWriter]::new($stream, [System.Text.UTF8Encoding]::new($false))
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        $samples = @()
        foreach ($proc in @(Get-Process -Name AnomalyDX11 -ErrorAction SilentlyContinue)) {
            try {
                $path = $proc.Path
                if (-not $path -or -not $executables.ContainsKey($path)) { continue }
                $samples += [ordered]@{
                    slot = $executables[$path]
                    pid = $proc.Id
                    started = $proc.StartTime.ToUniversalTime().ToString('o')
                    cpuMs = $proc.TotalProcessorTime.TotalMilliseconds
                    privateBytes = $proc.PrivateMemorySize64
                    workingSetBytes = $proc.WorkingSet64
                    handles = $proc.HandleCount
                }
            } catch [System.InvalidOperationException] {
                # Exited during sampling. A replacement process has a new identity.
            } finally { $proc.Dispose() }
        }
        $row = [ordered]@{
            at = [DateTime]::UtcNow.ToString('o')
            ms = $clock.ElapsedMilliseconds
            slots = $executables.Count
            samples = $samples
        }
        $writer.WriteLine(($row | ConvertTo-Json -Depth 4 -Compress))
        $writer.Flush()
        if ($ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
        if ($StopOnReport -and (Test-Path -LiteralPath $StopOnReport -PathType Leaf)) { break }
        if ($clock.Elapsed.TotalSeconds + $Interval -gt $Seconds) { break }
        Start-Sleep -Seconds $Interval
    } while ($clock.Elapsed.TotalSeconds -le $Seconds)
} finally {
    if ($writer) { $writer.Dispose() }
    $stream.Dispose()
}
