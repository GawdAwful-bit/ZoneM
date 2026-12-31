import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, link, lstat, mkdir, mkdtemp, open, readFile, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  checkWelcomePacks, installLocalPacks, installPacks, PACK_LIMITS, resolvePackManifest,
  sessionPackManifest, verifyPackAsset,
} from '../launcher/packs.mjs';
import { payloadFiles, query } from '../launcher/controller.mjs';

function dds() {
  const buffer = Buffer.alloc(136);
  buffer.write('DDS ');
  for (const [offset, value] of [[4, 124], [8, 0x1007], [12, 4], [16, 4], [76, 32], [80, 4], [108, 0x1000]])
    buffer.writeUInt32LE(value, offset);
  buffer.write('DXT1', 84);
  return buffer;
}

function oggPage(flags, index, packets) {
  const header = Buffer.alloc(27 + packets.length);
  header.write('OggS');
  header[5] = flags;
  header.writeUInt32LE(42, 14);
  header.writeUInt32LE(index, 18);
  header[26] = packets.length;
  for (let i = 0; i < packets.length; i++) header[27 + i] = packets[i].length;
  const page = Buffer.concat([header, ...packets]);
  let crc = 0;
  for (const byte of page) {
    crc ^= byte << 24;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  }
  page.writeUInt32LE(crc >>> 0, 22);
  return page;
}

function ogg() {
  const id = Buffer.alloc(30);
  id[0] = 1;
  id.write('vorbis', 1);
  id[11] = 1;
  id.writeUInt32LE(48000, 12);
  id[28] = 0x86;
  id[29] = 1;
  const comment = Buffer.alloc(16);
  comment[0] = 3;
  comment.write('vorbis', 1);
  comment[15] = 1;
  const setup = Buffer.from([5, ...Buffer.from('vorbis'), 0]);
  return Buffer.concat([oggPage(2, 0, [id]), oggPage(0, 1, [comment, setup]), oggPage(4, 2, [Buffer.from([0])])]);
}

