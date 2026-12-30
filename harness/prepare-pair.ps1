#requires -Version 7.0
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$local = Join-Path $root '.local'
$stock = Join-Path $local 'Anomaly'
$pair = Join-Path $local 'pair'
$zip = Join-Path $local 'monolith.zip'
$hash = '92a9c77ba0b63f4a57ca27321ac3796eb6faa7f21f0099badb3b5800d6ea0f6b'
$url = 'https://github.com/themrdemonized/xray-monolith/releases/download/2026.12.26/STALKER-Anomaly-modded-exes-MT_2026.12.26.zip'
$marker = '.zonem-pair-install'
if (!(Test-Path (Join-Path $stock 'bin') -PathType Container) -or !(Test-Path (Join-Path $stock 'db') -PathType Container)) { throw "Stock installation not found: $stock" }
New-Item -ItemType Directory -Path $pair -Force | Out-Null
foreach ($name in 'alpha','bravo') {
    $dest = Join-Path $pair $name
    if ((Test-Path $dest) -and !(Test-Path (Join-Path $dest $marker) -PathType Leaf)) { throw "Refusing to overwrite unrecognized installation: $dest" }
}
if (!(Test-Path $zip -PathType Leaf)) {
    $download = "$zip.download-$([guid]::NewGuid().ToString('N'))"
    try {
        Invoke-WebRequest -Uri $url -OutFile $download
        if ((Get-FileHash $download -Algorithm SHA256).Hash -ne $hash) { throw 'Release archive SHA256 mismatch.' }
        Move-Item -LiteralPath $download -Destination $zip
    } finally { if (Test-Path $download) { Remove-Item -LiteralPath $download -Force } }
}
if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $hash) { throw "Release archive SHA256 mismatch: $zip" }
$work = Join-Path $pair ('.prepare-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
    $release = Join-Path $work 'release'
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $release)
    foreach ($name in 'alpha','bravo') {
        $dest = Join-Path $pair $name
        if (Test-Path $dest) { Write-Host "Already prepared: $dest"; continue }
        $stage = Join-Path $work $name
        New-Item -ItemType Directory -Path $stage | Out-Null
        Copy-Item -LiteralPath (Join-Path $stock 'bin') -Destination $stage -Recurse
        Get-ChildItem -LiteralPath $stock -File | Copy-Item -Destination $stage
        foreach ($dir in 'db','gamedata','appdata','appdata/logs','appdata/savedgames','appdata/screenshots') {
            New-Item -ItemType Directory -Path (Join-Path $stage $dir) -Force | Out-Null
        }
        Get-ChildItem -LiteralPath (Join-Path $stock 'db') -Directory -Recurse | ForEach-Object {
            New-Item -ItemType Directory -Path (Join-Path $stage ([IO.Path]::GetRelativePath($stock, $_.FullName))) -Force | Out-Null
        }
        Get-ChildItem -LiteralPath (Join-Path $stock 'db') -File -Recurse | ForEach-Object {
            $target = Join-Path $stage ([IO.Path]::GetRelativePath($stock, $_.FullName))
            if ($_.Extension -match '^\.db\d+$') { New-Item -ItemType HardLink -Path $target -Target $_.FullName | Out-Null }
            else { Copy-Item -LiteralPath $_.FullName -Destination $target }
        }
        # Copy overlay files individually: never overwrite a linked stock archive.
        Get-ChildItem -LiteralPath $release -File -Recurse | ForEach-Object {
            $target = Join-Path $stage ([IO.Path]::GetRelativePath($release, $_.FullName))
            if (Test-Path $target) {
                $rel = [IO.Path]::GetRelativePath($stage, $target)
                if ($rel -match '^db[\\/].*\.db\d+$') { throw "Release would overwrite a stock archive: $rel" }
            }
            New-Item -ItemType Directory -Path (Split-Path $target -Parent) -Force | Out-Null
            Copy-Item -LiteralPath $_.FullName -Destination $target -Force
        }
        $saves = Join-Path $stock 'appdata/savedgames'
        $fixture = if (Test-Path (Join-Path $saves 'zonemfixture.scop')) { 'zonemfixture' } elseif (Test-Path (Join-Path $saves 'player - autosave.scop')) { 'player - autosave' } else { $null }
        if ($fixture) {
            foreach ($ext in 'scop','scoc','dds') {
                $source = Join-Path $saves "$fixture.$ext"
                if (Test-Path $source -PathType Leaf) { Copy-Item -LiteralPath $source -Destination (Join-Path $stage "appdata/savedgames/zonemfixture.$ext") }
            }
        }
        Set-Content -LiteralPath (Join-Path $stage $marker) -Value "ZoneM pair; Monolith 2026.12.26; $hash" -Encoding utf8NoBOM
        Move-Item -LiteralPath $stage -Destination $dest
        Write-Host "Prepared: $dest $(if ($fixture) { '(fixture copied)' } else { '(fresh game)' })"
    }
} finally { if (Test-Path $work) { Remove-Item -LiteralPath $work -Recurse -Force } }
