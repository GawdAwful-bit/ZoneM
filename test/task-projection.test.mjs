import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { formatTaskView, openTaskProjectionClient, openTaskProjectionObserver, parseObservedTask,
  parseProjectionStatus } from '../harness/task-projection.mjs';

const source = readFileSync(new URL('../harness/task-projection.script', import.meta.url), 'utf8');
const run = 'a'.repeat(32);
const epoch = 'dfdea2dd-2d76-4019-a3c0-b2036fdf2e52';
const active = 'active task_fanat_training_1 l01_escape 0 task_fanat_training_1_1 esc_2_14_boars_kmb_restr';

test('observer and projection codecs only carry the initial stock objective', () => {
  const observed = `ZM_TASK_OBSERVED_1 ${run} 7\n${active}\nEND\n`;
  const snapshot = parseObservedTask(observed, run);
  assert.equal(formatTaskView(snapshot, run), `ZM_TASK_VIEW_1 ${run} 7\n${active}\nEND\n`);
  assert.equal(formatTaskView({ seq: 8, active: false }, run), `ZM_TASK_VIEW_1 ${run} 8\ninactive\nEND\n`);
  assert.equal(parseObservedTask(observed.slice(0, -1), run), undefined);
  assert.equal(parseObservedTask(observed, 'b'.repeat(32)), undefined);
  assert.throws(() => parseObservedTask(observed.replace('training_1_1', 'training_1_7'), run), /Unsupported/);
  assert.throws(() => formatTaskView({ ...snapshot, active: true, target: 'other-target' }, run), /initial Fanatic/);
  assert.deepEqual(parseProjectionStatus(`ZM_TASK_STATUS_1 ${run} 7 visible\nEND\n`, run), { seq: 7, state: 'visible' });
});

test('the disposable relay refuses repeated observations and a changed bridge UUID', () => {
  // This short-lived mailbox is retained under the caller's task-specific TEMP.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'zonem-task-projection-')));
  const write = (file, contents) => writeFileSync(join(dir, file), contents);
  const read = (file) => readFileSync(join(dir, file), 'utf8');
  assert.throws(() => openTaskProjectionObserver(dir), /disposable/);
  write('test.flag', '');
  write('replica.txt', 'client');
  write('link.txt', 'online');
  write('scene.txt', `${epoch} 0 0 0 0\nEND\n`);
  const observed = openTaskProjectionObserver(dir, { disposable: true });
  const nonce = read('task-projection-observe.flag').trim().split(' ')[1];
  const obs = `task-projection-${nonce}.observed`;
  const client = openTaskProjectionClient(dir, { disposable: true, readObserved: observed.read });
  assert.equal(client.publish(), false);
  write(obs, `ZM_TASK_OBSERVED_1 ${nonce} 7\n${active}\nEND\n`);
  assert.equal(client.publish(), true);
  const view = readdirSync(dir).find((name) => name.endsWith('.view'));
  assert.match(read(view), /^ZM_TASK_VIEW_1 [a-f0-9]{32} 7\nactive /);
  assert.equal(client.publish(), false);
  const old = new Date(Date.now() - 4000);
  utimesSync(join(dir, obs), old, old);
  assert.equal(observed.read(), undefined);
  write('scene.txt', 'aa74f6ab-1059-487d-8d2e-f07991ed1420 0 0 0 0\nEND\n');
  write(obs, `ZM_TASK_OBSERVED_1 ${nonce} 8\ninactive\nEND\n`);
  assert.equal(client.publish(), false);
  assert.match(read(view), / 7\nactive/);
  client.close();
  observed.close();
  assert.equal(read('task-projection.flag'), 'stopped\n');
  assert.equal(read('task-projection-observe.flag'), 'stopped\n');
});

