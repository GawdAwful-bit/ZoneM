import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { parseCustodyLiveReply, runCustodyLive } from '../harness/custody-live.mjs';

const level = 'l01_escape';
const id = '11111111-2222-4333-8444-555555555555';
const char = '22222222-2222-4333-8444-555555555555';
const generation = '33333333-2222-4333-8444-555555555555';
const processEpoch = '44444444-2222-4333-8444-555555555555';
const restart = '55555555-2222-4333-8444-555555555555';
const operation = '66666666-2222-4333-8444-555555555555';
const run = 'custody-test';
const worldId = '1'.repeat(32);
const nonce = 'a'.repeat(32);
const scope = {worldId,characterId:char,level,generation,processEpoch,run};
const lot = {backpackId:id,revision:0};
const projection = {...scope,...lot,actorNativeId:0,bagNativeId:21,nativeName:'itm_backpack0021'};

test('private reply parser rejects different binding, incomplete replies and stale worker epochs', () => {
  const binding = ['BIND',worldId,char,level,generation,0,21,'itm_backpack0021',run,processEpoch,id,0].join(' ');
  const report = ['CUSTODY1',processEpoch,nonce,'projected'].join(' ') + '\n' + binding + '\nEND\n';
  const opts = {scope,nonce,op:'project',lot};
  assert.deepEqual(parseCustodyLiveReply(report,opts),{status:'projected',binding:projection});
  assert.equal(parseCustodyLiveReply(report.replace('END\n',''),opts),undefined);
  assert.equal(parseCustodyLiveReply(report,{...opts,scope:{...scope,processEpoch:restart}}),undefined);
  assert.throws(() => parseCustodyLiveReply(report.replace('0 21','0 0'),opts),/evidence/);
  assert.throws(() => parseCustodyLiveReply(report,{...opts,op:'audit',original:projection}),/response/);
});

test('stock worker Lua driver creates one owned projection, waits for actual release and audits marshal state after load', async () => {
  const lua = await Lua.create();
  try {
    await lua.doString(readFileSync(new URL('../dedicated/zonem_stash_custody.script',import.meta.url),'utf8'));
    await lua.doString('zonem_stash_custody={attach=attach}');
    await lua.doString(readFileSync(new URL('../harness/custody-live.script',import.meta.url),'utf8'));
    lua.ctx.world = worldId;
    lua.ctx.char = char;
    lua.ctx.generation = generation;
    lua.ctx.epoch = processEpoch;
    lua.ctx.restarted = restart;
    lua.ctx.lot = id;
    lua.ctx.operation = operation;
    const raw = await lua.doString(String.raw`
      local files = {["zonem/worker-level.txt"]="l01_escape\n"}
      local hooks, objects, online = {},{},{}
      local storage = {se_object={}}
      local clock, creates, releases, held = 0,0,0,false
      local bag={id=21,parent_id=0,name=function() return "itm_backpack0021" end,
          section_name=function() return "itm_backpack" end}
      local actor={id=function() return 0 end,alive=function() return true end,get_current_holder=function() end,
          iterate_inventory=function(_,fn) if held then fn(nil,online[21]) end end}
      local item={id=function() return bag.id end,name=bag.name,section=bag.section_name,parent=function() return actor end}
      db={actor=actor}
      local sim={object=function(_,n) return objects[n] end,iterate_objects=function(_,fn)
          for _,se in pairs(objects) do if fn(se) then return end end
      end}
      alife=function() return sim end
      level={name=function() return "l01_escape" end,object_by_id=function(n) return online[n] end}
      USE_MARSHAL=true
      time_global=function() return clock end
      RegisterScriptCallback=function(name,fn) hooks[name]=fn end
      getFS=function() return {update_path=function(_,_,p) return p end} end
      io.open=function(path,mode)
          if mode=="rb" and not files[path] then return end
          return {read=function() return files[path] end,close=function() return true end,
              write=function(_,...) files[path]=table.concat({...});return true end}
      end
      printf=function(...) error(string.format(...)) end
      alife_storage_manager={get_state=function() return storage end}
      se_save_var=function(n,name,key,value) storage.se_object[n]={name=name,[key]=value} end
      alife_create_item=function(section,owner)
          assert(section=="itm_backpack" and owner==actor)
          creates=creates+1
          objects[21]=bag
          return bag
      end
      alife_release=function(target) assert(target==bag); releases=releases+1 end
      local function flag(e)
          files["zonem/custody-live.flag"]=table.concat({"CUSTODY1",world,char,generation,e,"custody-test","l01_escape"}," ").."\n"
      end
      local function send(e,n,op)
          local id,request=operation,"control-placement"
          if op=="project" then id,request="-","-" end
          files["zonem/custody-live-command.txt"]=table.concat({"CUSTODY1",e,string.rep(n,32),op,lot,"0",id,request}," ")
              .. "\nEND\n"
          hooks.actor_on_update()
          return files["zonem/custody-live-output.txt"]
      end
      on_game_start()
      assert(send(epoch,"a","project")==nil and creates==0)
      flag(epoch)
      assert(send(epoch,"a","project")==nil and creates==1)
      assert(send(epoch,"a","project")==nil and creates==1)
      online[21],held=item,true
      assert(send(epoch,"a","project"):find(" projected\n",1,true))
      assert(send(epoch,"b","retire"):find(" pending\n",1,true) and releases==1)
      assert(send(epoch,"b","retire"):find(" pending\n",1,true) and releases==1)
      clock=150
      assert(send(epoch,"c","observe"):find(" pending\n",1,true))
      held,online[21],objects[21]=false,nil,nil
      assert(send(epoch,"d","observe"):find(" retired\n",1,true))
      hooks.on_game_load()
      flag(restarted)
      -- The freed native handle may now identify a different object.
      objects[21]={id=21,name=function() return "inv_backpack0021" end,
          section_name=function() return "inv_backpack" end}
      local restored=send(restarted,"f","audit")
      assert(restored:find(" restored\n",1,true) and creates==1 and releases==1)
      objects[21]=bag
      assert(send(restarted,"0","audit"):find(" unresolved\n",1,true))
      return restored
    `);
    assert.deepEqual(parseCustodyLiveReply(raw,{
      scope:{...scope,processEpoch:restart},nonce:'f'.repeat(32),op:'audit',lot,original:projection,
    }),{status:'restored',binding:projection});
  } finally { lua.global.close(); }
});

