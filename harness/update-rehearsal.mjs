import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { authenticate, statement } from '../launcher/updater.mjs';

const self = fileURLToPath(import.meta.url);
const repo = resolve(dirname(self), '..');
const zipName = 'ZoneM-launcher-win-x64.zip';
const manifestName = 'ZoneM-manifest.json';
const oldVersion = 'v1.0.0';
const newVersion = 'v1.1.0';
const versionFile = 'payload/version.txt';
const gameScripts = 'Game/gamedata/scripts/';
const payloadScripts = 'payload/client/gamedata/scripts/';
const scripts = ['zonem.script', 'zonem_render.script', 'zonem_loot.script'];
const localConfig = ['ZoneM-directory.json', 'update-source.json'];
const introducedFile = 'licenses/rehearsal/new.txt';
const logName = 'ZoneM-update.log';
const dummySource = String.raw`
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

static class FixtureLauncher
{
    static int Main(string[] args)
    {
        if (args.Length != 1 || args[0] != "schedule")
        {
            File.WriteAllText(Environment.GetEnvironmentVariable("ZONEM_REHEARSAL_REOPENED"),
                "BUILD_VERSION\n" + Environment.CurrentDirectory);
            return 0;
        }
        var options = new ProcessStartInfo(Path.GetFullPath("node.exe"),
            "\"" + Environment.GetEnvironmentVariable("ZONEM_REHEARSAL_DRIVER") + "\"");
        options.UseShellExecute = false;
        options.CreateNoWindow = true;
        using (var child = Process.Start(options))
        {
            if (!child.WaitForExit(60000)) { child.Kill(); return 2; }
            if (child.ExitCode != 0) return child.ExitCode;
        }
        var close = Environment.GetEnvironmentVariable("ZONEM_REHEARSAL_CLOSE");
        var wait = Stopwatch.StartNew();
        while (!File.Exists(close) && wait.ElapsedMilliseconds < 60000) Thread.Sleep(25);
        return File.Exists(close) ? 0 : 3;
    }
}`;
const driverSource = `
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { ZONEM_REHEARSAL_FEED: feed, ZONEM_REHEARSAL_SCHEDULED: marker } = process.env;
globalThis.fetch = () => { throw Error('Network is disabled in the rehearsal'); };
try {
  const root = process.cwd();
  const { stageUpdate } = await import(pathToFileURL(join(root, 'payload/launcher/updater.mjs')));
  await stageUpdate(root, feed);
  writeFileSync(marker + '.pending', 'scheduled');
} catch (error) {
  writeFileSync(marker + '.pending', error.stack);
  process.exitCode = 1;
}
renameSync(marker + '.pending', marker);
`;

function toolPaths() {
  const compiler = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const zipTool = join(process.env.ProgramFiles ?? 'C:\\Program Files', '7-Zip');
  return { compiler, zipTool };
}

export function updateRehearsalUnavailable() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return 'Requires Windows x64 Node.js';
  const { compiler, zipTool } = toolPaths();
  if (!existsSync(compiler)) return 'Requires the Windows Framework64 C# compiler';
  if (['7z.exe', '7z.dll', 'License.txt'].some((file) => !existsSync(join(zipTool, file))))
    return 'Requires 7-Zip in Program Files, with its DLL and license';
  return null;
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const text = (file) => readFileSync(file, 'utf8');
const json = (file) => JSON.parse(text(file));

function put(root, file, contents) {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents);
}

function run(program, args, cwd) {
  execFileSync(program, args, { cwd, windowsHide: true, timeout: 90000, stdio: 'pipe' });
}

function pinForFixture(publicKey) {
  const stock = text(join(repo, 'launcher/updater.mjs'));
  const pin = /key: Buffer\.from\('([A-Za-z0-9+/=]+)', 'base64'\)/g;
  assert.equal([...stock.matchAll(pin)].length, 1, 'expected one embedded updater verification key');
  const key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  return stock.replace(pin, `key: Buffer.from('${key}', 'base64')`);
}

function makePackage(root, version, updaterSource, tools) {
  mkdirSync(root);
  copyFileSync(process.execPath, join(root, 'node.exe'));
  mkdirSync(join(root, 'tools'));
  for (const file of ['7z.exe', '7z.dll', 'License.txt'])
    copyFileSync(join(tools.zipTool, file), join(root, 'tools', file));
  put(root, versionFile, version + '\n');
  put(root, 'payload/launcher/updater.mjs', updaterSource);
  put(root, 'payload/launcher/swap.mjs', readFileSync(join(repo, 'launcher/swap.mjs')));
  put(root, 'controller.mjs', `// Dummy ${version} controller\n`);
  put(root, 'installer.mjs', `// Dummy ${version} installer\n`);
  put(root, 'PLAYTEST.txt', `Fixture package ${version}\n`);
  put(root, 'licenses/fixture.txt', 'Fixture license placeholder\n');
  for (const file of localConfig) put(root, file, JSON.stringify({ fixture: version }));
  for (const file of scripts) put(root, payloadScripts + file, `-- Dummy ${version} ${file}\n`);
  if (version === newVersion) put(root, introducedFile, 'New file removed on rollback\n');

  const source = join(dirname(root), 'FixtureLauncher.cs');
  writeFileSync(source, dummySource.replace('BUILD_VERSION', version));
  run(tools.compiler, ['/nologo', '/warnaserror', '/target:winexe', `/out:${join(root, 'ZoneM.exe')}`, source], root);
  rmSync(source);
}

