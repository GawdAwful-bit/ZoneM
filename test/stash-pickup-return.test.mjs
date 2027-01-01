import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { stageReturn, openStashReturnChannel, parseStashReturnReply, planStashPickupReturn, verifyStashPickupReturnInput } from '../harness/stash-pickup-return.mjs';

const boot='1'.repeat(29), cold='2'.repeat(29), lease='a'.repeat(32), challenge='b'.repeat(32);
const worldId='c'.repeat(32), stash='11111111-1111-4111-8111-111111111111', operation='22222222-2222-4222-8222-222222222222';
const expected={boot,lease,challenge,operation,nativeId:127};
const level='l01_escape', stem=digit=>`zonem_${level}_${digit.repeat(32)}`;
const position={level,x:2,y:1,z:3,levelVertex:11,gameVertex:12};

test('pickup return refuses missing opt-in and requires the exact confirmed online preflight identity',()=>{
  assert.throws(()=>planStashPickupReturn({}),/--live/);
  const container={worldId,level,containerId:stash,revision:0};
  const box={containerId:stash,nativeId:127,position,itemCount:0};
  const placement={ok:true,creates:1,releases:1,workerSaves:[stem('1'),stem('2')],creation:{stage:'create',...box},
    reopened:{stage:'inspect',...box},result:{ok:true,type:'stash-result',request:'fixture',container,position}};
  const preflight={ok:true,sourceReadbackVerified:true,
    debit:{unitSpent:1,backpackId:operation,placementStem:stem('2')},placement:{container,nativeId:127},
    alife:{status:'ready',nativeId:127,position,items:[]},
    online:{status:'empty',nativeId:127,position,name:'inv_backpack127',worldId,containerId:stash,
      liveBox:{nativeId:127,section:'inv_backpack',empty:true}},actorAfter:{onlineAtArrival:true}};
  assert.equal(verifyStashPickupReturnInput(preflight,placement).backpackId,operation);
  for (const invalid of [{...preflight,sourceReadbackVerified:false},{...preflight,actorAfter:{onlineAtArrival:false}},
    {...preflight,online:{...preflight.online,name:undefined}},{...preflight,online:{...preflight.online,nativeId:126}},
    {...preflight,debit:{...preflight.debit,unitSpent:2}}])
    assert.throws(()=>verifyStashPickupReturnInput(invalid,placement),/completed empty-box preflight/);
});

test('native reply must echo boot, lease, challenge, operation and prove exactly one returned backpack',()=>{
  const header=`STASHRETURN1 ${boot} ${lease} ${challenge} ${operation} verified\n`;
  const row=`RETURNED 0 127 128 itm_backpack128 itm_backpack 1 2 ${boot}\n`;
  assert.deepEqual(parseStashReturnReply(header+row+'END\n',expected),{
    status:'verified',actor:0,box:127,id:128,name:'itm_backpack128',section:'itm_backpack',before:1,after:2,origin:boot,
  });
  assert.equal(parseStashReturnReply(header+row+'END',expected),undefined);
  assert.equal(parseStashReturnReply(header+row+'END\n',{...expected,boot:cold}),undefined);
  assert.throws(()=>parseStashReturnReply(header+row.replace(' 1 2 ',' 1 3 ')+'END\n',expected),/inventory proof/);
  assert.throws(()=>parseStashReturnReply(header+row.replace('127 128','127 127')+'END\n',expected),/inventory proof/);
});

