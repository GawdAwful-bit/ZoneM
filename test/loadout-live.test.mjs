import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { exerciseLoadoutLive, loadoutMotion, parseLoadoutLiveReport, stageLoadoutLive } from '../harness/loadout-live.mjs';

const run = 'a'.repeat(32);
const version = 'ZM_LOADOUT_LIVE_1';
const source = readFileSync(new URL('../harness/loadout-live.script', import.meta.url), 'utf8');
const lines = (nonce, role, seq, body) => `${version} ${nonce} ${role} ${seq}\n${body}\nEND\n`;
const report = (role, seq, body) => lines(run, role, seq, body);
const read = (text, role) => parseLoadoutLiveReport(text, { run, role, peer: 'alpha' });
const draw = (x, clip = 'norm_torso_2_idle_0', mask = 0) =>
  `drawn alpha wpn_ak74 ${mask} ${clip} ${x.toFixed(6)} 0.000000 0.000000 ${x.toFixed(6)} 1.000000 0.000000 ` +
  `${(x+0.17692).toFixed(6)} 1.000000 0.000000 0.176920 1.000000`;

function temp(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'zonem-test-loadout-live-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('stages one exclusive script with stock aliases and owns only its own cleanup', (t) => {
  const root = temp(t);
  const scripts = join(root, 'gamedata', 'scripts');
  const file = join(scripts, 'zonem_loadout_live.script');
  mkdirSync(scripts, { recursive: true });
  const layout = '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
    '$game_data$ = true | true | $fs_root$ | gamedata\\\n' +
    '$game_scripts$ = true | false | $game_data$ | scripts\\ | *.script | Game script files\n';
  writeFileSync(join(root, 'fsgame.ltx'), layout);
  assert.throws(() => stageLoadoutLive(root), /disposable/);
  const cleanup = stageLoadoutLive(root, { disposable: true });
  assert.equal(readFileSync(file, 'utf8'), source);
  assert.throws(() => stageLoadoutLive(root, { disposable: true }), { code: 'EEXIST' });
  cleanup();
  cleanup();
  assert.equal(existsSync(file), false);
  const second = stageLoadoutLive(root, { disposable: true });
  writeFileSync(file, 'changed');
  assert.throws(second, /changed/);
  assert.equal(readFileSync(file, 'utf8'), 'changed');
  rmSync(file);
  writeFileSync(join(root, 'fsgame.ltx'), layout.replace('appdata\\', '..\\appdata\\'));
  assert.throws(() => stageLoadoutLive(root, { disposable: true }), /alias/);
});

test('reports bind the nonce, peer and actual motion evidence', () => {
  const idle = read(report('bravo', 4, draw(0)), 'bravo');
  const moving = read(report('bravo', 5, draw(0.22, 'norm_torso_2_walk_0')), 'bravo');
  assert.equal(read(report('alpha', 2, 'ready 71 wpn_ak74 1 0 0'), 'alpha').item, 71);
  assert.equal(read(report('alpha', 3, 'clean 71'), 'alpha').kind, 'clean');
  assert.equal(read(report('bravo', 6, 'closed'), 'bravo').kind, 'closed');
  assert.equal(read(report('bravo', 5, draw(0.2)).replace(run, 'b'.repeat(32)), 'bravo'), undefined);
  assert.equal(read(report('bravo', 5, draw(0.2)).slice(0, -1), 'bravo'), undefined);
  assert.throws(() => read(report('bravo', 5, draw(0.2).replace('alpha', 'else')), 'bravo'), /Malformed/);
  assert.equal(loadoutMotion(idle, [idle]), undefined);
  assert.equal(loadoutMotion(idle, [{ ...moving, clip: 'norm_walk_fwd_0' }]), undefined);
  assert.equal(loadoutMotion(idle, [{ ...moving, gun: idle.gun }]), undefined);
  assert.equal(loadoutMotion(idle, [{ ...moving, alignment: 0.9 }]), undefined);
  assert.throws(() => loadoutMotion(idle, [{ ...moving, visibleAddons: 2 }]), /visible addon mask 2/);
  assert.equal(loadoutMotion(idle, [moving]).rootMeters, 0.22);
});

