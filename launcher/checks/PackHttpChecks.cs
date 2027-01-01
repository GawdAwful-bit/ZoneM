using System.Net;
using System.Net.Http;
using System.Reflection;

namespace ZoneM;

public static class PackHttpChecks
{
    public static void Run()
    {
        var manifest = PackHttp.Manifest("https://Mods.example.com:443/packs/a-1.2~x_manifest.json");
        Check(manifest.Host == "mods.example.com" && manifest.Port == 443 &&
            manifest.AbsolutePath == "/packs/a-1.2~x_manifest.json", "public manifest URL");
        var prefix = "https://mods.example.com/";
        Check(PackHttp.Manifest(prefix + new string('a', 320 - prefix.Length - 5) + ".json").AbsoluteUri.Length == 320,
            "manifest URL length boundary");

        foreach (var invalid in new[]
        {
            "http://mods.example.com/manifest.json", "//mods.example.com/manifest.json",
            "https://user:pass@mods.example.com/manifest.json", "https://mods.example.com:444/manifest.json",
            "https://mods.example.com:0443/manifest.json", "https://mods.example.com./manifest.json",
            "https://localhost/manifest.json", "https://mods.local/manifest.json", "https://mods.internal/manifest.json",
            "https://mods.home.arpa/manifest.json", "https://mods..example.com/manifest.json",
            "https://-mods.example.com/manifest.json", "https://127.0.0.1/manifest.json",
            "https://127.1/manifest.json", "https://0x7f000001/manifest.json", "https://[::1]/manifest.json",
            "https://mods.example.com//manifest.json", "https://mods.example.com/a/../manifest.json",
            "https://mods.example.com/./manifest.json", "https://mods.example.com/%2e%2e/manifest.json",
            "https://mods.example.com/a%2fmanifest.json", "https://mods.example.com/a\\manifest.json",
            "https://mods.example.com/manifest.json?x=1", "https://mods.example.com/manifest.json#x",
            "https://mods.example.com/manifest.json\n", "https://mods.example.com/a b.json",
            "https://mods.example.com/manifest.json/", "https://mods.example.com/pack.zip",
            prefix + new string('a', 321 - prefix.Length - 5) + ".json"
        })
            Reject(() => PackHttp.Manifest(invalid));

        var publicIPv4 = typeof(PackHttp).GetMethod("IsPublicIPv4", BindingFlags.NonPublic | BindingFlags.Static)!
            .CreateDelegate<Func<IPAddress, bool>>();
        foreach (var blocked in new[]
        {
            "0.1.2.3", "10.0.0.1", "100.64.0.1", "100.127.255.255", "127.0.0.1", "169.254.169.254",
            "172.16.0.1", "172.31.255.255", "192.0.0.9", "192.0.2.1", "192.88.99.1",
            "192.168.0.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.1",
            "224.0.0.1", "240.0.0.1", "255.255.255.255", "::1", "::ffff:8.8.8.8", "2001:4860::1"
        })
            Check(!publicIPv4(IPAddress.Parse(blocked)), "blocked address " + blocked);
        foreach (var allowed in new[] { "8.8.8.8", "100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0" })
            Check(publicIPv4(IPAddress.Parse(allowed)), "public address " + allowed);

        using var production = PackHttp.Create();
        Check(production.Timeout == TimeSpan.FromSeconds(30), "bounded request timeout");
        var capture = new CaptureTransport();
        var guardType = typeof(PackHttp).GetNestedType("DownloadGuard", BindingFlags.NonPublic)!;
        var guard = (HttpMessageHandler)Activator.CreateInstance(guardType,
            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic, null, [capture], null)!;
        using var client = new HttpClient(guard);
        Reject(() => client.GetAsync("http://mods.example.com:443/pack.zip").GetAwaiter().GetResult());
        using var credentialed = new HttpRequestMessage(HttpMethod.Get, new Uri(manifest, "pack.zip"));
        credentialed.Headers.TryAddWithoutValidation("Authorization", "Bearer fixture");
        Reject(() => client.SendAsync(credentialed).GetAwaiter().GetResult());
        Check(capture.Calls == 0, "invalid requests never reached transport");

        var longDirectory = PackHttp.Manifest(prefix + new string('a', 320 - prefix.Length - 6) + "/.json");
        using var sibling = new HttpRequestMessage(HttpMethod.Get, new Uri(longDirectory, new string('a', 64) + ".bin"))
        {
            Version = HttpVersion.Version30,
            VersionPolicy = HttpVersionPolicy.RequestVersionOrHigher
        };
        using var response = client.SendAsync(sibling).GetAwaiter().GetResult();
        Check(capture.Calls == 1 && response.IsSuccessStatusCode, "valid sibling reaches transport");
        Check(sibling.Version == HttpVersion.Version11 && sibling.VersionPolicy == HttpVersionPolicy.RequestVersionExact,
            "requests use the TCP connection guard");
        Console.WriteLine("PASS pack URL and download transport guards");
    }

    private sealed class CaptureTransport : HttpMessageHandler
    {
        public int Calls { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Calls++;
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK));
        }
    }

    private static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    private static void Reject(Action action)
    {
        try { action(); }
        catch (ArgumentException) { return; }
        throw new Exception("Invalid pack input was accepted.");
    }
}
