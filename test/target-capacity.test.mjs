import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { connectSimulation } from '../src/simulation.mjs';
import { parseCounts, planTargets } from '../harness/target-capacity-plan.mjs';
import { alignTargetSample, checkHostExpiry, checkRemoval, parseTargetPublication, parseTargetStatus,
  summarizeCoverage } from '../harness/target-capacity-status.mjs';

const level = 'l01_escape';
const plan = Array.from({ length: 32 }, (_, i) => ({ id: `probe-${i}`, level, x: i * 24, y: -3, z: -20 }));
const key = (index) => (index + 1).toString(16).padStart(32, 'a');
const wire = (peers) => ['42', ...peers.map((pose, i) =>
  `${key(i)} ${pose.x.toFixed(4)} ${pose.y.toFixed(4)} ${pose.z.toFixed(4)}`), 'strike-origin 1', 'END', ''].join('\n');
const ready = (id, engine) => ({ id, engine, state: 'ready', delta: 0.125, error: null });

test('plans deterministic graph positions with pairwise spacing and rejects incomplete plans', () => {
  let nodeId = 0;
  const geometry = { stats: { nodes: 512 }, nearestNode: (pose) => ({ ...pose, id: nodeId++, links: [1, null] }) };
  const crossTable = Buffer.alloc(1024);
  crossTable.writeUInt16LE(360);
  const peers = planTargets(geometry, 32, 20, crossTable);
  assert.equal(peers.length, 32);
  assert.equal(peers[0].gameVertex, 360);
  assert.equal(new Set(peers.map((peer) => peer.id)).size, 32);
  for (const [i, peer] of peers.entries()) for (const other of peers.slice(i + 1)) {
    assert.ok(Math.hypot(peer.x - other.x, peer.z - other.z) >= 20);
  }
  nodeId = 0;
  assert.deepEqual(planTargets(geometry, 16, 20, crossTable), peers.slice(0, 16));
  assert.throws(() => planTargets(geometry, 16, 20, Buffer.alloc(4)), /different node counts/);
  assert.throws(() => planTargets({ nearestNode: () => ({ links: [null] }) }, 32), /only 0 of 32/);
  assert.deepEqual(parseCounts('32,8'), [32, 8]);
  for (const invalid of ['8,8', '8, 16', '08', '24', '']) assert.throws(() => parseCounts(invalid), /distinct/);
});

test('status evidence requires the full matching cohort, unique live engines and bounded placement error', () => {
  const published = parseTargetPublication(wire(plan.slice(0, 3)));
  const first = `${key(0)} 38 true 1.25e-1 nil\n`;
  const second = `${key(1)} nil nil nil nil\n`;
  const third = `${key(2)} 41 false nil offline_or_dead\n`;
  const light = row=>row.trimEnd()+' light\n';
  assert.equal(parseTargetStatus(light(first)).get(key(0)).light,true);
  for(const invalid of [light(second),light(third),light(light(first)),light(first).replace(' light',' lit')])
    assert.equal(parseTargetStatus(invalid),undefined);
  const status = parseTargetStatus(first + second + third);
  assert.deepEqual(alignTargetSample(published, status, plan).worker, [ready('probe-0', 38),
    { id: 'probe-1', state: 'unselected', engine: null, delta: null, error: null },
    { id: 'probe-2', state: 'failed', engine: 41, delta: null, error: 'offline_or_dead' }]);
  assert.equal(alignTargetSample(published, parseTargetStatus(first + second), plan).worker, null);
  assert.equal(alignTargetSample(published, parseTargetStatus(first + second + third.replace(key(2), key(3))), plan).worker,
    null);
  assert.equal(parseTargetStatus(first + second + third.trimEnd()), undefined);
  assert.equal(parseTargetStatus(first + first.replace(key(0), key(1))), undefined);
  assert.equal(parseTargetStatus(first.replace('1.25e-1', '0.66')).get(key(0)).state, 'pending');
  assert.equal(parseTargetPublication(wire(plan.slice(0, 3)).replace('END\n', 'EN')), undefined);
  assert.throws(() => alignTargetSample(published, status, plan.slice(0, 1)), /Unexpected or duplicate pose/);
});

