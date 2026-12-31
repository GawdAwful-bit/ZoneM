import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { swap } from '../launcher/swap.mjs';

const game = 'Game/gamedata/scripts/';
const payload = 'payload/client/gamedata/scripts/';

async function fixture(t) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'zonem-swap-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'launcher');
  const stage = path.join(temp, 'stage');
  await mkdir(root);
  await mkdir(stage);
  return { root, stage, temp };
}

async function put(root, files) {
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
}

async function expectFiles(root, files) {
  for (const [file, contents] of Object.entries(files))
    assert.equal(await readFile(path.join(root, file), 'utf8'), contents, file);
}

async function manifest(backup) {
  return JSON.parse(await readFile(path.join(backup, 'manifest.json'), 'utf8'));
}

test('swaps launcher and installed scripts, retains original files, and preserves local settings', async (t) => {
  const { root, stage } = await fixture(t);
  const old = {
    'ZoneM.exe': 'old launcher',
    'node.exe': 'old runtime',
    'controller.mjs': 'old controller',
    [game + 'zonem.script']: 'old addon',
    [game + 'zonem_render.script']: 'old renderer',
  };
  const untouched = {
    'ZoneM-directory.json': 'local directory',
    'update-source.json': 'local update source',
    'Servers/home.json': 'saved invite',
    'Game/appdata/savedgames/player.scop': 'saved game',
    [game + 'other.script']: 'other script',
  };
  const verified = {
    'ZoneM.exe': 'new launcher',
    'node.exe': 'new runtime',
    'controller.mjs': 'new controller',
    'tools/7z.exe': 'new tool',
    'licenses/third party.txt': 'license',
    [payload + 'zonem.script']: 'new addon',
    [payload + 'zonem_render.script']: 'new renderer',
    'ZoneM-directory.json': 'shipped directory',
    'update-source.json': 'shipped update source',
  };
  const extra = { 'payload/extra.mjs': 'unlisted', 'Servers/home.json': 'unexpected' };
  await put(root, { ...old, ...untouched });
  await put(stage, { ...verified, ...extra });

  const { backup, updated, preserved } = await swap(root, stage, Object.keys(verified));
  assert.equal(path.dirname(backup), await realpath(path.join(root, 'Backups')));
  assert.deepEqual(preserved, ['ZoneM-directory.json', 'update-source.json']);
  assert.deepEqual(updated, [
    'ZoneM.exe', 'node.exe', 'controller.mjs', 'tools/7z.exe', 'licenses/third party.txt',
    payload + 'zonem.script', game + 'zonem.script',
    payload + 'zonem_render.script', game + 'zonem_render.script',
  ]);
  await expectFiles(root, {
    ...verified,
    ...untouched,
    [game + 'zonem.script']: 'new addon',
    [game + 'zonem_render.script']: 'new renderer',
  });
  await expectFiles(stage, { ...verified, ...extra });
  await assert.rejects(readFile(path.join(root, 'payload/extra.mjs')), { code: 'ENOENT' });
  const saved = await manifest(backup);
  assert.equal(saved.schema, 1);
  assert.deepEqual(saved.files.map(({ target }) => target), updated);
  for (const item of saved.files) {
    if (Object.hasOwn(old, item.target)) await expectFiles(backup, { [item.backup]: old[item.target] });
    else assert.equal(item.backup, null);
  }
  assert.deepEqual(await readdir(path.join(root, 'Backups')), [path.basename(backup)]);
  assert.ok(!(await readdir(backup)).some((file) => file.startsWith('pending-')));
});

test('installs package defaults when absent and only updates game scripts that exist', async (t) => {
  const { root, stage } = await fixture(t);
  await put(root, { [game + 'zonem.script']: 'existing addon' });
  const files = {
    [payload + 'zonem.script']: 'new addon',
    [payload + 'zonem_render.script']: 'new renderer',
    'ZoneM-directory.json': 'shipped directory',
    'update-source.json': 'shipped update source',
  };
  await put(stage, files);
  const result = await swap(root, stage, Object.keys(files));
  assert.deepEqual(result.preserved, []);
  await expectFiles(root, { ...files, [game + 'zonem.script']: 'new addon' });
  await assert.rejects(readFile(path.join(root, game, 'zonem_render.script')), { code: 'ENOENT' });
});

