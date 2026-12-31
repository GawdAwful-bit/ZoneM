import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { destination, enteringChanger } from '../src/travel.mjs';
import { startServer } from '../src/server.mjs';
import { connect } from '../client/session.mjs';
import { openWorld } from '../src/persistence.mjs';
import { PLAYTEST, cordonSpawn } from '../src/world.mjs';
import { createZones } from '../src/zones.mjs';

const cordon = 'l01_escape',
  garbage = 'l02_garbage';
const gate = { level: cordon, x: 27.5, y: 16.5, z: 681.5, yaw: 0 };

test('server resolves both stock crossings in both directions and rejects unrelated locations', () => {
  for (const pose of [gate, { ...gate, x: -166.18, y: 1.1, z: 388.7 }]) {
    const there = destination(pose, garbage);
    assert.equal(there.level, garbage);
    assert.equal(destination(there, cordon).level, cordon);
    assert.equal(Math.sign(there.x), Math.sign(pose.x));
  }
  assert.equal(destination(cordonSpawn(0), garbage), undefined);
  assert.equal(destination(gate, cordon), undefined);
  assert.equal(destination(gate, 'unknown'), undefined);
});

test(
  'one socket changes maps, failed startup rolls back, a saved join resumes the same character',
  { timeout: 10000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'zonem-travel-'));
    const dbPath = join(root, 'test.sqlite');
    const db = new DatabaseSync(dbPath);
    const world = openWorld(db);
    const id = 'scout',
      characterId = world.character(id).id;
    world.checkpoint([{ characterId, pose: { id, ...gate } }]);
    const token = randomBytes(32).toString('hex');
    let attempts = 0;
    const zones = createZones({
      async start(level) {
        if (level === garbage && ++attempts === 1) throw Error('worker offline');
        return { simulation: { ready: () => true, leave() {} }, stop: async () => {} };
      },
    });
    let settled=0;
    const host = await startServer({ playtest: true, port: 0, dbPath, zones, accounts: { scout: token },
      portals:{destination,enteringChanger},
      settleArrival(target) {
        assert.equal(attempts,2);
        assert.deepEqual(target,destination(gate,garbage));
        settled++;
        return {...target,y:target.y+0.06};
      },
    });
    let session;
    t.after(async () => {
      session?.close();
      await host.close();
      await zones.stop();
      db.close();
      rmSync(root, { recursive: true, force: true });
    });
    const messages = [];
    let error;
    function login() {
      session = connect(
        { id, port: host.port, token, build: PLAYTEST },
        gate,
        (m) => messages.push(m),
        (e) => (error = e),
      );
    }
    async function next(type) {
      for (;;) {
        t.signal.throwIfAborted();
        if (error) throw error;
        const msg = messages.shift();
        if (msg?.type === 'error') assert.fail(msg.code);
        if (msg?.type === type) return msg;
        if (!msg) await sleep(5);
      }
    }
    login();
    assert.equal((await next('welcome')).characterId, characterId);
    session.send({ type: 'travel', level: garbage });
    assert.equal((await next('zone')).accepted, false);
    assert.equal(world.character(id).spawn.level, cordon);
    session.send({ type: 'travel', level: garbage, x: 1000, y: 1000, z: 1000 });
    const transfer = await next('zone');
    assert.equal(transfer.accepted, true);
    assert.equal(transfer.spawn.x, destination(gate, garbage).x);
    assert.equal(settled,1);
    assert.equal(transfer.spawn.y,destination(gate,garbage).y+0.06);
    assert.equal(world.character(id).spawn.y,transfer.spawn.y);
    assert.equal(world.character(id).spawn.level, garbage);
    assert.equal((await next('state')).players[0].level, garbage);
    session.close();
    while (host.stats().online) await sleep(10);
    login();
    const restored = await next('welcome');
    assert.equal(restored.spawn.level, garbage);
    assert.equal(restored.spawn.y,transfer.spawn.y);
    assert.equal(restored.characterId, characterId);
    assert.equal(attempts, 2);
  },
);