test('live orchestration uses one delivery, checkpoints retirement first and reopens one stable stash', async (t) => {
  const workspace = realpathSync(process.cwd());
  const tmp = mkdtempSync(join(workspace,'.custody-live-test-'));
  assert.equal(dirname(tmp),workspace);
  t.after(() => rmSync(tmp,{recursive:true,force:true}));
  const source = join(tmp,'source'), dest = join(tmp,'worker');
  mkdirSync(source);
  const phases = [];
  const files = join(dest,'appdata','zonem_saves');
  const save = join(files,'zonem-' + level + '.json');
  let boots=0, generations=0;
  function saveNative(state) {
    const stem = 'zonem_l01_escape_' + (++generations).toString(16).padStart(32,'0');
    function write(ext,data) {
      writeFileSync(join(files,stem+ext),data);
      return {size:Buffer.byteLength(data),sha256:createHash('sha256').update(data).digest('hex')};
    }
    writeFileSync(save,JSON.stringify({level,stem,...write('.scop','mock save'),
      companion:write('.scoc',JSON.stringify(state))}));
    phases.push('checkpoint');
    return {stem};
  }
  const deps = {
    progress:() => {},
    provision(_,root) { mkdirSync(files,{recursive:true}); return root; },
    stage() { return () => phases.push('unstage custody'); },
    stageStash(_root,options) { assert.deepEqual(options,{disposable:true}); return () => phases.push('unstage stash'); },
    async start() {
      const index = ++boots;
      const state = index === 1 ? {} : JSON.parse(readFileSync(join(files,JSON.parse(readFileSync(save)).stem+'.scoc')));
      const host = {child:{pid:index,exitCode:null,signalCode:null},state,
        async snapshot() { return saveNative(state); },
        async stop() { saveNative(state); host.child.exitCode=0; phases.push('stopped'); }};
      return host;
    },
    waitReady:async () => {},
    connect(host,scope) {
      return {scope,close() {},
        async project(lot) { phases.push('project'); return host.state.bag={...scope,...lot,actorNativeId:0,bagNativeId:21,nativeName:'itm_backpack0021'}; },
        async retire(command) {
          phases.push('retire');
          host.state.retired={...command,status:'retired'};
          delete host.state.bag;
          return 'pending';
        },
        async observe() { return host.state.retired; },
        async audit(record) {
          phases.push('audit');
          assert.equal(host.state.bag,undefined);
          assert.equal(host.state.retired.operationId,record.operationId);
          return host.state.retired;
        },
      };
    },
    connectStash(host) {
      return { snapshot:host.snapshot,close() {},
        async send(op,command) {
          if (op === 'probe') return {status:'anchor',position:command.position};
          if (op === 'create') {
            assert.ok(host.state.retired && !host.state.bag);
            phases.push('create stash');
            host.state.box={status:'ready',nativeId:77,position:command.position,items:[]};
          }
          return host.state.box ?? {status:'missing'};
        },
      };
    },
  };
  await assert.rejects(runCustodyLive({source,destination:dest},deps),/Usage/);
  await assert.rejects(runCustodyLive({source,destination:join(source,'child'),live:true},deps),/outside/);
  const report = await runCustodyLive({source,destination:dest,live:true},deps);
  assert.equal(report.ok,true);
  assert.equal(report.retirementCheckpoints.length,2);
  assert.equal(report.restored.container.containerId,report.placement.container.containerId);
  assert.deepEqual(phases,[
    'project','retire','checkpoint','checkpoint','create stash','checkpoint','checkpoint','checkpoint','stopped',
    'audit','checkpoint','stopped','unstage stash','unstage custody',
  ]);
  assert.equal(JSON.parse(readFileSync(join(dest,'custody-live-report.json'))).ok,true);
  assert.ok(existsSync(join(dest,'custody-live.sqlite')));
});
