using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

namespace ZoneM;

public record Server(string file, string name, string address, string player, string players,
    string latency, bool online, string? map, string? reason, bool joinable, bool favorite,
    string? description, string? tags, string? region, string? mods, bool password,
    string? fingerprint, bool? trusted)
{
    public string FavoriteMark => favorite ? "★" : "";
    public string DisplayMap => string.IsNullOrWhiteSpace(map) ? "—" : map;
    public string Subtitle => string.Join(" · ", new[] { region, string.IsNullOrWhiteSpace(player) ? address : player }
        .Where(value => !string.IsNullOrWhiteSpace(value)));
    public string DisplayReason => !string.IsNullOrWhiteSpace(reason) ? reason
        : joinable ? "" : online ? "Unavailable to join." : "Offline or unreachable.";
    public string Metadata => string.Join("\n", new[] {
        string.IsNullOrWhiteSpace(player) ? null : $"Profile  {player}",
        string.IsNullOrWhiteSpace(region) ? null : $"Region  {region}",
        string.IsNullOrWhiteSpace(tags) ? null : $"Tags  {tags}",
        string.IsNullOrWhiteSpace(mods) ? null : $"Mods  {mods}",
        password ? "Password required" : null
    }.Where(value => value is not null));
}

public partial class MainWindow : Window
{
    static readonly string Root = AppContext.BaseDirectory;
    const string OfficialDownload = "https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153";
    const string ProfileBackupExtension = ".zonem-profile";
    const string ProfileBackupFilter = "ZoneM profile backups (*.zonem-profile)|*.zonem-profile";
    const int ProfilePasswordMinLength = 10;
    const int ProfilePasswordMaxLength = 128;
    static readonly UTF8Encoding Utf8 = new(false);
    static readonly Regex NamePattern = new(@"\A[A-Za-z0-9_-]{2,24}\z");
    static readonly Regex AddressPattern = new(@"\A(\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9.-]+):([0-9]{1,5})\z");
    static readonly Regex InviteSecret = new("[a-fA-F0-9]{64}");

    readonly string? preview;
    Server[] entries = [];
    string tab = "internet";
    string savedName = "";
    string update = "";
    Version? packageVersion;
    GameState gameState;
    bool busy;
    bool currentList;
    bool loaded;
    bool Installed => gameState == GameState.Installed;

    sealed record Identity(string id, string name);
    sealed record BrowserList(Server[] servers, Identity identity, string? message);
    sealed class CommandFailed(string message) : Exception(message);

