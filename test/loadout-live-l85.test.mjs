import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { exerciseL85Live, parseL85LiveReport, stageL85Live } from '../harness/loadout-live-l85.mjs';

const run = 'c'.repeat(32), protocol = 'ZM_LOADOUT_L85_1';
const source = readFileSync(new URL('../harness/loadout-live-l85.script', import.meta.url), 'utf8');
const receipt = (nonce, role, seq, row) => `${protocol} ${nonce} ${role} ${seq}\n${row}\nEND\n`;
const native = (phase, mask, loaded, reserve, state = 0) => `native ${phase} 61 62 63 ${state} ${mask} ${loaded} ${reserve}`;
const draw = (mask, clip = 'norm_torso_2_idle_0', x = 0, peak = 0, samples = 0) =>
  `drawn alpha ${mask} ${clip} ${x.toFixed(6)} 0.000000 ${(x+0.1375).toFixed(6)} 0.000000 0.137500 1.000000 ${peak.toFixed(6)} ${samples}`;
const parse = (role, row) => parseL85LiveReport(receipt(run, role, 1, row), { run, role, peer: 'alpha' });

function temporary(t) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'zonem-l85-live-test-')));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('staging requires private stock aliases, is exclusive, and removes only its original script', (t) => {
  const root = temporary(t), scripts = join(root, 'gamedata', 'scripts');
  const file = join(scripts, 'zonem_loadout_l85_live.script');
  mkdirSync(scripts, { recursive: true });
  const layout = '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
    '$game_data$ = true | true | $fs_root$ | gamedata\\\n$game_scripts$ = true | false | $game_data$ | scripts\\\n';
  writeFileSync(join(root, 'fsgame.ltx'), layout);
  assert.throws(() => stageL85Live(root), /disposable/);
  const cleanup = stageL85Live(root, { disposable: true });
  assert.equal(readFileSync(file, 'utf8'), source);
  assert.throws(() => stageL85Live(root, { disposable: true }), { code: 'EEXIST' });
  writeFileSync(file, 'foreign bytes');
  assert.throws(cleanup, /changed/);
  assert.equal(readFileSync(file, 'utf8'), 'foreign bytes');
  rmSync(file);
  const remove = stageL85Live(root, { disposable: true });
  remove();
  remove();
  assert(!existsSync(file));
  writeFileSync(join(root, 'fsgame.ltx'), layout.replace('appdata\\', '..\\appdata\\'));
  assert.throws(() => stageL85Live(root, { disposable: true }), /alias/);
});

test('reports bind the nonce and role and bound addon, ammunition, and motion evidence', () => {
  assert.deepEqual(parse('alpha', native('attached', 2, 25, 15)).ids, [61, 62, 63]);
  assert.equal(parse('bravo', draw(2, 'norm_torso_2_reload_0', 0, 0.045, 4)).samples, 4);
  assert.throws(() => parse('alpha', native('plain', 3, 25, 15)), /Malformed/);
  assert.throws(() => parse('alpha', native('plain', 0, 31, 14)), /Malformed/);
  assert.throws(() => parse('alpha', native('plain', 0, 25, 15).replace('61 62', '61 61')), /Malformed/);
  assert.throws(() => parse('bravo', draw(2).replace('alpha', 'somebody')), /Malformed/);
  assert.equal(parseL85LiveReport(receipt('b'.repeat(32), 'bravo', 1, draw(0)), { run, role: 'bravo', peer: 'alpha' }), undefined);
});

function mailbox(root, id) {
  const dir = join(root, id);
  mkdirSync(dir);
  for (const [name, data] of [['test.flag', ''], ['replica.txt', 'client'], ['link.txt', 'online']]) writeFileSync(join(dir, name), data);
  return { id, dir };
}

