using System.IO;
using System.Net.Http;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;

namespace ZoneM;

public partial class MainWindow : Window
{
    readonly string Root;
    string ModuleRoot => Path.Combine(Root, "Modules");
    Settings settings;
    bool busy;
    int refreshNumber;
    CancellationTokenSource? transfer;
    readonly HttpClient packHttp;
    readonly Func<PackReview, bool> trust;
    bool playing;

    [STAThread]
    public static void Main()
    {
        try { new Application().Run(new MainWindow()); }
        catch (Exception error) { MessageBox.Show(error.Message, "ZoneM"); }
    }

    public MainWindow() : this(AppContext.BaseDirectory) { }

    public MainWindow(string folder, HttpClient? downloads = null, Func<PackReview,bool>? approve = null)
    {
        Root = folder;
        packHttp = downloads ?? PackHttp.Create();
        trust = approve ?? Review;
        InitializeComponent();
        settings = Settings.Load(Root);
        Sets.ItemsSource = Modules.Choices(ModuleRoot);
        Sets.SelectedIndex = 0;
        Nick.Text = settings.Nick;
        Address.Text = settings.Last;
        ModsUrl.Text = settings.LastMods ?? "";
        ShowGame();
        ShowList(settings.Saved);
        Closing += (_, e) => { if (busy) { transfer?.Cancel(); e.Cancel = true; } };
        Closed += (_, _) => { if (downloads == null) packHttp.Dispose(); };
    }

    void ShowGame()
    {
        try
        {
            GamePath.Text = RayLink.Client(settings.Game);
            Setup.Visibility = Visibility.Collapsed;
            Join.IsEnabled = true;
            Status.Text = "Enter a nickname and a server address. The default UDP port is 27960.";
        }
        catch
        {
            GamePath.Text = "Select your RayLink EXE or set up a separate copy from Anomaly.";
            Join.IsEnabled = false;
            Status.Text = "Use the same RayLink build as the server.";
        }
    }

    void SelectSet(object sender, SelectionChangedEventArgs e) => UpdateSelection();

    void UpdateSelection()
    {
        if (Sets == null || Export == null) return;
        var set = Sets.SelectedItem as string;
        bool stock = set == null || set == Modules.Stock;
        var remote = !string.IsNullOrWhiteSpace(ModsUrl.Text);
        Sets.Visibility = remote ? Visibility.Collapsed : Visibility.Visible;
        NewSet.IsEnabled = !remote;
        Export.Visibility = remote || stock || set == Modules.Zone ? Visibility.Collapsed : Visibility.Visible;
        Prepare.Visibility = remote || stock ? Visibility.Collapsed : Visibility.Visible;
        ModuleHint.Text = remote ? "This server supplies its own mod list. ZoneM checks it before joining."
            : stock ? "Use this for an unmodified RayLink server."
            : set == Modules.Zone ? "Story mode off. Repeatable jobs available. No extra modules."
            : "Freeplay with local modules. Choose the same set as your server.";
    }

    void ModsChanged(object sender, TextChangedEventArgs e) => UpdateSelection();
    void AddressChanged(object sender, TextChangedEventArgs e)
    {
        if (ModsUrl != null) ModsUrl.Clear();
    }

    Server Current() => Server.Parse(Label.Text, Address.Text, string.IsNullOrWhiteSpace(ModsUrl.Text) ? null : ModsUrl.Text.Trim());

    bool Review(PackReview pack)
    {
        var names = string.Join(", ", pack.Packages.Take(8)) + (pack.Packages.Length > 8 ? " …" : "");
        return MessageBox.Show(this, $"Server  {pack.Server}\nSource  {pack.Source.Host}\n\n{names}\n\n" +
            $"{pack.Files} files including {pack.Scripts} Lua scripts\n" +
            $"Download  {pack.Missing / 1048576.0:N2} MiB    Total  {pack.Bytes / 1048576.0:N2} MiB\n\n" +
            "Mods can run code in Anomaly. Only approve content from a host you trust. " +
            "ZoneM will ask again if the manifest changes.\n\nTrust and install this set?",
            "Server mods", MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) == MessageBoxResult.Yes;
    }

    void CancelTransfer(object sender, RoutedEventArgs e) => transfer?.Cancel();