test('paired orchestration requests stock draw and cleanup and leaves ordinary bridge files intact', async (t) => {
  const root = temp(t);
  const makeMailbox = (role) => {
    const dir = join(root, role);
    mkdirSync(dir);
    for (const [name, body] of [['test.flag',''], ['replica.txt','client'], ['link.txt','online']])
      writeFileSync(join(dir, name), body);
    return { id: role, dir };
  };
  const alpha = makeMailbox('alpha'), bravo = makeMailbox('bravo');
  let move = 0, restore = 0, seq = 0;
  const timer = setInterval(() => {
    for (const { id, dir } of [alpha, bravo]) {
      const flag = join(dir, 'loadout-live.flag');
      if (!existsSync(flag)) continue;
      const [, nonce, role, peer] = readFileSync(flag, 'utf8').trim().split(' ');
      assert.equal(role, id);
      if (id === 'bravo') assert.equal(peer, 'alpha');
      const closing = existsSync(join(dir, `loadout-live-${nonce}.restore`));
      const body = id === 'alpha' ? (closing ? 'clean 71' : 'ready 71 wpn_ak74 1 0 0') :
        (closing ? 'closed' : (move ? draw(0.22, 'norm_torso_2_walk_0') : draw(0)));
      writeFileSync(join(dir, `loadout-live-${nonce}.report`), lines(nonce, id, ++seq, body));
    }
  }, 10);
  t.after(() => clearInterval(timer));
  const result = await exerciseLoadoutLive({ alpha, bravo, disposable: true, timeoutMs: 1500,
    moveAlpha() { move++; }, restoreAlpha() { restore++; } });
  assert.equal(result.alpha.item, 71);
  assert.equal(result.cleanup.item, 71);
  assert.equal(result.movement.rootMeters, 0.22);
  assert.equal(move, 1);
  assert.equal(restore, 1);
  for (const { dir } of [alpha, bravo]) assert.deepEqual(readdirSync(dir).sort(), ['link.txt','replica.txt','test.flag']);
});

const luaFixture = String.raw`
local files, now, callback = {}, 0, nil
local spawned, released, activated, weapon_state = 0, 0, 0, 1
local occupied, secondary, destination
local prior, fixture, entity, selected, slot = nil, nil, nil, nil, 1
local fixture_visible, silencer = true, false
local actor = {id=function() return 18 end, alive=function() return true end}
prior = {id=function() return 19 end, section=function() return 'wpn_pm' end}
selected = prior
function actor:iterate_inventory(fn)
    fn(self,prior)
    if fixture then fn(self,fixture) end
end
function actor:item_in_slot(n)
    if n==1 then return prior end
    if n==destination and activated>0 then return fixture end
    if n==2 then return occupied end
    if n==3 then return secondary end
end
function actor:active_slot() return slot end
function actor:active_item() return selected end
function actor:move_to_slot(item,n,skip)
    assert(item==fixture and not self:item_in_slot(n) and skip==false)
    activated,selected,slot,destination=activated+1,item,n,n
end
function actor:activate_slot(n)
    assert(n==1)
    selected,slot=prior,1
end
db = {actor=actor}
function time_global() return now end
function getFS() return {update_path=function(_,_,name) return name end} end
io.open = function(path, mode)
    if mode=='rb' then
        local bytes=files[path]
        if bytes==nil then return end
        return {read=function(_,limit) return bytes:sub(1,limit) end,close=function() end}
    end
    return {write=function(_,...) files[path]=table.concat({...}) end,close=function() end}
end
level = {name=function() return 'l01_escape' end,object_by_id=function(id) if id==71 then return fixture end end}
function RegisterScriptCallback(name, func) assert(name=='actor_on_update');callback=func end
function alife_create_item(section, parent)
    assert(section=='wpn_ak74' and parent==actor and spawned==0)
    entity={id=71,parent_id=18,section_name=function() return section end,name=function() return 'fixture' end}
    fixture={id=function() return 71 end,section=function() return section end,parent=function() return actor end,
        get_state=function() return weapon_state end}
    spawned=spawned+1
    return entity
end
function alife() return {object=function(_,id) if id==71 then return entity end end} end
function alife_release(item)
    assert(item==entity and selected==prior)
    fixture,entity,released=nil,nil,released+1
end
zonem_loadout = {inspect_weapon=function(item)
    assert(item==fixture)
    return {section='wpn_ak74',addons=0,upgrades={},visual_mask=0}
end}
local function vector(x,y,z) return {x=x,y=y,z=z} end
local gun = {bone_id=function(_,name) return ({wpn_scope=4,wpn_silencer=5,wpn_launcher=3})[name] end,
    bone_visible=function(_,id) return id==5 and silencer end,get_parent_bone=function() return 40 end,
    force_update_xform=function() end,get_visible=function() return fixture_visible end,
    get_transform=function() return {c=vector(0.17692,1,0),k=vector(1,0,0)} end}
local body = {get_attachment=function(_,key) if key=='zonem_held_gun' then return gun end end,
    get_visible=function() return true end,force_update_xform=function() end,
    bone_id=function(_,name) if name=='bip01_r_finger1' then return 40 else return 41 end end,
    bone_visible=function() return true end,bone_position=function(_,id) return vector(id==40 and 0 or 0.04,1,0) end,
    get_transform=function() return {c=vector(0,0,0)} end}
local root = {get_visible=function() return true end,get_attachment=function(_,child) if child=='body' then return body end end}
level.get_attachment=function(name) if name=='zonem_player_alpha' then return root end end
zonem_render = {inspect_held=function() return {'alpha wpn_ak74 0 1 0 1 0 0 0.17692 norm_torso_2_idle_0'} end}
local function set(name, bytes) files['zonem/'..name]=bytes end
local function tick(delta) now=now+delta;callback() end
local function row() return assert(files['zonem/loadout-live-'..run..'.report']) end
local function arm(role)
    set('loadout-live.flag','ZM_LOADOUT_LIVE_1 '..run..' '..role..(role=='bravo' and ' alpha' or '')..'\n')
    set('replica.txt','client');set('link.txt','online')
end
`;

