#requires -Version 7.0
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$output = Join-Path $root ('artifacts/launcher-' + [guid]::NewGuid())
$publish = Join-Path $output 'ZoneM'
$project = Join-Path $PSScriptRoot 'ui/ZoneM.csproj'
dotnet publish $project -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o $publish --nologo
if ($LASTEXITCODE) { throw 'Launcher compilation failed' }
$packages = if ($env:NUGET_PACKAGES) { $env:NUGET_PACKAGES } else { Join-Path $HOME '.nuget/packages' }
$assets = Get-Content (Join-Path $PSScriptRoot 'ui/obj/project.assets.json') -Raw | ConvertFrom-Json -AsHashtable
foreach ($pack in $assets.project.frameworks['net8.0-windows7.0'].downloadDependencies) {
    if ($pack.name -notmatch '^Microsoft\.(NETCore|WindowsDesktop)\.App\.Runtime\.win-x64$') { continue }
    $ver = [regex]::Match($pack.version,'\d+\.\d+\.\d+').Value
    Get-ChildItem -LiteralPath (Join-Path $packages "$($pack.name)/$ver") -File |
        Where-Object Name -Match '^(LICENSE|THIRD-PARTY-NOTICES)' |
        ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $publish "$($pack.name)-$($_.Name)") }
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Advertise.ps1'), (Join-Path $root 'README.md') -Destination $publish
[void][IO.Directory]::CreateDirectory((Join-Path $publish 'server'))
foreach ($file in @('README.md','coop_new_world.ltx','zonem_properties.cfg')) {
    Copy-Item -LiteralPath (Join-Path $root "server/$file") -Destination (Join-Path $publish "server/$file")
}
$files = @('README.md', 'DESIGNS.md', 'SITES.md', 'sets/example.json', 'sets/character.json', 'sets/housing.json',
    'sets/pda_chat.json', 'sets/community.json','sets/business.json', 'packages/zonem_example/module.json',
    'packages/zonem_example/gamedata/scripts/zonem_example.script')
foreach ($id in @('zm_housing','zm_character','zm_pda_chat','zm_estate','zm_business')) {
    $files += "packages/$id/README.md", "packages/$id/module.json"
    $dir = Join-Path $root "modules/packages/$id/gamedata"
    Get-ChildItem -LiteralPath $dir -File -Recurse | ForEach-Object {
        if ($_.Extension -notin @('.script','.ltx','.xml') -or $_.LinkType) { throw "Unexpected module asset $_" }
        $files += "packages/$id/gamedata/" + [IO.Path]::GetRelativePath($dir, $_.FullName)
    }
}
foreach ($file in $files) {
    $target = Join-Path $publish "Modules/$file"
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $target))
    Copy-Item -LiteralPath (Join-Path $root "modules/$file") -Destination $target
}
$zip = Join-Path $output 'ZoneM-win-x64.zip'
Compress-Archive -LiteralPath $publish -DestinationPath $zip -CompressionLevel Fastest
Write-Output $zip
