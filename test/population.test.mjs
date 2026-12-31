import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openMigration } from '../src/migration.mjs';
import { createPopulation } from '../src/population.mjs';

const cordon = { level: 'l01_escape', x: 0, y: 0, z: 0 };
const stalker = {
  id: 'stalker-1', x: 10, y: 0, z: 0, yaw: 0.25, hp: 1, kind: 's',
  section: 'esc_stalker', model: 'actors\\stalker_neutral\\stalker_neutral_1', target: '-',
};
const mutant = {
  ...stalker, id: 'dog-1', x: -5, hp: 0.55, kind: 'm',
  section: 'dog_normal', model: 'monsters\\dog\\dog.ogf', target: 'stalker-1',
};
const row = ({ id, x, y, z, yaw, hp, kind, section, model, target }) =>
  `n ${id} ${x} ${y} ${z} ${yaw} ${hp} ${kind} ${section} ${model} ${target}`;
const frame = (seq, ...rows) => [seq, ...rows.map(row), 'END', ''].join('\n');
const taggedFrame = (seq, ...lines) => [seq, ...lines, 'END', ''].join('\n');
const wolf = { ...stalker, section: 'esc_2_12_stalker_wolf' };
const fanatic = { ...stalker, id: 'fanatic', section: 'esc_2_12_stalker_fanat' };

test('resting corpse pose is shared across views and loot, and resets on relocation, falling, revival or removal', () => {
  const pop = createPopulation();
  const body = { ...stalker, hp: 0 };
  const moved = { ...body, x: body.x + 0.61, yaw: body.yaw + 0.28, y: 0.05 };
  const see = (seq, pose, expected) => {
    assert.equal(pop.ingest(frame(seq, pose), seq * 100), true);
    assert.deepEqual(pop.get(pose.id, seq * 100), expected);
    for (const x of [-20, 30]) assert.deepEqual(pop.view({...cordon,x}, seq * 100), [expected]);
  };
  see(1, body, body);
  see(2, moved, body);
  const fall = { ...moved, y: -0.65 };
  see(3, fall, fall);
  see(4, {...fall,x:12}, {...fall,x:12});
  see(5, stalker, stalker);
  see(6, moved, moved);
  assert.equal(pop.ingest(frame(7), 700), true);
  see(8, body, body);
  see(9, {...moved,section:'other'}, {...moved,section:'other'});
  see(60, moved, moved);
});

test('late Cordon viewers see the current host snapshot and get returns its exact row', () => {
  const pop = createPopulation();
  assert.equal(pop.ready(100), false);
  assert.deepEqual(pop.view(cordon, 100), []);
  assert.equal(pop.get(stalker.id, 100), undefined);
  assert.equal(pop.ingest(frame(0, mutant, stalker), 200), true);
  assert.equal(pop.ready(201), true);
  assert.deepEqual(pop.view(cordon, 500), [mutant, stalker]);
  assert.deepEqual(pop.get(mutant.id, 500), mutant);
  assert.equal(pop.get('missing', 500), undefined);
  assert.deepEqual(pop.view({ ...cordon, level: 'l02_garbage' }, 500), []);
  assert.deepEqual(pop.view({ ...cordon, x: Infinity }, 500), []);
  assert.throws(() => { pop.get(stalker.id, 500).hp = 0; }, TypeError);
});

test('a complete snapshot replaces rows, publishes a lethal observation, and removes departures', () => {
  const pop = createPopulation();
  assert.equal(pop.ingest(frame(10, stalker, mutant), 100), true);
  const corpse = { ...stalker, hp: 0, x: 8 };
  assert.equal(pop.ingest(frame(11, corpse), 110), true);
  assert.equal(pop.get(mutant.id, 110), undefined);
  assert.deepEqual(pop.view(cordon, 110), [corpse]);
  assert.equal(pop.ingest(frame(12), 120), true);
  assert.equal(pop.ready(120), true);
  assert.deepEqual(pop.view(cordon, 120), []);
  assert.equal(pop.get(stalker.id, 120), undefined);
});