const ref = (id, version = '1.0.0') => ({ id, version });
const asset = (path, buffer) => ({ path, bytes: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') });
const pack = (id, assets = [], requires = [], version = '1.0.0') => ({ id, version, requires, assets });
const manifest = (packs, roots = [ref(packs[0].id, packs[0].version)]) => JSON.stringify({ schema: 1, roots, packs });
const texture = dds();
const sound = ogg();
const decal = asset('textures/field/decal.dds', texture);
const wind = asset('sounds/wind.ogg', sound);

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'zonem-packs-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const game = join(root, 'Game');
  await mkdir(game);
  return { root, game };
}

test('selects exact transitive versions once, dependencies first', () => {
  const packs = [pack('main', [], [ref('left'), ref('right')]), pack('unused'),
    pack('left', [], [ref('common')]), pack('right', [], [ref('common')]),
    pack('common', [decal]), pack('common', [], [], '2.0.0')];
  const plan = resolvePackManifest(Buffer.from(manifest(packs)));
  assert.deepEqual(plan.map(({ id, version }) => [id, version]), [
    ['common', '1.0.0'], ['left', '1.0.0'], ['right', '1.0.0'], ['main', '1.0.0'],
  ]);
  assert.ok(Object.isFrozen(plan[0].assets[0]));
});

test('rejects invalid dependency graph, unknown fields and excess budgets', () => {
  assert.throws(() => resolvePackManifest(manifest([pack('a', [], [ref('b')])])), /missing/);
  assert.throws(() => resolvePackManifest(manifest([pack('a', [], [ref('b')]), pack('b', [], [ref('a')])])), /cycle/);
  assert.throws(() => resolvePackManifest(manifest([
    pack('a', [], [ref('b'), ref('b', '2.0.0')]), pack('b'), pack('b', [], [], '2.0.0'),
  ])), /Conflicting/);
  assert.throws(() => resolvePackManifest(manifest([pack('a'), pack('a')])), /Duplicate pack/);
  assert.throws(() => resolvePackManifest(manifest([pack('a', [decal, decal])])), /Duplicate pack asset/);
  assert.throws(() => resolvePackManifest(manifest([pack('a', [{ ...decal, url: 'https://example.invalid/script' }])])), /fields/);
  assert.throws(() => resolvePackManifest(' '.repeat(PACK_LIMITS.manifestBytes + 1)), /too large/);
  const large = { ...decal, bytes: PACK_LIMITS.assetBytes };
  assert.throws(() => resolvePackManifest(manifest([pack('a', Array.from({ length: 5 }, (_, i) => ({
    ...large, path: 'textures/decal' + i + '.dds',
  })))])), /budget/);
});

test('rejects scripts, other file types and ambiguous Windows paths', () => {
  for (const path of [
    'scripts/script.script', 'textures/test.lua', 'sounds/test.dll', 'textures/../decal.dds',
    'textures\\decal.dds', 'textures//decal.dds', 'textures/CON.dds', 'textures/com1/decal.dds',
    'textures/decal.dds:script', 'textures/a \n/decal.dds', 'textures/field\n/decal.dds',
    '/textures/decal.dds', 'textures/.hidden.dds', 'textures/decal.DDS', 'textures/a/b/c/d/decal.dds',
    'sounds/decal.dds', 'textures/pack.zip', 'textures/field/decal.dds.',
  ]) assert.throws(() => resolvePackManifest(manifest([pack('a', [{ ...decal, path }])])), /asset path/, path);
  for (const id of ['nul', 'lpt1', 'a\n', '../server', 'a:stream', 'a~1']) {
    assert.throws(() => resolvePackManifest(manifest([pack(id)])), /reference/, id);
  }
  assert.throws(() => resolvePackManifest(manifest([pack('a', [], [], '1.0.0\n')])), /reference/);
});

test('requires byte integrity and compatible format framing', () => {
  assert.deepEqual(verifyPackAsset(decal, texture), texture);
  assert.deepEqual(verifyPackAsset(wind, sound), sound);
  assert.throws(() => verifyPackAsset(decal, texture.subarray(1)), /size mismatch/);
  assert.throws(() => verifyPackAsset(decal, Buffer.alloc(texture.length)), /SHA-256 mismatch/);
  const fake = Buffer.from('return function() end');
  assert.throws(() => verifyPackAsset(asset('textures/fake.dds', fake), fake), /format/);
  const trailing = Buffer.concat([texture, fake]);
  assert.throws(() => verifyPackAsset(asset('textures/trailing.dds', trailing), trailing), /format/);
  const damaged = Buffer.from(sound);
  damaged[damaged.length - 1] ^= 2;
  assert.throws(() => verifyPackAsset(asset('sounds/damaged.ogg', damaged), damaged), /format/);
});

test('installs only namespaced data and cleans up idempotently', async (t) => {
  const { game } = await workspace(t);
  const textures = join(game, 'gamedata', 'textures');
  await mkdir(textures, { recursive: true });
  const stock = join(textures, 'decal.dds');
  await writeFile(stock, 'stock value');
  const requested = [];
  const installation = await installPacks(game, manifest([
    pack('main', [wind], [ref('common')]), pack('common', [decal]),
  ]), (entry) => {
    requested.push(entry);
    assert.ok(Object.isFrozen(entry));
    return entry.id === 'main' ? sound : texture;
  });
  assert.deepEqual(requested.map(({ id, path }) => [id, path]), [['common', decal.path], ['main', wind.path]]);
  assert.deepEqual(installation.assets.map(({ resource }) => resource), [
    'textures/zonem_packs/common/field/decal.dds', 'sounds/zonem_packs/main/wind.ogg',
  ]);
  assert.deepEqual(await readFile(join(game, 'gamedata', installation.assets[0].resource)), texture);
  assert.deepEqual(await readFile(join(game, 'gamedata', installation.assets[1].resource)), sound);
  await Promise.all([installation.cleanup(), installation.cleanup()]);
  await installation.cleanup();
  await assert.rejects(lstat(join(textures, 'zonem_packs')), { code: 'ENOENT' });
  assert.equal(await readFile(stock, 'utf8'), 'stock value');
});

test('a wrong asset leaves the game untouched, even after an earlier valid download', async (t) => {
  const { game } = await workspace(t);
  await assert.rejects(installPacks(game, manifest([pack('main', [decal, wind])]), ({ path }) =>
    path === decal.path ? texture : Buffer.alloc(sound.length)), /SHA-256 mismatch/);
  await assert.rejects(lstat(join(game, 'gamedata')), { code: 'ENOENT' });
});

test('existing pack destination is kept and earlier installations in the same call roll back', async (t) => {
  const { game } = await workspace(t);
  const parent = join(game, 'gamedata', 'textures', 'zonem_packs');
  const existing = join(parent, 'main');
  await mkdir(existing, { recursive: true });
  await writeFile(join(existing, 'keep.txt'), 'existing');
  await assert.rejects(installPacks(game, manifest([
    pack('main', [decal], [ref('common')]), pack('common', [decal]),
  ]), () => texture), /already exists/);
  assert.equal(await readFile(join(existing, 'keep.txt'), 'utf8'), 'existing');
  await assert.rejects(lstat(join(parent, 'common')), { code: 'ENOENT' });
});

async function failSoundWrite(t, root, replacement) {
  const handle = await open(join(root, 'test-handle'), 'wx');
  const prototype = Object.getPrototypeOf(handle);
  const write = prototype.writeFile;
  await handle.close();
  t.mock.method(prototype, 'writeFile', async function (bytes, ...args) {
    if (!Buffer.isBuffer(bytes) || !bytes.equals(sound)) return write.call(this, bytes, ...args);
    await write.call(this, replacement ?? bytes.subarray(0, 9), ...args);
    throw Object.assign(new Error('Injected pack write failure'), { code: 'EIO' });
  });
}

test('rollback removes a verified partial write and earlier assets', async (t) => {
  const { root, game } = await workspace(t);
  await failSoundWrite(t, root);
  await assert.rejects(installPacks(game, manifest([pack('main', [decal, wind])]),
    ({ path }) => path === decal.path ? texture : sound), { code: 'EIO' });
  await assert.rejects(lstat(join(game, 'gamedata')), { code: 'ENOENT' });
});

test('rollback leaves a changed partial file and reports its path while removing earlier assets', async (t) => {
  const { root, game } = await workspace(t);
  const edit = Buffer.from('local edit');
  await failSoundWrite(t, root, edit);
  await assert.rejects(installPacks(game, manifest([pack('main', [decal, wind])]),
    ({ path }) => path === decal.path ? texture : sound), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors[0].code, 'EIO');
    assert.match(error.message, /Game\/gamedata\/sounds\/zonem_packs\/main\/wind\.ogg/);
    return true;
  });
  assert.deepEqual(await readFile(join(game, 'gamedata/sounds/zonem_packs/main/wind.ogg')), edit);
  await assert.rejects(lstat(join(game, 'gamedata/textures')), { code: 'ENOENT' });
});