test('paired driver requires plain, attached, moving, reloaded and bare evidence before clean receipts', async (t) => {
  const root = temporary(t), alpha = mailbox(root, 'alpha'), bravo = mailbox(root, 'bravo');
  let seq = 0, moves = 0, returns = 0, reloadTicks = 0;
  const commands = new Set();
  const timer = setInterval(() => {
    const flag = join(alpha.dir, 'loadout-l85.flag');
    if (!existsSync(flag)) return;
    const [, token] = readFileSync(flag, 'utf8').split(' ');
    const base = `loadout-l85-${token}`;
    const requested = (verb) => existsSync(join(alpha.dir, `${base}.${verb}`)) && commands.add(verb);
    let a = native('plain', 0, 25, 15), b = draw(0);
    if (requested('detach')) {
      a = native('bare', 0, 30, 10);
    } else if (requested('reload')) {
      if (reloadTicks++ < 8) {
        a = native('reloading', 2, 25, 15, 7);
        b = draw(2, 'norm_torso_2_reload_0', 0, 0.04, 5);
      } else {
        a = native('reloaded', 2, 30, 10);
        b = draw(2);
      }
    } else if (requested('attach')) {
      a = native('attached', 2, 25, 15);
      b = moves > returns ? draw(2, 'norm_torso_2_walk_0', 0.22) : draw(2);
    }
    if (requested('restore')) a = 'clean 61 62 63';
    if (existsSync(join(bravo.dir, `${base}.restore`))) b = 'closed';
    for (const [peer, row] of [[alpha, a], [bravo, b]]) writeFileSync(join(peer.dir, `${base}.report`), receipt(token, peer.id, ++seq, row));
  }, 10);
  t.after(() => clearInterval(timer));
  const result = await exerciseL85Live({ alpha, bravo, disposable: true, timeoutMs: 1500,
    moveAlpha() { moves++; }, restoreAlpha() { returns++; } });
  assert.deepEqual([...commands], ['attach', 'reload', 'detach', 'restore']);
  assert.equal(result.attached.peer.mask, 2);
  assert(Math.abs(result.walk.gunMeters-0.22) < 1e-6);
  assert.equal(result.reload.remoteReload.peak, 0.04);
  assert.equal(result.detached.peer.mask, 0);
  assert.deepEqual(result.cleanup.ids, [61, 62, 63]);
  assert.equal(moves, 1);
  assert.equal(returns, 1);
  for (const { dir } of [alpha, bravo]) assert.deepEqual(readdirSync(dir).sort(), ['link.txt', 'replica.txt', 'test.flag']);
});

test('peer verification failure stops the exercise and still restores both private mailboxes', async (t) => {
  const path = temporary(t), alpha = mailbox(path, 'alpha'), bravo = mailbox(path, 'bravo');
  let seq = 0;
  const timer = setInterval(() => {
    for (const { dir, id } of [alpha, bravo]) {
      const flag = join(dir, 'loadout-l85.flag');
      if (!existsSync(flag)) continue;
      const [, token] = readFileSync(flag, 'utf8').split(' ');
      const base = `loadout-l85-${token}`;
      const restoring = existsSync(join(dir, `${base}.restore`));
      const row = id === 'alpha' ? (restoring ? 'clean 61 62 63' : native('plain', 0, 25, 15)) :
        (restoring ? 'closed' : 'error replica-visibility');
      writeFileSync(join(dir, `${base}.report`), receipt(token, id, ++seq, row));
    }
  }, 10);
  t.after(() => clearInterval(timer));
  await assert.rejects(exerciseL85Live({ alpha, bravo, disposable: true, timeoutMs: 1500,
    moveAlpha() { assert.fail('called move after a peer verification failure'); }, restoreAlpha() { assert.fail('never moved'); } }),
  /Bravo L85 probe reported replica-visibility/);
  for (const { dir } of [alpha, bravo]) assert.deepEqual(readdirSync(dir).sort(), ['link.txt', 'replica.txt', 'test.flag']);
});

