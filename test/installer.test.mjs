import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rename, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseArgs,
  verifyArchive,
  install,
  STOCK_SIZE,
  STOCK_MD5,
  MONOLITH_SHA256,
} from '../launcher/installer.mjs';

test('arguments require exactly one manual stock source', () => {
  assert.deepEqual(parseArgs(['--root', '.', '--archive', 'Anomaly.7z']), {
    root: path.resolve('.'),
    archive: path.resolve('Anomaly.7z'),
  });
  assert.equal(
    parseArgs(['--root', '.', '--existing', 'AnomalyLauncher.exe']).existing,
    path.resolve('AnomalyLauncher.exe'),
  );
  assert.throws(() => parseArgs(['--root', '.', '--root', '.']));
  assert.throws(() => parseArgs(['--archive', 'x']));
  assert.throws(() => parseArgs(['--root', '.']), /--archive.*--existing/);
  assert.throws(() => parseArgs(['--root', '.', '--archive', 'X', '--existing', 'Y']), /Choose one/);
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
  for (const name of ['zonem.script', 'zonem_render.script', 'zonem_loot.script', 'zonem_admin.script', 'zonem_ui.script', 'zonem_menu.script', 'zonem_loadout.script']) await writeFile(path.join(payload, name), name);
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
  for (const name of ['zonem.script', 'zonem_render.script', 'zonem_loot.script', 'zonem_admin.script', 'zonem_ui.script', 'zonem_menu.script', 'zonem_loadout.script']) await writeFile(path.join(payload, name), name);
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

test('insufficient space and interrupted Monolith download leave no partial game', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'zonem-installer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'payload/client/gamedata/scripts');
  await mkdir(scripts, { recursive: true });
  for (const name of ['zonem.script', 'zonem_render.script', 'zonem_loot.script', 'zonem_admin.script', 'zonem_ui.script', 'zonem_menu.script', 'zonem_loadout.script']) await writeFile(path.join(scripts, name), name);
  await assert.rejects(
    install({ root, archive: 'source.7z' }, { statfs: async () => ({ bavail: 24, bsize: 1024 ** 3 }) }),
    /25 GiB/,
  );
  await assert.rejects(
    install(
      { root, archive: 'source.7z' },
      {
        statfs: async () => ({ bavail: 25, bsize: 1024 ** 3 }),
        find7z: async () => '7z',
        verifyArchive: async () => {},
        run: async () => {},
        download: async (url, file) => {
          assert.match(url, /^https:\/\/github\.com\/themrdemonized\/xray-monolith\//);
          await writeFile(file, 'partial');
          throw Error('connection lost');
        },
      },
    ),
    /connection lost/,
  );
  assert.deepEqual(await readdir(root), ['payload']);
});

async function existingFixture(t) {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'zonem-existing-test-'));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = path.join(sandbox, 'ZoneM');
  const source = path.join(sandbox, 'Stock Anomaly');
  const monolith = path.join(sandbox, 'release.zip');
  const base = {
    'db/configs/configs.db0': 'stock configs',
    'db/configs/scripts.db0': 'stock scripts',
    'db/textures/textures.db1': 'stock textures',
    'bin/icuuc65.dll': 'stock runtime',
    'fsgame.ltx': 'stock filesystem config',
  };
  const ignored = {
    'AnomalyLauncher.exe': 'source launcher',
    'bin/AnomalyDX11.exe': 'source executable',
    'bin/dinput8.dll': 'foreign binary',
    'appdata/savedgames/player.scop': 'source save',
    'appdata/user.ltx': 'source settings',
    'gamedata/scripts/zonem.script': 'source script',
    'db/mods/00_modded_exes_gamedata.db0': 'source overlay',
    'db/patches/custom.db0': 'source mod',
    'db/configs/custom.db0': 'source archive',
  };
  for (const [file, content] of Object.entries({ ...base, ...ignored })) {
    const target = path.join(source, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  const payload = path.join(root, 'payload/client/gamedata/scripts');
  await mkdir(payload, { recursive: true });
  for (const name of ['zonem.script', 'zonem_render.script', 'zonem_loot.script', 'zonem_admin.script', 'zonem_ui.script', 'zonem_menu.script', 'zonem_loadout.script']) await writeFile(path.join(payload, name), name);
  await writeFile(monolith, 'release');
  const options = { root, existing: path.join(source, 'AnomalyLauncher.exe'), monolith };
  const deps = {
    stockFiles: Object.entries(base).map(([file, content]) => ({
      file,
      size: Buffer.byteLength(content),
      sha256: createHash('sha256').update(content).digest('hex'),
    })),
    statfs: async () => ({ bavail: 100, bsize: 1024 ** 3 }),
    find7z: async () => '7z',
    verifyArchive: async (file, kind) => assert.deepEqual([file, kind], [monolith, 'monolith']),
    run: async (command, args) => {
      assert.equal(command, '7z');
      assert.deepEqual(args.slice(0, 2), ['x', monolith]);
      const stage = args[2].slice(2);
      await mkdir(path.join(stage, 'db/mods'));
      await writeFile(path.join(stage, 'db/mods/00_modded_exes_gamedata.db0'), 'verified overlay');
      await writeFile(path.join(stage, 'bin/AnomalyDX11.exe'), 'verified executable');
    },
  };
  return { root, source, base, ignored, options, deps };
}

test('a custom payload replaces only the extracted Monolith EXE before publishing a copied Game', async (t) => {
  const { root, source, options, deps } = await existingFixture(t);
  const launcher = path.join(root, 'payload/launcher');
  const custom = 'MZ custom installer fixture';
  const pin = (text) => ({ size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') });
  await mkdir(launcher);
  await writeFile(path.join(launcher, 'content.mjs'),
    `export const customClientEngine = ${JSON.stringify(pin(custom))};\n` +
    `export const upstreamClientEngine = ${JSON.stringify(pin('verified executable'))};\n`);
  await writeFile(path.join(launcher, 'client-engine.exe'), custom);
  await writeFile(path.join(launcher, 'client-engine.mjs'),
    `import { withClientEngine as install } from ${JSON.stringify(new URL('../launcher/client-engine.mjs', import.meta.url).href)};\n` +
    `export const withClientEngine = (...args) => install(...args, { assertIdle: async () => {} });\n`);
  await install(options, deps);
  assert.equal(await readFile(path.join(root, 'Game/bin/AnomalyDX11.exe'), 'utf8'), custom);
  assert.equal(await readFile(path.join(root, 'Game/bin/AnomalyDX11.zonem-stock.bak'), 'utf8'), 'verified executable');
  assert.equal(await readFile(path.join(root, 'Game/db/mods/00_modded_exes_gamedata.db0'), 'utf8'), 'verified overlay');
  assert.equal(await readFile(path.join(source, 'bin/AnomalyDX11.exe'), 'utf8'), 'source executable');
});

test('retry after abrupt termination ignores stale staging and never merges partial content', async (t) => {
  const { root, options, deps } = await existingFixture(t);
  const interrupted = path.join(root, '.zonem-install-ABC123', 'Game', 'bin');
  await mkdir(interrupted, { recursive: true });
  const partial = path.join(interrupted, 'AnomalyDX11.exe');
  await writeFile(partial, 'partial');
  await install(options, deps);
  assert.equal(await readFile(partial, 'utf8'), 'partial');
  const game = path.join(root, 'Game', 'bin', 'AnomalyDX11.exe');
  assert.equal(await readFile(game, 'utf8'), 'verified executable');
  await assert.rejects(install(options, deps), /already exists/);
  assert.equal(await readFile(game, 'utf8'), 'verified executable');
});

for (const executable of ['AnomalyLauncher.exe', 'bin/AnomalyDX11.exe']) {
  test(`existing import from ${executable} creates an isolated game`, async (t) => {
    const { root, source, base, ignored, options, deps } = await existingFixture(t);
    await install({ ...options, existing: path.join(source, executable) }, deps);
    const game = path.join(root, 'Game');
    for (const [file, contents] of Object.entries({ ...base, ...ignored }))
      assert.equal(await readFile(path.join(source, file), 'utf8'), contents);
    for (const [file, contents] of Object.entries(base))
      assert.equal(await readFile(path.join(game, file), 'utf8'), contents);
    assert.deepEqual((await readdir(path.join(game, 'bin'))).sort(), ['AnomalyDX11.exe', 'icuuc65.dll']);
    assert.deepEqual(await readdir(path.join(game, 'db/configs')), ['configs.db0', 'scripts.db0']);
    assert.deepEqual(await readdir(path.join(game, 'db/patches')), []);
    assert.deepEqual(await readdir(path.join(game, 'appdata/savedgames')), []);
    assert.equal(await readFile(path.join(game, 'db/mods/00_modded_exes_gamedata.db0'), 'utf8'), 'verified overlay');
    assert.equal(await readFile(path.join(game, 'bin/AnomalyDX11.exe'), 'utf8'), 'verified executable');
    assert.equal(await readFile(path.join(game, 'gamedata/scripts/zonem.script'), 'utf8'), 'zonem.script');
    await writeFile(path.join(game, 'fsgame.ltx'), 'changed copy');
    assert.equal(await readFile(path.join(source, 'fsgame.ltx'), 'utf8'), base['fsgame.ltx']);
  });
}

test('existing importer rejects missing, resized or same-size modified stock files', async (t) => {
  const { root, source, base, options, deps } = await existingFixture(t);
  const failIfCalled = async () => assert.fail('Monolith should not be downloaded or extracted');
  const config = path.join(source, 'db/configs/scripts.db0');
  const runtime = path.join(source, 'bin/icuuc65.dll');
  const guarded = { ...deps, download: failIfCalled, verifyArchive: failIfCalled, run: failIfCalled };
  await rm(config);
  await assert.rejects(install(options, guarded), /stock file is missing.*scripts\.db0/);
  await writeFile(config, 'short');
  await assert.rejects(install(options, guarded), /size does not match.*scripts\.db0/);
  await writeFile(config, 'X'.repeat(base['db/configs/scripts.db0'].length));
  await assert.rejects(install(options, guarded), /SHA-256 does not match.*scripts\.db0/);
  await writeFile(config, base['db/configs/scripts.db0']);
  await writeFile(runtime, 'X'.repeat(base['bin/icuuc65.dll'].length));
  await assert.rejects(install(options, guarded), /SHA-256 does not match.*icuuc65\.dll/);
  assert.deepEqual(await readdir(root), ['payload']);
});

test('existing importer refuses linked input directories and destinations inside the source', async (t) => {
  const { root, source, options, deps } = await existingFixture(t);
  const sibling = path.join(path.dirname(source), 'linked stock');
  await symlink(source, sibling, 'junction');
  await assert.rejects(
    install({ ...options, existing: path.join(sibling, 'AnomalyLauncher.exe') }, deps),
    /regular directory without links/,
  );
  await assert.rejects(
    install({ ...options, existing: path.join(source, 'bin/icuuc65.dll') }, deps),
    /Select AnomalyLauncher\.exe/,
  );
  const inside = path.join(source, 'launcher');
  const payload = path.join(inside, 'payload/client/gamedata/scripts');
  await mkdir(payload, { recursive: true });
  for (const name of ['zonem.script', 'zonem_render.script', 'zonem_loot.script', 'zonem_admin.script', 'zonem_ui.script', 'zonem_menu.script', 'zonem_loadout.script']) await writeFile(path.join(payload, name), name);
  await assert.rejects(install({ ...options, root: inside }, deps), /outside the source/);
  const textures = path.join(source, 'db/textures');
  const externalTextures = path.join(path.dirname(source), 'external textures');
  await rename(textures, externalTextures);
  await symlink(externalTextures, textures, 'junction');
  await assert.rejects(install(options, deps), /regular directory without links.*textures/);
  assert.deepEqual(await readdir(root), ['payload']);
  assert.deepEqual(await readdir(inside), ['payload']);
});
