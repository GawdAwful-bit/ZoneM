using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class AdminOverlay
{
    [STAThread]
    private static void Main()
    {
        string root = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory);
        string instance;
        using (var hash = System.Security.Cryptography.SHA256.Create())
            instance = Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(root.ToUpperInvariant())));
        bool created;
        using (var mutex = new Mutex(true, @"Local\ZoneMAdminOverlay-" + instance, out created))
        {
            if (!created) return;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var context = new ApplicationContext())
            using (var form = new OwnerForm(root))
            {
                form.Disposed += (sender, args) => context.ExitThread();
                Application.Run(context);
            }
        }
    }
}

internal sealed class KeyRelease
{
    private IntPtr window;
    private bool armed, pressed;

    internal bool Sample(IntPtr focus, bool down)
    {
        if (focus != window || focus == IntPtr.Zero)
        {
            window = focus;
            armed = focus != IntPtr.Zero && !down;
            pressed = false;
            return false;
        }
        if (down)
        {
            if (armed) pressed = true;
            return false;
        }
        bool released = armed && pressed;
        armed = true;
        pressed = false;
        return released;
    }
}

internal sealed class AdminReply
{
    internal string State, Message, StartedAt, Population;
}

internal sealed class OnlinePlayer
{
    internal string Id, Name, Result;
    internal bool God, Noclip, Supported;
    public override string ToString() { return Name.Length == 0 || Name == Id ? Id : Name + "  (" + Id + ")"; }
}

internal sealed class PlaytestItem
{
    internal string Section, Name;
    public override string ToString() { return Name + "  (" + Section + ")"; }
}

internal sealed class OnlineRoster
{
    internal long UpdatedAt;
    internal OnlinePlayer[] Players;

    internal bool Fresh(DateTimeOffset now)
    {
        long time = now.ToUnixTimeMilliseconds();
        return UpdatedAt >= time - 3000 && UpdatedAt <= time + 1000;
    }

    internal OnlinePlayer Find(string id, DateTimeOffset now)
    {
        return Fresh(now) ? Players.FirstOrDefault(player => player.Id == id) : null;
    }
}

internal sealed class OverlayConfig
{
    internal int Hotkey = 8;
    internal string GameFolder;

    internal static OverlayConfig Parse(string text)
    {
        var config = new OverlayConfig();
        bool hotkeySeen = false, gameFolderSeen = false;
        foreach (string line in text.Split('\n'))
        {
            string value = line.Trim();
            if (value.Length == 0 || value.StartsWith("#", StringComparison.Ordinal)) continue;
            int split = value.IndexOf('=');
            string key = split < 0 ? value : value.Substring(0, split).Trim();
            if (split >= 0 && key.Equals("hotkey", StringComparison.OrdinalIgnoreCase) && !hotkeySeen)
            {
                config.Hotkey = OwnerCli.Hotkey(value);
                hotkeySeen = true;
            }
            else if (split >= 0 && key.Equals("gameFolder", StringComparison.OrdinalIgnoreCase) && !gameFolderSeen)
            {
                string path = value.Substring(split + 1).Trim();
                if (path.Length != 0)
                {
                    if (!Regex.IsMatch(path, "\\A[A-Za-z]:[/\\\\][^:*?\"<>|]+\\z") ||
                        path.IndexOfAny(Path.GetInvalidPathChars()) >= 0 || path.Split('/', '\\').Contains(".."))
                        throw new FormatException("gameFolder must be an absolute Windows Game directory path.");
                    config.GameFolder = path;
                }
                gameFolderSeen = true;
            }
            else throw new FormatException("Invalid or duplicate overlay configuration setting.");
        }
        return config;
    }
}

internal sealed class NativeUiActivity
{
    private long seen;

    internal void Observe(string line, long now)
    {
        if (line == "active") Interlocked.Exchange(ref seen, now);
        else if (line == "idle") Reset();
    }

    internal void Reset() { Interlocked.Exchange(ref seen, 0); }

    internal bool SuppressHotkey(bool desktopVisible, long now)
    {
        long last = Interlocked.Read(ref seen);
        return !desktopVisible && last != 0 && now >= last && now - last < Stopwatch.Frequency * 2;
    }
}

internal sealed class NativeUiChild : IDisposable
{
    private readonly Process process;
    private readonly NativeUiActivity activity = new NativeUiActivity();

    private NativeUiChild(Process child)
    {
        // Keep the started process object and its handle. Exit never searches by name or PID.
        process = child;
        process.EnableRaisingEvents = true;
        process.Exited += (sender, args) => activity.Reset();
        Pump(process.StandardOutput, true);
        Pump(process.StandardError, false);
    }

    internal static NativeUiChild Start(string root)
    {
        var info = OwnerCli.LocalNode(root, "owner-ui.mjs");
        info.RedirectStandardInput = true;
        if (!OwnerCli.PlainFile(info.FileName) || !OwnerCli.PlainFile(Path.Combine(root, "owner-ui.mjs")))
            throw new IOException("Native UI helper is missing.");
        Process child = Process.Start(info);
        if (child == null) throw new IOException("Native UI helper did not start.");
        try { return new NativeUiChild(child); }
        catch { Stop(child); child.Dispose(); throw; }
    }

    internal bool SuppressHotkey(bool desktopVisible)
    {
        return activity.SuppressHotkey(desktopVisible, Stopwatch.GetTimestamp()) && !process.HasExited;
    }

    private async void Pump(StreamReader reader, bool heartbeat)
    {
        // Bound the current line and ignore all helper output except its two protocol words.
        var block = new char[128];
        var line = new StringBuilder(7);
        bool overflow = false;
        try
        {
            int count;
            while ((count = await reader.ReadAsync(block, 0, block.Length).ConfigureAwait(false)) != 0)
            {
                if (!heartbeat) continue;
                for (int i = 0; i < count; i++)
                {
                    char character = block[i];
                    if (character == '\n')
                    {
                        if (!overflow) activity.Observe(line.ToString().TrimEnd('\r'), Stopwatch.GetTimestamp());
                        line.Clear();
                        overflow = false;
                    }
                    else if (line.Length < 7) line.Append(character);
                    else overflow = true;
                }
            }
        }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
        finally { if (heartbeat) activity.Reset(); }
    }