test('an eight-peer success never satisfies a 16- or 32-peer request, even with rotating sets', () => {
  const wave = (peers, at, revision) => ({ at, revision, sent: peers.map(({ id }) => id),
    worker: peers.map(({ id }, i) => ready(id, 100 + i)) });
  const eight = plan.slice(0, 8);
  const steady = [0, 500, 1100].map((at, i) => wave(eight, at, i + 1));
  assert.equal(summarizeCoverage(eight, steady).fullCoverage, true);
  assert.equal(summarizeCoverage(eight, steady.map((sample, i) => ({ ...sample, at: i * 10 }))).fullCoverage, false);
  for (const count of [16, 32]) {
    const coverage = summarizeCoverage(plan.slice(0, count), steady);
    assert.equal(coverage.requested, count);
    assert.equal(coverage.maxReady, 8);
    assert.equal(coverage.fullCoverage, false);
    assert.equal(coverage.neverPublished.length, count - 8);
    const rotating = Array.from({ length: count / 8 }, (_, i) => [...Array(3)].map((_, j) =>
      wave(plan.slice(i * 8, (i + 1) * 8), j * 500 + i * 1500, i * 3 + j + 1))).flat();
    assert.equal(summarizeCoverage(plan.slice(0, count), rotating).insufficientReadiness.length, 0);
    assert.equal(summarizeCoverage(plan.slice(0, count), rotating).fullCoverage, false);
  }
});

test('explicit departure, producer TTL, and worker TTL have distinct evidence requirements', () => {
  const row = (at, sent, worker, revision = 4) => ({ at, sent, worker, revision });
  const removal = [row(100, ['stale'], [ready('stale', 100)]), row(1400, ['stale'], null), row(1600, [], null),
    row(1780, [], [])];
  assert.deepEqual(checkRemoval(removal, 'stale', 0, 'stale', true), {
    id: 'stale', kind: 'stale', wasReady: true, wireMs: 1600, workerMs: 1780, passed: true,
  });
  assert.equal(checkRemoval(removal, 'leaving', 0, 'leave', true).passed, true);
  assert.equal(checkRemoval(removal, 'stale', 400, 'stale', true).passed, true);
  assert.equal(checkRemoval(removal, 'stale', 500, 'stale', true).passed, false);
  assert.equal(checkRemoval(removal.slice(0, 3), 'stale', 0, 'stale', true).passed, false);
  assert.equal(checkRemoval(removal, 'stale', 0, 'stale', false).passed, false);

  const expiry = [row(100, ['still-published'], [ready('still-published', 120)]),
    ...[1700, 1820, 1940].map((at) => row(at, ['still-published'], []))];
  assert.equal(checkHostExpiry(expiry, 4, 0).passed, true);
  assert.equal(checkHostExpiry(expiry.slice(1), 4, 0).passed, false);
  assert.equal(checkHostExpiry([...expiry, row(2040, ['still-published'], [])], 3, 0).passed, false);
  assert.equal(checkHostExpiry([...expiry, expiry[0]], 4, 0).passed, false);
});

function targetConnector(t, { targetLimit, floor } = {}) {
  const base = tmpdir();
  const dir = mkdtempSync(join(base, 'zonem-target-capacity-'));
  assert.equal(dirname(dir), base);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = t.mock.method(performance, 'now', () => 10000);
  const makeTimer = globalThis.setInterval;
  let poll;
  const timer = t.mock.method(globalThis, 'setInterval', (tick, ms) => {
    poll = tick;
    const timer = makeTimer(tick, ms);
    clearInterval(timer);
    return timer;
  });
  if (floor !== undefined) writeFileSync(join(dir, 'targets-revision.txt'), `${floor}\n`);
  const link = connectSimulation(dir, level, { npcCombat: true, targetLimit });
  timer.mock.restore();
  t.after(() => link.close());
  const read = () => readFileSync(join(dir, 'targets.txt'), 'utf8');
  const tick = (at) => { now.mock.mockImplementation(() => at); poll(); return read(); };
  return { link, read, tick };
}