    async Task<Modules.Layout> Sync(Server server)
    {
        using var source = new CancellationTokenSource();
        transfer = source;
        busy = true;
        MainArea.IsEnabled = Nick.IsEnabled = false;
        Join.Visibility = Visibility.Collapsed;
        Cancel.Visibility = Visibility.Visible;
        var progress = new Progress<string>(s => { if (transfer == source) Status.Text = s; });
        try
        {
            var game = RayLink.Client(settings.Game);
            var layout = await ServerPacks.Install(packHttp, Root, game, server, trust, progress, source.Token);
            source.Token.ThrowIfCancellationRequested();
            ModuleHint.Text = $"Ready · {layout.Packages.Length} required modules\n" + string.Join(", ", layout.Packages.Take(4));
            Status.Text = $"Mods verified for {server.Address}.";
            return layout;
        }
        finally
        {
            transfer = null;
            MainArea.IsEnabled = Nick.IsEnabled = true;
            Join.Visibility = Visibility.Visible;
            Cancel.Visibility = Visibility.Collapsed;
            busy = false;
        }
    }

    void CreateSet(object sender, RoutedEventArgs e)
    {
        try
        {
            var dialog = new ModulePicker(ModuleRoot, Path.Combine(RayLink.Client(settings.Game), "fsgame.ltx")) { Owner = this };
            if (dialog.ShowDialog() != true) return;
            Sets.ItemsSource = Modules.Choices(ModuleRoot);
            Sets.SelectedItem = dialog.CreatedSet;
            Status.Text = $"Selected {dialog.CreatedSet} with {string.Join(", ", dialog.Included)}.";
        }
        catch (Exception error) { Status.Text = error.Message; }
    }

    void Save()
    {
        settings = settings with { Nick = Nick.Text.Trim(), Last = Address.Text.Trim(),
            LastMods = string.IsNullOrWhiteSpace(ModsUrl.Text) ? null : ModsUrl.Text.Trim() };
        settings.Save(Root);
    }

    void ShowList(List<Server> rows)
    {
        Servers.ItemsSource = rows.ToList();
        Empty.Text = rows.Count > 0 ? "" : PublicTab.IsChecked == true
            ? "No public servers listed." : "Enter an address below to join or save your first server.";
        ForgetButton.IsEnabled = false;
    }

    async void ChangeTab(object sender, RoutedEventArgs e) => await Reload();
    async void Refresh(object sender, RoutedEventArgs e) => await Reload();

    async Task Reload()
    {
        int request = ++refreshNumber;
        if (SavedTab.IsChecked == true) { ShowList(settings.Saved); return; }
        ShowList([]);
        Empty.Text = "Checking the ZoneM directory…";
        try
        {
            var rows = await Listings.Fetch();
            if (request == refreshNumber) ShowList(rows);
        }
        catch
        {
            if (request == refreshNumber) Empty.Text = "Directory unavailable. You can still join by address.";
        }
    }

    async void Pick(object sender, SelectionChangedEventArgs e)
    {
        ForgetButton.IsEnabled = SavedTab.IsChecked == true && Servers.SelectedItem is Server;
        if (Servers.SelectedItem is not Server server) return;
        Address.Text = server.Address;
        Label.Text = server.Name;
        ModsUrl.Text = server.Mods ?? "";
        UpdateSelection();
        if (server.Mods == null || busy || playing || !Join.IsEnabled) return;
        try { await Sync(server); }
        catch (OperationCanceledException) { Status.Text = "Mod preparation canceled or timed out. Join to retry."; }
        catch (Exception error) { Status.Text = error.Message; }
    }

    void Remember(object sender, RoutedEventArgs e)
    {
        try
        {
            var server = Current();
            settings.Saved.RemoveAll(x => x.Address == server.Address);
            settings.Saved.Insert(0, server);
            Save();
            ++refreshNumber;
            SavedTab.IsChecked = true;
            ShowList(settings.Saved);
            Servers.SelectedItem = server;
            Status.Text = "Saved on this PC.";
        }
        catch (Exception error) { Status.Text = error.Message; }
    }

    void Forget(object sender, RoutedEventArgs e)
    {
        if (Servers.SelectedItem is not Server current || !settings.Saved.Remove(current)) return;
        Address.Clear();
        Label.Clear();
        try { Save(); ShowList(settings.Saved); }
        catch (Exception error) { Status.Text = error.Message; }
    }

    void Choose(string filter)
    {
        var picker = new OpenFileDialog { Filter = filter, CheckFileExists = true };
        if (picker.ShowDialog(this) == true) _ = Configure(picker.FileName);
    }

    void SelectClient(object sender, RoutedEventArgs e) => Choose("RayLink DX11|" + RayLink.Image);
    void SelectAnomaly(object sender, RoutedEventArgs e) => Choose("Anomaly executable|*.exe");
    void DragFiles(object sender, DragEventArgs e)
    {
        e.Effects = !busy && e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
        e.Handled = true;
    }

