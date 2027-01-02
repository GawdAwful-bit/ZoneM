#requires -Version 7.0
# Build a private stock-installer fixture from an existing Anomaly 1.5.3 directory.
param(
    [string]$Game = (Join-Path $PSScriptRoot '../../.local/Anomaly'),
    [string]$OutFile = (Join-Path $PSScriptRoot '../../.local/launch15/Anomaly.zip')
)

$ErrorActionPreference = 'Stop'
$Game = (Resolve-Path -LiteralPath $Game).Path
$OutFile = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutFile)
if (Test-Path -LiteralPath $OutFile) {
    throw "Fixture already exists: $OutFile"
}

$manifest = Join-Path $PSScriptRoot '../ui/stock153.txt'
$prefix = 'Anomaly 1.5.3/Anomaly/'
$files = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($line in Get-Content -LiteralPath $manifest) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    if ($line -notmatch '^([a-z0-9_-]+(?:\.[a-z0-9_-]+)*(?:/[a-z0-9_-]+(?:\.[a-z0-9_-]+)*)*)\s+([0-9]+)\s+([a-f0-9]{64})$') {
        throw "Invalid entry in $manifest"
    }
    $relative = $Matches[1]
    $files.Add($prefix + $relative, [pscustomobject]@{
        Path = Join-Path $Game $relative
        Length = [long]$Matches[2]
        Hash = $Matches[3]
    })
}
if ($files.Count -eq 0) { throw "Empty stock manifest: $manifest" }
$stockCount = $files.Count

foreach ($relative in 'AnomalyLauncher.exe', 'bin/AnomalyDX11AVX.exe') {
    $path = Join-Path $Game $relative
    if ($relative -eq 'bin/AnomalyDX11AVX.exe' -and !(Test-Path -LiteralPath $path -PathType Leaf)) { continue }
    $files.Add($prefix + $relative, [pscustomobject]@{
        Path = $path
        Length = (Get-Item -LiteralPath $path).Length
        Hash = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    })
}
foreach ($file in $files.Values) {
    $item = Get-Item -LiteralPath $file.Path
    if ($item -isnot [IO.FileInfo] -or $item.Length -ne $file.Length) {
        throw "Unexpected stock file size: $($file.Path)"
    }
}

[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($OutFile))
$partial = "$OutFile.$([guid]::NewGuid().ToString('N')).partial"
$bufferSize = 1MB
try {
    # Create mode writes entries sequentially and emits ZIP64 records for large offsets.
    $archive = [IO.Compression.ZipFile]::Open($partial, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($pair in $files.GetEnumerator()) {
            $entry = $archive.CreateEntry($pair.Key, [IO.Compression.CompressionLevel]::NoCompression)
            $inputStream = [IO.FileStream]::new($pair.Value.Path, 'Open', 'Read', 'Read', $bufferSize, 'SequentialScan')
            try {
                $entryStream = $entry.Open()
                try { $inputStream.CopyTo($entryStream, $bufferSize) }
                finally { $entryStream.Dispose() }
            }
            finally { $inputStream.Dispose() }
        }
    }
    finally { $archive.Dispose() }

    $archive = [IO.Compression.ZipFile]::OpenRead($partial)
    try {
        if ($archive.Entries.Count -ne $files.Count) { throw 'Unexpected ZIP entry count.' }
        foreach ($pair in $files.GetEnumerator()) {
            $entry = $archive.GetEntry($pair.Key)
            if ($null -eq $entry -or $entry.Length -ne $pair.Value.Length -or $entry.CompressedLength -ne $entry.Length) {
                throw "Unexpected ZIP entry size: $($pair.Key)"
            }
            $entryStream = $entry.Open()
            try { $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($entryStream)) }
            finally { $entryStream.Dispose() }
            if ($hash -ne $pair.Value.Hash) { throw "SHA-256 mismatch: $($pair.Key)" }
        }
    }
    finally { $archive.Dispose() }

    [IO.File]::Move($partial, $OutFile)
    $bytes = (Get-Item -LiteralPath $OutFile).Length
    "Verified $stockCount manifest files and $($files.Count - $stockCount) executables in $OutFile ($bytes bytes)."
}
finally {
    [IO.File]::Delete($partial)
}
