import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../dedicated/AdminOverlay.cs', import.meta.url));
const build = fileURLToPath(new URL('../dedicated/build-overlay.mjs', import.meta.url));
const compiler = resolve(process.env.SystemRoot ?? 'C:/Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
const skip = (process.platform !== 'win32' || !existsSync(compiler)) && 'Requires Framework64 csc on Windows';

test('builds a GUI executable and checks WinForms-independent logic with the bundled CLI fixture', { skip }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem admin overlay '));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const runtime = join(root, 'node.exe');
  copyFileSync(process.execPath, runtime);
  writeFileSync(join(root, 'AdminOverlay.cfg'), 'hotkey=F11\n');
  const cmd = (file, args) => execFileSync(file, args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  cmd(runtime, [build, root]);
  const binary = readFileSync(join(root, 'AdminOverlay.exe'));
  const pe = binary.readUInt32LE(0x3c);
  assert.equal(binary.readUInt16LE(pe + 24 + 68), 2, 'compiled as a Windows GUI executable');
  assert.equal(readFileSync(join(root, 'AdminOverlay.cfg'), 'utf8'), 'hotkey=F11\n');

  writeFileSync(join(root, 'admin.mjs'), `
    if (process.argv.length === 3 && process.argv[2] === 'status' && !process.env.NODE_OPTIONS)
      console.log(JSON.stringify({state:'ready', startedAt:'2026-01-01T00:00:00.000Z'}));
    else if (process.argv.length === 4 && process.argv[2] === 'ban' && process.argv[3] === 'guest-1')
      console.log(JSON.stringify({outcome:'completed', code:'changed'}));
    else if (process.argv.length === 3 && process.argv[2] === 'stop')
      console.log(JSON.stringify({outcome:'accepted', code:'stop'}));
    else if (['god guest-1 on', 'noclip guest-1 off', 'give guest-1 ammo_9x18_fmj 10'].includes(process.argv.slice(2).join(' ')))
      console.log(JSON.stringify({outcome:'completed', code:'queued'}));
    else if (process.argv.slice(2).join(' ') === 'give guest-1 medkit 1') {
      console.log(JSON.stringify({outcome:'failed', code:'private-result'}));
      process.exitCode = 1;
    }
    else {
      console.error('fixture-sensitive-text');
      process.exitCode = 1;
    }
  `);
  writeFileSync(join(root, 'owner-ui.mjs'), `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    if (process.argv.length !== 2 || !readFileSync('AdminOverlay.cfg', 'utf8').includes('gameFolder=') || process.env.NODE_OPTIONS)
      process.exit(2);
    writeFileSync('owned-child.pid', String(process.pid));
    process.stdin.on('end', () => { writeFileSync('child-exited', 'stdin EOF'); process.exit(0); });
    process.stdin.resume();
    process.stdout.write('x'.repeat(300) + 'active\\nactive\\r\\n');
    const timer = setInterval(() => {
      if (existsSync('accept-idle')) { console.log('idle'); clearInterval(timer); setInterval(() => {}, 500); }
    }, 20);
  `);
  const checks = join(root, 'Checks.cs');
  writeFileSync(checks, String.raw`
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;

internal static class Checks
{
    private static void Check(bool result, string name) { if (!result) throw new Exception(name); }

    private static void Until(Func<bool> completed, string name)
    {
        var timer = Stopwatch.StartNew();
        while (!completed() && timer.ElapsedMilliseconds < 5000) Thread.Sleep(15);
        Check(completed(), name);
    }

    private static void Main()
    {
        string root = Directory.GetCurrentDirectory();
        Check(OwnerCli.Hotkey(OwnerCli.ReadSmall(Path.Combine(root, "AdminOverlay.cfg"), 2048)) == 11, "adjacent config");
        Check(OwnerCli.Hotkey("# defaults\n") == 8 && OwnerCli.Hotkey(" HOTKEY = f24\r\n") == 24, "function keys");
        try { OwnerCli.Hotkey("hotkey=F25"); throw new Exception("bad key accepted"); } catch (FormatException) { }
        try { OwnerCli.Hotkey("hotkey=F8\nhotkey=F9"); throw new Exception("duplicate key accepted"); } catch (FormatException) { }
        var config = OverlayConfig.Parse("# fixture\r\nHOTKEY=F11\r\ngameFolder=C:\\Sandbox Name\\Game\r\n");
        Check(config.Hotkey == 11 && config.GameFolder == @"C:\Sandbox Name\Game" &&
            OverlayConfig.Parse("hotkey=F8\ngameFolder=").GameFolder == null, "optional absolute Game path");
        try { OverlayConfig.Parse("gameFolder=C:Game"); throw new Exception("relative path accepted"); } catch (FormatException) { }
        try { OverlayConfig.Parse("gameFolder=\ngameFolder=C:\\Game"); throw new Exception("duplicate gameFolder accepted"); } catch (FormatException) { }
        Check(OwnerCli.ValidId("Ab_c-123") && !OwnerCli.ValidId("--directory C:\\x") && !OwnerCli.ValidId("id\n") &&
            !OwnerCli.ValidId(new string('x', 41)), "exact player ID grammar");
        try { OwnerCli.Command(root, "status", "test"); throw new Exception("extra CLI argument accepted"); } catch (ArgumentException) { }
        try { OwnerCli.Command(root, "--directory", null); throw new Exception("unknown action accepted"); } catch (ArgumentException) { }
        var info = OwnerCli.Command(root, "ban", "guest-1");
        Check(info.FileName == Path.Combine(root, "node.exe") && info.Arguments == "admin.mjs ban guest-1" &&
            info.WorkingDirectory == root && !info.UseShellExecute && info.CreateNoWindow, "adjacent executable and working directory");
        Check(OwnerCli.Command(root, "give", "guest-1", "medkit", 1).Arguments == "admin.mjs give guest-1 medkit 1", "give argument order");
        try { OwnerCli.Command(root, "give", "guest-1", "medkit & whoami", 1); throw new Exception("unsafe section accepted"); }
        catch (ArgumentException) { }
        try { OwnerCli.Command(root, "give", "guest-1", "medkit", 11); throw new Exception("invalid count accepted"); }
        catch (ArgumentException) { }
        try { OwnerCli.Command(root, "god", "guest-1", "toggle"); throw new Exception("invalid toggle accepted"); }
        catch (ArgumentException) { }

        var input = new KeyRelease();
        IntPtr game = new IntPtr(1), own = new IntPtr(2);
        Check(!input.Sample(game, true) && !input.Sample(game, false), "ignore key already held on focus entry");
        Check(!input.Sample(game, true) && !input.Sample(game, true) && input.Sample(game, false) &&
            !input.Sample(game, false), "toggle once on release");
        Check(!input.Sample(game, true) && !input.Sample(own, false), "do not carry a press across foreground windows");
        Check(!input.Sample(own, true) && !input.Sample(IntPtr.Zero, false), "do not toggle after losing eligible focus");
        var heartbeat = new NativeUiActivity();
        long t = Stopwatch.Frequency * 10;
        heartbeat.Observe("active now", t);
        Check(!heartbeat.SuppressHotkey(false, t), "ignore non-protocol output");
        heartbeat.Observe("active", t);
        Check(heartbeat.SuppressHotkey(false, t + Stopwatch.Frequency) && !heartbeat.SuppressHotkey(true, t) &&
            !heartbeat.SuppressHotkey(false, t + Stopwatch.Frequency * 2), "fresh activity blocks only hidden desktop activation");
        heartbeat.Observe("idle", t + 1);
        Check(!heartbeat.SuppressHotkey(false, t + 1), "idle releases desktop activation");

        Environment.SetEnvironmentVariable("NODE_OPTIONS", "--unrecognized-zonem-option");
        var ready = OwnerCli.Run(root, "status", null).GetAwaiter().GetResult();
        Check(ready.State == "ready", "real CLI fixture status and stripped Node options");
        Check(OwnerCli.Run(root, "ban", "guest-1").GetAwaiter().GetResult().Message == "Player ban saved.", "fixed ban invocation");
        Check(OwnerCli.Run(root, "stop", null).GetAwaiter().GetResult().State == "stopping", "accepted stop is pending");
        Check(OwnerCli.Run(root, "god", "guest-1", "on").GetAwaiter().GetResult().Message.StartsWith("Request queued"), "god is queued");
        Check(OwnerCli.Run(root, "noclip", "guest-1", "off").GetAwaiter().GetResult().Message.StartsWith("Request queued"), "noclip is queued");
        Check(OwnerCli.Run(root, "give", "guest-1", "ammo_9x18_fmj", 10).GetAwaiter().GetResult().Message.StartsWith("Request queued"), "give is queued");
        var playtestFailure = OwnerCli.Run(root, "give", "guest-1", "medkit", 1).GetAwaiter().GetResult();
        Check(playtestFailure.Message.Contains("rejected") && !playtestFailure.Message.Contains("private-result"), "safe playtest failure");
        var refused = OwnerCli.Run(root, "unban", "guest-1").GetAwaiter().GetResult();
        Check(!refused.Message.Contains("fixture-sensitive-text"), "raw stderr stays private");
        Check(OwnerCli.Parse("status", 0, "{state:", "private").State == null, "malformed JSON rejected");
        Check(OwnerCli.Parse("stop", 0, "{\"outcome\":\"accepted\",\"code\":\"restart\"}", "").State == null,
            "receipt must match the operation");

        const string health = "{\"format\":\"ZoneM server health\",\"version\":1,\"status\":\"running\",\"online\":2,\"maxPlayers\":20,\"updatedAt\":\"2026-01-01T00:00:06Z\"}";
        var update = DateTimeOffset.Parse("2026-01-01T00:00:10Z");
        Check(OwnerCli.Population(health, ready.StartedAt, update) == "2 / 20", "fresh aggregate health");
        Check(OwnerCli.Population(health, ready.StartedAt, update.AddMinutes(1)) == null, "ignore stale health");

        var now = DateTimeOffset.UtcNow;
        string guest = "{\"id\":\"guest-1\",\"name\":\"Guest\\nOne\",\"god\":true,\"noclip\":false,\"supported\":true,\"result\":\"Applied\\u202e\\u0007\"}";
        string other = "{\"id\":\"other\",\"name\":\"Other\",\"god\":false,\"noclip\":false,\"supported\":false,\"result\":\"\"}";
        string head = "{\"updatedAt\":" + now.ToUnixTimeMilliseconds() + ",\"players\":[";
        string json = head + guest + "," + other + "]}";
        Directory.CreateDirectory(Path.Combine(root, ".admin"));
        File.WriteAllText(Path.Combine(root, ".admin", "players.json"), json);
        var roster = OwnerCli.ReadRoster(root);
        var chosen = roster.Find("guest-1", now);
        Check(chosen.Name == "Guest One" && chosen.Result == "Applied" && chosen.God && !chosen.Noclip && chosen.Supported, "sanitized roster data");
        Check(!roster.Find("other", now).Supported && roster.Find("Guest-1", now) == null &&
            roster.Find("guest-1", now.AddSeconds(4)) == null, "selection is exact and expires");
        Check(OwnerCli.FilterPlayers(roster.Players, "ST o").Single().Id == "guest-1" &&
            OwnerCli.FilterPlayers(roster.Players, " GUEST- ").Single().Id == "guest-1" &&
            !OwnerCli.FilterPlayers(roster.Players, "missing").Any(), "case-insensitive partial player name or ID");
        Check(OwnerCli.ParseRoster(json, now.AddSeconds(4)) == null && OwnerCli.ParseRoster(json, now.AddSeconds(-2)) == null,
            "reject stale and future rosters");
        Check(OwnerCli.ParseRoster(head + guest + "," + guest + "]}", now) == null, "reject ambiguous roster IDs");

        File.WriteAllText(Path.Combine(root, "admin-items.json"), "{\"medkit\":\"Medical Kit\",\"ammo_9x18_fmj\":\"9x18 FMJ\",\"Bad\":\"ignored\",\"empty\":false}");
        var items = OwnerCli.ReadItems(root);
        Check(items.Length == 2 && OwnerCli.FilterItems(items, "medical").Single().Section == "medkit" &&
            OwnerCli.FilterItems(items, "FMJ").Single().Section == "ammo_9x18_fmj" &&
            OwnerCli.FilterItems(items, "ammo_9").Single().Name == "9x18 FMJ" && !OwnerCli.FilterItems(items, "missing").Any(),
            "search catalog by human name or section");

        File.AppendAllText(Path.Combine(root, "AdminOverlay.cfg"), "gameFolder=C:\\Sandbox Name\\Game\n");
        Process exactChild;
        using (var child = NativeUiChild.Start(root))
        {
            Until(() => child.SuppressHotkey(false), "dummy helper activity reached parent");
            Check(!child.SuppressHotkey(true), "visible desktop keeps its hotkey");
            exactChild = Process.GetProcessById(Int32.Parse(File.ReadAllText("owned-child.pid")));
            Check(exactChild.Handle != IntPtr.Zero, "retain the started process for verification");
            File.WriteAllText("accept-idle", "");
            Until(() => !child.SuppressHotkey(false), "dummy helper idle reached parent");
            Check(!exactChild.HasExited, "idle helper still running");
        }
        using (exactChild) Check(exactChild.WaitForExit(3000), "owned helper stops during dispose");
        Check(File.ReadAllText("child-exited") == "stdin EOF", "owned helper stops gracefully via its private stdin");
        Console.WriteLine("PASS headless overlay checks");
    }
}
`);
  const check = join(root, 'Checks.exe');
  cmd(compiler, ['/nologo', '/warnaserror', '/target:exe', '/main:Checks', '/out:' + check,
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll', source, checks]);
  assert.match(cmd(check, []), /PASS headless overlay checks/);
});
