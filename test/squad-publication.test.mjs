import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {connectSimulation} from '../src/simulation.mjs';
import { renameSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { attachSquadPopulation, runSquadPublicationFixture } from '../harness/squad-publication.mjs';
import { openStoryWorld, openMigration } from '../src/migration.mjs';
import { openSquadAuthority } from '../src/squad-authority.mjs';
import { createSquadPublication } from '../src/squad-publication.mjs';

const key = (char) => char.repeat(32);
const epoch = (digit) => digit.padStart(29, '0');
const owner = { level: 'l01_escape', world: key('1'), epoch: epoch('1') };
const squad = { id: key('a'), commander: key('b'), members: ['b', 'c', 'd'].map(key) };
const proof = (member, roster = squad) => `${roster.id}:${member}:${roster.commander}:${roster.members.join(',')}`;
const row = (id, evidence, target = '-', extra = '') =>
  `n ${id} 0 0 2 0 1 s stock actors/model ${target}${extra}${evidence === undefined ? '' : ` squad=${evidence}`}`;
const frame = (seq, rows, boot = owner.epoch) => [`${seq} squad-v1 ${boot}`, ...rows, 'END', ''].join('\n');

function fixture(t, storyRegistry) {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-test-squad-publication-'));
  const authority = openSquadAuthority(join(dir, 'squads.sqlite'));
  t.after(() => {
    authority.close();
    rmSync(dir, { recursive: true, force: true });
  });
  authority.register(squad, owner);
  return { dir, authority, gate: createSquadPublication({ authority, storyRegistry }) };
}

test('dedicated worker identity survives supervisor restart and rename, never a checkpoint tree copy',async t=>{
  const base=mkdtempSync(join(tmpdir(),'zonem-squad-worker-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const path=join(base,'world.sqlite'), original=mkdtempSync(join(base,'owner-'));
  const clone=join(base,'clone'), relocated=join(base,'renamed'), level=owner.level;
  const roster=openSquadAuthority(path);
  try {
    const worker=roster.worker(level,original);
    roster.register(squad,worker);
    assert.throws(()=>roster.worker('l02_garbage',original),/different map/);
  } finally {roster.close()}
  assert.throws(()=>openStoryWorld(path),/managed squads/);
  const run=async (root,n)=>{
    const story=openStoryWorld(path,{squadTracking:true});
    let scene;
    try {
      const boot=epoch(String(n));
      writeFileSync(join(root,'worker-epoch.txt'),boot+'\n');
      writeFileSync(join(root,'population-out.txt'),frame(1,[row('tracked',proof(squad.commander)),row('ordinary','-')],boot));
      scene=connectSimulation(root,level,story.forWorker(level,root,boot));
      for(let i=0;i<150&&!scene.ready();i++)await delay(20);
      return scene.view({x:0,y:0,z:2,level},performance.now()).map(r=>r.id);
    } finally {scene?.close();story.close()}
  };
  assert.deepEqual(await run(original,1),['ordinary','tracked']);
  cpSync(original,clone,{recursive:true});
  renameSync(original,relocated);
  assert.deepEqual(await run(clone,2),['ordinary']);
  assert.deepEqual(await run(relocated,3),['ordinary','tracked']);
});

test('managed simulation reads inline roster evidence only in its own worker epoch',async t=>{
  const {dir,gate}=fixture(t);
  writeFileSync(join(dir,'worker-epoch.txt'),owner.epoch+'\n');
  const stale=gate.forWorker({...owner,epoch:epoch('2')});
  assert.throws(()=>connectSimulation(dir,owner.level,{squadBinding:stale}),/epoch/);
  const rows=[row('tracked',proof(squad.members[0])),row('ordinary','-')];
  const mailbox=join(dir,'population-out.txt');
  writeFileSync(mailbox,frame(1,rows));
  const binding=gate.forWorker(owner);
  const scene=connectSimulation(dir,owner.level,{squadBinding:binding});
  try {
    const view=()=>scene.view({x:0,y:0,z:2,level:owner.level},performance.now());
    for(let i=0;i<100&&!scene.ready();i++)await delay(20);
    assert.deepEqual(view().map(r=>r.id),['ordinary','tracked']);
    assert.ok(view().every(r=>!('storyKey' in r)));
    writeFileSync(mailbox,frame(2,rows,epoch('2')));
    for(let i=0;i<50&&view().length;i++)await delay(20);
    assert.deepEqual(view(),[]);
  } finally {scene.close();}
});

test('same-map clone and a pending lease fence squad rows while ordinary rows keep publishing', () => {
  const { before, during } = runSquadPublicationFixture();
  assert.equal(before.source.length, 4);
  assert.deepEqual(before.clone, ['local']);
  assert.deepEqual(during.source, ['local']);
  assert.deepEqual(during.clone, ['local']);
});

test('a committed handoff makes the destination authoritative only after a fresh population frame', (t) => {
  const { authority, gate } = fixture(t);
  const target = { level: 'l02_garbage', world: key('2'), epoch: epoch('2') };
  const source = attachSquadPopulation(gate, owner), destination = attachSquadPopulation(gate, target);
  t.after(source.close);
  t.after(destination.close);
  const managed = row('npc', proof(squad.commander));
  assert.equal(source.ingest(frame(1, [managed]), 1), true);
  assert.ok(source.get('npc', 1));
  const checkpoint = 'e'.repeat(64);
  const lease = authority.begin(squad.id, { source: owner, expectedRevision: 1, destination: target, checkpoint });
  assert.ok(lease);
  assert.equal(source.get('npc', 2), undefined);
  assert.equal(destination.ingest(frame(1, [managed], target.epoch), 2), true);
  assert.equal(destination.get('npc', 2), undefined);
  assert.equal(authority.reconcile(squad.id, lease, {
    source: { worker: owner, lease, checkpoint, squad, state: 'retired' },
    destination: { worker: target, lease, checkpoint, squad, state: 'staged' },
  }), true);
  assert.equal(destination.get('npc', 3), undefined);
  assert.equal(destination.ingest(frame(2, [managed], target.epoch), 3), true);
  assert.ok(destination.get('npc', 3));
  assert.equal(source.ingest(frame(2, [managed]), 3), true);
  assert.equal(source.get('npc', 3), undefined);
});

test('rejects incomplete, duplicate, conflicting and downgraded bindings without losing ordinary population', (t) => {
  const { gate } = fixture(t);
  const population = attachSquadPopulation(gate, owner);
  t.after(population.close);
  const leader = row('leader', proof(squad.commander));
  const other = row('ordinary', '-', 'leader');
  const initial = frame(1, [leader, other, row('unclassified', undefined)]);
  assert.equal(population.ingest(initial, 1), true);
  const old = population.get('leader', 1);
  assert.ok(old);
  assert.equal(population.get('unclassified', 1), undefined);
  assert.equal(population.ingest(initial.slice(0, -4), 2), false);
  assert.equal(population.get('leader', 2), old);
  let sequence = 1;
  for (const rows of [
    [row('dupe', proof(squad.commander))],
    [row('conflict', `?:${squad.id}:${squad.members[1]}`)],
    [row('conflict', proof(squad.members[1], { ...squad, commander: squad.members[1] }))],
    [row('conflict', proof(squad.members[1], { ...squad, members: [squad.commander, squad.members[1]] }))],
  ]) {
    const seq = ++sequence;
    assert.equal(population.ingest(frame(seq, [leader, other, ...rows]), seq), true);
    assert.equal(population.get('leader', seq), undefined);
    assert.equal(population.get('ordinary', seq).target, '-');
  }
  const restoredSeq = sequence + 1;
  assert.equal(population.ingest(frame(restoredSeq, [leader, other]), restoredSeq), true);
  assert.notEqual(population.get('leader', restoredSeq).migrationRevision, old.migrationRevision);
  const malformed = restoredSeq + 1;
  assert.equal(population.ingest(frame(malformed, [leader, other]).replace('squad-v1', 'squad-v2'), malformed), false);
  assert.equal(population.get('leader', malformed), undefined);
  assert.ok(population.get('ordinary', malformed));
  const downgrade = malformed + 1;
  assert.equal(population.ingest(frame(downgrade, [row('leader', '-'), other]), downgrade), true);
  assert.equal(population.get('leader', downgrade), undefined);
  const recovered = downgrade + 1;
  assert.equal(population.ingest(frame(recovered, [leader, other]), recovered), true);
  assert.ok(population.get('leader', recovered));
});

test('replacement attachment fences an old epoch and only current squad rows carry action stamps', (t) => {
  const { gate } = fixture(t);
  const first = attachSquadPopulation(gate, owner);
  const original = row('npc', proof(squad.commander));
  const ordinary = row('local', '-');
  first.ingest(frame(1, [original, ordinary]), 1);
  const initial = first.get('npc', 1);
  first.ingest(frame(2, [original, ordinary]), 2);
  assert.equal(first.get('npc', 2).migrationRevision, initial.migrationRevision);
  assert.equal(first.get('npc', 2).storyKey, `squad:${squad.id}:${squad.commander}`);
  assert.equal(Object.hasOwn(first.view({ level: owner.level, x: 0, y: 0, z: 0 }, 2)[0], 'storyKey'), false);
  assert.equal(first.ingest(frame(1, [original, ordinary], epoch('2')), 3), false);
  assert.equal(first.get('local', 3), undefined);
  assert.equal(first.get('npc', 3), undefined);
  const second = attachSquadPopulation(gate, { ...owner, epoch: epoch('2') });
  t.after(second.close);
  assert.equal(first.get('npc', 2), undefined);
  assert.equal(first.ingest(frame(3, [original]), 3), false);
  first.close();
  assert.equal(second.ingest(frame(1, [original], epoch('2')), 3), true);
  assert.ok(second.get('npc', 3));
});

test('an untracked story NPC keeps its story gate and cannot target a fenced squad row', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const story = openMigration(db, [{ home: owner.level, section: 'story_npc', nativeStoryId: 83 }]);
  const { authority, gate } = fixture(t, story);
  const population = attachSquadPopulation(gate, owner);
  t.after(population.close);
  const actor = 'n story 0 0 2 0 1 s story_npc actors/model npc story=83:- squad=-';
  assert.equal(population.ingest(frame(1, [actor, row('npc', proof(squad.commander))]), 1), true);
  assert.equal(population.get('story', 1).storyKey, 'story:n:83');
  assert.ok(authority.begin(squad.id, { source: owner, expectedRevision: 1,
    destination: { level: 'l02_garbage', world: key('3') }, checkpoint: 'e'.repeat(64) }));
  assert.equal(population.view({ level: owner.level, x: 0, y: 0, z: 0 }, 2)[0].target, '-');
  assert.equal(population.ingest(frame(2, [actor, row('npc', proof(squad.commander))]), 2), true);
  assert.equal(population.get('story', 2).target, '-');
});

test('Lua emits trusted tags only from the matching ALife group and explicit untracked evidence', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.probe = readFileSync(new URL('../dedicated/zonem_squad_publication.script', import.meta.url), 'utf8');
    lua.ctx.groupTag = squad.id;
    lua.ctx.memberA = squad.members[0];
    lua.ctx.memberB = squad.members[1];
    lua.ctx.memberC = squad.members[2];
    await lua.doString(String.raw`
      local objects, saved, roster = {}, {}, {}
      clsid = { online_offline_group_s = 1 }
      USE_MARSHAL = true
      for index, memberTag in ipairs({memberA, memberB, memberC}) do
        local id = index + 20
        local member = { id = id, group_id = 17, name = function() return 'npc' .. id end,
          section_name = function() return 'stock' end }
        objects[id] = member
        saved[id] = { group = groupTag, tag = memberTag, name = member:name(), section = 'stock' }
        roster[index] = { id = id, object = member }
      end
      objects[17] = { id = 17, name = function() return 'group' end, section_name = function() return 'squad' end,
        clsid = function() return 1 end, npc_count = function() return 3 end, commander_id = function() return 21 end,
        squad_members = function() local i = 0; return function() i = i + 1; return roster[i] end end }
      saved[17] = { tag = groupTag, name = 'group', section = 'squad' }
      objects[40] = { id = 40, group_id = 65535, name = function() return 'regular' end,
        section_name = function() return 'stock' end }
      function se_load_var(id, name, key)
        assert(objects[id]:name() == name)
        assert(key == 'zonem_squad_world_probe' or key == 'zonem_squad_roster_live_member')
        return saved[id]
      end
      local sim = { object = function(_, id) return objects[id] end }
      assert(loadstring(probe))()
      tracked = evidence(sim, 21, 'stock')
      ordinary = evidence(sim, 40, 'stock')
      wrong_section = evidence(sim, 21, 'other')
      saved[22] = nil
      incomplete = evidence(sim, 21, 'stock')
      objects[21].group_id = 65535
      departed = evidence(sim, 21, 'stock')
      local member = objects[21]
      member.online, member.alive = true, function() return false end
      local body = { id = function() return 21 end, name = member.name, section = member.section_name,
        alive = function() return false end, death_time = function() return 20 end }
      level = { object_by_id = function() return body end }
      detached_body = evidence(sim, 21, 'stock')
      body.death_time = function() return 0 end
      no_death = evidence(sim, 21, 'stock')
      USE_MARSHAL = false
      no_marshal = evidence(sim, 40, 'stock')
    `);
    assert.equal(lua.ctx.tracked, ` squad=${proof(squad.commander)}`);
    assert.equal(lua.ctx.ordinary, ' squad=-');
    assert.equal(lua.ctx.wrong_section, ' squad=?');
    assert.equal(lua.ctx.incomplete, ` squad=?:${squad.id}:${squad.commander}`);
    assert.equal(lua.ctx.detached_body, ` squad=${squad.id}:${squad.commander}:dead`);
    assert.equal(lua.ctx.no_death, ` squad=?:${squad.id}:${squad.commander}`);
    assert.equal(lua.ctx.departed, ` squad=?:${squad.id}:${squad.commander}`);
    assert.equal(lua.ctx.no_marshal, ' squad=?');
  } finally { lua.global.close(); }
});

