import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { createStashPickupRead, openStashPickupWorker, parseStashPickupWorkerReply, stageStashPickupWorker } from '../harness/stash-pickup-worker.mjs';

const version = 'STASHPICKUP1';
const boot = '1'.repeat(29), lease = 'a'.repeat(32), nonce = 'b'.repeat(32), worldId = 'c'.repeat(32);
const level = 'l01_escape', containerId = '11111111-1111-4111-8111-111111111111';
const position = {level,x:2,y:1,z:3};
const refs = {worldId,level,containerId,nativeId:127,position};
const expected = {boot,lease,nonce,...refs};
const prefix = 'stash-pickup-worker-';
const source = new URL('../harness/stash-pickup-worker.script',import.meta.url);

function frame(status,rows='') {
  return [version,boot,lease,nonce,worldId,level,containerId,status].join(' ')+'\n'+rows+'END\n';
}

const body = 'ALIFE 127 stash127 inv_backpack 2 1 3 9 10 0\nONLINE 127 stash127 inv_backpack 2 1 3 1 0\n';

test('reply must echo boot, lease, nonce and scope and identify the same stock box in both views', () => {
  const ready = parseStashPickupWorkerReply(frame('empty',body),expected);
  assert.deepEqual(ready.liveBox,{nativeId:127,section:'inv_backpack',empty:true});
  assert.deepEqual(ready.position,{...position,levelVertex:9,gameVertex:10});
  assert.deepEqual(ready.livePosition,position);
  assert.equal(parseStashPickupWorkerReply(frame('empty',body).trimEnd(),expected),undefined);
  assert.equal(parseStashPickupWorkerReply(frame('empty',body),{...expected,lease:'d'.repeat(32)}),undefined);
  assert.equal(parseStashPickupWorkerReply(frame('empty',body),{...expected,boot:'2'.repeat(29)}),undefined);
  assert.equal(parseStashPickupWorkerReply(frame('empty',body),{...expected,nonce:'d'.repeat(32)}),undefined);
  assert.throws(()=>parseStashPickupWorkerReply(frame('empty',body),{...expected,worldId:'d'.repeat(32)}),{code:'INVALID_STASH_PICKUP_REPORT'});
  assert.deepEqual(parseStashPickupWorkerReply(frame('offline'),expected),{status:'offline'});
  for (const altered of [body.split('\n')[0]+'\n',body.replace('ONLINE 127','ONLINE 128'),
    body.replace('ONLINE 127 stash127','ONLINE 127 different_name'),body.replace('ONLINE 127 stash127 inv_backpack','ONLINE 127 stash127 inv_box'),
    body.replace('2 1 3 1 0','2.4 1 3 1 0'),body.replace('2 1 3 1 0','2 1 3 1 1'),body.replace('9 10 0','9 10 1')])
    assert.throws(()=>parseStashPickupWorkerReply(frame('empty',altered),expected),{code:'INVALID_STASH_PICKUP_REPORT'});
});

