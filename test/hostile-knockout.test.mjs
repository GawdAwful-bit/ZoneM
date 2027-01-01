import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { writeScene } from '../client/bridge.mjs';
import { createScene } from '../src/scene.mjs';
import { armHostileKnockout, buildHostileKnockoutOverlay, createHostileKnockoutWitness,
  parseHostileKnockoutReceipt } from '../harness/hostile-knockout.mjs';

const generation = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const nonce = 'ab'.repeat(16), key = 'cd'.repeat(16), token = 'ef'.repeat(16);
const header = `ZM_HOSTILE_KNOCKOUT_1 ${nonce} ${generation}\n`;
const source = { id:'e91_100', section:'sim_default_bandit_1', hp:1 };
const pose = { id:'alpha', level:'l01_escape', x:1,y:2,z:3 };
const partner = { ...pose,id:'bravo',x:2 };
const strike = { seq:55, source:91, power:2, type:1, direction:[0,0,1] };
const proven = () => parseHostileKnockoutReceipt(header + '55 91 1 2 0 0 1 120 1 0 0.05 1\nEND\n', { nonce,generation });
const targets = `47\n${key} 1.0000 2.0000 3.0000\n${token} 2.0000 2.0000 3.0000\nstrike-origin 1\nEND\n`;
const attacks = `55 ${key} 91 2.0000000 1 0.0000000 0.0000000 1.0000000 47\nEND\n`;
const inventory = (hp,kits = {}) => ({ hp,weapon:'wpn_pm',loaded:8,reserve:16,kits });

function witness() {
  return createHostileKnockoutWitness({ disposable:true,generation,recipient:'alpha',rescuer:'bravo',source,pose,rescuerPose:partner });
}

test('the copied client observes the stock strike call and only a uniquely matched native event can prove a knockout', async t => {
  const stock = readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');
  const { script } = buildHostileKnockoutOverlay(stock,nonce);
  const wire = writeScene({ type:'scene', rows:[], peers:[], drops:[],strikes:[strike] },generation,new Map(),new Map());
  const slice = (a,b) => {
    const start = script.indexOf(a), end = script.indexOf(b,start);
    assert.ok(start >= 0 && end > start);
    return script.slice(start,end);
  };
  const fixture = String.raw`
    assert(loadstring(overlay))
    local now,callbacks,files,queued=100,{}, {}, {}
    local scene_key,scene_serial,scene_actions,downed,refreshed=generation,0,{},false,100
    local actor={health=1,id=function() return 0 end,alive=function(self) return self.health>0 end,
      bone_id=function() return 4 end,hit=function(_,event) queued[#queued+1]=event end}
    db={actor=actor}
    level={name=function() return 'l01_escape' end}
    function time_global() return now end
    function supported_level() return true end
    function path(name) return name end
    function read_file(name) return files[name] end
    function RegisterScriptCallback(name,callback) callbacks[name]=callback end
    function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z} end} end
    local number=tonumber
    hit=setmetatable({fire_wound=1,wound=2,strike=3},{__call=function() return {bone=function() end} end})
    io.open=function(name,mode)
      assert(mode=='wb')
      return {write=function(_,...) files[name]=table.concat({...});return true end,close=function() return true end}
    end
  ` + slice('local function scene_action(', 'local loot_ui, loot_request, loot_queue, loot_body') +
    slice('local hostile_knockout=', 'local nearest_body,aim_target,loot_probe') +
    slice('local strike_ack', '-- Restore the server') +
    slice("RegisterScriptCallback('actor_on_before_hit',function(...) pcall(hostile_knockout.before_hit,...) end)",
      "RegisterScriptCallback('on_key_release',function(key)") + String.raw`
    local row={}
    for value in strikeLine:gmatch('%S+') do row[#row+1]=value end
    function scenario(ambiguous)
      files={['test.flag']='',['replica.txt']='client',['link.txt']='online',['hostile-knockout.flag']=arm}
      strike_ack=0
      hostile_hit(row)
      if ambiguous then row[2]='56';hostile_hit(row) end
      local event=assert(queued[1]); assert(event.power==2 and event.weapon_id==65535 and event.draftsman==actor)
      now=120
      callbacks.actor_on_before_hit(event,4,{ret_value=true})
      callbacks.actor_on_hit_callback(actor,1.5,event.direction,actor,4)
      actor.health=0 -- Native condition update, modeled outside the overlay.
      local flags={ret_value=true}
      callbacks.actor_on_before_death(0,flags)
      assert(flags.ret_value==false and scene_actions[1].action=='down')
      return files['hostile-knockout.txt']
    end
  `;
  for (const ambiguous of [true,false]) {
    const lua = await Lua.create();
    t.after(() => lua.global.close());
    lua.ctx.overlay = script;
    lua.ctx.arm = header;
    lua.ctx.generation = generation;
    lua.ctx.strikeLine = wire.split('\n').find(line => line.startsWith('h '));
    await lua.doString(fixture);
    const raw = await lua.doString(`return scenario(${ambiguous})`);
    assert.deepEqual(parseHostileKnockoutReceipt(raw,{nonce,generation}), ambiguous ? undefined : proven());
  }
});

