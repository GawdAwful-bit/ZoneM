#requires -Version 7.0
# The input layout must already have been prepared by ZoneM. No game process runs here.
param([Parameter(Mandatory)][string]$Layout)
$ErrorActionPreference='Stop'
$root=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$file=Get-Item -LiteralPath $Layout
$layout=Get-Content -LiteralPath $file.FullName -Raw
if($file.Name -notmatch '^(zm_[0-9a-f]{20})_[0-9a-f]{12}\.ltx$'){throw 'Choose a prepared community layout'}
$pack=$Matches[1]
if($layout -notmatch '(?m)^\$game_data\$\s*=[^\r\n]*\|\s*gamedata\\\s*$'){throw 'Prepare a new server layout with ZoneM'}
$g=$file.Directory.Parent.FullName
$source=Join-Path $g $pack
if((Get-Item -LiteralPath "$($file.Directory.FullName)/gamedata").LinkTarget -ne $source){throw 'Unexpected runtime mount'}
$m=Get-Content -LiteralPath "$root/modules/hosted/community/manifest.json" -Raw|ConvertFrom-Json
if((Split-Path $source -Leaf) -ne ('zm_'+$m.layout.Substring(0,20))){throw 'Wrong community pack'}
foreach($f in $m.files){
    if((Get-FileHash -LiteralPath "$source/$($f.path)").Hash -ne $f.hash){throw "Mismatch in $($f.path)"}
}
$d=Join-Path $root ('.local/property-'+[guid]::NewGuid())
[void](New-Item -ItemType Directory -Path $d)
# The junction is only for stock game archives. All writable data is isolated.
[void](New-Item -ItemType Junction -Path "$d/db" -Target "$g/db")
foreach($bin in 'bin','bin_bravo'){ Copy-Item -LiteralPath "$g/bin" -Destination "$d/$bin" -Recurse }
Copy-Item -LiteralPath "$g/default-44100.mhr","$g/default-48000.mhr","$g/raylink_parts.txt" -Destination $d
Copy-Item -LiteralPath $source -Destination "$d/gamedata" -Recurse
Copy-Item -LiteralPath "$PSScriptRoot/zm_probe.script" -Destination "$d/gamedata/scripts/"
$base=Get-Content -LiteralPath "$g/fsgame.ltx" -Raw
if($base -notmatch '(?m)^\$app_data_root\$\s*=[^\r\n]*\|\s*\$fs_root\$\s*\|\s*appdata\\\s*$'){throw 'Stock fsgame.ltx required'}
foreach($role in 'alpha','bravo','server'){
    [void](New-Item -ItemType Directory -Path "$d/appdata_$role")
    $base.Replace('appdata\', "appdata_$role\")|Set-Content -LiteralPath "$d/fsgame_$role.ltx" -Encoding ascii
    'renderer renderer_r4','rs_screenmode windowed','vid_mode 1280x720','g_always_active on','snd_volume_eff 0','snd_volume_music 0',"coop_nick $role" |
        Set-Content -LiteralPath "$d/appdata_$role/user.ltx" -Encoding ascii
}
Copy-Item -LiteralPath "$root/server/coop_new_world.ltx","$root/server/zonem_properties.cfg" -Destination "$d/appdata_server"
Set-Content -LiteralPath "$d/.property-stand" -Value 'disposable'
Write-Output $d
