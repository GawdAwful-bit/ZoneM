using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace ZoneM;

public partial class ModulePicker : Window
{
    readonly string root, layout;
    public string CreatedSet { get; private set; } = "";
    public string[] Included { get; private set; } = [];

    public ModulePicker(string root, string layout)
    {
        this.root = root;
        this.layout = layout;
        InitializeComponent();
        Closing += (_, e) => { if (!IsEnabled) e.Cancel = true; };
        ReadPackages();
    }

    void OpenFolder(object sender, RoutedEventArgs e)
    {
        try
        {
            var folder = Directory.CreateDirectory(Path.Combine(root, "packages"));
            Process.Start(new ProcessStartInfo(folder.FullName) { UseShellExecute = true });
        }
        catch (Exception error) { Feedback.Text = error.Message; }
    }

    void Reload(object sender, RoutedEventArgs e) => ReadPackages();
    void ReadPackages()
    {
        Rows.Children.Clear();
        SaveSet.IsEnabled = false;
        try
        {
            foreach (var package in Modules.Installed(root))
            {
                var text = $"{package.Id}    {package.Version}";
                if (package.Dependencies.Length > 0) text += "\nRequires " + package.Dependencies;
                Rows.Children.Add(new CheckBox { Tag = package, Margin = new Thickness(14, 11, 14, 11),
                    Content = new TextBlock { Text = text, Foreground = Brushes.WhiteSmoke, TextWrapping = TextWrapping.Wrap } });
            }
            SaveSet.IsEnabled = Rows.Children.Count > 0;
            Feedback.Text = SaveSet.IsEnabled ? "Use a new lowercase name." : "Add a package folder and click Reload.";
        }
        catch (Exception error) { Feedback.Text = error.Message; }
    }

    async void Save(object sender, RoutedEventArgs e)
    {
        var choices = Rows.Children.Cast<CheckBox>().Where(c => c.IsChecked == true)
            .Select(c => (Modules.Choice)c.Tag).ToArray();
        var name = SetName.Text.Trim();
        try
        {
            IsEnabled = false;
            Feedback.Text = "Checking dependencies and building layout…";
            var result = await Task.Run(() => Modules.CreateSet(root, name, choices, layout));
            CreatedSet = name;
            Included = result.Packages;
        }
        catch (Exception error) { Feedback.Text = error.Message; return; }
        finally { IsEnabled = true; }
        DialogResult = true;
    }
}
