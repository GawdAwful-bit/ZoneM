using ZoneM;
using System.Text.Json;
using System.Security.Cryptography;

if (args is ["-coop_nick", _, "-coop_connect", _])
{
    File.WriteAllText("capture.json", JsonSerializer.Serialize(args));
    return;
}
void Check(bool ok, string message)
{
    if (!ok) throw new Exception(message);
    Console.WriteLine("PASS " + message);
}
void Reject(Action action)
{
    try { action(); } catch (ArgumentException) { return; }
    throw new Exception("Bad input accepted.");
}
if (args is ["--install", var source, var destination, var archive])
{
    var path = await StockInstaller.InstallAsync(source, destination, archive == "-" ? null : archive,
        new Progress<string>(s => { if (!s.StartsWith("Copying")) Console.WriteLine(s); }));
    var info = RayLink.Command(path, "Test", Server.Parse("", "127.0.0.1:49379"));
    using var exe = File.OpenRead(info.FileName);
    Check(Convert.ToHexString(SHA256.HashData(exe)).ToLowerInvariant() ==
        "ed9f67f798e6c942b1156c169f7c1ce9bba4975ae74f7ac934d687d95569d42e", "installed unmodified b102 client");
    Check(!Directory.Exists(Path.Combine(path, "appdata")), "no saves or keys imported");
    return;
}
var tmp = Directory.CreateTempSubdirectory("ZoneM checks ");
try
{
    var root = tmp.FullName;
    var bin = Directory.CreateDirectory(Path.Combine(root, "bin")).FullName;
    foreach (var ext in new[] { ".dll", ".deps.json", ".runtimeconfig.json" })
        File.Copy(Path.Combine(AppContext.BaseDirectory, "Checks" + ext), Path.Combine(bin, "Checks" + ext));
    var fake = Path.Combine(bin, RayLink.Image);
    File.Copy(Path.Combine(AppContext.BaseDirectory, "Checks.exe"), fake);
    foreach (var file in new[] { "fsgame.ltx", "db/configs/scripts.db0", "gamedata/scripts/coop_menu.script", "appdata/coop_player.key" })
    {
        var path = Path.Combine(root, file);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, "sentinel");
    }
    Check(RayLink.Client(fake) == root, "EXE selection");
    var server = Server.Parse("A", "Host.Example:49379");
    Check(Server.Parse("", "localhost").Port == 27960, "default UDP port");
    foreach (var bad in new[] { "", "-coop_host", "a:0", "a:65536", "host:4 -dbg", "127.1", "1.2.3.999", "example/host", "::1" })
        Reject(() => Server.Parse("", bad));
    Reject(() => RayLink.Command(root, "A -dbg", server));
    var original = new Settings(root, "Scout", server.Address, [server]);
    original.Save(root);
    var restored = Settings.Load(root);
    Check(restored.Saved.Single() == server && restored.Nick == original.Nick, "saved server and nickname");
    var cmd = RayLink.Command(restored.Game, restored.Nick, restored.Saved.Single());
    using var child = RayLink.Launch(cmd);
    if (!child.WaitForExit(10000)) { child.Kill(); throw new Exception("Capture timeout"); }
    Check(child.ExitCode == 0 && File.ReadAllText(Path.Combine(root, "capture.json")) ==
        JsonSerializer.Serialize(new[] { "-coop_nick", "Scout", "-coop_connect", "host.example:49379" }),
        "client process, working directory and arguments");
    Check(File.ReadAllText(Path.Combine(root,"appdata/coop_player.key")) == "sentinel", "existing RayLink key untouched");
    Check(Listings.Parse("[{\"name\":\"Zone\",\"host\":\"8.8.8.8\",\"port\":27960}]").Single().Address ==
        "8.8.8.8:27960", "server browser entry");
}
finally { tmp.Delete(true); }
