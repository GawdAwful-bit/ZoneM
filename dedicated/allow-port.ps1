#requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('Allow', 'Undo')]
    [string]$Apply,
    [int]$ApprovedPort,
    [string]$ApprovedProfiles,
    [switch]$CheckConfig
)

$ErrorActionPreference = 'Stop'
$program = Join-Path $PSScriptRoot 'node.exe'
$ruleGroup = 'ZoneM dedicated playtest'

function Get-ConfiguredPort {
    $path = Join-Path $PSScriptRoot 'server.cfg'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw 'server.cfg is missing. Run setup.bat first.'
    }

    $allowed = @('name', 'host', 'port', 'maxPlayers', 'enabledModules', 'accounts', 'database', 'log', 'tlsCert', 'tlsKey', 'public', 'allowProfiles', 'directory', 'description', 'tags', 'region', 'passwordFile',
        'tickRate', 'visibilityRadius', 'maxVisible', 'persistCharacters', 'operatorReports', 'bannedFile', 'geometryDir', 'garbageGeometryDir', 'playerClearance', 'portalDir', 'packManifest', 'simulationGame', 'garbageGame', 'mapRotation', 'additionalMaps', 'workerRoot', 'maxZoneWorkers', 'agropromGame', 'darkscapeGame', 'agropromGeometryDir', 'darkscapeGeometryDir', 'localAdmin', 'persistSimulation', 'snapshotSeconds', 'npcCombat', 'npcTargetLimit', 'nativeCheckpoints',
        'workerClock', 'squadTracking', 'squadEnrollment', 'nativeLootReceipts')
    $settings = [System.Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    $utf8 = [System.Text.UTF8Encoding]::new($false, $true)
    try {
        $contents = $utf8.GetString([IO.File]::ReadAllBytes($path)) -replace '^\uFEFF', ''
    } catch {
        throw 'server.cfg could not be read as UTF-8.'
    }
    $lineNumber = 0
    foreach ($line in ($contents -split '\r?\n')) {
        $lineNumber++
        if ($line -match '^\s*(?:#|$)') { continue }
        if ($line -cnotmatch '^\s*([A-Za-z]+)\s*=\s*(.*?)\s*$' -or
            $Matches[1] -cnotin $allowed -or $settings.ContainsKey($Matches[1])) {
            throw "server.cfg has an invalid or duplicate setting on line $lineNumber."
        }
        $settings.Add($Matches[1], $Matches[2])
    }

    foreach ($key in @('name', 'host', 'accounts', 'database', 'log')) {
        if ($settings.ContainsKey($key) -and -not $settings[$key]) {
            throw "server.cfg requires a value for $key."
        }
    }
    if ($settings.ContainsKey('maxPlayers')) {
        $maxPlayers = 0
        if ($settings['maxPlayers'] -notmatch '^[0-9]+$' -or
            -not [int]::TryParse($settings['maxPlayers'], [ref]$maxPlayers) -or
            $maxPlayers -lt 1 -or $maxPlayers -gt 10000) {
            throw 'server.cfg maxPlayers must be a whole number from 1 to 10000.'
        }
    }
    if ($settings['enabledModules']) {
        $modules = @($settings['enabledModules'] -split ',' | ForEach-Object { $_.Trim() })
        $invalid = @($modules | Where-Object { $_ -cnotin @('housing', 'businesses', 'missions') })
        if ($invalid.Count -or @($modules | Sort-Object -Unique).Count -ne $modules.Count) {
            throw 'server.cfg enabledModules must contain distinct supported module names.'
        }
    }
    if ($settings.ContainsKey('playerClearance') -and $settings['playerClearance'] -cnotin @('off', 'audit', 'enforce')) {
        throw 'server.cfg playerClearance must be off, audit, or enforce.'
    }
    if ([bool]$settings['tlsCert'] -ne [bool]$settings['tlsKey']) {
        throw 'server.cfg must set tlsCert and tlsKey together.'
    }
    if ($settings['host'] -and $settings['host'] -notin @('127.0.0.1', '::1') -and -not $settings['tlsCert']) {
        throw 'server.cfg requires TLS for a non-loopback host. Run setup.bat first.'
    }

    $port = 25370
    if ($settings.ContainsKey('port') -and
        ($settings['port'] -notmatch '^[0-9]+$' -or -not [int]::TryParse($settings['port'], [ref]$port) -or
         $port -lt 1 -or $port -gt 65535)) {
        throw 'server.cfg port must be a whole number from 1 to 65535.'
    }
    return $port
}

function Get-ActiveProfiles {
    Import-Module (Join-Path $PSHOME 'Modules\NetConnection\NetConnection.psd1')
    $categories = foreach ($connection in (NetConnection\Get-NetConnectionProfile)) {
        switch ($connection.NetworkCategory) {
            'DomainAuthenticated' { 'Domain' }
            'Private' { 'Private' }
            'Public' { 'Public' }
        }
    }
    $active = @($categories | Sort-Object -Unique)
    if (-not $active.Count) {
        throw 'Windows reports no active network profiles. Connect to the network for your playtest and retry.'
    }
    return $active
}

