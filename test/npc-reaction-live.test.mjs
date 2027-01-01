import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { armNpcReactionLive, parseNpcReactionTrace, stageNpcReactionLive, verifyNpcReactionLive } from '../harness/npc-reaction-live.mjs';

const source = readFileSync(new URL('../harness/npc-reaction-live.script', import.meta.url), 'utf8');
const protocol = 'ZM_NPC_REACTION_1';
const alpha = { run: 'a'.repeat(32), generation: '11111111-0000-4000-9000-000000000001', ids: ['dog', 'flesh'] };
const bravo = { ...alpha, run: 'b'.repeat(32), generation: '11111111-0000-4000-9000-000000000002' };
const record = (scope, seq, now, ...rows) => `${protocol} ${scope.run} ${scope.generation} ${seq} ${now}\n${rows.length ? rows.join('\n') + '\n' : ''}END\n`;
const row = (id, hp, phase, clip = '-', serial = '-', joint = 0, up = 1) =>
  `${id} m ${hp.toFixed(6)} ${serial} ${clip} ${clip === '-' ? 0 : 400} ${phase} ` +
  [2, 3, 4, up, joint, 1, 0, 0, 0.5, 0].map(n => n.toFixed(6)).join(' ') + ' - - -';

function trace(scope, frames) {
  return { ...scope, frames: parseNpcReactionTrace(frames.map((rows, index) => record(scope, index + 1, index * 40, ...rows)).join(''), scope) };
}

const plain = row('dog', 1, 'plain');

test('reads complete scoped samples and rejects stale epochs, duplicate rows and inconsistent phases', () => {
  const first = record(alpha, 1, 40, plain);
  const second = record(alpha, 2, 80, row('dog', 0.5, 'hit', 'critical_hit_torso_0', 4, 0.04));
  assert.deepEqual(parseNpcReactionTrace(first + second.slice(0, -2), alpha).map(frame => frame.now), [40]);
  assert.equal(parseNpcReactionTrace(first + second, alpha)[1].rows[0].joints[2], null);
  assert.throws(() => parseNpcReactionTrace(first, bravo), /stale/);
  assert.throws(() => parseNpcReactionTrace(first + first, alpha), /stale/);
  assert.throws(() => parseNpcReactionTrace(record(alpha, 1, 40, plain, plain), alpha), /Duplicate/);
  assert.throws(() => parseNpcReactionTrace(record(alpha, 1, 40, row('dog', 1, 'dead')), alpha), /pose/);
});

test('hit and attack each need two observers, the matching host counter, joint travel and gait recovery', () => {
  for (const [event, clip, hp] of [['hit', 'critical_hit_torso_0', 0.75], ['attack', 'stand_attack_0', 1]]) {
    const counter = event === 'hit' ? 'impact' : 'attack';
    const host = { id: 'dog', kind: 'm', hp: 1 };
    const hostFrames = [[host], [{ ...host, hp, [counter]: 3 }]];
    const expected = [{ id: 'dog', kind: 'm', event }];
    const frames = (serial = 3, delta = 0.05, end = 'idle') => [[plain], [row('dog', hp, 'hit', clip, serial)],
      [row('dog', hp, 'hit', clip, serial, delta)], [row('dog', hp, end, clip, serial, delta)]];
    const check = other => verifyNpcReactionLive({ hostFrames, expected, clients: [trace(alpha, frames()), trace(bravo, other)] });
    assert.equal(check(frames()).pass, true);
    const wrongCounter = event === 'hit' ? 'attack' : 'impact';
    assert.equal(verifyNpcReactionLive({ hostFrames: [[host], [{ ...host, hp, [wrongCounter]: 3 }]], expected,
      clients: [trace(alpha, frames()), trace(bravo, frames())] }).pass, false);
    for (const invalid of [frames(2), frames(3, 0), frames(3, 0.05, 'hit'), frames().slice(1)]) assert.equal(check(invalid).pass, false);
  }
});

