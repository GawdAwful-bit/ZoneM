using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace ZoneM;

// X-Ray indexes packed DB resources under the literal gamedata path. Keep that
// name in a per-layout working directory. Never redirect the stock game itself.
internal static class GameMount
{
    internal static Modules.Layout Prepare(Modules.Layout layout)
    {
        var game = Directory.GetParent(layout.Root)!.FullName;
        Modules.Physical(game);
        Modules.Physical(layout.Root);
        var app = layout.AppData;
        if (new[] { "bin", "db", "gamedata" }.Contains(app, StringComparer.OrdinalIgnoreCase) ||
            app.StartsWith("run_", StringComparison.OrdinalIgnoreCase) || app.StartsWith("zm_", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Choose a separate appdata folder.");
        Directory.CreateDirectory(Path.Combine(game, app));
        foreach (var name in new[] { "db", "bin", "gamedata", app })
        {
            var target = Path.Combine(game, name == "gamedata" ? "zm_" + layout.Fingerprint[..20] : name);
            Modules.Physical(target);
            var link = new DirectoryInfo(Path.Combine(layout.Root, name));
            if (!link.Exists) CreateJunction(link.FullName, target);
            if (link.ResolveLinkTarget(false)?.FullName.Equals(target, StringComparison.OrdinalIgnoreCase) != true)
                throw new IOException("Unexpected game directory in " + layout.Root + ". Check " + name + ".");
        }
        foreach (var name in new[] { "default-44100.mhr", "default-48000.mhr", "raylink_parts.txt" })
        {
            var source = Path.Combine(game, name);
            if (!File.Exists(source)) continue;
            Modules.Physical(source);
            var dest = Path.Combine(layout.Root, name);
            if (!File.Exists(dest)) File.Copy(source, dest);
            Modules.Physical(dest);
            if (!File.ReadAllBytes(source).SequenceEqual(File.ReadAllBytes(dest)))
                throw new IOException("Unexpected game file " + dest);
        }
        return layout;
    }

    // A local NTFS junction needs neither elevation nor developer mode. Build
    // it under a unique name so an interrupted launch never leaves a plain directory.
    static void CreateJunction(string path, string target)
    {
        if (target.StartsWith(@"\\", StringComparison.Ordinal))
            throw new IOException("Use a local NTFS drive for the game.");
        var temp = path + "." + Guid.NewGuid().ToString("N");
        Directory.CreateDirectory(temp);
        try
        {
            using (var handle = CreateFileW(temp, 0x40000000, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero))
            {
                if (handle.IsInvalid) throw new Win32Exception();
                var substitute = Encoding.Unicode.GetBytes(@"\??\" + target);
                var print = Encoding.Unicode.GetBytes(target);
                using var buffer = new MemoryStream();
                using var writer = new BinaryWriter(buffer);
                writer.Write(0xA0000003u); // IO_REPARSE_TAG_MOUNT_POINT
                writer.Write(checked((ushort)(12 + substitute.Length + print.Length)));
                writer.Write((ushort)0);
                writer.Write((ushort)0);
                writer.Write((ushort)substitute.Length);
                writer.Write((ushort)(substitute.Length + 2));
                writer.Write((ushort)print.Length);
                writer.Write(substitute);
                writer.Write((ushort)0);
                writer.Write(print);
                writer.Write((ushort)0);
                if (!DeviceIoControl(handle, 0x900A4, buffer.ToArray(), (int)buffer.Length, IntPtr.Zero, 0, out _, IntPtr.Zero))
                    throw new IOException("ZoneM needs a local drive that supports directory junctions (NTFS).", new Win32Exception());
            }
            Directory.Move(temp, path);
        }
        finally { if (Directory.Exists(temp)) Directory.Delete(temp); }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr attributes, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DeviceIoControl(SafeFileHandle handle, uint code, byte[] buffer, int length, IntPtr output, int size, out int returned, IntPtr overlapped);
}