const body = (id, member) => row(id, squad.id + ':' + member + ':dead').replace(' 1 s ', ' 0 s ');

test('a detached commander stays visible, survivors keep their native leader and a stale save cannot revive him', (t) => {
  const { dir, authority, gate } = fixture(t);
  const [a, b, c] = squad.members;
  const survivors = { ...squad, commander: b, members: [b, c] };
  const living = row('leader', proof(a));
  const death = body('leader', a);
  const second = row('next', proof(b, survivors));
  const source = attachSquadPopulation(gate, owner);
  t.after(source.close);
  assert.ok(source.ingest(frame(1, [living]), 1));
  const before = source.get('leader', 1);
  assert.ok(source.ingest(frame(2, [second, death]), 2));
  assert.equal(source.get('leader', 2).hp, 0);
  assert.equal(source.get('leader', 2).storyKey, before.storyKey);
  assert.notEqual(source.get('leader', 2).migrationRevision, before.migrationRevision);
  assert.equal(source.get('next', 2).hp, 1);
  assert.ok(source.ingest(frame(3, [death, second]), 3));
  assert.equal(authority.revision(squad.id, owner), 2);
  assert.equal(authority.begin(squad.id, {source: owner, expectedRevision: 2,
    destination: {level:'l02_garbage', world:key('2')}, checkpoint:'e'.repeat(64)}), undefined);
  const db = openSquadAuthority(join(dir, 'squads.sqlite'));
  try {
    const fresh = attachSquadPopulation(createSquadPublication({authority: db}), owner);
    t.after(fresh.close);
    assert.ok(fresh.ingest(frame(1, [living, row('next', proof(b))]), 4));
    assert.equal(fresh.get('leader', 4), undefined);
    assert.equal(fresh.get('next', 4), undefined);
    assert.ok(fresh.ingest(frame(2, [death, second]), 5));
    assert.equal(fresh.get('leader', 5).hp, 0);
    assert.ok(fresh.get('next', 5));
    assert.ok(fresh.ingest(frame(3, [body('next', b), body('final', c)]), 6));
    assert.equal(fresh.get('next', 6).hp, 0);
    assert.equal(fresh.get('final', 6).hp, 0);
    assert.equal(authority.revision(squad.id, owner), 3);
    assert.equal(source.get('leader', 6), undefined);
  } finally { db.close(); }
});

