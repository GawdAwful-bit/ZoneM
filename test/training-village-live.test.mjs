import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { loadVillageSource, parseVillageAudit, parseVillageFrame, renderVillageDialog, renderVillageProbe,
  runTrainingVillageLive } from '../harness/training-village-live.mjs';
import { stageTaskCheckpoint } from '../harness/task-display-source.mjs';

const stock = new URL('../.local/unpacker/config/configs/gameplay/dialogs_escape.xml', import.meta.url);
const stockTasks = new URL('../.local/unpacker/config/configs/misc/task/tm_escape.ltx', import.meta.url);
const run = 'a'.repeat(32), epoch = '1'.repeat(29), restoreEpoch = '2'.repeat(29);
const drive = { run, epoch, mode: 'drive', actor: 0, fanatic: 19, boxed: 30, condition: 7200 };
const reward = { id: 31, section: 'sharpening_stones', uses: 3 };
const restore = { ...drive, epoch: restoreEpoch, mode: 'restore', reward };
const sha256 = data => createHash('sha256').update(data).digest('hex');
const objective = 'task_fanat_training_1_7';
const story = 'esc_2_12_stalker_fanat';
const spot = 'secondary_task_location';

test('only village dialogue presentation changes and both stock task edges remain intact', {
  skip: !existsSync(stock) || !existsSync(stockTasks),
}, () => {
  const source = readFileSync(stock);
  const patched = renderVillageDialog(source).toString('latin1');
  const marker = '<dialog id="fanat_training_back_to_village" priority="1">';
  const start = patched.indexOf(marker), end = patched.indexOf('</dialog>', start);
  const body = patched.slice(start, end);
  const original = body.replace(marker, '<dialog id="fanat_training_back_to_village">')
    .replace('<text></text>', '<text>fanat_training_back_to_village_2</text>');
  assert.equal(patched.slice(0, start) + original + patched.slice(end), source.toString('latin1'));
  assert.match(body, /<has_info>visit_esc_2_12_village_kmb_restr<\/has_info>/);
  assert.match(body, /<has_info>fanat_training_artefact_taken_done<\/has_info>/);
  assert.match(body, /<dont_has_info>fanat_training_back_to_village_done<\/dont_has_info>/);
  assert.match(body, /<action>dialogs_axr_companion\.remove_companions_from_squad<\/action>/);
  assert.match(body, /<give_info>fanat_training_back_to_village_done<\/give_info>/);
  assert.match(patched.slice(end), /<dialog id="fanat_training_stash_search">/);
  assert.throws(() => renderVillageDialog(Buffer.from('not pinned')), /SHA-256/);
  const task = readFileSync(stockTasks, 'latin1').match(/^\[task_fanat_training_1\]\r?\n([\s\S]+?)(?=^\[)/m)?.[1];
  assert.match(task, /^condlist_0 = \{\+fanat_training_back_to_village_done\} complete, /m);
  assert.match(task, /^on_complete = %=reward_random_item\(itm_actor_backpack:itm_sleepbag:sharpening_stones\)%/m);
});

test('bounded proof requires one ordered completion and an unchanged reward through cold restore', () => {
  const frame = (scope, body) => ['village-v1', run, scope.epoch, scope.mode, 7, body].join(' ') + '\nEND\n';
  const audit = (scope, ...rows) => rows.map(row => run + ' ' + scope.epoch + ' ' + row + '\n').join('');
  const ready = 'ready 0 19 30 7200 ' + objective + ' 19 ' + spot + ' 1 1 0 - - - 1';
  const complete = 'complete 0 19 30 7200 ' + objective + ' 65535 - 0 0 1 31 sharpening_stones 3 2';
  assert.equal(parseVillageFrame(frame(drive, ready), drive).target, 19);
  assert.deepEqual(parseVillageFrame(frame(drive, complete), drive).reward, reward);
  assert.equal(parseVillageFrame(frame(restore, complete), restore).rewardPoolCount, 2);
  assert.equal(parseVillageFrame(frame(drive, complete).slice(0, -1), drive), undefined);
  assert.throws(() => parseVillageFrame(frame(drive, complete), restore), /scope/);
  assert.throws(() => parseVillageFrame(frame(restore, complete.replace(' 31 ', ' 32 ')), restore), /differs/);
  assert.throws(() => parseVillageFrame(frame(drive, complete.replace(' 31 ', ' 30 ')), drive), /reward/);
  assert.throws(() => parseVillageFrame(frame(drive, complete.replace('65535 -', '19 ' + spot)), drive), /completion/);
  assert.throws(() => parseVillageFrame(frame(drive, complete.replace('stones 3', 'stones 0')), drive), /reward/);
  assert.throws(() => parseVillageFrame(frame(drive, complete.replace('sharpening_stones 3', 'itm_sleepbag 3')), drive), /reward/);
  const events = ['dialogue 19', 'info ok', 'dismiss 19', 'complete 2', 'reward 31 sharpening_stones 3', 'closed ok'];
  assert.deepEqual(parseVillageAudit(audit(drive, 'ready drive', ...events), drive).reward, reward);
  assert.throws(() => parseVillageAudit(audit(drive, 'ready drive', ...events, 'closed ok'), drive), /Unexpected village callback/);
  assert.throws(() => parseVillageAudit(audit(drive, 'ready drive', 'dialogue 19', 'dismiss 19'), drive), /order/);
  assert.throws(() => parseVillageAudit(audit(drive, 'ready drive', 'dialogue 19', 'info ok', 'dismiss 19', 'complete 0'), drive), /task.completed/);
  assert.throws(() => parseVillageAudit(audit(restore, 'ready restore', 'dialogue 19'), restore), /Unexpected village callback/);
});

test('the input is the exact, fingerprinted checkpoint from the stopped Medusa cold worker', async t => {
  await assert.rejects(runTrainingVillageLive({}), /--live/);
  const root = mkdtempSync(join(tmpdir(), 'zonem-village-checkpoint-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const worker = join(root, 'medusa-restore-worker'), saves = join(worker, 'appdata', 'zonem_saves');
  mkdirSync(saves, { recursive: true });
  writeFileSync(join(worker, '.zonem-host'), 'ZoneM host worker\n');
  const stem = 'zonem_l01_escape_' + 'b'.repeat(32);
  const native = 'native fixture', marshal = 'marshal fixture';
  const previous = { version: 1, level: 'l01_escape', stem, size: native.length, sha256: sha256(native),
    companion: { size: marshal.length, sha256: sha256(marshal) } };
  const returned = { phase: 'returned', title: objective, target: story, visited: true, actor: 0, medusa: 29, boxed: 30, condition: 7200 };
  const pda = { phase: 'returned', result: 'match', visited: true, dialogueInfo: true,
    expected: { title: objective, story, id: 19 }, actual: { task: 'task_fanat_training_1', state: 1, active: true,
      stage: 0, status: 'selected', luaTitle: objective, luaTarget: 19, nativeTitle: 'Speak to Fanatic', nativeTarget: 19, spot } };
  const source = { passed: true, phase: 'complete', run, driverEpoch: epoch, restoreEpoch, checkpoint: stem,
    returned, restored: { ...returned }, pda: { drive: { returned: pda }, restore: { returned: pda } },
    shutdown: ['drive', 'restore'].map(phase => ({ phase, code: 0, signal: null, lockReleased: true })),
    pin: { engineSha256: sha256('engine'), stockDialogSha256: '329b2c2306cdd8b57880fd4e4c00d3394ef70fee47d6ef9ebb0fe0f2b4b65191' } };
  const report = join(root, 'training-medusa-live-report.json');
  writeFileSync(report, JSON.stringify(source));
  writeFileSync(join(saves, stem + '.scop'), native);
  writeFileSync(join(saves, stem + '.scoc'), marshal);
  writeFileSync(join(saves, 'zonem-l01_escape.json'), JSON.stringify({ ...previous, stem: 'zonem_l01_escape_' + 'd'.repeat(32), previous }));
  const input = loadVillageSource(root);
  assert.equal(input.fanatic, 19);
  const copy = join(root, 'copy');
  mkdirSync(copy);
  await stageTaskCheckpoint(input.input, copy);
  assert.equal(readFileSync(join(copy, 'appdata', 'zonem_saves', stem + '.scoc'), 'utf8'), marshal);
  writeFileSync(report, JSON.stringify({ ...source, restored: { ...returned, boxed: 32 } }));
  assert.throws(() => loadVillageSource(root), /unchanged boxed Medusa/);
  writeFileSync(report, JSON.stringify({ ...source, pda: { ...source.pda, restore: { returned: {
    ...pda, actual: { ...pda.actual, nativeTarget: 20 },
  } } } }));
  assert.throws(() => loadVillageSource(root), /matching real Fanatic PDA/);
  writeFileSync(report, JSON.stringify(source));
  writeFileSync(join(worker, '.zonem-host.lock'), 'held');
  assert.throws(() => loadVillageSource(root), /still locked/);
});

test('the Lua probe observes stock dismissal, end-of-task marker removal and the real reward before and after a new VM', async () => {
  const lua = await Lua.create();
  try {
    Object.assign(lua.ctx, { script: renderVillageProbe(run, 'drive'), restoreScript: renderVillageProbe(run, 'restore'),
      run, epoch, restoreEpoch });
    await lua.doString(String.raw`
local files,hooks = {},{}
local time,distance = 1,4.2
local task_id,title = "task_fanat_training_1","task_fanat_training_1_7"
local dialog,story = "fanat_training_back_to_village","esc_2_12_stalker_fanat"
local done_info,spot = "fanat_training_back_to_village_done","secondary_task_location"
local flags = {visit_esc_2_12_village_kmb_restr=true,fanat_training_artefact_taken_done=true}
local owned,entities = {},{}
local task_live,companion,stored,marker,talking = true,true,true,true,false
local opened,grant_calls,process_calls,closed = 0,0,0,0
local manager = {task_info={[task_id]={stage=0,status="selected",current_title=title,current_target=19}}}
local function file(name) return "zonem/training-village-"..name..".txt" end
local function tick() time=time+151; hooks.actor_on_update() end
getFS=function() return {update_path=function(_,_,path) return path end} end
io.open=function(path,mode)
    if mode=="rb" and not files[path] then return end
    return {read=function() return files[path] end,close=function() return true end,
        write=function(_,bytes) files[path]=(mode=="ab" and (files[path] or "") or "")..bytes; return true end}
end
RegisterScriptCallback=function(name,fn) hooks[name]=fn end
printf=function(...) error(string.format(...)) end
time_global=function() return time end
device=function() return {precache_frame=0} end
has_alife_info=function(info) return flags[info] end
get_story_object_id=function(key) if key==story then return 19 end end
get_object_story_id=function(id) if id==19 then return story end end
local squad={id=305}
get_object_squad=function() return squad end
se_load_var=function(id,_,key) assert(id==19 and key=="companion"); return stored end
task={in_progress=1,completed=2}
game={translate_string=function(key) assert(key==title); return "Speak to Fanatic" end}
local native={get_id=function() return task_id end,get_title=function() return "Speak to Fanatic" end,
    get_map_object_id=function() return marker and 19 or 65535 end,
    get_map_location=function() return marker and spot or nil end}
local function create(id,section,condition,uses)
    owned[id]={id=function() return id end,section=function() return section end,condition=function() return condition end,
        get_remaining_uses=function(self) return self.uses end,uses=uses}
    entities[id]={id=id,parent_id=0,section_name=function() return section end}
    return entities[id]
end
create(30,"af_medusa_lead_box",0.72)
create(28,"itm_sleepbag",1)
alife=function() return {object=function(_,id) return entities[id] end} end
local pos={distance_to=function() return distance end}
local npc={id=function() return 19 end,alive=function() return true end,name=function() return "fanatic" end,
    has_info=function(_,flag) assert(flag=="npcx_is_companion"); return companion end,
    position=function() return pos end,is_talking=function() return talking end,is_talk_enabled=function() return true end,
    set_start_dialog=function(_,id) assert(id==dialog); opened=opened+1 end,
    restore_default_start_dialog=function() end}
level={present=function() return true end,name=function() return "l01_escape" end,
    object_by_id=function(id) assert(id==19); return npc end,
    map_get_object_spots_by_id=function(id) assert(id==19); return marker and {{spot_type=spot}} or {} end}
local actor={id=function() return 0 end,alive=function() return true end,position=function() return pos end,
    object_id=function(_,id) return owned[id] end,
    iterate_inventory=function(_,fn) for _,item in pairs(owned) do fn(nil,item) end end,
    get_task=function(_,id,only_live) if id==task_id and (not only_live or task_live) then return native end end,
    is_active_task=function(_,value) assert(value==native); return task_live end,
    get_task_state=function(_,id) assert(id==task_id); return task_live and 1 or 65535 end,
    is_talking=function() return talking end,get_talking_npc=function() return talking and npc end,
    stop_talk=function() talking=false; closed=closed+1 end}
actor.run_talk_dialog=function(_,partner,pause)
    assert(partner==npc and pause==false and not flags[done_info])
    talking=true
    flags[done_info]=true
    hooks.actor_on_info_callback(actor,done_info)
    dialogs_axr_companion.remove_companions_from_squad(actor,npc,dialog,"1")
end
db={actor=actor}
local function stock_dismiss(first,second)
    assert(first==actor and second==npc)
    companion,stored=false,false
    axr_companions.companion_squads[squad.id]=nil
end
local function stock_create(section,owner)
    assert(owner==actor)
    grant_calls=grant_calls+1
    return create(31,section,1)
end
local function stock_process(section,id,props)
    assert(section=="sharpening_stones" and id==31)
    process_calls=process_calls+1
    owned[id].uses=props.uses
end
local function stock_reward(first,second,choices)
    assert(first==actor and second==actor and #choices==3 and choices[3]=="sharpening_stones")
    assert(alife_create_item(choices[3],actor).id==31)
    alife_process_item(choices[3],31,{uses=3})
end
local function stock_callback(value,state)
    assert(value==native and state==task.completed and flags[done_info])
    xr_effects.reward_random_item(actor,actor,{"itm_actor_backpack","itm_sleepbag","sharpening_stones"})
    manager.task_info[task_id]=nil
end
local function stock_hooks()
    task_manager={get_task_manager=function() return manager end,task_callback=stock_callback}
    xr_effects={reward_random_item=stock_reward}
    dialogs_axr_companion={remove_companions_from_squad=stock_dismiss}
    alife_create_item,alife_process_item=stock_create,stock_process
end
stock_hooks()
axr_companions={companion_squads={[squad.id]=false}}
files["zonem/worker-epoch.txt"]=epoch.."\n"
files[file("scope")]=run.." "..epoch.." 0 19 30 7200 - - -\n"
assert(loadstring(script))()
on_game_start()
tick()
beforeFrame=files[file("out")]
assert(opened==0 and grant_calls==0)
files[file("arm")]=run.." "..epoch.."\n"
tick()
rangeStatus=files[file("status")]
assert(opened==0)
distance=3
tick()
assert(opened==1 and not companion and not stored)
tick()
assert(closed==1 and files[file("out")]:find("ready ",1,true))
task_live=false
task_manager.task_callback(native,task.completed)
assert(grant_calls==1 and process_calls==1 and alife_create_item==stock_create and alife_process_item==stock_process)
tick()
markerStatus=files[file("status")]
assert(files[file("out")]:find("ready ",1,true))
marker=false
tick()
driveFrame=files[file("out")]
driveAudit=files[file("audit")]

files,hooks={},{}
stock_hooks()
files["zonem/worker-epoch.txt"]=restoreEpoch.."\n"
files[file("scope")]=run.." "..restoreEpoch.." 0 19 30 7200 31 sharpening_stones 3\n"
assert(loadstring(restoreScript))()
on_game_start()
owned[31].uses=2
tick()
usesStatus=files[file("status")]
assert(not files[file("out")])
owned[31].uses=3
tick()
coldFrame=files[file("out")]
coldAudit=files[file("audit")]
assert(opened==1 and grant_calls==1 and process_calls==1 and closed==1)
hooks.actor_on_info_callback(actor,done_info)
replayAudit=files[file("audit")]
`);
    const ready = parseVillageFrame(lua.ctx.beforeFrame, drive);
    const completed = parseVillageFrame(lua.ctx.driveFrame, drive);
    const restored = parseVillageFrame(lua.ctx.coldFrame, restore);
    assert.equal(ready.active, true);
    assert.equal(completed.active, false);
    assert.equal(completed.rewardPoolCount, ready.rewardPoolCount + 1);
    assert.deepEqual(restored.reward, completed.reward);
    assert.equal(restored.rewardPoolCount, completed.rewardPoolCount);
    assert.match(lua.ctx.rangeStatus, /waiting-stock-talk-420cm/);
    assert.match(lua.ctx.markerStatus, /waiting-completed-pda-retired-marker/);
    assert.match(lua.ctx.usesStatus, /waiting-native-reward-readback/);
    assert.deepEqual(parseVillageAudit(lua.ctx.driveAudit, drive).reward, reward);
    assert.deepEqual(parseVillageAudit(lua.ctx.coldAudit, restore).seen, []);
    assert.throws(() => parseVillageAudit(lua.ctx.replayAudit, restore), /unexpected-village-info/);
  } finally {
    lua.global.close();
  }
});
