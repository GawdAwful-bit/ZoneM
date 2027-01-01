using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace ZoneM;

// RayLink fingerprints scripts on both sides. Only the dedicated role enforces the policy,
// but the server and connecting clients must select the same script bytes.
internal static class Freeplay
{
    sealed record Edit(int At, int Remove, string[] Add);
    sealed record Patch(string Path, string Before, string After, Edit[] Edits);
    static string Hash(byte[] data) => Convert.ToHexString(SHA256.HashData(data));

    public static Dictionary<string,byte[]> Prepare(IReadOnlyDictionary<string,string> files)
    {
        using var source = typeof(Freeplay).Assembly.GetManifestResourceStream("freeplay.json")
            ?? throw new InvalidDataException("Missing ZoneM freeplay definition.");
        var patches = JsonSerializer.Deserialize<Patch[]>(source, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        if (patches is not { Length: 2 }) throw new InvalidDataException("Incomplete freeplay definition.");
        var output = new Dictionary<string,byte[]>(StringComparer.OrdinalIgnoreCase);
        foreach (var patch in patches)
        {
            if (!files.TryGetValue(patch.Path, out var path)) throw new InvalidDataException("Missing RayLink file " + patch.Path);
            var bytes = File.ReadAllBytes(path);
            var hash = Hash(bytes);
            if (hash != patch.After)
            {
                if (hash != patch.Before)
                    throw new InvalidDataException("ZoneM Freeplay requires unmodified RayLink b102. Check " + patch.Path);
                var lines = Encoding.UTF8.GetString(bytes).Split('\n').ToList();
                foreach (var edit in patch.Edits)
                {
                    lines.RemoveRange(edit.At, edit.Remove);
                    lines.InsertRange(edit.At, edit.Add);
                }
                bytes = Encoding.UTF8.GetBytes(string.Join('\n', lines));
                if (Hash(bytes) != patch.After) throw new InvalidDataException("Failed to reproduce the ZoneM server fork.");
            }
            output.Add(patch.Path, bytes);
        }
        return output;
    }
}