const mocks = String.raw`
local files, callbacks, rows = {}, {}, {}
local clock, added, removed = 0, 0, 0
local present, story_available, local_task = true, true, false
local name, title, earlier = 'esc_2_14_boars_kmb_restr', 'task_fanat_training_1_1', false
local target, stage, vertex = 120, 0, 260611
local function prohibited() error('stock quest mutation') end
give_info, give_task, CGameTask = prohibited, prohibited, prohibited
news_manager = setmetatable({},{__index=prohibited})
task = {in_progress=0}
function RegisterScriptCallback(event, fn) callbacks[event]=fn end
function time_global() return clock end
function getFS() return {update_path=function(_,_,path) return path end} end
io.open=function(path,mode)
    if mode=='rb' then
        local bytes=files[path]
        if bytes==nil then return end
        return {read=function(_,n) return bytes:sub(1,n) end,close=function() return true end}
    end
    return {write=function(_,value) files[path]=value;return true end,close=function() return true end}
end
level = {present=function() return present end, name=function() return 'l01_escape' end}
function level.map_get_object_spots_by_id(id) return rows[id] or {} end
function level.map_add_object_spot(id, kind, hint)
    assert(id==120 and kind=='secondary_task_location')
    rows[id]=rows[id] or {}
    table.insert(rows[id],{spot_type=kind,text=hint})
    added=added+1
    if _G.COnMapLocationAdded then _G.COnMapLocationAdded(kind,id) end
end
function level.map_remove_object_spot(id, kind)
    assert(id==120 and kind=='secondary_task_location')
    assert(rows[id][1].text=='[ZoneM] Stock tutorial title')
    table.remove(rows[id],1)
    removed=removed+1
end
level.map_add_object_spot_ser=prohibited
game = {translate_string=function(key) return key==title and 'Stock tutorial title' or key end}
function get_story_object_id(id) if story_available and id==name then return 120 end end
function get_object_story_id(id) if id==120 then return name end end
function alife()
    return {object=function(_,id)
        if id==120 then return {section_name=function() return 'space_restrictor' end,
            name=function() return name end,m_game_vertex_id=630,m_level_vertex_id=vertex} end
    end}
end
local native = {get_id=function() return 'task_fanat_training_1' end,get_title=function() return title end,
    get_map_location=function() return 'secondary_task_location' end,get_map_object_id=function() return target end}
db = {actor={alive=function() return true end,get_task=function() return local_task and native or nil end,
    get_task_state=function() return local_task and 0 or 1 end,give_task=prohibited}}
task_manager = {get_task_manager=function()
    return {task_info={task_fanat_training_1={stage=stage,status='selected'}}}
end}
function has_alife_info(id) return id=='fanat_training_start_done' or (earlier and id=='fanat_training_artefact_taken_done') end
local function set(name,value) files['zonem/'..name]=value end
local function get(name) return files['zonem/'..name] end
local function tick(delta) clock=clock+delta;callbacks.actor_on_update() end
local function flag(scope, bridge)
    set('test.flag','');set('replica.txt','client');set('link.txt','online')
    set('task-projection.flag','ZM_TASK_PROJECTION_1 '..scope..' '..bridge..'\n')
    set('scene.txt',bridge..' 0 0 0 0\nEND\n')
end
local function view(scope, seq, row)
    set('task-projection-'..scope..'.view','ZM_TASK_VIEW_1 '..scope..' '..seq..'\n'..row..'\nEND\n')
end
local function check(scope,seq,name)
    assert(get('task-projection-'..scope..'.status')=='ZM_TASK_STATUS_1 '..scope..' '..seq..' '..name..'\nEND\n')
end
`;

async function luaCase(testSource) {
  const lua = await Lua.create();
  try {
    lua.ctx.run = run;
    lua.ctx.epoch = epoch;
    lua.ctx.active = active;
    return await lua.doString(`${source}\n${mocks}\non_game_start()\n${testSource}`);
  } finally {
    lua.global.close();
  }
}

test('read hook requires the actual native target and title as well as selected stage zero', () => luaCase(String.raw`
    assert(read_stock()==nil)
    local_task=true
    local result=assert(read_stock())
    assert(result.active and result.stage==0 and result.target==name and result.title==title)
    target=122; assert(read_stock()==nil); target=120
    title='task_fanat_training_1_3'; assert(read_stock()==nil); title='task_fanat_training_1_1'
    stage=1;assert(read_stock()==nil);stage=0
    earlier=true;assert(read_stock()==nil);earlier=false
    vertex=260612;assert(read_stock()==nil);vertex=260611
    set('test.flag','');set('task-projection-observe.flag','ZM_TASK_OBSERVE_1 '..run..'\n');tick(100)
    assert(get('task-projection-'..run..'.observed')=='ZM_TASK_OBSERVED_1 '..run..' 1\n'..active..'\nEND\n')
    assert(added==0 and removed==0)
`));

