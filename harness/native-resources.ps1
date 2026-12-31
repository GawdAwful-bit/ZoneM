param(
    [Parameter(Mandatory = $true)][string] $TestPath,
    [Parameter(Mandatory = $true)][string] $TempPath,
    [string] $ProcessIds = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Get-ResourceVolume([string] $Path) {
    $volume = Get-Volume -FilePath $Path
    if ($null -eq $volume -or @($volume).Count -ne 1 -or $volume.DriveType -ne 'Fixed' -or
        -not $volume.UniqueId -or $null -eq $volume.SizeRemaining) {
        throw 'Expected an accessible fixed local volume.'
    }
    return @{
        id = [string]$volume.UniqueId
        drive = [string]$volume.DriveLetter
        freeBytes = [uint64]$volume.SizeRemaining
    }
}

try {
    $memory = Get-CimInstance -ClassName Win32_PerfRawData_PerfOS_Memory `
        -Property AvailableBytes,CommittedBytes,CommitLimit -OperationTimeoutSec 12
    if ($null -eq $memory -or @($memory).Count -ne 1 -or $null -eq $memory.AvailableBytes -or
        $null -eq $memory.CommittedBytes -or -not $memory.CommitLimit) {
        throw 'Windows memory counters are unavailable.'
    }

    $volumes = @{
        system = Get-ResourceVolume ([Environment]::SystemDirectory)
        temp = Get-ResourceVolume $TempPath
        test = Get-ResourceVolume $TestPath
    }

    $processes = @()
    if ($ProcessIds) {
        if ($ProcessIds -notmatch '\A[1-9][0-9]{0,9}(,[1-9][0-9]{0,9}){0,15}\z') {
            throw 'Invalid process ID selection.'
        }
        foreach ($requestedId in $ProcessIds.Split(',')) {
            try {
                $sample = Get-Process -Id ([int]$requestedId)
                $processes += @{
                    pid = $sample.Id
                    state = 'sampled'
                    privateBytes = $sample.PrivateMemorySize64
                    workingSetBytes = $sample.WorkingSet64
                    peakWorkingSetBytes = $sample.PeakWorkingSet64
                }
            } catch {
                $processes += @{ pid = [int]$requestedId; state = 'unavailable' }
            }
        }
    }

    @{
        memory = @{
            availableRamBytes = [uint64]$memory.AvailableBytes
            committedBytes = [uint64]$memory.CommittedBytes
            commitLimitBytes = [uint64]$memory.CommitLimit
        }
        volumes = $volumes
        processes = $processes
    } | ConvertTo-Json -Depth 5 -Compress
} catch {
    [Console]::Error.WriteLine('Windows resource sampling failed. Check local memory counters and fixed volume access.')
    exit 1
}
