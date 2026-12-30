using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

namespace ZoneM;
public record Server(string file, string name, string address, string player, string players,
    string latency, bool online, string? map, string? reason, bool joinable)
{
    public string DisplayMap => string.IsNullOrWhiteSpace(map) ? "—" : map;
    public string DisplayReason => !string.IsNullOrWhiteSpace(reason) ? reason
        : joinable ? ""
        : online ? "This profile can’t join right now." : "Server is offline or unreachable.";
}

public partial class MainWindow : Window {
    static readonly string Root = AppContext.BaseDirectory;
    readonly string? preview;
    bool busy, installed, manualFallback, currentList;
    string update = "";

    [STAThread]
    public static void Main(string[] args) {
        var preview = args.Length == 2 && args[0] == "--preview" ? args[1] : null;
        var folder = Path.TrimEndingDirectorySeparator(Path.GetFullPath(Root)).ToUpperInvariant();
        var folderId = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(folder)));
        using var instance = new Mutex(true, @"Local\ZoneM-" + folderId, out var firstInstance);
        if (!firstInstance) {
            if (preview is null)
                MessageBox.Show("A ZoneM window is already open for this launcher folder.", "ZoneM",
                    MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }
        try {
            var app = new Application();
            app.Run(new MainWindow(preview));
        } finally {
            instance.ReleaseMutex();
        }
    }

    MainWindow(string? preview) {
        InitializeComponent();
        this.preview = preview;
        if (preview is not null) { ShowActivated = false; IsHitTestVisible = false; Focusable = false; }
        Loaded += async (_,_) => {
            if (preview is null || (File.Exists(Path.Combine(Root, "node.exe")) &&
                File.Exists(Path.Combine(Root, "controller.mjs")) && Directory.Exists(Path.Combine(Root, "Servers"))))
                await Guard(() => Refresh());
            else {
                Detect();
                SetStatus("Private servers require a player invite from the host.");
            }
            if (preview is not null) {
                await Task.Delay(250);
                var surface = (Visual)Content;
                var bitmap = new RenderTargetBitmap((int)((FrameworkElement)Content).ActualWidth, (int)((FrameworkElement)Content).ActualHeight,96,96,PixelFormats.Pbgra32);
                bitmap.Render(surface);
                var png = new PngBitmapEncoder();
                png.Frames.Add(BitmapFrame.Create(bitmap));
                using (var output = File.Create(preview)) png.Save(output);
                Close();
            }
        };
        Closing += (_,e) => { if (busy && preview is null) { e.Cancel = true; SetStatus("Wait for this operation or close the running game first."); } };
    }

    void Controls() {
        var ready = !busy;
        JoinButton.IsEnabled = ready && installed && currentList && Servers.SelectedItem is Server { joinable: true };
        RemoveButton.IsEnabled = ready && Servers.SelectedItem is Server;
        RefreshButton.IsEnabled = ImportButton.IsEnabled = Manual.IsEnabled = ready;
        Servers.IsEnabled = true;
        ActionButton.Content = installed ? "Update" : manualFallback ? "Retry install" : "Install";
        ActionButton.IsEnabled = ready && (!installed || update.Length > 0);
    }
    void Detect() {
        installed = new[]{"bin/AnomalyDX11.exe","fsgame.ltx","db/mods/00_modded_exes_gamedata.db0","gamedata/scripts/zonem.script","gamedata/scripts/zonem_render.script"}
            .All(file => File.Exists(Path.Combine(Root,"Game",file)));
        var versionFile = Path.Combine(Root, "payload", "version.txt");
        var version = "";
        try {
            if (File.Exists(versionFile)) version = File.ReadAllText(versionFile).Trim();
        } catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        VersionText.Text = version.Length == 0 ? "DEVELOPMENT" : "PRIVATE PLAYTEST   /   " + version;
        Manual.Visibility = installed ? Visibility.Collapsed : Visibility.Visible;
        GameTitle.Text = installed ? "Anomaly 1.5.3   /   Monolith MT" : "Install Anomaly and ZoneM";
        GameHint.Text = installed
            ? preview is null ? "Checking GitHub for updates…" : "Installed."
            : manualFallback
                ? "Automatic download failed. Open ModDB below, then drop the full Anomaly 1.5.3 .7z archive here."
                : "Install automatically or drop the official Anomaly 1.5.3 full .7z archive here. Allow 35 GiB of free space.";
        Controls();
    }

    void SetStatus(string message) {
        var line = message.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries).FirstOrDefault()?.Trim() ?? "";
        // ZoneM invite credentials are 64 hexadecimal characters.
        line = Regex.Replace(line, "[a-fA-F0-9]{64}", "[redacted]");
        Status.Text = line.Length <= 164 ? line : line[..161] + "…";
        Status.ToolTip = line.Length > 0 ? line : null;
    }

    sealed class CommandFailed(string message) : Exception(message);

    async Task<string> Run(bool progress, params string[] args) {
        var node = Path.Combine(Root, "node.exe");
        if (!File.Exists(node) || !File.Exists(Path.Combine(Root, args[0])))
            throw new IOException("Launcher files are missing. Extract the complete ZoneM launcher package.");

        var start = new ProcessStartInfo(node) {
            WorkingDirectory=Root, UseShellExecute=false, CreateNoWindow=true,
            RedirectStandardOutput=true, RedirectStandardError=true, StandardOutputEncoding=Encoding.UTF8, StandardErrorEncoding=Encoding.UTF8
        };
        foreach (var arg in args) start.ArgumentList.Add(arg);
        using var child=Process.Start(start) ?? throw new Exception("Could not start the launcher service.");
        var errors = args is ["controller.mjs", "play", ..]
            ? ReadPlayErrors(child.StandardError)
            : child.StandardError.ReadToEndAsync();
        var output=new StringBuilder();
        while(await child.StandardOutput.ReadLineAsync() is string line) {
            if (progress && !string.IsNullOrWhiteSpace(line)) SetStatus(line);
            if (!progress) output.AppendLine(line);
        }
        await child.WaitForExitAsync();
        var error=(await errors).Trim();
        if (child.ExitCode != 0) throw new CommandFailed(error.Length == 0 ? "Operation failed. Try again." : error);
        return output.ToString().Trim();
    }
    async Task<string> ReadPlayErrors(StreamReader reader) {
        var lastError = "";
        while (await reader.ReadLineAsync() is string line) {
            if (string.IsNullOrWhiteSpace(line)) continue;
            lastError = line;
            SetStatus(line);
        }
        return lastError;
    }
    async Task Guard(Func<Task> action) {
        if (busy) return;
        busy=true;
        Controls();
        try { await action(); }
        catch(Exception e) {
            SetStatus(e.Message);
        } finally { busy=false; Controls(); }
    }
    async Task Refresh(string? completed = null) {
        update="";
        currentList = false;
        Detect();
        var selected=(Servers.SelectedItem as Server)?.file;
        SetStatus(completed ?? "Checking saved profiles…");
        try {
            var items = JsonSerializer.Deserialize<Server[]>(await Run(false,"controller.mjs","list")) ?? [];
            Servers.ItemsSource = items;
            Servers.SelectedItem = items.FirstOrDefault(s => s.file == selected)
                ?? items.FirstOrDefault(s => s.joinable) ?? items.FirstOrDefault();
            Empty.Visibility = items.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
            EmptyTitle.Text = "No saved profiles";
            EmptyHint.Text = "Add a ZoneM player invite to see its server here.";
            currentList = true;
            SetStatus(completed ?? (items.Length == 0 ? "Private servers require a player invite from the host."
                : $"{items.Length} saved profiles  /  {items.Count(s => s.joinable)} ready to join"));
        } catch (Exception e) when (e is CommandFailed or JsonException or IOException or System.ComponentModel.Win32Exception) {
            if (Servers.Items.Count == 0) {
                Empty.Visibility = Visibility.Visible;
                EmptyTitle.Text = "Couldn’t load saved profiles";
                EmptyHint.Text = "Choose Refresh to try again.";
            }
            var problem = e is IOException ? e.Message : "Couldn’t refresh saved profiles. Choose Refresh to try again.";
            SetStatus(completed is null ? problem : completed + " " + problem);
        }
        if (installed) {
            try {
                update=await Run(false,"controller.mjs","check");
                GameHint.Text=update.Length==0 ? "Installed. No newer compatible ZoneM release found." : "ZoneM "+update+" is available.";
            } catch { GameHint.Text="Installed. GitHub could not be reached. Refresh to check again."; }
        }
    }
    async Task Install(string? archive) {
        if (installed) throw new Exception("Anomaly is already installed.");
        SetStatus("Preparing installation…");
        var args=new List<string>{"installer.mjs","--root",Root};
        if(archive!=null) args.AddRange(["--archive",archive]);
        try { await Run(true,args.ToArray()); }
        catch (CommandFailed e) when (archive is null && e.Message.Contains("Automatic Anomaly download failed", StringComparison.OrdinalIgnoreCase)) {
            manualFallback = true;
            Detect();
            SetStatus("Automatic download failed. Use the official ModDB link and archive controls below.");
            return;
        }
        manualFallback = false;
        await Refresh("Installation complete.");
    }
    async Task Import(string file) {
        if (Path.GetExtension(file).Equals(".7z",StringComparison.OrdinalIgnoreCase)) { await Install(file); return; }
        if (!Path.GetExtension(file).Equals(".json", StringComparison.OrdinalIgnoreCase)) {
            SetStatus("Drop one ZoneM player invite (.json) from your host or the official Anomaly archive (.7z).");
            return;
        }
        SetStatus("Adding player invite…");
        try {
            await Run(false, "controller.mjs", "import", file);
        } catch (CommandFailed e) {
            SetStatus(e.Message switch {
                var message when message.Contains("Invite is too large", StringComparison.Ordinal) =>
                    "This invite is too large. Ask your host for a fresh ZoneM player invite.",
                var message when message.Contains("Remote servers must use TLS", StringComparison.Ordinal) =>
                    "This invite needs a TLS-enabled server. Ask your host for an updated invite.",
                var message when message.Contains("Invalid player invite JSON", StringComparison.Ordinal)
                    || message.Contains("Select a ZoneM player invite", StringComparison.Ordinal) =>
                    "This file isn’t a valid ZoneM player invite. Ask your host for the original .json file.",
                _ => "Couldn’t add the invite. Check that the file is readable and the launcher folder is writable."
            });
            return;
        }
        await Refresh("Player invite saved.");
    }

    async void InstallOrUpdate(object s,RoutedEventArgs e) => await Guard(async ()=>{
        if (!installed) await Install(null);
        else if(update.Length>0) { await Run(true,"controller.mjs","update"); await Refresh("Update complete."); }
    });
    async void RefreshList(object s,RoutedEventArgs e) => await Guard(() => Refresh());
    async void Connect(object s,RoutedEventArgs e) => await Guard(async ()=>{
        if (!installed || !currentList || Servers.SelectedItem is not Server { joinable: true } server) return;
        SetStatus($"Joining {server.name} as {server.player}…");
        try {
            await Run(true, "controller.mjs", "play", server.file);
            await Refresh("Playtest session ended.");
        } catch (CommandFailed failure) {
            await Refresh(failure.Message);
        }
    });
    async void RemoveProfile(object sender, RoutedEventArgs e) {
        if (busy || Servers.SelectedItem is not Server server) return;
        var profile = string.IsNullOrWhiteSpace(server.player)
            ? "this saved invite"
            : $"the saved profile for {server.player} on {server.address}";
        var result = MessageBox.Show(this,
            $"Remove {profile}? You’ll need the player invite to add it again.",
            "Remove profile", MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No);
        if (result != MessageBoxResult.Yes) return;

        await Guard(async () => {
            SetStatus("Removing saved profile…");
            await Run(false, "controller.mjs", "remove", server.file);
            Servers.ItemsSource = Servers.Items.OfType<Server>().Where(item => item.file != server.file).ToArray();
            await Refresh("Profile removed.");
        });
    }
    void Selection(object s,RoutedEventArgs e) { if(IsLoaded) Controls(); }
    async void OfficialPage(object s,RoutedEventArgs e) => await Guard(() => {
        using var browser = Process.Start(new ProcessStartInfo("https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153") { UseShellExecute = true });
        return Task.CompletedTask;
    });
    async void ChooseInvite(object s,RoutedEventArgs e) => await Choose("Player invite|*.json");
    async void ChooseArchive(object s,RoutedEventArgs e) => await Choose("Anomaly 1.5.3 full archive|*.7z");
    async Task Choose(string filter) {
        var dialog=new OpenFileDialog{Filter=filter};
        if(dialog.ShowDialog(this)==true) await Guard(()=>Import(dialog.FileName));
    }
    void DragFiles(object s,DragEventArgs e) { e.Effects=!busy && preview is null && e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None; e.Handled=true; }
    async void FileDropped(object s,DragEventArgs e) {
        e.Handled = true;
        if (busy || preview is not null) return;
        if (e.Data.GetData(DataFormats.FileDrop) is not string[] { Length: 1 } files) {
            SetStatus("Drop one file at a time. Use a player invite (.json) or the official Anomaly archive (.7z).");
            return;
        }
        await Guard(() => Import(files[0]));
    }
}
