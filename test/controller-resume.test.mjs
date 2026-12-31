import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:tls';
import test from 'node:test';
import { createCertificate } from '../dedicated/certificate.mjs';
import { createResumeMarker, parseResume, prepareGame, query, resumeScope, selectNativeResume } from '../launcher/controller.mjs';

const worldId = '3'.repeat(32);
const characterId = '23a9f84e-882a-4001-b9df-49f31cb2c1cd';
const request = { worldId, characterId, level: 'l01_escape' };
const scope = '1'.repeat(64);
const otherScope = '2'.repeat(64);
const base = 'zonem_player_' + worldId + '_' + characterId.replaceAll('-', '');
const slotName = (slot) => base + '_' + slot;
const welcome = (resume = request) => ({ resume, worldId, characterId, id: 'fixture', spawn: { level: resume.level } });
const digest = (bytes) => ({ bytes: Buffer.byteLength(bytes), sha256: createHash('sha256').update(bytes).digest('hex') });

async function fixture(t) {
  const game = await mkdtemp(join(tmpdir(), 'zonem-resume-test-'));
  t.after(() => rm(game, { recursive: true, force: true }));
  const saves = join(game, 'appdata', 'zonem_saves');
  await mkdir(saves, { recursive: true });
  await writeFile(join(game, 'fsgame.ltx'), '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop');
  return { game, saves };
}

async function writeSlot(saves, slot = 0, {
  save = 'native fixture bytes',
  script = null,
  owner = scope,
  character = request,
  active = true,
} = {}) {
  const name = join(saves, slotName(slot));
  await writeFile(name + '.scop', save);
  if (script !== null) await writeFile(name + '.scoc', script);
  await writeFile(name + '.json', JSON.stringify({
    schema: 1, scope: owner, ...character, slot, save: digest(save), script: script === null ? null : digest(script),
  }));
  if (active) await writeFile(join(saves, base + '.json'), JSON.stringify({ schema: 1, scope: owner, slot }));
  return name;
}

test('validates exact resume identifiers without accepting path, slot or level injection', () => {
  assert.deepEqual(parseResume(request), request);
  for (const update of [
    { path: 'arbitrary.scop' }, { slot: 1 }, { worldId: '../' + worldId }, { worldId: 'a'.repeat(31) + '\n' },
    { characterId: '../character.scop' }, { characterId: characterId.toUpperCase() }, { level: 'l01_escape/../../' },
  ]) assert.equal(parseResume({ ...request, ...update }), null);
});

test('resume scope binds pinned TLS, endpoint and the private or public credential', () => {
  const { cert } = createCertificate('127.0.0.1');
  const fingerprint = new X509Certificate(cert).fingerprint256;
  const config = { host: '127.0.0.1', port: 12005, secure: true, caPem: cert, id: 'fixture', token: 'a'.repeat(64) };
  const scoped = resumeScope(config, fingerprint);
  assert.match(scoped, /^[a-f0-9]{64}$/);
  assert.equal(resumeScope(config, fingerprint.replaceAll(':', '').toLowerCase()), scoped);
  assert.equal(resumeScope({ ...config, secure: false }, fingerprint), null);
  assert.equal(resumeScope(config, '00:00'), null);
  assert.notEqual(resumeScope({ ...config, port: 12006 }, fingerprint), scoped);
  assert.notEqual(resumeScope({ ...config, id: 'another' }, fingerprint), scoped);
  assert.notEqual(resumeScope({ ...config, token: 'b'.repeat(64) }, fingerprint), scoped);
  const identity = { id: 'zm_' + '1'.repeat(32), name: 'before' };
  assert.equal(resumeScope({ ...config, identity }, fingerprint),
    resumeScope({ ...config, identity: { ...identity, name: 'after' } }, fingerprint));
  assert.notEqual(resumeScope({ ...config, identity }, fingerprint), scoped);
});

test('selects only the matching active slot and constructs the stock Anomaly load argument', async (t) => {
  const { game, saves } = await fixture(t);
  await writeSlot(saves, 1, { script: 'matching native script state' });
  const verified = await selectNativeResume(game, scope, request);
  assert.deepEqual(verified, { ...request, scope, slot: 1, name: slotName(1) });
  assert.throws(() => prepareGame(game, { ...verified }), /was not verified/);
  const boot = prepareGame(game, verified);
  assert.ok(boot.args.includes('server(' + slotName(1) + '/single/alife/load)'));
  boot.restore();
  assert.equal(await selectNativeResume(game, otherScope, request), null);
  assert.equal(await selectNativeResume(game, scope, { ...request, level: 'l02_garbage' }), null);
});

