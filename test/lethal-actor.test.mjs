import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { buildLethalActorOverlay, parseLethalActorReceipt, stageLethalActor } from '../harness/lethal-actor.mjs';

const source = readFileSync(new URL('../client/gamedata/scripts/zonem.script', import.meta.url), 'utf8');
const generation = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const nonce = 'ab'.repeat(16);
const staged = buildLethalActorOverlay(source, nonce);
const protocol = 'ZM_LETHAL_ACTOR_1';
const scope = { nonce, generation };
const receipt = (raw) => parseLethalActorReceipt(raw, scope);
const arm = `${protocol} ${nonce} ${generation}\n`;

function section(text, from, until) {
  const start = text.indexOf(from), end = text.indexOf(until, start);
  assert.ok(start >= 0 && end > start);
  return text.slice(start, end);
}

async function withActor(t) {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  lua.ctx.overlay = staged;
  lua.ctx.generation = generation;
  lua.ctx.arm_contents = arm;
  await lua.doString(String.raw`
    assert(loadstring(overlay))
    files, observed = {['test.flag']='', ['replica.txt']='client', ['link.txt']='online'}, {}
    now, submissions, settle = 100, 0, nil
    local actor={health=1,alive=function(self) return self.health>0 end,
      id=function() return 0 end,bone_id=function(_,name) assert(name=='bip01_spine1'); return 7 end,
      hit=function(_,event) submissions=submissions+1; settle=event end}
    db={actor=actor}
    level={name=function() return 'l01_escape' end}
    function time_global() return now end
    function supported_level(name) return name=='l01_escape' end
    function path(name) return name end
    function read_file(name) return files[name] end
    function RegisterScriptCallback(name,fn) observed[name]=fn end
    function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z} end} end
    hit=setmetatable({wound=2},{__call=function() return {bone=function(e,name) e.bone_name=name end} end})
    io.open=function(name,mode)
      assert(mode=='wb')
      return {write=function(_,...) files[name]=table.concat({...});return true end,close=function() return true end}
    end
    local scene_key,scene_serial,scene_actions,downed,refreshed=generation,0,{},false,100
  ` + section(staged, 'local function scene_action(', 'local loot_ui, loot_request, loot_queue, loot_body') +
    section(staged, 'local lethal_actor=', 'local nearest_body,aim_target,loot_probe') +
    section(staged, "RegisterScriptCallback('actor_on_before_hit',function(...) pcall(lethal_actor.before_hit,...) end)",
      "RegisterScriptCallback('on_key_release',function(key)") + String.raw`
    function fire() lethal_actor.fire(12) end
    function dispatch_hit(damage)
      assert(settle and settle.power==10 and settle.type==hit.wound and settle.impulse==0 and
        settle.bone_name=='bip01_spine1' and settle.draftsman==actor and settle.weapon_id==actor:id())
      now=120
      local flags={ret_value=true}
      observed.actor_on_before_hit(settle,7,flags)
      assert(flags.ret_value and settle.power==10)
      observed.actor_on_hit_callback(actor,damage,settle.direction,actor,7)
    end
    function dispatch_death(hp,who)
      actor.health=hp -- The test models the engine's health update, outside the overlay.
      local flags={ret_value=true}
      observed.actor_on_before_death(who or actor:id(),flags)
      return flags.ret_value
    end
    function read_proof() return files['lethal-actor-live.txt'] end
    function snapshot()
      return string.format('%d %d %.4f',submissions,scene_serial,actor.health)
    end
  `);
  return lua;
}

test('the copied command submits a single tagged hit and requires native hit, death and real down action evidence', async (t) => {
  const lua = await withActor(t);
  assert.doesNotMatch(staged, /bind_stalker_ext\.actor_on_before_death\(nil,db\.actor:id\(\)\)/);
  assert.throws(() => buildLethalActorOverlay(source.replace("command == 'downplayer'", "command == 'other'"), nonce), /anchor changed/);
  assert.equal(await lua.doString("fire();files['lethal-actor-live.flag']='wrong';fire();return snapshot()"), '0 0 1.0000');
  assert.equal(await lua.doString("files['lethal-actor-live.flag']=arm_contents;files['test.flag']=nil;fire();return snapshot()"), '0 0 1.0000');
  const queued = await lua.doString("files['test.flag']='';fire();fire();return read_proof()");
  assert.equal(receipt(queued).state, 'queued');
  assert.equal(receipt(queued).verified, false);
  const hit = receipt(await lua.doString('dispatch_hit(8);return read_proof()'));
  assert.deepEqual(hit.hit, { at: 120, power: 8 });
  assert.equal(hit.verified, false);
  const final = receipt(await lua.doString('assert(dispatch_death(0)==false);return read_proof()'));
  assert.equal(final.verified, true);
  assert.deepEqual(final.beforeDeath, { at: 120, hp: 0 });
  assert.deepEqual(final.down, { at: 120, hp: 0.05, seq: 1 });
  assert.equal(await lua.doString('fire();return snapshot()'), '1 1 0.0500');
});

test('immunity and nonlethal hits never pass the knockout proof or trigger a retry', async (t) => {
  for (const [setup, state, snapshot] of [
    ["bind_stalker_ext={invulnerable_time=500};fire()", 'spawn-grace', '0 0 1.0000'],
    ["db.actor.can_be_harmed=function() return false end;fire()", 'protected', '0 0 1.0000'],
    ['fire();now=1601;observed.actor_on_update()', 'no-native-hit', '1 0 1.0000'],
    ['fire();dispatch_hit(0.1);db.actor.health=0.9;now=1601;observed.actor_on_update()', 'no-knockout', '1 0 0.9000'],
  ]) {
    const lua = await withActor(t);
    const record = receipt(await lua.doString("files['lethal-actor-live.flag']=arm_contents;" + setup + ';return read_proof()'));
    assert.equal(record.state, state);
    assert.equal(record.verified, false);
    assert.equal(await lua.doString('fire();return snapshot()'), snapshot);
  }
});

