# Run from the repository root with PowerShell 7 and 7-Zip installed.
[CmdletBinding()]
param(
    [string] $SevenZip = "$env:ProgramFiles\7-Zip\7z.exe"
)
$ErrorActionPreference = 'Stop'
$local = Join-Path $PSScriptRoot '..\.local'
$archive = Join-Path $local 'Anomaly.7z'
$game = Join-Path $local 'Anomaly'
if (Test-Path -LiteralPath $game) { throw 'The test installation already exists. No files were changed.' }
if (!(Test-Path -LiteralPath $SevenZip)) { throw 'Specify the path to 7z.exe with -SevenZip.' }
New-Item -Path $local -ItemType Directory -Force | Out-Null
if (!(Test-Path -LiteralPath $archive)) {
    $start = 'https://www.moddb.com/downloads/start/277404'
    $page = Invoke-WebRequest -Uri $start -Headers @{ Referer = 'https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153' }
    $path = [regex]::Match($page.Content,'/downloads/mirror/277404/\d+/[a-zA-Z0-9]+').Value
    if (!$path) { throw 'Could not locate the ModDB mirror. Place the 1.5.3 full archive at .local/Anomaly.7z and retry.' }
    & curl.exe --fail --location --retry 3 --referer $start --output "$archive.part" "https://www.moddb.com$path"
    if ($LASTEXITCODE -ne 0) { throw 'Download failed' }
    Move-Item -LiteralPath "$archive.part" -Destination $archive
}
# Match the file length and integrity checksum on the ModDB release page.
if ((Get-Item -LiteralPath $archive).Length -ne 9742156148 -or
    (Get-FileHash -LiteralPath $archive -Algorithm MD5).Hash -ne 'd6bce51a4e6d98f9610ef0aa967ba964') {
    throw 'Archive differs from the ModDB 1.5.3 release. Extraction cancelled.'
}
& $SevenZip x $archive "-o$game" -aos -bso0
if ($LASTEXITCODE -ne 0) { throw 'Archive extraction failed' }
Write-Output 'Test installation extracted. Run npm run game -- --preflight'
