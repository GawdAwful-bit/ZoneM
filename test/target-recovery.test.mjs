import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { connectSimulation } from '../src/simulation.mjs';
import { createZones } from '../src/zones.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const alice = { id: 'alice', level: cordon, x: 0, y: 0, z: 0 };
const bob = { id: 'bob', level: cordon, x: 20, y: 0, z: 0 };
const hostSource = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
const targetsSource = readFileSync(new URL('../dedicated/zonem_targets.script', import.meta.url), 'utf8');
const nativeBindings = String.raw`
    local now, next_id = 40000, 100
    local callbacks, servers, clients, releasing = {}, {}, {}, {}
    local function noop() end
    local function empty() return function() end end
    function vector()
        return { set = function(_,x,y,z)
            return {x=x,y=y,z=z,distance_to=function(a,b)
                return math.sqrt((a.x-b.x)^2+(a.y-b.y)^2+(a.z-b.z)^2)
            end}
        end }
    end
    local position = vector():set(0,0,0)
    local actor = {id=function() return 1 end,alive=function() return true end,position=function() return position end,
        game_vertex_id=function() return 3 end,character_community=function() return 'actor_stalker' end}
    db = {actor=actor,storage={}}
    level = {name=function() return assignedLevel end,vertex_id=function() return 1 end,
        object_by_id=function(id) return clients[id] end}
    ini_sys = {r_float_ex=function() return 2000 end}
    hit = {fire_wound=1,wound=2,strike=3}
    function time_global() return now end
    function RegisterScriptCallback(name, fn) callbacks[name]=fn end
    function UnregisterScriptCallback(name, fn) assert(callbacks[name]==fn); callbacks[name]=nil end
    function CAI_Stalker__BeforeHitCallback() return true end
    function getFS() return {update_path=function(_,_,name) return name end} end
    io.open = function(name, mode)
        if mode=='rb' then
            -- This fixture has no extracted level graph. Exercise the fallback vertex.
            if name=='zonem/level-graph.bin' then return nil end
            local content=readMailbox(name)
            if content=='' then return end
            return {read=function(_,limit) return content:sub(1,limit) end,close=function() return true end}
        end
        assert(mode=='wb')
        local content=''
        writeMailbox(name,content)
        return {write=function(_,...) content=content..table.concat({...}); writeMailbox(name,content); return true end,
            close=function() return true end}
    end
    local sim = {object=function(_,id) return servers[id] end,get_children=empty,
        switch_distance=function() return 2000 end,set_switch_online=noop,set_switch_offline=noop,
        register=function(_,server)
            local current=server.initial_position
            local npc={id=function() return server.id end,name=server.name,section=server.section_name,
                alive=function() return true end,position=function() return current end,
                set_npc_position=function(_,pos) current=pos end,set_movement_hold=noop,enable_vision=noop,
                set_enemy_callback=noop,take_items_enabled=noop,set_enable_movement_collision=noop,
                set_nonscript_usable=noop,death_sound_enabled=noop}
            servers[server.id],clients[server.id],db.storage[server.id]=server,npc,{object=npc}
            callbacks.npc_on_net_spawn(npc,server)
        end,
        release=function(_,server)
            assert(server.online==false and not clients[server.id] and not db.storage[server.id])
            releasing[server.id]=true
            return true
        end}
    function alife() return sim end
    function alife_record() end
    function alife_create(section,pos)
        next_id=next_id+1
        local id=next_id
        return {id=id,online=true,initial_position=pos,name=function() return 'proxy_'..id end,
            section_name=function() return section end,brain=function() return {can_choose_alife_tasks=noop} end,
            switch_offline=function(self) self.online=false end}
    end
    zonem_targets=assert(loadstring(targetsSource..'\nreturn {start=start}'))()
    assert(loadstring(hostSource))()
    on_game_start()

    function frame(delta)
        now=now+delta
        callbacks.actor_on_update()
        local failure=readMailbox('zonem/worker-error.txt')
        assert(failure=='',failure)
    end
    function strike(id, source)
        local npc=assert(clients[id], 'missing target binder')
        local attacker={id=function() return source end,is_stalker=function() return true end}
        assert(CAI_Stalker__BeforeHitCallback(npc,
            {power=0.2,draftsman=attacker,type=hit.fire_wound,direction={x=1,y=0,z=0}},1)==false)
    end
    function drop_binder(id)
        callbacks.npc_on_net_destroy(assert(clients[id]))
        clients[id],db.storage[id]=nil,nil
    end
    function finish_release(id)
        assert(releasing[id], 'ALife release was not requested')
        callbacks.server_entity_on_unregister(assert(servers[id]))
        servers[id]=nil
    end
    function proxy_online(id)
        return assert(servers[id]).online
    end
`;

