import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { Lua } from 'wasmoon-lua5.1';
import { writeScene } from '../client/bridge.mjs';
import { createPopulation } from '../src/population.mjs';
import { sceneDecoder, scenePacket } from '../src/replication.mjs';
import { connectSimulation } from '../src/simulation.mjs';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const host = source('dedicated/zonem_host.script');
const game = source('client/gamedata/scripts/zonem.script');
const render = source('client/gamedata/scripts/zonem_render.script');
const viewer = { id: 'viewer', level: 'l01_escape', x: 0, y: 0, z: 0 };
const scene = rows => ({ type: 'scene', rows, drops: [], peers: [] });
const jsonWire = value => JSON.parse(JSON.stringify(value));
const mailbox = frame => writeScene(frame, 'fixture', new Map(), new Map());
const model = String.raw`monsters\snork\snork`;
const base = 'n fixture 0 0 1 0 0.5 m snork_normal ' + model + ' -';

async function hostFrames() {
  const lua = await Lua.create();
  const frames = [];
  try {
    lua.ctx.capture = text => frames.push(text);
    await lua.doString(host + String.raw`
      local callbacks,files={}, {['zonem/worker-level.txt']='l01_escape\n'}
      function getFS() return {update_path=function(_,_,name) return name end} end
      io.open=function(name,mode)
          if mode=='rb' then
              if not files[name] then return end
              return {read=function() return files[name] end,close=function() return true end}
          end
          return {write=function(_,...) files[name]=table.concat({...});return true end,close=function() return true end}
      end
      function RegisterScriptCallback(name,cb) callbacks[name]=cb end
      local pos={x=0,y=0,z=1,getH=function() return 0 end}
      local actor={id=function() return 1 end}
      local npc={id=function() return 2 end,name=function() return 'snork_a' end,
          section=function() return 'snork_normal' end,is_monster=function() return true end,
          get_visual_name=function() return [[monsters\snork\snork]] end,
          position=function() return pos end,direction=function() return pos end,
          health=1,alive=function(self) return self.health>0 end}
      db={actor=actor,storage={[2]=true}}
      level={name=function() return 'l01_escape' end, object_by_id=function(id) if id==2 then return npc end end}
      local sim={switch_distance=function() return 2000 end,object=function() end}
      function alife() return sim end
      ini_sys={r_float_ex=function() return 2000 end}
      local now=0
      local function publication()
          now=now+200
          assert(worker_step(now))
          capture(files['zonem/population-out.txt'])
      end
      local function hit(yaw,bone,dir)
          dir=dir or {x=math.sin(-yaw),y=0,z=math.cos(yaw),getH=function() return yaw end}
          callbacks.monster_on_hit_callback(npc,0.1,dir,actor,bone)
      end
      publication()
      hit(math.pi/2,0); publication()
      hit(math.pi,32767); publication()
      hit(math.pi,32767); hit(-math.pi/2,8); publication()
      hit(0,9,{x=0,y=1,z=0,getH=function() return 0 end}); publication()
      hit(math.pi/2,65535); publication()
      hit(math.pi/2,-1); publication()
      hit(math.pi/2,32768); publication()
      hit(math.pi/2,1.5); publication()
      hit(0,9,{x=0,y=0,z=0,getH=function() return 0 end}); publication()
      hit(0,9,{x=math.huge,y=0,z=1,getH=function() return 0 end}); publication()
      hit(0,9,{x=0,y=0,z=1,getH=function() error('invalid direction') end}); publication()
      callbacks.npc_on_hit_callback(npc,0.1,{x=0,y=0,z=1,getH=function() return 0 end},actor,0)
      publication()
      npc.health=0.000001
      hit(math.pi,7); publication()
      npc.health=0
      hit(math.pi/2,7); publication()
      callbacks.server_entity_on_unregister({id=2})
      npc.health=1
      publication()
    `);
  } finally { lua.global.close(); }
  return frames;
}

test('stock callback evidence reaches the real worker connector and scene packets on the matching serial', async t => {
  const frames = await hostFrames();
  const dir = mkdtempSync(join(tmpdir(), 'zonem-creature-fx-'));
  const simulation = connectSimulation(dir);
  t.after(() => { simulation.close(); rmSync(dir, { recursive: true, force: true }); });
  const population = createPopulation(), decode = sceneDecoder(), peer = { npcDelta: true };
  const expected = [[undefined,undefined], [1,'left'], [2,'back'], [4,'right'], [5,'front'],
    ...Array.from({ length: 10 }, (_, i) => [i+6, undefined]), [undefined,undefined]];
  assert.equal(frames.length, expected.length);
  let identity;
  for (const [i, frame] of frames.entries()) {
    assert.equal(population.ingest(frame, i), true, frame);
    const [row] = population.view(viewer, i);
    assert.deepEqual([row.impact, row.impactSide], expected[i]);
    if (i === 0) identity = row.id;
    assert.equal(row.id === identity, i !== frames.length-1);
    const encoded = jsonWire(scenePacket(peer, scene([row])));
    assert.deepEqual(decode(encoded), scene([row]));
  }
  writeFileSync(join(dir, 'population-out.txt'), frames[1]);
  for (let tries=0; !simulation.ready() && tries<40; tries++) await wait(25);
  const [live] = simulation.view(viewer, performance.now());
  assert.deepEqual([live.id, live.impact, live.impactSide], [identity, 1, 'left']);
  assert.deepEqual(simulation.view({...viewer,level:'l02_garbage'}, performance.now()), []);
  const old = jsonWire(scenePacket({}, scene([live])));
  assert.match(mailbox(old), / - 1 0 - hit=1:left\n/);
  assert.doesNotMatch(mailbox(scene([{...live,impactSide:'left\nh forged'}])), /hit=/);
});