test('invalid or partial snapshots leave rows, sequence and expiry unchanged', () => {
  const pop = createPopulation();
  assert.equal(pop.ingest(frame(1, stalker), 100), true);
  for (const invalid of [
    frame(2, stalker).slice(0, -1),
    frame(2, stalker).replaceAll('\n', '\r\n'),
    frame(2, stalker) + 'extra\n',
    frame(2, stalker, stalker),
    frame(2, stalker, { ...mutant, kind: 'x' }),
    frame(2, stalker, { ...mutant, hp: 1.01 }),
    frame(2, stalker, { ...mutant, yaw: 4 }),
    frame(2, stalker, { ...mutant, x: Infinity }),
    frame(2, stalker, { ...mutant, x: '0x10' }),
    frame(2, stalker, { ...mutant, target: 'untracked' }),
    frame(2, stalker, { ...mutant, target: mutant.id }),
    frame(2, stalker, { ...mutant, section: 'a'.repeat(97) }),
    frame(9007199254740992, stalker),
  ]) {
    assert.equal(pop.ingest(invalid, 1000), false, invalid);
    assert.deepEqual(pop.view(cordon, 1000), [stalker]);
  }
  assert.equal(pop.ready(5100), false);
  assert.equal(pop.ingest(frame(2, stalker, mutant), 5100), true);
  assert.equal(pop.ready(5100), true);
});

test('model paths are ASCII relative visuals with only an optional OGF extension', () => {
  const pop = createPopulation();
  for (const model of [
    'actors\\..\\x', 'actors/../x.ogf', '../x', './actors/x', 'C:\\actors\\x', '/actors/x',
    '\\\\host\\x', 'actors\\', 'actors//x', 'actors/x.dds', 'actors/x.ogf.exe', 'actors/stälker',
    'actors/x%2f..', 'actors/x\u0000', 'actors/x\r', 'actors/x\v', 'x'.repeat(257),
  ]) {
    assert.equal(pop.ingest(frame(1, { ...stalker, model }), 1), false, model);
  }
  for (const [seq, model] of ['actor_model', 'actors/model.OGF', 'monsters\\dog\\dog.ogf'].entries()) {
    assert.equal(pop.ingest(frame(seq, { ...stalker, model }), 2 + seq), true);
    assert.equal(pop.get(stalker.id, 2 + seq).model, model);
  }
});

test('duplicate sequences cannot refresh the lease and older files cannot reappear after expiry', () => {
  const pop = createPopulation();
  assert.equal(pop.ingest(frame(12, stalker), 100), true);
  assert.equal(pop.ready(99), false);
  assert.equal(pop.ingest(frame(13), 99), false);
  assert.equal(pop.ingest(frame(12), 5099), false);
  assert.equal(pop.ready(5099), true);
  assert.deepEqual(pop.get(stalker.id, 5099), stalker);
  assert.equal(pop.ready(5100), false);
  assert.deepEqual(pop.view(cordon, 5100), []);
  assert.equal(pop.get(stalker.id, 5100), undefined);
  assert.equal(pop.ingest(frame(11, stalker), 6000), false);
  assert.equal(pop.ingest(frame(12, stalker), 6000), false);
  assert.equal(pop.ready(6000), false);
  assert.equal(pop.ingest(frame(13), 6000), true);
  assert.equal(pop.ready(6000), true);
});

test('interest is the nearest 112 within 120 metres in 3D, ordered by distance and then ID', () => {
  const pop = createPopulation();
  const origin = { ...cordon, x: -0.5, z: -0.5 };
  const boundary = { ...stalker, id: 'boundary', x: -120.5, z: -0.5 };
  const above = { ...boundary, id: 'above', y: 1 };
  const outside = { ...boundary, id: 'outside', x: -120.5001 };
  assert.equal(pop.ingest(frame(1, outside, above, boundary), 0), true);
  assert.deepEqual(pop.view(origin, 0), [boundary]);

  const crowd = Array.from({ length: 130 }, (_, i) => ({ ...stalker,
    id: `stalker-${String(i).padStart(3, '0')}`, x: i < 3 ? -2 : i - 3, z: -0.5,
  }));
  assert.equal(pop.ingest(frame(2, ...crowd.toReversed()), 1), true);
  const nearest = pop.view(origin, 1);
  assert.equal(nearest.length, 112);
  assert.deepEqual(nearest.slice(0, 5), [crowd[3], crowd[0], crowd[1], crowd[2], crowd[4]]);
  assert.deepEqual(nearest.at(-1), crowd[111]);
});

test('accepts 2048 entities and rejects a larger population without replacing it', () => {
  const pop = createPopulation();
  const rows = Array.from({ length: 2048 }, (_, index) => ({ ...stalker, id: `npc-${index}`, x: index }));
  assert.equal(pop.ingest(frame(1, ...rows), 0), true);
  assert.deepEqual(pop.get('npc-2047', 0), rows.at(-1));
  assert.equal(pop.ingest(frame(2, ...rows, { ...stalker, id: 'extra' }), 1), false);
  assert.equal(pop.get('extra', 1), undefined);
  assert.deepEqual(pop.get('npc-2047', 1), rows.at(-1));
});

