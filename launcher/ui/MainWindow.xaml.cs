using System.IO;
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

    [STAThread]
    public static void Main()
    {
        try { new Application().Run(new MainWindow()); }
        catch (Exception error) { MessageBox.Show(error.Message, "ZoneM"); }
    }

    public MainWindow() : this(AppContext.BaseDirectory) { }

    public MainWindow(string folder)
    {
        Root = folder;
        InitializeComponent();
        settings = Settings.Load(Root);
        Sets.ItemsSource = Modules.Choices(ModuleRoot);
        Sets.SelectedIndex = 0;
        Nick.Text = settings.Nick;
        Address.Text = settings.Last;
        ShowGame();
        ShowList(settings.Saved);
        Closing += (_, e) => { if (busy) e.Cancel = true; };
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

    void SelectSet(object sender, SelectionChangedEventArgs e)
    {
        var set = Sets.SelectedItem as string;
        bool stock = set == null || set == Modules.Stock;
        Prepare.Visibility = stock ? Visibility.Collapsed : Visibility.Visible;
        ModuleHint.Text = stock ? "Use this for an unmodified RayLink server."
            : set == Modules.Zone ? "Story mode off. Repeatable jobs available. No extra modules."
            : "Freeplay with local modules. Choose the same set as your server.";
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
        settings = settings with { Nick = Nick.Text.Trim(), Last = Address.Text.Trim() };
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

    void Pick(object sender, SelectionChangedEventArgs e)
    {
        ForgetButton.IsEnabled = SavedTab.IsChecked == true && Servers.SelectedItem is Server;
        if (Servers.SelectedItem is not Server server) return;
        Address.Text = server.Address;
        Label.Text = server.Name;
    }

    void Remember(object sender, RoutedEventArgs e)
    {
        try
        {
            var server = Server.Parse(Label.Text, Address.Text);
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
            Save();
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

    async void Connect(object sender, RoutedEventArgs e)
    {
        if (busy) return;
        try
        {
            var server = Server.Parse(Label.Text, Address.Text);
            var command = RayLink.Command(settings.Game, Nick.Text.Trim(), server);
            var set = (string)Sets.SelectedItem;
            if (set != Modules.Stock)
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
            Join.IsEnabled = false;
            Status.Text = $"Started RayLink for {server.Address}. Connection status appears in the game.";
            await game.WaitForExitAsync();
            Status.Text = game.ExitCode == 0 ? "RayLink closed." : $"RayLink exited with code {game.ExitCode}.";
        }
        catch (Exception error) { Status.Text = error.Message; }
        finally { busy = false; IsEnabled = true; Join.IsEnabled = true; }
    }
}
