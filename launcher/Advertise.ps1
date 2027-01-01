# Opt-in companion for the stock RayLink dedicated process. Never starts or stops a server.
[CmdletBinding()]
param([string]$Name, [int]$ServerProcessId = 0, [switch]$Library, [string]$Mods)
$ErrorActionPreference = 'Stop'

function Test-ZoneMModsUrl {
    param([string]$Url)
    if ($Url.Length -gt 320 -or $Url -cmatch '[^\x21-\x7e]' -or
        $Url -inotmatch '\Ahttps://([a-z0-9.-]+)(?::443)?(/[a-z0-9._~/-]+)\z') { return $false }
    $domain = $Matches[1].ToLowerInvariant()
    $path = $Matches[2]
    $labels = $domain.Split('.')
    $suffix = $labels[-1]
    if ($domain.Length -gt 253 -or $labels.Count -lt 2 -or $suffix -cnotmatch '\A[a-z]' -or
        $path.Contains('//') -or $suffix -cin @('alt','arpa','corp','example','home','internal','intranet','invalid','lan','local','localdomain','localhost','onion','private','test') -or
        $domain -ceq 'home.arpa' -or $domain.EndsWith('.home.arpa', [StringComparison]::Ordinal) -or
        !$path.EndsWith('.json', [StringComparison]::Ordinal) -or $path -cmatch '(?:^|/)\.{1,2}(?:/|$)') { return $false }
    foreach ($label in $labels) {
        if ($label -cnotmatch '\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z') { return $false }
    }
    return $true
}

function Get-ZoneMListing {
    param($Game, [string]$Title, [int[]]$BoundPorts, [string]$Mods)
    if ($Title.Trim() -cnotmatch '\A[A-Za-z0-9 _.-]{2,48}\z') { throw 'Use 2-48 letters, numbers, spaces, underscores, periods or hyphens.' }
    if ($Game.Name -notmatch '^AnomalyCoopDX1[12]AVX\.exe$' -or
        $Game.CommandLine -notmatch '(?:^|\s)-coop_dedicated\s+([0-9]{1,5})(?:\s|$)') {
        throw 'Select a stock RayLink dedicated process with an explicit UDP port.'
    }
    $port = [int]$Matches[1]
    if ($port -lt 1 -or $port -gt 65535 -or $BoundPorts -notcontains $port) {
        throw 'The RayLink process is not listening on its configured UDP port.'
    }
    $listing = @{ name = $Title.Trim(); port = $port }
    if ($PSBoundParameters.ContainsKey('Mods')) {
        if (!(Test-ZoneMModsUrl $Mods)) { throw 'Use an HTTPS manifest URL on a public DNS hostname, ending in .json.' }
        $listing.mods = $Mods
    }
    $listing
}

if ($Library) { return }
$listingOptions = @{}
if ($PSBoundParameters.ContainsKey('Mods')) { $listingOptions.Mods = $Mods }
if (!$Name) { $Name = Read-Host 'Public server name' }
$servers = @(Get-CimInstance Win32_Process -Filter "Name LIKE 'AnomalyCoopDX%AVX.exe'" |
    Where-Object { (!$ServerProcessId -or $_.ProcessId -eq $ServerProcessId) -and $_.CommandLine -match '(?:^|\s)-coop_dedicated\s+' })
if ($servers.Count -ne 1) { throw 'Start RayLink dedicated first. If several are running, specify -ServerProcessId.' }
$game = $servers[0]
$owner = Get-Process -Id $game.ProcessId
$uri = 'https://zonem-raylink.zonem-services.workers.dev/v1/servers'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
while (!$owner.HasExited) {
    $ports = @(Get-NetUDPEndpoint -OwningProcess $owner.Id -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort)
    $listing = Get-ZoneMListing $game $Name $ports @listingOptions
    if ($owner.HasExited) { break }
    try {
        $null = Invoke-RestMethod -Method Post -Uri $uri -ContentType 'application/json' -Body ($listing | ConvertTo-Json -Compress) -TimeoutSec 8 -MaximumRedirection 0
        Write-Host "Listed $($listing.name) on UDP $($listing.port). Close this window to stop listing."
    } catch { Write-Warning "Could not refresh the listing. Retrying in 30 seconds. $($_.Exception.Message)" }
    if ($owner.WaitForExit(30000)) { break }
}
