import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import {
  classifyStaleRelease, createDriftMeasurements, minuteDrift, parseClockObservation, parseClockTarget,
  startClockServerWithoutListener, verifyRetiredClockEpoch,
} from '../harness/clock-drift-live.mjs';
import { createZones } from '../src/zones.mjs';

const epoch = '1'.repeat(29), old = '2'.repeat(29);
const cordon = 'l01_escape', garbage = 'l02_garbage';
const target = serial => `${epoch} ${serial} 0 w_clear1\n`;
const frame = (date = '-') => `clock-drift-v1 ${epoch} ${cordon} 4 1300 1439 5.4 ${date}\nEND\n`;

function fixture(t) {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, 'zonem-clock-drift-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(root)), parent);
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test('native observation and target framing reject stale, invalid and partial evidence', () => {
  assert.deepEqual(parseClockTarget(target(1)), { epoch, serial: 1, minute: 0, weather: 'w_clear1' });
  assert.equal(parseClockTarget(target(1).replace(' 0 ', ' 1440 ')), undefined);
  assert.equal(parseClockTarget(target(9007199254740992)), undefined);
  const date = '2024-02-29T23:59:00.123';
  assert.deepEqual(parseClockObservation(frame(date), epoch, cordon),
    { epoch, level: cordon, sequence: 4, nativeMs: 1300, minute: 1439, factor: 5.4, date });
  assert.equal(parseClockObservation(frame(), epoch, cordon).date, null);
  assert.equal(parseClockObservation(frame(), old, cordon), undefined);
  assert.equal(parseClockObservation(frame(), epoch, garbage), undefined);
  assert.equal(parseClockObservation(frame().replace('END\n', ''), epoch, cordon), undefined);
  assert.equal(parseClockObservation(frame(date.replace('2024', '2023')), epoch, cordon), undefined);
  assert.equal(minuteDrift(1, 1439), 2);
  assert.equal(minuteDrift(1439, 1), -2);
});

test('the optional Lua observer only reads stock time and emits bounded, level-scoped samples', async () => {
  const lua = await Lua.create();
  const observer = readFileSync(new URL('../harness/clock-drift-live.script', import.meta.url), 'utf8');
  try {
    await lua.doString(String.raw`
local map, now, precache, writes, latest = '${cordon}', 1000, 1, 0, ''
local files = {
  ['worker-level.txt'] = '${cordon}\n',
  ['worker-epoch.txt'] = '${epoch}\n',
}
function getFS()
  return { update_path = function(_, root, name)
    assert(root == '$app_data_root$' and string.sub(name, 1, 6) == 'zonem/')
    return string.sub(name, 7)
  end }
end
function io.open(name, mode)
  if mode == 'rb' then
    if not files[name] then return end
    return { read = function(_, n) return string.sub(files[name], 1, n) end, close = function() end }
  end
  assert(name == 'clock-drift-observation.txt' and mode == 'wb')
  return { write = function(_, ...)
    writes, latest = writes + 1, table.concat({...})
  end, close = function() end }
end
function time_global() return now end
function device() return { precache_frame = precache } end
db = {}
level = {
  name = function() return map end,
  get_time_hours = function() return 23 end,
  get_time_minutes = function() return 59 end,
  get_time_factor = function() return 5.4 end,
}
game = { get_game_time = function()
  assert(files['clock-drift-date.txt'] == 'yes\n')
  return { get = function() return 2024, 2, 29, 23, 59, 0, 123 end }
end }
local update
function RegisterScriptCallback(name, fn)
  assert(name == 'actor_on_update')
  update = fn
end
${observer}
on_game_start()
update()
assert(writes == 0)
db.actor = { alive = function() return true end }
now = 2000
update()
assert(writes == 0)
precache, map, now = 0, '${garbage}', 3000
update()
assert(writes == 0)
map, now = '${cordon}', 4000
update()
assert(writes == 1 and latest == 'clock-drift-v1 ${epoch} ${cordon} 1 4000 1439 5.4 -\nEND\n')
files['clock-drift-date.txt'], now = 'yes\n', 4500
update()
assert(writes == 1)
now = 5000
update()
assert(writes == 2 and latest == 'clock-drift-v1 ${epoch} ${cordon} 2 5000 1439 5.4 2024-02-29T23:59:00.123\nEND\n')
files['worker-epoch.txt'], now = '${epoch}0\n', 6000
update()
assert(writes == 2)
`);
  } finally { lua.global.close(); }
});

test('paired drift uses an identical production dispatch and keeps bounded history', () => {
  const m = createDriftMeasurements();
  m.setPhase('joined', 0);
  function sample(level, serial, tick, phase, date) {
    const after = level === cordon ? 1439 : 1;
    const sent = { level, serial, tick, epoch, phase, weather: 'w_clear1', minute: 0 };
    m.sent(sent);
    m.accept(sent, { gap: 1, after, weather: level === cordon ? 'w_clear1' : 'w_cloudy1', action: 'matched' },
      { date, atMs: tick * 2000 }, tick * 2000);
  }
  const one = m.tick(0, 1439);
  sample(cordon, 1, 1, one, '2024-02-29T23:59:00.123');
  const two = m.tick(2000, 0);
  sample(garbage, 1, 2, two, '2024-03-01T00:01:00.123');
  assert.equal(two.pair.count, 0);
  sample(garbage, 3, 1, one, '2024-03-01T00:01:00.123');
  assert.equal(two.pair.min, -2);
  assert.equal(two.dates.different, 1);
  assert.equal(two.worldAdvance, 1);
  for (let tick = 3; tick <= 55; tick++) {
    const phase = m.tick((tick - 1) * 2000, 0);
    sample(cordon, tick + 1, tick, phase, '2024-03-01T00:01:00.123');
    sample(garbage, tick + 2, tick, phase, '2024-03-01T00:01:00.123');
  }
  m.finish(110000);
  assert.equal(m.recent.length, 48);
  assert.equal(two.pair.count, 54);
  assert.equal(two.dates.same, 53);
  assert.equal(two.levels[garbage].weatherMismatch, 55);
  assert.equal(two.cadenceMs.min, 2000);
  assert.equal(two.levels[cordon].after.max, 1);
  assert.equal(two.levels[garbage].after.min, -1);
});

test('stale release requires an unchanged target and the same worker before and after its guard expires', () => {
  const evidence = {
    receipt: { serial: 7, action: 'slowing' },
    before: { epoch, nativeMs: 1000, factor: 5.4 },
    after: { epoch, nativeMs: 8000, factor: 6 },
    target: target(7), finalTarget: target(7), lastSerial: 7,
  };
  assert.deepEqual(classifyStaleRelease(evidence), { result: 'released', held: true, elapsedNativeMs: 7000 });
  assert.equal(classifyStaleRelease({ ...evidence, receipt: { serial: 7, action: 'matched' } }).result, 'unexercised');
  assert.equal(classifyStaleRelease({ ...evidence, after: { ...evidence.after, factor: 5.4 } }).result, 'not-released');
  assert.equal(classifyStaleRelease({ ...evidence, after: { ...evidence.after, nativeMs: 7000 } }).result, 'incomplete');
  assert.equal(classifyStaleRelease({ ...evidence, after: { ...evidence.after, epoch: old } }).result, 'incomplete');
  assert.equal(classifyStaleRelease({ ...evidence, finalTarget: target(8) }).result, 'incomplete');
});

test('a retired adapter cannot overwrite a verified replacement target', t => {
  const root = fixture(t);
  const boot = join(root, 'worker-epoch.txt'), mailbox = join(root, 'clock-target.txt');
  const clock = { minute: 0, weather: 'w_clear1' };
  writeFileSync(boot, epoch + '\n');
  writeFileSync(mailbox, target(8));
  verifyRetiredClockEpoch(root, garbage, old, epoch, clock);
  assert.equal(readFileSync(mailbox, 'utf8'), target(8));
  assert.throws(() => verifyRetiredClockEpoch(root, garbage, old, epoch, { ...clock, minute: 1 }), /No new epoch target/);
  writeFileSync(boot, old + '\n');
  assert.throws(() => verifyRetiredClockEpoch(root, garbage, old, epoch, clock), /could overwrite/);
});

test('production scheduler advances a shared persisted clock at zero clients without binding a listener', { timeout: 16000 }, async t => {
  const root = fixture(t);
  const dbPath = join(root, 'world.sqlite');
  const samples = new Map([[cordon, []], [garbage, []]]);
  let server;
  const zones = createZones({ async start(level) {
    return { stop() {}, simulation: { syncClock(clock) { samples.get(level).push({ clock, time: performance.now() }); } } };
  } });
  try {
    await Promise.all([zones.ensure(cordon), zones.ensure(garbage)]);
    server = await startClockServerWithoutListener({ dbPath, zones });
    assert.equal(server.port, 0);
    const left = samples.get(cordon), right = samples.get(garbage);
    const deadline = performance.now() + 13000;
    while ((!left.length || left.at(-1).clock.minute === left[0].clock.minute) && performance.now() < deadline) await delay(100);
    assert.equal(server.stats().online, 0);
    assert.ok(left.length >= 2);
    assert.equal(left.length, right.length);
    assert.ok(minuteDrift(left.at(-1).clock.minute, left[0].clock.minute) > 0);
    for (let i = 0; i < left.length; i++) {
      assert.equal(left[i].clock, right[i].clock);
      if (i) assert.ok(left[i].time - left[i - 1].time >= 1900);
    }
    await server.close();
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.match(db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get().value, /^[a-f0-9]{32}$/);
      assert.ok(Number(db.prepare("SELECT value FROM world_meta WHERE key='epoch'").get().value) > 0);
      assert.equal(db.prepare('SELECT count(*) AS count FROM characters').get().count, 0);
    } finally { db.close(); }
  } finally {
    try { await server?.close(); } finally { await zones.stop(); }
  }
});
