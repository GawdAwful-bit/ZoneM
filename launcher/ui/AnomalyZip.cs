using System.IO;
using System.IO.Compression;
using System.Runtime.CompilerServices;

[assembly: InternalsVisibleTo("Checks")]

namespace ZoneM;

internal sealed class AnomalyZip : IDisposable
{
    private readonly ZipArchive archive;
    private readonly Dictionary<string, ZipArchiveEntry> stock;

    private AnomalyZip(ZipArchive archive, Dictionary<string, ZipArchiveEntry> stock)
    {
        this.archive = archive;
        this.stock = stock;
    }

    internal static AnomalyZip Open(Stream input, IReadOnlyList<StockInstaller.StockFile> manifest)
    {
        var archive = new ZipArchive(input, ZipArchiveMode.Read, leaveOpen: true);
        try
        {
            return new AnomalyZip(archive, SelectStock(archive, manifest));
        }
        catch
        {
            archive.Dispose();
            throw;
        }
    }

    internal Stream OpenEntry(string relativePath) => stock[relativePath].Open();

    public void Dispose() => archive.Dispose();

    private static Dictionary<string, ZipArchiveEntry> SelectStock(ZipArchive archive,
        IReadOnlyList<StockInstaller.StockFile> manifest)
    {
        if (archive.Entries.Count > 20_000)
            throw new InvalidDataException("The Anomaly ZIP contains too many entries.");

        var paths = new Dictionary<string, ZipArchiveEntry?>(StringComparer.OrdinalIgnoreCase);
        foreach (var entry in archive.Entries)
        {
            var raw = entry.FullName.Replace('\\', '/');
            var directory = raw.EndsWith('/');
            var name = directory ? raw[..^1] : raw;
            if (name.Length > 1024)
                throw new InvalidDataException("The Anomaly ZIP contains an excessively long path.");
            _ = StockInstaller.SafeRelativePath(name);
            var unixType = (entry.ExternalAttributes >> 16) & 0xf000;
            var windowsAttributes = (FileAttributes)entry.ExternalAttributes;
            if ((unixType != 0 && unixType != (directory ? 0x4000 : 0x8000)) ||
                (windowsAttributes & (FileAttributes.ReparsePoint | FileAttributes.Device)) != 0 ||
                (!directory && (windowsAttributes & FileAttributes.Directory) != 0) ||
                !paths.TryAdd(name, directory ? null : entry))
                throw new InvalidDataException($"Unsafe or duplicate Anomaly ZIP entry: {entry.FullName}");
        }

        foreach (var name in paths.Keys)
        {
            for (var slash = name.LastIndexOf('/'); slash > 0; slash = name.LastIndexOf('/', slash - 1))
                if (paths.TryGetValue(name[..slash], out var parent) && parent is not null)
                    throw new InvalidDataException($"Anomaly ZIP entry uses a file as a folder: {name}");
        }

        // Match the complete manifest under one root. A ZIP may wrap the game in folders.
        var required = manifest.Select(file => (File: file, Key: file.RelativePath.Replace('\\', '/'))).ToArray();
        var anchor = required[0].Key;
        var roots = paths.Where(row => row.Value is not null &&
                (row.Key.Equals(anchor, StringComparison.OrdinalIgnoreCase) ||
                 row.Key.EndsWith("/" + anchor, StringComparison.OrdinalIgnoreCase)))
            .Select(row => row.Key[..^anchor.Length])
            .Where(root => required.All(file => paths.TryGetValue(root + file.Key, out var entry) && entry is not null))
            .Take(2).ToArray();
        if (roots.Length == 0)
            throw new InvalidDataException("No complete Anomaly 1.5.3 installation was found in the ZIP.");
        if (roots.Length > 1)
            throw new InvalidDataException("The ZIP contains multiple Anomaly installations. Select a ZIP with one installation.");

        var stock = new Dictionary<string, ZipArchiveEntry>(StringComparer.OrdinalIgnoreCase);
        foreach (var (file, key) in required)
        {
            var entry = paths[roots[0] + key]!;
            if (entry.Length != file.Size)
                throw new InvalidDataException($"Stock file size differs from Anomaly 1.5.3: {file.RelativePath}");
            stock.Add(file.RelativePath, entry);
        }
        return stock;
    }
}
