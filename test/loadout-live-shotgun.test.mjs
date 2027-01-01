import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { spawnSync } from 'node:child_process';
import { exerciseShotgunLoadoutLive, parseShotgunLoadoutReport, stageLoadoutLive } from '../harness/loadout-live.mjs';

const protocol = 'ZM_LOADOUT_SHOTGUN_1', run = 'e'.repeat(32);
const source = readFileSync(new URL('../harness/loadout-live-shotgun.script', import.meta.url), 'utf8');
const text = (nonce, role, seq, row) => `${protocol} ${nonce} ${role} ${seq}\n${row}\nEND\n`;
const read = (role, row) => parseShotgunLoadoutReport(text(run, role, 1, row), { role, run, peer: 'alpha' });
const native = (phase, state, sub, loaded, reserve, crouched, seen) =>
  `native ${phase} 71 72 73 74 ${state} ${sub} ${loaded} ${reserve} ${crouched} ${seen}`;
const drawn = (outfit, cycle = 'norm_torso_9_idle_0') =>
  `drawn alpha stalker_${outfit}_outfit ${cycle} 0.099925 0.997564`;

function temp(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'zonem-shotgun-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('shotgun staging is exclusive and separate from existing AK-74 staging', (t) => {
  const root = temp(t), scripts = join(root, 'gamedata', 'scripts');
  const sidecar = join(scripts, 'zonem_loadout_live.script');
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(root, 'fsgame.ltx'), '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
    '$game_data$ = true | true | $fs_root$ | gamedata\\\n$game_scripts$ = true | false | $game_data$ | scripts\\\n');
  assert.throws(() => stageLoadoutLive(root, { shotgun: true }), /disposable/);
  const close = stageLoadoutLive(root, { disposable: true, shotgun: true });
  assert.equal(readFileSync(sidecar, 'utf8'), source);
  assert.throws(() => stageLoadoutLive(root, { disposable: true }), { code: 'EEXIST' });
  close();
  assert.equal(existsSync(sidecar), false);
});

