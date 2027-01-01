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
foreach ($file in @('README.md','coop_new_world.ltx')) {
    Copy-Item -LiteralPath (Join-Path $root "server/$file") -Destination (Join-Path $publish "server/$file")
}
foreach ($file in @('README.md', 'DESIGNS.md', 'sets/example.json', 'packages/zonem_example/module.json',
        'packages/zonem_example/gamedata/scripts/zonem_example.script')) {
    $target = Join-Path $publish "Modules/$file"
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $target))
    Copy-Item -LiteralPath (Join-Path $root "modules/$file") -Destination $target
}
$zip = Join-Path $output 'ZoneM-win-x64.zip'
Compress-Archive -LiteralPath $publish -DestinationPath $zip -CompressionLevel Fastest
Write-Output $zip
