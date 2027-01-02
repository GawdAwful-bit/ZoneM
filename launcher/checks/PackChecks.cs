using System.IO;
using System.Net.Http;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using ZoneM;

static class PackChecks
{
    const string Url = "https://mods.example.com/city/manifest.json";
    sealed class Store : HttpMessageHandler
    {
        public string Folder = "";
        public string? Index;
        public bool Corrupt, Short;
        public int Requests;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancel)
        {
            cancel.ThrowIfCancellationRequested();
            var uri = request.RequestUri!;
            Check(uri.GetLeftPart(UriPartial.Authority) == "https://mods.example.com" && uri.AbsolutePath.StartsWith("/city/"),"same origin");
            var key = uri.Segments.Last();
            byte[] bytes;
            if (key == "manifest.json" && Index != null) bytes = System.Text.Encoding.UTF8.GetBytes(Index);
            else bytes = File.ReadAllBytes(Path.Combine(Folder,key));
            if (key != "manifest.json")
            {
                Interlocked.Increment(ref Requests);
                if (Corrupt) bytes[0] ^= 1;
                if (Short) bytes = bytes[..^1];
            }
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) });
        }
    }
    static void Check(bool success, string why) { if (!success) throw new Exception(why); }
    static async Task Fails(Func<Task> test)
    {
        try { await test(); }
        catch (Exception e) when (e is IOException or InvalidDataException or OperationCanceledException or JsonException) { return; }
        throw new Exception("Invalid or canceled pack succeeded.");
    }

    public static async Task Run(string root, string mods, string layout)
    {
        var address = Server.Parse("Modded","host.example:49379",Url);
        var list = Listings.Parse("[{\"name\":\"Modded\",\"host\":\"1.1.1.1\",\"port\":27960,\"mods\":\""+Url+"\"}]");
        Check(list.Single().Mods == Url, "browser dropped mod link");
        void Put(string file, string value)
        {
            var path = Path.Combine(mods,file);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path,value);
        }
        Put("sets/city.json","{\"city\":\"1.0.0\"}");
        Put("packages/city/module.json","{\"id\":\"city\",\"version\":\"1.0.0\",\"requires\":{\"feature\":\"1.0.0\"}}");
        string[] paths = ["sounds/city/market.ogg","textures/city/map.dds","meshes/actors/npc.ogf",
            "meshes/actors/npc.omf","configs/creatures/npc.ltx","configs/ui/menu.xml","scripts/city_ai.script",
            "anims/city/walk.anm","particles/city/haze.pe","shaders/r3/city.ps"];
        foreach (string file in paths) Put("packages/city/gamedata/"+file,"fixture "+file);
        var host = Directory.CreateDirectory(Path.Combine(root,"Host")).FullName;
        var hostLayout = Path.Combine(host, "fsgame.ltx");
        File.Copy(layout,hostLayout);
        foreach (var inputFile in Directory.GetFiles(Path.Combine(root,"gamedata"),"*",SearchOption.AllDirectories))
        {
            var dest = Path.Combine(host,Path.GetRelativePath(root,inputFile));
            Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
            File.Copy(inputFile,dest);
        }
        foreach (var invalid in new[] { Path.Combine(host,"gamedata"), Path.Combine(mods,"packages") })
            await Fails(() => Task.FromResult(ServerPacks.Export(mods,"city",hostLayout,invalid)));
        var export = ServerPacks.Export(mods,"city",hostLayout,Path.Combine(root,"Publish"));
        var manifest = File.ReadAllText(Path.Combine(export.Directory,"manifest.json"));
        Check(Directory.GetFiles(export.Directory).Length == 14 && manifest.Contains("modxml_zm_join.script") && !manifest.Contains("coop_srv") &&
            !manifest.Contains("sentinel") && !manifest.Contains("appdata"),"included files outside resolved packages");
        var fake = new Store { Folder=export.Directory };
        using var client = new HttpClient(fake);
        var home = Path.Combine(root,"Receiver");
        Directory.CreateDirectory(home);
        int prompts = 0;
        bool Approve(PackReview p) { prompts++; return p.Packages.Length>0 && p.Source.AbsoluteUri == Url; }
        Task<Modules.Layout> Sync(Func<PackReview,bool>? approve=null, CancellationToken ct=default, Server? dest=null) =>
            ServerPacks.Install(client, home, root, dest??address, approve??Approve, new Progress<string>(),ct);
        await Fails(()=>Sync(_=>false));
        Check(fake.Requests==0,"downloaded without initial trust");
        using var stop = new CancellationTokenSource();
        await Fails(()=>Sync(_=>{stop.Cancel();return true;},stop.Token));
        fake.Corrupt=true;
        await Fails(()=>Sync());
        fake.Corrupt=false;
        fake.Short=true;
        await Fails(()=>Sync());
        fake.Short=false;
        Check(!Directory.EnumerateFiles(home,"*.part", SearchOption.AllDirectories).Any(),"partial download left behind");
        var original = await Sync(p=>p.Files==13 && p.Scripts==4 && p.Packages.Length==3);
        Check(original.Fingerprint == export.Layout.Fingerprint,"server/client content mismatch");
        var localConfig = Path.Combine(root, "zm_"+original.Fingerprint[..20], "configs");
        var localOptions = Path.Combine(localConfig, "AXR_OPTIONS.ltx");
        var baseOptions = Path.Combine(root, "gamedata", "configs", "axr_options.ltx");
        Directory.CreateDirectory(Path.GetDirectoryName(baseOptions)!);
        File.WriteAllText(baseOptions, "[stock]");
        File.WriteAllText(localOptions, "[player]");
        Check((await Sync()).Fingerprint == original.Fingerprint && File.ReadAllText(localOptions) == "[player]",
            "personal settings changed the pack or were overwritten");
        File.WriteAllText(localOptions, "[changed]");
        var unexpected = Path.Combine(localConfig, "axr_options_extra.ltx");
        File.WriteAllText(unexpected, "unknown");
        await Fails(()=>Sync());
        File.Delete(unexpected);
        Check((await Sync()).Root == original.Root && File.ReadAllText(localOptions) == "[changed]",
            "updated personal settings blocked rejoin");
        var reserved = "packages/city/gamedata/configs/axr_options.ltx";
        Put(reserved,"server");
        await Fails(()=>Task.FromResult(Modules.Build(mods,"city",hostLayout)));
        File.Delete(Path.Combine(mods,reserved));
        var returnScript = Path.Combine(root, "zm_"+original.Fingerprint[..20], "scripts/modxml_zm_return.script");
        var launcherBytes = File.ReadAllBytes(returnScript);
        File.Delete(returnScript);
        await Sync();
        Check(File.ReadAllBytes(returnScript).SequenceEqual(launcherBytes), "legacy layout missing launcher UI");
        File.AppendAllText(returnScript, "--modified");
        await Fails(()=>Sync());
        File.WriteAllBytes(returnScript, launcherBytes);
        Check(!manifest.Contains("zm_return"), "local launcher UI leaked into server export");
        Console.WriteLine("PASS existing layouts gain verified launcher UI without changing the hosted pack");
        Console.WriteLine("PASS per-layout options survive rejoin, other unexpected files and options overrides rejected");
        foreach (var file in paths)
        {
            string relative = Path.Combine("zm_"+original.Fingerprint[..20],file);
            Check(File.ReadAllBytes(Path.Combine(root,relative)).SequenceEqual(File.ReadAllBytes(Path.Combine(host,relative))),"asset mismatch");
        }
        var requests = fake.Requests;
        await Sync(_=>throw new Exception("unchanged pack prompted again"));
        Check(requests==fake.Requests,"cached data redownloaded");
        var cached = Directory.GetFiles(Path.Combine(home,"ServerMods/files"))[0];
        File.WriteAllText(cached, "corrupted");
        await Sync();
        Check(fake.Requests == requests+1,"corrupt cache entry was not repaired individually");
        var other = Server.Parse("Other","other.example.com",Url);
        await Fails(()=>Sync(_=>false,dest:other));
        await Sync(dest:other);
        Check(fake.Requests == requests+1,"same verified blobs were not reused");
        foreach (var unsafePath in new[]{"scripts/modxml_zm_return.script","configs/coop_content_zm_return.ltx",
                     "configs/AXR_Options.ltx","../bad","scripts/../a.script","scripts/x.dll","configs/x.json","scripts/a.script:evil",
                     "configs/NUL.ltx","configs/escape. /file.xml","textures/city/../../x.dds","sounds/\\\\bad.ogg","C:/outside.xml"})
        {
            var json = JsonNode.Parse(manifest)!;
            json["files"]![0]!["path"]=unsafePath;
            fake.Index=json.ToJsonString();
            await Fails(()=>Sync());
        }
        foreach(var edit in new Action<JsonNode>[] {
            n=>n["format"]=2, n=>n["layout"]=new string('b',64),
            n=>n["files"]![0]!["bytes"]=long.MaxValue, n=>n["files"]![0]!["hash"]="../outside",
            n=>n["files"]![0]!["path"]=n["files"]![1]!["path"]!.ToString().ToUpperInvariant(),
            n=>n["files"]![0]!["path"]="scripts/coop_srv_dedicated.script",
            n=>n["files"]![0]!["url"]="https://different.example.com/asset", n=>n["files"]=null })
        {
            var json=JsonNode.Parse(manifest)!; edit(json); fake.Index=json.ToJsonString();
            await Fails(()=>Sync());
        }
        fake.Index=null;
        Check((await Sync()).File == original.File,"failed update displaced last good layout");
        Console.WriteLine("PASS server pack export, assets, dependencies, isolation, cancellation, hostile inputs, cache repair and rollback");

        // Exercise the actual selection and Join handlers on an STA, without opening a window or any network socket.
        new Settings(root,"Scout","",[address]).Save(home);
        Exception? uiError = null;
        var thread = new Thread(() =>
        {
            try
            {
                var window = new MainWindow(home,client,Approve);
                var packages = Enumerable.Range(1,256).Select(i => $"module{i}@1.0.0").ToArray();
                var review = new PackReviewWindow(new PackReview(address.Address, new Uri(Url), new string('a',64),
                    packages, 300, 90000000, 8, 23000000));
                Check(((TextBox)review.FindName("SourceUrl")).Text == Url &&
                    ((TextBlock)review.FindName("ContentsList")).Text.Split('\n').SequenceEqual(packages),
                    "review omitted source or required packages");
                review.Close();
                SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext());
                var button=(Button)window.FindName("Join");
                var status=(TextBlock)window.FindName("Status");
                void Wait(Func<bool> done)
                {
                    var frame = new DispatcherFrame();
                    var end=DateTime.UtcNow.AddSeconds(10);
                    var timer = new DispatcherTimer { Interval=TimeSpan.FromMilliseconds(30) };
                    timer.Tick+=(_,_)=>{ if(done() || DateTime.UtcNow>end) frame.Continue=false; };
                    timer.Start(); Dispatcher.PushFrame(frame); timer.Stop();
                    Check(done(),status.Text);
                }
                var rows=(ListBox)window.FindName("Servers");
                File.Delete(Path.Combine(original.Root,"capture.json"));
                File.Delete(cached);
                int before=fake.Requests;
                rows.SelectedIndex=0;
                Check(fake.Requests==before && !File.Exists(Path.Combine(original.Root,"capture.json")),
                    "selection should not launch or download before Join");
                var direct=(TextBox)window.FindName("Address");
                Check(direct.Text == address.Invite,"wrong invite on saved server selection");
                direct.Text="elsewhere.example.org";
                Check(rows.SelectedIndex==-1 && ((CheckBox)window.FindName("Stock")).IsEnabled, "stale mod selection on edit");
                rows.SelectedIndex=0;
                fake.Index="{}";
                button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Wait(()=>button.Visibility==Visibility.Visible);
                Check(!File.Exists(Path.Combine(original.Root,"capture.json")),"failed manifest launched the game");
                fake.Index=null;
                button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Wait(()=>status.Text=="Game closed.");
                Check(File.ReadAllText(Path.Combine(original.Root,"capture.json")).Contains(original.File),"wrong launch layout");
                window.Close();
            }
            catch(Exception error) { uiError=error; }
            finally { Dispatcher.CurrentDispatcher.InvokeShutdown(); }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start(); thread.Join();
        if(uiError!=null) throw uiError;
        Put("packages/city/gamedata/sounds/city/market.ogg","new revision");
        var update = ServerPacks.Export(mods,"city",hostLayout,Path.Combine(root,"Publish"));
        fake.Folder=update.Directory;
        var previous=fake.Requests;
        await Fails(()=>Sync(_=>false));
        Check(fake.Requests==previous,"declined update downloaded assets");
        Check((await Sync()).File!=original.File && fake.Requests==previous+1,"update did not isolate new version or reuse assets");
        Console.WriteLine("PASS WPF Join installs automatically, blocks bad manifest, launches required layout, updates one blob");

        var library = Path.GetFullPath("modules");
        var distinct = new HashSet<string>();
        int beforeCommunity = 0;
        var available = new[] { "zm_estate", "zm_business", "zm_character", "zm_housing", "zm_pda_chat" };
        foreach (var set in new[] { "character", "housing", "pda_chat", "business", "community" })
        {
            var bundle = ServerPacks.Export(library, set, hostLayout, Path.Combine(root,"Publish"));
            fake.Folder = bundle.Directory;
            var installed = await Sync();
            Check(bundle.Layout.Fingerprint == installed.Fingerprint && distinct.Add(installed.Fingerprint), set);
            var expected = set switch {
                "community" => available,
                "business" or "housing" => new[] { "zm_estate", "zm_"+set },
                _ => new[] { "zm_"+set }
            };
            Check(installed.Packages.SequenceEqual(expected.Select(x => x+(x switch {
                "zm_housing" => "@1.3.2", "zm_business" => "@1.2.2", "zm_character" => "@1.1.0", _ => "@1.0.0" }))), "wrong set "+set);
            var actual = Path.Combine(root, "zm_"+installed.Fingerprint[..20]);
            foreach (var package in available)
            {
                var assets = Path.Combine(library,"packages",package,"gamedata");
                foreach (var src in Directory.EnumerateFiles(assets,"*",SearchOption.AllDirectories))
                {
                    var dest = Path.Combine(actual,Path.GetRelativePath(assets,src));
                    Check(File.Exists(dest)==expected.Contains(package),"leaked or missing asset "+src);
                    if (File.Exists(dest)) Check(File.ReadAllBytes(dest).SequenceEqual(File.ReadAllBytes(src)),src);
                }
            }
            if (set=="community")
            {
                Check(fake.Requests==beforeCommunity,"combined set redownloaded assets");
                // CI has a synthetic base, so compare all published add-on bytes independently of the full b102 layout.
                var hosted=Path.Combine(library,"hosted","community");
                PackIndex Index(string dir) => JsonSerializer.Deserialize<PackIndex>(
                    File.ReadAllBytes(Path.Combine(dir,"manifest.json")),new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
                var live=Index(hosted);
                var built=Index(bundle.Directory);
                Check(live.Format==built.Format && live.Packages.SequenceEqual(built.Packages) &&
                    live.Files.SequenceEqual(built.Files),"hosted manifest differs from community source");
                foreach (var file in live.Files)
                {
                    var name=file.Hash+".bin";
                    Check(File.ReadAllBytes(Path.Combine(hosted,name)).SequenceEqual(
                        File.ReadAllBytes(Path.Combine(bundle.Directory,name))),"hosted bytes differ for "+file.Path);
                }
            }
            beforeCommunity=fake.Requests;
        }
        Console.WriteLine("PASS actual optional packages individually and together, isolated assets and combined cache reuse");
    }
}
