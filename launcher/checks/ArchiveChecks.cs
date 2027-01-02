using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using ZoneM;

static class ArchiveChecks
{
    private sealed record Entry(string Name, string Text = "", int Attributes = 0);

    public static async Task Run()
    {
        var layout = Stock("fsgame.ltx", "layout");
        var scripts = Stock(Path.Combine("db", "configs", "scripts.db0"), "scripts");
        var manifest = new[] { layout, scripts };
        var temp = Directory.CreateTempSubdirectory("ZoneM archive checks ");
        try
        {
            foreach (var prefix in new[] { "", "Anomaly 1.5.3/Portable/" })
            {
                using var zip = MakeZip(new(prefix + "FSGAME.LTX", "layout"),
                    new(prefix + "db\\configs\\scripts.db0", "scripts"),
                    new(prefix + "gamedata/"), new(prefix + "gamedata/addon.script", "addon"),
                    new(prefix + "appdata/character.key", "private"), new(prefix + "setup.exe", "unused"));
                using var archive = AnomalyZip.Open(zip, manifest);
                var game = Path.Combine(temp.FullName, prefix.Length == 0 ? "flat" : "wrapped");
                foreach (var file in manifest)
                {
                    await using var input = archive.OpenEntry(file.RelativePath);
                    await StockInstaller.CopyStockAsync(input, game, file, new byte[3]);
                }
                Require(File.ReadAllText(Path.Combine(game, scripts.RelativePath)) == "scripts" &&
                    Directory.EnumerateFiles(game, "*", SearchOption.AllDirectories).Count() == manifest.Length,
                    "Only the verified manifest files may be written");
            }

            var root = new[] { new Entry("fsgame.ltx", "layout"), new Entry("db/configs/scripts.db0", "scripts") };
            foreach (var unsafeEntry in new[]
            {
                new Entry("../outside"), new Entry("db/../outside"), new Entry("/outside"),
                new Entry("C:/outside"), new Entry("\\\\host\\share\\file"), new Entry("db/stream:data"),
                new Entry("db/trailing. "), new Entry("db/LPT1.txt"), new Entry("db//file"), new Entry("db/./file"),
                new Entry("Db/Configs/Scripts.db0", "scripts"), new Entry("DB"),
                new Entry("link", "unread", unchecked((int)0xa0000000)),
                new Entry("reparse", Attributes: (int)FileAttributes.ReparsePoint),
            }) CheckRejected(manifest, [..root, unsafeEntry]);

            CheckRejected(manifest, [root[0]]);
            CheckRejected(manifest, [root[0], root[1] with { Text = "short" }]);
            CheckRejected(manifest, [root[0], root[1] with { Name = "other/" + root[1].Name }]);
            CheckRejected(manifest, [..root, ..root.Select(entry => entry with { Name = "other/" + entry.Name })]);

            using var tampered = MakeZip(root[0], root[1] with { Text = "corrupt" });
            using var altered = AnomalyZip.Open(tampered, manifest);
            await using var corrupted = altered.OpenEntry(scripts.RelativePath);
            await Reject(() => StockInstaller.CopyStockAsync(corrupted, Path.Combine(temp.FullName, "bad-hash"), scripts, new byte[3]));
            using var oversized = new MemoryStream(Encoding.UTF8.GetBytes("scriptstoo much"));
            var bounded = Path.Combine(temp.FullName, "bounded");
            await Reject(() => StockInstaller.CopyStockAsync(oversized, bounded, scripts, new byte[3]));
            Require(new FileInfo(Path.Combine(bounded, scripts.RelativePath)).Length <= scripts.Size,
                "Copy length must remain bounded by the manifest");

            var invalidSource = Path.Combine(temp.FullName, "invalid-source.zip");
            using (var invalid = MakeZip(new Entry("../outside"))) File.WriteAllBytes(invalidSource, invalid.ToArray());
            var target = Path.Combine(temp.FullName, "Game");
            await Reject(() => StockInstaller.InstallAsync(invalidSource, target, "missing-archive.zip", new Progress<string>()));
            var sevenZip = Path.Combine(temp.FullName, "source.7z");
            File.WriteAllBytes(sevenZip, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
            await Reject(() => StockInstaller.InstallAsync(sevenZip, target, "missing-archive.zip", new Progress<string>()));
            Require(!Directory.Exists(target) && !Directory.EnumerateDirectories(temp.FullName, ".zonem-install-*").Any(),
                "An unsupported or invalid source must fail before destination staging");
        }
        finally
        {
            temp.Delete(recursive: true);
        }
        Console.WriteLine("PASS Anomaly ZIP roots, allowlisted streaming, content verification and unsafe entry rejection");
    }

    private static StockInstaller.StockFile Stock(string name, string text)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        return new StockInstaller.StockFile(name, bytes.Length, SHA256.HashData(bytes));
    }

    private static MemoryStream MakeZip(params Entry[] entries)
    {
        var stream = new MemoryStream();
        using (var archive = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
        {
            foreach (var entry in entries)
            {
                var file = archive.CreateEntry(entry.Name);
                file.ExternalAttributes = entry.Attributes;
                using var output = file.Open();
                output.Write(Encoding.UTF8.GetBytes(entry.Text));
            }
        }
        stream.Position = 0;
        return stream;
    }

    private static void CheckRejected(StockInstaller.StockFile[] manifest, Entry[] entries)
    {
        using var zip = MakeZip(entries);
        try { using var opened = AnomalyZip.Open(zip, manifest); }
        catch (InvalidDataException) { return; }
        throw new Exception("Invalid archive accepted: " + string.Join(", ", entries.Select(entry => entry.Name)));
    }

    private static async Task Reject(Func<Task> work)
    {
        try { await work(); }
        catch (InvalidDataException) { return; }
        throw new Exception("Invalid archive installation input accepted.");
    }

    private static void Require(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }
}