test('rolls back binaries, installed game scripts, and new directories after replacement fails', async (t) => {
  const { root, stage } = await fixture(t);
  const old = {
    'ZoneM.exe': 'old launcher',
    [game + 'zonem.script']: 'old addon',
    'installer.mjs': 'old installer',
  };
  await put(root, old);
  const files = {
    'ZoneM.exe': 'new launcher',
    [payload + 'zonem.script']: 'new addon',
    'tools/new/tool.exe': 'new tool',
    'installer.mjs': 'new installer',
  };
  await put(stage, files);
  if (process.platform === 'win32') await chmod(path.join(stage, 'ZoneM.exe'), 0o444);
  const blocked = new Error('Installer file is in use');
  await assert.rejects(swap(root, stage, Object.keys(files), {
    async rename(from, to) {
      if (path.basename(to) === 'installer.mjs') {
        await expectFiles(root, {
          'ZoneM.exe': 'new launcher',
          [game + 'zonem.script']: 'new addon',
          'tools/new/tool.exe': 'new tool',
        });
        throw blocked;
      }
      await rename(from, to);
    },
  }), blocked);
  await expectFiles(root, old);
  await expectFiles(stage, files);
  assert.deepEqual((await readdir(root)).sort(), ['Backups', 'Game', 'ZoneM.exe', 'installer.mjs'].sort());
  const [backupName, ...remaining] = await readdir(path.join(root, 'Backups'));
  assert.deepEqual(remaining, []);
  const backup = path.join(root, 'Backups', backupName);
  const saved = await manifest(backup);
  for (const item of saved.files) {
    if (Object.hasOwn(old, item.target)) await expectFiles(backup, { [item.backup]: old[item.target] });
  }
});

test('rejects unsafe, conflicting and unrelated paths before making changes', async (t) => {
  const { root, stage, temp } = await fixture(t);
  await put(root, { 'ZoneM.exe': 'old launcher' });
  await put(stage, { 'ZoneM.exe': 'new launcher' });
  await put(temp, { 'outside.txt': 'outside' });
  const invalid = [
    ['../outside.txt'],
    ['payload/../ZoneM.exe'],
    ['payload\\temp.mjs'],
    ['C:/ZoneM.exe'],
    ['/ZoneM.exe'],
    ['payload//temp.mjs'],
    ['payload/temp.mjs:stream'],
    ['payload/temp\n.mjs'],
    ['payload/temp.mjs\n'],
    ['payload/CON .txt'],
    ['tools/temp.'],
    ['tools/temp '],
    ['tools/FILE~1.EXE'],
    ['Game/bin/AnomalyDX11.exe'],
    [game + 'zonem.script'],
    ['Servers/profile.json'],
    ['Backups/manifest.json'],
    ['other.exe'],
    ['payload/folder', 'payload/folder/file.mjs'],
    ['payload/FOLDER/a.mjs', 'payload/folder/b.mjs'],
    ['tools/file.txt', 'tools/FILE.txt'],
    ['ZoneM.exe', 'ZoneM.exe'],
  ];
  for (const files of invalid)
    await assert.rejects(swap(root, stage, files), /(?:Unsafe|Conflicting|Unrelated) launcher update path/);
  await assert.rejects(swap(root, stage, ['ZoneM.exe', 'installer.mjs']), /Update is missing installer.mjs/);
  await assert.rejects(swap(root, root, ['ZoneM.exe']), /staging directory overlaps/);
  await expectFiles(root, { 'ZoneM.exe': 'old launcher' });
  await expectFiles(temp, { 'outside.txt': 'outside' });
  assert.deepEqual(await readdir(root), ['ZoneM.exe']);
});

test('rejects junctions in destination, stage, game and backup directory paths', async (t) => {
  const { root, stage, temp } = await fixture(t);
  const outside = path.join(temp, 'external');
  await put(outside, {
    'test.exe': 'external tool',
    'gamedata/scripts/zonem.script': 'external script',
  });
  await put(stage, {
    'tools/test.exe': 'new tool',
    [payload + 'zonem.script']: 'new addon',
    'ZoneM.exe': 'new launcher',
  });
  await symlink(outside, path.join(root, 'tools'), 'junction');
  await assert.rejects(swap(root, stage, ['tools/test.exe']), /directory without links.*tools/);
  await symlink(outside, path.join(stage, 'licenses'), 'junction');
  await assert.rejects(swap(root, stage, ['licenses/test.exe']), /directory without links.*licenses/);
  await symlink(outside, path.join(root, 'Game'), 'junction');
  await assert.rejects(swap(root, stage, [payload + 'zonem.script']), /directory without links.*Game/);
  await symlink(outside, path.join(root, 'Backups'), 'junction');
  await assert.rejects(swap(root, stage, ['ZoneM.exe']), /directory without links.*Backups/);
  await expectFiles(outside, {
    'test.exe': 'external tool',
    'gamedata/scripts/zonem.script': 'external script',
  });
  assert.deepEqual((await readdir(outside)).sort(), ['gamedata', 'test.exe']);
});

test('rejects an existing link at a target file path', async (t) => {
  const { root, stage, temp } = await fixture(t);
  await put(temp, { 'outside.exe': 'external file' });
  await put(stage, { 'ZoneM.exe': 'new launcher' });
  try {
    await symlink(path.join(temp, 'outside.exe'), path.join(root, 'ZoneM.exe'), 'file');
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    await symlink(temp, path.join(root, 'ZoneM.exe'), 'junction');
  }
  await assert.rejects(swap(root, stage, ['ZoneM.exe']), /regular file without links/);
  await expectFiles(temp, { 'outside.exe': 'external file' });
});
