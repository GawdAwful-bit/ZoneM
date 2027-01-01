import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { decodeEmissionFollowerBasis, guardEmissionFollowerLink, inspectEmissionFollowerBasis } from '../harness/emission-follower-basis.mjs';

const source = {level:'l01_escape',epoch:'1'.repeat(29),lease:'a'.repeat(32)};
const follower = {level:'l02_garbage',epoch:'2'.repeat(29),lease:'b'.repeat(32)};
const clock = seconds => [2026,1,1,10,0,seconds,0];
const idle = {active:false,startedAt:null,schedule:{last:clock(0),delta:12345}};
const surge = {...idle,active:true,startedAt:clock(10)};
const view = {status:'ready',source,gameTime:clock(12),emission:surge,psiStorm:idle};
const hostClock = {...source,status:'ready',gameTime:clock(13),factor:10,normalFactor:6,emission:true,psiStorm:false};
const localClock = {...follower,status:'ready',gameTime:clock(15),factor:6,normalFactor:6,emission:false,psiStorm:false};

test('bounded clock samples require complete exact boot and lease evidence', () => {
  const header = `EMISSIONBASIS1 ${source.epoch} ${source.lease} ${source.level} 2 ready\n`;
  const row = 'CLOCK 2024 2 29 10 0 12 244 10.000000 6.000000 1 0\n';
  assert.deepEqual(decodeEmissionFollowerBasis(header+row+'END\n',source),{
    ...source,status:'ready',sequence:2,gameTime:[2024,2,29,10,0,12,244],factor:10,normalFactor:6,emission:true,psiStorm:false,
  });
  assert.equal(decodeEmissionFollowerBasis(header+row+'END',source),undefined);
  assert.equal(decodeEmissionFollowerBasis(header+row+'END\n',follower),undefined);
  assert.equal(decodeEmissionFollowerBasis(header+row.replace('2024 2 29','2025 2 29')+'END\n',source),undefined);
  assert.equal(decodeEmissionFollowerBasis(header+row.replace('10.000000','NaN')+'END\n',source),undefined);
});

test('early active admission requires the same date, the stock hazard rate and a ready idle follower', () => {
  assert.equal(inspectEmissionFollowerBasis(view,hostClock,localClock),'aligned');
  assert.equal(inspectEmissionFollowerBasis(view,{...hostClock,factor:6},localClock),'rate-mismatch');
  assert.equal(inspectEmissionFollowerBasis(view,hostClock,{...localClock,factor:5.4}),'rate-mismatch');
  assert.equal(inspectEmissionFollowerBasis(view,hostClock,{...localClock,gameTime:[2026,1,2,10,0,15,0]}),'calendar-skew');
  assert.equal(inspectEmissionFollowerBasis(view,hostClock,{...localClock,epoch:source.epoch}),'wrong-worker');
  assert.equal(inspectEmissionFollowerBasis(view,hostClock,{...localClock,psiStorm:true}),'phase-mismatch');
  assert.equal(inspectEmissionFollowerBasis(view,{...hostClock,emission:false},localClock),'phase-mismatch');
  assert.equal(inspectEmissionFollowerBasis(view,hostClock,{...localClock,gameTime:clock(31)}),'outside-start-window');
  assert.equal(inspectEmissionFollowerBasis(view,hostClock,undefined),'unavailable');
});

test('the trusted link forwards the exact authority sample once for active admission and preserves idle replay', () => {
  const sent = [], channel = {publish:value=>sent.push(value),report:()=>undefined};
  let now=1000, clockProbe=localClock;
  let witness = {receivedAt:now,sample:{...view,...source,sequence:1}};
  const options = {disposable:true,authority:()=>witness,readSource:()=>hostClock,readFollower:()=>clockProbe,now:()=>now};
  const live = guardEmissionFollowerLink(channel,options);
  assert.throws(()=>live.publish(view),/only forwards idle/);
  const guarded = guardEmissionFollowerLink(channel,{...options,allowActive:true});
  assert.throws(()=>guarded.publish({...view,gameTime:clock(14)}),/stale or unverified/);
  assert.equal(guarded.publish(view),1);
  assert.throws(()=>guarded.publish(view),/already forwarded/);
  now+=1600;
  assert.throws(()=>guarded.publish(view),/stale or unverified/);
  witness={receivedAt:now,sample:{...witness.sample,sequence:2}};
  clockProbe={...localClock,factor:8};
  assert.throws(()=>guarded.publish(view),/rate-mismatch/);
  const resting = {...view,emission:idle};
  witness={receivedAt:now,sample:{...resting,...source,sequence:3}};
  assert.equal(live.publish(resting),2);
  assert.equal(live.publish(resting),3);
  assert.equal(live.publish({status:'unavailable'}),4);
  assert.deepEqual(sent,[view,resting,resting,{status:'unavailable'}]);
});

