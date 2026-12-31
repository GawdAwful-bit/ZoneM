import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { createCertificate } from '../dedicated/certificate.mjs';
import { allocateZoneCombatRoot, matchLiveCombatStrike, parseLiveCombatReceipt, runZoneCombatLive,
  verifyZoneCombatAdmin, provokeFixture } from '../harness/zone-combat-live.mjs';
import { startServer } from '../src/server.mjs';

const tag = 'a'.repeat(32), key = 'b'.repeat(32), other = 'c'.repeat(32);
const level = 'l01_escape';

test('combat probe fires at its own verified native dog only', () => {
  const animal = {kind:'m',section:'dog_weak',id:'e81_first',x:4,y:0,z:0,hp:1};
  const pose = {x:0,y:0,z:0,level,yaw:0};
  const shots = [];
  const simulation = {view:()=>[animal],captureShot:()=>({authority:{target:'e99_other'}}),
    shoot:(...args)=>shots.push(args)};
  assert.equal(provokeFixture(simulation,pose,81,10),false);
  simulation.captureShot=()=>({authority:{target:animal.id}});
  assert.equal(provokeFixture(simulation,pose,8,10),false);
  assert.equal(provokeFixture(simulation,pose,81,10),true);
  animal.hp=0.5;
  assert.equal(provokeFixture(simulation,pose,81,10),false);
  assert.equal(shots.length,1);
  const [shooter,shot]=shots[0];
  assert.equal(shooter.id,'traveller');
  assert.equal(pose.yaw,0);
  assert.equal(shot.id,'wpn_pm');
  assert.ok(Math.abs(Math.hypot(...shot.ray.slice(3))-1)<1e-6);
});

