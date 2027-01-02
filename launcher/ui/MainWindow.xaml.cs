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
        Nick.Text = settings.Nick;
        Address.Text = settings.LastMods == null ? settings.Last : $"zonem://{settings.Last}?mods={settings.LastMods}";
        ShowGame();
        ShowList(settings.Saved);
        var last = settings.Saved.Find(s => s.Address == settings.Last);
        if (last != null) Servers.SelectedItem = last;
        else if (Address.Text.Length > 0) Direct.IsExpanded = true;
        Loaded += (_, _) => { if (Browser.Visibility == Visibility.Visible && settings.Saved.Count == 0 && Address.Text.Length == 0) BrowsePublic(); };
        Closing += (_, e) => { if (busy) { transfer?.Cancel(); e.Cancel = true; } };
        Closed += (_, _) => { if (downloads == null) packHttp.Dispose(); };
    }

    void BrowsePublic()
    {
        PublicTab.IsChecked = true;
        _ = Reload();
    }

    void ShowGame()
    {
        try
        {
            RayLink.Client(settings.Game);
            Setup.Visibility = Visibility.Collapsed;
            Browser.Visibility = Visibility.Visible;
            Join.IsEnabled = true;
            Status.Text = "Choose a server and click Join server.";
        }
        catch
        {
            Setup.Visibility = Visibility.Visible;
            Browser.Visibility = Visibility.Collapsed;
            Join.IsEnabled = false;
            Status.Text = "ZoneM will verify the game and set up multiplayer in this folder.";
        }
    }

    async void OpenSettings(object sender, RoutedEventArgs e)
    {
        if (busy || playing) return;
        try
        {
            var dialog = new LauncherSettings(Root, settings) { Owner = this };
            if (dialog.ShowDialog() == true && dialog.SelectedClient != null)
                await Configure(dialog.SelectedClient);
        }
        catch (Exception error) { Status.Text = error.Message; }
    }

    bool selecting;
    void AddressChanged(object sender, TextChangedEventArgs e)
    {
        if (selecting || Stock == null) return;
        Servers.SelectedItem = null;
        Stock.IsChecked = false;
        Label.Clear();
        Stock.IsEnabled = !Address.Text.TrimStart().StartsWith("zonem://", StringComparison.OrdinalIgnoreCase);
    }

    Server Current()
    {
        var server = Server.FromInvite(Label.Text, Address.Text);
        if (Stock.IsChecked == true && server.Mods != null)
            throw new InvalidOperationException("Stock RayLink cannot load a ZoneM mod pack.");
        return server with { Stock = Stock.IsChecked == true };
    }

    bool Review(PackReview pack) => new PackReviewWindow(pack) { Owner = this }.ShowDialog() == true;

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

    void Save()
    {
        var server = string.IsNullOrWhiteSpace(Address.Text) ? null : Current();
        settings = settings with { Nick = Nick.Text.Trim(), Last = server?.Address ?? "", LastMods = server?.Mods };
        settings.Save(Root);
    }

    void ShowList(List<Server> rows)
    {
        var selected = Servers.SelectedItem as Server;
        Servers.ItemsSource = rows.ToList();
        if (selected != null)
        {
            Address.Clear();
            var match = rows.Find(s => s.Address == selected.Address);
            if (match != null) Servers.SelectedItem = match;
        }
        Empty.Text = rows.Count > 0 ? "" : PublicTab.IsChecked == true
            ? "No public servers listed." : "Choose Public to browse servers or use Direct connect for a private address.";
        ForgetButton.IsEnabled = SavedTab.IsChecked == true && Servers.SelectedItem != null;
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

    void Pick(object sender, SelectionChangedEventArgs e)
    {
        ForgetButton.IsEnabled = SavedTab.IsChecked == true && Servers.SelectedItem is Server;
        if (Servers.SelectedItem is not Server server) return;
        selecting = true;
        Address.Text = server.Invite;
        Label.Text = server.Name;
        Stock.IsEnabled = server.Mods == null;
        Stock.IsChecked = server.Stock;
        selecting = false;
        if (!busy && !playing && Join.IsEnabled)
            Status.Text = server.Mods == null ? server.Description : "ZoneM will check the required mods when you join " + server.Name + ".";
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
            Direct.IsExpanded = false;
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

    void SelectAnomaly(object sender, RoutedEventArgs e) => Choose("Anomaly 1.5.3|*.zip;*.exe");
    void DragFiles(object sender, DragEventArgs e)
    {
        e.Effects = !busy && !playing && e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
        e.Handled = true;
    }

    void FileDropped(object sender, DragEventArgs e)
    {
        if (busy || playing || !e.Data.GetDataPresent(DataFormats.FileDrop)) return;
        e.Handled = true;
        if (e.Data.GetData(DataFormats.FileDrop) is string[] { Length: 1 } paths) _ = Configure(paths[0]);
        else Status.Text = "Drop one Anomaly ZIP, folder or executable at a time.";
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
            if (settings.Saved.Count == 0 && Address.Text.Length == 0) BrowsePublic();
        }
        catch (Exception error) { Status.Text = error.Message; }
        finally { IsEnabled = true; busy = false; }
    }

    async void Connect(object sender, RoutedEventArgs e)
    {
        if (busy || playing) return;
        if (string.IsNullOrWhiteSpace(Address.Text))
        {
            Status.Text = "Select a server or enter an address in Direct connect.";
            return;
        }
        try
        {
            var server = Current();
            var command = RayLink.Command(settings.Game, Nick.Text.Trim(), server);
            if (server.Mods != null) RayLink.ApplyLayout(command, await Sync(server));
            else if (!server.Stock)
            {
                busy = true;
                IsEnabled = false;
                Status.Text = "Preparing ZoneM Freeplay…";
                await Task.Run(() => RayLink.UseModules(command, ModuleRoot, Modules.Zone));
                busy = false;
                IsEnabled = true;
            }
            if (server.Stock && !settings.Saved.Contains(server))
            {
                settings.Saved.RemoveAll(s => s.Address == server.Address);
                settings.Saved.Insert(0, server);
            }
            Save();
            using var game = RayLink.Launch(command);
            playing = true;
            MainArea.IsEnabled = Nick.IsEnabled = Join.IsEnabled = false;
            Status.Text = $"Joining {server.Name}…";
            var hideDuringPlay = IsVisible && !server.Stock;
            if (hideDuringPlay) Hide();
            try { await game.WaitForExitAsync(); }
            finally
            {
                if (hideDuringPlay)
                {
                    if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
                    Show();
                    Activate();
                }
            }
            Status.Text = game.ExitCode == 0 ? "Game closed." : $"Game exited with code {game.ExitCode}.";
        }
        catch (OperationCanceledException) { Status.Text = "Mod preparation canceled or timed out. The game was not started."; }
        catch (Exception error) { Status.Text = error.Message; }
        finally { playing = busy = false; IsEnabled = MainArea.IsEnabled = Nick.IsEnabled = Join.IsEnabled = true; }
    }
}