test('a synthetic death callback or an unrelated hit cannot supply native knockout proof', async (t) => {
  for (const scenario of [
    'fire();assert(dispatch_death(1)==false)',
    'fire();dispatch_hit(10);assert(dispatch_death(1)==false)',
    'fire();dispatch_hit(10);now=121;assert(dispatch_death(0)==false)',
    `fire(); settle.weapon_id=65535;
    observed.actor_on_before_hit(settle,7);observed.actor_on_hit_callback(db.actor,10,nil,db.actor,7);
    assert(dispatch_death(0)==false)`,
  ]) {
    const lua = await withActor(t);
    const result = receipt(await lua.doString("files['lethal-actor-live.flag']=arm_contents;" + scenario + ';return read_proof()'));
    assert.equal(result.verified, false);
    assert.equal(result.down, undefined);
  }
});

test('a native before-death callback alone cannot pass when the stock handler queues no down action', async (t) => {
  const lua = await withActor(t);
  const result = receipt(await lua.doString(String.raw`
    files['lethal-actor-live.flag']=arm_contents
    fire(); dispatch_hit(10)
    zonem_admin={god=function() return true end,protected_health=function() return 0.8 end}
    assert(dispatch_death(0)==false)
    return read_proof()
  `));
  assert.equal(result.state, 'callback-blocked');
  assert.equal(result.verified, false);
  assert.deepEqual(result.beforeDeath, { at: 120, hp: 0 });
  assert.equal(result.down, undefined);
});

test('the receipt reader rejects mismatched sessions and fabricated or incomplete callback rows', () => {
  const header = `${protocol} ${nonce} ${generation}\nknockout 12 0 100 1\n`;
  const native = 'before-hit 120\nhit 120 8\nbefore-death 120 0\ndown 120 0.05 1\nEND\n';
  assert.equal(receipt(header + native).verified, true);
  assert.equal(receipt(header + native.slice(0, -1)), undefined);
  for (const invalid of [native.replace('hit 120 8\n', ''), native.replace('before-death 120 0', 'before-death 120 1'),
    native.replace('down 120 0.05 1', 'down 121 0.05 1'), native.replace('hit 120 8', 'hit 120 NaN')]) {
    assert.throws(() => receipt(header + invalid), /lethal actor/);
  }
  assert.throws(() => parseLethalActorReceipt(header + native, { nonce: '00'.repeat(16), generation }), /scope/);
});

test('staging patches the installed and payload copies without carrying private state', (t) => {
  const tmp = mkdtempSync(join(realpathSync(tmpdir()), 'lethal-actor-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const base = join(tmp, 'source'), report = join(tmp, 'report');
  const gameScript = 'Game/gamedata/scripts/zonem.script';
  const payloadScript = 'payload/client/gamedata/scripts/zonem.script';
  const write = (root, name, content = 'fixture') => {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  mkdirSync(report);
  for (const file of [gameScript, payloadScript]) write(base, file, source);
  for (const file of ['node.exe', 'controller.mjs', 'Game/bin/AnomalyDX11.exe', 'Game/db/test.db',
    'Game/appdata/private', 'Servers/invite.json', 'Profile/key']) write(base, file);
  write(base, 'Game/fsgame.ltx', '$app_data_root$ = true | false | $fs_root$ | appdata\\\n');
  const options = { disposable: true, source: base, report };
  assert.throws(() => stageLethalActor({ ...options, disposable: false }), /disposable/);
  assert.throws(() => stageLethalActor({ ...options, report: base }), /separate/);
  const live = stageLethalActor(options);
  for (const file of [gameScript, payloadScript]) assert.equal(readFileSync(join(base, file), 'utf8'), source);
  const installed = readFileSync(join(live.out, gameScript), 'utf8');
  assert.equal(installed, readFileSync(join(live.out, payloadScript), 'utf8'));
  assert.match(installed, /elseif command == 'downplayer' then lethal_actor\.fire\(ack\)/);
  for (const path of ['Servers', 'Profile', 'Game/appdata']) assert.equal(existsSync(join(live.out, path)), false);
  assert.throws(() => stageLethalActor(options), { code: 'EEXIST' });
  const dir = join(live.out, 'Game/appdata/zonem');
  for (const [file, text] of [['scene.txt', `${generation} 0 0 0 0\nEND\n`], ['test.flag', ''],
    ['replica.txt', 'client'], ['link.txt', 'offline']]) write(dir, file, text);
  assert.throws(() => live.arm(), /online/);
  write(dir, 'link.txt', 'online');
  const armed = live.arm();
  assert.equal(armed.generation, generation);
  const flag = readFileSync(join(dir, 'lethal-actor-live.flag'), 'utf8');
  assert.match(flag, new RegExp(`^${protocol} [a-f0-9]{32} ${generation}\\n$`));
  assert.equal(armed.read(), undefined);
  write(dir, 'lethal-actor-live.txt', flag + 'queued 12 0 100 1\nEND\n');
  assert.equal(armed.read().state, 'queued');
  assert.throws(() => live.arm(), /single use/);
  armed.close();
  assert.equal(existsSync(join(dir, 'lethal-actor-live.flag')), false);
  assert.equal(armed.read().state, 'queued');
});