    private static void Stop(Process child)
    {
        try
        {
            if (child.HasExited) return;
            // EOF on this private pipe is the helper's normal shutdown signal.
            try { child.StandardInput.Close(); } catch (IOException) { }
            if (!child.WaitForExit(750) && !child.HasExited)
            {
                child.Kill();
                child.WaitForExit(1000);
            }
        }
        catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
    }

    public void Dispose()
    {
        activity.Reset();
        Stop(process);
        process.Dispose();
    }
}

internal static class OwnerCli
{
    private const int OutputLimit = 8192;
    private const int DataLimit = 1024 * 1024;
    private static readonly Regex IdPattern = new Regex(@"\A[A-Za-z0-9_-]{1,40}\z", RegexOptions.CultureInvariant);
    private static readonly Regex SectionPattern = new Regex(@"\A(?:[a-z0-9_]{1,64}|ammo_[0-9]{0,2}\.[0-9]{1,3}[a-z0-9_]{1,48})\z", RegexOptions.CultureInvariant);
    private static readonly Regex HotkeyPattern = new Regex(@"\Ahotkey\s*=\s*F([1-9]|1[0-9]|2[0-4])\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    internal static bool ValidId(string id) { return id != null && IdPattern.IsMatch(id); }
    internal static bool ValidSection(string section) { return section != null && SectionPattern.IsMatch(section); }

    internal static int Hotkey(string text)
    {
        int number = 0;
        foreach (string line in text.Split('\n'))
        {
            string value = line.Trim();
            if (value.Length == 0 || value.StartsWith("#", StringComparison.Ordinal)) continue;
            Match match = HotkeyPattern.Match(value);
            if (!match.Success || number != 0) throw new FormatException("Expected one hotkey=F1 through hotkey=F24 setting.");
            number = int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture);
        }
        return number == 0 ? 8 : number;
    }

    internal static bool PlaytestAction(string action) { return action == "god" || action == "noclip" || action == "give"; }

    internal static ProcessStartInfo Command(string root, string action, string id, string value = null, int? count = null)
    {
        bool valid;
        switch (action)
        {
            case "status": case "stop": case "restart": valid = id == null && value == null && count == null; break;
            case "ban": case "unban": valid = ValidId(id) && value == null && count == null; break;
            case "god": case "noclip": valid = ValidId(id) && (value == "on" || value == "off") && count == null; break;
            case "give": valid = ValidId(id) && ValidSection(value) && count >= 1 && count <= 10; break;
            default: valid = false; break;
        }
        if (!valid) throw new ArgumentException("Invalid admin command arguments.");
        string arguments = "admin.mjs " + action + (id == null ? "" : " " + id) + (value == null ? "" : " " + value) +
            (count.HasValue ? " " + count.Value.ToString(CultureInfo.InvariantCulture) : "");
        return LocalNode(root, arguments);
    }

    internal static ProcessStartInfo LocalNode(string root, string arguments)
    {
        var options = new ProcessStartInfo(Path.Combine(root, "node.exe"), arguments);
        options.WorkingDirectory = root;
        options.UseShellExecute = false;
        options.CreateNoWindow = true;
        options.RedirectStandardOutput = true;
        options.RedirectStandardError = true;
        var remove = new List<string>();
        foreach (string key in options.EnvironmentVariables.Keys)
            if (key.StartsWith("NODE_", StringComparison.OrdinalIgnoreCase)) remove.Add(key);
        foreach (string key in remove) options.EnvironmentVariables.Remove(key);
        return options;
    }

    internal static string ReadSmall(string path, int limit)
    {
        if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
            throw new IOException("Expected a regular local file.");
        using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        using (var file = new StreamReader(stream, Encoding.UTF8, true))
        {
            var buffer = new char[limit + 1];
            int length = file.ReadBlock(buffer, 0, buffer.Length);
            if (length > limit) throw new IOException("File is too large.");
            return new string(buffer, 0, length);
        }
    }

