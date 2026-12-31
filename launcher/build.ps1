#requires -Version 7.0
[CmdletBinding()]
param([Parameter(Mandatory)][string]$NodeLicense,[string]$DirectoryDescriptor,
    [string]$ClientEngine,[string]$ClientEngineSha256,[string]$ClientEngineLicense)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root ('artifacts/launcher-build-'+[guid]::NewGuid())
$ui = Join-Path $root '.local/launcher-ui'
$engineArgs = @()
$zipName = 'ZoneM-launcher-win-x64.zip'
if ($ClientEngine -or $ClientEngineSha256 -or $ClientEngineLicense) {
    if (!$ClientEngine -or !$ClientEngineSha256 -or !$ClientEngineLicense) { throw 'Supply all three custom client engine parameters.' }
    $engineArgs = @('--client-engine', $ClientEngine, '--client-engine-sha256', $ClientEngineSha256, '--client-engine-license', $ClientEngineLicense)
    $zipName = 'ZoneM-launcher-custom-client-win-x64.zip'
}
dotnet publish (Join-Path $PSScriptRoot 'ui/ZoneM.csproj') -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o $ui --nologo
if ($LASTEXITCODE) { throw 'Launcher compilation failed' }
node (Join-Path $PSScriptRoot 'package.mjs') $NodeLicense $out @engineArgs
if ($LASTEXITCODE) { throw 'Launcher payload build failed' }
Copy-Item -LiteralPath (Join-Path $ui 'ZoneM.exe') -Destination $out
$packages = if ($env:NUGET_PACKAGES) { $env:NUGET_PACKAGES } else { Join-Path $HOME '.nuget/packages' }
$assets = Get-Content (Join-Path $PSScriptRoot 'ui/obj/project.assets.json') -Raw | ConvertFrom-Json -AsHashtable
foreach ($pack in $assets.project.frameworks['net8.0-windows7.0'].downloadDependencies) {
    if ($pack.name -notmatch '^Microsoft\.(NetCore|WindowsDesktop)\.App\.Runtime\.win-x64$') { continue }
    $ver = [regex]::Match($pack.version,'\d+\.\d+\.\d+').Value
    $path = Join-Path $packages "$($pack.name)/$ver"
    Get-ChildItem -LiteralPath $path -File | Where-Object Name -Match '^(LICENSE|THIRD-PARTY-NOTICES)' | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $out "licenses/$($pack.name)-$($_.Name)")
    }
}
# Allowlist the package to exclude any local Game, Servers, backups or test files.
$include = 'ZoneM.exe','PLAYTEST.txt','node.exe','controller.mjs','installer.mjs','tools','payload','licenses'
if ($DirectoryDescriptor) {
    node (Join-Path $root 'master/bundle-endpoint.mjs') $DirectoryDescriptor $out
    if ($LASTEXITCODE) { throw 'Invalid directory descriptor' }
    $include += 'ZoneM-directory.json'
}
Compress-Archive -LiteralPath ($include | ForEach-Object { Join-Path $out $_ }) -DestinationPath (Join-Path $root ('artifacts/' + $zipName)) -Force