test('native hit serials survive repeated frames and malformed event fields never renew a snapshot',()=>{
  const pop=createPopulation();
  const sample=(seq,event)=>frame(seq,stalker).replace(' -\nEND',' - '+event+'\nEND');
  assert.ok(pop.ingest(sample(1,7),0));
  assert.equal(pop.get(stalker.id,0).impact,7);
  for (const field of ['-1','0','x','7.2','5 6','12345678901'])
    assert.equal(pop.ingest(sample(2,field),10),false);
  assert.ok(pop.ingest(sample(2,7),20));
  assert.equal(pop.get(stalker.id,20).impact,7);
  assert.ok(pop.ingest(sample(3,'7:9'),30));
  assert.equal(pop.get(stalker.id,30).impact,7);
  assert.equal(pop.get(stalker.id,30).attack,9);
  assert.ok(!pop.ingest(sample(4,'7:0'),40));
});

test('armed host samples carry stock weapons and independent shot and wound counters',()=>{
  const pop=createPopulation();
  const sample=(unit,events)=>['1',row(unit)+' '+events,'END',''].join('\n');
  for(const entry of ['0:0:wpn_pm','3:4:wpn_bm16','0:6:wpn_ak74']) {
    const state=createPopulation();
    state.ingest(sample(stalker,entry),0);
    const result=state.get(stalker.id,0);
    assert.deepEqual([result.impact??0,result.attack??0,result.held].join(':'),entry);
  }
  for(const [unit,events] of [[mutant,'0:2:wpn_pm'],[stalker,'0:0:bad'],[{...stalker,hp:0},'1:1:wpn_pm']]){
    pop.ingest(sample(unit,events),0);
    assert.equal(pop.get(unit.id,0),undefined);
  }
});

test('story evidence is optional after the legacy events and stays on the server lookup', () => {
  const pop = createPopulation();
  assert.equal(pop.ingest(taggedFrame(1, `${row(wolf)} story=-:${wolf.section}`,
    `${row(fanatic)} 3:4:wpn_bm16 story=4294967294:${fanatic.section}`, row(mutant)), 0), true);
  assert.deepEqual(pop.get(wolf.id, 0), { ...wolf, scriptStoryId: wolf.section });
  assert.deepEqual(pop.get(fanatic.id, 0), { ...fanatic, impact: 3, attack: 4, held: 'wpn_bm16',
    nativeStoryId: 4294967294, scriptStoryId: fanatic.section });
  assert.deepEqual(pop.view(cordon, 0), [mutant, fanatic, wolf].map((unit) => unit === fanatic
    ? { ...unit, impact: 3, attack: 4, held: 'wpn_bm16' } : unit));
  assert.equal(pop.ingest(taggedFrame(2, `${row(wolf)} story=0:-`), 1), true);
  assert.deepEqual(pop.get(wolf.id, 1), { ...wolf, nativeStoryId: 0 });
  assert.equal(pop.ingest(frame(3, wolf), 2), true);
  assert.deepEqual(pop.get(wolf.id, 2), wolf);
});

test('invalid raw frames never call projection or renew the current snapshot', () => {
  let calls = 0;
  const pop = createPopulation(cordon.level, { project(rows) {
    calls++;
    assert.ok(Object.isFrozen(rows) && rows.every(Object.isFrozen));
    return rows;
  } });
  const line = `${row(wolf)} story=-:${wolf.section}`;
  assert.equal(pop.ingest(taggedFrame(1, line), 100), true);
  for (const bad of ['story=-:-', 'story=65535:-', 'story=4294967295:-', 'story=4294967296:-', 'story=00:-',
    'story=-1:-', 'story=-:actor', 'story=7:a/b', 'story=-:x\r', 'story=-:x\0', `story=-:${'x'.repeat(81)}`,
    'story=-:x 7', 'story=-:x story=5:-', 'story=1:'])
    assert.equal(pop.ingest(taggedFrame(2, line, `${row(fanatic)} ${bad}`), 101), false, bad);
  assert.equal(pop.ingest(taggedFrame(2, line).slice(0, -1), 101), false);
  assert.equal(pop.ingest(taggedFrame(2, line, line), 101), false);
  assert.equal(pop.ingest(taggedFrame(2, line, row({ ...mutant, target: 'missing' })), 101), false);
  assert.equal(pop.ingest(taggedFrame(1, line), 4999), false);
  assert.equal(pop.ingest(taggedFrame(2, line), 99), false);
  assert.equal(calls, 1);
  assert.equal(pop.ready(5100), false);
  assert.equal(pop.ingest(taggedFrame(2, line), 5100), true);
  assert.equal(calls, 2);
});