    internal static Task<AdminReply> Run(string root, string action, string id, string value = null, int? count = null)
    {
        return Task.Run(() =>
        {
            ProcessStartInfo options = Command(root, action, id, value, count);
            if (!PlainFile(options.FileName) || !PlainFile(Path.Combine(root, "admin.mjs")))
                return new AdminReply { Message = "The bundled node.exe or admin.mjs is missing or inaccessible." };
            using (var process = new Process { StartInfo = options })
            {
                if (!process.Start()) return new AdminReply { Message = "Could not start the bundled admin command." };
                Task<string> stdout = Drain(process.StandardOutput);
                Task<string> stderr = Drain(process.StandardError);
                if (!process.WaitForExit(35000))
                {
                    try { process.Kill(); } catch (InvalidOperationException) { }
                    return new AdminReply { Message = "The command timed out. Check the server audit before retrying." };
                }
                if (!Task.WaitAll(new Task[] { stdout, stderr }, 2000))
                    return new AdminReply { Message = "The command output did not close. Check the server audit before retrying." };
                var reply = Parse(action, process.ExitCode, stdout.Result, stderr.Result);
                if (reply.State == "ready")
                {
                    try { reply.Population = Population(ReadSmall(Path.Combine(root, "health.json"), OutputLimit), reply.StartedAt, DateTimeOffset.UtcNow); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                }
                return reply;
            }
        });
    }

    internal static bool PlainFile(string path)
    {
        return File.Exists(path) && (File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == 0;
    }

    private static async Task<string> Drain(StreamReader reader)
    {
        var chars = new char[1024];
        var output = new StringBuilder();
        bool tooLarge = false;
        int count;
        while ((count = await reader.ReadAsync(chars, 0, chars.Length).ConfigureAwait(false)) != 0)
        {
            if (tooLarge || output.Length + count > OutputLimit) tooLarge = true;
            else output.Append(chars, 0, count);
        }
        return tooLarge ? null : output.ToString();
    }

    private static Dictionary<string, object> Json(string text, int limit = OutputLimit)
    {
        if (String.IsNullOrEmpty(text) || text.Length > limit) return null;
        try { return new JavaScriptSerializer { MaxJsonLength = limit, RecursionLimit = 8 }.DeserializeObject(text) as Dictionary<string, object>; }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    private static object Field(Dictionary<string, object> data, string key)
    {
        object value;
        return data != null && data.TryGetValue(key, out value) ? value : null;
    }

    private static string Display(string text, int limit)
    {
        var clean = new StringBuilder();
        foreach (char character in text)
        {
            if (clean.Length == limit) break;
            if (Char.IsWhiteSpace(character)) clean.Append(' ');
            else if (!Char.IsControl(character) && Char.GetUnicodeCategory(character) != UnicodeCategory.Format)
                clean.Append(character);
        }
        if (clean.Length > 0 && Char.IsHighSurrogate(clean[clean.Length - 1])) clean.Length--;
        return clean.ToString().Trim();
    }

    internal static OnlineRoster ParseRoster(string text, DateTimeOffset now)
    {
        var data = Json(text, DataLimit);
        object timestamp = Field(data, "updatedAt");
        var rows = Field(data, "players") as object[];
        if ((!(timestamp is long) && !(timestamp is int)) || rows == null || rows.Length > 10000) return null;
        var roster = new OnlineRoster { UpdatedAt = Convert.ToInt64(timestamp, CultureInfo.InvariantCulture) };
        if (!roster.Fresh(now)) return null;
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var players = new List<OnlinePlayer>();
        foreach (object row in rows)
        {
            var player = row as Dictionary<string, object>;
            string id = Field(player, "id") as string, name = Field(player, "name") as string, result = Field(player, "result") as string;
            object god = Field(player, "god"), noclip = Field(player, "noclip"), supported = Field(player, "supported");
            if (!ValidId(id) || !ids.Add(id) || name == null || result == null ||
                !(god is bool) || !(noclip is bool) || !(supported is bool)) return null;
            players.Add(new OnlinePlayer { Id = id, Name = Display(name, 64), Result = Display(result, 160),
                God = (bool)god, Noclip = (bool)noclip, Supported = (bool)supported });
        }
        roster.Players = players.OrderBy(player => player.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(player => player.Id, StringComparer.Ordinal).ToArray();
        return roster;
    }

    internal static OnlineRoster ReadRoster(string root)
    {
        try
        {
            string channel = Path.Combine(root, ".admin");
            if ((File.GetAttributes(channel) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory) return null;
            return ParseRoster(ReadSmall(Path.Combine(channel, "players.json"), DataLimit), DateTimeOffset.UtcNow);
        }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
    }

    internal static PlaytestItem[] ParseItems(string text)
    {
        var data = Json(text, DataLimit);
        if (data == null) return new PlaytestItem[0];
        var items = new List<PlaytestItem>();
        foreach (var pair in data)
        {
            string name = pair.Value as string;
            if (!ValidSection(pair.Key) || name == null) continue;
            name = Display(name, 100);
            if (name.Length != 0) items.Add(new PlaytestItem { Section = pair.Key, Name = name });
        }
        return items.OrderBy(item => item.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(item => item.Section, StringComparer.Ordinal).ToArray();
    }

    internal static PlaytestItem[] ReadItems(string root)
    {
        try { return ParseItems(ReadSmall(Path.Combine(root, "admin-items.json"), DataLimit)); }
        catch (IOException) { return new PlaytestItem[0]; }
        catch (UnauthorizedAccessException) { return new PlaytestItem[0]; }
    }

    internal static IEnumerable<PlaytestItem> FilterItems(IEnumerable<PlaytestItem> items, string query)
    {
        string needle = query.Trim();
        return items.Where(item => item.Section.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0 ||
            item.Name.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0);
    }

    internal static IEnumerable<OnlinePlayer> FilterPlayers(IEnumerable<OnlinePlayer> players, string query)
    {
        string needle = query.Trim();
        return players.Where(player => player.Id.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0 ||
            player.Name.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0);
    }

    private static bool Date(string text, out DateTimeOffset date)
    {
        return DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out date);
    }

    internal static string Population(string text, string startedAt, DateTimeOffset now)
    {
        var data = Json(text);
        DateTimeOffset updated, started;
        object online = Field(data, "online"), maximum = Field(data, "maxPlayers");
        if ((Field(data, "format") as string) != "ZoneM server health" || !Object.Equals(Field(data, "version"), 1) ||
            (Field(data, "status") as string) != "running" || !(online is int) || !(maximum is int) ||
            !Date(Field(data, "updatedAt") as string, out updated) || !Date(startedAt, out started) ||
            updated < started || updated > now.AddSeconds(3) || updated < now.AddSeconds(-20)) return null;
        int count = (int)online, limit = (int)maximum;
        return count >= 0 && limit > 0 && limit <= 10000 && count <= limit ? count + " / " + limit : null;
    }

    internal static AdminReply Parse(string action, int exitCode, string stdout, string stderr)
    {
        var data = Json(stdout);
        if (action == "status" && exitCode == 0)
        {
            string state = Field(data, "state") as string;
            string started = Field(data, "startedAt") as string;
            DateTimeOffset date;
            if ((state == "ready" || state == "stopping" || state == "restarting" ||
                state == "stopped" || state == "offline") && Date(started, out date))
                return new AdminReply { State = state, StartedAt = date.ToString("o", CultureInfo.InvariantCulture) };
        }
        string outcome = Field(data, "outcome") as string;
        string code = Field(data, "code") as string;
        bool moderation = action == "ban" || action == "unban";
        bool lifecycle = action == "stop" || action == "restart";
        if (exitCode == 0 && moderation && outcome == "completed")
        {
            if (code == "changed") return new AdminReply { Message = action == "ban" ? "Player ban saved." : "Player ban removed." };
            if (code == "unchanged") return new AdminReply { Message = action == "ban" ? "Player was already banned." : "Player was already unbanned." };
        }
        if (exitCode == 0 && lifecycle && code == action && (outcome == "accepted" || outcome == "completed"))
            return new AdminReply { State = action == "stop" ? "stopping" : "restarting",
                Message = action == "stop" ? "Stop accepted. Waiting for the server to stop." : "Restart accepted. Waiting for the replacement server." };
        if (PlaytestAction(action) && exitCode == 0 && outcome == "completed" && code == "queued")
            return new AdminReply { Message = "Request queued. Check the player's result and state for confirmation." };
        if (PlaytestAction(action) && outcome == "failed")
            return new AdminReply { Message = "The server rejected this playtest request. Check the player result or server audit." };
        if (exitCode != 0 && outcome == "failed" && action != "status")
        {
            if (code == "bans-disabled") return new AdminReply { Message = "The server has no configured ban file." };
            if (code == "invalid-ban-file" || code == "ban-file-unavailable" || code == "protected-path" || code == "ban-file-full")
                return new AdminReply { Message = "The server could not update its ban file. Check its configuration and contents." };
            if (code == "audit-unavailable") return new AdminReply { Message = "The server could not write its admin audit." };
            if (code == "lifecycle-disabled" || code == "lifecycle-failed")
                return new AdminReply { Message = "The server could not complete this action. Check the server console and audit." };
        }
        switch ((stderr ?? "").Trim())
        {
            case "The server needs an owner-only .admin directory.":
            case "No admin endpoint has been published.":
                return new AdminReply { Message = "Start the server with localAdmin=true and run this overlay as its owner." };
            case "The admin endpoint is not ready.":
                return new AdminReply { Message = "The server admin endpoint is not ready. Refresh its status." };
            case "An admin request is already pending. Retry shortly.":
                return new AdminReply { Message = "Another admin request is pending. Refresh before retrying." };
            case "No admin response was received. Check the audit log before retrying.":
                return new AdminReply { Message = "No server receipt arrived. Check the server audit before retrying." };
            default:
                return new AdminReply { Message = "The admin command could not be confirmed. Check the server console and audit." };
        }
    }
}

internal sealed class OwnerForm : Form
{
    private static readonly Color Background = Color.FromArgb(23, 24, 21);
    private static readonly Color PanelColor = Color.FromArgb(35, 37, 31);
    private static readonly Color Cream = Color.FromArgb(243, 231, 205);
    private static readonly Color Muted = Color.FromArgb(184, 177, 156);
    private static readonly Color Amber = Color.FromArgb(226, 177, 93);
    private static readonly Color Line = Color.FromArgb(77, 74, 59);
    private readonly string root;
    private readonly int hotkey;
    private readonly string configNotice;
    private readonly Label state, summary, feedback, playerResult, onlineLabel, itemLabel;
    private readonly TextBox player, playerSearch, itemSearch;
    private readonly ComboBox onlinePlayers, itemPicker;
    private readonly NumericUpDown quantity;
    private readonly Button refresh, ban, unban, stop, restart, god, noclip, give;
    private readonly NotifyIcon tray;
    private readonly ToolStripMenuItem exit;
    private readonly System.Windows.Forms.Timer keys, autoRefresh, rosterRefresh;
    private readonly NativeUiChild nativeUi;
    private readonly KeyRelease release = new KeyRelease();
    private IntPtr priorGame, lastForeground;
    private uint foregroundPid;
    private bool isForegroundGame, busy, confirming, permitClose, resourcesDisposed;
    private string serverState, startedAt, pending, pendingSince;
    private DateTime pendingDeadline;
    private OnlineRoster roster;
    private PlaytestItem[] items = new PlaytestItem[0];
    private bool readingRoster, readingItems, updatingPickers;

    internal OwnerForm(string directory)
    {
        root = directory;
        var settings = new OverlayConfig();
        string configPath = Path.Combine(root, "AdminOverlay.cfg");
        if (File.Exists(configPath))
        {
            try { settings = OverlayConfig.Parse(OwnerCli.ReadSmall(configPath, 4096)); }
            catch (Exception error)
            {
                if (!(error is IOException || error is UnauthorizedAccessException || error is FormatException)) throw;
                configNotice = "Invalid AdminOverlay.cfg. Using F8.";
            }
        }
        hotkey = settings.Hotkey;

        Text = "ZoneM Server Administration";
        Icon = SystemIcons.Application;
        Font = new Font("Segoe UI", 10F);
        BackColor = Background;
        ForeColor = Cream;
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(700, 614);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        ShowInTaskbar = false;

        var grid = Grid(2, 6);
        grid.Padding = new Padding(24, 18, 24, 14);
        grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
        grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
        foreach (int height in new[] { 65, 73, 82, 255, 64 }) grid.RowStyles.Add(new RowStyle(SizeType.Absolute, height));
        grid.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        Controls.Add(grid);

        var header = Grid(1, 2);
        header.RowStyles.Add(new RowStyle(SizeType.Absolute, 41));
        header.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        header.Controls.Add(LabelText("Server administration", 22, Cream, true));
        header.Controls.Add(LabelText("ZoneM   /   Local owner console", 10, Amber, false));
        Wide(grid, header, 0);

        var serverCard = Card(2, 2);
        serverCard.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        serverCard.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 109));
        state = LabelText("Checking server", 15, Amber, true);
        summary = LabelText("", 9, Muted, false);
        refresh = Action("Refresh", false);
        serverCard.Controls.Add(state, 0, 0);
        serverCard.Controls.Add(summary, 0, 1);
        serverCard.Controls.Add(refresh, 1, 0);
        serverCard.SetRowSpan(refresh, 2);
        Wide(grid, serverCard, 1);

        var moderation = Card(3, 2);
        moderation.RowStyles.Add(new RowStyle(SizeType.Absolute, 31));
        moderation.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        moderation.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        moderation.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 103));
        moderation.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 103));
        var playerLabel = LabelText("Moderation   /   Player ID", 11, Cream, true);
        moderation.Controls.Add(playerLabel, 0, 0);
        player = new TextBox { MaxLength = 41, Anchor = AnchorStyles.Left | AnchorStyles.Right, BorderStyle = BorderStyle.FixedSingle,
            BackColor = Background, ForeColor = Cream, AccessibleName = "Player ID", Margin = new Padding(0, 0, 12, 0) };
        ban = Action("Ban", true);
        unban = Action("Unban", false);
        moderation.Controls.Add(player, 0, 1);
        moderation.Controls.Add(ban, 1, 1);
        moderation.Controls.Add(unban, 2, 1);
        Wide(grid, moderation, 2);

