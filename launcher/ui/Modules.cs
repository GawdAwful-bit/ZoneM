using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace ZoneM;

// Local packages and approved server assets share one layout builder. Only the game executes scripts.
public static class Modules
{
    public const string Stock = "Stock RayLink";
    public const string Zone = "ZoneM Freeplay";
    public sealed record Layout(string Root, string File, string Fingerprint, string[] Packages, string AppData);
    public sealed record Choice(string Id, string Version, string Dependencies);
    sealed record Package(string Id, string Version, Dictionary<string,string>? Requires);
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
        { UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow };
    static bool Valid(string? id) => id != null && Regex.IsMatch(id, @"\A[a-z][a-z0-9_-]{0,39}\z") && !Reserved(id);
    static bool Reserved(string part) => Regex.IsMatch(part, @"\A(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|\z)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    // Anomaly writes player and MCM preferences here during normal play.
    // Keep them local to the layout and out of pack contents and hashes.
    static bool LocalOptions(string rel) =>
        string.Equals(rel, "configs/axr_options.ltx", StringComparison.OrdinalIgnoreCase);

    // RayLink allows a declared, client-only UI script. Verify it against
    // the launcher itself, independently from the shared server manifest.
    static readonly Dictionary<string,byte[]> ClientUi = new(StringComparer.OrdinalIgnoreCase)
    {
        ["scripts/modxml_zm_return.script"] = Embedded("modxml_zm_return.script"),
        ["configs/coop_content_zm_return.ltx"] = Embedded("coop_content_zm_return.ltx")
    };

    static byte[] Embedded(string name)
    {
        using var source = typeof(Modules).Assembly.GetManifestResourceStream(name)
            ?? throw new InvalidDataException("Missing ZoneM resource " + name);
        using var buffer = new MemoryStream();
        source.CopyTo(buffer);
        return buffer.ToArray();
    }

    internal static void CheckAsset(string rel)
    {
        if (LocalOptions(rel)) throw new InvalidDataException("Modules cannot supply Anomaly's local settings.");
        if (rel is not { Length: > 0 and <= 180 }) throw new InvalidDataException("Invalid asset path length.");
        if (ClientUi.ContainsKey(rel)) throw new InvalidDataException("Reserved ZoneM client file " + rel);
        var parts = rel.Split('/');
        if (parts.Length is < 2 or > 15 || parts.Any(p => Reserved(p) ||
            !Regex.IsMatch(p, @"\A[a-zA-Z0-9_@#-][a-zA-Z0-9_@#.+ -]*\z") || p.EndsWith('.') || p.EndsWith(' ')))
            throw new InvalidDataException("Unsafe asset path. Use ordinary gamedata names.");
        var ext = Path.GetExtension(rel).ToLowerInvariant();
        bool supported = parts[0] switch
        {
            "scripts" => parts.Length == 2 && Regex.IsMatch(parts[1], @"\A[a-z0-9_-]+\.script\z"),
            "configs" => ext is ".ltx" or ".xml",
            "textures" => ext is ".dds" or ".thm" or ".seq",
            "meshes" => ext is ".ogf" or ".omf" or ".dm",
            "sounds" => ext is ".ogg" or ".thm",
            "anims" => ext is ".anm" or ".anms",
            "particles" => ext is ".pe" or ".pg",
            "shaders" => ext is ".ps" or ".vs" or ".gs" or ".hs" or ".ds" or ".h" or ".s",
            _ => false
        };
        if (!supported) throw new InvalidDataException("Unsupported module file " + rel);
    }

    internal static void Physical(string path)
    {
        if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("Links are not supported in a module layout. " + path);
    }

    public static string[] Choices(string root)
    {
        var sets = Path.Combine(root, "sets");
        if (!Directory.Exists(sets)) return [Zone, Stock];
        return [Zone, Stock, ..Directory.EnumerateFiles(sets, "*.json").Select(f => Path.GetFileNameWithoutExtension(f))
            .Where(Valid).Order(StringComparer.Ordinal)];
    }

    static IEnumerable<string> Files(string folder)
    {
        Physical(folder);
        foreach (var path in Directory.EnumerateFileSystemEntries(folder))
        {
            Physical(path);
            if (Directory.Exists(path))
                foreach (var child in Files(path)) yield return child;
            else yield return path;
        }
    }

    static T Read<T>(string file) where T : class
    {
        Physical(file);
        if (new FileInfo(file).Length > 65536) throw new InvalidDataException("Oversized module manifest.");
        return JsonSerializer.Deserialize<T>(File.ReadAllText(file), Json)
            ?? throw new InvalidDataException("Empty module manifest.");
    }

    static byte[] Digest(string path)
    {
        using var source = File.OpenRead(path);
        return SHA256.HashData(source);
    }

    public static IEnumerable<Choice> Installed(string root)
    {
        var packages = Path.Combine(root, "packages");
        if (!Directory.Exists(packages)) yield break;
        Physical(root);
        Physical(packages);
        foreach (var dir in Directory.EnumerateDirectories(packages).Order(StringComparer.Ordinal))
        {
            Physical(dir);
            var p = Read<Package>(Path.Combine(dir, "module.json"));
            if (!Valid(p.Id) || p.Id != Path.GetFileName(dir)) throw new InvalidDataException("Incorrect package ID in " + dir);
            yield return new(p.Id, p.Version, string.Join(", ", (p.Requires ?? []).Select(d => $"{d.Key} {d.Value}")));
        }
    }

    public static Layout CreateSet(string root, string name, IEnumerable<Choice> selected, string baseLayout)
    {
        if (!Valid(name)) throw new InvalidDataException("Start with a lowercase letter. Use up to 40 lowercase letters, digits, underscores or hyphens.");
        var specs = selected.ToDictionary(c => c.Id, c => c.Version);
        if (specs.Count == 0) throw new InvalidDataException("Choose at least one module.");
        Physical(root);
        var sets = Directory.CreateDirectory(Path.Combine(root, "sets")).FullName;
        Physical(sets);
        var target = Path.Combine(sets, name + ".json");
        if (File.Exists(target)) throw new IOException("That set already exists. Choose another name.");
        var layout = Build(root, name, baseLayout, specs);
        var temp = Path.Combine(sets, Guid.NewGuid() + ".tmp");
        try
        {
            File.WriteAllText(temp, JsonSerializer.Serialize(specs, Json));
            File.Move(temp, target);
        }
        finally { File.Delete(temp); }
        return layout;
    }

    public static Layout Build(string root, string set, string baseLayout) => Build(root, set, baseLayout, null);
    public static Layout Server(string root, string set, string baseLayout) => GameMount.Prepare(Build(root, set, baseLayout, null, true));

    internal static Layout Collect(string root, string set, string baseLayout, Dictionary<string,string> assets) =>
        Build(root, set, baseLayout, null, true, export:assets);
    internal static Layout Downloaded(string game, PackIndex index, string cache, CancellationToken cancel) =>
        Build(cache, Zone, Path.Combine(game,"fsgame.ltx"), null, pack:index, cancel:cancel);

    static Layout Build(string root, string set, string baseLayout, Dictionary<string,string>? specs, bool server = false,
        Dictionary<string,string>? export = null, PackIndex? pack = null, CancellationToken cancel = default)
    {
        if (set != Zone && !Valid(set)) throw new InvalidDataException("Choose a local module set.");
        root = Path.GetFullPath(root);
        baseLayout = Path.GetFullPath(baseLayout);
        string game = Path.GetDirectoryName(baseLayout)!;
        Physical(game);
        Physical(baseLayout);
        Dictionary<string,string> selected = new();
        if (set != Zone)
        {
            Physical(root);
            Physical(Path.Combine(root, "sets"));
            Physical(Path.Combine(root, "packages"));
            selected = specs ?? Read<Dictionary<string,string>>(Path.Combine(root, "sets", set + ".json"));
            if (selected.Count == 0) throw new InvalidDataException("Empty set. Use ZoneM Freeplay.");
        }
        var files = new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        var versions = new Dictionary<string,string>();
        var visiting = new HashSet<string>();
        void Include(string folder, bool addon)
        {
            int count = 0;
            foreach (var file in Files(folder))
            {
                string rel = Path.GetRelativePath(folder, file).Replace('\\', '/');
                if (addon) CheckAsset(rel);
                else if (LocalOptions(rel)) continue;
                else if (ClientUi.ContainsKey(rel)) throw new InvalidDataException("Remove ZoneM UI files from the base game.");
                if (!files.TryAdd(rel, file)) throw new InvalidDataException("File conflict at " + rel);
                if (addon) export?.Add(rel, file);
                count++;
            }
            if (count == 0) throw new InvalidDataException("Empty gamedata in " + folder);
        }
        void Resolve(string id, string version)
        {
            if (!Valid(id) || version == null || !Regex.IsMatch(version, @"\A[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}\z"))
                throw new InvalidDataException("Use lowercase module IDs and exact x.y.z versions.");
            if (versions.TryGetValue(id, out var loaded))
            {
                if (loaded != version) throw new InvalidDataException("Conflicting versions of " + id);
                return;
            }
            if (visiting.Count >= 64 || !visiting.Add(id)) throw new InvalidDataException("Dependency loop or depth limit at " + id);
            var dir = Path.Combine(root, "packages", id);
            Physical(dir);
            var package = Read<Package>(Path.Combine(dir, "module.json"));
            if (package.Id != id || package.Version != version)
                throw new InvalidDataException($"Expected {id} {version}.");
            foreach (var dependency in (package.Requires ?? []).OrderBy(x => x.Key, StringComparer.Ordinal))
                Resolve(dependency.Key, dependency.Value);
            Include(Path.Combine(dir, "gamedata"), true);
            visiting.Remove(id);
            versions.Add(id, version);
        }

        var text = File.ReadAllText(baseLayout, Encoding.Latin1);
        string appData;
        {
            // The normal client filesystem must never put the server's ghost and world in player appdata.
            var app = new Regex(@"(?im)^([ \t]*\$app_data_root\$[ \t]*=[^;\r\n]*\|[ \t]*\$fs_root\$[ \t]*\|[ \t]*)([\w-]+)[\\/](?=[ \t]*(?:;|\r?$))");
            if (app.Matches(text).Count != 1) throw new InvalidDataException("Choose a game-local server filesystem.");
            if (server && app.Match(text).Groups[2].Value.Equals("appdata", StringComparison.OrdinalIgnoreCase))
                text = app.Replace(text, m => m.Groups[1].Value + "appdata_zonem_server\\");
            appData = app.Match(text).Groups[2].Value;
        }
        var data = new Regex(@"(?im)^(\s*\$game_data\$\s*=[^;\r\n]*\|\s*\$fs_root\$\s*\|\s*)gamedata[\\/](?=[ \t]*(?:;|\r?$))");
        if (data.Matches(text).Count != 1) throw new InvalidDataException("Choose the original RayLink filesystem layout.");
        Include(Path.Combine(game, "gamedata"), false);
        var fork = Freeplay.Prepare(files);
        // Include the connection screen in new local layouts and exports. Older remote
        // manifests still install precisely their original file list and fingerprint.
        if (pack == null)
        {
            const string scriptName = "modxml_zm_join.script";
            const string name = "scripts/" + scriptName;
            if (!files.TryAdd(name, string.Empty)) throw new InvalidDataException("ZoneM connection screen conflict.");
            fork.Add(name, Embedded(scriptName));
            if (selected.Count != 0) export?.Add(name, string.Empty);
        }
        foreach (var spec in selected.OrderBy(x => x.Key, StringComparer.Ordinal)) Resolve(spec.Key, spec.Value);
        if (pack != null)
        {
            foreach (var asset in pack.Files)
            {
                var path = Path.Combine(root, asset.Hash + ".bin");
                Physical(path);
                if (!files.TryAdd(asset.Path, path)) throw new InvalidDataException("Protected file or asset collision at " + asset.Path);
            }
        }
        var packages = pack?.Packages ?? versions.Select(x => x.Key + "@" + x.Value).ToArray();
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData(JsonSerializer.SerializeToUtf8Bytes(packages));
        var digests = new Dictionary<string,byte[]>(StringComparer.OrdinalIgnoreCase);
        foreach (var (name, path) in files)
        {
            cancel.ThrowIfCancellationRequested();
            hash.AppendData(Encoding.UTF8.GetBytes(name + "\0"));
            hash.AppendData(digests[name] = fork.TryGetValue(name, out var contents) ? SHA256.HashData(contents) : Digest(path));
        }
        var fingerprint = Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant();
        if (pack != null && fingerprint != pack.Layout)
            throw new InvalidDataException("Mod or base game files differ from the server. Check your RayLink version.");
        var directory = "zm_" + fingerprint[..20];
        var output = Path.Combine(game, directory);
        if (!Directory.Exists(output))
        {
            var stage = Path.Combine(game, ".zonem-mods-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(stage);
            try
            {
                foreach (var (name, path) in files)
                {
                    cancel.ThrowIfCancellationRequested();
                    var to = Path.Combine(stage, name);
                    Directory.CreateDirectory(Path.GetDirectoryName(to)!);
                    if (fork.TryGetValue(name, out var script)) File.WriteAllBytes(to, script);
                    else File.Copy(path, to);
                }
                Validate(stage);
                cancel.ThrowIfCancellationRequested();
                Directory.Move(stage, output);
            }
            finally { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
        }
        else Validate(output);

        void Validate(string folder)
        {
            var remaining = new Dictionary<string,byte[]>(digests, StringComparer.OrdinalIgnoreCase);
            var missingUi = new Dictionary<string,byte[]>(ClientUi, StringComparer.OrdinalIgnoreCase);
            foreach (var file in Files(folder))
            {
                cancel.ThrowIfCancellationRequested();
                var name = Path.GetRelativePath(folder, file).Replace('\\','/');
                if (LocalOptions(name)) continue;
                if (missingUi.Remove(name, out var local))
                {
                    if (new FileInfo(file).Length != local.Length || !File.ReadAllBytes(file).SequenceEqual(local))
                        throw new IOException("Modified ZoneM client file " + name);
                    continue;
                }
                if (!remaining.Remove(name, out var expected) || !Digest(file).SequenceEqual(expected))
                    throw new IOException("Module layout changed. Unexpected or modified file " + name);
            }
            if (remaining.Count > 0) throw new IOException("Module layout is incomplete.");
            if (server) return;
            // Existing verified layouts gain the UI without replacing user options.
            foreach (var (name, bytes) in missingUi)
            {
                cancel.ThrowIfCancellationRequested();
                var target = Path.Combine(folder, name);
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                var temp = Path.Combine(game, ".zonem-ui-" + Guid.NewGuid().ToString("N"));
                try
                {
                    File.WriteAllBytes(temp, bytes);
                    File.Move(temp, target);
                }
                finally { File.Delete(temp); }
            }
        }

        var bytes = Encoding.Latin1.GetBytes(text);
        var nameOfLayout = directory + "_" + Convert.ToHexString(SHA256.HashData(bytes))[..12].ToLowerInvariant() + ".ltx";
        var location = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(game.ToUpperInvariant())))[..10];
        var run = Path.Combine(game, "run_" + nameOfLayout[..^4] + "_" + location);
        Directory.CreateDirectory(run);
        Physical(run);
        var target = Path.Combine(run, nameOfLayout);
        if (File.Exists(target))
        {
            Physical(target);
            if (!File.ReadAllBytes(target).SequenceEqual(bytes)) throw new IOException("Module layout file changed.");
        }
        else
        {
            using var stream = new FileStream(target, FileMode.CreateNew, FileAccess.Write);
            stream.Write(bytes);
        }
        return new(run, nameOfLayout, fingerprint, packages, appData);
    }
}
