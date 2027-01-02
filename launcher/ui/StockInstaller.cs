using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace ZoneM;

public static class StockInstaller
{
    private const string Release = "https://api.github.com/repos/stormie-labs/RayLink-Coop/releases/tags/b102";
    private const string Asset = "anomaly-coop-0.102.0.zip";
    private const string Download = "https://github.com/stormie-labs/RayLink-Coop/releases/download/b102/" + Asset;
    private const string ZipHash = "3ef6e567a2a6a281874cbdc824ac3e62df7d81d37a4e7d472778aeaee92b69c0";
    private const long ZipSize = 106_392_048;
    private const int BufferSize = 1024 * 1024;
    private const StringComparison IgnoreCase = StringComparison.OrdinalIgnoreCase;

    internal sealed record StockFile(string RelativePath, long Size, byte[] Hash);

    public static async Task<string> InstallAsync(string source, string destination, string? zip, IProgress<string> progress)
    {
        var sourcePath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(source));
        var sourceIsDirectory = Directory.Exists(sourcePath);
        var isArchive = !sourceIsDirectory && Path.GetExtension(sourcePath).Equals(".zip", IgnoreCase);
        if (!sourceIsDirectory && Path.GetExtension(sourcePath).Equals(".7z", IgnoreCase))
            throw new InvalidDataException("Select an Anomaly ZIP or extract the .7z and select the Anomaly game folder.");
        var sourceRoot = isArchive ? null : SourceRoot(sourcePath);
        var target = Path.TrimEndingDirectorySeparator(Path.GetFullPath(destination));
        var parent = Path.GetDirectoryName(target) ?? throw new IOException("Choose a new game directory.");
        CheckDirectory(parent);
        if (sourceRoot is not null && Contains(sourceRoot, target))
            throw new IOException("Choose a game directory outside the source installation.");
        RequireAbsent(target);

        var stock = ReadManifest();
        if (isArchive) CheckFile(sourcePath);
        await using var sourceFile = isArchive ? OpenInput(sourcePath) : null;
        if (isArchive) progress.Report("Checking the Anomaly 1.5.3 ZIP");
        using var sourceZip = sourceFile is null ? null : AnomalyZip.Open(sourceFile, stock);
        if (sourceRoot is not null)
        {
            foreach (var file in stock)
            {
                var path = Path.Combine(sourceRoot, file.RelativePath);
                CheckFile(path);
                if (new FileInfo(path).Length != file.Size)
                    throw new InvalidDataException($"Stock file size differs from Anomaly 1.5.3: {file.RelativePath}");
            }
        }

