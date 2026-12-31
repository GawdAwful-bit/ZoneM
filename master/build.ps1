#requires -Version 5.1
[CmdletBinding()]
param([Parameter(Mandatory)][string]$NodeLicense)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$artifacts = Join-Path $root 'artifacts'
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar)
$stage = [IO.Path]::GetFullPath((Join-Path $tempRoot ('zonem-master-' + [guid]::NewGuid())))
$zip = Join-Path $artifacts 'ZoneM-master-win-x64.zip'

try {
    node (Join-Path $PSScriptRoot 'package.mjs') $NodeLicense $stage
    if ($LASTEXITCODE -ne 0) { throw 'Master packaging failed.' }
    New-Item -Path $artifacts -ItemType Directory -Force | Out-Null
    $files = @(Get-ChildItem -LiteralPath $stage -File | Select-Object -ExpandProperty FullName)
    Compress-Archive -LiteralPath $files -DestinationPath $zip -Force
    Write-Output "Created $zip"
} finally {
    if ((Split-Path -Parent $stage) -eq $tempRoot -and (Test-Path -LiteralPath $stage)) {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