async function fixture(t) {
  const lua=await Lua.create();
  t.after(()=>lua.global.close());
  lua.ctx.script=readFileSync(new URL('../harness/stash-pickup-return.script',import.meta.url),'utf8');
  Object.assign(lua.ctx,{boot,cold,lease,challenge,worldId,stash,operation});
  await lua.doString(String.raw`
    local callbacks,files={},{}
    local tick,calls,removed=0,0,false
    local cancelled, content=false,false
    local prefix='zonem/stash-pickup-return-'
    function getFS() return {update_path=function(_,_,p) return p end} end
    function RegisterScriptCallback(name,fn) callbacks[name]=fn end
    function time_global() return tick end
    io={open=function(path,mode)
        if mode=='rb' and files[path] then return {read=function(_,n) return files[path]:sub(1,n) end,close=function() end} end
        if mode=='wb' then
            assert(path==prefix..'output.txt')
            return {write=function(_,...) files[path]=table.concat({...});return true end,close=function() return true end}
        end
    end}
    USE_MARSHAL=true
    local point={x=2,y=1,z=3}
    local actor={id=function() return 0 end,afterFirstUpdate=true,alive=function() return true end,position=function() return point end}
    db={actor=actor}
    local box={id=function() return 127 end,section=function() return 'inv_backpack' end,
        name=function() return 'inv_backpack127' end,parent=function() end,position=function() return point end,
        is_inv_box_empty=function() return not content end,iterate_inventory_box=function(_,call) if content then call(nil,{}) end end}
    local entities, own={},{}
    local boxSE={id=127,parent_id=65535,section_name=box.section,name=box.name,position=point,clsid=function() return 3 end}
    entities[127]=boxSE
    local function bag(id)
        local function name() return 'itm_backpack'..id end
        local function section() return 'itm_backpack' end
        entities[id]={id=id,parent_id=0,section_name=section,name=name}
        own[id]={id=function() return id end,name=name,section=section,parent=function() return actor end}
    end
    bag(61)
    actor.iterate_inventory=function(_,fn) for _,item in pairs(own) do if fn(nil,item) then return end end end
    local sim={object=function(_,id) return entities[id] end,iterate_objects=function(_,fn)
        for _,se in pairs(entities) do if fn(se) then return end end
    end}
    function alife() return sim end
    function IsInvbox(obj,id) return obj==box or id==3 end
    level={name=function() return 'l01_escape' end,object_by_id=function(id)
        if id==127 and not removed then return box end
        return own[id]
    end}
    local state={se_object={[127]={name=box.name(),zonem_worker_stash_v1=worldId..':'..stash}},
        zonem_worker_stash_world_v1={id=worldId,records={[stash]={state='ready',map='l01_escape',nativeId=127,name=box.name(),position=point}}}}
    alife_storage_manager={get_state=function() return state end}
    -- The mock represents the stock callback boundary. The pilot may not call
    -- either raw mutation API in its own right.
    function alife_create_item() error('driver must not create a bag') end
    function alife_release() error('driver must not release a box') end
    item_backpack={actor_on_item_take_from_box=function(item,dummy)
        assert(item==box and dummy==nil and state.player_created_stashes[127]=='itm_backpack')
        calls=calls+1
    end}
    function advance_stock()
        if cancelled then return end
        assert(calls==1)
        removed=true
        entities[127]=nil
        state.player_created_stashes[127]=nil
        bag(128)
    end
    function controls(cancel,nonempty) cancelled,content=cancel,nonempty end
    function count_calls() return calls end
    function phase() local r=state.zonem_stash_pickup_return_v1;return r and r.phase end
    local function load()
        local ns=setmetatable({},{__index=_G})
        assert(setfenv(assert(loadstring(script)),ns))()
        ns.on_game_start()
    end
    load()
    function cold_boot() load() end
    function cycle(epoch,command,nonce)
        files['zonem/worker-epoch.txt']=epoch..'\n'
        files['zonem/worker-level.txt']='l01_escape\n'
        files[prefix..'flag']=table.concat({'STASHRETURN1',epoch,lease,worldId,stash,127,'inv_backpack127','itm_backpack',operation},' ')..'\n'
        files[prefix..'request.txt']=table.concat({'STASHRETURN1',epoch,lease,nonce,command,operation},' ')..'\nEND\n'
        tick=tick+100
        callbacks.actor_on_update()
        return files[prefix..'output.txt']
    end
  `);
  return lua;
}