        var stage = Path.Combine(parent, ".zonem-install-" + Guid.NewGuid().ToString("N"));
        RequireAbsent(stage);
        Directory.CreateDirectory(stage);
        try
        {
            var archivePath = zip is null ? Path.Combine(stage, Asset) : Path.GetFullPath(zip);
            if (zip is null)
            {
                progress.Report("Downloading official RayLink b102");
                await DownloadArchiveAsync(archivePath).ConfigureAwait(false);
            }
            CheckFile(archivePath);

            var game = Path.Combine(stage, "Game");
            Directory.CreateDirectory(game);
            var buffer = new byte[BufferSize];
            await using (var archiveFile = OpenInput(archivePath))
            {
                progress.Report("Verifying the RayLink b102 archive");
                if (archiveFile.Length != ZipSize ||
                    !Convert.ToHexString(await SHA256.HashDataAsync(archiveFile).ConfigureAwait(false)).Equals(ZipHash, IgnoreCase))
                    throw new InvalidDataException("The RayLink ZIP does not match the official b102 release.");
                archiveFile.Position = 0;

                long total = stock.Sum(f => f.Size), copied = 0;
                int percent = -1;
                void Report(int count)
                {
                    copied += count;
                    int value = (int)(100 * copied / total);
                    if (percent == value) return;
                    percent = value;
                    progress.Report($"Copying and verifying Anomaly · {value}%");
                }

                foreach (var file in stock)
                {
                    await using var input = sourceZip is not null
                        ? sourceZip.OpenEntry(file.RelativePath)
                        : OpenStockFile(sourceRoot!, file);
                    await CopyStockAsync(input, game, file, buffer, Report).ConfigureAwait(false);
                }

                using var archive = new ZipArchive(archiveFile, ZipArchiveMode.Read, leaveOpen: true);
                foreach (var layer in new[] { "Anomaly Coop - Engine", "Anomaly Coop - Core" })
                {
                    progress.Report($"Installing {layer}");
                    await ApplyLayerAsync(archive, layer, game).ConfigureAwait(false);
                }
            }

            CheckDirectory(parent);
            RequireAbsent(target);
            Directory.Move(game, target);
            return target;
        }
        finally
        {
            try { Directory.Delete(stage, recursive: true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    private static string SourceRoot(string source)
    {
        var path = Path.TrimEndingDirectorySeparator(Path.GetFullPath(source));
        if (Directory.Exists(path))
        {
            CheckDirectory(path);
            return path;
        }

        var parent = Path.GetDirectoryName(path);
        var name = Path.GetFileName(path);
        if (parent is not null && name.Equals("AnomalyLauncher.exe", IgnoreCase))
        {
            CheckFile(path);
            return parent;
        }
        if (parent is not null && Path.GetFileName(parent).Equals("bin", IgnoreCase) &&
            Regex.IsMatch(name, @"^AnomalyDX(?:8|9|10|11)(?:AVX)?\.exe$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
        {
            CheckFile(path);
            return Path.GetDirectoryName(parent) ?? throw new IOException("Select the Anomaly game directory.");
        }

        throw new IOException("Select an Anomaly ZIP, game directory, AnomalyLauncher.exe, or a stock executable in its bin folder.");
    }

    private static bool Contains(string directory, string path)
    {
        var relative = Path.GetRelativePath(directory, path);
        return !Path.IsPathRooted(relative) && relative != ".." &&
            !relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal);
    }

    private static void CheckDirectory(string path)
    {
        for (var current = new DirectoryInfo(path); current is not null; current = current.Parent)
        {
            var attributes = File.GetAttributes(current.FullName);
            if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory)
                throw new IOException($"Expected an ordinary directory: {current.FullName}");
        }
    }

    private static void CheckFile(string path)
    {
        CheckDirectory(Path.GetDirectoryName(path)!);
        if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
            throw new IOException($"Expected an ordinary file: {path}");
    }

    private static void RequireAbsent(string path)
    {
        try { _ = File.GetAttributes(path); }
        catch (FileNotFoundException) { return; }
        catch (DirectoryNotFoundException) { return; }
        throw new IOException($"The installation destination already exists: {path}");
    }

    internal static string SafeRelativePath(string value)
    {
        var parts = value.Split('/');
        foreach (var part in parts)
        {
            if (part.Length == 0 || part.EndsWith('.') || part.EndsWith(' ') ||
                part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                Regex.IsMatch(part.Split('.')[0].TrimEnd(), @"^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])$",
                    RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
                throw new InvalidDataException($"Unsafe installation path: {value}");
        }
        return Path.Combine(parts);
    }

    private static List<StockFile> ReadManifest()
    {
        using var stream = typeof(StockInstaller).Assembly.GetManifestResourceStream("stock153.txt")
            ?? throw new InvalidOperationException("The embedded stock153.txt file is missing.");
        using var reader = new StreamReader(stream);
        var files = new List<StockFile>();
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        while (reader.ReadLine() is { } line)
        {
            if (string.IsNullOrWhiteSpace(line))
                continue;
            var parts = line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length != 3 || !long.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var size)
                || size < 0 || parts[2].Length != 64 || !parts[2].All(Uri.IsHexDigit))
                throw new InvalidDataException("Invalid entry in stock153.txt.");
            var relativePath = SafeRelativePath(parts[0]);
            if (!paths.Add(relativePath))
                throw new InvalidDataException($"Duplicate stock file: {relativePath}");
            files.Add(new StockFile(relativePath, size, Convert.FromHexString(parts[2])));
        }
        return files.Count > 0 ? files : throw new InvalidDataException("The stock153.txt file is empty.");
    }

    private static FileStream OpenInput(string path) =>
        new(path, FileMode.Open, FileAccess.Read, FileShare.Read, BufferSize, FileOptions.Asynchronous | FileOptions.SequentialScan);

    private static FileStream OpenStockFile(string source, StockFile file)
    {
        var original = Path.Combine(source, file.RelativePath);
        CheckFile(original);
        return OpenInput(original);
    }

    internal static async Task CopyStockAsync(Stream input, string game, StockFile file, byte[] buffer, Action<int>? progress = null)
    {
        var outputPath = Path.Combine(game, file.RelativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(outputPath)!);
        await using var output = new FileStream(outputPath, FileMode.CreateNew, FileAccess.Write, FileShare.None,
            BufferSize, FileOptions.Asynchronous);
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        long copied = 0;
        int read;
        while ((read = await input.ReadAsync(buffer.AsMemory()).ConfigureAwait(false)) > 0)
        {
            copied += read;
            if (copied > file.Size)
                throw new InvalidDataException($"Stock file exceeds its expected size: {file.RelativePath}");
            hash.AppendData(buffer, 0, read);
            await output.WriteAsync(buffer.AsMemory(0, read)).ConfigureAwait(false);
            progress?.Invoke(read);
        }
        if (copied != file.Size || !hash.GetHashAndReset().AsSpan().SequenceEqual(file.Hash))
            throw new InvalidDataException($"Stock file differs from Anomaly 1.5.3: {file.RelativePath}");
    }

    private static async Task DownloadArchiveAsync(string path)
    {
        using var client = new HttpClient();
        client.DefaultRequestHeaders.UserAgent.ParseAdd("ZoneM/1.0");
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(30));
        using var response = await client.GetAsync(Release, timeout.Token).ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        await using var metadata = await response.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
        using var release = await JsonDocument.ParseAsync(metadata, cancellationToken: timeout.Token).ConfigureAwait(false);

        var asset = release.RootElement.GetProperty("assets").EnumerateArray()
            .SingleOrDefault(entry => entry.GetProperty("name").GetString() == Asset);
        if (release.RootElement.GetProperty("tag_name").GetString() != "b102" ||
            asset.ValueKind != JsonValueKind.Object || asset.GetProperty("size").GetInt64() != ZipSize ||
            asset.GetProperty("browser_download_url").GetString() is not { } url || url != Download)
            throw new InvalidDataException("The official RayLink b102 ZIP is unavailable.");

        using var download = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, timeout.Token).ConfigureAwait(false);
        download.EnsureSuccessStatusCode();
        if (download.Content.Headers.ContentLength is long length && length != ZipSize)
            throw new InvalidDataException("The RayLink b102 download has an unexpected size.");

        await using var input = await download.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
        await using var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None,
            BufferSize, FileOptions.Asynchronous);
        var buffer = new byte[BufferSize];
        long copied = 0;
        int read;
        while ((read = await input.ReadAsync(buffer.AsMemory(), timeout.Token).ConfigureAwait(false)) > 0)
        {
            copied += read;
            if (copied > ZipSize)
                throw new InvalidDataException("The RayLink b102 download is larger than expected.");
            await output.WriteAsync(buffer.AsMemory(0, read), timeout.Token).ConfigureAwait(false);
        }
        if (copied != ZipSize)
            throw new InvalidDataException("The RayLink b102 download is incomplete.");
    }

