import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { compareCreatureClips, creatureMotionReader, poses, rendererCreaturePlans } from '../harness/creature-clip-coverage.mjs';

function u32(value) {
  const data = Buffer.alloc(4);
  data.writeUInt32LE(value);
  return data;
}

function u16(value) {
  const data = Buffer.alloc(2);
  data.writeUInt16LE(value);
  return data;
}

function chunk(id, ...data) {
  const body = Buffer.concat(data);
  return Buffer.concat([u32(id), u32(body.length), body]);
}

test('motion indexes read embedded and referenced clips and reject unusable inputs', t => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-creature-coverage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'dog'));
  const put = (model, bytes) => writeFileSync(join(root, 'dog', `${model}.ogf`), bytes);
  const names = ['Stand_Idle_0', 'Death_Init', 'fx_stand_f'];
  const keys = chunk(14, chunk(0, u32(names.length)), ...names.map((name, i) => chunk(i + 1, Buffer.from(name + '\0'))));
  const flags = [0, 2, 1];
  const params = chunk(15, u16(4), u16(0), u16(names.length), ...names.map((name, i) =>
    Buffer.concat([Buffer.from(name + '\0'), u32(flags[i]), u16(0), u16(i), Buffer.alloc(16), u32(0)])));
  const index = Buffer.concat([keys, params]);
  const reference = Buffer.from('monsters\\dog_animation\0');
  put('embedded', Buffer.concat([chunk(3, Buffer.alloc(1024)), index]));
  put('legacy', chunk(19, reference));
  put('counted', chunk(24, u32(1), reference));
  put('unknown', chunk(19, Buffer.from('monsters\\..\\external\0')));
  put('partial', index.subarray(0, -1));
  put('conflict', Buffer.concat([index, chunk(19, reference)]));
  put('names_only', keys);
  writeFileSync(join(root, 'dog_animation.omf'), index);
  const read = creatureMotionReader(root);
  for (const model of ['embedded', 'legacy', 'counted'])
    assert.deepEqual([...read(`monsters\\dog\\${model}`)], [
      ['stand_idle_0', { fx: false, stopAtEnd: false }], ['death_init', { fx: false, stopAtEnd: true }],
      ['fx_stand_f', { fx: true, stopAtEnd: false }],
    ]);
  for (const model of ['unknown', 'partial', 'conflict', 'absent', 'names_only'])
    assert.throws(() => read(`monsters\\dog\\${model}`));
});

test('coverage distinguishes missing clips, no selection and unreadable assets', () => {
  const a = 'monsters\\dog\\dog_a', b = 'monsters\\dog\\dog_b', c = 'monsters\\cat\\cat_a';
  const selections = { idle: 'idle', corpse: 'death_init', attack: 'stand_attack_0', impact: 'fx_stand_f' };
  const result = compareCreatureClips([a, b, c].map(path => ({ path, clips: selections })), path => {
    if (path === c) throw Error('unreadable');
    const ids = ['idle', 'death_init', 'fx_stand_f', ...(path === a ? ['stand_attack_0'] : ['jump_attack_1'])];
    return new Map(ids.map(id => [id, { fx: id === 'fx_stand_f' }]));
  });
  const [dog, cat] = result;
  assert.deepEqual(dog.poses.attack, { verified: 1, missing: [{ path: b, clip: 'stand_attack_0' }] });
  assert.deepEqual(dog.poses.impact.missing, [
    { path: a, clip: 'fx_stand_f', fxOnly: true }, { path: b, clip: 'fx_stand_f', fxOnly: true },
  ]);
  assert.deepEqual(dog.sharedFx, ['fx_stand_f']);
  assert.deepEqual(dog.sharedCandidates, ['death_init']);
  assert.deepEqual(cat.unavailable, [{ path: c, reason: 'unreadable' }]);
  assert.deepEqual(cat.poses.attack, { verified: 0, missing: [] });
  assert.deepEqual(cat.sharedCandidates, []);
});