test('rejects linked game descendants and never writes through a junction', async (t) => {
  const { root, game } = await workspace(t);
  const external = join(root, 'unrelated');
  await mkdir(external);
  await symlink(external, join(game, 'gamedata'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(installPacks(game, manifest([pack('main', [decal])]), () => texture), /without links/);
  await assert.rejects(lstat(join(external, 'textures')), { code: 'ENOENT' });
});

test('cleanup preserves changed and replaced files and still retires owned assets', async (t) => {
  const { root, game } = await workspace(t);
  const other = asset('textures/other.dds', texture);
  const result = await installPacks(game, manifest([pack('main', [decal, other, wind])]), ({ path }) =>
    path === wind.path ? sound : texture);
  const [modified, replaced, untouched] = result.assets.map(({ resource }) => join(game, 'gamedata', resource));
  await writeFile(modified, 'a local edit');
  await rename(replaced, join(root, 'original.dds'));
  await writeFile(replaced, texture);
  await assert.rejects(result.cleanup(), AggregateError);
  assert.equal(await readFile(modified, 'utf8'), 'a local edit');
  assert.deepEqual(await readFile(replaced), texture);
  await assert.rejects(lstat(untouched), { code: 'ENOENT' });
  await rm(modified);
  await rm(replaced);
  await result.cleanup();
});

test('cleanup refuses a replaced directory link without following it', async (t) => {
  const { root, game } = await workspace(t);
  const result = await installPacks(game, manifest([pack('main', [decal])]), () => texture);
  const parent = join(game, 'gamedata', 'textures', 'zonem_packs');
  const external = join(root, 'moved');
  await rename(join(parent, 'main'), external);
  await symlink(external, join(parent, 'main'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(result.cleanup(), AggregateError);
  assert.deepEqual(await readFile(join(external, 'field', 'decal.dds')), texture);
});

test('cleanup refuses a replaced ordinary parent even if the original asset inode is moved back', async (t) => {
  const { root, game } = await workspace(t);
  const result = await installPacks(game, manifest([pack('main', [decal, wind])]),
    ({ path }) => path === decal.path ? texture : sound);
  const originalParent = join(game, 'gamedata', 'textures', 'zonem_packs', 'main');
  const movedParent = join(root, 'moved');
  await rename(originalParent, movedParent);
  await mkdir(originalParent);
  await rename(join(movedParent, 'field'), join(originalParent, 'field'));
  await assert.rejects(result.cleanup(), /Pack parent directory was replaced/);
  assert.deepEqual(await readFile(join(originalParent, 'field', 'decal.dds')), texture);
  await assert.rejects(lstat(join(game, 'gamedata/sounds/zonem_packs/main/wind.ogg')), { code: 'ENOENT' });

  // Restoring the original directory identity permits an explicit cleanup retry.
  await rename(join(originalParent, 'field'), join(movedParent, 'field'));
  await rmdir(originalParent);
  await rename(movedParent, originalParent);
  await result.cleanup();
  await assert.rejects(lstat(originalParent), { code: 'ENOENT' });
});

test('cleanup reports a pack asset that acquired an additional hard link', async (t) => {
  const { root, game } = await workspace(t);
  const result = await installPacks(game, manifest([pack('main', [decal])]), () => texture);
  const original = join(game, 'gamedata', result.assets[0].resource);
  const other = join(root, 'local-copy.dds');
  await link(original, other);
  await assert.rejects(result.cleanup(), /Pack asset changed/);
  assert.deepEqual(await readFile(original), texture);
  assert.deepEqual(await readFile(other), texture);
  await rm(other);
  await result.cleanup();
});

test('concurrent attempts cannot overwrite the same pack destination', async (t) => {
  const { game } = await workspace(t);
  await mkdir(join(game, 'gamedata', 'textures', 'zonem_packs'), { recursive: true });
  const input = manifest([pack('main', [decal])]);
  const attempts = await Promise.allSettled([
    installPacks(game, input, () => texture),
    installPacks(game, input, () => texture),
  ]);
  const winners = attempts.filter(({ status }) => status === 'fulfilled');
  assert.equal(winners.length, 1);
  assert.match(attempts.find(({ status }) => status === 'rejected').reason.message, /already exists/);
  assert.deepEqual(await readFile(join(game, 'gamedata', winners[0].value.assets[0].resource)), texture);
  await winners[0].value.cleanup();
});

const framePacks = (packs) => JSON.parse(manifest(packs));

test('ready and welcome pack manifests are optional, bounded, validated and consistent', () => {
  assert.equal(sessionPackManifest({}), undefined);
  assert.doesNotThrow(() => checkWelcomePacks(undefined, { type: 'welcome' }));
  for (const packs of [null, [], 'json', { schema: 1, roots: [], packs: [], junk: ' '.repeat(8192) }])
    assert.throws(() => sessionPackManifest({ packs }), /manifest/i);

  const packs = framePacks([pack('main', [decal])]);
  const expected = sessionPackManifest({ type: 'ready', packs });
  const reordered = {
    packs: [{
      requires: [], assets: [{ sha256: decal.sha256, bytes: decal.bytes, path: decal.path }],
      id: 'main', version: '1.0.0',
    }],
    roots: [{ version: '1.0.0', id: 'main' }],
    schema: 1,
  };
  assert.doesNotThrow(() => checkWelcomePacks(expected, { type: 'welcome', packs: reordered }));
  assert.throws(() => checkWelcomePacks(expected, { type: 'welcome' }), /changed its asset pack/);
  assert.throws(() => checkWelcomePacks(undefined, { type: 'welcome', packs }), /changed its asset pack/);
  reordered.packs[0].assets[0].sha256 = 'f'.repeat(64);
  assert.throws(() => checkWelcomePacks(expected, { type: 'welcome', packs: reordered }), /changed its asset pack/);
});

async function localAsset(root, id, entry, bytes) {
  const path = join(root, 'Packs', id, '1.0.0', entry.path);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, bytes);
  return path;
}

test('local packs read only the exact versioned cache and leave source assets intact', async (t) => {
  const { root, game } = await workspace(t);
  assert.equal(await installLocalPacks(join(root, 'missing'), undefined), undefined);
  const input = manifest([pack('main', [decal])]);
  await assert.rejects(installLocalPacks(root, input), /Missing local pack asset: Packs\/main\/1\.0\.0/);
  await assert.rejects(lstat(join(game, 'gamedata')), { code: 'ENOENT' });
  const path = await localAsset(root, 'main', decal, Buffer.alloc(texture.length));
  await assert.rejects(installLocalPacks(root, input), /SHA-256 mismatch/);
  await assert.rejects(lstat(join(game, 'gamedata')), { code: 'ENOENT' });
  await writeFile(path, texture);
  const installed = await installLocalPacks(root, input);
  assert.deepEqual(await readFile(join(game, 'gamedata', installed.assets[0].resource)), texture);
  await installed.cleanup();
  assert.deepEqual(await readFile(path), texture);
});

test('local pack cache never reads through a junction', async (t) => {
  const { root, game } = await workspace(t);
  const path = await localAsset(root, 'main', decal, texture);
  await rename(join(root, 'Packs'), join(root, 'outside-packs'));
  await symlink(join(root, 'outside-packs'), join(root, 'Packs'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(await readFile(path), texture);
  await assert.rejects(installLocalPacks(root, manifest([pack('main', [decal])])), /without links/);
  await assert.rejects(lstat(join(game, 'gamedata')), { code: 'ENOENT' });
});

const build = 'pack-test';
const engineManifest = { version: 1, engine: 'MT-2026.12.26', game: '1.5.3', api: 1, modules: [] };

async function probeServer(t, readyFields) {
  let checks = 0;
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.once('error', () => {});
    socket.setEncoding('utf8');
    let line = '';
    socket.on('data', (chunk) => {
      line += chunk;
      if (!line.includes('\n')) return;
      const request = JSON.parse(line.split('\n')[0]);
      if (request.type === 'check') checks++;
      const response = request.type === 'check'
        ? { type: 'ready', v: 1, build, manifest: engineManifest, ...readyFields }
        : { type: 'status', v: 1, build, online: 0, maxPlayers: 4, profiles: true, name: 'Pack test' };
      socket.end(JSON.stringify(response) + '\n');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((done) => server.close(done));
  });
  return {
    config: { host: '127.0.0.1', port: server.address().port, id: 'fixture', token: '0'.repeat(64) },
    get checks() { return checks; },
  };
}

test('controller reads packs only in authenticated ready and accepts replies above the legacy status bound', async (t) => {
  assert.ok(payloadFiles.includes('launcher/packs.mjs'));
  const packs = framePacks([pack('main', Array.from({ length: 42 }, (_, i) => ({
    ...decal, path: 'textures/field/exhibit-' + i + '.dds',
  })))]);
  assert.ok(Buffer.byteLength(JSON.stringify(packs)) > 4096);
  const withPacks = await probeServer(t, { packs });
  assert.equal((await query(withPacks.config, build)).joinable, true);
  assert.equal(withPacks.checks, 0);
  assert.equal(await query(withPacks.config, build, true), sessionPackManifest({ packs }));
  assert.equal(withPacks.checks, 1);
  const oldServer = await probeServer(t, {});
  assert.equal(await query(oldServer.config, build, true), undefined);
  const bad = await probeServer(t, { packs: { ...packs, schema: 2 } });
  await assert.rejects(query(bad.config, build, true), /schema/);
  const oversized = await probeServer(t, { packs: { ...packs, pad: 'a'.repeat(8192) } });
  await assert.rejects(query(oversized.config, build, true), /mismatch|too large/i);
});

test('play rejects missing local assets before game preparation and cleans packs on preparation failure', async (t) => {
  const { root, game } = await workspace(t);
  const ready = { packs: framePacks([pack('main', [decal])]) };
  const probe = await probeServer(t, ready);
  const source = new URL('../launcher/controller.mjs', import.meta.url);
  const target = join(root, 'controller.mjs');
  await copyFile(source, target);
  const stubs = {
    'launcher/browser.mjs': 'export const browser = () => ({ config: () => (' + JSON.stringify(probe.config) + '), record() {} });',
    'launcher/content.mjs': 'export async function verifyContent() {}',
    'client/bridge.mjs': [
      'export function startBridge(_dir, config, hooks) {',
      '  if (Object.hasOwn(hooks, "resume") || Object.hasOwn(config, "resume")) throw Error("legacy resume reached bridge");',
      '  hooks.onEvent({ type: "welcome", id: "fixture", spawn: { level: "l02_garbage" } });',
      '  throw Error("fixture stopped before game spawn");',
      '}',
    ].join('\n'),
    'src/world.mjs': 'export const PLAYTEST = ' + JSON.stringify(build) + ';',
  };
  for (const [name, contents] of Object.entries(stubs)) {
    const path = join(root, 'payload', name);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, contents);
  }
  await copyFile(new URL('../launcher/packs.mjs', import.meta.url), join(root, 'payload/launcher/packs.mjs'));
  for (const name of ['zonem.script', 'zonem_render.script', 'zonem_loot.script', 'zonem_admin.script', 'zonem_ui.script', 'zonem_menu.script', 'zonem_loadout.script']) {
    const relative = 'gamedata/scripts/' + name;
    for (const folder of [join(root, 'payload/client'), game]) {
      const path = join(folder, relative);
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, 'test placeholder only');
    }
  }
  const { play } = await import(pathToFileURL(target));
  await assert.rejects(play('net-fixture'), /Missing local pack asset/);
  await assert.rejects(lstat(join(game, 'appdata')), { code: 'ENOENT' });
  const original = await localAsset(root, 'main', decal, texture);
  await assert.rejects(play('net-fixture'), /fsgame\.ltx/);
  await assert.rejects(lstat(join(game, 'gamedata', 'textures')), { code: 'ENOENT' });
  assert.deepEqual(await readFile(original), texture);
  delete ready.packs;
  await assert.rejects(play('net-fixture'), /fsgame\.ltx/);
  await assert.rejects(lstat(join(game, 'gamedata', 'textures')), { code: 'ENOENT' });

  ready.resume = { worldId: 'legacy', characterId: 'legacy', level: 'l02_garbage' };
  await writeFile(join(game, 'fsgame.ltx'), '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop');
  const events = [];
  await assert.rejects(play('net-fixture', { onEvent: (event) => events.push(event) }), /fixture stopped before game spawn/);
  assert.deepEqual(events, [{ type: 'welcome', id: 'fixture', spawn: { level: 'l02_garbage' } }]);
  assert.equal(probe.checks, 4);
});

test('authenticated preflight ignores legacy native resume metadata', async (t) => {
  const ready = {
    packs: framePacks([pack('main', [decal])]),
    resume: { path: 'obsolete-client-save.scop', level: 'l02_garbage' },
  };
  const probe = await probeServer(t, ready);
  assert.equal(await query(probe.config, build, true), sessionPackManifest(ready));
  delete ready.packs;
  assert.equal(await query(probe.config, build, true), undefined);
});
