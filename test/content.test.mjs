import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { contentVerifier, verifyContent } from '../launcher/content.mjs';

const executable = 'bin/AnomalyDX11.exe';
const library = 'bin/soft_oal.dll';
const archive = 'db/textures/textures.db0';
const smallArchive = 'db/configs/scripts.db0';
const cacheFile = '.zonem-content-cache.json';
const files = {
  [executable]: 'known executable',
  [library]: 'known library',
  'fsgame.ltx': 'known filesystem config',
  [archive]: 'known stock archive bytes',
  [smallArchive]: 'scripts',
};
const verifier = contentVerifier(Object.entries(files).map(([file, text]) => ({
  file, size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'),
})), { cacheThreshold: 14 });

async function fixture(t) {
  const parent = tmpdir();
  const root = await mkdtemp(join(parent, 'zonem content '));
  t.after(async () => {
    if (dirname(root) === parent) await rm(root, { force: true, recursive: true });
  });
  for (const [file, text] of Object.entries(files)) {
    const path = join(root, 'Game', file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  return root;
}

test('the packaged verifier checks the actual DX11 path and requires the pinned file size', async (t) => {
  const root = await fixture(t);
  await assert.rejects(verifyContent(root), /Game\/bin\/AnomalyDX11\.exe has the wrong size/);
  await rm(join(root, 'Game', executable));
  await assert.rejects(verifyContent(root), /Game\/bin\/AnomalyDX11\.exe is missing/);
});

test('expected content works without a cache and only large database checks are cached', async (t) => {
  const root = await fixture(t);
  const cache = join(root, cacheFile);
  await verifier(root, { cache: false });
  await assert.rejects(lstat(cache), { code: 'ENOENT' });
  await verifier(root);
  const stored = JSON.parse(await readFile(cache, 'utf8'));
  assert.deepEqual(Object.keys(stored.files), [archive]);
  const before = await lstat(cache, { bigint: true });
  await verifier(root);
  assert.equal((await lstat(cache, { bigint: true })).mtimeNs, before.mtimeNs);
  await writeFile(cache, 'invalid cache data');
  await verifier(root);
  assert.deepEqual(JSON.parse(await readFile(cache, 'utf8')), stored);
});

test('rechecks cached databases after same-size edits and restored modification times', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'Game', archive);
  await utimes(path, new Date(10000), new Date(10000));
  await verifier(root);
  await writeFile(path, files[archive].replace('known', 'other'));
  await utimes(path, new Date(10000), new Date(10000));
  await assert.rejects(verifier(root), /Game\/db\/textures\/textures\.db0 does not match the expected SHA-256/);
});

test('rejects binary changes, added runtime libraries and added game archives before launch', async (t) => {
  const root = await fixture(t);
  const game = join(root, 'Game');
  await verifier(root);
  for (const file of [executable, library, smallArchive]) {
    await writeFile(join(game, file), 'x'.repeat(files[file].length));
    await assert.rejects(verifier(root), (error) => error.message.startsWith(`Game/${file} does not match`));
    await writeFile(join(game, file), files[file]);
  }
  const newLibrary = join(game, 'bin', 'custom.DLL');
  await writeFile(newLibrary, 'extra');
  await assert.rejects(verifier(root), /Game\/bin\/custom\.DLL is an unexpected DLL/);
  await rm(newLibrary);
  await writeFile(join(game, 'db', 'mod.db0'), 'extra');
  await assert.rejects(verifier(root), /Game\/db\/mod\.db0 is an unexpected game archive/);
});

test('rejects a redirected game database directory', async (t) => {
  const root = await fixture(t);
  const game = join(root, 'Game');
  const target = join(game, 'db', 'cachedir');
  await symlink(join(game, 'bin'), target, 'junction');
  await assert.rejects(verifier(root), /Game\/db\/cachedir must be local stock content/);
});