test('population validates directional suffixes, preserves legacy rows and expands changed evidence in deltas', () => {
  const packet = (seq, fields) => seq + '\n' + base + fields + '\nEND\n';
  const population = createPopulation();
  assert.equal(population.ingest(packet(1, ' 7:2'), 1), true);
  for (const invalid of [' hit=7:left', ' 7 hit=6:left', ' 7 hit=7:up', ' 7 hit=7:left hit=7:right',
    ' 7 hit=7:left story=-:-', ' 0:2 hit=0:left', ' 07 hit=7:left']) {
    assert.equal(population.ingest(packet(2, invalid), 2), false, invalid);
  }
  for (const invalid of [packet(2, ' 7 hit=7:left').replace('0.5 m', '0.00000 m'),
    packet(2, ' 7 hit=7:left').replace('0.5 m', '0.5 s')]) {
    assert.equal(population.ingest(invalid, 2), false);
  }
  assert.equal(population.ingest(packet(2, ' 7:2 hit=7:back story=-:fixture_story'), 2), true);
  const [row] = population.view(viewer, 2);
  assert.equal(row.impactSide, 'back');
  assert.equal(row.scriptStoryId, undefined);
  const projected = createPopulation(viewer.level, { project: rows => rows.map(r => ({...r, impactSide:'front'})) });
  assert.equal(projected.ingest(packet(1, ' 7 hit=7:back'), 1), false);
  const peer = { npcDelta: true }, decode = sceneDecoder();
  assert.deepEqual(decode(jsonWire(scenePacket(peer, scene([row])))).rows, [row]);
  const moved = {...row,x:2};
  const poseDelta = jsonWire(scenePacket(peer, scene([moved])));
  assert.deepEqual(poseDelta.npcDelta, [[0,2,0,1,0]]);
  assert.deepEqual(decode(poseDelta).rows, [moved]);
  const {impactSide, ...legacy} = moved;
  const cleared = jsonWire(scenePacket(peer, scene([legacy])));
  assert.deepEqual(cleared.npcDelta, [legacy]);
  assert.deepEqual(decode(cleared).rows, [legacy]);
  assert.doesNotMatch(mailbox(scene([legacy])), /hit=/);
});

test('Lua mailbox and renderer consume a fresh directional hit once, with stock fallback', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.clientSource = game;
    const npc = {id:'fixture',kind:'m',section:'snork_normal',model,target:'-',x:0,y:0,z:0,yaw:0,hp:1,impact:7};
    lua.ctx.initial = mailbox(scene([{...npc,impactSide:'front'}]));
    lua.ctx.fresh = mailbox(scene([{...npc,impact:8,impactSide:'left'}]));
    lua.ctx.legacy = mailbox(scene([{...npc,impact:9}]));
    await lua.doString(render + String.raw`
      local parse = assert(loadstring(clientSource .. '\nreturn population_row'))()
      local function row(mail)
          local data=mail:match('\n(n [^\n]+)')
          local fields={}
          for field in data:gmatch('%S+') do fields[#fields+1]=field end
          return parse(fields)
      end
      local calls,cycles,roots={},{},{}
      local body={play_motion=function(_,clip) cycles[#cycles+1]=clip;return 300 end}
      function body:play_creature_hit_fx(side)
          calls[#calls+1]=side
          return true
      end
      level={get_attachment=function(id) return roots[id] end,remove_attachment=function(id) roots[id]=nil end}
      create_root=function(id)
          local root={get_attachment=function() return body end, add_attachment=function() return body end,
              set_position=function() end,set_rotation=function() end}
          roots[id]=root
          return root,true
      end
      prepare_visual=function() return true end
      population_model=function(path)
          local family=path:match('^monsters\\([^\\]+)\\')
          return path,{animated=true,cycles=mutant_family_cycles[family],lift_mutant=0}
      end
      local start,hit,old=row(initial),row(fresh),row(legacy)
      assert(start.impactSide=='front' and hit.impactSide=='left' and old.impactSide==nil)
      assert(row(fresh:gsub('hit=8:left','hit=7:left')).impactSide==nil)
      assert(row(fresh:gsub('hit=8:left','hit=8:down')).impactSide==nil)
      accept_population({start},0)
      assert(#calls==0 and #inspect_creature_hit_fx()==0)
      accept_population({hit},20)
      assert(#calls==1 and calls[1]=='left' and #cycles==1 and not population.fixture.recover)
      assert(inspect_creature_hit_fx()[1]:match('^fixture 8 left 20 monsters'))
      accept_population({hit},30)
      accept_population({start},40)
      accept_population({old},50)
      assert(#calls==1)
      local dead=row(fresh)
      dead.impact,dead.hp=10,0
      accept_population({dead},60)
      assert(#calls==1 and #inspect_creature_hit_fx()==0 and population.fixture.dead)
      accept_population({},70)
      accept_population({hit},80)
      assert(#calls==1)
      local combined=row(fresh)
      combined.impact,combined.attack=9,1
      accept_population({combined},85)
      assert(#calls==2 and population.fixture.reaction.kind=='attack')
      accept_population({},88)
      accept_population({hit},89)
      body.play_creature_hit_fx=nil
      local next=row(fresh)
      next.impact=9
      accept_population({next},90)
      assert(not population.fixture.recover and #calls==2)
      next=row(fresh)
      next.id,next.model='dog',[[monsters\dog\dog_brown]]
      accept_population({next},100)
      next.impact=9
      accept_population({next},110)
      assert(cycles[#cycles]=='critical_hit_torso_0' and population.dog.reaction.kind=='hit')
    `);
  } finally { lua.global.close(); }
});