test('distinguishes rigid corpse roll from joint travel and requires a common host transition for simultaneous deaths', () => {
  const ids = ['dog', 'flesh'];
  const before = ids.map(id => ({ id, kind: 'm', hp: 1, impact: 3 }));
  const after = before.map(pose => ({ ...pose, hp: 0, impact: 4 }));
  const death = (phase, up) => ids.map(id => row(id, 0, phase, 'death_init', 4, 0, up));
  const frames = [ids.map(id => row(id, 1, 'plain')), death('dying', 0.7), death('dead', 0), death('dead', 0)];
  const expected = ids.map(id => ({ id, kind: 'm', event: 'death' }));
  const check = (hostFrames, second = frames) => verifyNpcReactionLive({ hostFrames, expected, sameFrameDeaths: true,
    clients: [trace(alpha, frames), trace(bravo, second)] });
  const result = check([before, after]);
  assert.equal(result.pass, true);
  assert.equal(result.events[0].observed[0].jointMeters, 0);
  assert.equal(result.events[0].observed[0].observedUp, 0);
  assert.equal(check([before, [after[0], before[1]], after]).pass, false);
  assert.equal(check([before, after], [...frames.slice(0, 3), death('dead', 1)]).pass, false);
  assert.equal(check([before, after], [...frames.slice(0, 3), []]).pass, false);
});

test('stages and arms only in explicit disposable directories and cleans its owned files', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'zonem-npc-reaction-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mailbox = join(root, 'appdata', 'zonem');
  const scripts = join(root, 'gamedata', 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(mailbox, { recursive: true });
  writeFileSync(join(root, 'fsgame.ltx'), '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
    '$game_data$ = true | true | $fs_root$ | gamedata\\\n$game_scripts$ = true | false | $game_data$ | scripts\\\n');
  assert.throws(() => stageNpcReactionLive(root), /disposable/);
  const cleanup = stageNpcReactionLive(root, { disposable: true });
  assert.equal(readFileSync(join(scripts, 'zonem_npc_reaction_live.script'), 'utf8'), source);
  for (const [name, value] of [['test.flag', ''], ['replica.txt', 'client'], ['link.txt', 'online'], ['scene.txt', `${alpha.generation} 0 0 0 0\nEND\n`]]) {
    writeFileSync(join(mailbox, name), value);
  }
  assert.throws(() => armNpcReactionLive(mailbox, { disposable: true, ids: ['../dog'] }), /IDs/);
  const probe = armNpcReactionLive(mailbox, { disposable: true, ids: alpha.ids });
  assert.throws(() => armNpcReactionLive(mailbox, { disposable: true, ids: alpha.ids }), { code: 'EEXIST' });
  assert.deepEqual(probe.read().frames, []);
  const scope = probe.read();
  writeFileSync(join(mailbox, `npc-reaction-live-${scope.run}.txt`), record(scope, 1, 40, plain));
  assert.equal(probe.read().frames[0].rows[0].hp, 1);
  probe.close();
  probe.close();
  writeFileSync(join(mailbox, 'scene.txt'), bravo.generation + ' 0 0 0 0\nEND\n');
  const pending = { disposable:true, ids:alpha.ids, waitForSession:true, previousGeneration:scope.generation };
  assert.equal(armNpcReactionLive(mailbox, {...pending, previousGeneration:bravo.generation}), undefined);
  writeFileSync(join(mailbox, 'link.txt'), 'connecting');
  assert.equal(armNpcReactionLive(mailbox, pending), undefined);
  writeFileSync(join(mailbox, 'link.txt'), 'online');
  const resumed = armNpcReactionLive(mailbox, pending);
  const next = resumed.read();
  assert.equal(next.generation, bravo.generation);
  assert.notEqual(next.run, scope.run);
  assert.deepEqual(next.frames, []);
  resumed.close();
  cleanup();
  cleanup();
});