function Get-RuleName {
    # A stable name per installation lets Undo work even after the port changes.
    $bytes = [Text.Encoding]::UTF8.GetBytes($program.ToUpperInvariant())
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $hash = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '')
        return "ZoneM.Dedicated.$hash"
    } finally {
        $sha.Dispose()
    }
}

function Invoke-FirewallChange {
    $user = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($user)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Administrator approval is required. Start allow-port.bat and confirm the action.'
    }

    if ($Apply -eq 'Allow') {
        $port = Get-ConfiguredPort
        $profiles = @(Get-ActiveProfiles)
        if ($port -ne $ApprovedPort -or ($profiles -join ',') -cne $ApprovedProfiles) {
            throw 'The configured port or active network profiles changed. Run allow-port.bat again to review the new scope.'
        }
        if (-not (Test-Path -LiteralPath $program -PathType Leaf)) {
            throw 'node.exe is missing. Extract the complete dedicated server ZIP.'
        }
    }

    Import-Module (Join-Path $PSHOME 'Modules\NetSecurity\NetSecurity.psd1')
    $name = Get-RuleName
    $existing = NetSecurity\Get-NetFirewallRule -PolicyStore PersistentStore |
        Where-Object Name -EQ $name
    if ($existing) {
        $application = $existing | NetSecurity\Get-NetFirewallApplicationFilter
        if ($existing.Group -cne $ruleGroup -or $application.Program -ine $program) {
            throw 'A firewall rule with the same identifier has a different owner or program.'
        }
    }

    if ($Apply -eq 'Undo') {
        if ($existing) {
            NetSecurity\Remove-NetFirewallRule -PolicyStore PersistentStore -Name $name -Confirm:$false
            Write-Host 'Removed the ZoneM firewall rule for this folder.'
        } else {
            Write-Host 'There is no ZoneM firewall rule for this folder.'
        }
        return
    }

    $scope = @{
        PolicyStore = 'PersistentStore'
        Profile = $profiles -join ','
        Direction = 'Inbound'
        Action = 'Allow'
        Enabled = 'True'
        Protocol = 'TCP'
        LocalPort = [string]$port
        Program = $program
        EdgeTraversalPolicy = 'Block'
        Confirm = $false
    }
    if ($existing) {
        NetSecurity\Set-NetFirewallRule -Name $name @scope
    } else {
        NetSecurity\New-NetFirewallRule -Name $name -DisplayName 'ZoneM dedicated server (TCP)' -Group $ruleGroup @scope | Out-Null
    }
    Write-Host 'The ZoneM firewall rule is ready.'
}

try {
    if ($CheckConfig) {
        Get-ConfiguredPort
        exit 0
    }
    if ($Apply) {
        Invoke-FirewallChange
        exit 0
    }

    Write-Host 'ZoneM dedicated server - optional Windows Firewall rule'
    Write-Host '1. Allow inbound TCP for this server on its configured port'
    Write-Host '2. Undo the rule created for this server folder'
    $choice = (Read-Host 'Enter 1 or 2, or press Enter to cancel').Trim()
    $action = switch ($choice) {
        '1' { 'Allow' }
        '2' { 'Undo' }
        default { Write-Host 'Canceled. No firewall changes made.'; exit 0 }
    }

    $arguments = @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"{0}"' -f $PSCommandPath), '-Apply', $action)
    if ($action -eq 'Allow') {
        $port = Get-ConfiguredPort
        if (-not (Test-Path -LiteralPath $program -PathType Leaf)) {
            throw 'node.exe is missing. Extract the complete dedicated server ZIP.'
        }
        $profiles = @(Get-ActiveProfiles)
        Write-Host "This creates or updates one inbound Allow rule for TCP port $port."
        Write-Host "Program: $program"
        Write-Host "Active Windows Firewall profiles: $($profiles -join ', ')"
        Write-Host 'Devices that can reach the PC on that port can attempt a connection.'
        $arguments += @('-ApprovedPort', [string]$port, '-ApprovedProfiles', ($profiles -join ','))
    } else {
        Write-Host "This removes the ZoneM rule for $program, if present."
    }
    Write-Host 'Windows will request administrator approval after you confirm.'
    if ((Read-Host 'Type yes to continue').Trim() -ine 'yes') {
        Write-Host 'Canceled. No firewall changes made.'
        exit 0
    }
    $powershell = Join-Path $PSHOME 'powershell.exe'
    $child = Start-Process -FilePath $powershell -ArgumentList $arguments -WorkingDirectory $PSHOME -Verb RunAs -Wait -PassThru
    if ($child.ExitCode -ne 0) { throw 'The elevated firewall helper failed. See its error message.' }
    if ($action -eq 'Allow') {
        Write-Host "Allowed TCP port $port for this server on $($profiles -join ', ')."
    } else {
        Write-Host 'Undo complete. The ZoneM rule for this folder is absent.'
    }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    if ($Apply -and [Environment]::UserInteractive) {
        $null = Read-Host 'Press Enter to close this window'
    }
    exit 1
}