const fixture = String.raw`
local files, at, callback = {}, 0, nil
local entities, items, slots = {}, {}, {}
local active, spawned, attached, detached, reloads, released = 1, 0, 0, 0, 0, 0
local rounds, reserve, busy, has_silencer = 30, 15, 0, false
local actor = {id=function() return 17 end,alive=function() return true end}
function actor:item_in_slot(slot) return slots[slot] end
function actor:active_item() return slots[active] end
function actor:active_slot() return active end
function actor:iterate_inventory(fn)
    for _,item in pairs(items) do if fn(self,item) then break end end
end
function actor:move_to_slot(item,slot,skip)
    assert(item==items[61] and not slots[slot] and skip==false)
    slots[slot],active=item,slot
end
function actor:activate_slot(slot) assert(slot==1);active=slot end
function actor:reload_weapon()
    assert(slots[active]==items[61] and has_silencer and rounds==25 and reserve==15)
    reloads,busy=reloads+1,7
end
local function obj(section,id)
    local item = {id=function() return id end,section=function() return section end,parent=function() return actor end}
    local entity = {id=id,parent_id=17,section_name=item.section,name=function() return section..id end}
    items[id],entities[id]=item,entity
    return item,entity
end
slots[1]=obj('wpn_knife',42)
slots[3]=obj('wpn_pm',43)
function alife_create_item(section,owner,args)
    assert(owner==actor)
    spawned=spawned+1
    local item,entity=obj(section,60+spawned)
    if section=='wpn_l85_alt' then
        item.is_weapon=function() return true end
        item.get_visual_name=function() return [[dynamics\weapons\wpn_l85\wpn_l85_sk3.ogf]] end
        item.get_state=function() return busy end
        item.weapon_is_scope=function() return false end
        item.weapon_is_grenadelauncher=function() return false end
        item.weapon_scope_status=function() return 0 end
        item.weapon_silencer_status=function() return 2 end
        item.weapon_is_silencer=function() return has_silencer end
        item.iterate_installed_upgrades=function(_,fn) fn('up_fiftha_l85') end
        item.get_ammo_in_magazine=function() return rounds end
        item.set_ammo_elapsed=function(_,n) assert(n==25);rounds=n end
        item.weapon_addon_attach=function(_, addon)
            assert(addon==items[62] and not has_silencer)
            attached,has_silencer,items[62],entities[62]=attached+1,true,nil,nil
        end
        item.weapon_addon_detach=function(_, addon, spawn)
            assert(addon=='wpn_sil_nato' and spawn==false and has_silencer)
            detached,has_silencer=detached+1,false
        end
    elseif section=='ammo_5.56x45_fmj' then
        assert(args.ammo==15)
        item.ammo_get_count=function() return reserve end
        return {entity}
    end
    return entity
end
function alife() return {object=function(_,id) return entities[id] end} end
function alife_release(entity)
    assert(entities[entity.id]==entity and active==1 and entity.id>=61 and entity.id<=63)
    if slots[2]==items[entity.id] then slots[2]=nil end
    items[entity.id],entities[entity.id],released=nil,nil,released+1
end
db={actor=actor}
ini_sys={r_string_ex=function(_,section,key)
    assert(section=='wpn_l85_alt')
    if key=='ammo_class' then return 'ammo_5.56x45_fmj,ammo_5.56x45_ap' end
    assert(key=='silencer_name');return 'wpn_sil_nato'
end}
function RegisterScriptCallback(name,fn) assert(name=='actor_on_update');callback=fn end
function IsMoveState(state) assert(state=='mcCrouch');return false end
function time_global() return at end
function getFS() return {update_path=function(_,_,name) return name end} end
level={name=function() return 'l01_escape' end,object_by_id=function(id) return items[id] end}
io.open=function(path,mode)
    if mode=='rb' then
        if not files[path] then return end
        return {read=function(_,n) return files[path]:sub(1,n) end,close=function() end}
    end
    return {write=function(_,...) files[path]=table.concat({...}) end,close=function() end}
end
local function set(file,data) files['zonem/'..file]=data end
local function command(verb) set('loadout-l85-'..run..'.'..verb,run..'\n') end
local function arm(role)
    set('loadout-l85.flag','ZM_LOADOUT_L85_1 '..run..' '..role..(role=='bravo' and ' alpha' or '')..'\n')
    set('replica.txt','client');set('link.txt','online')
end
local function tick(n) for i=1,n or 1 do at=at+40;callback() end end
local function row() return files['zonem/loadout-l85-'..run..'.report'] end
`;

async function runLua(code) {
  const lua = await Lua.create();
  try {
    lua.ctx.run = run;
    return await lua.doString(`${source}\n${fixture}\non_game_start()\n${code}`);
  } finally {
    lua.global.close();
  }
}