test('actual Lua selects the stock lurker attack and records death paths independently', async () => {
  const plans = await rendererCreaturePlans();
  const lurkers = plans.filter(({ path }) => path.startsWith('monsters\\lurker\\'));
  assert.equal(lurkers.length, 3);
  for (const { clips } of lurkers) {
    assert.deepEqual(Object.keys(clips), poses);
    assert.equal(clips.attack, 'jump_attack_1');
    assert.equal(clips.impact, null);
    assert.equal(clips.death, 'death_init');
    assert.equal(clips.corpse, 'death_init');
  }
  const dog = plans.find(({ path }) => path.startsWith('monsters\\dog\\'));
  assert.equal(dog.clips.lethalImpact, 'critical_hit_torso_0');
  assert.equal(dog.clips.death, 'death_init');
  assert.equal(dog.clips.attack, 'stand_attack_0');
  const crow = plans.find(({ path }) => path.startsWith('monsters\\crow\\'));
  assert.equal(crow.clips.death, 'death');
  assert.equal(crow.clips.corpse, 'death_idle');
});

test('a creature without an impact cycle keeps gait and can play a concurrent stock attack', async () => {
  const lua = await Lua.create();
  const source = readFileSync(new URL('../client/gamedata/scripts/zonem_render.script', import.meta.url), 'utf8');
  try {
    await lua.doString(source + String.raw`
      local clips = {}
      local body = { play_motion = function(_, clip) clips[#clips+1] = clip; return 300 end }
      local object = { get_attachment = function() return body end }
      local function sample(impact, attack)
        return {x=0,y=0,z=0,yaw=0,hp=0.8,impact=impact,attack=attack}
      end
      local function track(path)
        local family = path:match('^monsters\\([^\\]+)\\')
        local cycles = mutant_family_cycles[family]
        return {kind='m',path=path,dead=false,at=0,target=sample(0,0),impact=0,attack=0,gait='walk',
          clip=cycles.walk,asset={cycles=cycles}}
      end
      local lurker = track([[monsters\lurker\lurker]])
      update_population(object,lurker,sample(1,0),10)
      assert(#clips==0 and lurker.gait=='walk' and lurker.impact==1 and not lurker.recover)
      update_population(object,lurker,sample(2,1),20)
      assert(#clips==1 and clips[1]=='jump_attack_1' and lurker.reaction.kind=='attack')
      update_population(object,lurker,sample(2,1),30)
      assert(#clips==1)
      local dog = track([[monsters\dog\dog_brown]])
      update_population(object,dog,sample(1,1),20)
      assert(#clips==2 and clips[2]=='critical_hit_torso_0' and dog.reaction.kind=='hit')
    `);
  } finally { lua.global.close(); }
});

const localMeshes = fileURLToPath(new URL('../.local/motions8-assets/ogf/meshes/monsters', import.meta.url));
const meshes = process.env.ZONEM_CREATURE_MESHES || localMeshes;
test('private stock indexes verify mapped locomotion, death and all lurker attacks', {
  skip: !process.env.ZONEM_CREATURE_MESHES && !existsSync(meshes) && 'private stock OGF and OMF files unavailable',
}, async () => {
  const families = compareCreatureClips(await rendererCreaturePlans(), creatureMotionReader(meshes));
  for (const { family, count, unavailable, poses } of families) {
    assert.deepEqual(unavailable, [], family);
    for (const pose of ['idle', 'walk', 'run', 'death', 'lethalImpact', 'corpse'])
      assert.equal(poses[pose].verified, count, `${family} ${pose}`);
  }
  const lurker = families.find(row => row.family === 'lurker');
  assert.equal(lurker.poses.attack.verified, lurker.count);
  const snork = families.find(row => row.family === 'snork');
  assert.ok(snork.sharedFx.includes('stand_fx_f'));
  assert.equal(snork.poses.impact.verified, 0);
});