test('native combat requires explicit opt-in and a fresh root outside an unlocked worker', async (t) => {
  await assert.rejects(runZoneCombatLive({ source: 'unused', root: 'unused' }), /Use --live/);
  const parent = mkdtempSync(join(tmpdir(), 'zonem-live-root-test-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const source = join(parent, 'source'), root = join(parent, 'probe');
  mkdirSync(source);
  writeFileSync(join(source, '.zonem-host'), 'ZoneM host worker\n');
  writeFileSync(join(source, '.zonem-host.lock'), '');
  assert.throws(() => allocateZoneCombatRoot(source, root), /stopped provisioned worker/);
  unlinkSync(join(source, '.zonem-host.lock'));
  assert.throws(() => allocateZoneCombatRoot(source, join(source, 'new')), /outside/);
  assert.equal(allocateZoneCombatRoot(source, root).root, root);
  assert.throws(() => allocateZoneCombatRoot(source, root), { code: 'EEXIST' });
});

test('native receipts and hits require the current visit, staged hostile and exact recipient', () => {
  const receipt = `zone-combat-live-v1 ${tag} 1 ${level} ready ${key} 1 22 31\nEND\n`;
  const parsed = parseLiveCombatReceipt(receipt, tag, level, 1);
  assert.deepEqual(parsed, { state: 'ready', key, actor: 1, proxy: 22, source: 31 });
  assert.equal(parseLiveCombatReceipt(receipt, tag, level, 2), undefined);
  assert.equal(parseLiveCombatReceipt(receipt, tag, 'l02_garbage', 1), undefined);
  assert.equal(parseLiveCombatReceipt(receipt.replace('1 22 31', '1 1 31'), tag, level, 1), undefined);
  assert.equal(parseLiveCombatReceipt(receipt.slice(0, -1), tag, level, 1), undefined);
  const hit = (seq, target, source, type = 3) => `${seq} ${target} ${source} 0.12 ${type} 1 0 0 7`;
  const frame = (...rows) => [...rows, 'END', ''].join('\n');
  assert.deepEqual(matchLiveCombatStrike(frame(hit(1, key, 31), hit(2, key, 44), hit(3, key, 31)), parsed, 1, [other]),
    { seq: 3, source: 31, type: 3, key });
  assert.equal(matchLiveCombatStrike(frame(hit(5, key, 31, 1)), parsed, 1), undefined);
  assert.throws(() => matchLiveCombatStrike(frame(hit(5, other, 31)), parsed, 1, [other]), /another active player/);
});

test('loopback TLS admin commands affect only their designated controller and clear before the probe', async (t) => {
  const host = '127.0.0.1', transport = createCertificate(host);
  const accounts = Object.fromEntries(['one', 'two'].map((id) => [id, randomBytes(32).toString('hex')]));
  const server = await startServer({ host, port: 0, playtest: true, transport, accounts, adminItems: {}, maxPlayers: 2 });
  t.after(() => server.close());
  const profile = (id) => ({ id, token: accounts[id], caPem: transport.cert, secure: true });
  const result = await verifyZoneCombatAdmin({ server, profiles: { traveller: profile('one'), observer: profile('two') },
    signal: t.signal, targetFrame: () => `1\n${key} 1.0000 0.0000 0.0000\n${other} 4.0000 0.0000 0.0000\nstrike-origin 1\nEND\n` });
  assert.deepEqual(result, { god: 'traveller', noclip: 'observer', reset: true });
  assert.equal(server.stats().online, 0);
  assert.equal(server.stats().rejected, 0);
});

test('the Lua fixture binds one stock dog to the requested production proxy and clears its squad', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.probe = readFileSync(new URL('../harness/zone-combat-live.script', import.meta.url), 'utf8');
    await lua.doString(String.raw`
      local files, callbacks, entities, objects = {}, {}, {}, {}
      local tag, key = string.rep('a',32), string.rep('b',32)
      local now, created, selected_vertex = 0, 0
      local function point(x,y,z)
          return {x=x,y=y,z=z,distance_to=function(a,b) return math.sqrt((a.x-b.x)^2+(a.y-b.y)^2+(a.z-b.z)^2) end}
      end
      local function object(id, name, section)
          return {id=function() return id end, name=function() return name end, section=function() return section end,
              alive=function() return true end, active_item=function() return nil end,
              position=function() return point(0,0,0) end, game_vertex_id=function() return 3 end}
      end
      local actor, target = object(1,'actor','actor'), object(22,'target','sim_default_stalker_0')
      objects[22], objects[23] = target, object(23,'other','sim_default_stalker_0')
      db = {actor=actor}
      function vector() return {set=function(_,x,y,z) return point(x,y,z) end} end
      function device() return {precache_frame=0} end
      function time_global() return now end
      function getFS() return {update_path=function(_,_,name) return name end} end
      function RegisterScriptCallback(name, cb) callbacks[name]=cb end
      level = {name=function() return 'l01_escape' end, object_by_id=function(id) return objects[id] end,
          vertex_id=function(p) selected_vertex=p;return 4 end, vertex_position=function() return selected_vertex end}
      local sim = {object=function(_,id) return entities[id] end, set_switch_online=function() end, set_switch_offline=function() end}
      function alife() return sim end
      SIMBOARD = {setup_squad_and_group=function() end}
      function alife_create(section,_,lvid,gvid)
          assert(section=='simulation_dog' and lvid==4 and gvid==3)
          created=created+1
          assert(created<=2 and not entities[30] and not entities[31] and not objects[31])
          local squad = {id=30,name=function() return 'squad' end,section_name=function() return section end}
          entities[30]=squad
          function squad:add_squad_member(dog)
              assert(dog=='dog_weak')
              entities[31]={id=31,name=function() return 'dog' end,section_name=function() return 'dog_weak' end}
              objects[31]=object(31,'dog','dog_weak')
              objects[31].set_enemy_callback=function(self,fn) self.filter=fn end
              return 31
          end
          function squad:remove_squad() entities[30]=nil;entities[31]=nil;objects[31]=nil end
          return squad
      end
      io.open = function(name, mode)
          if mode=='rb' then
              if not files[name] then return nil end
              return {read=function() return files[name] end, close=function() end}
          end
          return {write=function(_,value) files[name]=value end, close=function() end}
      end
      assert(loadstring(probe))()
      on_game_start()
      assert(not callbacks.actor_on_update)
      files['zonem/zone-combat-live-arm.txt']=tag..' l01_escape\n'
      files['zonem/worker-level.txt']='l02_garbage\n'
      on_game_start()
      assert(not callbacks.actor_on_update)
      files['zonem/worker-level.txt']='l01_escape\n'
      on_game_start()
      local function tick() now=now+101;callbacks.actor_on_update() end
      files['zonem/targets.txt']='1\n'..key..' 0.0000 0.0000 0.0000\nstrike-origin 1\nEND\n'
      files['zonem/target-status.txt']=key..' 22 true 0 nil\n'
      files['zonem/zone-combat-live-in.txt']=tag..' 1 fight '..key..' 23\n'
      tick()
      assert(created==0)
      files['zonem/zone-combat-live-in.txt']=tag..' 2 fight '..key..' 22\n'
      tick();tick();tick()
      assert(created==1 and objects[31].filter(objects[31],target))
      assert(not objects[31].filter(objects[31],objects[23]) and not objects[31].filter(objects[31],actor))
      assert(files['zonem/zone-combat-live-out.txt']:find(' ready '..key..' 1 22 31\nEND\n',1,true))
      files['zonem/zone-combat-live-in.txt']=tag..' 3 clear - 0\n'
      tick();tick()
      assert(files['zonem/zone-combat-live-out.txt']:find(' cleared - 1 0 31\nEND\n',1,true))
      assert(not entities[31] and not objects[31] and not files['zonem/attacks.txt'])
      files['zonem/zone-combat-live-in.txt']=tag..' 4 fight '..key..' 22\n'
      tick();tick()
      assert(created==2 and objects[31].filter(objects[31],target))
      assert(files['zonem/zone-combat-live-out.txt']:find(' 4 l01_escape ready '..key,1,true))
    `);
  } finally { lua.global.close(); }
});
