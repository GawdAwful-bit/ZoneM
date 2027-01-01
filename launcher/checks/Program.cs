using ZoneM;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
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
if (args is ["--layout", var gameRoot, var moduleRoot])
{
    var command = RayLink.Command(gameRoot, "Tester", Server.Parse("", "localhost"));
    RayLink.UseModules(command, moduleRoot, "example");
    var generated = Path.Combine(command.WorkingDirectory, command.ArgumentList[1]);
    var layout = File.ReadAllText(generated);
    Check(command.ArgumentList[0] == "-fsltx" && layout.Contains("zm_") &&
        layout.Contains("appdata\\") && File.ReadAllText(Path.Combine(gameRoot, "fsgame.ltx")).Contains("gamedata\\"),
        "separate layout generated for the installed client");
    return;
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
    File.Copy(Path.Combine(AppContext.BaseDirectory, "ZoneM.dll"), Path.Combine(bin, "ZoneM.dll"));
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
    RayLink.UseModules(cmd, root, Modules.Stock);
    Exception? uiError = null;
    var thread = new Thread(() =>
    {
        try
        {
            var window = new MainWindow(root);
            var button = (Button)window.FindName("Join");
            var status = (TextBlock)window.FindName("Status");
            if (!button.IsEnabled) throw new Exception(status.Text);
            SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext());
            button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            var frame = new DispatcherFrame();
            var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(50) };
            var deadline = DateTime.UtcNow.AddSeconds(10);
            timer.Tick += (_, _) => { if (button.IsEnabled || DateTime.UtcNow >= deadline) frame.Continue = false; };
            timer.Start();
            Dispatcher.PushFrame(frame);
            timer.Stop();
            if (status.Text != "RayLink closed.") throw new Exception(status.Text);
            window.Close();
        }
        catch (Exception ex) { uiError = ex; }
        finally { Dispatcher.CurrentDispatcher.InvokeShutdown(); }
    });
    thread.SetApartmentState(ApartmentState.STA);
    thread.Start();
    thread.Join();
    if (uiError != null) throw uiError;
    Check(File.ReadAllText(Path.Combine(root, "capture.json")) ==
        JsonSerializer.Serialize(new[] { "-coop_nick", "Scout", "-coop_connect", "host.example:49379" }),
        "WPF Join button, client process, working directory and arguments");
    Check(File.ReadAllText(Path.Combine(root,"appdata/coop_player.key")) == "sentinel", "existing RayLink key untouched");
    Check(Listings.Parse("[{\"name\":\"Zone\",\"host\":\"8.8.8.8\",\"port\":27960}]").Single().Address ==
        "8.8.8.8:27960", "server browser entry");

    var layout = Path.Combine(root, "fsgame.ltx");
    const string originalLayout = "$app_data_root$ = true | false | $fs_root$ | appdata_server\\\r\n$game_data$ = true | true | $fs_root$ | gamedata\\\r\n";
    File.WriteAllText(layout, originalLayout);
    var mods = Path.Combine(root, "Modules");
    void Write(string path, string body)
    {
        path = Path.Combine(mods, path);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, body);
    }
    void Package(string id, string file, Dictionary<string, string>? requires = null)
    {
        Write($"packages/{id}/module.json", JsonSerializer.Serialize(new { id, version = "1.0.0", requires }));
        Write($"packages/{id}/gamedata/scripts/{file}.script", id);
    }
    Modules.Layout Build() => Modules.Build(mods, "set", layout);
    void Invalid(string message)
    {
        try { Build(); }
        catch (Exception e) when (e is IOException or InvalidDataException) { Check(true, message); return; }
        throw new Exception("Unsafe set accepted " + message);
    }
    Write("sets/set.json", "{\"feature\":\"1.0.0\"}");
    Package("feature", "feature", new() { ["base"] = "1.0.0" });
    Invalid("missing dependency rejected");
    Package("base", "base", new() { ["feature"] = "1.0.0" });
    Invalid("dependency cycles rejected");
    Package("base", "base");
    Check(Modules.Choices(mods).SequenceEqual(new[] { Modules.Stock, "set" }), "stock selected first");
    var built = Build();
    Check(built.Packages.SequenceEqual(new[] { "base@1.0.0", "feature@1.0.0" }) && built.File == Build().File,
        "repeatable dependency resolution");
    Check(File.ReadAllText(Path.Combine(root, built.File)).Contains("appdata_server\\") &&
        File.ReadAllText(layout) == originalLayout, "server save location and base layout preserved");
    RayLink.UseModules(cmd, mods, "set");
    Check(cmd.ArgumentList.Take(2).SequenceEqual(new[] { "-fsltx", built.File }), "opt-in layout argument");
    Write("sets/set.json", "{\"feature\":\"2.0.0\"}");
    Invalid("wrong version rejected");
    Write("sets/set.json", "{\"feature\":\"1.0.0\"}");
    Write("packages/base/gamedata/scripts/coop_menu.script", "conflict");
    Invalid("stock file override refused");
    File.Delete(Path.Combine(mods, "packages/base/gamedata/scripts/coop_menu.script"));
    Write("packages/base/gamedata/scripts/custom.dll", "invalid");
    Invalid("unsupported binary rejected");
    File.Delete(Path.Combine(mods, "packages/base/gamedata/scripts/custom.dll"));
    File.WriteAllText(Path.Combine(root, "zm_" + built.Fingerprint[..20], "scripts/base.script"), "changed");
    Invalid("tampered module layout rejected");
    var clean = RayLink.Command(root, "Scout", server);
    RayLink.UseModules(clean, mods, Modules.Stock);
    Check(!clean.ArgumentList.Contains("-fsltx") && !File.Exists(Path.Combine(root,"gamedata/scripts/base.script")),
        "stock mode restored without modifying game files");
}
finally { tmp.Delete(true); }