test('origin publication, exact routed hit and server-accepted stock aid form one recipient proof', () => {
  const check = witness();
  check.observeWorker(targets, attacks);
  const simulation = { view: () => [source], collect: () => [], defend: (p,_,down) => p.id === 'alpha' && !down ? [strike] : [] };
  const med = { available: () => true,
    assist: (player,target,section,offerToken) => player==='bravo' && target==='alpha' && section==='medkit' && /^[a-f0-9-]{36}$/.test(offerToken) };
  const scene = createScene(undefined,simulation,undefined,undefined,med);
  let now = 0;
  function update(p,seq,hp,actions=[],kits={},strikeAck) {
    const frame = { seq,inventory:inventory(hp,kits),actions,strikeAck };
    check.observe(p.id,{ type:'native',...frame });
    const reply = scene.update(p,frame,now+=100);
    check.observe(p.id,reply);
    return reply;
  }
  update(pose,1,1);
  update(pose,2,0.05,[{seq:1,type:'down',id:'actor',count:0}],{},55);
  update(partner,1,1,[],{ medkit:1 });
  assert.equal(check.verifyKnockout({ ...proven() }),undefined);
  assert.equal(check.verifyKnockout(proven()).strike.origin,47);
  assert.equal(check.verifyAid(),undefined);
  const offered = update(partner,2,1,[{seq:1,type:'aid',id:'alpha',section:'medkit',count:1}],{ medkit:1 }).aid;
  assert.ok(offered);
  update(partner,3,1,[{seq:2,type:'treat',id:'alpha',token:offered.token,count:0}],{ medkit:0 });
  update(pose,3,0.05,[],{},55);
  update(pose,4,1,[],{},55);
  update(partner,4,1,[],{ medkit:0 });
  assert.deepEqual(check.verifyAid(),{ recipient:'alpha',rescuer:'bravo',section:'medkit',before:1,after:0,
    treatSequence:2,revives:1,nativeHp:1,peerHp:1 });
  assert.doesNotMatch(JSON.stringify(check.verifyKnockout(proven())),new RegExp(key));
});

test('missing origins, other proxy handles, mismatched hits and a reconnect withhold the proof', () => {
  for (const [publication,workerFrame,clientStrike] of [
    [undefined,attacks,strike],
    [targets.replace(`${token} 2.0000 2.0000 3.0000\n`,''),attacks,strike],
    [targets,attacks.replace(key,token),strike],
    [targets,attacks,{...strike,power:2.1}],
    [targets,attacks.replace(' 47\n','\n'),strike],
  ]) {
    const check = witness();
    check.observeWorker(publication,workerFrame);
    check.observe('alpha',{type:'scene',rows:[source],strikes:[clientStrike]});
    check.observe('alpha',{type:'native',strikeAck:55,inventory:inventory(0.05),actions:[{seq:1,type:'down',id:'actor'}]});
    check.observe('alpha',{type:'scene',down:true,ack:1,revives:0});
    check.observe('bravo',{type:'scene',down:false,peers:[{id:'alpha',hp:0}]});
    assert.equal(check.verifyKnockout(proven()),undefined);
    check.observe('bravo',{type:'welcome'});
    assert.throws(() => check.verifyAid(), /session changed/);
  }
});