async function engine(t) {
  const lua = await Lua.create();
  t.after(()=>lua.global.close());
  lua.ctx.source = readFileSync(source,'utf8');
  Object.assign(lua.ctx,{worldId,containerId,boot,levelName:level});
  await lua.doString(String.raw`
    local callbacks, files = {}, {}
    local tick, wrote, scans = 0, 0, 0
    local prefix = 'zonem/stash-pickup-worker-'
    function getFS() return {update_path=function(_,_,path) return path end} end
    io={open=function(path,mode)
        if mode=='rb' and files[path] then
            return {read=function(_,n) return files[path]:sub(1,n) end,close=function() end}
        end
        if mode=='wb' then
            assert(path==prefix..'output.txt')
            return {write=function(_, ...)
                files[path]=table.concat({...}); wrote=wrote+1; return true
            end,close=function() return true end}
        end
    end}
    function RegisterScriptCallback(name, fn) callbacks[name]=fn end
    function time_global() return tick end
    function alife_create() error('Unexpected native create') end
    function alife_release() error('Unexpected native release') end
    function se_save_var() error('Unexpected native tag mutation') end

    local record, mark, entity, online, stock_flag, online_child, alife_child, parent, called_level
    local a={alive=function() return true end,afterFirstUpdate=true}
    local function reset()
        called_level=levelName
        db={actor=a}
        a.afterFirstUpdate=true
        USE_MARSHAL=true
        record={state='ready',map=levelName,nativeId=127,name='stash127',position={x=2,y=1,z=3}}
        mark={name='stash127',zonem_worker_stash_v1=worldId..':'..containerId}
        entity={id=127,parent_id=65535,m_level_vertex_id=9,m_game_vertex_id=10,position={x=2,y=1,z=3},
          name=function() return 'stash127' end,section_name=function() return 'inv_backpack' end,clsid=function() return 3 end}
        stock_flag,online_child,alife_child,parent=true,false,false,nil
        online={id=function() return 127 end,name=entity.name,section=entity.section_name,clsid=entity.clsid,
          parent=function() return parent end,position=function() return {x=2,y=1,z=3} end,
          is_inv_box_empty=function() return stock_flag end,
          iterate_inventory_box=function(self,callback,obj)
              assert(self==obj)
              if online_child then callback(nil,{}) end
          end}
    end
    reset()
    alife_storage_manager={get_state=function()
        return {zonem_worker_stash_world_v1={id=worldId,records={[containerId]=record}},se_object={[127]=mark}}
    end}
    local sim={object=function(_,id) if id==127 then return entity end end,
      iterate_objects=function(_,visit)
          scans=scans+1
          if visit(entity) then error('Top-level box treated as its own child') end
          if alife_child then visit({parent_id=127}) end
      end,
      level_name=function(_,id) assert(id==77);return called_level end}
    function alife() return sim end
    level={name=function() return levelName end,object_by_id=function(id) if id==127 then return online end end}
    function IsInvbox(obj,kind) return (kind or obj:clsid())==3 end
    function game_graph() return {valid_vertex_id=function(_,id) return id==10 end,
        vertex=function() return {level_id=function() return 77 end} end} end

    function configure(case)
        reset()
        if case=='offline' then online=nil
        elseif case=='online-flag' then stock_flag=false
        elseif case=='online-child' then online_child=true
        elseif case=='alife-child' then alife_child=true
        elseif case=='bad-tag' then mark.zonem_worker_stash_v1='foreign'
        elseif case=='bad-name' then online.name=function() return 'reused127' end
        elseif case=='bad-id' then entity.id=126
        elseif case=='moved-online' then online.position=function() return {x=2.4,y=1,z=3} end
        elseif case=='wrong-level-vertex' then called_level='foreign'
        elseif case=='parented-online' then parent={}
        elseif case=='unsupported' then online.is_inv_box_empty=nil
        elseif case=='not-ready' then a.afterFirstUpdate=false
        elseif case=='no-marshal' then USE_MARSHAL=false end
    end
    function tick_native(flag,command,step,epoch)
        files[prefix..'flag']=flag
        files[prefix..'request.txt']=command
        files['zonem/worker-epoch.txt']=(epoch or boot)..'\n'
        files['zonem/worker-level.txt']=levelName..'\n'
        tick=tick+step
        callbacks.actor_on_update()
        return files[prefix..'output.txt'],wrote,scans
    end
    function state_count() return wrote..':'..scans end
    function reload_actor() callbacks.on_game_load() end
    assert(loadstring(source))()
    on_game_start()
  `);
  return lua;
}

function cmd(n) { return `${version} ${boot} ${lease} ${n} ${worldId} ${level} ${containerId} 127 2 1 3\nEND\n`; }
const flag = `${version} ${boot} ${lease} ${worldId} ${level}\n`;

