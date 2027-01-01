import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { prepareAlignedFollower, proveAlignedEmissions } from '../harness/clock-alignment-emission.mjs';
import { alignmentDecision } from '../harness/clock-alignment.mjs';

const sourceEpoch = '1'.repeat(29), followerEpoch = '2'.repeat(29), lease = 'a'.repeat(32);
const sourceLevel = 'l01_escape', followerLevel = 'l02_garbage';

test('prepared follower lease stays dormant until both original worker epochs retire alignment', t => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-clock-handoff-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, '.zonem-host'), 'fixture');
  const source = { level: sourceLevel, epoch: sourceEpoch };
  const follower = { level: followerLevel, epoch: followerEpoch, root, lease };
  const staged = prepareAlignedFollower(follower, source);
  const dir = join(root, 'appdata', 'zonem');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'worker-level.txt'), followerLevel + '\n');
  writeFileSync(join(dir, 'worker-epoch.txt'), followerEpoch + '\n');
  const active = join(dir, 'emission-follow.flag'), held = join(dir, 'clock-alignment-follow-held.flag');
  follower.worker = { dir, child: { exitCode: null, signalCode: null } };
  try {
    assert.equal(staged.authorize({ level: followerLevel, epoch: followerEpoch }), true);
    assert.equal(existsSync(active), false);
    const flag = readFileSync(held, 'utf8'), followerLease = flag.split(' ')[2];
    const sourceReceipt = { state: 'handed-off', epoch: sourceEpoch, rate: 6, serial: 3 };
    const followerReceipt = { ...sourceReceipt, epoch: followerEpoch, serial: 5 };
    assert.throws(() => staged.activate({ followerReceipt, sourceReceipt: { ...sourceReceipt, epoch: followerEpoch } }), /Both workers/);
    assert.throws(() => staged.activate({ followerReceipt, sourceReceipt }), /relinquish receipt/);
    writeFileSync(join(dir, 'clock-alignment-reply.txt'),
      `CLOCKALIGN1 ${followerEpoch} ${lease} ${followerLevel} 5 handed-off - 6.000 0\nEND\n`);
    const actual = staged.activate({ followerReceipt, sourceReceipt });
    assert.equal(readFileSync(active, 'utf8'), flag);
    assert.equal(existsSync(held), false);
    assert.equal(actual.ready(), false);
    writeFileSync(join(dir, 'clock-alignment-follower-ready.txt'), `CLOCKFOLLOWREADY1 ${followerEpoch} ${followerLease} ready\n`);
    assert.equal(actual.ready(), true);
    assert.equal(typeof actual.channel.publish, 'function');
  } finally { staged.close(); }
  assert.equal(existsSync(active), false);
  assert.equal(existsSync(join(root, 'gamedata', 'scripts', 'zonem_emission_follower.script')), false);
});

test('private Lua follower activates stock updates after handoff without mutating the dispatch table', async t => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-clock-handoff-lua-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, '.zonem-host'), 'fixture');
  const staged = prepareAlignedFollower({ root, level: followerLevel, lease }, { level: sourceLevel, epoch: sourceEpoch });
  t.after(staged.close);
  const lua = await Lua.create();
  try {
    Object.assign(lua.ctx, { wrapper: readFileSync(join(root, 'gamedata', 'scripts', 'zonem_emission_follower.script'), 'utf8'),
      epoch: followerEpoch, sourceEpoch, lease, followerLease: 'b'.repeat(32), map: followerLevel });
    await lua.doString(String.raw`
      local files, hooks, calls = {}, {}, 0
      local function manager_class()
        return {start=function() end, update=function() end}
      end
      surge_manager={CSurgeManager=manager_class()}
      psi_storm_manager={CPsiStormManager=manager_class()}
      local stock_start=surge_manager.CSurgeManager.start
      function RegisterScriptCallback(name, fn)
        assert(not hooks[name], 'unexpected callback re-registration')
        hooks[name]=fn
      end
      function time_global() calls=calls+1; return calls*1000 end
      level={name=function() return map end}
      function getFS() return {update_path=function(_, _, leaf) return leaf end} end
      io.open=function(path, access)
        if access=='rb' and not files[path] then return nil end
        if access=='wb' then files[path]='' end
        return {read=function(_, n) return files[path]:sub(1,n) end,
          write=function(_, ...) files[path]=files[path]..table.concat({...}); return true end,
          close=function() return true end}
      end
      files['zonem/worker-epoch.txt']=epoch..'\n'
      files['zonem/worker-level.txt']=map..'\n'
      files['zonem/clock-alignment.flag']='CLOCKALIGN1 '..epoch..' '..lease..' '..map..'\n'
      assert(loadstring(wrapper))(); on_game_start()
      hooks.actor_on_update(); assert(calls==0 and surge_manager.CSurgeManager.start==stock_start)
      files['zonem/emission-follow.flag']='EMISSIONFOLLOW1 '..epoch..' '..followerLease..' '..map..' '..sourceEpoch..' l01_escape\n'
      hooks.actor_on_update(); assert(calls==0)
      files['zonem/clock-alignment-reply.txt']='CLOCKALIGN1 '..sourceEpoch..' '..lease..' '..map..' 1 handed-off - 6.000 0\nEND\n'
      hooks.actor_on_update(); assert(calls==0)
      files['zonem/clock-alignment-reply.txt']='CLOCKALIGN1 '..epoch..' '..lease..' '..map..' 1 handed-off - 6.000 0\nEND\n'
      hooks.actor_on_update(); assert(surge_manager.CSurgeManager.start~=stock_start and hooks.on_game_load)
      hooks.actor_on_update(); hooks.actor_on_update(); assert(calls==2)
      result=files['zonem/clock-alignment-follower-ready.txt']
    `);
    assert.equal(lua.ctx.result, `CLOCKFOLLOWREADY1 ${followerEpoch} ${'b'.repeat(32)} ready\n`);
  } finally { lua.global.close(); }
});

