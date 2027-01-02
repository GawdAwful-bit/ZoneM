using System.IO;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;

namespace ZoneM;

public partial class LauncherSettings : Window
{
    readonly string ModuleRoot;
    readonly Settings settings;
    bool busy;
    public string? SelectedClient { get; private set; }

    public LauncherSettings(string root, Settings options)
    {
        InitializeComponent();
        settings = options;
        ModuleRoot = Path.Combine(root, "Modules");
        try { GamePath.Text = RayLink.Client(settings.Game); }
        catch { GamePath.Text = "Drop Anomaly on the main window to set up a new game."; }
        RefreshSets(Modules.Zone);
        Closing += (_, e) => e.Cancel = busy;
    }

    void RefreshSets(string selected)
    {
        Sets.ItemsSource = Modules.Choices(ModuleRoot).Where(s => s != Modules.Stock);
        Sets.SelectedItem = selected;
    }

    void SelectSet(object sender, SelectionChangedEventArgs e)
    {
        Export.IsEnabled = Sets.SelectedItem is string set && set != Modules.Zone;
    }

    void SelectClient(object sender, RoutedEventArgs e)
    {
        var picker = new OpenFileDialog { Filter = "RayLink DX11|" + RayLink.Image };
        if (picker.ShowDialog(this) != true) return;
        SelectedClient = picker.FileName;
        DialogResult = true;
    }

    void CreateSet(object sender, RoutedEventArgs e)
    {
        try
        {
            var dialog = new ModulePicker(ModuleRoot, Path.Combine(RayLink.Client(settings.Game), "fsgame.ltx")) { Owner = this };
            if (dialog.ShowDialog() != true) return;
            RefreshSets(dialog.CreatedSet!);
            Status.Text = $"Selected {dialog.CreatedSet} with {string.Join(", ", dialog.Included)}.";
        }
        catch (Exception error) { Status.Text = error.Message; }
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
            MessageBox.Show(this, $"Launch the server from {layout.Root} using its bin folder and\n\n{flag}\n\n" +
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
                result.Directory + "\n\nUse Prepare server to create the matching game directory.", "Server mods exported");
        }
        catch (Exception error) { Status.Text = error.Message; }
        finally { busy = false; IsEnabled = true; }
    }

}