test('production connector publishes only eight, backfills on leave or expiry and freezes on close', (t) => {
  const { link, read, tick } = targetConnector(t);
  const sent = (raw) => alignTargetSample(parseTargetPublication(raw), undefined, plan).sent;

  for (const peer of plan) link.defend(peer, 10000, false);
  const first = tick(10000);
  assert.deepEqual(sent(first), plan.slice(0, 8).map(({ id }) => id));
  link.leave(plan[0].id);
  assert.deepEqual(sent(tick(10100)), plan.slice(1, 9).map(({ id }) => id));
  for (const peer of plan.slice(2)) link.defend(peer, 11400, false);
  assert.deepEqual(sent(tick(11501)), plan.slice(2, 10).map(({ id }) => id));
  const frozen = read();
  link.close();
  assert.deepEqual(read(), frozen);
});

test('production host parser accepts up to 32 and refuses oversized complete batches', async () => {
  const lua = await Lua.create();
  try {
    const source = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
    await lua.doString(`${source}\nfunction capacity_test(raw) local _, rows = parse_target_snapshot(raw); return rows and #rows or 0 end`);
    for (const count of [8, 9, 16, 32, 33]) {
      lua.ctx.capacityInput = wire([...plan, {...plan[0],x:1000}].slice(0, count));
      assert.equal(await lua.doString('return capacity_test(capacityInput)'), count <= 32 ? count : 0);
    }
  } finally {
    lua.global.close();
  }
});

