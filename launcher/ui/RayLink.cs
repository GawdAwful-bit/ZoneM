using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace ZoneM;

public sealed record Server(string Name, string Host, int Port, string? Mods = null)
{
    public bool Stock { get; init; }
    [JsonIgnore] public string Address => $"{Host}:{Port}";
    [JsonIgnore] public string Description => Address + (Stock ? "   ·   Stock RayLink" : Mods == null ? "   ·   Freeplay" : "   ·   Server mods");
    [JsonIgnore] public string Invite => Mods == null ? Address : $"zonem://{Address}?mods={Mods}";

    public static Server FromInvite(string label, string text)
    {
        const string prefix = "zonem://";
        text = text.Trim();
        if (!text.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return Parse(label, text);
        var parts = text[prefix.Length..].Split("?mods=", StringSplitOptions.None);
        if (parts.Length != 2 || parts.Any(s => s.Length == 0 || s.Any(char.IsWhiteSpace)))
            throw new ArgumentException("Paste the complete ZoneM invite.");
        return Parse(label, parts[0], parts[1]);
    }

    public static Server Parse(string label, string input, string? mods = null)
    {
        var parts = input.Trim().Split(':');
        var host = parts[0].ToLowerInvariant();
        int port = 27960;
        if (parts.Length > 2 || (parts.Length == 2 && (!Regex.IsMatch(parts[1], @"\A[0-9]{1,5}\z") ||
            !int.TryParse(parts[1], out port) || port is < 1 or > 65535)))
            throw new ArgumentException("Use an IPv4 address or hostname and a UDP port from 1 to 65535.");
        if (host.Length is < 1 or > 253 || host.Split('.').Any(x =>
            !Regex.IsMatch(x, @"\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z")) ||
            ((IPAddress.TryParse(host, out var ip) || Regex.IsMatch(host, @"^[.0-9]+$")) && ip?.ToString() != host))
            throw new ArgumentException("Enter a valid hostname or IPv4 address.");
        label = label.Trim();
        if (label.Length > 48 || label.Any(char.IsControl)) throw new ArgumentException("Choose a shorter label.");
        if (mods != null) PackHttp.Manifest(mods);
        return new(label.Length == 0 ? host[..Math.Min(host.Length, 48)] : label, host, port, mods);
    }
}

public sealed record Settings(string Game, string Nick, string Last, List<Server> Saved, string? LastMods = null)
{
    public static Settings Load(string folder)
    {
        var path = Path.Combine(folder, "ZoneM.json");
        if (!File.Exists(path)) return new(Path.Combine(folder, "Game"), "", "", []);
        var settings = JsonSerializer.Deserialize<Settings>(File.ReadAllText(path));
        if (settings is not { Game: not null, Nick: not null, Last: not null, Saved: not null } ||
            settings.Saved.Any(s => s is null || s.Name is null || s.Host is null || (s.Stock && s.Mods != null) || Server.Parse(s.Name, s.Address, s.Mods) != (s with { Stock = false })))
            throw new InvalidDataException("Invalid ZoneM.json. Move it aside and reopen ZoneM.");
        return settings;
    }

    public void Save(string folder)
    {
        var path = Path.Combine(folder, "ZoneM.json");
        var tmp = path + "." + Guid.NewGuid();
        try
        {
            File.WriteAllText(tmp, JsonSerializer.Serialize(this));
            File.Move(tmp, path, true);
        }
        finally { File.Delete(tmp); }
    }
}

public static class RayLink
{
    public const string Image = "AnomalyCoopDX11AVX.exe";
    public static string Client(string input)
    {
        var path = Path.GetFullPath(input);
        if (File.Exists(path))
        {
            if (!Path.GetFileName(path).Equals(Image, StringComparison.OrdinalIgnoreCase) ||
                !Path.GetFileName(Path.GetDirectoryName(path))!.Equals("bin", StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("Select bin\\" + Image + " in the RayLink installation.");
            path = Path.GetDirectoryName(Path.GetDirectoryName(path))!;
        }
        foreach (var file in new[] { "fsgame.ltx", "bin/" + Image, "gamedata/scripts/coop_menu.script", "db/configs/scripts.db0" })
            if (!File.Exists(Path.Combine(path, file))) throw new FileNotFoundException("RayLink client missing " + file);
        return path;
    }

    public static ProcessStartInfo Command(string game, string name, Server endpoint)
    {
        game = Client(game);
        var server = Server.Parse(endpoint.Name, endpoint.Address, endpoint.Mods);
        if (!Regex.IsMatch(name, @"\A[A-Za-z0-9_][A-Za-z0-9_-]{1,23}\z"))
            throw new ArgumentException("Use 2–24 letters, numbers, underscores or hyphens. Start with a letter, number or underscore.");
        return new(Path.Combine(game, "bin", Image))
        {
            WorkingDirectory = game, UseShellExecute = false,
            ArgumentList = { "-coop_nick", name, "-coop_connect", server.Address }
        };
    }

    public static void UseModules(ProcessStartInfo command, string root, string set)
    {
        if (set == Modules.Stock) return;
        var layout = Modules.Build(root, set, Path.Combine(command.WorkingDirectory, "fsgame.ltx"));
        ApplyLayout(command, layout);
    }

    public static void ApplyLayout(ProcessStartInfo command, Modules.Layout layout)
    {
        GameMount.Prepare(layout);
        // A first join can lose foreground focus while the engine initializes.
        // Let it keep processing the server's offer. Never change an existing profile.
        var user = Path.Combine(layout.Root, layout.AppData, "user.ltx");
        if (!File.Exists(user))
        {
            using var fresh = new FileStream(user, FileMode.CreateNew, FileAccess.Write);
            fresh.Write("g_always_active on\r\n"u8);
        }
        command.WorkingDirectory = layout.Root;
        command.FileName = Path.Combine(layout.Root, "bin", Image);
        command.ArgumentList.Insert(0, "-fsltx");
        command.ArgumentList.Insert(1, layout.File);
        command.ArgumentList.Add("-zonem_launcher");
    }

    public static Process Launch(ProcessStartInfo command) =>
        Process.Start(command) ?? throw new InvalidOperationException("RayLink did not start.");
}

public static class Listings
{
    public const string Endpoint = "https://zonem-raylink.zonem-services.workers.dev/v1/servers";
    static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect = false })
        { Timeout = TimeSpan.FromSeconds(8), MaxResponseContentBufferSize = 128 * 1024 };

    public static List<Server> Parse(string content)
    {
        var entries = JsonSerializer.Deserialize<List<Server>>(content, new JsonSerializerOptions(JsonSerializerDefaults.Web))
            ?? throw new InvalidDataException("Invalid directory response.");
        if (entries.Count > 256 || entries.Any(s => s is null || string.IsNullOrWhiteSpace(s.Name) ||
            !IPAddress.TryParse(s.Host, out var ip) || ip.AddressFamily != System.Net.Sockets.AddressFamily.InterNetwork ||
            Server.Parse(s.Name, s.Address, s.Mods) != s)) throw new InvalidDataException("Invalid directory entry.");
        return entries;
    }

    public static async Task<List<Server>> Fetch() => Parse(await Http.GetStringAsync(Endpoint));
}