test('wrong owners, duplicate tags, live bodies, foreign members and transfers cannot record a casualty', (t) => {
  const { authority, gate } = fixture(t);
  const a = squad.commander;
  const dead = body('victim', a);
  const source = attachSquadPopulation(gate, owner);
  const clone = attachSquadPopulation(gate, {...owner, world:key('3')});
  t.after(source.close);
  t.after(clone.close);
  assert.ok(clone.ingest(frame(1, [dead]), 1));
  assert.equal(clone.get('victim', 1), undefined);
  for (const [index, rows] of [
    [dead, body('other', a)], [dead, row('alive', proof(a))],
    [row('victim', squad.id + ':' + a + ':dead')], [body('victim', key('9'))],
    [dead + ':ignored'],
  ].entries()) {
    assert.ok(source.ingest(frame(index + 1, rows), index + 1));
    assert.equal(source.get('victim', index + 1), undefined);
    assert.equal(authority.revision(squad.id, owner), 1);
  }
  assert.ok(authority.begin(squad.id, {source: owner, expectedRevision: 1,
    destination: {level:'l02_garbage', world:key('2')}, checkpoint:'e'.repeat(64)}));
  assert.ok(source.ingest(frame(6, [dead]), 6));
  assert.equal(source.get('victim', 6), undefined);
  assert.equal(authority.inspect(squad.id).revision, 2);
});