async function capacityHost(t) {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  const source = (name) => readFileSync(new URL(`../dedicated/${name}.script`, import.meta.url), 'utf8');
  lua.ctx.manager = source('zonem_targets');
  await lua.doString(source('zonem_host') + String.raw`
    local files, callbacks, servers, clients = {['zonem/worker-level.txt']='l01_escape\n'}, {}, {}, {}
    local time, next_engine, commits, pending, scheduled = 0, 100, 0, {}, {}
    local light_ids = {}
    local function noop() end
    local function point(x,y,z)
      return {x=x,y=y,z=z,distance_to=function(a,b) return ((a.x-b.x)^2+(a.y-b.y)^2+(a.z-b.z)^2)^0.5 end}
    end
    function vector() return {set=function(_,x,y,z) return point(x,y,z) end} end
    local origin=point(-100000,-100000,-100000)
    db={actor={id=function() return 0 end,alive=function() return true end,position=function() return origin end,
      game_vertex_id=function() return 42 end,character_community=function() return 'actor_stalker' end},storage={}}
    level={name=function() return 'l01_escape' end, object_by_id=function(id) return clients[id] end,
      vertex_id=function() return 1 end,zonem_schedule_peer=function(slot,x,y,z)
        if slot==0 then
          assert(x==#pending)
          scheduled,pending= pending,{}
          commits=commits+1
        else
          assert(slot==#pending+1 and slot<=32)
          pending[slot]=string.format('%.4f %.4f %.4f',x,y,z)
        end
        return true
      end,
      zonem_update_peer_light=function(id)
        assert(clients[id] and servers[id].online and not light_ids[id])
        light_ids[id]=true
        return true
      end}
    function RegisterScriptCallback(name,cb) callbacks[name]=cb end
    function time_global() return time end
    function getFS() return {update_path=function(_,_,name) return name end} end
    function alife_record() end
    hit={fire_wound=1,wound=2,strike=3}
    function CAI_Stalker__BeforeHitCallback() return true end
    local sim={object=function(_,id) return servers[id] end,set_switch_online=noop,set_switch_offline=noop,
      get_children=function() return noop end,
      register=function(_,server)
        local count=0
        for _ in pairs(servers) do count=count+1 end
        assert(count<32)
        local pos=server.pos
        local npc={id=function() return server.id end,name=server.name,section=server.section_name,
          alive=function() return true end,position=function() return pos end,
          set_npc_position=function(_,v) pos=v end,set_movement_hold=noop,enable_vision=noop,
          set_enemy_callback=noop,take_items_enabled=noop,set_enable_movement_collision=noop,
          set_nonscript_usable=noop,death_sound_enabled=noop}
        servers[server.id],clients[server.id]=server,npc
        callbacks.npc_on_net_spawn(npc,server)
      end,
      release=function(_,server)
        assert(not clients[server.id] and not server.online)
        servers[server.id]=nil
        callbacks.server_entity_on_unregister(server)
        return true
      end}
    function alife() return sim end
    function alife_create(section,pos)
      next_engine=next_engine+1
      local id=next_engine
      return {id=id,online=true,pos=pos,name=function() return 'fixture'..id end,
        section_name=function() return section end,brain=function() return {can_choose_alife_tasks=noop} end,
        switch_offline=function(self) self.online=false end}
    end
    io.open=function(name,mode)
      if mode=='rb' then
        if not files[name] then return end
        return {read=function(_,count) return files[name]:sub(1,count) end,close=noop}
      end
      return {write=function(_,...) files[name]=(files[name] or '')..table.concat({...});return true end,
        close=function() return true end}
    end
    zonem_targets=assert(loadstring(manager..'\nreturn {start=start}'))()
    function host_tick(at,frame)
      time,files['zonem/targets.txt'],files['zonem/target-status.txt'],light_ids=at,frame,'',{}
      for id,npc in pairs(clients) do
        if not servers[id].online then
          callbacks.npc_on_net_destroy(npc)
          clients[id]=nil
        end
      end
      target_step(time)
      return files['zonem/target-status.txt']
    end
    function host_schedule() return commits..'\n'..table.concat(scheduled,'\n') end
  `);
  return async (at, raw) => {
    lua.ctx.inputAt = at;
    lua.ctx.inputBatch = raw;
    const status = parseTargetStatus(await lua.doString('return host_tick(inputAt,inputBatch)'));
    assert.ok(status, 'complete production status');
    const [commits, ...positions] = (await lua.doString('return host_schedule()')).split('\n');
    return { status, commits: Number(commits), scheduled: positions.filter(Boolean) };
  };
}

const limitPeers = Array.from({ length: 36 }, (_, i) => ({ id: `limit-${i}`, level, x: -100000 + i, y: -100000, z: -100000 }));
const wirePositions = (raw) => raw.trimEnd().split('\n').slice(1, -2).map((line) => line.slice(33));
const memberKeys = (raw) => [...parseTargetPublication(raw).rows.keys()];
const readyWithLight = (frame) => [...frame.status.values()].filter((row) => row.state === 'ready' && row.light).length;