test('corrupt or changed checkpoint fails closed and the other slot is not guessed', async (t) => {
  const { game, saves } = await fixture(t);
  await writeSlot(saves, 0);
  const active = await writeSlot(saves, 1, { script: 'script state' });
  const verified = await selectNativeResume(game, scope, request);
  await writeFile(active + '.scop', 'not the same bytes');
  assert.throws(() => prepareGame(game, verified), /Invalid native save file|checkpoint changed/i);
  assert.equal(await selectNativeResume(game, scope, request), null);
  await writeSlot(saves, 1, { script: 'script state' });
  await rm(active + '.scoc');
  assert.equal(await selectNativeResume(game, scope, request), null);
  await writeSlot(saves, 1);
  await writeFile(active + '.scoc', 'unexpected script state');
  assert.equal(await selectNativeResume(game, scope, request), null);
  const fresh = prepareGame(game);
  assert.ok(fresh.args.includes('server(all/single/alife/new)'));
  fresh.restore();
});

test('refuses redirected save directories and hard-linked native saves', async (t) => {
  const { game, saves } = await fixture(t);
  const active = await writeSlot(saves);
  const alias = join(game, 'another.scop');
  await link(active + '.scop', alias);
  assert.equal(await selectNativeResume(game, scope, request), null);
  await rm(alias);
  const outside = join(game, 'other-saves');
  await rename(saves, outside);
  await symlink(outside, saves, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await selectNativeResume(game, scope, request), null);
  assert.equal(createResumeMarker(game, scope, request, null).checkpoint(welcome()), null);
});

test('first opted-in welcome plans slot zero and a published slot flips the next plan', async (t) => {
  const { game, saves } = await fixture(t);
  const marker = createResumeMarker(game, scope, null, null, { playerId: 'fixture' });
  assert.equal(marker.checkpoint({ ...welcome(), resume: undefined }), null);
  assert.equal(marker.checkpoint({ ...welcome(), id: 'other-player' }), null);
  assert.deepEqual(marker.checkpoint(welcome()), { ...request, scope, slot: 0, name: slotName(0) });
  await writeSlot(saves);
  assert.deepEqual(marker.checkpoint(welcome(), 'l02_garbage'), {
    ...request, level: 'l02_garbage', scope, slot: 1, name: slotName(1),
  });
  const other = createResumeMarker(game, otherScope, request, null);
  assert.equal(other.checkpoint(welcome()), null);
  await writeSlot(saves, 1, { owner: otherScope, active: false });
  assert.equal(marker.checkpoint(welcome()), null);
});

test('loaded native character requires the same initial welcome and retains its identity on reconnect', async (t) => {
  const { game, saves } = await fixture(t);
  await writeSlot(saves);
  const loaded = await selectNativeResume(game, scope, request);
  const marker = createResumeMarker(game, scope, request, loaded, { playerId: 'fixture' });
  const garbage = { ...request, level: 'l02_garbage' };
  assert.equal(marker.acceptWelcome({ ...welcome(), resume: undefined }), null);
  assert.equal(marker.acceptWelcome(welcome(garbage)), null);
  assert.deepEqual(marker.acceptWelcome(welcome()), request);
  assert.deepEqual(marker.acceptWelcome(welcome(garbage)), garbage);
  assert.equal(marker.acceptWelcome({ ...welcome(), characterId: '8'.repeat(36) }), null);
});

test('authenticated check exposes opt-in for pinned private TLS invites without changing legacy callers', async (t) => {
  const { key, cert } = createCertificate('127.0.0.1');
  const manifest = { version: 1, engine: 'MT-2026.12.26', game: '1.5.3', api: 1, modules: [] };
  let announced = request;
  const server = createServer({ key, cert }, (socket) => {
    socket.on('error', () => {});
    socket.once('data', () => socket.end(JSON.stringify({
      type: 'ready', v: 1, build: 'resume-fixture', manifest, resume: announced,
    }) + '\n'));
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const config = {
    host: '127.0.0.1', port: server.address().port, secure: true, caPem: cert, id: 'fixture', token: 'a'.repeat(64),
  };
  assert.equal(await query(config, 'resume-fixture', true), undefined);
  const ready = await query(config, 'resume-fixture', true, { includeResume: true });
  assert.deepEqual(ready.resume, request);
  assert.match(ready.scope, /^[a-f0-9]{64}$/);
  announced = undefined;
  const first = await query(config, 'resume-fixture', true, { includeResume: true });
  assert.deepEqual(first, { packManifest: undefined, resume: null, scope: ready.scope });
  announced = { ...request, path: 'remote.scop' };
  const malformed = await query(config, 'resume-fixture', true, { includeResume: true });
  assert.deepEqual(malformed, { packManifest: undefined, resume: null, scope: null });
});