function writeZip(root, path) {
  run(join(root, 'tools/7z.exe'), ['a', '-tzip', '-mx=1', path, ...readdirSync(root)], root);
}

function extract(archive, root, zipTool) {
  run(join(zipTool, '7z.exe'), ['x', '-y', '-o' + root, archive], dirname(root));
}

function seedInstall(root) {
  for (const file of scripts) put(root, gameScripts + file, `-- Installed old ${file}\n`);
  for (const file of [
    'Game/bin/AnomalyDX11.exe', 'Game/fsgame.ltx', 'Game/db/mods/00_modded_exes_gamedata.db0',
    'Game/appdata/savedgames/fixture.scop', 'Servers/invite.json', 'Profile/fixture.txt',
    gameScripts + 'other.script', ...localConfig,
  ]) put(root, file, `Local fixture ${file}\n`);
}

function snapshot(root, relative = '') {
  const hashes = {};
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    const name = relative + entry.name;
    if (name === 'Backups' || name === logName) continue;
    if (entry.isDirectory()) Object.assign(hashes, snapshot(root, name + '/'));
    else {
      assert.ok(entry.isFile(), `expected a regular fixture file at ${name}`);
      hashes[name] = digest(readFileSync(join(root, name)));
    }
  }
  return hashes;
}

function verifyBackup(root, before) {
  const directory = join(root, 'Backups');
  const backups = readdirSync(directory);
  assert.equal(backups.length, 1, 'one backup retained and swap lock released');
  assert.match(backups[0], /^swap-/);
  const backup = join(directory, backups[0]);
  const { schema, files } = json(join(backup, 'manifest.json'));
  assert.equal(schema, 1);
  assert.ok(files.some(({ target }) => target === 'ZoneM.exe'));
  assert.ok(files.some(({ target, backup }) => target === introducedFile && backup === null));
  assert.deepEqual(readdirSync(backup).sort(), ['manifest.json', ...files.flatMap((item) => item.backup ?? [])].sort());
  for (const { target, backup: original } of files) {
    if (original === null) assert.equal(before[target], undefined, target);
    else assert.equal(digest(readFileSync(join(backup, original))), before[target], target);
  }
  return { backup, files };
}

async function waitUntil(predicate, description) {
  const deadline = Date.now() + 30000;
  do {
    if (predicate()) return;
    await delay(50);
  } while (Date.now() < deadline);
  throw Error(`Timed out waiting for ${description}`);
}

async function runWindowsUpdate(root, exchange, driver, feed, before, rollback) {
  mkdirSync(exchange);
  const temp = join(exchange, 'temp');
  const marker = join(exchange, 'scheduled');
  const close = join(exchange, 'close');
  const reopened = join(exchange, 'reopened');
  const log = join(root, logName);
  mkdirSync(temp);
  // A read-only destination fails a real Windows rename after earlier replacements.
  const locked = join(root, 'ZoneM.exe');
  if (rollback) chmodSync(locked, 0o444);
  const launcher = spawn(join(root, 'ZoneM.exe'), ['schedule'], {
    cwd: root,
    windowsHide: true,
    stdio: 'ignore',
    env: {
      SystemRoot: process.env.SystemRoot,
      TEMP: temp, TMP: temp, LOCALAPPDATA: exchange,
      ZONEM_REHEARSAL_DRIVER: driver, ZONEM_REHEARSAL_FEED: feed,
      ZONEM_REHEARSAL_SCHEDULED: marker, ZONEM_REHEARSAL_CLOSE: close,
      ZONEM_REHEARSAL_REOPENED: reopened,
    },
  });
  let launchError;
  const outcome = once(launcher, 'exit').catch((error) => { launchError = error; });
  try {
    await waitUntil(() => existsSync(marker) || launchError || launcher.exitCode !== null, 'the detached replacement to be scheduled');
    if (launchError) throw launchError;
    assert.ok(existsSync(marker), `fixture launcher exited with code ${launcher.exitCode} before staging`);
    assert.equal(text(marker), 'scheduled');
    assert.equal(launcher.exitCode, null);
    assert.equal(digest(readFileSync(join(root, 'ZoneM.exe'))), before['ZoneM.exe']);
    assert.equal(text(join(root, versionFile)).trim(), oldVersion);
    assert.equal(existsSync(log), false, 'replacement must wait for the dummy launcher to close');
    writeFileSync(close, 'close');
    assert.deepEqual(await outcome, [0, null]);
    await waitUntil(() => existsSync(log) && readdirSync(temp).length === 0, 'replacement and staging cleanup');
    if (!rollback) await waitUntil(() => existsSync(reopened) && text(reopened).length > newVersion.length + 1, 'new dummy launcher restart');
    else assert.equal(existsSync(reopened), false, 'a failed swap must not restart the launcher');
    return { log: text(log), reopened: rollback ? null : text(reopened) };
  } finally {
    if (launcher.exitCode === null && launcher.signalCode === null && !launchError) {
      launcher.kill();
      await outcome;
    }
    if (rollback) chmodSync(locked, 0o666);
  }
}