test('Lua reads both stock inventories in one callback and fails closed on any identity or online mismatch', async t => {
  const lua = await engine(t);
  lua.ctx.command = cmd(nonce);
  assert.equal(await lua.doString('return tick_native(nil,command,90)'),null);
  lua.ctx.flag = flag;
  const reply = await lua.doString('return tick_native(flag,command,90)');
  assert.equal(parseStashPickupWorkerReply(reply,expected).status,'empty');
  assert.equal(await lua.doString('return state_count()'),'1:1');
  await lua.doString('return tick_native(flag,command,90)');
  assert.equal(await lua.doString('return state_count()'),'1:1');

  const cases = {offline:'offline','online-flag':'online_not_empty','online-child':'online_not_empty','alife-child':'alife_not_empty',
    'bad-tag':'unverified','bad-name':'unverified','bad-id':'unverified','moved-online':'unverified',
    'wrong-level-vertex':'unverified','parented-online':'unverified',unsupported:'unverified','not-ready':'unverified'};
  let index=0;
  for (const [scenario,status] of Object.entries(cases)) {
    const nonce = (++index).toString(16).padStart(32,'0');
    lua.ctx.command = cmd(nonce);
    lua.ctx.scenario = scenario;
    const raw = await lua.doString('configure(scenario); return tick_native(flag,command,90)');
    assert.deepEqual(parseStashPickupWorkerReply(raw,{...expected,nonce}),{status},scenario);
  }
  const fresh = 'f'.repeat(32);
  lua.ctx.command = cmd(fresh);
  lua.ctx.foreign = '2'.repeat(29);
  assert.equal(parseStashPickupWorkerReply(await lua.doString('configure("normal"); return tick_native(flag,command,90,foreign)'),
    {...expected,nonce:fresh}),undefined);
  assert.deepEqual(parseStashPickupWorkerReply(await lua.doString('reload_actor(); return tick_native(flag,command,90)'),
    {...expected,nonce:fresh}),{status:'unverified'});
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(process.cwd(),'.stash-pickup-worker-')));
  writeFileSync(join(root,'.zonem-host'),'ZoneM host worker\n');
  const dir = join(root,'appdata','zonem');
  return {root,dir,bootFiles() {
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,'worker-epoch.txt'),boot+'\n');
    writeFileSync(join(dir,'worker-level.txt'),level+'\n');
    return {dir,child:{exitCode:null,signalCode:null}};
  }};
}

test('staged Node channel exchanges an actual Lua readback and denies another request or a changed boot', async t => {
  const f = fixture();
  let remove, channel;
  t.after(async()=>{
    try { await channel?.close(); remove?.(); }
    finally { rmSync(f.root,{recursive:true,force:true,maxRetries:3}); }
  });
  assert.throws(()=>stageStashPickupWorker(f.root),/disposable/);
  remove = stageStashPickupWorker(f.root,{disposable:true});
  const lua = await engine(t);
  const host = f.bootFiles();
  channel = openStashPickupWorker(host,{disposable:true,worldId,level});
  const input = join(f.dir,prefix+'request.txt'), output = join(f.dir,prefix+'output.txt');
  const pending = channel.inspect(refs);
  await assert.rejects(channel.inspect(refs),{code:'STASH_PICKUP_WORKER_BUSY'});
  lua.ctx.flag = readFileSync(join(f.dir,prefix+'flag'),'utf8');
  lua.ctx.command = readFileSync(input,'utf8');
  writeFileSync(output,await lua.doString('return tick_native(flag,command,90)'));
  assert.deepEqual((await pending).liveBox,{nativeId:127,section:'inv_backpack',empty:true});
  assert(!existsSync(input));

  const later = channel.inspect(refs);
  writeFileSync(join(f.dir,'worker-epoch.txt'),'2'.repeat(29)+'\n');
  await assert.rejects(later,{code:'STASH_PICKUP_WORKER_CHANGED'});
  assert(!existsSync(input));
  await channel.close();
  assert(!existsSync(join(f.dir,prefix+'flag')));
  assert(existsSync(output));
});

test('approval facade requires the same worker across the native read and preserves the ledger receipt', async () => {
  const handle = {active:true,characterId:'22222222-2222-4222-8222-222222222222',run:'gear-run',pose:position};
  const approved = {container:{worldId,level,containerId,revision:2},position,nativeId:127,checkpoint:'placement_2',items:[]};
  const expectedReply = parseStashPickupWorkerReply(frame('empty',body),expected);
  const first = {async inspect(command) {assert.deepEqual(command,refs); return expectedReply;}};
  let active = first;
  const pickupRead = createStashPickupRead({worldId,liveSession:()=>handle,readApproved:async()=>approved,workerFor:()=>active});
  assert.deepEqual(await pickupRead(handle,containerId),{...approved,liveBox:expectedReply.liveBox});
  active = {async inspect(){return {status:'offline'};}};
  await assert.rejects(pickupRead(handle,containerId),{code:'STASH_PICKUP_NATIVE_UNVERIFIED'});
  active = {async inspect(){active = first; return expectedReply;}};
  await assert.rejects(pickupRead(handle,containerId),{code:'STASH_PICKUP_WORKER_CHANGED'});
  active = {async inspect(){handle.run='new-gear-run'; return expectedReply;}};
  await assert.rejects(pickupRead(handle,containerId),{code:'STASH_UNAUTHENTICATED'});
});
