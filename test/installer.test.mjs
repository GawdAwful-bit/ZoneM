import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseArgs,
  findMirror,
  verifyArchive,
  install,
  STOCK_SIZE,
  STOCK_MD5,
  MONOLITH_SHA256,
} from '../launcher/installer.mjs';

test('arguments and official mirror validation', () => {
  assert.equal(parseArgs(['--root', '.']).root, path.resolve('.'));
  assert.throws(() => parseArgs(['--root', '.', '--root', '.']));
  assert.throws(() => parseArgs(['--archive', 'x']));
  assert.equal(
    findMirror('href="/downloads/mirror/277404/123/abc123"'),
    'https://www.moddb.com/downloads/mirror/277404/123/abc123',
  );
  assert.throws(() => findMirror('no mirror'), /--archive/);
});
test('archive verification checks published size and digests', async () => {
  const io = {
    stat: async () => ({ isFile: () => true, size: STOCK_SIZE }),
    digest: async (_, alg) => (alg === 'md5' ? STOCK_MD5 : MONOLITH_SHA256),
  };
  await verifyArchive('stock', 'stock', io);
  await verifyArchive('release', 'monolith', io);
  await assert.rejects(
    verifyArchive('stock', 'stock', { ...io, stat: async () => ({ isFile: () => true, size: 1 }) }),
    /does not match/,
  );
  await assert.rejects(verifyArchive('release', 'monolith', { ...io, digest: async () => 'bad' }), /SHA-256/);
});
test('mocked install stages both archives, preserves imports, and refuses an existing Game', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'zonem-installer-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const payload = path.join(root, 'payload/client/gamedata/scripts');
  await mkdir(payload, { recursive: true });
  for (const name of ['zonem.script', 'zonem_render.script']) await writeFile(path.join(payload, name), name);
  const archive = path.join(root, 'source.7z'),
    monolith = path.join(root, 'source.zip');
  await writeFile(archive, 'stock');
  await writeFile(monolith, 'release');
  const seen = [];
  const mock = {
    statfs: async () => ({ bavail: 100, bsize: 1024 ** 3 }),
    find7z: async () => '7z',
    verifyArchive: async (p, kind) => seen.push([p, kind]),
    run: async (_, args) => {
      const target = args.find((a) => a.startsWith('-o')).slice(2);
      if (args[1] === monolith) {
        await mkdir(path.join(target, 'db/mods'));
        await writeFile(path.join(target, 'db/mods/00_modded_exes_gamedata.db0'), 'overlay');
      }
      if (args[1] === archive) {
        await mkdir(path.join(target, 'bin'), { recursive: true });
        await mkdir(path.join(target, 'db'));
        await writeFile(path.join(target, 'bin/AnomalyDX11.exe'), 'exe');
        await writeFile(path.join(target, 'fsgame.ltx'), 'config');
      }
    },
  };
  await install({ root, archive, monolith }, mock);
  assert.deepEqual(
    seen.map((x) => x[1]),
    ['stock', 'monolith'],
  );
  assert.equal(await readFile(path.join(root, 'Game/gamedata/scripts/zonem.script'), 'utf8'), 'zonem.script');
  assert.equal(await readFile(archive, 'utf8'), 'stock');
  assert.equal(await readFile(monolith, 'utf8'), 'release');
  await assert.rejects(install({ root, archive, monolith }, mock), /already exists/);
  assert.ok(!(await readdir(root)).some((x) => x.startsWith('.zonem-install-')));
});
test('failed extraction cleans only its staging directory', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'zonem-installer-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const payload = path.join(root, 'payload/client/gamedata/scripts');
  await mkdir(payload, { recursive: true });
  for (const name of ['zonem.script', 'zonem_render.script']) await writeFile(path.join(payload, name), name);
  await writeFile(path.join(root, 'keep'), 'safe');
  await assert.rejects(
    install(
      { root, archive: 'external', monolith: 'external2' },
      {
        statfs: async () => ({ bavail: 100, bsize: 1024 ** 3 }),
        find7z: async () => '7z',
        verifyArchive: async () => {},
        run: async () => {
          throw new Error('extract failed');
        },
      },
    ),
    /extract failed/,
  );
  assert.equal(await readFile(path.join(root, 'keep'), 'utf8'), 'safe');
  assert.ok(!(await readdir(root)).some((x) => x.startsWith('.zonem-install-')));
});

test('insufficient space and interrupted automatic download leave no partial game', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'zonem-installer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'payload/client/gamedata/scripts');
  await mkdir(scripts, { recursive: true });
  for (const name of ['zonem.script', 'zonem_render.script']) await writeFile(path.join(scripts, name), name);
  await assert.rejects(
    install({ root }, { statfs: async () => ({ bavail: 34, bsize: 1024 ** 3 }) }),
    /35 GiB/,
  );
  await assert.rejects(
    install(
      { root },
      {
        statfs: async () => ({ bavail: 36, bsize: 1024 ** 3 }),
        find7z: async () => '7z',
        stockDownload: async (file) => {
          await writeFile(file, 'partial');
          throw Error('connection lost');
        },
      },
    ),
    /connection lost/,
  );
  assert.deepEqual(await readdir(root), ['payload']);
});
