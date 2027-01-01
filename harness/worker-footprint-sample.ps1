$ErrorActionPreference = 'Stop'
while ($null -ne ($line = [Console]::ReadLine())) {
    $request = $line | ConvertFrom-Json
    $reply = [ordered]@{ sequence = $request.sequence; status = 'exited' }
    $proc = $null
    try {
        try { $proc = [Diagnostics.Process]::GetProcessById([int]$request.pid) }
        catch [ArgumentException] {}
        if ($proc) {
            $proc.Refresh()
            if (-not $proc.HasExited) {
                if (-not [string]::Equals($proc.MainModule.FileName, $request.exe, [StringComparison]::OrdinalIgnoreCase)) {
                    throw 'Native process image does not match the owned worker'
                }
                $reply.status = 'live'
                $reply.started = ([DateTimeOffset]$proc.StartTime).ToUnixTimeMilliseconds()
                $reply.privateBytes = $proc.PrivateMemorySize64
                $reply.workingSetBytes = $proc.WorkingSet64
            }
        }
    } catch {
        if (-not $proc -or -not $proc.HasExited) {
            $reply.status = 'error'
            $reply.error = $_.Exception.Message
        }
    } finally {
        if ($proc) { $proc.Dispose() }
    }
    [Console]::WriteLine(($reply | ConvertTo-Json -Depth 3 -Compress))
}