test('automatic enrollment requires every stock tag from this worker boot and survives an owner restart', async (t) => {
  const { authority, gate } = fixture(t);
  const prefix = 'cdef'.repeat(6);
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  lua.ctx.code = readFileSync(new URL('../dedicated/zonem_squad_publication.script', import.meta.url), 'utf8');
  lua.ctx.prefix = prefix;
  await lua.doString(`
    assert(loadstring(code))()
    USE_MARSHAL = true
    clsid = { online_offline_group_s = 99 }
    local saved, objects, living, members = {}, {}, {}, {}
    local writes, authored, proxy = 0, false, false
    local function story(sim,id) if authored and id == 22 then return 'authored' end end
    local proxies = { owns = function(id) return proxy and id == 22 end }
    function IsStalker(obj) return obj.id > 20 end
    function se_load_var(id) return saved[id] end
    function se_save_var(id, name, key, value)
        assert(not saved[id] and name == objects[id]:name())
        writes, saved[id] = writes + 1, value
    end
    local group = { id=17, name=function() return 'group_17' end, clsid=function() return 99 end,
        section_name=function() return 'stalker_sim_squad_novice' end,
        commander_id=function() return 21 end, npc_count=function() return 2 end,
        squad_members=function() local i=0; return function() i=i+1;return members[i] end end }
    objects[17] = group
    for i=21,22 do
        local obj = {id=i, group_id=17, online=true, name=function() return 'ordinary_'..i end,
            section_name=function() return 'sim_default_stalker_0' end, alive=function() return true end}
        objects[i] = obj
        living[i] = {id=function() return i end, name=obj.name, section=obj.section_name, alive=obj.alive}
        members[#members+1] = {id=i,object=obj}
    end
    level = {object_by_id=function(id) return living[id] end}
    local sim = {object=function(_,id) return objects[id] end}
    local function sample(id,ns) return evidence(sim,id,'sim_default_stalker_0',ns,story,proxies) end
    assert(sample(21,nil)==' squad=-')
    authored=true; assert(sample(21,prefix)==' squad=-'); authored=false
    proxy=true; assert(sample(21,prefix)==' squad=-'); proxy=false
    objects[22].online=false; assert(sample(21,prefix)==' squad=-'); objects[22].online=true
    assert(writes==0)
    first=sample(21,prefix); second=sample(22,prefix)
    assert(writes==3 and #first>100)
    assert(first==sample(21,nil) and second==sample(22,string.rep('e',24)) and writes==3)
    groupTag=saved[17].tag
  `);
  const roster = [lua.ctx.first, lua.ctx.second].map((data,i) =>
    row('npc'+i, data.slice(7)).replace(' stock ', ' sim_default_stalker_0 '));
  const id = lua.ctx.groupTag;
  const stale = attachSquadPopulation(gate, {...owner, world:key('9'), enrollment:'e'.repeat(24)});
  t.after(stale.close);
  assert.ok(stale.ingest(frame(1, roster), 1));
  assert.equal(stale.get('npc0', 1), undefined);
  const current = attachSquadPopulation(gate, {...owner, enrollment:prefix});
  t.after(current.close);
  assert.ok(current.ingest(frame(1, [roster[0]]), 1));
  assert.equal(authority.inspect(id), undefined);
  assert.ok(current.ingest(frame(2, roster), 2));
  assert.equal(current.get('npc0', 2).hp, 1);
  assert.equal(current.get('npc1', 2).hp, 1);
  assert.equal(authority.revision(id, owner), 1);
  assert.ok(stale.ingest(frame(2, roster), 2));
  assert.equal(stale.get('npc0', 2), undefined);
  const restored = attachSquadPopulation(gate, {...owner,epoch:epoch('3'),enrollment:'b'.repeat(24)});
  t.after(restored.close);
  assert.ok(restored.ingest(frame(1, roster, epoch('3')), 3));
  assert.equal(restored.get('npc1',3).hp, 1);
  assert.equal(current.get('npc1',3), undefined);
  assert.equal(authority.revision(id, owner), 1);
});