test('the actual Lua sidecar retains the stock surge condlist and never vetoes the observer source', async t => {
  const lua = await Lua.create();
  t.after(()=>lua.global.close());
  lua.ctx.script = readFileSync(new URL('../harness/emission-follower-basis.script',import.meta.url),'utf8');
  lua.ctx.epoch = follower.epoch;
  lua.ctx.lease = follower.lease;
  const report = await lua.doString(String.raw`
    local callbacks, files = {}, {}
    function RegisterScriptCallback(name, fn) callbacks[name]=fn end
    function getFS() return {update_path=function(_,_,name) return name end} end
    local output
    io={open=function(path, mode)
        if mode=='wb' then return {write=function(_,...) output=table.concat({...}) end,close=function() end} end
        if files[path] then return {read=function(_,limit) return files[path]:sub(1,limit) end,close=function() end} end
    end}
    function time_global() return 100 end
    function alife() return {} end
    local arena=false
    function has_alife_info(key) assert(key=='bar_arena_fight'); return arena end
    function ini_file(name) assert(name=='alife.ltx'); return {r_float_ex=function() return 6 end} end
    db={actor={afterFirstUpdate=true,alive=function() return true end}}
    local factor, condition=6,'false'
    level={name=function() return 'l02_garbage' end,get_time_factor=function() return factor end}
    level_weathers={valid_levels={l02_garbage=true}}
    game={get_game_time=function() return {get=function() return 2026,1,1,10,0,15,0 end} end}
    local surge={started=false,_state_loaded=true,first_update=true,condlist={}}
    local psi={started=false,_state_loaded=true,first_update=true}
    surge_manager={SurgeManager=surge}
    psi_storm_manager={PsiStormManager=psi}
    xr_logic={pick_section_from_condlist=function(actor,_,list)
        assert(actor==db.actor and list==surge.condlist); return condition
    end}
    function file(name,value) files['zonem/'..name]=value end
    assert(loadstring(script))()
    on_game_start()
    local flags={allow=true}
    callbacks.on_before_surge(flags)
    assert(flags.allow)
    file('worker-epoch.txt',epoch..'\n')
    file('worker-level.txt','l02_garbage\n')
    file('emission-basis.flag','EMISSIONBASIS1 '..epoch..' '..lease..' l02_garbage follower\n')
    file('emission-follow.flag','existing managed follower')
    callbacks.on_before_surge(flags)
    assert(not flags.allow)
    flags.allow=true
    callbacks.on_before_psi_storm(flags)
    assert(flags.allow)
    condition='true'
    callbacks.on_before_surge(flags)
    assert(flags.allow)
    flags.allow=false
    callbacks.on_before_surge(flags)
    assert(not flags.allow)
    flags.allow=true
    factor=5.4
    callbacks.on_before_surge(flags)
    assert(not flags.allow)
    flags.allow=true
    factor=6
    arena=true
    callbacks.on_before_psi_storm(flags)
    assert(not flags.allow)
    arena=false
    flags.allow=true
    surge.time_forwarded=true
    callbacks.on_before_surge(flags)
    assert(not flags.allow)
    surge.time_forwarded=false
    callbacks.actor_on_update()
    return output
  `);
  const sample = decodeEmissionFollowerBasis(report,follower);
  assert.equal(sample?.status,'ready');
  assert.equal(sample.factor,6);
  assert.deepEqual(sample.gameTime,clock(15));
});
