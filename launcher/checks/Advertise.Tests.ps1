$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../Advertise.ps1') -Library
$game = @{ Name='AnomalyCoopDX11AVX.exe'; CommandLine='game.exe -coop_dedicated 27960 -coop_load last' }
$item = Get-ZoneMListing $game 'Test server' @(27960,1234)
if ($item.name -ne 'Test server' -or $item.port -ne 27960 -or $item.Count -ne 2) { throw 'Unexpected public fields' }
foreach ($cmd in @('client -coop_connect localhost:27960','game -coop_dedicated 27961','game -coop_mapserver 27960','game -coop_dedicated 27960xyz')) {
    $game.CommandLine = $cmd
    $failed = $false
    try { Get-ZoneMListing $game 'Test server' @(27960) } catch { $failed = $true }
    if (!$failed) { throw 'Accepted a non-server or wrong port' }
}
'PASS advertising selects only the configured UDP port of a dedicated instance'