function stockFixture({ skew = 3, activeAck = true } = {}) {
  let wall = 0, running = false, prior;
  const sent = [], report = {};
  const gameTime = seconds => [2018, 10, 25, 11, 20, seconds, 0];
  const start = gameTime(20);
  const hazard = active => ({ active, startedAt: active ? start : null, schedule: { last: gameTime(0), delta: 7200 } });
  const active = () => wall >= 100;
  const sample = () => ({
    status: 'ready', level: sourceLevel, epoch: sourceEpoch, lease, sequence: 1 + Math.round(wall / 50),
    gameTime: gameTime(active() ? 24 : 18), emission: hazard(active()), psiStorm: hazard(false),
  });
  const observer = { ...sample(), poll: sample };
  const sourceBasis = { read: () => ({ status: 'ready', level: sourceLevel, epoch: sourceEpoch,
    gameTime: sample().gameTime, emission: active(), psiStorm: false, factor: active() ? 10 : 6, normalFactor: 6 }) };
  const followerBasis = { read: () => ({ status: 'ready', level: followerLevel, epoch: followerEpoch,
    gameTime: gameTime((active() ? 24 : 18) + (active() ? skew : 0)),
    emission: running, psiStorm: false, factor: running ? 10 : 6, normalFactor: 6 }) };
  const channel = {
    publish(view) { sent.push(view); prior = view; if (view.emission.active && activeAck) running = true; return sent.length; },
    report(sequence) { return { status: 'applied', sequence, starts: { emission: running ? 1 : 0, psiStorm: 0 },
      emission: { ...prior.emission, active: running }, psiStorm: prior.psiStorm }; },
  };
  return {
    sent, report, options: { observer, sourceBasis, followerBasis, channel, ready: () => true,
      followerLevel, report, requireActive: true, eventSeconds: 1 },
    services: { now: () => wall, checkWorkers() {}, pause: async ms => { wall += ms; } },
  };
}

test('same-boot emission proof validates idle schedules and one naturally observed active start', async () => {
  const { options, services, sent, report } = stockFixture();
  await proveAlignedEmissions(options, services);
  assert.deepEqual(sent.map(view => view.emission.active), [false, true]);
  assert.equal(report.idle.basis.source.epoch, sourceEpoch);
  assert.equal(report.idle.basis.follower.epoch, followerEpoch);
  assert.equal(report.active.follower.starts.emission, 1);
  assert.equal(report.running.epoch, followerEpoch);
  assert.equal(report.running.factor, 10);
});

test('an over-gate natural event stays unpublished and an applied schedule alone cannot pass', async () => {
  const skewed = stockFixture({ skew: 21 });
  await assert.rejects(proveAlignedEmissions(skewed.options, skewed.services), /naturally active/);
  assert.equal(skewed.sent.length, 1);
  assert.equal(skewed.report.lastNaturalEvent.decision, 'calendar-skew');
  const noStart = stockFixture({ activeAck: false });
  await assert.rejects(proveAlignedEmissions(noStart.options, noStart.services), /exactly one matching/);
  assert.equal(noStart.sent.length, 2);
  assert.equal(noStart.report.active, undefined);
});

test('the stricter optional alignment target still uses the same signed confidence bounds', () => {
  const a = { state: 'sample', level: sourceLevel, serial: 1, epoch: sourceEpoch, calendar: '2018-10-25T11:20:00.000',
    gameMs: 100_000, issued: 0, received: 100, rate: 6 };
  const b = { ...a, level: followerLevel, epoch: followerEpoch, gameMs: 92_000 };
  assert.equal(alignmentDecision(a, b).state, 'aligned');
  assert.equal(alignmentDecision(a, b, 4000).leader, sourceLevel);
});