test('seed bindings precede story claims, preserve duplicate checks and revoke cached targets',async t=>{
  const {createSquadCopyFence}=await import('../src/squad-copy-fence.mjs');
  const {authority}=fixture(t);
  const clone={level:'l02_garbage',world:key('2'),epoch:epoch('2')};
  const section='sim_default_stalker_0';
  const copyFence=createSquadCopyFence({authority,branches:[owner,clone],cohorts:[{
    group:squad.id, roster:squad.members.map((member,i)=>({member,engineId:102+i,section}))
  }]});
  const seen=[];
  const storyRegistry={attach:level=>level,isCurrent:()=>true,project(level,rows) {
    seen.push(rows.map(r=>r.id));
    return rows;
  }};
  const gate=createSquadPublication({authority,copyFence,storyRegistry});
  const source=attachSquadPopulation(gate,owner), other=attachSquadPopulation(gate,clone);
  const member='e102_123';
  const actor=(id,tag)=>row(id,tag).replace(' s stock ',' s '+section+' ');
  const witness=row('local','-',member);
  const canonical=actor(member,proof(squad.commander));
  assert.ok(other.ingest(frame(1,[actor(member,'-'),actor('e103_456',proof(squad.members[1])),witness],clone.epoch),1));
  assert.deepEqual(seen.at(-1),['local']);
  assert.equal(other.get(member,1),undefined);
  assert.equal(other.get('local',1).target,'-');
  assert.ok(source.ingest(frame(1,[canonical,witness],owner.epoch),1));
  assert.equal(source.get('local',1).target,member);
  // A rejected row claiming the same member still invalidates the duplicate.
  assert.ok(source.ingest(frame(2,[canonical,actor('e999_123',proof(squad.commander)),witness]),2));
  assert.equal(source.get(member,2),undefined);
  assert.ok(source.ingest(frame(3,[canonical,witness]),3));
  assert.ok(source.get(member,3));
  assert.ok(authority.begin(squad.id,{source:owner,destination:clone,expectedRevision:1,checkpoint:'1'.repeat(64)}));
  assert.equal(source.get(member,4),undefined);
  // The raw row remains the immutable host observation. Only the scene
  // exposed to other players should scrub its now-unavailable target.
  assert.equal(source.get('local',4).target,member);
  const visible=source.view({level:owner.level,x:0,y:0,z:0},4);
  assert.deepEqual(visible.map(row=>[row.id,row.target]),[['local','-']]);
  assert.equal(other.get(member,4),undefined);
  assert.throws(()=>createSquadPublication({authority,copyFence:{}}),/copy fence/);
});

