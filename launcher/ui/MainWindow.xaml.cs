using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

namespace ZoneM;
public record Server(string file, string name, string address, string player, string players, string latency, bool online);

public partial class MainWindow : Window {
    static readonly string Root = AppContext.BaseDirectory;
    readonly string? preview;
    bool busy, installed;
    string update = "";

    [STAThread]
    public static void Main(string[] args) {
        var app = new Application();
        app.Run(new MainWindow(args.Length == 2 && args[0] == "--preview" ? args[1] : null));
    }

    MainWindow(string? preview) {
        InitializeComponent();
        this.preview = preview;
        Loaded += async (_,_) => {
            await Guard(Refresh);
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
        Closing += (_,e) => { if (busy) { e.Cancel = true; Status.Text = "Wait for this operation or close the running game first."; } };
    }

    void Controls() {
        JoinButton.IsEnabled = !busy && installed && Servers.SelectedItem is Server { online:true };
        RefreshButton.IsEnabled = ImportButton.IsEnabled = Manual.IsEnabled = !busy;
        ActionButton.Content = installed ? "Update" : "Install";
        ActionButton.IsEnabled = !busy && (!installed || update.Length > 0);
    }
    void Detect() {
        installed = new[]{"bin/AnomalyDX11.exe","fsgame.ltx","db/mods/00_modded_exes_gamedata.db0","gamedata/scripts/zonem.script","gamedata/scripts/zonem_render.script"}
            .All(file => File.Exists(Path.Combine(Root,"Game",file)));
        var version = File.ReadAllText(Path.Combine(Root,"payload","version.txt")).Trim();
        VersionText.Text = "DEVELOPMENT   /   " + version;
        Manual.Visibility = installed ? Visibility.Collapsed : Visibility.Visible;
        GameTitle.Text = installed ? "Anomaly 1.5.3   /   Monolith MT" : "Install Anomaly and ZoneM";
        GameHint.Text = installed ? "Checking GitHub for updates…" : "Install from ModDB or drop the official 1.5.3 full .7z archive here. Allow 35 GiB of free space.";
        Controls();
    }
    async Task<string> Run(bool progress, params string[] args) {
        var start = new ProcessStartInfo(Path.Combine(Root,"node.exe")) {
            WorkingDirectory=Root, UseShellExecute=false, CreateNoWindow=true,
            RedirectStandardOutput=true, RedirectStandardError=true, StandardOutputEncoding=Encoding.UTF8, StandardErrorEncoding=Encoding.UTF8
        };
        foreach (var arg in args) start.ArgumentList.Add(arg);
        using var child=Process.Start(start) ?? throw new Exception("Could not start the launcher service.");
        var errors=child.StandardError.ReadToEndAsync();
        var output=new StringBuilder();
        while(await child.StandardOutput.ReadLineAsync() is string line) {
            if(progress) Status.Text=line;
            output.AppendLine(line);
        }
        await child.WaitForExitAsync();
        var error=(await errors).Trim();
        if(child.ExitCode!=0) throw new Exception(error.Length==0 ? "Operation failed." : error);
        return output.ToString().Trim();
    }
    async Task Guard(Func<Task> action) {
        if (busy) return;
        busy=true;
        Controls();
        try { await action(); }
        catch(Exception e) {
            Status.Text=e.Message.Split('\n')[0].Substring(0,Math.Min(150,e.Message.Split('\n')[0].Length));
            Status.ToolTip=e.Message;
        } finally { busy=false; Controls(); }
    }
    async Task Refresh() {
        update="";
        Detect();
        var selected=(Servers.SelectedItem as Server)?.file;
        var items=JsonSerializer.Deserialize<Server[]>(await Run(false,"controller.mjs","list")) ?? [];
        Servers.ItemsSource=items;
        Servers.SelectedItem=items.FirstOrDefault(s=>s.file==selected) ?? items.FirstOrDefault(s=>s.online) ?? items.FirstOrDefault();
        Empty.Visibility = items.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        Status.Text=items.Length==0 ? "Private servers require an invite from the host." : $"{items.Count(s=>s.online)} of {items.Length} saved servers online";
        if (installed) {
            try {
                update=await Run(false,"controller.mjs","check");
                GameHint.Text=update.Length==0 ? "Installed. No newer compatible ZoneM release found." : "ZoneM "+update+" is available.";
            } catch { GameHint.Text="Installed. GitHub could not be reached. Refresh to check again."; }
        }
    }
    async Task Install(string? archive) {
        if (installed) throw new Exception("Anomaly is already installed.");
        Status.Text="Preparing installation…";
        var args=new List<string>{"installer.mjs","--root",Root};
        if(archive!=null) args.AddRange(["--archive",archive]);
        try { await Run(true,args.ToArray()); }
        catch (Exception e) when (archive is null && e.Message.Contains("Automatic Anomaly download failed")) {
            throw new Exception("ModDB did not offer a direct download. Open the official link below, then drop the full .7z archive here.",e);
        }
        await Refresh();
    }
    async Task Import(string file) {
        if (Path.GetExtension(file).Equals(".7z",StringComparison.OrdinalIgnoreCase)) { await Install(file); return; }
        if (!Path.GetExtension(file).Equals(".json",StringComparison.OrdinalIgnoreCase)) throw new Exception("Select a .7z game archive or a .json player invite.");
        await Run(false,"controller.mjs","import",file);
        await Refresh();
    }

    async void InstallOrUpdate(object s,RoutedEventArgs e) => await Guard(async ()=>{
        if (!installed) await Install(null);
        else if(update.Length>0) { await Run(true,"controller.mjs","update"); await Refresh(); }
    });
    async void RefreshList(object s,RoutedEventArgs e) => await Guard(Refresh);
    async void Connect(object s,RoutedEventArgs e) => await Guard(async ()=>{
        if(Servers.SelectedItem is not Server server) return;
        Status.Text="Starting Anomaly…";
        await Run(true,"controller.mjs","play",server.file);
        await Refresh();
    });
    void Selection(object s,RoutedEventArgs e) { if(IsLoaded) Controls(); }
    void OfficialPage(object s,RoutedEventArgs e) => Process.Start(new ProcessStartInfo("https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153"){UseShellExecute=true});
    async void ChooseInvite(object s,RoutedEventArgs e) => await Choose("Player invite|*.json");
    async void ChooseArchive(object s,RoutedEventArgs e) => await Choose("Anomaly 1.5.3 full archive|*.7z");
    async Task Choose(string filter) {
        var dialog=new OpenFileDialog{Filter=filter};
        if(dialog.ShowDialog(this)==true) await Guard(()=>Import(dialog.FileName));
    }
    void DragFiles(object s,DragEventArgs e) { e.Effects=!busy && e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None; e.Handled=true; }
    async void FileDropped(object s,DragEventArgs e) {
        if (e.Data.GetData(DataFormats.FileDrop) is string[] files && files.Length==1)
            await Guard(()=>Import(files[0]));
    }
}