test('Lua samples the actual child after frame, projects world joints locally and stops on generation change', async () => {
  const lua = await Lua.create();
  try {
    const output = await lua.doString(`
${source}
local generation = '${alpha.generation}'
local flag = '${protocol} ${alpha.run} '..generation..' dog'
local files = {['zonem/test.flag']='', ['zonem/replica.txt']='client', ['zonem/link.txt']='online',
    ['zonem/scene.txt']=generation..' 0 0 0 0', ['zonem/npc-reaction-live.flag']=flag}
function getFS() return {update_path=function(_,_,name) return name end} end
io.open = function(name, mode)
    if mode=='rb' then
        if files[name] == nil then return end
        return {read=function(_,n) return #files[name] > 0 and files[name]:sub(1,n) or nil end, close=function() end}
    end
    return {write=function(_,value,ending) files[name]=(files[name] or '')..value..ending end, close=function() end}
end
local clock, roll = 0, false
local function vector(x,y,z) return {x=x,y=y,z=z} end
local offset = vector(10,20,30)
local body = {
    get_visible=function() return true end, force_update_xform=function() end,
    bone_id=function(_,name) return name=='head_boss' and 2 or name=='spine_1' and 3 or 65535 end,
    bone_position=function(_,id)
        assert(id == 2 or id == 3)
        local height = id == 2 and 2 or 1
        assert(clock==75 or clock==110)
        return roll and vector(10-height,20,30) or vector(10,20+height,30)
    end,
    get_transform=function()
        return {c=offset,i=roll and vector(0,1,0) or vector(1,0,0),
            j=roll and vector(-1,0,0) or vector(0,1,0),k=vector(0,0,1)}
    end,
}
level={get_attachment=function(name)
    assert(name=='zonem_population_dog')
    return {get_attachment=function(_,child) assert(child=='body'); return body end, get_visible=function() return true end}
end}
zonem_render={frame=function(now) clock=now; roll=now>=80 end, inspect_population=function() return {'dog 0 0 0 1.000000 m'} end}
on_game_start()
on_game_start()
zonem_render.frame(0)
zonem_render.inspect_population()
files['zonem/scene.txt']=nil
zonem_render.frame(40)
files['zonem/scene.txt']=generation..' 0 0 0 0'
zonem_render.frame(75)
zonem_render.frame(110)
files['zonem/scene.txt']='${bravo.generation} 0 0 0 0'
zonem_render.frame(150)
files['zonem/scene.txt']=generation..' 0 0 0 0'
zonem_render.frame(190)
return files['zonem/npc-reaction-live-${alpha.run}.txt']
`);
    const frames = parseNpcReactionTrace(output, alpha);
    assert.deepEqual(frames.map(frame => frame.now), [0, 75, 110]);
    assert.deepEqual(frames.slice(1).map(frame => frame.rows[0].up), [1, 0]);
    assert.deepEqual(frames.slice(1).map(frame => frame.rows[0].joints), Array(2).fill([[0, 2, 0], [0, 1, 0], null]));
  } finally {
    lua.global.close();
  }
});

test('a lethal dog hit needs articulation before the rigid handoff and the same clips on both clients', () => {
  const hostFrames = [[{id:'dog',kind:'m',hp:1}],[{id:'dog',kind:'m',hp:0,impact:3}]];
  const expected = [{id:'dog',kind:'m',event:'death'}];
  const active = (x) => [row('dog',0,'dying','critical_hit_torso_0',3,x,0.5)];
  const settled = [row('dog',0,'dead','death_init',3,0,0)];
  const dog = (motion) => [[plain],active(0),active(motion),settled,settled];
  const measure = frames => verifyNpcReactionLive({hostFrames,expected,
    clients:[trace(alpha,dog(0.07)),trace(bravo,frames)]});
  assert.equal(measure(dog(0.08)).pass,true);
  assert.equal(measure(dog(0.0001)).pass,false);
  assert.equal(measure([[plain],[row('dog',0,'dying','death_init',3,0,0.5)],settled,settled]).pass,false);
});
