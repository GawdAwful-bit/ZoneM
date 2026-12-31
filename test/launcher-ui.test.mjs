import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const run = promisify(execFile);
const dotnet = spawnSync('dotnet', ['--list-sdks'], { encoding: 'utf8', windowsHide: true });
const hasNet8 = dotnet.status === 0 && /^\s*8\./m.test(dotnet.stdout);
const fixture = async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'zonem-ui-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
};
const xml = (text) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

test('Windows launcher detects game and bundle readiness and classifies exact installer inputs',
  { skip: process.platform !== 'win32' || !hasNet8, timeout: 135000 }, async (t) => {
    const root = await fixture(t);
    const project = join(root, 'ReadinessFixture.csproj');
    const source = fileURLToPath(new URL('../launcher/ui/LauncherReadiness.cs', import.meta.url));
    await writeFile(project, '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>' +
      '<OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework>' +
      '<ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><NuGetAudit>false</NuGetAudit>' +
      '</PropertyGroup><ItemGroup><Compile Include="' + xml(source) + '" Link="LauncherReadiness.cs" />' +
      '</ItemGroup></Project>');
    const linkedRoot = join(root, 'linked');
    const outside = join(root, 'outside');
    await mkdir(linkedRoot);
    await mkdir(outside);
    await symlink(outside, join(linkedRoot, 'Game'), 'junction');
    await writeFile(join(root, 'Program.cs'), String.raw`
using ZoneM;

static void Check(bool condition, string detail)
{
    if (!condition) throw new Exception(detail);
}
void Put(string relative)
{
    var path = Path.Combine(args[0], relative);
    Directory.CreateDirectory(Path.GetDirectoryName(path)!);
    File.WriteAllText(path, "fixture");
}

var root = args[0];
Check(LauncherReadiness.InspectGame(root) == GameState.Missing, "Empty launcher folder");
Check(LauncherReadiness.InspectGame(args[1]) == GameState.Incomplete, "Game junction");
Put("Game");
Check(LauncherReadiness.InspectGame(root) == GameState.Incomplete, "File in the Game slot");
File.Delete(Path.Combine(root, "Game"));
Directory.CreateDirectory(Path.Combine(root, "Game"));
Check(LauncherReadiness.InspectGame(root) == GameState.Incomplete, "Existing empty Game folder");
foreach (var part in new[] { "Game/bin/AnomalyDX11.exe", "Game/fsgame.ltx",
    "Game/db/mods/00_modded_exes_gamedata.db0", "Game/gamedata/scripts/zonem.script",
    "Game/gamedata/scripts/zonem_render.script" })
    Put(part);
Check(LauncherReadiness.InspectGame(root) == GameState.Installed, "Existing compatible game.");
File.WriteAllText(Path.Combine(root, "Game", "fsgame.ltx"), "");
Check(LauncherReadiness.InspectGame(root) == GameState.Incomplete, "Empty core file");
Put("Game/fsgame.ltx");
Check(LauncherReadiness.InspectGame(root) == GameState.Installed, "Detection after repair");

Check(!LauncherReadiness.HasInstaller(root) && !LauncherReadiness.HasUpdater(root), "Absent package files");
foreach (var part in new[] { "node.exe", "installer.mjs", "payload/client/gamedata/scripts/zonem.script",
    "payload/client/gamedata/scripts/zonem_render.script" })
    Put(part);
Check(!LauncherReadiness.HasInstaller(root), "Installer without required loot script");
Put("payload/client/gamedata/scripts/zonem_loot.script");
Check(!LauncherReadiness.HasInstaller(root), "Installer without required owner controls");
Put("payload/client/gamedata/scripts/zonem_admin.script");
Put("payload/client/gamedata/scripts/zonem_ui.script");
Put("payload/client/gamedata/scripts/zonem_menu.script");
Put("payload/client/gamedata/scripts/zonem_loadout.script");
Put("payload/dedicated/admin-items.json");
Check(LauncherReadiness.HasInstaller(root), "Complete installer CLI payload");
foreach (var part in new[] { "controller.mjs", "tools/7z.exe", "payload/launcher/updater.mjs", "payload/launcher/swap.mjs" })
    Put(part);
Check(!LauncherReadiness.HasUpdater(root), "Incomplete bundled extractor");
Put("tools/7z.dll");
Check(LauncherReadiness.HasUpdater(root), "Complete update CLI payload");

Check(LauncherReadiness.ParseVersion("v0.6.0") > LauncherReadiness.ParseVersion("0.5.0"), "Newer release");
foreach (var bad in new[] { "", "no version", "v0.05.0", "v0.6.0-playtest.1", "1.2.3.4", " 1.2.3" })
    Check(LauncherReadiness.ParseVersion(bad) is null, "Unexpected package version: " + bad);

Check(LauncherReadiness.ClassifyDrop(Path.Combine(root, "Anomaly 1.5.3.7Z")) == DropKind.Archive, "Archive drop");
Check(LauncherReadiness.ClassifyDrop(Path.Combine(root, "AnomalyLauncher.exe")) == DropKind.ExistingGame, "Launcher drop");
Check(LauncherReadiness.ClassifyDrop(Path.Combine(root, "bin", "anomalydx11.EXE")) == DropKind.ExistingGame, "DX11 in bin");
Check(LauncherReadiness.ClassifyDrop(Path.Combine(root, "AnomalyDX11.exe")) == DropKind.InvalidExecutable, "DX11 outside bin");
Check(LauncherReadiness.ClassifyDrop(Path.Combine(root, "other.exe")) == DropKind.InvalidExecutable, "Unknown executable");
Check(LauncherReadiness.ClassifyDrop(Path.Combine(root, "server.json")) == DropKind.InviteOrDirectory, "Invite drop");
Check(LauncherReadiness.ClassifyDrop(Path.Combine(root, "ZoneM.zip")) == DropKind.Unsupported, "ZIP is not an installer source");

Console.WriteLine("Launcher readiness fixture passed.");
`);
    // Allow a cold SDK build on a shared runner without hiding a hung readiness check.
    const options = { cwd: root, windowsHide: true };
    await run('dotnet', ['build', project, '--nologo'], { ...options, timeout: 110000 });
    const { stdout } = await run('dotnet', [join(root, 'bin', 'Debug', 'net8.0', 'ReadinessFixture.dll'), root, linkedRoot],
      { ...options, timeout: 10000 });
    assert.match(stdout, /Launcher readiness fixture passed/);
  });

test('controller returns the saved player identity and keeps the ID across rename and restart', async (t) => {
  const root = await fixture(t);
  const controller = fileURLToPath(new URL('../launcher/controller.mjs', import.meta.url));
  const browser = new URL('../launcher/browser.mjs', import.meta.url).href;
  const options = { cwd: root, env: { ...process.env, ZONEM_PROFILE_DIR: root }, windowsHide: true };
  const command = async (name) => JSON.parse((await run(process.execPath, [controller, 'name', name], options)).stdout);
  const first = await command('New_Stalker');
  const renamed = await command('Veteran_Stalker');
  assert.match(first.id, /^zm_[a-f0-9]{32}$/);
  assert.deepEqual(renamed, { id: first.id, name: 'Veteran_Stalker' });
  const reopened = await run(process.execPath, ['--input-type=module', '-e',
    'import {player} from ' + JSON.stringify(browser) +
    '; const {id,name}=player(process.cwd()); console.log(JSON.stringify({id,name}));'], options);
  assert.deepEqual(JSON.parse(reopened.stdout), renamed);
});