    private static async Task ApplyLayerAsync(ZipArchive archive, string layer, string game)
    {
        var prefix = layer + "/";
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var files = 0;
        foreach (var entry in archive.Entries)
        {
            if (!entry.FullName.StartsWith(prefix, StringComparison.Ordinal) || entry.FullName == prefix)
                continue;
            var relative = entry.FullName[prefix.Length..];
            var directory = relative.EndsWith('/');
            var outputPath = Path.Combine(game, SafeRelativePath(directory ? relative[..^1] : relative));
            var unixType = (entry.ExternalAttributes >> 16) & 0xf000;
            if (!paths.Add(outputPath) || (unixType != 0 && unixType != (directory ? 0x4000 : 0x8000)) ||
                (entry.ExternalAttributes & (int)FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException($"Unsafe or duplicate RayLink entry: {entry.FullName}");

            if (directory)
            {
                Directory.CreateDirectory(outputPath);
                continue;
            }
            Directory.CreateDirectory(Path.GetDirectoryName(outputPath)!);
            await using var input = entry.Open();
            await using var output = new FileStream(outputPath, FileMode.Create, FileAccess.Write, FileShare.None,
                BufferSize, FileOptions.Asynchronous);
            await input.CopyToAsync(output).ConfigureAwait(false);
            files++;
        }
        if (files == 0)
            throw new InvalidDataException($"The RayLink archive is missing {layer}.");
    }
}