test('story world restores the verified branch filter before the first worker frame',t=>{
  const dir=mkdtempSync(join(tmpdir(),'zonem-seed-world-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'world.sqlite');
  const authority=openSquadAuthority(file);
  const roots=['cordon','garbage'].map(prefix=>{
    const root=mkdtempSync(join(dir,prefix));
    writeFileSync(join(root,'.zonem-host'),'ZoneM host worker\n');
    return root;
  });
  const branches=['l01_escape','l02_garbage'].map((level,i)=>authority.worker(level,roots[i]));
  authority.register(squad,branches[0]);
  authority.close();
  const section='sim_default_stalker_0';
  const roster=squad.members.map((member,i)=>({member,engineId:102+i,section}));
  const squadSeed={branches,cohorts:[{group:squad.id,roster}]};
  assert.throws(()=>openStoryWorld(file,{squadSeed}),/require squadTracking/);
  for(const seed of [squadSeed,undefined]){
    const story=openStoryWorld(file,{squadTracking:true,squadSeed:seed});
    try {
      for(const [index,worker] of branches.entries()){
        const boot=epoch(String(index+1));
        const {squadBinding}=story.forWorker(worker.level,roots[index],boot);
        const population=attachSquadPopulation({forWorker:()=>squadBinding},worker);
        try {
          const member='e102_123';
          const actor=tag=>row(member,tag).replace(' s stock ',' s '+section+' ');
          assert.ok(population.ingest(frame(1,[actor('-'),row('other','-')],boot),1));
          assert.equal(population.get(member,1),undefined);
          assert.ok(population.get('other',1));
          assert.ok(population.ingest(frame(2,[actor(proof(squad.commander))],boot),2));
          assert.equal(Boolean(population.get(member,2)),index===0);
        } finally {population.close()}
      }
    } finally {story.close()}
    assert.throws(()=>openStoryWorld(file),/managed squads/);
    assert.throws(()=>openStoryWorld(file,{squadTracking:true,squadSeed:{...squadSeed,branches:branches.slice(0,1)}}),/retain/);
  }
});