        var playtest = Card(4, 7);
        foreach (int height in new[] { 24, 29, 35, 33, 24, 29 }) playtest.RowStyles.Add(new RowStyle(SizeType.Absolute, height));
        playtest.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        playtest.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        playtest.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 58));
        playtest.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 123));
        playtest.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 112));
        onlineLabel = LabelText("Find an online player by name or ID", 10, Cream, true);
        playtest.Controls.Add(onlineLabel, 0, 0);
        playtest.SetColumnSpan(onlineLabel, 4);
        playerSearch = SearchBox("Search online player names and IDs");
        playtest.Controls.Add(playerSearch, 0, 1);
        playtest.SetColumnSpan(playerSearch, 4);
        onlinePlayers = Picker("Online player");
        playtest.Controls.Add(onlinePlayers, 0, 2);
        playtest.SetColumnSpan(onlinePlayers, 2);
        god = Action("God mode", false);
        noclip = Action("Noclip", false);
        playtest.Controls.Add(god, 2, 2);
        playtest.Controls.Add(noclip, 3, 2);
        playerResult = LabelText("Waiting for the online roster.", 9, Muted, false);
        playtest.Controls.Add(playerResult, 0, 3);
        playtest.SetColumnSpan(playerResult, 4);

        itemLabel = LabelText("Find an item by name or section", 10, Cream, true);
        playtest.Controls.Add(itemLabel, 0, 4);
        playtest.SetColumnSpan(itemLabel, 4);
        itemSearch = SearchBox("Search item names and sections");
        playtest.Controls.Add(itemSearch, 0, 5);
        playtest.SetColumnSpan(itemSearch, 4);
        itemPicker = Picker("Item name and section");
        playtest.Controls.Add(itemPicker, 0, 6);
        playtest.SetColumnSpan(itemPicker, 2);
        quantity = new NumericUpDown { Minimum = 1, Maximum = 10, Value = 1, Width = 64,
            Anchor = AnchorStyles.Left, AccessibleName = "Quantity, 1 to 10", BackColor = Background, ForeColor = Cream };
        var amount = Grid(2, 1);
        amount.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 42));
        amount.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        amount.Controls.Add(LabelText("Qty", 10, Cream, false), 0, 0);
        amount.Controls.Add(quantity, 1, 0);
        playtest.Controls.Add(amount, 2, 6);
        give = Action("Give item", true);
        playtest.Controls.Add(give, 3, 6);
        Wide(grid, playtest, 3);

        var lifecycle = Card(3, 1);
        lifecycle.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        lifecycle.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 103));
        lifecycle.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 103));
        lifecycle.Controls.Add(LabelText("Server controls", 11, Cream, true), 0, 0);
        restart = Action("Restart", false);
        stop = Action("Stop", true);
        lifecycle.Controls.Add(restart, 1, 0);
        lifecycle.Controls.Add(stop, 2, 0);
        Wide(grid, lifecycle, 4);

        feedback = LabelText("F" + hotkey + " opens in game. Esc returns to the game or tray.", 9, Muted, false);
        Wide(grid, feedback, 5);
        if (configNotice != null) SetFeedback(configNotice);

        refresh.Click += async (sender, args) => await Task.WhenAll(RefreshServer(true), RefreshRoster(), RefreshItems());
        ban.Click += async (sender, args) => await Execute("ban", player.Text);
        unban.Click += async (sender, args) => await Execute("unban", player.Text);
        stop.Click += async (sender, args) => await Execute("stop", null);
        restart.Click += async (sender, args) => await Execute("restart", null);
        god.Click += async (sender, args) => await ExecutePlaytest("god");
        noclip.Click += async (sender, args) => await ExecutePlaytest("noclip");
        give.Click += async (sender, args) => await ExecutePlaytest("give");
        player.TextChanged += (sender, args) => UpdateButtons();
        onlinePlayers.SelectedIndexChanged += (sender, args) => { if (!updatingPickers) UpdateButtons(); };
        onlinePlayers.SelectionChangeCommitted += (sender, args) =>
        {
            var selected = SelectedOnline();
            if (selected != null) player.Text = selected.Id;
        };
        onlinePlayers.DropDownClosed += (sender, args) => BeginInvoke(new Action(UpdateRosterPicker));
        playerSearch.TextChanged += (sender, args) => UpdateRosterPicker();
        itemSearch.TextChanged += (sender, args) => UpdateItemPicker();
        itemPicker.SelectedIndexChanged += (sender, args) => { if (!updatingPickers) UpdateButtons(); };
        itemPicker.DropDownClosed += (sender, args) => BeginInvoke(new Action(UpdateItemPicker));
        Deactivate += (sender, args) => { if (!confirming) TopMost = false; };
        Resize += (sender, args) => { if (WindowState == FormWindowState.Minimized) HidePanel(false); };

        var menu = new ContextMenuStrip();
        menu.Items.Add("Open server administration", null, (sender, args) => OpenPanel(IntPtr.Zero));
        exit = new ToolStripMenuItem("Exit overlay", null, (sender, args) => { if (!busy) { permitClose = true; Close(); } });
        menu.Items.Add(exit);
        tray = new NotifyIcon { Icon = Icon, Text = "ZoneM Server Administration", ContextMenuStrip = menu, Visible = true };
        tray.DoubleClick += (sender, args) => OpenPanel(IntPtr.Zero);
        FormClosing += (sender, args) =>
        {
            if (!permitClose && args.CloseReason == CloseReason.UserClosing) { args.Cancel = true; HidePanel(true); }
        };

        keys = new System.Windows.Forms.Timer { Interval = 30 };
        keys.Tick += (sender, args) => CheckHotkey();
        keys.Start();
        autoRefresh = new System.Windows.Forms.Timer { Interval = 4000 };
        autoRefresh.Tick += async (sender, args) => { if (Visible || pending != null) await RefreshServer(false); };
        autoRefresh.Start();
        rosterRefresh = new System.Windows.Forms.Timer { Interval = 1000 };
        rosterRefresh.Tick += async (sender, args) => { if (Visible) await RefreshRoster(); };
        rosterRefresh.Start();
        if (settings.GameFolder != null)
        {
            try { nativeUi = NativeUiChild.Start(root); }
            catch (Exception error)
            {
                if (!(error is IOException || error is InvalidOperationException || error is UnauthorizedAccessException ||
                    error is System.ComponentModel.Win32Exception)) throw;
                SetFeedback("Native UI helper unavailable. The desktop hotkey remains enabled.");
            }
        }
        UpdateButtons();
    }

    private static TableLayoutPanel Grid(int columns, int rows)
    {
        return new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = columns, RowCount = rows, Margin = Padding.Empty };
    }

    private static TableLayoutPanel Card(int columns, int rows)
    {
        var card = Grid(columns, rows);
        card.BackColor = PanelColor;
        card.Padding = new Padding(14, 9, 12, 9);
        card.Margin = new Padding(0, 0, 0, 9);
        return card;
    }

    private static void Wide(TableLayoutPanel grid, Control control, int row)
    {
        grid.Controls.Add(control, 0, row);
        grid.SetColumnSpan(control, 2);
    }

    private static Label LabelText(string text, int size, Color color, bool bold)
    {
        return new Label { Text = text, Font = new Font("Segoe UI", size, bold ? FontStyle.Bold : FontStyle.Regular),
            ForeColor = color, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft, Margin = Padding.Empty, UseMnemonic = false };
    }

    private static ComboBox Picker(string name)
    {
        var picker = new ComboBox { DrawMode = DrawMode.OwnerDrawFixed, DropDownStyle = ComboBoxStyle.DropDownList, FlatStyle = FlatStyle.Flat,
            Anchor = AnchorStyles.Left | AnchorStyles.Right, BackColor = Background, ForeColor = Cream,
            MaxDropDownItems = 12, ItemHeight = 21, AccessibleName = name, Margin = new Padding(0, 0, 8, 0) };
        picker.DrawItem += (sender, args) =>
        {
            bool highlight = (args.State & DrawItemState.Selected) != 0;
            bool valid = args.Index >= 0 && args.Index < picker.Items.Count;
            using (var brush = new SolidBrush(highlight ? Color.FromArgb(72, 58, 39) : Background))
                args.Graphics.FillRectangle(brush, args.Bounds);
            string title = valid ? picker.Items[args.Index].ToString() :
                (picker.Items.Count == 0 ? (name == "Online player" ? "No matching players" : "No matching items") :
                (name == "Online player" ? "Choose player" : "Choose an item"));
            var area = args.Bounds;
            area.Inflate(-5, 0);
            TextRenderer.DrawText(args.Graphics, title, args.Font, area, valid ? Cream : Muted,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        };
        return picker;
    }

    private static TextBox SearchBox(string name)
    {
        return new TextBox { MaxLength = 100, Anchor = AnchorStyles.Left | AnchorStyles.Right, BorderStyle = BorderStyle.FixedSingle,
            BackColor = Background, ForeColor = Cream, AccessibleName = name, Margin = new Padding(0, 0, 8, 0) };
    }

    private static Button Action(string title, bool emphasis)
    {
        var button = new Button { Text = title, Height = 35, Anchor = AnchorStyles.Left | AnchorStyles.Right,
            Margin = new Padding(4, 0, 0, 0), FlatStyle = FlatStyle.Flat, UseVisualStyleBackColor = false,
            BackColor = emphasis ? Color.FromArgb(63, 46, 31) : Background, ForeColor = emphasis ? Amber : Cream };
        button.FlatAppearance.BorderColor = emphasis ? Amber : Line;
        button.FlatAppearance.MouseOverBackColor = Color.FromArgb(77, 64, 46);
        button.Paint += (sender, args) =>
        {
            if (button.Enabled) return;
            Rectangle bounds = button.ClientRectangle;
            bounds.Inflate(-1, -1);
            using (var brush = new SolidBrush(PanelColor)) args.Graphics.FillRectangle(brush, bounds);
            TextRenderer.DrawText(args.Graphics, button.Text, button.Font, bounds, Muted,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        };
        return button;
    }

    private bool GameWindow(IntPtr window)
    {
        uint pid;
        if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out pid) == 0 || pid > Int32.MaxValue) return false;
        try { using (Process process = Process.GetProcessById((int)pid)) return String.Equals(process.ProcessName, "AnomalyDX11", StringComparison.OrdinalIgnoreCase); }
        catch (ArgumentException) { return false; }
        catch (InvalidOperationException) { return false; }
        catch (System.ComponentModel.Win32Exception) { return false; }
    }

    private void CheckHotkey()
    {
        IntPtr focus = GetForegroundWindow();
        uint pid = 0;
        if (focus != IntPtr.Zero) GetWindowThreadProcessId(focus, out pid);
        if (focus != lastForeground || pid != foregroundPid)
        {
            lastForeground = focus;
            foregroundPid = pid;
            isForegroundGame = GameWindow(focus);
            release.Sample(IntPtr.Zero, false);
        }
        if (confirming || (!isForegroundGame && !(Visible && focus == Handle)) ||
            (nativeUi != null && nativeUi.SuppressHotkey(Visible)))
        {
            release.Sample(IntPtr.Zero, false);
            return;
        }
        bool down = (GetAsyncKeyState(0x6f + hotkey) & 0x8000) != 0;
        if (GetForegroundWindow() != focus) { release.Sample(IntPtr.Zero, false); return; }
        if (!release.Sample(focus, down)) return;
        if (Visible) HidePanel(true);
        else if (nativeUi == null || !nativeUi.SuppressHotkey(false)) OpenPanel(focus);
    }

    private async void OpenPanel(IntPtr game)
    {
        priorGame = game;
        StartPosition = FormStartPosition.Manual;
        Rectangle area = (game == IntPtr.Zero ? Screen.FromPoint(Cursor.Position) : Screen.FromHandle(game)).WorkingArea;
        Location = new Point(area.Left + Math.Max(0, (area.Width - Width) / 2), area.Top + Math.Max(0, (area.Height - Height) / 2));
        WindowState = FormWindowState.Normal;
        TopMost = game != IntPtr.Zero;
        Show();
        // A hidden startup flag can suppress the first native show on Windows.
        if (!IsWindowVisible(Handle)) ShowWindow(Handle, 5);
        Activate();
        await Task.WhenAll(RefreshServer(false), RefreshRoster(), RefreshItems());
    }

    private void HidePanel(bool returnFocus)
    {
        bool ownedFocus = IsHandleCreated && GetForegroundWindow() == Handle;
        TopMost = false;
        Hide();
        if (returnFocus && ownedFocus && GameWindow(priorGame)) SetForegroundWindow(priorGame);
        priorGame = IntPtr.Zero;
        release.Sample(IntPtr.Zero, false);
    }

    protected override bool ProcessCmdKey(ref Message message, Keys key)
    {
        if (key == Keys.Escape) { HidePanel(true); return true; }
        return base.ProcessCmdKey(ref message, key);
    }

    private void SetFeedback(string message) { feedback.Text = message; }

    private OnlinePlayer SelectedOnline()
    {
        var choice = onlinePlayers.SelectedItem as OnlinePlayer;
        return choice == null || roster == null ? null : roster.Find(choice.Id, DateTimeOffset.UtcNow);
    }

    private bool AvailableItem(PlaytestItem item)
    {
        return item != null && items.Any(current => current.Section == item.Section);
    }

    private async Task RefreshRoster()
    {
        if (readingRoster) return;
        readingRoster = true;
        try
        {
            var next = await Task.Run(() => OwnerCli.ReadRoster(root));
            if (!IsDisposed) ApplyRoster(next);
        }
        finally { readingRoster = false; }
    }

    private void ApplyRoster(OnlineRoster next)
    {
        if (next != null && roster != null && next.UpdatedAt < roster.UpdatedAt && roster.Fresh(DateTimeOffset.UtcNow)) return;
        roster = next;
        UpdateRosterPicker();
    }

    private void UpdateRosterPicker()
    {
        bool fresh = roster != null && roster.Fresh(DateTimeOffset.UtcNow);
        var next = fresh ? OwnerCli.FilterPlayers(roster.Players, playerSearch.Text).ToArray() : new OnlinePlayer[0];
        onlineLabel.Text = "Find an online player by name or ID" + (fresh ? "  ·  " + MatchCount(next.Length) : "");
        if (!onlinePlayers.DroppedDown && !onlinePlayers.Items.Cast<OnlinePlayer>().Select(row => row.ToString())
            .SequenceEqual(next.Select(row => row.ToString()), StringComparer.Ordinal))
        {
            var selected = onlinePlayers.SelectedItem as OnlinePlayer;
            ReplaceItems(onlinePlayers, next, selected == null ? -1 : Array.FindIndex(next, row => row.Id == selected.Id));
        }
        UpdateButtons();
    }

    private async Task RefreshItems()
    {
        if (readingItems) return;
        readingItems = true;
        try
        {
            var next = await Task.Run(() => OwnerCli.ReadItems(root));
            if (IsDisposed) return;
            items = next;
            UpdateItemPicker();
        }
        finally { readingItems = false; }
    }

    private void UpdateItemPicker()
    {
        if (itemPicker.DroppedDown) return;
        var selected = itemPicker.SelectedItem as PlaytestItem;
        var next = OwnerCli.FilterItems(items, itemSearch.Text).ToArray();
        itemLabel.Text = "Find an item by name or section  ·  " + (items.Length == 0 ? "Catalog unavailable" : MatchCount(next.Length));
        int index = selected == null ? -1 : Array.FindIndex(next, row => row.Section == selected.Section);
        ReplaceItems(itemPicker, next, index);
        UpdateButtons();
    }

    private static string MatchCount(int count)
    {
        return count == 0 ? "No matches" : count + (count == 1 ? " match" : " matches");
    }

    private void ReplaceItems(ComboBox picker, object[] entries, int selected)
    {
        updatingPickers = true;
        picker.BeginUpdate();
        try
        {
            picker.Items.Clear();
            picker.Items.AddRange(entries);
            picker.SelectedIndex = selected;
        }
        finally { picker.EndUpdate(); updatingPickers = false; }
    }

    private void UpdateButtons()
    {
        bool canChange = !busy && pending == null && serverState == "ready";
        refresh.Enabled = !busy;
        // Leave the ID field focused while automatic status checks run.
        ban.Enabled = unban.Enabled = canChange && OwnerCli.ValidId(player.Text);
        stop.Enabled = restart.Enabled = canChange;
        var selected = SelectedOnline();
        bool canPlaytest = canChange && selected != null && selected.Supported && selected.Result != "Waiting for game";
        god.Enabled = noclip.Enabled = canPlaytest;
        god.ForeColor = selected != null && selected.God ? Amber : Cream;
        noclip.ForeColor = selected != null && selected.Noclip ? Amber : Cream;
        give.Enabled = canPlaytest && AvailableItem(itemPicker.SelectedItem as PlaytestItem);
        god.Text = selected == null ? "God mode" : (selected.God ? "God mode: On" : "God mode: Off");
        noclip.Text = selected == null ? "Noclip" : (selected.Noclip ? "Noclip: On" : "Noclip: Off");
        if (roster == null || !roster.Fresh(DateTimeOffset.UtcNow)) playerResult.Text = "Online roster unavailable. Waiting for a fresh update.";
        else if (roster.Players.Length == 0) playerResult.Text = "No players online.";
        else if (selected == null) playerResult.Text = "Select an online player to use playtest controls.";
        else if (!selected.Supported) playerResult.Text = "Playtest controls unavailable for this player." +
            (selected.Result.Length == 0 ? "" : " " + selected.Result);
        else if (selected.Result.Length != 0) playerResult.Text = selected.Result;
        else playerResult.Text = items.Length == 0 ? "Item catalog unavailable." : "No player result yet.";
        exit.Enabled = !busy;
    }

    private void ShowState(string value, string population)
    {
        serverState = value;
        state.Text = value == null ? "Server unavailable" : Char.ToUpperInvariant(value[0]) + value.Substring(1);
        summary.Text = population != null ? population + " players online" : (value == "ready" ? "Local admin channel ready" : "");
    }

    private async Task RefreshServer(bool manual)
    {
        if (busy || confirming) return;
        busy = true;
        UpdateButtons();
        try
        {
            var reply = await OwnerCli.Run(root, "status", null);
            startedAt = reply.StartedAt;
            ShowState(reply.State, reply.Population);
            if (pending == "stop" && reply.State == "stopped") { pending = null; SetFeedback("Server stopped."); }
            else if (pending == "restart" && reply.State == "ready" && startedAt != pendingSince)
            { pending = null; SetFeedback("Replacement server is ready."); }
            else if (pending != null && DateTime.UtcNow >= pendingDeadline)
            { pending = null; SetFeedback("Server change was accepted. Check the audit for its final outcome."); }
            else if (pending == null && reply.Message != null) SetFeedback(reply.Message);
            else if (pending == null && manual) SetFeedback("Server status refreshed.");
        }
        catch
        {
            ShowState(null, null);
            if (pending != null && DateTime.UtcNow >= pendingDeadline)
            {
                pending = null;
                SetFeedback("Server change was accepted. Check the audit for its final outcome.");
            }
            else if (pending == null) SetFeedback("Could not check server status. Check the bundled files and folder access.");
        }
        finally { busy = false; UpdateButtons(); }
    }

    private async Task Execute(string action, string id)
    {
        if (busy || pending != null || serverState != "ready" || (id != null && !OwnerCli.ValidId(id))) return;
        string detail;
        switch (action)
        {
            case "ban": detail = "Ban " + id + "? This removes their access and disconnects an active session."; break;
            case "unban": detail = "Unban " + id + "? This restores their access if their credentials are valid."; break;
            case "stop": detail = "Stop the local server? All connected players will disconnect."; break;
            default: detail = "Restart the local server? Players will disconnect until the replacement is ready."; break;
        }
        confirming = true;
        DialogResult answer;
        try { answer = MessageBox.Show(this, detail, "Confirm server action", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2); }
        finally { confirming = false; }
        if (answer != DialogResult.Yes) return;
        busy = true;
        UpdateButtons();
        SetFeedback("Waiting for the server to respond…");
        try
        {
            var reply = await OwnerCli.Run(root, action, id);
            SetFeedback(reply.Message);
            if (reply.State != null)
            {
                pending = action;
                pendingSince = startedAt;
                pendingDeadline = DateTime.UtcNow.AddMinutes(2);
                ShowState(reply.State, null);
            }
        }
        catch { SetFeedback("The command could not be confirmed. Check the server audit before retrying."); }
        finally { busy = false; UpdateButtons(); }
    }

    private async Task ExecutePlaytest(string action)
    {
        if (busy || pending != null || serverState != "ready") return;
        var selected = SelectedOnline();
        var item = itemPicker.SelectedItem as PlaytestItem;
        if (selected == null || !selected.Supported || (action == "give" && !AvailableItem(item))) return;
        bool turnOn = action == "god" ? !selected.God : !selected.Noclip;
        int? count = action == "give" ? (int?)quantity.Value : null;
        busy = true;
        UpdateButtons();
        try
        {
            var fresh = await Task.Run(() => OwnerCli.ReadRoster(root));
            ApplyRoster(fresh);
            var target = fresh == null || roster == null ? null : roster.Find(selected.Id, DateTimeOffset.UtcNow);
            if (target == null || !target.Supported)
            { SetFeedback("The selected player is offline or no longer supports playtest controls."); return; }
            if ((action == "god" && target.God == turnOn) || (action == "noclip" && target.Noclip == turnOn))
            { SetFeedback("The requested setting is already reflected in the roster."); return; }
            if (action == "give" && !AvailableItem(item))
            { SetFeedback("The selected item is no longer in the catalog."); return; }

            string value = action == "give" ? item.Section : (turnOn ? "on" : "off");
            SetFeedback("Waiting for the server to queue the request…");
            var reply = await OwnerCli.Run(root, action, target.Id, value, count);
            SetFeedback(reply.Message);
        }
        catch { SetFeedback("The request could not be confirmed. Check the player result or server audit before retrying."); }
        finally { busy = false; UpdateButtons(); }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !resourcesDisposed)
        {
            resourcesDisposed = true;
            keys.Dispose();
            autoRefresh.Dispose();
            rosterRefresh.Dispose();
            if (nativeUi != null) nativeUi.Dispose();
            tray.Visible = false;
            tray.ContextMenuStrip.Dispose();
            tray.Dispose();
        }
        base.Dispose(disposing);
    }

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int virtualKey);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int command);
}