test('shotgun arguments reject conflicting trials before resolving any game directories', () => {
  const cli = new URL('../harness/playtest.mjs', import.meta.url);
  for (const invalid of [['--loadout'], ['--internet'], ['--reload']]) {
    const result = spawnSync(process.execPath, ['harness/playtest.mjs', '--alpha', 'unused-alpha', '--bravo', 'unused-bravo',
      '--server', 'unused-server', '--native', '--worker', 'unused-worker', '--loadout-shotgun', ...invalid],
    { cwd: new URL('../', cli), encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 1, result.error?.message);
    assert.match(result.stderr, /Use --loadout-shotgun alone/);
  }
});

test('shotgun reports bind the nonce, peer and fixture IDs and reject impossible or legacy records', () => {
  assert.deepEqual(read('alpha', native('first-done', 0, 0, 6, 4, 0, 7)).fixtures, [71, 72, 73, 74]);
  assert.equal(read('bravo', drawn('predator', 'cr_torso_9_reload_1')).clip, 'cr_torso_9_reload_1');
  assert.throws(() => read('bravo', drawn('predator').replace('alpha', 'someone')), /Malformed/);
  assert.throws(() => read('alpha', native('first-done', 0, 0, 7, 3, 0, 7)), /Malformed/);
  assert.throws(() => read('alpha', native('first-done', 0, 0, 6, 4, 0, 7).replace('71 72', '71 71')), /Malformed/);
  assert.equal(parseShotgunLoadoutReport(text('b'.repeat(32), 'alpha', 1, 'clean 71 72 73 74'), { run, role: 'alpha' }), undefined);
  assert.equal(parseShotgunLoadoutReport(text(run, 'alpha', 1, 'clean 71 72 73 74').replace(protocol, 'ZM_LOADOUT_LIVE_1'), { run, role: 'alpha' }), undefined);
});

test('paired driver orders reload, outfit swap and interrupt and requires matching native cleanup', async (t) => {
  const root = temp(t);
  function mailbox(id) {
    const dir = join(root, id);
    mkdirSync(dir);
    for (const [name, data] of [['test.flag', ''], ['replica.txt', 'client'], ['link.txt', 'online']]) writeFileSync(join(dir, name), data);
    return { id, dir };
  }
  const alpha = mailbox('alpha'), bravo = mailbox('bravo');
  let seq = 0, firstTicks = 0, secondTicks = 0;
  const seen = new Set();
  const timer = setInterval(() => {
    const flag = join(alpha.dir, 'loadout-live.flag');
    if (!existsSync(flag)) return;
    const [, nonce] = readFileSync(flag, 'utf8').split(' ');
    const prefix = `loadout-live-${nonce}`;
    const command = (name) => existsSync(join(alpha.dir, `${prefix}.${name}`)) && seen.add(name);
    let a = native('drought', 0, 0, 0, 10, 0, 0), b = drawn('drought');
    if (command('interrupt')) {
      a = native('stowed', 3, 1, 1, 3, 1, 3);
      b = 'stowed alpha';
    } else if (command('reload-crouched')) {
      const stage = secondTicks++ < 6 ? 0 : 1;
      a = native('second', 7, stage, stage, 4-stage, 1, stage ? 3 : 1);
      b = drawn('predator', `cr_torso_9_reload_${stage}`);
    } else if (command('swap')) {
      a = native('predator', 0, 0, 0, 4, 1, 7);
      b = drawn('predator', 'cr_torso_9_aim_0');
    } else if (command('reload')) {
      const stage = Math.min(2, Math.floor(firstTicks++/6));
      a = stage === 2 ? native('first-done', 0, 0, 6, 4, 0, 7) : native('first', 7, stage, stage, 10-stage, 0, stage ? 3 : 1);
      b = drawn('drought', `norm_torso_9_reload_${stage}`);
    }
    if (existsSync(join(alpha.dir, `${prefix}.restore`))) a = 'clean 71 72 73 74';
    if (existsSync(join(bravo.dir, `${prefix}.restore`))) b = 'closed';
    for (const [peer, row] of [[alpha, a], [bravo, b]]) writeFileSync(join(peer.dir, `${prefix}.report`), text(nonce, peer.id, ++seq, row));
  }, 10);
  t.after(() => clearInterval(timer));
  const result = await exerciseShotgunLoadoutLive({ alpha, bravo, disposable: true, timeoutMs: 1500 });
  assert.deepEqual([...seen], ['reload', 'swap', 'reload-crouched', 'interrupt']);
  assert.deepEqual(result.reload.cycles.map(({ clip }) => clip), ['norm_torso_9_reload_0', 'norm_torso_9_reload_1', 'norm_torso_9_reload_2']);
  assert.equal(result.interrupted.peer.kind, 'stowed');
  assert.deepEqual(result.cleanup.fixtures, [71, 72, 73, 74]);
  for (const { dir } of [alpha, bravo]) assert.deepEqual(readdirSync(dir).sort(), ['link.txt', 'replica.txt', 'test.flag']);
});

const luaHarness = String.raw`
local files, now, callback = {}, 0, nil
local by_id, items, slots, spawns, releases = {}, {}, {}, 0, 0
local active, ammo, reloads, crouched = 1, 0, 0, false
function time_global() return now end
function RegisterScriptCallback(name,fn) assert(name=='actor_on_update');callback=fn end
function getFS() return {update_path=function(_,_,name) return name end} end
function IsMoveState(name) assert(name=='mcCrouch');return crouched end
function get_console() return {get_bool=function() return false end} end
key_bindings={kCROUCH=6}
function bind_to_dik(key) return key end
function alife() return {object=function(_,id) return by_id[id] end} end
io.open=function(path,mode)
    if mode=='rb' then
        if not files[path] then return end
        return {read=function(_,limit) return files[path]:sub(1,limit) end,close=function() end}
    end
    return {write=function(_,...) files[path]=table.concat({...}) end,close=function() end}
end
level={name=function() return 'l01_escape' end,object_by_id=function(id) return items[id] end,
    hold_action=function() crouched=true end,release_action=function() crouched=false end}
local actor = {id=function() return 18 end,alive=function() return true end}
function actor:iterate_inventory(notify)
    for _,item in pairs(items) do if notify(self,item) then break end end
end
function actor:item_in_slot(n) return slots[n] end
function actor:active_slot() return active end
function actor:active_item() return slots[active] end
function actor:activate_slot(n) active=n;items[71].state=3 end
function actor:move_to_slot(item,n,skip)
    assert(slots[n]==nil and item:parent()==self)
    slots[n]=item
    if not skip then active=n end
end
function actor:move_to_ruck(item) assert(slots[7]==item);slots[7]=nil end
function actor:reload_weapon()
    assert(slots[active]==items[71] and ammo==0 and items[74].rounds>0)
    reloads=reloads+1;items[71].state,items[71].sub=7,0
end
function create(section,id)
    local item={state=0,sub=0,id=function() return id end,section=function() return section end,
        name=function() return section..id end,parent=function() return actor end,is_weapon=function() return id==71 end,
        get_state=function(self) return self.state end,get_weapon_substate=function(self) return self.sub end,
        get_ammo_in_magazine=function() return ammo end, set_ammo_elapsed=function(_,n) assert(id==71);ammo=n end,
        ammo_get_count=function(self) return self.rounds end}
    local entity={id=id,parent_id=18,name=item.name,section_name=item.section}
    items[id],by_id[id]=item,entity
    return entity
end
function alife_create_item(section,parent,args)
    assert(parent==actor)
    spawns=spawns+1
    local entity=create(section,70+spawns)
    if args then assert(args.ammo==10);items[entity.id].rounds=args.ammo;return {entity} end
    return entity
end
function alife_release(entity)
    assert(entity.id>=71 and entity.id<=74 and by_id[entity.id]==entity and active==1 and slots[7]==items[51])
    if slots[2]==items[entity.id] then slots[2]=nil end
    items[entity.id],by_id[entity.id],releases=nil,nil,releases+1
end
create('wpn_pm',50);create('novice_outfit',51);slots[1],slots[7]=items[50],items[51]
db={actor=actor}
ini_sys={r_string_ex=function(_,section,key) assert(section=='wpn_mp133' and key=='ammo_class');return 'ammo_12x70_buck, ammo_12x76_zhekan' end}
local function set(name,contents) files['zonem/'..name]=contents end
local function command(name) set('loadout-live-'..run..'.'..name,run..'\n') end
local function tick(count) for _=1,count or 1 do now=now+30;callback() end end
local function row() return assert(files['zonem/loadout-live-'..run..'.report']) end
local function arm(role)
    set('loadout-live.flag','ZM_LOADOUT_SHOTGUN_1 '..run..' '..role..(role=='bravo' and ' alpha' or '')..'\n')
    set('replica.txt','client');set('link.txt','online')
end
`;

async function runLua(check) {
  const lua = await Lua.create();
  try {
    lua.ctx.run = run;
    return await lua.doString(`${source}\n${luaHarness}\non_game_start()\n${check}`);
  } finally {
    lua.global.close();
  }
}

test('Lua uses native reload and slot calls after mailbox and inventory checks and restores the original outfit', async () => {
  const result = await runLua(String.raw`
    arm('alpha');tick();assert(spawns==0)
    set('test.flag','');tick(5)
    assert(spawns==4 and reloads==0 and slots[7]==items[72])
    command('reload');tick(2);assert(reloads==1)
    items[71].sub=1;ammo=6;items[74].rounds=4;tick()
    items[71].sub=2;tick();items[71].state=0;tick(2)
    assert(row():find('native first-done 71 72 73 74 0 2 6 4 0 7',1,true))
    command('swap');tick(6);assert(slots[7]==items[73] and slots[active]==items[71] and crouched)
    command('reload-crouched');tick(2);assert(reloads==2)
    items[71].sub=1;ammo=1;items[74].rounds=3;tick()
    command('interrupt');tick(3)
    assert(row():find('native stowed 71 72 73 74 3 1 1 3 1 3',1,true))
    command('restore');tick(5)
    assert(releases==4 and slots[7]==items[51] and active==1 and not crouched)
    return row()
  `);
  assert.deepEqual(parseShotgunLoadoutReport(result, { run, role: 'alpha' }).fixtures, [71, 72, 73, 74]);
});

test('Lua refuses preexisting compatible ammunition and cleans without releasing unrelated items', async () => {
  await runLua(String.raw`
    create('ammo_12x76_zhekan',67);arm('alpha');set('test.flag','');tick(3)
    assert(spawns==0 and row():find('inventory-not-empty',1,true))
    command('restore');tick(3)
    assert(releases==0 and slots[7]==items[51] and by_id[67])
    assert(row():find('clean - - - -',1,true))
  `);
});

test('Bravo Lua requires the actual world models, a visible attachment and right-hand grip before reporting reload or stow', async () => {
  const result = await runLua(String.raw`
    local body_model, visible, has_gun = [[actors\stalker_neutral\stalker_neutral2c_merc]]
    local outfit, clip, parent = 'stalker_predator_outfit','cr_torso_9_reload_1',40
    local function xyz(x,y,z) return {x=x,y=y,z=z} end
    local gun={get_model=function() return [[dynamics\weapons\wpn_mp133\wpn_mp133.ogf]] end,
        get_visible=function() return visible end,get_parent_bone=function() return parent end,
        force_update_xform=function() end,get_transform=function() return {c=xyz(0.1,1,0),k=xyz(1,0,0)} end}
    local body={get_attachment=function(_,key) if has_gun and key=='zonem_held_gun' then return gun end end,
        get_model=function() return body_model end,get_visible=function() return true end,
        force_update_xform=function() end,bone_visible=function() return true end,
        bone_id=function(_,name) return name=='bip01_r_finger1' and 40 or 41 end,
        bone_position=function(_,id) return xyz(id==40 and 0 or 0.04,1,0) end}
    level.get_attachment=function(name)
        if name=='zonem_player_alpha' then return {get_attachment=function() return body end,get_visible=function() return true end} end
    end
    zonem_render={inspect_held=function() return {'alpha wpn_mp133 0 0 0 1 0 0 0.1 '..clip} end,
        inspect_outfits=function() return {'alpha '..outfit..' '..body_model} end}
    arm('bravo');set('test.flag','');visible,has_gun=true,true;tick()
    assert(not files['zonem/loadout-live-'..run..'.report'])
    body_model=[[actors\stalker_neutral\stalker_neutral2apex]];visible=false;tick()
    assert(not files['zonem/loadout-live-'..run..'.report'])
    visible=true;tick()
    assert(row():find('drawn alpha stalker_predator_outfit cr_torso_9_reload_1 0.100000 1.000000',1,true))
    has_gun=false;tick()
    return row()
  `);
  assert.equal(parseShotgunLoadoutReport(result, { run, role: 'bravo', peer: 'alpha' }).kind, 'stowed');
});