function manualConnector(dir, level) {
  const original = globalThis.setInterval;
  let tick;
  globalThis.setInterval = (fn, interval) => {
    assert.equal(interval, 50);
    tick = fn;
    const timer = original(fn, interval);
    clearInterval(timer);
    return timer;
  };
  let sim;
  try {
    sim = connectSimulation(dir, level, { npcCombat: true });
  } finally {
    globalThis.setInterval = original;
  }
  assert.equal(typeof tick, 'function');
  return {
    sim,
    tick(now) {
      const previous = Object.getOwnPropertyDescriptor(performance, 'now');
      Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
      try { tick(); }
      finally {
        if (previous) Object.defineProperty(performance, 'now', previous);
        else delete performance.now;
      }
    },
  };
}

async function fixture(t, levels = [cordon]) {
  const base = realpathSync(tmpdir());
  const root = realpathSync(mkdtempSync(join(base, 'zonem-target-recovery-')));
  assert.equal(dirname(root), base);
  const workers = new Map();
  const zones = createZones({ enabled: levels, async start(level) {
    const dir = join(root, level);
    mkdirSync(dir);
    let connector = manualConnector(dir, level);
    const lua = await Lua.create();
    const read = (name) => {
      try { return readFileSync(join(dir, name), 'utf8'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return ''; }
    };
    const write = (name, data) => writeFileSync(join(dir, name), data);
    const mailbox = (name) => {
      assert.match(name, /^zonem\/[a-z-]+\.txt$/);
      return name.slice(6);
    };
    try {
      lua.ctx.assignedLevel = level;
      lua.ctx.targetsSource = targetsSource;
      lua.ctx.hostSource = hostSource;
      lua.ctx.readMailbox = (name) => read(mailbox(name));
      lua.ctx.writeMailbox = (name, data) => write(mailbox(name), data);
      write('worker-level.txt', level + '\n');
      await lua.doString(nativeBindings);
    } catch (error) {
      connector.sim.close();
      lua.global.close();
      throw error;
    }
    workers.set(level, {
      read, write, tick(now) { connector.tick(now); },
      reopen() {
        connector.sim.close();
        connector = manualConnector(dir, level);
        return connector.sim;
      },
      frame: (ms = 100) => lua.doString(`frame(${ms})`),
      strike: (id, source) => lua.doString(`strike(${id},${source})`),
      dropBinder: (id) => lua.doString(`drop_binder(${id})`),
      finishRelease: (id) => lua.doString(`finish_release(${id})`),
      online: (id) => lua.doString(`return proxy_online(${id})`),
      keys() { return [...read('targets.txt').matchAll(/^([0-9a-f]{32}) /gm)].map(([, key]) => key); },
      proxy(key) {
        const line = read('target-status.txt').split('\n').find((row) => row.startsWith(key + ' '));
        const [, id, ready] = line?.split(' ') ?? [];
        return { id: Number(id), ready: ready === 'true' };
      },
    });
    return { simulation: connector.sim, stop() { connector.sim.close(); lua.global.close(); } };
  } });
  t.after(async () => {
    try { await zones.stop(); }
    finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
  });
  await Promise.all(levels.map((level) => zones.ensure(level)));
  let now = 1000;
  return {
    origin: workers.get(cordon), destination: workers.get(garbage),
    now: () => now,
    defend: (pose, ack) => zones.simulation.defend(pose, now, false, ack),
    leave: (id) => zones.simulation.leave(id),
    step(ms = 100) {
      for (let elapsed = 0; elapsed < ms; elapsed += 100) {
        now += 100;
        for (const worker of workers.values()) worker.tick(now);
      }
    },
  };
}

test('a partial target snapshot during reconnect keeps the prior binding until the complete revision retires it', async (t) => {
  const { origin, defend, leave, step } = await fixture(t);
  defend(alice);
  defend(bob);
  step();
  await origin.frame();
  const [oldKey, bobKey] = origin.keys();
  const old = origin.proxy(oldKey);
  const steady = origin.proxy(bobKey);
  assert.ok(old.ready && steady.ready);
  await origin.strike(old.id, 11);

  leave(alice.id);
  assert.deepEqual(defend(alice), []);
  step();
  const complete = origin.read('targets.txt');
  const [, newKey] = origin.keys();
  assert.notEqual(newKey, oldKey);
  origin.write('targets.txt', complete.slice(0, -4));
  await origin.frame();
  assert.deepEqual(origin.proxy(oldKey), old);
  assert.deepEqual(origin.proxy(bobKey), steady);
  step();
  assert.deepEqual(defend(alice), []);

  origin.write('targets.txt', complete);
  await origin.frame();
  assert.equal(await origin.online(old.id), false);
  assert.equal(origin.proxy(newKey).ready, false);
  await origin.strike(old.id, 12); // The retiring binder still exists and must veto without delivering.
  await origin.strike(steady.id, 21);
  await origin.dropBinder(old.id);
  await origin.frame();
  await origin.finishRelease(old.id);
  await origin.frame();
  await origin.frame();
  const replacement = origin.proxy(newKey);
  assert.ok(replacement.ready);
  assert.notEqual(replacement.id, old.id);
  await origin.strike(replacement.id, 31);
  await origin.frame();
  assert.doesNotMatch(origin.read('attacks.txt'), / 12 /);
  step();
  assert.deepEqual(defend(alice).map((hit) => hit.source), [31]);
  assert.deepEqual(defend(bob).map((hit) => hit.source), [21]);
});

test('a stalled partial target update expires the cached worker binding and allows a fresh binding to recover', async (t) => {
  const { origin, defend, step } = await fixture(t);
  defend(alice);
  step();
  await origin.frame();
  const [key] = origin.keys();
  const original = origin.proxy(key);
  assert.ok(original.ready);
  await origin.strike(original.id, 41);

  let complete;
  for (let i = 0; i < 20; i++) {
    defend(alice);
    step();
    complete = origin.read('targets.txt');
    origin.write('targets.txt', complete.slice(0, -4));
    await origin.frame();
  }
  assert.equal(await origin.online(original.id), false);
  assert.equal(origin.read('target-status.txt'), '');
  await origin.strike(original.id, 42);
  await origin.dropBinder(original.id);
  await origin.frame();
  await origin.finishRelease(original.id);
  origin.write('targets.txt', complete);
  await origin.frame();
  await origin.frame();
  const replacement = origin.proxy(key);
  assert.ok(replacement.ready && replacement.id !== original.id);
  step();
  assert.deepEqual(defend(alice), []); // A strike imported before the stall has expired.
  await origin.strike(replacement.id, 43);
  await origin.frame();
  assert.doesNotMatch(origin.read('attacks.txt'), / 42 /);
  step();
  assert.deepEqual(defend(alice).map((hit) => hit.source), [43]);
});

test('pending source damage stays fenced on transfer while a complete destination strike recovers after a partial frame', async (t) => {
  const { origin, destination, defend, leave, step } = await fixture(t, [cordon, garbage]);
  defend(alice);
  defend(bob);
  step();
  await origin.frame();
  const [oldKey, bobKey] = origin.keys();
  const old = origin.proxy(oldKey);
  await origin.strike(old.id, 51);

  leave(alice.id); // The production scene transfer calls the same zone leave path.
  const moved = { ...alice, level: garbage };
  defend(moved);
  step();
  await origin.frame();
  await destination.frame();
  const [newKey] = destination.keys();
  assert.notEqual(newKey, oldKey);
  const target = destination.proxy(newKey);
  assert.ok(target.ready);
  await origin.strike(origin.proxy(bobKey).id, 52);
  await origin.frame();
  const sourceFrame = origin.read('attacks.txt');
  assert.ok(sourceFrame.split('\n').some((line) => line.split(' ')[1] === oldKey));
  destination.write('attacks.txt', sourceFrame); // A foreign mailbox frame cannot address the destination handle.
  step();
  assert.deepEqual(defend(moved), []);
  assert.deepEqual(defend(bob).map((hit) => hit.source), [52]);

  await destination.strike(target.id, 53);
  await destination.frame();
  const strikeFrame = destination.read('attacks.txt');
  destination.write('attacks.txt', strikeFrame.slice(0, -4));
  step();
  assert.deepEqual(defend(moved), []);
  destination.write('attacks.txt', strikeFrame);
  step();
  const received = defend(moved);
  assert.deepEqual(received.map((hit) => hit.source), [53]);
  assert.deepEqual(defend(moved, received[0].seq), []);
  step();
  assert.deepEqual(defend(moved), []);
});

test('a delayed complete revision should not recreate a released proxy for a departed handle', async (t) => {
  const { origin, defend, leave, step } = await fixture(t);
  defend(alice);
  step();
  await origin.frame();
  const oldSnapshot = origin.read('targets.txt');
  const [handle] = origin.keys();
  const original = origin.proxy(handle);
  assert.ok(original.ready);
  leave(alice.id);
  step();
  await origin.frame();
  assert.equal(await origin.online(original.id), false);
  await origin.dropBinder(original.id);
  await origin.frame();
  await origin.finishRelease(original.id);
  await origin.frame();
  await origin.frame();
  assert.equal(origin.read('target-status.txt'), '');

  origin.write('targets.txt', oldSnapshot);
  await origin.frame();
  assert.equal(origin.proxy(handle).ready, false);
});

test('malformed snapshots are rejected atomically and do not refresh peer expiry', async (t) => {
  const { origin, defend, step } = await fixture(t);
  defend(alice);
  defend(bob);
  step();
  await origin.frame();
  const [aKey, bKey] = origin.keys();
  const a = origin.proxy(aKey), b = origin.proxy(bKey);
  assert.ok(a.ready && b.ready);
  const invalidRows = [bKey + ' damaged 0.0000 0.0000', bKey + ' 100001 0 0', aKey + ' 2 0 0'];
  for (let i = 0; i < 17; i++) {
    defend(alice);
    defend(bob);
    step();
    const damaged = origin.read('targets.txt').split('\n')
      .map((line) => line.startsWith(bKey + ' ') ? invalidRows[i % invalidRows.length] : line).join('\n');
    assert.ok(damaged.endsWith('\nEND\n'));
    origin.write('targets.txt', damaged);
    await origin.frame();
    if (i < 16) {
      assert.deepEqual(origin.proxy(aKey), a);
      assert.deepEqual(origin.proxy(bKey), b);
    }
  }
  assert.equal(await origin.online(a.id), false);
  assert.equal(await origin.online(b.id), false);
  assert.equal(origin.read('target-status.txt'), '');
});

test('a reopened connector advances past a legacy revision and survives loss of its latest target frame', async (t) => {
  const { origin, defend, now, step } = await fixture(t);
  // A pre-upgrade producer used the bare revision and peer rows without a capability line.
  const legacyKey = 'a'.repeat(32);
  origin.write('targets.txt', '82\n' + legacyKey + ' 0 0 0\nEND\n');
  await origin.frame();
  const legacy = origin.proxy(legacyKey);
  assert.ok(legacy.ready);

  defend(alice);
  step();
  const oldSnapshot = origin.read('targets.txt');
  const oldRevision = Number(oldSnapshot.split('\n', 1)[0]);
  assert.ok(oldRevision > 82);
  const [oldKey] = origin.keys();
  await origin.frame();
  assert.equal(await origin.online(legacy.id), false);
  await origin.dropBinder(legacy.id);
  await origin.frame();
  await origin.finishRelease(legacy.id);
  await origin.frame();
  await origin.frame();
  const oldProxy = origin.proxy(oldKey);
  assert.ok(oldProxy.ready);

  origin.write('targets.txt', Number.MAX_SAFE_INTEGER + '\ntruncated body');
  const reopened = origin.reopen();
  reopened.defend(alice, now(), false);
  step();
  const newRevision = Number(origin.read('targets.txt').split('\n', 1)[0]);
  assert.ok(newRevision > oldRevision);
  const [newKey] = origin.keys();
  assert.notEqual(newKey, oldKey);
  await origin.frame();
  assert.equal(await origin.online(oldProxy.id), false);
  await origin.dropBinder(oldProxy.id);
  await origin.frame();
  await origin.finishRelease(oldProxy.id);
  await origin.frame();
  await origin.frame();
  const replacement = origin.proxy(newKey);
  assert.ok(replacement.ready);

  origin.write('targets.txt', oldSnapshot);
  await origin.frame();
  assert.deepEqual(origin.proxy(newKey), replacement);
  assert.equal(origin.proxy(oldKey).ready, false);
  await origin.strike(replacement.id, 61);
  await origin.frame();
  step();
  assert.deepEqual(reopened.defend(alice, now(), false).map((hit) => hit.source), [61]);
});
