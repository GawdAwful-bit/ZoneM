#requires -Version 7.0
[CmdletBinding()]
param([Parameter(Mandatory)][string]$NodeLicense,[string]$DirectoryDescriptor)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$folder = Join-Path $root ('artifacts/server-build-' + [guid]::NewGuid())
# Always build from a clean directory, even if a local server has already been run.
node (Join-Path $PSScriptRoot 'package.mjs') $NodeLicense $folder
if ($LASTEXITCODE) { throw 'Server build failed' }
$zip = Join-Path $root 'artifacts/ZoneM-server-win-x64.zip'
if ($DirectoryDescriptor) {
    node (Join-Path $root 'master/bundle-endpoint.mjs') $DirectoryDescriptor $folder
    if ($LASTEXITCODE) { throw 'Invalid directory descriptor' }
}
Compress-Archive -Path (Join-Path $folder '*') -DestinationPath $zip -Force
Write-Output "Created $zip"