test('the live witness binds exact rounded accepted positions and rejects motion or player fire', () => {
  const adjusted=targets.replace('1.0000 2.0000','1.0000 2.0123');
  const check=witness();
  check.observeWorker(adjusted,attacks);
  assert.deepEqual(check.diagnostics(),{publications:1,bound:0,selectedWorker:0,routed:0});
  check.acceptPose({...pose,y:2.01234});
  check.observeWorker(adjusted,attacks);
  assert.equal(check.diagnostics().bound,0);
  check.observeWorker(adjusted.replace('47\n','48\n'),attacks.replace(' 47\n',' 48\n'));
  assert.deepEqual(check.diagnostics(),{publications:2,bound:1,selectedWorker:1,routed:0});
  check.acceptPose({...pose,x:1.5});
  assert.throws(()=>check.verifyKnockout(proven()),/escaped the stationary trial/);
  const fired=witness();
  fired.observe('bravo',{type:'native',actions:[{type:'shot'}]});
  assert.throws(()=>fired.verifyKnockout(proven()),/player fire/);
});

test('healthy after-state without the exact stock treatment token and one-kit debit proves no aid', () => {
  const offerToken = '11111111-2222-3333-4444-555555555555';
  for (const [used,debitCount] of [[offerToken,1],['ffffffff-4444-3333-2222-111111111111',0]]) {
    const check = witness();
    check.observeWorker(targets,attacks);
    check.observe('alpha',{ type:'scene',rows:[source],strikes:[strike] });
    check.observe('alpha',{ type:'native',strikeAck:55,inventory:inventory(0.05),actions:[{seq:1,type:'down',id:'actor'}] });
    check.observe('alpha',{ type:'scene',down:true,ack:1,revives:0 });
    check.observe('bravo',{ type:'scene',down:false,peers:[{id:'alpha',hp:0}] });
    assert.equal(check.verifyKnockout(proven()).recipient,'alpha');
    check.observe('bravo',{ type:'native',inventory:inventory(1,{medkit:1}),
      actions:[{type:'aid',seq:1,id:'alpha',section:'medkit',count:1}] });
    check.observe('bravo',{ type:'scene',ack:1,aid:{target:'alpha',seq:1,section:'medkit',count:1,token:offerToken} });
    check.observe('bravo',{ type:'native',inventory:inventory(1,{medkit:debitCount}),
      actions:[{type:'treat',seq:2,id:'alpha',token:used}] });
    check.observe('bravo',{ type:'scene',ack:2,peers:[{id:'alpha',hp:1}] });
    check.observe('alpha',{ type:'scene',down:false,revives:1,healed:1 });
    check.observe('alpha',{ type:'native',inventory:inventory(1),actions:[] });
    assert.equal(check.verifyAid(),undefined);
  }
});

test('arming uses only the online, separately scoped disposable mailbox', t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()),'hostile-knockout-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const dir = join(root,'recipient');
  mkdirSync(dir);
  const options = { disposable:true,report:root,mailbox:dir,nonce };
  for (const [name,text] of [['scene.txt',`${generation} 0 0 0 0\nEND\n`],['link.txt','online'],['test.flag',''],['replica.txt','client']])
    writeFileSync(join(dir,name),text);
  assert.throws(() => armHostileKnockout({...options,disposable:false}), /explicit disposable/);
  assert.throws(() => armHostileKnockout({...options,report:dir}), /inside the private report/);
  const armed = armHostileKnockout(options);
  assert.equal(armed.generation,generation);
  assert.equal(armed.read(),undefined);
  writeFileSync(join(dir,'hostile-knockout.txt'),header+'55 91 1 2 0 0 1 120 1 0 0.05 1\nEND\n');
  assert.deepEqual(armed.read(),proven());
  armed.close();
  assert.equal(existsSync(join(dir,'hostile-knockout.flag')),false);
});
