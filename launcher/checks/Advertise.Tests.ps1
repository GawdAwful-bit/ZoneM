$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../Advertise.ps1') -Library
$game = @{ Name='AnomalyCoopDX11AVX.exe'; CommandLine='game.exe -coop_dedicated 27960 -coop_load last' }
$item = Get-ZoneMListing $game 'Test server' @(27960,1234)
if ($item.name -ne 'Test server' -or $item.port -ne 27960 -or $item.Count -ne 2) { throw 'Unexpected public fields' }
$prefix = 'https://cdn.example.com/'
$maxUrl = $prefix + ('x' * (320 - $prefix.Length - 5)) + '.json'
foreach ($uri in @($maxUrl, 'HTTPS://CDN.example.com:443/assets_1/~core.2/mods-v2.json')) {
    $withMods = Get-ZoneMListing $game 'Test server' @(27960) -Mods $uri
    if ($withMods.mods -cne $uri -or $withMods.Count -ne 3) { throw 'Unexpected manifest listing fields' }
}
foreach ($uri in @('', ($maxUrl -replace '\.json\z', 'x.json'), 'http://cdn.example.com/mods.json',
    '//cdn.example.com/mods.json', 'https://cdn.example.com', 'https://a@cdn.example.com/mods.json',
    'https://cdn.example.com:444/mods.json', 'https://cdn.example.com/mods.json#fragment',
    'https://cdn.example.com/mods.json?', 'https://cdn.example.com/mods.json?token=1',
    'https://cdn.example.com\mods.json', "https://cdn.example.com/mods.json`n", 'https://cdn.example.com/my mods.json',
    'https://cdn.example.com/mods%2ejson', 'https://cdn.example.com/../mods.json', 'https://cdn.example.com/mods.JSON',
    'https://8.8.8.8/mods.json', 'https://0x7f.1/mods.json', 'https://[::1]/mods.json',
    'https://localhost/mods.json', 'https://mods.localhost/mods.json', 'https://mods.internal/mods.json',
    'https://mods.home.arpa/mods.json', 'https://mods.lan/mods.json', 'https://mods.local/mods.json',
    'https://-cdn.example.com/mods.json', 'https://cdn..example.com/mods.json',
    ('https://cdn.ex' + [char]0x212A + 'mple.com/mods.json'), 'https://cdn.example.com./mods.json')) {
    $failed = $false
    try { $null = Get-ZoneMListing $game 'Test server' @(27960) -Mods $uri } catch { $failed = $true }
    if (!$failed) { throw 'Accepted an invalid manifest URL' }
}
foreach ($cmd in @('client -coop_connect localhost:27960','game -coop_dedicated 27961','game -coop_mapserver 27960','game -coop_dedicated 27960xyz')) {
    $game.CommandLine = $cmd
    $failed = $false
    try { Get-ZoneMListing $game 'Test server' @(27960) } catch { $failed = $true }
    if (!$failed) { throw 'Accepted a non-server or wrong port' }
}
'PASS advertising selects only the configured UDP port of a dedicated instance'
'PASS optional manifest URLs preserve the legacy advertisement and enforce HTTPS DNS URL rules'
