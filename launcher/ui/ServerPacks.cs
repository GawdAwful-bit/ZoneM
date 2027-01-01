using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace ZoneM;

public sealed record PackAsset(string Path, string Hash, long Bytes);
public sealed record PackIndex(int Format, string Layout, string[] Packages, PackAsset[] Files);
public sealed record PackExport(Modules.Layout Layout, string Directory);
public sealed record PackReview(string Server, Uri Source, string Digest, string[] Packages, int Files,
    long Bytes, int Scripts, long Missing);

public static class ServerPacks
{
    const int MaxManifest = 4 * 1024 * 1024;
    const long MaxTotal = 8L * 1024 * 1024 * 1024;
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        PropertyNameCaseInsensitive = false, NumberHandling = JsonNumberHandling.Strict, MaxDepth = 8
    };
    static string Hex(byte[] bytes) => Convert.ToHexString(bytes).ToLowerInvariant();
    static string Digest(byte[] bytes) => Hex(SHA256.HashData(bytes));
    static bool Hash(string? s) => s != null && Regex.IsMatch(s, @"\A[a-f0-9]{64}\z");
    static PackIndex Parse(byte[] data)
    {
        if (data.Length > MaxManifest) throw new InvalidDataException("Mod list is too large.");
        var p = JsonSerializer.Deserialize<PackIndex>(data, Json);
        if (p is not { Format: 1, Packages.Length: > 0 and <= 256, Files.Length: > 0 and <= 16000 } ||
            !Hash(p.Layout) || p.Packages.Any(s => s == null ||
                !Regex.IsMatch(s, @"\A[a-z][a-z0-9_-]{0,39}@[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}\z")) ||
            p.Packages.Select(s => s.Split('@')[0]).Distinct().Count() != p.Packages.Length)
            throw new InvalidDataException("Unsupported server pack. Check your launcher version.");
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var lengths = new Dictionary<string,long>();
        long total = 0;
        foreach (var file in p.Files)
        {
            if (file == null || !Hash(file.Hash) || file.Bytes is < 0 or > 1073741824 ||
                (total += file.Bytes) > MaxTotal || !names.Add(file.Path) ||
                (lengths.TryGetValue(file.Hash, out var old) && old != file.Bytes))
                throw new InvalidDataException("Invalid, duplicated or oversized mod file.");
            Modules.CheckAsset(file.Path);
            lengths[file.Hash] = file.Bytes;
        }
        return p;
    }

    static string DirectoryAt(string path)
    {
        Directory.CreateDirectory(path);
        Modules.Physical(path);
        return path;
    }

    // Export only files from the resolved add-ons. No base scripts, keys, worlds or original game data.
    public static PackExport Export(string modules, string set, string baseLayout, string parent)
    {
        var game = Path.GetDirectoryName(Path.GetFullPath(baseLayout))!;
        parent = Path.GetFullPath(parent);
        foreach (var source in new[] { game, Path.GetFullPath(modules) })
        {
            var relative = Path.GetRelativePath(source, parent);
            if (!Path.IsPathRooted(relative) && relative != ".." && !relative.StartsWith(".." + Path.DirectorySeparatorChar))
                throw new InvalidDataException("Choose an export folder outside the game and Modules folders.");
        }
        var selected = new Dictionary<string,string>();
        var layout = Modules.Collect(modules, set, baseLayout, selected);
        if (selected.Count == 0) throw new InvalidOperationException("Select a set with at least one module.");
        var root = DirectoryAt(parent);
        var stage = DirectoryAt(Path.Combine(root, ".export-" + Guid.NewGuid().ToString("N")));
        try
        {
            var assets = new List<PackAsset>();
            var copy = Path.Combine(game, "zm_" + layout.Fingerprint[..20]);
            foreach (var name in selected.Keys.Order(StringComparer.Ordinal))
            {
                var source = Path.Combine(copy,name);
                Modules.Physical(source);
                using var input = File.OpenRead(source);
                var hash = Hex(SHA256.HashData(input));
                assets.Add(new(name, hash, input.Length));
                var target = Path.Combine(stage, hash + ".bin");
                if (File.Exists(target)) continue;
                input.Position = 0;
                using var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write);
                input.CopyTo(output);
            }
            var json = JsonSerializer.SerializeToUtf8Bytes(new PackIndex(1,layout.Fingerprint,layout.Packages,assets.ToArray()),Json);
            Parse(json);
            File.WriteAllBytes(Path.Combine(stage,"manifest.json"),json);
            var folder = Path.Combine(root, set + "-" + Digest(json)[..12]);
            if (Directory.Exists(folder)) throw new IOException("Export already exists. Choose a fresh folder. " + folder);
            Directory.Move(stage,folder);
            return new(layout,folder);
        }
        finally { if (Directory.Exists(stage)) Directory.Delete(stage,true); }
    }

    static async Task Copy(HttpClient http, Uri url, Stream output, long limit, CancellationToken cancel,
        Action<int>? received = null)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        timeout.CancelAfter(TimeSpan.FromMinutes(15));
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.CacheControl = new() { NoCache = true };
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        if (response.StatusCode != HttpStatusCode.OK || response.Content.Headers.ContentLength > limit ||
            response.Content.Headers.ContentEncoding.Count != 0)
            throw new InvalidDataException($"Mod host returned an invalid response (HTTP {(int)response.StatusCode}).");
        await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token);
        var buffer = new byte[81920];
        long length = 0;
        while (true)
        {
            timeout.CancelAfter(TimeSpan.FromSeconds(45));
            var n = await stream.ReadAsync(buffer,timeout.Token);
            if (n == 0) break;
            if ((length += n) > limit) throw new InvalidDataException("Download exceeds declared size.");
            await output.WriteAsync(buffer.AsMemory(0,n), timeout.Token);
            received?.Invoke(n);
        }
        if (response.Content.Headers.ContentLength is long declared && declared != length)
            throw new InvalidDataException("Incomplete download.");
    }

    static async Task<bool> Matches(string path, PackAsset file, CancellationToken cancel)
    {
        if (!File.Exists(path)) return false;
        Modules.Physical(path);
        await using var input = File.OpenRead(path);
        return input.Length == file.Bytes && Hex(await SHA256.HashDataAsync(input, cancel)) == file.Hash;
    }

    public static async Task<Modules.Layout> Install(HttpClient http, string folder, string game, Server server,
        Func<PackReview,bool> approve, IProgress<string> progress, CancellationToken cancel)
    {
        var url = PackHttp.Manifest(server.Mods ?? throw new ArgumentException("No server manifest."));
        using var memory = new MemoryStream();
        progress.Report("Reading mod list from " + url.Host + "…");
        await Copy(http, url, memory, MaxManifest, cancel);
        var bytes = memory.ToArray();
        var pack = Parse(bytes);
        var digest = Digest(bytes);
        var root = DirectoryAt(Path.Combine(folder, "ServerMods"));
        var cache = DirectoryAt(Path.Combine(root, "files"));
        var approvals = DirectoryAt(Path.Combine(root,"approved"));
        var pin = Digest(Encoding.UTF8.GetBytes(server.Address + "\n" + url.AbsoluteUri + "\n" + digest));
        var marker = Path.Combine(approvals,pin);
        var missing = new List<PackAsset>();
        foreach (var file in pack.Files.DistinctBy(f => f.Hash))
        {
            cancel.ThrowIfCancellationRequested();
            if (!await Matches(Path.Combine(cache,file.Hash+".bin"),file,cancel)) missing.Add(file);
        }
        var preview = new PackReview(server.Address, url, digest, pack.Packages, pack.Files.Length,
            pack.Files.Sum(f=>f.Bytes), pack.Files.Count(f=>f.Path.EndsWith(".script",StringComparison.Ordinal)),
            missing.Sum(f=>f.Bytes));
        cancel.ThrowIfCancellationRequested();
        if (!File.Exists(marker) && !approve(preview)) throw new OperationCanceledException("Server mods declined.");
        int finished = 0;
        long downloaded = 0;
        void Report(int n)
        {
            long current = Interlocked.Add(ref downloaded,n);
            const int unit = 1024 * 1024;
            if (current / unit != (current - n) / unit)
                progress.Report($"Downloading mods · {current / unit:N0} of {preview.Missing / (double)unit:N1} MiB");
        }
        await Parallel.ForEachAsync(missing, new ParallelOptions { CancellationToken=cancel, MaxDegreeOfParallelism=4 },
            async (file, token) =>
            {
                var blob = file.Hash + ".bin";
                var temp = Path.Combine(cache,Guid.NewGuid().ToString("N") + ".part");
                try
                {
                    await using (var output = new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None,81920,true))
                        await Copy(http,new Uri(url,blob),output,file.Bytes,token,Report);
                    if (!await Matches(temp,file,token)) throw new InvalidDataException("Failed integrity check for " + file.Path);
                    token.ThrowIfCancellationRequested();
                    File.Move(temp,Path.Combine(cache,blob),true);
                    progress.Report($"Verified {Interlocked.Increment(ref finished)} of {missing.Count} downloads · {file.Path}");
                }
                finally { File.Delete(temp); }
            });
        progress.Report("Verifying the server's layout…");
        var layout = await Task.Run(() => Modules.Downloaded(game, pack, cache, cancel), cancel);
        cancel.ThrowIfCancellationRequested();
        if (!File.Exists(marker)) File.WriteAllText(marker,"Trusted exact manifest\n");
        return layout;
    }
}