test('projection is opt-in, deduplicated, withdrawn by inactive snapshots and expires on stale delivery', () => luaCase(String.raw`
    view(run,1,active);tick(100);assert(added==0)
    flag(run,epoch);tick(100);check(run,1,'visible');assert(added==1 and #rows[120]==1)
    tick(100);check(run,1,'visible');assert(added==1)
    view(run,1,'inactive');tick(100);assert(removed==0)
    tick(2100);check(run,1,'expired');assert(removed==1 and #rows[120]==0)
    view(run,2,active);tick(100);check(run,2,'visible');assert(added==2)
    view(run,3,'inactive');tick(100);check(run,3,'empty');assert(removed==2)
    view(run,2,active);tick(100);check(run,3,'empty');assert(added==2)
`));

test('stock event dispatch stays enabled and a changed spot is never removed', () => luaCase(String.raw`
    local notified=0
    _G.COnMapLocationAdded=function(kind,id)
        assert(kind=='secondary_task_location' and id==120)
        notified=notified+1
    end
    _G.COnMapLocationRemoved=function() end
    flag(run,epoch);view(run,1,active);tick(100);check(run,1,'visible')
    assert(notified==1)
    view(run,2,'inactive');tick(100);check(run,2,'empty')
    assert(removed==1)
    view(run,3,active);tick(100);check(run,3,'visible')
    rows[120][1].text='Stock objective'
    view(run,4,'inactive');tick(100)
    assert(notified==2 and removed==1 and rows[120][1].text=='Stock objective')
`));

test('disconnect and actor teardown clear the native marker and fence a retired connection', () => luaCase(String.raw`
    flag(run,epoch);view(run,1,active);tick(100);check(run,1,'visible')
    set('link.txt','offline');tick(100);check(run,1,'disconnected');assert(#rows[120]==0)
    flag(run,epoch);view(run,2,active);tick(100);assert(added==1)
    local second=string.rep('b',32)
    flag(second,epoch);view(second,1,active);tick(100);check(second,1,'visible')
    callbacks.actor_on_net_destroy();check(second,1,'disconnected');assert(#rows[120]==0)
    tick(100);assert(added==2 and removed==2)
`));

test('a new bridge UUID or clock rollback cannot replay the old marker while link stays online', () => luaCase(String.raw`
    flag(run,epoch);view(run,1,active);tick(100);check(run,1,'visible')
    local other='aa74f6ab-1059-487d-8d2e-f07991ed1420'
    set('scene.txt',other..' 0 0 0 0\nEND\n');tick(100);check(run,1,'disconnected')
    flag(run,other);view(run,2,active);tick(100);assert(added==1 and removed==1)
    local second=string.rep('b',32)
    flag(second,other);view(second,1,active);tick(100);check(second,1,'visible')
    clock=0;tick(100);check(second,1,'disconnected');assert(removed==2)
`));

test('missing stock anchors and competing native spots fail closed with no task writes', () => luaCase(String.raw`
    flag(run,epoch);view(run,1,active)
    story_available=false;tick(100);check(run,1,'anchor-unavailable');assert(added==0)
    story_available=true
    local foreign={spot_type='secondary_task_location',text='ordinary native task'}
    rows[120]={foreign};tick(100);check(run,1,'occupied');assert(added==0 and removed==0)
    rows[120]={};tick(100);check(run,1,'visible');assert(added==1)
    table.insert(rows[120],1,foreign);tick(100);check(run,1,'occupied')
    view(run,2,'inactive');tick(100);check(run,2,'cleanup-pending');assert(removed==0)
    table.remove(rows[120],1);tick(100);check(run,2,'empty');assert(removed==1)
    local_task=true;view(run,3,active);tick(100);check(run,3,'local-task');assert(added==1)
`));
