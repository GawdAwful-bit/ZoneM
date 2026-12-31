import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { bundledEngineFile, pinClientEngine, readEngineBuildInput, stockBackupFile, withClientEngine } from '../launcher/client-engine.mjs';
import { customClientEngine, upstreamClientEngine } from '../launcher/content.mjs';

const upstream = Buffer.from('MZ stock fixture');
const custom = Buffer.from('MZ custom fixture');
const pin = (bytes) => ({ size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
const pins = { upstream: pin(upstream), custom: pin(custom) };
const noGame = async () => {};

async function fixture(t, imageBytes = upstream) {
  const root = await mkdtemp(join(tmpdir(), 'zonem-client-engine-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const bin = join(root, 'Game/bin');
  const exe = join(bin, 'AnomalyDX11.exe');
  const backup = join(bin, stockBackupFile);
  const payload = join(root, bundledEngineFile);
  await mkdir(bin, { recursive: true });
  await mkdir(dirname(payload), { recursive: true });
  await writeFile(exe, imageBytes);
  await writeFile(payload, custom);
  const run = (action = noGame, overrides = {}) => withClientEngine(root, root, pins, action,
    { assertIdle: noGame, ...overrides });
  return { root, bin, exe, backup, payload, run };
}

test('build only pins the packaged content copy and requires the exact supplied digest and license', async (t) => {
  const { root, payload } = await fixture(t);
  const license = join(root, 'LICENSE');
  await writeFile(license, 'Matching fixture license');
  const input = await readEngineBuildInput(payload, license, pins.custom.sha256.toUpperCase());
  assert.deepEqual(input.pin, pins.custom);
  assert.deepEqual(input.bytes, custom);
  assert.equal(input.license.toString(), 'Matching fixture license');
  await assert.rejects(readEngineBuildInput(payload, license, pins.upstream.sha256), /does not match/);
  await assert.rejects(readEngineBuildInput(payload, join(root, 'missing'), pins.custom.sha256), /license/);
  const source = await readFile(new URL('../launcher/content.mjs', import.meta.url), 'utf8');
  const packaged = pinClientEngine(source, input.pin);
  assert.equal(packaged.replace(`Object.freeze(${JSON.stringify(input.pin)})`, 'null'), source);
  assert.equal(customClientEngine, null);
  assert.equal(upstreamClientEngine.file, 'bin/AnomalyDX11.exe');
  assert.throws(() => pinClientEngine(packaged, input.pin), /single packaged/);
});

test('replaces exact stock, retains independent rollback bytes, and accepts the same custom image again', async (t) => {
  const { root, bin, exe, backup, run } = await fixture(t);
  const other = join(bin, 'another.bin');
  await writeFile(other, 'unchanged');
  let checked = 0;
  await run(async () => {
    assert.deepEqual(await readFile(exe), custom);
    assert.deepEqual(await readFile(backup), upstream);
    await assert.rejects(run(), /already in use/);
  }, { verifyStock: async () => { checked++; assert.deepEqual(await readFile(exe), upstream); } });
  await run(noGame, { verifyStock: () => assert.fail('already-matching must not need stock validation') });
  assert.equal(checked, 1);
  assert.equal(await readFile(other, 'utf8'), 'unchanged');
  assert.deepEqual((await readdir(bin)).sort(), ['AnomalyDX11.exe', stockBackupFile, 'another.bin'].sort());
  assert.deepEqual(await readdir(join(root, 'Game')), ['bin']);
});

test('accepts already-matching images without a fabricated stock backup', async (t) => {
  const { run, backup } = await fixture(t, custom);
  await run();
  await assert.rejects(readFile(backup), { code: 'ENOENT' });
});

test('refuses unknown images, recognized stock with altered surroundings, and corrupted payloads or backups', async (t) => {
  const unknown = Buffer.from('MZ unknown other build');
  const { run, exe, backup, payload } = await fixture(t, unknown);
  await assert.rejects(run(), /Unsupported/);
  assert.deepEqual(await readFile(exe), unknown);
  await writeFile(exe, upstream);
  await assert.rejects(run(noGame, { verifyStock: () => { throw Error('Unexpected DLL'); } }), /Unexpected DLL/);
  await assert.rejects(readFile(backup), { code: 'ENOENT' });
  await writeFile(payload, unknown);
  await assert.rejects(run(), /package pin/);
  await writeFile(payload, custom);
  await writeFile(backup, unknown);
  await assert.rejects(run(), /package pin/);
  assert.deepEqual(await readFile(exe), upstream);
  assert.deepEqual(await readFile(backup), unknown);
});

test('running and failed replacements leave the stock EXE intact and can retry', async (t) => {
  const { run, exe, backup, bin } = await fixture(t);
  await assert.rejects(run(noGame, { assertIdle: () => { throw Error('Anomaly running'); } }), /Anomaly running/);
  await assert.rejects(readFile(backup), { code: 'ENOENT' });
  let polls = 0;
  await assert.rejects(run(noGame, { assertIdle: (path) => { assert.equal(path, exe); if (++polls === 2) throw Error('Anomaly started'); } }), /Anomaly started/);
  await assert.rejects(run(noGame, { replace: () => { throw Error('Windows rename refused'); } }), /rename refused/);
  assert.deepEqual(await readFile(exe), upstream);
  assert.deepEqual(await readFile(backup), upstream);
  assert.equal((await readdir(bin)).length, 2);
  await run();
  assert.deepEqual(await readFile(exe), custom);
});

test('rejects post-replacement drift before launching and retains verified stock rollback bytes', async (t) => {
  const { run, backup } = await fixture(t);
  await assert.rejects(run(() => assert.fail('changed executable cannot reach launch'), {
    replace: async (from, to) => { await rename(from, to); await writeFile(to, 'unexpected installed bytes'); },
  }), /package pin/);
  assert.deepEqual(await readFile(backup), upstream);
});

test('refuses hard-linked executables and a junction to another Game', async (t) => {
  const { root, run, exe } = await fixture(t);
  const other = join(root, 'untouched.exe');
  try { await link(exe, other); }
  catch (error) {
    if (['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(error.code)) { t.skip('Fixture filesystem lacks hard links'); return; }
    throw error;
  }
  await assert.rejects(run(), /unlinked executable/);
  const original = join(root, 'OtherGame');
  await rename(join(root, 'Game'), original);
  await symlink(original, join(root, 'Game'), 'junction');
  await assert.rejects(run(), /directory without links/);
  assert.deepEqual(await readFile(other), upstream);
});