test('Alpha Lua checks native identity and uses stock attach, magazine reload and detach before scoped cleanup', async () => {
  const result = await runLua(String.raw`
    arm('alpha');tick(2);assert(spawned==0)
    set('test.flag','');tick(4)
    assert(spawned==3 and slots[2]==items[61] and row():find('native plain',1,true),tostring(row()))
    command('attach');tick(3)
    assert(attached==1 and not items[62] and row():find('native attached 61 62 63 0 2 25 15',1,true))
    command('reload');tick(2);assert(reloads==1 and busy==7)
    rounds,reserve,busy=30,10,0;tick()
    assert(row():find('native reloaded 61 62 63 0 2 30 10',1,true))
    command('detach');tick(2)
    assert(detached==1 and row():find('native bare 61 62 63 0 0 30 10',1,true))
    command('restore');tick(3)
    assert(released==2 and active==1 and slots[3]==items[43] and not slots[2])
    return row()
  `);
  assert.deepEqual(parseL85LiveReport(result, { run, role: 'alpha' }).ids, [61, 62, 63]);
});

test('Alpha refuses existing compatible ammunition and retains unrelated owned items', async () => {
  await runLua(String.raw`
    obj('ammo_5.56x45_ap',51);arm('alpha');set('test.flag','');tick()
    assert(spawned==0 and row():find('inventory-not-empty',1,true),tostring(row()))
    command('restore');tick(2)
    assert(released==0 and entities[51] and row():find('clean - - -',1,true))
  `);
});

test('Bravo observes actual body and addon bones with live grip and reload-motion evidence', async () => {
  const result = await runLua(String.raw`
    local visible, baked = false, true
    local function v(x,y,z) return {x=x,y=y,z=z} end
    local gun={get_visible=function() return visible end,get_parent_bone=function() return 20 end,
        get_model=function() return [[dynamics\weapons\wpn_l85\wpn_l85_sk3.ogf]] end,
        bone_id=function(_,name) return ({wpn_body=0,wpn_scope=4,wpn_launcher=3,wpn_silencer=5})[name] end,
        bone_visible=function(_,id) return id==0 and baked or id==5 end,
        force_update_xform=function() end,get_transform=function() return {c=v(0.1375,1,0),k=v(1,0,0)} end}
    local body={get_attachment=function() return gun end,get_visible=function() return true end,
        bone_id=function(_,name) return name=='bip01_r_finger1' and 20 or 21 end,
        bone_visible=function() return true end,bone_position=function(_,id) return v(id==20 and 0 or 0.04,1,0) end,
        force_update_xform=function() end,get_transform=function() return {c=v(0,0,0)} end}
    level.get_attachment=function(name)
        assert(name=='zonem_player_alpha')
        return {get_attachment=function() return body end,get_visible=function() return true end}
    end
    zonem_render={inspect_held=function() return {'alpha wpn_l85_alt 0 0 0 1 0 0 0.1 norm_torso_2_reload_0'} end,
        inspect_combat=function() return {'peer alpha wpn_l85_alt 1 reload norm_torso_2_reload_0 0 norm_torso_2_reload_0 3000 0.02300 7'} end}
    arm('bravo');set('test.flag','');tick();assert(not row())
    visible=true;tick()
    assert(row():find('drawn alpha 2 norm_torso_2_reload_0',1,true))
    local valid=row();baked=false;tick();assert(row():find('error replica-visibility',1,true))
    return valid
  `);
  const sample = parseL85LiveReport(result, { run, role: 'bravo', peer: 'alpha' });
  assert.equal(sample.peak, 0.023);
  assert.equal(sample.samples, 7);
  assert.equal(sample.grip, 0.1375);
});

test('L85 driver refuses network and conflicting loadout modes before opening any game', () => {
  for (const flag of ['--internet','--loadout-shotgun','--loadout','--reload']) {
    const run=spawnSync(process.execPath,['harness/playtest.mjs','--native','--worker','unused-worker',
      '--alpha','unused-alpha','--bravo','unused-bravo','--server','unused-server','--loadout-l85',flag],
      {cwd:new URL('..',import.meta.url),encoding:'utf8',windowsHide:true});
    assert.notEqual(run.status,0);
    assert.match(run.stderr,/Use --loadout-(?:shotgun|l85) alone|disposable private native Cordon/);
  }
});