test('invalid projection output leaves the accepted frame and sequence intact', () => {
  let transform = (rows) => rows;
  const pop = createPopulation(cordon.level, { project: (rows) => transform(rows) });
  assert.equal(pop.ingest(frame(1, stalker), 100), true);
  const previous = pop.get(stalker.id, 100);
  for (const bad of [() => false, ([a]) => [a, a], ([a]) => [null, a],
    ([a]) => [{ ...a, x: Infinity }], ([a]) => [{ ...a, id: 'made-up' }],
    ([a]) => [{ ...a, target: 'actor' }], ([, b]) => [b]]) {
    transform = bad;
    assert.equal(pop.ingest(frame(2, stalker, mutant), 101), false);
    assert.equal(pop.get(stalker.id, 101), previous);
  }
  transform = () => [];
  assert.equal(pop.ingest(frame(2, stalker), 101), true);
  assert.equal(pop.ready(101), true);
  assert.equal(pop.get(stalker.id, 101), undefined);
});

test('registry projection fences cached story rows and their scene target edges', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const registry = openMigration(db, [wolf, fanatic].map(({ section }) => ({
    home: cordon.level, section, scriptStoryId: section,
  })));
  function populate(level) {
    const handle = registry.attach(level);
    let projected;
    const population = createPopulation(level, {
      project: (rows) => (projected = registry.project(handle, rows)),
      isCurrent: (entry) => registry.isCurrent(handle, entry),
    });
    return { handle, population, projected: () => projected };
  }
  const source = populate(cordon.level), destination = populate('l02_garbage');
  const data = (seq) => taggedFrame(seq, `${row(wolf)} story=-:${wolf.section}`, row(mutant));
  assert.equal(destination.population.ingest(data(1), 0), true);
  assert.equal(destination.population.get(wolf.id, 0), undefined);
  assert.equal(destination.population.get(mutant.id, 0).target, '-');
  assert.equal(source.population.ingest(data(1), 0), true);
  const lookup = source.population.get(wolf.id, 0);
  assert.equal(lookup, source.projected()[0]);
  assert.equal(lookup.storyKey, `story:s:${wolf.section}`);
  assert.deepEqual(source.population.view(cordon, 0), [mutant, wolf]);

  const lease = registry.beginTransfer(source.handle, lookup.storyKey, lookup.migrationRevision, 'l02_garbage');
  assert.equal(source.population.get(wolf.id, 1), undefined);
  assert.deepEqual(source.population.view(cordon, 1), [{ ...mutant, target: '-' }]);
  assert.equal(registry.commitTransfer(destination.handle, lease.id), true);
  assert.equal(destination.population.get(wolf.id, 1), undefined);
  assert.equal(destination.population.ingest(data(2), 2), true);
  assert.equal(destination.population.get(wolf.id, 2).migrationRevision, 2);
  assert.equal(source.population.ingest(taggedFrame(2, row(fanatic)), 2), true);
  assert.equal(source.population.get(fanatic.id, 2), undefined);
});