test('the Lua control waits for later stock removal and audits the same returned item across reload and replay',async t=>{
  const lua=await fixture(t);
  await lua.doString(`
    assert(not cycle(boot,'execute',challenge))
    assert(count_calls()==1 and phase()=='dispatching')
    assert(not cycle(boot,'execute',challenge))
    assert(count_calls()==1)
    advance_stock()
  `);
  const raw=await lua.doString(`return cycle(boot,'execute',challenge)`);
  const observed=parseStashReturnReply(raw,expected);
  assert.equal(observed.id,128);
  assert.equal(observed.before,1);
  await lua.doString('cold_boot()');
  const audit=parseStashReturnReply(await lua.doString(`return cycle(cold,'audit',challenge)`),{...expected,boot:cold});
  assert.deepEqual(audit,observed);
  const replayChallenge='e'.repeat(32);
  lua.ctx.replayChallenge=replayChallenge;
  const replay=parseStashReturnReply(await lua.doString(`return cycle(cold,'execute',replayChallenge)`),
    {...expected,boot:cold,challenge:replayChallenge});
  assert.deepEqual(replay,{...observed,status:'replayed'});
  assert.equal(await lua.doString('return count_calls()'),1);
});

test('nonempty box never dispatches and a cancelled stock return remains fenced after restart',async t=>{
  const lua=await fixture(t);
  await lua.doString('controls(false,true)');
  assert.deepEqual(parseStashReturnReply(await lua.doString(`return cycle(boot,'execute',challenge)`),expected),{status:'unverified'});
  assert.equal(await lua.doString('return count_calls()'),0);
  lua.ctx.fresh='f'.repeat(32);
  await lua.doString(`controls(true,false); cycle(boot,'execute',fresh); advance_stock()`);
  assert.equal(await lua.doString('return phase()'),'dispatching');
  await lua.doString('cold_boot()');
  assert.deepEqual(parseStashReturnReply(await lua.doString(`return cycle(cold,'audit',challenge)`),{...expected,boot:cold}),{status:'unverified'});
  await lua.doString(`cycle(cold,'execute',fresh)`);
  assert.equal(await lua.doString('return count_calls()'),1);
});

test('unstages the full stock return script without removing a replacement',t=>{
  mkdirSync(resolve('.local'),{recursive:true});
  const root=realpathSync(mkdtempSync(join(resolve('.local'),'return-stage-test-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const folder=join(root,'gamedata','scripts');
  mkdirSync(folder,{recursive:true});
  const file=join(folder,'zonem_stash_pickup_return.script');
  const cleanup=stageReturn(root);
  assert.equal(readFileSync(file,'utf8'),readFileSync(new URL('../harness/stash-pickup-return.script',import.meta.url),'utf8'));
  cleanup();
  assert.equal(existsSync(file),false);
  const cleanupAgain=stageReturn(root);
  writeFileSync(file,'replacement');
  cleanupAgain();
  assert.equal(readFileSync(file,'utf8'),'replacement');
});

test('the real Node mailbox dispatches one private native operation and rejects a second execute in that boot',async t=>{
  const lua=await fixture(t);
  const target=realpathSync(mkdtempSync(join(resolve('.local'),'return-channel-test-'))), dir=join(target,'appdata','zonem');
  let channel;
  t.after(()=>{try {channel?.close();} finally {rmSync(target,{recursive:true,force:true,maxRetries:3});}});
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'worker-epoch.txt'),boot+'\n');
  writeFileSync(join(dir,'worker-level.txt'),level+'\n');
  channel=openStashReturnChannel({dir,child:{exitCode:null,signalCode:null}},{disposable:true,target,
    proof:{container:{worldId,containerId:stash,level},nativeId:127,name:'inv_backpack127'},operation});
  const pending=channel.send('execute');
  await assert.rejects(channel.send('execute'),/unavailable/);
  const request=join(dir,'stash-pickup-return-request.txt'), response=join(dir,'stash-pickup-return-output.txt');
  const [,issuedBoot,issuedLease,issuedNonce,action]=readFileSync(request,'utf8').split(' ');
  assert.equal(action,'execute');
  assert.equal(issuedBoot,boot);
  Object.assign(lua.ctx,{lease:issuedLease,issuedNonce});
  const raw=await lua.doString(`cycle(boot,'execute',issuedNonce); advance_stock(); return cycle(boot,'execute',issuedNonce)`);
  writeFileSync(response,raw);
  assert.equal((await pending).id,128);
  await assert.rejects(channel.send('execute'),/unavailable/);
  channel.close();
  assert(!existsSync(request));
  assert(!existsSync(join(dir,'stash-pickup-return-flag')));
});