async function runLua(body) {
  const lua = await Lua.create();
  try {
    lua.ctx.run = run;
    return await lua.doString(`${source}\n${luaFixture}\non_game_start()\n${body}`);
  } finally {
    lua.global.close();
  }
}

test('Lua fixture waits for the test gate and draw completion, creates only once and releases its own native item', async () => {
  const text = await runLua(String.raw`
    arm('alpha');tick(50);assert(spawned==0)
    set('test.flag','');tick(50);tick(50)
    assert(spawned==1 and activated==1 and files['zonem/loadout-live-'..run..'.report']==nil)
    weapon_state=0;tick(50)
    assert(row():find('ready 71 wpn_ak74 1 0 0',1,true))
    set('loadout-live-'..run..'.restore',run..'\n');tick(50);tick(50);tick(50)
    assert(released==1 and spawned==1 and selected==prior and fixture==nil)
    return row()
  `);
  assert.equal(read(text, 'alpha').kind, 'clean');
});

test('Lua keeps the first weapon equipped in its slot and uses the free second slot', async () => {
  await runLua(String.raw`
    occupied={id=function() return 81 end}
    arm('alpha');set('test.flag','');tick(50);weapon_state=0;tick(50)
    assert(destination==3 and row():find('ready 71 wpn_ak74 1 0 0',1,true))
    set('loadout-live-'..run..'.restore',run..'\n');tick(50);tick(50);tick(50)
    assert(row():find('clean 71',1,true) and released==1 and actor:item_in_slot(2):id()==81)
  `);
});

test('Lua leaves both occupied weapon slots untouched', async () => {
  await runLua(String.raw`
    occupied,secondary={},{}
    arm('alpha');set('test.flag','');tick(50)
    assert(spawned==0 and row():find('error both-slots-occupied',1,true))
  `);
});

test('Lua declines a pre-existing AK-74 without adding or releasing any item', async () => {
  const text = await runLua(String.raw`
    fixture={id=function() return 117 end,section=function() return 'wpn_ak74' end}
    arm('alpha');set('test.flag','');tick(50)
    assert(row():find('error inventory-not-empty',1,true))
    set('loadout-live-'..run..'.restore',run..'\n');tick(50)
    assert(spawned==0 and released==0 and fixture:id()==117)
    return row()
  `);
  assert.deepEqual(read(text, 'alpha'), { seq: 2, kind: 'clean', item: null });
});

test('the probe reports a vanished weapon after a sustained gap during motion', async () => {
  const text = await runLua(String.raw`
    arm('bravo');set('test.flag','');tick(50)
    fixture_visible=false;tick(300)
    assert(row():find('drawn alpha',1,true))
    tick(1300)
    return row()
  `);
  assert.equal(read(text, 'bravo').reason, 'hidden-gun');
});

test('Lua reads only Bravo’s actual mounted bone flags and ignores a hidden gun', async () => {
  const text = await runLua(String.raw`
    arm('bravo');set('test.flag','');fixture_visible=false;tick(50)
    assert(files['zonem/loadout-live-'..run..'.report']==nil)
    fixture_visible=true;tick(50)
    assert(row():find('drawn alpha wpn_ak74 0',1,true))
    silencer=true;tick(50)
    assert(spawned==0)
    return row()
  `);
  assert.equal(read(text, 'bravo').visibleAddons, 2);
});
