using System.IO;

namespace ZoneM;

internal enum GameState { Missing, Incomplete, Installed }
internal enum DropKind { InviteOrDirectory, Archive, ExistingGame, InvalidExecutable, Unsupported }

internal static class LauncherReadiness
{
    internal const string GameSourceHint =
        "Drop the full official Anomaly 1.5.3 .7z archive, or drop AnomalyLauncher.exe or bin\\AnomalyDX11.exe from an existing installation. Allow 25 GiB free.";
    internal const string IncompleteGameHint =
        "The Game path contains an incomplete or inaccessible installation. Back it up and move it aside before dropping an Anomaly source.";

    static readonly string[] GameFiles =
    [
        "bin/AnomalyDX11.exe", "fsgame.ltx", "db/mods/00_modded_exes_gamedata.db0",
        "gamedata/scripts/zonem.script", "gamedata/scripts/zonem_render.script"
    ];

    static readonly string[] InstallerFiles =
    [
        "node.exe", "installer.mjs", "payload/client/gamedata/scripts/zonem.script",
        "payload/client/gamedata/scripts/zonem_render.script", "payload/client/gamedata/scripts/zonem_loot.script",
        "payload/client/gamedata/scripts/zonem_admin.script", "payload/client/gamedata/scripts/zonem_ui.script",
        "payload/client/gamedata/scripts/zonem_menu.script", "payload/client/gamedata/scripts/zonem_loadout.script", "payload/dedicated/admin-items.json"
    ];

    static readonly string[] UpdaterFiles =
    [
        "node.exe", "controller.mjs", "tools/7z.exe", "tools/7z.dll",
        "payload/launcher/updater.mjs", "payload/launcher/swap.mjs"
    ];

    internal static GameState InspectGame(string root)
    {
        var game = Path.Combine(root, "Game");
        try
        {
            if (!IsPlainDirectory(game))
                return GameState.Incomplete;
        }
        catch (Exception e) when (e is DirectoryNotFoundException or FileNotFoundException)
        {
            return GameState.Missing;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return GameState.Incomplete;
        }

        // The controller supplies missing loot and admin scripts on first join after an older update.
        return GameFiles.All(file => IsPlainFile(game, file)) ? GameState.Installed : GameState.Incomplete;
    }

    internal static bool HasInstaller(string root) => InstallerFiles.All(file => IsPlainFile(root, file));
    internal static bool HasUpdater(string root) => UpdaterFiles.All(file => IsPlainFile(root, file));

    internal static Version? ParseVersion(string value)
    {
        if (value.StartsWith('v')) value = value[1..];
        return Version.TryParse(value, out var version) && version.Build >= 0
            && version.Revision < 0 && version.ToString(3) == value ? version : null;
    }

    internal static DropKind ClassifyDrop(string path)
    {
        var extension = Path.GetExtension(path);
        if (extension.Equals(".7z", StringComparison.OrdinalIgnoreCase)) return DropKind.Archive;
        if (extension.Equals(".json", StringComparison.OrdinalIgnoreCase)) return DropKind.InviteOrDirectory;
        if (!extension.Equals(".exe", StringComparison.OrdinalIgnoreCase)) return DropKind.Unsupported;

        var name = Path.GetFileName(path);
        var parent = Path.GetFileName(Path.GetDirectoryName(path));
        return name.Equals("AnomalyLauncher.exe", StringComparison.OrdinalIgnoreCase) ||
            (name.Equals("AnomalyDX11.exe", StringComparison.OrdinalIgnoreCase) &&
                string.Equals(parent, "bin", StringComparison.OrdinalIgnoreCase))
            ? DropKind.ExistingGame : DropKind.InvalidExecutable;
    }

    static bool IsPlainDirectory(string path) =>
        (File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == FileAttributes.Directory;

    static bool IsPlainFile(string root, string relative)
    {
        try
        {
            var parts = relative.Split('/');
            var path = root;
            foreach (var part in parts[..^1])
            {
                path = Path.Combine(path, part);
                if (!IsPlainDirectory(path)) return false;
            }
            var file = new FileInfo(Path.Combine(path, parts[^1]));
            return (file.Attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == 0 && file.Length > 0;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }
}