export async function rehearseUpdate({ keep = false } = {}) {
  const unavailable = updateRehearsalUnavailable();
  if (unavailable) throw Error(unavailable);
  const local = join(repo, '.local');
  mkdirSync(local, { recursive: true });
  const work = realpathSync(mkdtempSync(join(local, 'update-rehearsal-')));
  try {
    const tools = toolPaths();
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const updaterSource = pinForFixture(publicKey);
    const oldPackage = join(work, 'package-old');
    const newPackage = join(work, 'package-new');
    const feed = join(work, 'feed');
    const driver = join(work, 'stage-fixture.mjs');
    const baselineZip = join(work, 'baseline.zip');
    const archive = join(feed, zipName);
    mkdirSync(feed);
    writeFileSync(driver, driverSource);
    makePackage(oldPackage, oldVersion, updaterSource, tools);
    makePackage(newPackage, newVersion, updaterSource, tools);
    writeZip(oldPackage, baselineZip);
    writeZip(newPackage, archive);
    const bytes = readFileSync(archive);
    const doc = { version: newVersion, tag: newVersion + '-playtest.1', size: bytes.length, sha256: digest(bytes) };
    const manifest = join(feed, manifestName);
    const signed = (key) => ({ ...doc, signature: sign(null, statement(doc), key).toString('base64') });
    const release = signed(privateKey);
    put(feed, manifestName, JSON.stringify(release));
    assert.throws(() => authenticate(release), /Invalid ZoneM release signature/);

    const root = join(work, 'installed-success');
    extract(baselineZip, root, tools.zipTool);
    seedInstall(root);
    const before = snapshot(root);
    const updater = await import(pathToFileURL(join(root, 'payload/launcher/updater.mjs')));
    assert.deepEqual(await updater.available(root, feed), doc);
    const wrongKey = generateKeyPairSync('ed25519').privateKey;
    writeFileSync(manifest, JSON.stringify(signed(wrongKey)));
    await assert.rejects(updater.stageUpdate(root, feed), /Invalid ZoneM release signature/);
    writeFileSync(manifest, JSON.stringify(release));
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(archive, bytes);
    await assert.rejects(updater.stageUpdate(root, feed), /Update integrity check failed/);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(archive, bytes);
    assert.deepEqual(snapshot(root), before);
    assert.equal(existsSync(join(root, 'Backups')), false);

    const success = await runWindowsUpdate(root, join(work, 'success'), driver, feed, before, false);
    const { backup } = verifyBackup(root, before);
    assert.equal(success.log, `Installed ${newVersion}\nBackup: ${backup}\n`);
    assert.equal(success.reopened, `${newVersion}\n${root}`);
    const expected = { ...before, ...snapshot(newPackage) };
    for (const file of localConfig) expected[file] = before[file];
    for (const file of scripts) expected[gameScripts + file] = expected[payloadScripts + file];
    assert.deepEqual(snapshot(root), expected);
    assert.equal(await updater.available(root, feed), null);

    const rollbackRoot = join(work, 'installed-rollback');
    extract(baselineZip, rollbackRoot, tools.zipTool);
    seedInstall(rollbackRoot);
    const rollbackBefore = snapshot(rollbackRoot);
    const rollback = await runWindowsUpdate(rollbackRoot, join(work, 'rollback'), driver, feed, rollbackBefore, true);
    assert.match(rollback.log, /^Update failed: .*rename/i);
    const { files } = verifyBackup(rollbackRoot, rollbackBefore);
    const pending = /pending-(\d+)/.exec(rollback.log);
    assert.ok(pending, 'failed rename identifies its pending file');
    const failed = Number(pending[1]);
    assert.equal(files[failed].target, 'ZoneM.exe');
    for (const file of ['controller.mjs', versionFile, introducedFile, gameScripts + scripts[0]]) {
      const index = files.findIndex(({ target }) => target === file);
      assert.ok(index >= 0 && index < failed, `${file} applied before the failed rename`);
    }
    assert.deepEqual(snapshot(rollbackRoot), rollbackBefore);
    assert.equal(existsSync(join(rollbackRoot, dirname(introducedFile))), false, 'rollback removes the new directory');
    return { from: oldVersion, to: newVersion, wrongKeyRejected: true, tamperedZipRejected: true,
      restarted: true, backupVerified: true, rollbackVerified: true, ...(keep ? { work } : {}) };
  } catch (error) {
    if (keep) throw Error(`Rehearsal failed. Fixtures retained at ${work}`, { cause: error });
    throw error;
  } finally {
    if (!keep) rmSync(work, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === self) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--keep'))
    throw Error('Usage: node harness/update-rehearsal.mjs [--keep]');
  console.log(JSON.stringify(await rehearseUpdate({ keep: args.length === 1 }), null, 2));
}
