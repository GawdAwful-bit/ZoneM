using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace ZoneM;

// Local, explicitly selected packages only. No scripts are ever executed by ZoneM.
public static class Modules
{
    public const string Stock = "Stock RayLink";
    public sealed record Layout(string File, string Fingerprint, string[] Packages);
    sealed record Package(string Id, string Version, Dictionary<string,string>? Requires);
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
        { UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow };
    static bool Valid(string? id) => id != null && Regex.IsMatch(id, @"\A[a-z][a-z0-9_-]{0,39}\z");
    static void Physical(string path)
    {
        if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("Links are not supported in a module layout. " + path);
    }

    public static string[] Choices(string root)
    {
        var sets = Path.Combine(root, "sets");
        if (!Directory.Exists(sets)) return [Stock];
        return [Stock, ..Directory.EnumerateFiles(sets, "*.json").Select(f => Path.GetFileNameWithoutExtension(f))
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

    public static Layout Build(string root, string set, string baseLayout)
    {
        if (!Valid(set)) throw new InvalidDataException("Choose a local module set.");
        root = Path.GetFullPath(root);
        baseLayout = Path.GetFullPath(baseLayout);
        string game = Path.GetDirectoryName(baseLayout)!;
        Physical(root);
        Physical(Path.Combine(root, "sets"));
        Physical(Path.Combine(root, "packages"));
        Physical(game);
        Physical(baseLayout);
        var selected = Read<Dictionary<string,string>>(Path.Combine(root, "sets", set + ".json"));
        if (selected.Count == 0) throw new InvalidDataException("Empty set. Use Stock RayLink.");
        var files = new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        var versions = new Dictionary<string,string>();
        var visiting = new HashSet<string>();
        void Include(string folder, bool addon)
        {
            int count = 0;
            foreach (var file in Files(folder))
            {
                string rel = Path.GetRelativePath(folder, file).Replace('\\', '/');
                if (addon && !Regex.IsMatch(rel,
                    @"\A(?:scripts/[a-z0-9_-]+\.script|configs/(?:[a-z0-9_-]+/)*[a-z0-9_-]+\.(?:ltx|xml))\z"))
                    throw new InvalidDataException("Unsupported module file " + rel);
                if (!files.TryAdd(rel, file)) throw new InvalidDataException("File conflict at " + rel);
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
        var data = new Regex(@"(?im)^(\s*\$game_data\$\s*=[^;\r\n]*\|\s*\$fs_root\$\s*\|\s*)gamedata[\\/](?=[ \t]*(?:;|\r?$))");
        if (data.Matches(text).Count != 1) throw new InvalidDataException("Choose the original RayLink filesystem layout.");
        Include(Path.Combine(game, "gamedata"), false);
        foreach (var spec in selected.OrderBy(x => x.Key, StringComparer.Ordinal)) Resolve(spec.Key, spec.Value);
        var packages = versions.Select(x => x.Key + "@" + x.Value).ToArray();
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData(JsonSerializer.SerializeToUtf8Bytes(packages));
        var digests = new Dictionary<string,byte[]>(StringComparer.OrdinalIgnoreCase);
        foreach (var (name, path) in files)
        {
            hash.AppendData(Encoding.UTF8.GetBytes(name + "\0"));
            hash.AppendData(digests[name] = Digest(path));
        }
        var fingerprint = Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant();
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
                    var to = Path.Combine(stage, name);
                    Directory.CreateDirectory(Path.GetDirectoryName(to)!);
                    File.Copy(path, to);
                }
                Validate(stage);
                Directory.Move(stage, output);
            }
            finally { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
        }
        else Validate(output);

        void Validate(string folder)
        {
            var remaining = new Dictionary<string,byte[]>(digests, StringComparer.OrdinalIgnoreCase);
            foreach (var file in Files(folder))
            {
                var name = Path.GetRelativePath(folder, file).Replace('\\','/');
                if (!remaining.Remove(name, out var expected) || !Digest(file).SequenceEqual(expected))
                    throw new IOException("Module layout changed. Unexpected or modified file " + name);
            }
            if (remaining.Count > 0) throw new IOException("Module layout is incomplete.");
        }

        var bytes = Encoding.Latin1.GetBytes(data.Replace(text, m => m.Groups[1].Value + directory + "\\"));
        var nameOfLayout = directory + "_" + Convert.ToHexString(SHA256.HashData(bytes))[..12].ToLowerInvariant() + ".ltx";
        var target = Path.Combine(game, nameOfLayout);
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
        return new(nameOfLayout, fingerprint, packages);
    }
}
