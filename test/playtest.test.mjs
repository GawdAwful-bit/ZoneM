import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { startServer } from '../src/server.mjs';
import { PLAYTEST, cordonSpawn } from '../src/world.mjs';
import { createCertificate } from '../dedicated/certificate.mjs';
import { connect } from '../client/session.mjs';
import { payloadFiles, profile, query, prepareGame } from '../launcher/controller.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

async function setup(t) {
  const { cert, key } = createCertificate('127.0.0.1');
  const token = randomBytes(32).toString('hex');
  const server = await startServer({
    port: 0,
    accounts: { scout: token },
    maxPlayers: 1,
    playtest: true,
    transport: { cert, key },
  });
  t.after(() => server.close());
  const invite = profile(
    JSON.stringify({ host: '127.0.0.1', port: server.port, secure: true, caPem: cert, id: 'scout', token }),
  );
  return { server, invite };
}
test('TLS browser rejects incompatible builds, wrong trust and invalid invites before launch', async (t) => {
  const { server, invite } = await setup(t);
  assert.equal((await query(invite, PLAYTEST)).joinable, true);
  assert.equal((await query(invite, 'old')).joinable, false);
  await assert.rejects(query({ ...invite, caPem: createCertificate('127.0.0.1').cert }, PLAYTEST));
  await assert.rejects(query({ ...invite, token: 'f'.repeat(64) }, PLAYTEST, true), /Invite rejected/);
  assert.throws(() => profile(JSON.stringify({ ...invite, host: 'example.org' })), /certificate/);
  await query(invite, PLAYTEST, true);
  assert.equal(server.stats().peakPlayers, 0);
});
test(
  'dedicated playtest enforces map, spawn and movement, resumes a disconnected identity',
  { timeout: 8000 },
  async (t) => {
    const { server, invite } = await setup(t);
    async function open(options = {}, level = 'l01_escape') {
      const first = Promise.withResolvers(),
        correction = Promise.withResolvers();
      const conn = connect(
        { ...invite, run: 'one', build: PLAYTEST, ...options },
        { level, x: 1, y: 2, z: 3, yaw: 0 },
        (m) => {
          if (m.type === 'correction') correction.resolve(m);
          first.resolve(m);
        },
        (e) => first.reject(e),
      );
      t.after(() => conn.close());
      return { conn, first: await first.promise, correction: correction.promise };
    }
    const wrong = await open({ build: 'stale' });
    assert.equal(wrong.first.code, 'INCOMPATIBLE');
    assert.equal((await open({}, 'wrong_map')).first.code, 'CORDON_ONLY');
    const { conn, first, correction } = await open();
    assert.deepEqual(first.spawn, cordonSpawn(0));
    assert.equal((await query(invite, PLAYTEST)).joinable, false);
    await assert.rejects(query(invite, PLAYTEST, true), /already connected/);
    const x = first.spawn.x + 0.5;
    conn.send({ ...first.spawn, type: 'move', seq: 1, x });
    conn.send({ ...first.spawn, type: 'move', seq: 2, x: x + 500 });
    assert.equal((await correction).pose.x, x);
    assert.equal((await correction).rejectedSeq, 2);
    conn.close();
    while (server.stats().online) await sleep(10);
    const resumed = await open();
    assert.equal(resumed.first.spawn.x, x);
    assert.equal(server.stats().moves, 1);
  },
);
test('playtest starts fresh without using old native saves and restores configuration', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'zonem-boot-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const settings = join(temp, 'gamedata/configs/axr_options.ltx');
  mkdirSync(join(temp, 'gamedata/configs'), { recursive: true });
  writeFileSync(settings, 'original');
  const layout = '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop';
  writeFileSync(join(temp, 'fsgame.ltx'), layout);
  const oldSave = join(temp, 'appdata/zonem_saves/zonem_player_old_0.scop');
  mkdirSync(join(oldSave, '..'), { recursive: true });
  writeFileSync(oldSave, 'old native save');
  const { args, restore } = prepareGame(temp);
  assert.doesNotMatch(readFileSync(join(temp, 'appdata/zonem-user.ltx'), 'utf8'), /texture_lod/);
  assert.deepEqual(args.slice(-3), ['-start', 'server(all/single/alife/new)', 'client(localhost)']);
  assert.ok(!payloadFiles.includes('client/checkpoint.mjs'));
  assert.ok(payloadFiles.includes('src/maps.mjs'));
  assert.match(readFileSync(join(temp, 'zonem-fs.ltx'), 'utf8'), /zonem_saves/);
  assert.equal(readFileSync(join(temp, 'fsgame.ltx'), 'utf8'), layout);
  assert.match(readFileSync(settings, 'utf8'), /rookie_village/);
  assert.doesNotMatch(readFileSync(settings, 'utf8'), /new_game_test/);
  assert.throws(() => prepareGame(temp), /previous session/);
  restore();
  assert.equal(readFileSync(settings, 'utf8'), 'original');
  assert.equal(readFileSync(oldSave, 'utf8'), 'old native save');
});
