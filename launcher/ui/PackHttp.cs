using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text.RegularExpressions;

namespace ZoneM;

public static class PackHttp
{
    private const int HttpsPort = 443;
    private static readonly Regex DnsLabel = new(@"\A[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\z");
    private static readonly Regex UrlPath = new(@"\A/[a-zA-Z0-9._~/-]+\z");
    private static readonly HashSet<string> LocalSuffixes = new(StringComparer.OrdinalIgnoreCase)
    {
        "alt", "arpa", "corp", "example", "home", "internal", "intranet", "invalid",
        "lan", "local", "localdomain", "localhost", "onion", "private", "test"
    };

    public static Uri Manifest(string value) => ValidateUrl(value, manifest: true);

    public static HttpClient Create()
    {
        var transport = new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            UseProxy = false,
            Credentials = null,
            ConnectTimeout = TimeSpan.FromSeconds(10),
            PooledConnectionLifetime = TimeSpan.FromMinutes(1),
            MaxResponseHeadersLength = 32,
            ConnectCallback = ConnectAsync
        };
        return new HttpClient(new DownloadGuard(transport)) { Timeout = TimeSpan.FromSeconds(30) };
    }

    private static Uri ValidateUrl(string value, bool manifest)
    {
        const string https = "https://";
        // A sibling blob name can be longer than the manifest filename it replaces.
        int limit = manifest ? 320 : 384;
        if (value is null || value.Length > limit || !value.StartsWith(https, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Expected a public HTTPS pack URL.", nameof(value));

        int slash = value.IndexOf('/', https.Length);
        if (slash < 0)
            throw new ArgumentException("Expected a file path in the pack URL.", nameof(value));
        string host = value[https.Length..slash], path = value[slash..];
        if (host.EndsWith(":443", StringComparison.Ordinal))
            host = host[..^4];

        if (!PublicDnsName(host) || !UrlPath.IsMatch(path) || path.Contains("//", StringComparison.Ordinal) ||
            path.EndsWith('/') || path.Split('/').Any(part => part is "." or "..") ||
            (manifest && !path.EndsWith(".json", StringComparison.OrdinalIgnoreCase)) ||
            !Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Port != HttpsPort ||
            !string.Equals(uri.IdnHost, host, StringComparison.OrdinalIgnoreCase) || uri.AbsolutePath != path)
            throw new ArgumentException("Expected a public HTTPS pack URL with a simple file path.", nameof(value));
        return uri;
    }

    private static bool PublicDnsName(string host)
    {
        if (host.Length is 0 or > 253 || IPAddress.TryParse(host, out _))
            return false;
        string[] labels = host.Split('.');
        return labels.Length >= 2 && labels.All(label => DnsLabel.IsMatch(label)) &&
            char.IsAsciiLetter(labels[^1][0]) && !LocalSuffixes.Contains(labels[^1]);
    }

    internal static bool IsPublicIPv4(IPAddress address)
    {
        if (address.AddressFamily != AddressFamily.InterNetwork)
            return false;
        byte[] bytes = address.GetAddressBytes();
        return bytes[0] switch
        {
            0 or 10 or 127 or >= 224 => false,
            100 => bytes[1] is < 64 or > 127,
            169 => bytes[1] != 254,
            172 => bytes[1] is < 16 or > 31,
            192 => (bytes[1], bytes[2]) is not ((0, 0) or (0, 2) or (88, 99) or (168, _)),
            198 => (bytes[1], bytes[2]) is not ((18 or 19, _) or (51, 100)),
            203 => (bytes[1], bytes[2]) is not (0, 113),
            _ => true
        };
    }

    private static async ValueTask<Stream> ConnectAsync(SocketsHttpConnectionContext context, CancellationToken cancellationToken)
    {
        var endpoint = context.DnsEndPoint;
        if (endpoint.Port != HttpsPort || !PublicDnsName(endpoint.Host))
            throw new HttpRequestException("Invalid pack download endpoint.");

        // Resolve an absolute DNS name. Connect by address so a later DNS answer cannot change this socket's destination.
        var addresses = await Dns.GetHostAddressesAsync(endpoint.Host + ".", AddressFamily.InterNetwork, cancellationToken)
            .ConfigureAwait(false);
        if (addresses.Length == 0 || addresses.Any(address => !IsPublicIPv4(address)))
            throw new HttpRequestException("Pack download host must resolve to public IPv4 addresses.");

        SocketException? lastFailure = null;
        foreach (var address in addresses)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
            try
            {
                await socket.ConnectAsync(new IPEndPoint(address, HttpsPort), cancellationToken).ConfigureAwait(false);
                return new NetworkStream(socket, ownsSocket: true);
            }
            catch (SocketException error)
            {
                socket.Dispose();
                lastFailure = error;
            }
            catch
            {
                socket.Dispose();
                throw;
            }
        }
        throw new HttpRequestException("Could not connect to the pack download host.", lastFailure);
    }

    private sealed class DownloadGuard(HttpMessageHandler transport) : DelegatingHandler(transport)
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Guard(request);
            return base.SendAsync(request, cancellationToken);
        }

        protected override HttpResponseMessage Send(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Guard(request);
            throw new NotSupportedException("Use an asynchronous pack download.");
        }

        private static void Guard(HttpRequestMessage request)
        {
            _ = ValidateUrl(request.RequestUri?.OriginalString ?? "", manifest: false);
            if ((request.Method != HttpMethod.Get && request.Method != HttpMethod.Head) || request.Content is not null ||
                request.Headers.Host is not null || request.Headers.Contains("Authorization") ||
                request.Headers.Contains("Proxy-Authorization") || request.Headers.Contains("Cookie"))
                throw new ArgumentException("Pack downloads use a plain GET or HEAD request.");

            // Keep all requests on the TCP path covered by ConnectCallback.
            request.Version = HttpVersion.Version11;
            request.VersionPolicy = HttpVersionPolicy.RequestVersionExact;
        }
    }
}