test('32 worst-case wire rows commit together and stable admission backfills in order under churn', async (t) => {
  const { link, tick } = targetConnector(t, { targetLimit: 32, floor: Number.MAX_SAFE_INTEGER - 512 });
  const host = await capacityHost(t);
  for (const peer of limitPeers) link.defend({ ...peer, x: -100000 }, 10000, false);
  const widest = tick(10000);
  assert.equal(Buffer.byteLength(widest), 2341);
  const initialKeys = memberKeys(widest);
  assert.equal(initialKeys.length, 32);
  const first = await host(2000, widest);
  assert.deepEqual(first.scheduled, wirePositions(widest));
  assert.equal(first.commits, 1);
  assert.equal(readyWithLight(first), 32);

  const sent = (raw) => alignTargetSample(parseTargetPublication(raw), undefined, limitPeers).sent;
  const original = limitPeers.slice(0, 32).map(({ id }) => id);
  for (const peer of [...limitPeers].reverse()) link.defend(peer, 10100, false);
  const refreshed = tick(10100);
  assert.deepEqual(sent(refreshed), original);
  assert.deepEqual(memberKeys(refreshed), initialKeys);
  const old = await host(2080, refreshed);
  assert.equal(readyWithLight(old), 32);

  link.leave(limitPeers[5].id);
  link.defend(limitPeers[20], 10150, true);
  link.defend(limitPeers[5], 10160, false);
  const replaced = tick(10200);
  const replacementOrder = original.filter((_, i) => i !== 5 && i !== 20).concat('limit-32', 'limit-33');
  assert.deepEqual(sent(replaced), replacementOrder);
  let churn = await host(2160, replaced);
  assert.deepEqual(churn.scheduled, wirePositions(replaced));
  assert.equal(churn.commits, 3);
  assert.equal(churn.status.has(initialKeys[5]), false);
  assert.equal(churn.status.has(initialKeys[20]), false);
  assert.equal(readyWithLight(churn), 30);
  for (const at of [2240, 2320, 2400, 2480]) churn = await host(at, replaced);
  assert.equal(churn.commits, 3);
  assert.equal(readyWithLight(churn), 32);
  for (const handle of memberKeys(replaced).slice(0, 30)) assert.equal(churn.status.get(handle).engine, old.status.get(handle).engine);

  for (const [i, peer] of limitPeers.entries()) if (i !== 7 && i !== 20) link.defend(peer, 11500, false);
  const afterExpiry = tick(11601);
  const expiryOrder = replacementOrder.filter((id) => id !== 'limit-7').concat('limit-34');
  assert.deepEqual(sent(afterExpiry), expiryOrder);
  link.leave(limitPeers[10].id);
  link.leave(limitPeers[11].id);
  const rejoined = tick(11701);
  assert.deepEqual(sent(rejoined), expiryOrder.filter(id => id !== 'limit-10' && id !== 'limit-11').concat('limit-35', 'limit-5'));
  assert.notEqual(memberKeys(rejoined).at(-1), initialKeys[5]);
  const final = await host(2560, rejoined);
  assert.deepEqual(final.scheduled, wirePositions(rejoined));
  assert.equal(final.status.size, 32);
});

test('a frozen 32-target publication cannot regain scheduling or proxy eligibility after worker clock rollback', async (t) => {
  const { link, tick } = targetConnector(t, { targetLimit: 32 });
  const host = await capacityHost(t);
  for (const peer of limitPeers.slice(0, 32)) link.defend(peer, 10000, false);
  const initial = tick(10000);
  assert.equal(readyWithLight(await host(2000, initial)), 32);
  const fresh = tick(10100);
  const oversized = fresh.replace(' -100000.0000', ' -' + '0'.repeat(4096) + '100000.0000');
  assert.ok(Buffer.byteLength(oversized) > 4096);
  assert.equal((await host(3590, oversized)).commits, 1);
  const incomplete = fresh.slice(0, -1);
  const edge = await host(3600, incomplete);
  assert.equal(edge.status.size, 32);
  assert.equal(edge.commits, 1);
  const expired = await host(3601, initial);
  assert.deepEqual(expired.scheduled, []);
  assert.equal(expired.status.size, 0);
  const rolledBack = await host(2400, initial);
  assert.deepEqual(rolledBack.scheduled, []);
  assert.equal(rolledBack.commits, expired.commits);
  assert.equal(rolledBack.status.size, 0);
  const resumed = await host(2480, fresh);
  assert.deepEqual(resumed.scheduled, wirePositions(fresh));
  assert.equal(resumed.commits, expired.commits + 1);
  assert.equal(resumed.status.size, 32);
  assert.equal(readyWithLight(await host(2640, fresh)), 32);
  const beforeAcceptance = await host(2479, fresh);
  assert.deepEqual(beforeAcceptance.scheduled, []);
  assert.equal(beforeAcceptance.status.size, 0);
  assert.equal((await host(2700, fresh)).status.size, 0);
});