    void FileDropped(object sender, DragEventArgs e)
    {
        if (!busy && e.Data.GetData(DataFormats.FileDrop) is string[] { Length: 1 } paths) _ = Configure(paths[0]);
    }

    async Task Configure(string path)
    {
        if (busy) return;
        busy = true;
        IsEnabled = false;
        try
        {
            string game;
            if (Path.GetFileName(path).Equals(RayLink.Image, StringComparison.OrdinalIgnoreCase))
                game = RayLink.Client(path);
            else
            {
                var zip = Path.Combine(Root, "anomaly-coop-0.102.0.zip");
                var progress = new Progress<string>(value => Status.Text = value);
                game = await StockInstaller.InstallAsync(path, Path.Combine(Root, "Game"),
                    File.Exists(zip) ? zip : null, progress);
            }
            settings = settings with { Game = RayLink.Client(game) };
            settings.Save(Root);
            ShowGame();
        }
        catch (Exception error) { Status.Text = error.Message; }
        finally { IsEnabled = true; busy = false; }
    }

    async void ServerLayout(object sender, RoutedEventArgs e)
    {
        if (busy || Sets.SelectedItem is not string set) return;
        if (set == Modules.Stock) return;
        var picker = new OpenFileDialog { Filter = "Original RayLink filesystem|fsgame*.ltx" };
        if (picker.ShowDialog(this) != true) return;
        var path = picker.FileName;
        try
        {
            busy = true;
            IsEnabled = false;
            Status.Text = "Preparing the server layout…";
            var layout = await Task.Run(() => Modules.Server(ModuleRoot, set, path));
            var flag = "-fsltx " + layout.File;
            Status.Text = $"Use {flag} for this server.";
            MessageBox.Show(this, $"Replace the server's original -fsltx option with\n\n{flag}\n\n" +
                $"ZoneM Freeplay · {layout.Packages.Length} extra modules\n\nThe server has not been started.", "Module layout ready");
        }
        catch (Exception error) { Status.Text = error.Message; }
        finally { IsEnabled = true; busy = false; }
    }

    async void ExportMods(object sender, RoutedEventArgs e)
    {
        if (busy || Sets.SelectedItem is not string set) return;
        var picker = new OpenFolderDialog { Title = "Choose where to export the server's HTTPS files" };
        if (picker.ShowDialog(this) != true) return;
        try
        {
            var folder = picker.FolderName;
            var original = Path.Combine(RayLink.Client(settings.Game), "fsgame.ltx");
            busy = true;
            IsEnabled = false;
            Status.Text = "Checking and exporting the selected modules…";
            var result = await Task.Run(() => ServerPacks.Export(ModuleRoot, set, original, folder));
            Status.Text = "Exported " + result.Directory;
            MessageBox.Show(this, "Upload this folder's contents to your HTTPS host. Upload manifest.json last. " +
                "Pass its URL to Advertise.ps1 with -Mods or share it with players.\n\n" +
                result.Directory + "\n\nFor this installation use -fsltx " + result.Layout.File, "Server mods exported");
        }
        catch (Exception error) { Status.Text = error.Message; }
        finally { busy = false; IsEnabled = true; }
    }

    async void Connect(object sender, RoutedEventArgs e)
    {
        if (busy) return;
        try
        {
            var server = Current();
            var command = RayLink.Command(settings.Game, Nick.Text.Trim(), server);
            var set = (string)Sets.SelectedItem;
            if (server.Mods != null) RayLink.ApplyLayout(command, await Sync(server));
            else if (set != Modules.Stock)
            {
                busy = true;
                IsEnabled = false;
                Status.Text = "Verifying local modules…";
                await Task.Run(() => RayLink.UseModules(command, ModuleRoot, set));
                busy = false;
                IsEnabled = true;
            }
            Save();
            using var game = RayLink.Launch(command);
            playing = true;
            Join.IsEnabled = false;
            Status.Text = $"Started RayLink for {server.Address}. Connection status appears in the game.";
            await game.WaitForExitAsync();
            Status.Text = game.ExitCode == 0 ? "RayLink closed." : $"RayLink exited with code {game.ExitCode}.";
        }
        catch (OperationCanceledException) { Status.Text = "Mod preparation canceled or timed out. The game was not started."; }
        catch (Exception error) { Status.Text = error.Message; }
        finally { playing = busy = false; IsEnabled = true; Join.IsEnabled = true; }
    }
}
