import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { checkSave, exerciseCapacity, preflight, seedCharacters } from '../harness/zone-capacity.mjs';
import { startServer } from '../src/server.mjs';
import { createZones } from '../src/zones.mjs';

const levels = ['l01_escape', 'l02_garbage', 'l03_agroprom'];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-capacity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

function workerFixture(root) {
  const starts = [];
  const stops = [];
  const current = new Map();
  const active = new Set();
  const zones = createZones({ enabled: levels, maxResident: 2, start(level) {
    starts.push(level);
    active.add(level);
    assert.ok(active.size <= 2, 'fixture manager exceeded capacity');
    const game = join(root, level);
    const data = join(game, 'appdata');
    const lock = join(game, '.zonem-host.lock');
    const mailbox = join(data, 'zonem', 'population-out.txt');
    const log = join(root, 'logs', 'server.log');
    write(lock, '');
    mkdirSync(dirname(log), { recursive: true });
    appendFileSync(log, 'Anomaly ready in ' + level + '\n');
    let seq = 0;
    const publish = () => {
      write(mailbox + '.new', ++seq + '\nn e1_saved 0 0 0 0 1 s stalker actors/test.ogf -\nEND\n');
      renameSync(mailbox + '.new', mailbox);
    };
    publish();
    const timer = setInterval(publish, 25);
    return {
      simulation: { ready: () => true, leave() {} },
      async stop() {
        clearInterval(timer);
        stops.push(level);
        const previous = current.get(level);
        const stem = 'zonem_' + level + '_' + randomUUID().replaceAll('-', '');
        const save = Buffer.from('Fixture save ' + stem);
        const dir = join(data, 'zonem_saves');
        write(join(dir, stem + '.scop'), save);
        const record = { version: 1, level, stem, size: save.length, companion: null,
          sha256: createHash('sha256').update(save).digest('hex') };
        write(join(dir, 'zonem-' + level + '.json'), JSON.stringify({ ...record, previous }));
        write(join(data, 'zonem', 'worker-saved.txt'), stem + ' native\n');
        current.set(level, record);
        unlinkSync(lock);
        active.delete(level);
      },
    };
  } });
  return { zones, starts, stops, active };
}

test('capacity exercise uses real TCP joins, pinned occupancy, evictions and resumed checkpoints', async t => {
  const root = fixture(t);
  const database = join(root, 'data', 'world.sqlite');
  const poses = Object.fromEntries(levels.map((level, i) => [level, { level, x: i, y: 0, z: 0, yaw: 0 }]));
  const seed = seedCharacters(database, poses);
  const { zones, starts, stops, active } = workerFixture(root);
  await zones.ensure(levels[0]);
  let server;
  const report = { phases: [] };
  try {
    server = await startServer({
      host: '127.0.0.1', port: 0, dbPath: database, playtest: true,
      zones, simulation: zones.simulation, accounts: seed.accounts,
    });
    const { aSave, gSave2 } = await exerciseCapacity({ server }, root, seed, report, { timeout: 2500 });
    assert.deepEqual(starts, [levels[0], levels[1], levels[2], levels[1], levels[2]]);
    assert.deepEqual(stops, [levels[1], levels[2], levels[1]]);
    assert.equal(report.phases[3].rejection, 'ZONE_UNAVAILABLE');
    assert.equal(report.phases[6].resumed.matchingEntities, 1);
    assert.equal(report.phases[7].resumed.matchingEntities, 1);
    assert.equal(JSON.stringify(report).includes(seed.accounts.keeper), false);
    assert.equal(gSave2.level, levels[1]);

    await server.close();
    await zones.stop();
    assert.equal(active.size, 0);
    const agropromSave = await checkSave(root, levels[2], aSave);
    assert.equal(agropromSave.previous.stem, aSave.stem);
    const checkpoint = join(root, levels[2], 'appdata', 'zonem_saves', agropromSave.stem + '.scop');
    // Keep the expected length so the test exercises the checksum.
    writeFileSync(checkpoint, Buffer.alloc(agropromSave.size));
    await assert.rejects(checkSave(root, levels[2], aSave), /checksum failed/);
  } finally {
    await server?.close();
    await zones.stop();
  }
});

test('preflight refuses an existing run root and output beneath either input', t => {
  const parent = fixture(t);
  const source = join(parent, 'source');
  const portals = join(parent, 'portals');
  mkdirSync(source);
  mkdirSync(portals);
  assert.throws(() => preflight({ source, portals, root: source }), /root must be new/);
  for (const input of [source, portals])
    assert.throws(() => preflight({ source, portals, root: join(input, 'out') }), /outside both input trees/);
});
