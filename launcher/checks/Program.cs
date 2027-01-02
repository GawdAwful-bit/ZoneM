using ZoneM;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using System.Text.Json;
using System.Security.Cryptography;

if (Path.GetFileName(Environment.ProcessPath) == RayLink.Image)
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
if (args is ["--export", var exportRoot, var exportSet, var exportLayout, var exportDestination])
{
    var result = ServerPacks.Export(exportRoot, exportSet, exportLayout, exportDestination);
    Console.WriteLine(result.Directory);
    return;
}
if (args is ["--download", var target, var url, var fingerprint])
{
    using var http = PackHttp.Create();
    var prepared = await ServerPacks.Install(http, target, Path.Combine(target,"Game"),
        Server.Parse("ZoneM check","localhost",url), review => review.Digest == fingerprint,
        new Progress<string>(Console.WriteLine), default);
    Console.WriteLine(prepared.Fingerprint);
    return;
}
if (args is ["--freeplay", var game, var ltx])
{
    var path = Path.Combine(game, ltx);
    var result = Modules.Build(".", Modules.Zone, path);
    var host = Modules.Server(".", Modules.Zone, path);
    Check(result.Fingerprint == host.Fingerprint && result.File != host.File, "identical fork content with separate layouts");
    Check(File.ReadAllText(Path.Combine(host.Root, host.File)).Contains("appdata_zonem_server\\"), "isolated server appdata");
    Console.WriteLine($"Client {result.File}  Server {host.File}");
    return;
}
if (args is ["--layout", var gameRoot, var moduleRoot])
{
    var command = RayLink.Command(gameRoot, "Tester", Server.Parse("", "localhost"));
    RayLink.UseModules(command, moduleRoot, "example");
    var generated = Path.Combine(command.WorkingDirectory, command.ArgumentList[1]);
    var layout = File.ReadAllText(generated);
    Check(command.ArgumentList[0] == "-fsltx" && layout.Contains("gamedata") && command.WorkingDirectory != gameRoot &&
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
    var withMods = server with { Mods = "https://mods.example.org/community/manifest.json" };
    Check(Server.FromInvite("A", withMods.Invite) == withMods && Server.FromInvite("A", server.Address) == server,
        "one private invite carries the endpoint and HTTPS pack");
    foreach (var bad in new[] { "zonem://host:3100", withMods.Invite + "?mods=other", "zonem://host?mods=file:///x.json",
        "zonem://host?mods=http://mods.example.org/community/manifest.json" }) Reject(() => Server.FromInvite("", bad));
    var original = new Settings(root, "Scout", server.Address, [server]);
    original.Save(root);
    var restored = Settings.Load(root);
    Check(restored.Saved.Single() == server && restored.Nick == original.Nick, "saved server and nickname");
    var cmd = RayLink.Command(restored.Game, restored.Nick, restored.Saved.Single());
    RayLink.UseModules(cmd, root, Modules.Stock);
    Check(!cmd.ArgumentList.Contains("-fsltx"), "stock RayLink uses no ZoneM layout");
    var layout = Path.Combine(root, "fsgame.ltx");
    const string originalLayout = "$app_data_root$ = true | false | $fs_root$ | appdata_server\\\r\n$game_data$ = true | true | $fs_root$ | gamedata\\\r\n";
    File.WriteAllText(layout, originalLayout);
    foreach (var script in new[] { "coop_srv_dedicated.script", "coop_srv_storyline.script" })
    {
        var file = Path.Combine("gamedata", "scripts", script);
        var sourceText = File.ReadAllText(Path.Combine("server", "RayLink", file));
        File.WriteAllText(Path.Combine(root, file), sourceText.ReplaceLineEndings("\n"));
    }
    var freeplay = Modules.Build(root, Modules.Zone, layout);
    Check(Modules.Server(root, Modules.Zone, layout).File == freeplay.File, "custom server appdata preserved");
    var normal = Path.Combine(root, "default.ltx");
    File.WriteAllText(normal, originalLayout.Replace("appdata_server", "appdata"));
    var isolated = Modules.Server(root, Modules.Zone, normal);
    Check(File.ReadAllText(Path.Combine(isolated.Root, isolated.File)).Contains("appdata_zonem_server\\") &&
        isolated.Fingerprint == freeplay.Fingerprint, "default server data separated from player");
    Check(File.Exists(Path.Combine(freeplay.Root,"db/configs/scripts.db0")) &&
        File.Exists(Path.Combine(freeplay.Root,"gamedata/scripts/modxml_zm_join.script")) &&
        !File.Exists(Path.Combine(root,"gamedata/scripts/modxml_zm_join.script")), "archive and loose files share the native mount");
    var dbMount = Path.Combine(freeplay.Root, "db");
    Directory.Delete(dbMount);
    Directory.CreateDirectory(dbMount);
    try { Modules.Server(root, Modules.Zone, layout); throw new Exception("accepted an unexpected runtime directory"); }
    catch(IOException) { Check(true, "unexpected mount blocked"); }
    Directory.Delete(dbMount);
    Check(freeplay.Packages.Length == 0, "freeplay works without optional packages");
    Exception? uiError = null;
    var thread = new Thread(() =>
    {
        try
        {
            var window = new MainWindow(root);
            if (window.FindName("Sets") != null || window.FindName("GamePath") != null)
                throw new Exception("Hosting controls on player screen");
            var settingsDialog = new LauncherSettings(root, restored);
            settingsDialog.Close();
            var picker = new ModulePicker(Path.Combine(root, "Modules"), layout);
            if (((Button)picker.FindName("SaveSet")).IsEnabled) throw new Exception("No modules installed");
            picker.Close();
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
            if (status.Text != "Game closed.") throw new Exception(status.Text);
            window.Close();
        }
        catch (Exception ex) { uiError = ex; }
        finally { Dispatcher.CurrentDispatcher.InvokeShutdown(); }
    });
    thread.SetApartmentState(ApartmentState.STA);
    thread.Start();
    thread.Join();
    if (uiError != null) throw uiError;
    Check(File.ReadAllText(Path.Combine(freeplay.Root, "capture.json")) ==
        JsonSerializer.Serialize(new[] { "-fsltx", freeplay.File, "-coop_nick", "Scout", "-coop_connect", "host.example:49379", "-zonem_launcher" }),
        "WPF Join button, client process, working directory and arguments");
    var profile = Path.Combine(freeplay.Root, freeplay.AppData, "user.ltx");
    Check(File.ReadAllText(profile).Trim() == "g_always_active on", "first join keeps receiving offers without focus");
    File.WriteAllText(profile, "g_always_active off");
    RayLink.ApplyLayout(RayLink.Command(root, "Scout", server), freeplay);
    Check(File.ReadAllText(profile) == "g_always_active off", "existing player preferences preserved");
    Check(File.ReadAllText(Path.Combine(root,"appdata/coop_player.key")) == "sentinel", "existing RayLink key untouched");
    Check(Listings.Parse("[{\"name\":\"Zone\",\"host\":\"8.8.8.8\",\"port\":27960}]").Single().Address ==
        "8.8.8.8:27960", "server browser entry");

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
    Check(Modules.Choices(mods).SequenceEqual(new[] { Modules.Zone, Modules.Stock, "set" }), "freeplay selected first");
    var built = Build();
    await ArchiveChecks.Run();
    PackHttpChecks.Run();
    await PackChecks.Run(root, mods, layout);
    Check(built.Packages.SequenceEqual(new[] { "base@1.0.0", "feature@1.0.0" }) && built.File == Build().File,
        "repeatable dependency resolution");
    var picks = Modules.Installed(mods).Where(pkg => pkg.Id == "feature").ToList();
    var created = Modules.CreateSet(mods, "local", picks, layout);
    Check(created.File == built.File && Modules.Build(mods, "local", layout).File == built.File,
        "saved selection includes dependencies and reopens with the same layout");
    try { Modules.CreateSet(mods, "local", picks, layout); throw new Exception("overwrote set"); }
    catch (IOException) { Check(true, "existing set protected"); }
    Check(File.ReadAllText(Path.Combine(built.Root, built.File)).Contains("appdata_server\\") &&
        File.ReadAllText(layout) == originalLayout, "server save location and base layout preserved");
    RayLink.UseModules(cmd, mods, "set");
    Check(cmd.ArgumentList.Take(2).SequenceEqual(new[] { "-fsltx", built.File }), "opt-in layout argument");
    Write("sets/set.json", "{\"feature\":\"2.0.0\"}");
    Invalid("wrong version rejected");
    Write("sets/set.json", "{\"feature\":\"1.0.0\"}");
    Write("packages/base/gamedata/scripts/coop_menu.script", "conflict");
    Invalid("stock file override refused");
    try { Modules.CreateSet(mods, "bad", picks, layout); throw new Exception("stored invalid set"); }
    catch (InvalidDataException) { Check(!File.Exists(Path.Combine(mods,"sets/bad.json")), "invalid set never published"); }
    File.Delete(Path.Combine(mods, "packages/base/gamedata/scripts/coop_menu.script"));
    Write("packages/base/gamedata/scripts/custom.dll", "invalid");
    Invalid("unsupported binary rejected");
    File.Delete(Path.Combine(mods, "packages/base/gamedata/scripts/custom.dll"));
    File.WriteAllText(Path.Combine(root, "zm_" + built.Fingerprint[..20], "scripts/base.script"), "changed");
    Invalid("tampered module layout rejected");
    File.AppendAllText(Path.Combine(root, "gamedata/scripts/coop_srv_dedicated.script"), "--changed");
    Invalid("unrecognized server source refused");
    var clean = RayLink.Command(root, "Scout", server);
    RayLink.UseModules(clean, mods, Modules.Stock);
    Check(!clean.ArgumentList.Contains("-fsltx") && !clean.ArgumentList.Contains("-zonem_launcher") &&
        !File.Exists(Path.Combine(root,"gamedata/scripts/modxml_zm_return.script")) &&
        !File.Exists(Path.Combine(root,"gamedata/scripts/base.script")),
        "stock mode restored without modifying game files");
}
finally
{
    // Remove junctions themselves before cleaning the disposable folder. Recursive
    // .NET deletion may try to dismount them as volumes on non-elevated Windows.
    foreach (var run in tmp.EnumerateDirectories("run_zm_*"))
        foreach (var mount in run.EnumerateDirectories())
            if (mount.Attributes.HasFlag(FileAttributes.ReparsePoint)) mount.Delete();
    tmp.Delete(true);
}