    [STAThread]
    public static void Main(string[] args)
    {
        var previewPath = args is ["--preview", var output] ? output : null;
        var folder = Path.TrimEndingDirectorySeparator(Path.GetFullPath(Root)).ToUpperInvariant();
        var folderId = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(folder)));
        using var instance = new Mutex(true, @"Local\ZoneM-" + folderId, out var firstInstance);
        if (!firstInstance)
        {
            if (previewPath is null)
                MessageBox.Show("A ZoneM window is already open for this launcher folder.", "ZoneM",
                    MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }
        try { new Application().Run(new MainWindow(previewPath)); }
        finally { instance.ReleaseMutex(); }
    }

    MainWindow(string? previewPath)
    {
        preview = previewPath;
        InitializeComponent();
        if (preview is not null)
        {
            ShowActivated = false;
            IsHitTestVisible = false;
            Focusable = false;
            PreviewKeyDown += (_, e) => e.Handled = true;
        }

        Loaded += async (_, _) =>
        {
            loaded = true;
            DetectGame();
            ApplyFilter();
            Controls();
            if (preview is null)
            {
                await Guard(() => Task.WhenAll(Refresh(), CheckUpdate()));
                return;
            }

            if (HasScript("controller.mjs"))
                await Refresh();

            await Task.Delay(250);
            var surface = (FrameworkElement)Content;
            var bitmap = new RenderTargetBitmap((int)Math.Ceiling(surface.ActualWidth),
                (int)Math.Ceiling(surface.ActualHeight), 96, 96, PixelFormats.Pbgra32);
            bitmap.Render(surface);
            var png = new PngBitmapEncoder();
            png.Frames.Add(BitmapFrame.Create(bitmap));
            using (var output = File.Create(preview))
                png.Save(output);
            Close();
        };

        Closing += (_, e) =>
        {
            if (!busy) return;
            e.Cancel = true;
            SetStatus("Wait for the current operation to finish or close the game first.");
        };
    }

    void Controls()
    {
        if (!loaded) return;
        var ready = !busy;
        var selection = Servers.SelectedItem as Server;
        Tabs.IsEnabled = Search.IsEnabled = JoinableOnly.IsEnabled = ready;
        RefreshButton.IsEnabled = ImportButton.IsEnabled = Manual.IsEnabled = ready;
        PlayerName.IsEnabled = DirectAddress.IsEnabled = ready;
        ExportProfileButton.IsEnabled = RestoreProfileButton.IsEnabled = ready;
        SaveName.IsEnabled = ready && PlayerName.Text != savedName;
        DirectButton.IsEnabled = ready && !string.IsNullOrWhiteSpace(DirectAddress.Text);
        JoinButton.IsEnabled = ready && currentList && Installed && selection is { joinable: true };
        FavoriteButton.IsEnabled = ready && currentList && selection is not null;
        FavoriteButton.Content = selection?.favorite == true ? "Remove from favorites" : "Add to favorites";
        RemoveButton.Visibility = tab == "private" ? Visibility.Visible : Visibility.Collapsed;
        RemoveButton.IsEnabled = ready && selection is not null;
        UpdateButton.Visibility = Installed ? Visibility.Visible : Visibility.Collapsed;
        UpdateButton.IsEnabled = ready && update.Length > 0;
        Details.DataContext = selection;
        Details.Visibility = ServerActions.Visibility = selection is null ? Visibility.Collapsed : Visibility.Visible;
        NoSelection.Visibility = selection is null ? Visibility.Visible : Visibility.Collapsed;
    }

    void DetectGame()
    {
        gameState = LauncherReadiness.InspectGame(Root);
        update = "";
        packageVersion = null;
        var versionPath = Path.Combine(Root, "payload", "version.txt");
        var version = typeof(MainWindow).Assembly.GetName().Version?.ToString(3) ?? "0.6.2";
        try
        {
            var stored = File.ReadAllText(versionPath).Trim();
            packageVersion = LauncherReadiness.ParseVersion(stored);
            if (packageVersion is not null)
                version = stored;
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }

        VersionText.Text = version;
        Manual.Visibility = gameState == GameState.Missing && LauncherReadiness.HasInstaller(Root)
            ? Visibility.Visible : Visibility.Collapsed;
        GameHint.Text = gameState switch
        {
            GameState.Installed => "Game installation detected.",
            GameState.Incomplete => LauncherReadiness.IncompleteGameHint,
            _ when Manual.Visibility == Visibility.Collapsed => "Launcher setup files are missing. Extract the full ZoneM launcher ZIP before dropping an Anomaly source.",
            _ => LauncherReadiness.GameSourceHint
        };
        Controls();
    }

    async Task CheckUpdate()
    {
        update = "";
        if (!Installed) return;
        if (packageVersion is null || !LauncherReadiness.HasUpdater(Root))
        {
            GameHint.Text = "Launcher update files are missing or invalid. Extract a complete ZoneM launcher ZIP to update.";
            return;
        }
        GameHint.Text = "Checking for ZoneM updates…";
        try
        {
            var result = await Run("controller.mjs", ["check"]);
            if (result.Length == 0)
                GameHint.Text = "Game installation detected. No newer ZoneM build is available.";
            else if (LauncherReadiness.ParseVersion(result) is { } newer && newer > packageVersion)
            {
                update = result;
                GameHint.Text = $"ZoneM {update} is available.";
            }
            else
                GameHint.Text = "The update check returned an unexpected version. Select Refresh to try again.";
        }
        catch
        {
            GameHint.Text = "The ZoneM update service is unavailable. Select Refresh to try again.";
        }
        Controls();
    }

    async Task Guard(Func<Task> action)
    {
        if (busy || preview is not null) return;
        busy = true;
        Controls();
        try { await action(); }
        catch (Exception e) { SetStatus(e.Message); }
        finally
        {
            busy = false;
            Controls();
        }
    }

    void SetStatus(string message)
    {
        var line = message.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries).FirstOrDefault()?.Trim() ?? "";
        line = InviteSecret.Replace(line, "[redacted]");
        Status.Text = line;
        Status.ToolTip = line.Length == 0 ? null : line;
    }

    static bool HasScript(string script) =>
        File.Exists(Path.Combine(Root, "node.exe")) && File.Exists(Path.Combine(Root, script));

    async Task<string> Run(string script, string[] arguments, bool progress = false, string? password = null)
    {
        if (!HasScript(script))
            throw new IOException("Launcher files are missing. Extract the complete ZoneM launcher package.");

        var start = new ProcessStartInfo(Path.Combine(Root, "node.exe"))
        {
            WorkingDirectory = Root,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = password is not null,
            StandardOutputEncoding = Utf8,
            StandardErrorEncoding = Utf8
        };
        if (password is not null)
            start.StandardInputEncoding = Utf8;
        start.ArgumentList.Add(script);
        foreach (var argument in arguments)
            start.ArgumentList.Add(argument);

        using var child = Process.Start(start) ?? throw new IOException("Couldn’t start the launcher service.");
        var output = progress ? StreamStatus(child.StandardOutput, password) : child.StandardOutput.ReadToEndAsync();
        var errors = progress ? StreamStatus(child.StandardError, password) : child.StandardError.ReadToEndAsync();

        var inputFailed = false;
        if (password is not null)
        {
            try
            {
                using var input = child.StandardInput;
                input.NewLine = "\n";
                await input.WriteLineAsync(password);
            }
            catch (IOException) { inputFailed = true; }
        }

        await child.WaitForExitAsync();
        var result = await output;
        var error = await errors;
        if (!progress)
        {
            result = RedactPassword(result, password);
            error = RedactPassword(error, password);
        }
        error = error.Trim();
        if (child.ExitCode != 0)
            throw new CommandFailed(error.Length == 0 ? "Operation failed. Try again." : error);
        if (inputFailed)
            throw new CommandFailed("Couldn’t send the password to the launcher service.");
        return result.Trim();
    }

    async Task<string> StreamStatus(StreamReader stream, string? password)
    {
        var last = "";
        while (await stream.ReadLineAsync() is string line)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            last = RedactPassword(line, password);
            SetStatus(last);
        }
        return last;
    }

    static string RedactPassword(string text, string? password) =>
        string.IsNullOrEmpty(password) ? text : text.Replace(password, "[redacted]", StringComparison.Ordinal);

    async Task Refresh(string? completed = null)
    {
        currentList = false;
        SetStatus(completed ?? "Refreshing servers…");
        try
        {
            var result = JsonSerializer.Deserialize<BrowserList>(await Run("controller.mjs", ["list", tab]))
                ?? throw new JsonException();
            if (result.identity?.name is { } name)
                ApplyIdentity(name);

            entries = result.servers ?? [];
            currentList = true;
            ApplyFilter();
            SetStatus(completed ?? (string.IsNullOrWhiteSpace(result.message) ? "" : result.message));
        }
        catch (Exception e) when (e is IOException or CommandFailed or JsonException or System.ComponentModel.Win32Exception)
        {
            ApplyFilter();
            var failure = e is JsonException ? "The launcher service returned an invalid server list." : e.Message;
            SetStatus(completed is null ? failure : $"{completed} {failure}");
        }
    }

    void ApplyFilter()
    {
        var selected = (Servers.SelectedItem as Server)?.file;
        var words = Search.Text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        var joinableOnly = JoinableOnly.IsChecked == true;
        var filtered = entries.Where(server =>
        {
            if (joinableOnly && !server.joinable) return false;
            var text = string.Join(" ", server.name, server.address, server.player, server.map,
                server.region, server.tags, server.description, server.mods);
            return words.All(word => text.Contains(word, StringComparison.OrdinalIgnoreCase));
        }).ToArray();
        Servers.ItemsSource = filtered;
        Servers.SelectedItem = filtered.FirstOrDefault(server => server.file == selected)
            ?? filtered.FirstOrDefault(server => server.joinable) ?? filtered.FirstOrDefault();
        Empty.Visibility = filtered.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        (EmptyTitle.Text, EmptyHint.Text) = entries.Length != 0
            ? ("No matching servers", joinableOnly ? "Clear Joinable only or try another search." : "Try another search.")
            : tab switch
            {
                "favorites" => ("No favorites yet", "Add a server to favorites from its details."),
                "history" => ("No session history", "Servers you join will appear here."),
                "private" => ("No private profiles", "Drop a player invite from your host or select Import invite or directory."),
                _ => ("No Internet servers", "Refresh the list or enter a server address in Direct Connect.")
            };
        Controls();
    }

    async void ChangeTab(object sender, RoutedEventArgs e)
    {
        if (!loaded || sender is not RadioButton { Tag: string selected } || selected == tab) return;
        await Guard(() => OpenTab(selected));
    }

    async Task OpenTab(string selected, string? completed = null, bool clearFilters = false)
    {
        if (selected != tab)
        {
            tab = selected;
            entries = [];
            currentList = false;
            Tabs.Children.OfType<RadioButton>().First(button => Equals(button.Tag, selected)).IsChecked = true;
        }
        if (clearFilters)
        {
            Search.Clear();
            JoinableOnly.IsChecked = false;
        }
        ApplyFilter();
        if (entries.Length == 0)
        {
            EmptyTitle.Text = "Refreshing servers…";
            EmptyHint.Text = "";
        }
        await Refresh(completed);
    }

    void SearchChanged(object sender, TextChangedEventArgs e)
    {
        if (loaded) ApplyFilter();
    }

    void JoinabilityChanged(object sender, RoutedEventArgs e)
    {
        if (loaded) ApplyFilter();
    }

    void Selection(object sender, SelectionChangedEventArgs e) => Controls();
    void PlayerNameChanged(object sender, TextChangedEventArgs e) => Controls();
    void DirectAddressChanged(object sender, TextChangedEventArgs e) => Controls();

    async void RefreshList(object sender, RoutedEventArgs e) => await Guard(async () =>
    {
        DetectGame();
        await Task.WhenAll(Refresh(), CheckUpdate());
    });

    async void SavePlayerName(object sender, RoutedEventArgs e) => await Guard(SaveIdentity);

    async void PlayerNameKey(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter || !SaveName.IsEnabled) return;
        e.Handled = true;
        await Guard(SaveIdentity);
    }

    async Task SaveIdentity()
    {
        var name = PlayerName.Text;
        if (!NamePattern.IsMatch(name))
        {
            SetStatus("Use 2–24 letters, numbers, underscores or hyphens for your player name.");
            return;
        }
        Identity? identity;
        try
        {
            identity = JsonSerializer.Deserialize<Identity>(await Run("controller.mjs", ["name", name]));
        }
        catch (JsonException)
        {
            identity = null;
        }
        if (identity?.name != name || string.IsNullOrWhiteSpace(identity.id))
            throw new CommandFailed("The launcher couldn’t confirm the saved player name. Select Refresh before trying again.");
        ApplyIdentity(identity.name, replaceDraft: true);
        await Refresh($"Player name saved as {name}.");
    }

    void ApplyIdentity(string name, bool replaceDraft = false)
    {
        var keepDraft = !replaceDraft && PlayerName.Text != savedName;
        savedName = name;
        if (!keepDraft)
            PlayerName.Text = name;
        PlayerName.ToolTip = savedName.Length == 0 ? "2–24 letters, numbers, underscores or hyphens"
            : $"Current player name: {savedName}. Use 2–24 letters, numbers, underscores or hyphens.";
        Controls();
    }

    async void ExportProfile(object sender, RoutedEventArgs e) => await Guard(async () =>
    {
        var picker = new SaveFileDialog
        {
            Title = "Save encrypted profile backup",
            Filter = ProfileBackupFilter,
            DefaultExt = ProfileBackupExtension,
            FileName = "ZoneM.zonem-profile",
            AddExtension = true,
            OverwritePrompt = false
        };
        picker.FileOk += (_, args) =>
        {
            var error = File.Exists(picker.FileName) || Directory.Exists(picker.FileName)
                ? "That name is already in use. Choose a different filename."
                : !string.Equals(Path.GetExtension(picker.FileName), ProfileBackupExtension, StringComparison.OrdinalIgnoreCase)
                    ? "Use the .zonem-profile extension for your profile backup."
                    : null;
            if (error is null) return;
            args.Cancel = true;
            MessageBox.Show(this, error, "Back up profile", MessageBoxButton.OK, MessageBoxImage.Information);
        };
        if (picker.ShowDialog(this) != true) return;

        var password = AskPassword("Back up profile",
            "Choose a password of 10–128 characters. You’ll need it to restore the saved player identity.",
            "Back up", ProfilePasswordMinLength, ProfilePasswordMaxLength, repeatPassword: true);
        if (password is null) return;
        if (File.Exists(picker.FileName) || Directory.Exists(picker.FileName))
            throw new IOException("That name is already in use. Choose a different filename.");

        SetStatus("Creating encrypted profile backup…");
        await Run("controller.mjs", ["export-profile", picker.FileName], password: password);
        SetStatus($"Profile backup saved to {picker.FileName}");
    });

    async void RestoreProfile(object sender, RoutedEventArgs e) => await Guard(async () =>
    {
        var picker = new OpenFileDialog { Title = "Open encrypted profile backup", Filter = ProfileBackupFilter };
        if (picker.ShowDialog(this) != true) return;
        if (!string.Equals(Path.GetExtension(picker.FileName), ProfileBackupExtension, StringComparison.OrdinalIgnoreCase))
            throw new IOException("Choose a .zonem-profile backup file.");

        var choice = MessageBox.Show(this,
            $"Replace your active player identity and name with the profile in {Path.GetFileName(picker.FileName)}? Your current key will be backed up automatically.",
            "Restore profile?", MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No);
        if (choice != MessageBoxResult.Yes) return;

        var password = AskPassword("Restore profile", "Enter the password you used to create this backup.",
            "Restore", ProfilePasswordMinLength, ProfilePasswordMaxLength);
        if (password is null) return;

        SetStatus("Restoring player profile…");
        await Run("controller.mjs", ["restore-profile", picker.FileName], password: password);
        ApplyIdentity("", replaceDraft: true);
        await Refresh("Profile restored. Your previous key was backed up.");
    });

    async void ToggleFavorite(object sender, RoutedEventArgs e) => await Guard(async () =>
    {
        if (!currentList || Servers.SelectedItem is not Server server) return;
        await Run("controller.mjs", ["favorite", server.file]);
        entries = tab == "favorites" && server.favorite
            ? entries.Where(item => item.file != server.file).ToArray()
            : entries.Select(item => item.file == server.file ? item with { favorite = !item.favorite } : item).ToArray();
        ApplyFilter();
        await Refresh(server.favorite ? "Removed from favorites." : "Added to favorites.");
    });

    async void RemoveProfile(object sender, RoutedEventArgs e) => await Guard(async () =>
    {
        if (tab != "private" || Servers.SelectedItem is not Server server) return;
        if (MessageBox.Show(this, $"Remove the saved invite for {server.name}? You’ll need it to add this profile again.",
            "Remove invite", MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) != MessageBoxResult.Yes)
            return;
        await Run("controller.mjs", ["remove", server.file]);
        entries = entries.Where(item => item.file != server.file).ToArray();
        ApplyFilter();
        await Refresh("Private invite removed.");
    });

    async void DirectConnect(object sender, RoutedEventArgs e) => await Guard(ProbeAndJoin);

    async void DirectAddressKey(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter || !DirectButton.IsEnabled) return;
        e.Handled = true;
        await Guard(ProbeAndJoin);
    }

    async Task ProbeAndJoin()
    {
        var address = DirectAddress.Text.Trim();
        var match = AddressPattern.Match(address);
        if (!match.Success || Uri.CheckHostName(match.Groups[1].Value.Trim('[', ']')) == UriHostNameType.Unknown
            || !ushort.TryParse(match.Groups[2].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var port) || port == 0)
        {
            SetStatus("Enter a server address as host:port or [IPv6]:port.");
            return;
        }

        SetStatus($"Contacting {address}…");
        var server = JsonSerializer.Deserialize<Server>(await Run("controller.mjs", ["direct", address]))
            ?? throw new CommandFailed("The server returned no information.");
        if (string.IsNullOrWhiteSpace(server.file))
            throw new CommandFailed("The launcher service returned an invalid server reference.");

        if (server.trusted != true)
        {
            var fingerprint = server.fingerprint;
            if (string.IsNullOrWhiteSpace(fingerprint) || fingerprint.Length > 256 || fingerprint.Any(c => c < ' ' || c > '~'))
                throw new CommandFailed("The server did not provide a valid certificate fingerprint.");

            var choice = MessageBox.Show(this,
                $"Address: {address}\nServer: {server.name}\nFingerprint: {fingerprint}\n\nCompare the fingerprint with one from the host before trusting this server.",
                "Trust server certificate?", MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No);
            if (choice != MessageBoxResult.Yes)
            {
                SetStatus("Direct connection canceled.");
                return;
            }
            await Run("controller.mjs", ["trust", server.file]);
        }

        if (!server.joinable)
            SetStatus(server.DisplayReason);
        else if (!Installed)
            SetStatus(GameHint.Text);
        else
            await Play(server);
    }

    async void Connect(object sender, RoutedEventArgs e) => await Guard(async () =>
    {
        if (currentList && Installed && Servers.SelectedItem is Server { joinable: true } server)
            await Play(server);
    });

    async Task Play(Server server)
    {
        string? password = null;
        if (server.password)
        {
            password = AskPassword("Server password", server.name, "Join");
            if (password is null)
            {
                SetStatus("Join canceled.");
                return;
            }
        }

        SetStatus($"Joining {server.name}…");
        try
        {
            await Run("controller.mjs", ["play", server.file], progress: true, password: password);
            await Refresh("Session ended.");
        }
        catch (CommandFailed e)
        {
            await Refresh(e.Message);
        }
    }

    string? AskPassword(string title, string message, string action, int minimumLength = 1,
        int maximumLength = int.MaxValue, bool repeatPassword = false)
    {
        var panel = new StackPanel { Margin = new Thickness(18) };
        panel.Children.Add(new TextBlock
        {
            Text = message, TextWrapping = TextWrapping.Wrap, MaxHeight = 64,
            Margin = new Thickness(0, 0, 0, 10), FontWeight = FontWeights.SemiBold
        });

        PasswordBox AddPasswordBox(string label)
        {
            panel.Children.Add(new TextBlock { Text = label, Margin = new Thickness(0, 4, 0, 3) });
            var field = new PasswordBox
            {
                Padding = new Thickness(8), Background = Background, Foreground = Foreground,
                BorderBrush = (Brush)FindResource("Line"), CaretBrush = (Brush)FindResource("Gold")
            };
            System.Windows.Automation.AutomationProperties.SetName(field, label);
            panel.Children.Add(field);
            return field;
        }

        var box = AddPasswordBox("Password");
        var repeated = repeatPassword ? AddPasswordBox("Confirm password") : null;
        var feedback = new TextBlock { Foreground = (Brush)FindResource("Gold"), TextWrapping = TextWrapping.Wrap };
        panel.Children.Add(feedback);

        var buttons = new StackPanel
        {
            Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 13, 0, 0)
        };
        panel.Children.Add(buttons);
        var cancel = new Button
        {
            Content = "Cancel", IsCancel = true, Margin = new Thickness(0, 0, 8, 0),
            Style = (Style)FindResource(typeof(Button))
        };
        var confirm = new Button { Content = action, IsDefault = true, IsEnabled = false, Style = (Style)FindResource("Primary") };
        buttons.Children.Add(cancel);
        buttons.Children.Add(confirm);

        var dialog = new Window
        {
            Owner = this, Title = title, Content = panel, Width = 390,
            SizeToContent = SizeToContent.Height, ResizeMode = ResizeMode.NoResize, ShowInTaskbar = false,
            WindowStartupLocation = WindowStartupLocation.CenterOwner, WindowStyle = WindowStyle.ToolWindow,
            Background = (Brush)FindResource("Panel"), Foreground = Foreground, FontFamily = FontFamily, FontSize = FontSize
        };
        void CheckPassword(object sender, RoutedEventArgs e)
        {
            using var secret = box.SecurePassword;
            using var confirmation = repeated?.SecurePassword;
            var lengthValid = secret.Length >= minimumLength && secret.Length <= maximumLength;
            confirm.IsEnabled = lengthValid && (confirmation is null || confirmation.Length > 0);
            feedback.Text = secret.Length == 0 || lengthValid ? "" : $"Use {minimumLength}–{maximumLength} characters.";
            feedback.Visibility = feedback.Text.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
        }

        feedback.Visibility = Visibility.Collapsed;
        box.PasswordChanged += CheckPassword;
        if (repeated is not null) repeated.PasswordChanged += CheckPassword;
        string? password = null;
        confirm.Click += (_, _) =>
        {
            var value = box.Password;
            if (value.IndexOfAny(['\r', '\n']) >= 0)
            {
                feedback.Text = "Enter the password on one line.";
                feedback.Visibility = Visibility.Visible;
                box.Focus();
                return;
            }
            if (repeated is not null && !string.Equals(value, repeated.Password, StringComparison.Ordinal))
            {
                feedback.Text = "Passwords don’t match.";
                feedback.Visibility = Visibility.Visible;
                repeated.Focus();
                return;
            }
            password = value;
            dialog.DialogResult = true;
        };
        dialog.Loaded += (_, _) => box.Focus();
        var accepted = dialog.ShowDialog() == true;
        box.Clear();
        repeated?.Clear();
        return accepted ? password : null;
    }

    async void UpdateGame(object sender, RoutedEventArgs e)
    {
        var restart = false;
        await Guard(async () =>
        {
            if (!Installed || update.Length == 0) return;
            var choice = MessageBox.Show(this,
                $"Download ZoneM {update}? The launcher will close and reopen when the update is ready.",
                "Update ZoneM", MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No);
            if (choice != MessageBoxResult.Yes) return;

            SetStatus($"Downloading ZoneM {update}…");
            await Run("controller.mjs", ["update"], progress: true);
            update = "";
            SetStatus("Update ready. Restarting ZoneM…");
            restart = true;
        });

        if (restart)
            _ = Dispatcher.BeginInvoke(System.Windows.Threading.DispatcherPriority.Send, new Action(Close));
    }

    async void ChooseImport(object sender, RoutedEventArgs e)
    {
        if (busy || preview is not null) return;
        var dialog = new OpenFileDialog { Filter = "JSON files (*.json)|*.json|All files (*.*)|*.*" };
        if (dialog.ShowDialog(this) == true)
            await Guard(() => Import(dialog.FileName));
    }

    async Task Import(string path)
    {
        if (!File.Exists(path))
            throw new IOException("Choose a player invite or a server directory file.");
        SetStatus("Importing file…");
        var result = await Run("controller.mjs", ["import", path]);
        if (result.StartsWith("Added ", StringComparison.Ordinal) || result == "Added")
            await OpenTab("private", "Private invite added.", clearFilters: true);
        else if (result == "Directory saved")
            await OpenTab("internet", "Server directory saved.", clearFilters: true);
        else
            await Refresh("File imported.");
    }

    async Task HandleDrop(string path)
    {
        switch (LauncherReadiness.ClassifyDrop(path))
        {
            case DropKind.Archive:
                await InstallGame(path, "--archive");
                break;
            case DropKind.ExistingGame:
                await InstallGame(path, "--existing");
                break;
            case DropKind.InviteOrDirectory:
                await Import(path);
                break;
            case DropKind.InvalidExecutable:
                SetStatus("Drop AnomalyLauncher.exe from the game folder or AnomalyDX11.exe from its bin folder.");
                break;
            default:
                SetStatus("Drop an official Anomaly .7z archive, an Anomaly executable, or a ZoneM invite or directory JSON file.");
                break;
        }
    }

    async Task InstallGame(string path, string sourceOption)
    {
        if (Installed && LauncherReadiness.InspectGame(Root) == GameState.Installed)
            throw new IOException("Anomaly is already installed in this launcher folder.");
        DetectGame();
        if (gameState == GameState.Installed)
            throw new IOException("Anomaly is already installed in this launcher folder. Select Refresh to check for updates.");
        if (gameState == GameState.Incomplete)
            throw new IOException(LauncherReadiness.IncompleteGameHint);
        if (!LauncherReadiness.HasInstaller(Root))
            throw new IOException(GameHint.Text);
        if (!File.Exists(path))
            throw new IOException("The Anomaly source file is missing or inaccessible. Check the file and drop it again.");

        SetStatus(sourceOption == "--existing" ? "Copying the existing installation…" : "Preparing the Anomaly archive…");
        try
        {
            await Run("installer.mjs", ["--root", Root, sourceOption, path], progress: true);
        }
        finally
        {
            DetectGame();
        }
        if (!Installed)
            throw new IOException("Setup finished without a usable Game folder. Check the launcher folder before trying again.");
        await Task.WhenAll(Refresh("Anomaly setup complete."), CheckUpdate());
    }

    void DragFiles(object sender, DragEventArgs e)
    {
        e.Effects = !busy && preview is null && e.Data.GetDataPresent(DataFormats.FileDrop)
            ? DragDropEffects.Copy : DragDropEffects.None;
        e.Handled = true;
    }

    async void FileDropped(object sender, DragEventArgs e)
    {
        if (!e.Data.GetDataPresent(DataFormats.FileDrop)) return;
        e.Handled = true;
        if (busy || preview is not null) return;
        if (e.Data.GetData(DataFormats.FileDrop) is not string[] { Length: 1 } files)
        {
            SetStatus("Drop one file at a time.");
            return;
        }
        await Guard(() => HandleDrop(files[0]));
    }

    async void OfficialPage(object sender, RoutedEventArgs e) => await Guard(() =>
    {
        using var browser = Process.Start(new ProcessStartInfo(OfficialDownload) { UseShellExecute = true });
        return Task.CompletedTask;
    });
}