test('mocked Monolith worker writes only reverse-verified story evidence', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
    const output = await lua.doString(String.raw`
      local now, files, callbacks = 0, {['zonem/worker-level.txt']='l01_escape\n'}, {}
      local objects, records, script_ids, script_objects, native_objects = {}, {}, {}, {}, {}
      local sim = {switch_distance=function() return 2000 end,
        object=function(_,id) return records[id] end,
        story_object=function(_,id) return native_objects[id] end}
      function alife() return sim end
      function get_object_story_id(id) return script_ids[id] end
      function get_story_object_id(name) return script_objects[name] end
      function time_global() return now end
      function RegisterScriptCallback(name, fn) callbacks[name] = fn end
      function getFS() return {update_path=function(_,_,name) return name end} end
      ini_sys = {r_float_ex=function() return 2000 end}
      io.open = function(name, mode)
        if mode == 'rb' then
          if not files[name] then return nil end
          return {read=function() return files[name] end, close=function() return true end}
        end
        return {write=function(_,...) files[name]=table.concat({...}); return true end, close=function() return true end}
      end
      db = {actor={id=function() return 1 end}, storage={}}
      level = {name=function() return 'l01_escape' end, object_by_id=function(id) return objects[id] end}
      local function stalker(id, section, native, script, reverse, native_reverse, server_section)
        db.storage[id]={}
        objects[id]={id=function() return id end, name=function() return 'replacement_name_'..id end,
          section=function() return section end, is_stalker=function() return true end,
          position=function() return {x=id,y=0,z=0} end, direction=function() end,
          alive=function() return true end, health=1, get_visual_name=function() return 'actors/stalker' end}
        records[id]={id=id, m_story_id=native, section_name=function() return server_section or section end}
        if script then script_ids[id]=script; script_objects[script]=reverse end
        if native_reverse then native_objects[native]=records[native_reverse] or {id=native_reverse} end
      end
      stalker(2,'esc_2_12_stalker_wolf',4294967295,'esc_2_12_stalker_wolf',2)
      stalker(3,'esc_2_12_stalker_fanat',65535,'esc_2_12_stalker_fanat',3)
      stalker(4,'devushka',4294967295,'devushka',4)
      stalker(5,'test_native',70000,nil,nil,5)
      stalker(6,'test_both',70001,'test_both',6,6)
      stalker(7,'test_stale',70002,'test_stale',99,99)
      stalker(8,'test_mismatch',70003,'test_mismatch',8,8,'other_section')
      stalker(9,'test_bad_token',70004,'bad:token',9)
      stalker(10,'test_no_cse',70005,'test_no_cse',10,10)
      records[10] = nil
      assert(loadstring(source))()
      on_game_start()
      local function tick()
        now = now + 250
        callbacks.actor_on_update()
        assert(not files['zonem/worker-error.txt'], files['zonem/worker-error.txt'])
        return assert(files['zonem/population-out.txt'])
      end
      local first = tick()
      script_ids[2] = 'test_wrong_wolf'
      return first .. 'NEXT\n' .. tick()
    `);
    const [first, second] = output.split('NEXT\n');
    const pop = createPopulation();
    assert.equal(pop.ingest(first, 100), true);
    const rows = new Map(pop.view(cordon, 100).map(({ id, section }) => [section, pop.get(id, 100)]));
    assert.equal(rows.size, 9);
    for (const section of [wolf.section, fanatic.section, 'devushka']) {
      assert.equal(rows.get(section).scriptStoryId, section);
      assert.equal(rows.get(section).nativeStoryId, undefined);
    }
    assert.equal(rows.get('test_native').nativeStoryId, 70000);
    assert.equal(rows.get('test_native').scriptStoryId, undefined);
    assert.equal(rows.get('test_both').nativeStoryId, 70001);
    assert.equal(rows.get('test_both').scriptStoryId, 'test_both');
    for (const section of ['test_stale', 'test_mismatch', 'test_bad_token', 'test_no_cse']) {
      assert.equal(rows.get(section).nativeStoryId, undefined);
      assert.equal(rows.get(section).scriptStoryId, undefined);
    }
    const original = rows.get(wolf.section);
    assert.equal(pop.ingest(second, 350), true);
    assert.equal(pop.get(original.id, 350).scriptStoryId, undefined);
    assert.equal(pop.get(original.id, 350).section, wolf.section);
  } finally {
    lua.global.close();
  }
});

test('workers starting in the same second separate new native entities but preserve saved keys', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
    await lua.doString(String.raw`
      local files = {['zonem/worker-level.txt']='l01_escape\n'}
      function getFS() return {update_path=function(_,_,name) return name end} end
      io.open = function(name)
        if not files[name] then return end
        return {read=function() return files[name] end, close=function() end}
      end
      db={actor={id=function() return 1 end}}
      level={name=function() return 'l01_escape' end}
      local npc={id=function() return 65534 end,name=function() return 'stalker65534' end,
        is_stalker=function() return true end, section=function() return 'sim_default_stalker_1' end}
      os.time=function() return 1234567890 end
      local stored
      function se_load_var() return stored end
      function se_save_var(_,_,_,row) stored=row end
      local function start(seed,save)
        files['zonem/worker-epoch.txt']=seed..'\n'
        stored=save
        return assert(loadstring(source..'\nreturn worker_id'))()(npc)
      end
      local a=string.rep('7',28)..'1'
      local b=string.rep('7',28)..'2'
      local left=start(a)
      local first=stored
      local right=start(b)
      assert(left~=right and #left<=64 and #right<=64)
      assert(left:find(a,1,true) and right:find(b,1,true))
      assert(start(b,first)==left)
      assert(not start('bad-seed'))
    `);
  } finally {
    lua.global.close();
  }
});
