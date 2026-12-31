import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openWorld } from '../src/persistence.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openContainers } from '../src/containers.mjs';
import { openStashWorker, openStashWorld, parseStashHostReport, stageStashHost, stashTestCommand } from '../harness/stash-world.mjs';

const level = 'l01_escape';
const origin = {level,x:-220,y:-20,z:-168};
const backpack = {section:'itm_backpack',count:1,ammo:0,condition:1};

function fixture() {
  const db = new DatabaseSync(':memory:');
  const world = openWorld(db);
  const alpha = world.character('alpha').id;
  const bravo = world.character('bravo').id;
  world.checkpoint([
    {characterId:alpha,pose:{...origin,id:'alpha',yaw:0}},
    {characterId:bravo,pose:{...origin,id:'bravo',yaw:0}},
  ]);
  const inventory = openInventory(db,{isStockSection:() => true});
  const bag = randomUUID(), spare = randomUUID();
  for (const id of [bag,spare]) inventory.grant(alpha,id,backpack);
  const request = {request:'deploy',backpackId:bag,revision:0};
  const handles = [Symbol('alpha'),Symbol('bravo')];
  const sessions = new Map([
    [handles[0],{active:true,characterId:alpha,pose:{...origin}}],
    [handles[1],{active:true,characterId:bravo,pose:{...origin}}],
  ]);
  const named = new Map(), calls = [];
  let save = 0, blocked = false, unavailable = false;
  const makeWorker = () => ({
    async send(op,ref) {
      calls.push(op);
      if (op === 'probe') return {status:'anchor',position:{...ref.position,levelVertex:10,gameVertex:20}};
      if (op === 'create' && !named.has(ref.containerId))
        named.set(ref.containerId,{status:'ready',nativeId:100,position:{...ref.position,levelVertex:10,gameVertex:20},items:[]});
      return named.get(ref.containerId) ?? {status:'missing'};
    },
    async snapshot() {
      calls.push('snapshot');
      if (unavailable) throw Error('checkpoint failed');
      return {stem:'save-' + ++save};
    },
  });
  let worker = makeWorker();
  const options = {enabled:true,worldId:world.worldId,liveSession:(handle) => sessions.get(handle),
    placement:(live) => live.pose, reachable:() => !blocked, canSpend:() => true, workerFor:() => worker};
  return {db,world,alpha,bravo,inventory,bag,spare,request,handles,sessions,named,calls,options,
    block() { blocked = true; },
    failSave(value) { unavailable = value; },
    restart() { worker = makeWorker(); },
  };
}

test('authenticated private commands validate server reach and spend only the selected tracked lot', async () => {
  const f = fixture();
  try {
    const stashes = openStashWorld(f.db,f.options);
    const message = {type:'stash-test-place',...f.request};
    await assert.rejects(stashTestCommand(stashes,Symbol(),message),{code:'STASH_UNAUTHENTICATED'});
    await assert.rejects(stashTestCommand(stashes,f.handles[1],message),{code:'STASH_BACKPACK_UNAVAILABLE'});
    await assert.rejects(stashTestCommand(stashes,f.handles[0],{...message,actor:f.alpha}),{code:'INVALID_STASH_TEST_COMMAND'});
    const denied = openStashWorld(f.db,{...f.options,canSpend:() => false});
    await assert.rejects(denied.place(f.handles[0],f.request),{code:'STASH_BACKPACK_UNAVAILABLE'});
    assert.deepEqual(f.calls,[]);
    const result = await stashTestCommand(stashes,f.handles[0],message);
    assert.equal(result.nativeId,100);
    assert.equal(result.checkpoint,'save-2');
    assert.equal(result.container.revision,0);
    assert.deepEqual(result.items,[]);
    assert.deepEqual(f.calls,['probe','create','snapshot','snapshot','inspect','inspect']);
    assert.equal(f.inventory.depletion.hasConsumption(f.bag),true);
    assert.equal(f.inventory.depletion.hasConsumption(f.spare),false);
    assert.equal(f.inventory.depletion.remaining(f.inventory.owned(f.alpha).find((item) => item.id === f.bag)).length,0);
    const other = await stashTestCommand(stashes,f.handles[1],{type:'stash-test-list',containerId:result.container.containerId});
    assert.deepEqual(other,result);
    f.sessions.get(f.handles[1]).pose.x += 3.1;
    await assert.rejects(stashes.read(f.handles[1],result.container.containerId),{code:'STASH_OUT_OF_REACH'});
    f.block();
    await assert.rejects(stashes.place(f.handles[0],{...f.request,request:'other',backpackId:f.spare}),{code:'STASH_OUT_OF_REACH'});
    assert.equal(f.inventory.depletion.hasConsumption(f.spare),false);
  } finally { f.db.close(); }
});

test('checkpoint failures leave one exact spend and a recoverable native UUID', async () => {
  const f = fixture();
  try {
    const stashes = openStashWorld(f.db,f.options);
    f.failSave(true);
    await assert.rejects(stashes.place(f.handles[0],f.request),/checkpoint failed/);
    const [id] = f.named.keys();
    assert.ok(id);
    await assert.rejects(stashes.read(f.handles[1],id),{code:'STASH_NOT_READY'});
    await assert.rejects(stashes.place(f.handles[0],{...f.request,revision:1}),{code:'STASH_REQUEST_CONFLICT'});
    await assert.rejects(stashes.place(f.handles[0],{...f.request,request:'different'}),{code:'STASH_BACKPACK_UNAVAILABLE'});
    f.failSave(false);
    f.restart();
    const resumed = openStashWorld(f.db,f.options);
    await resumed.recover(id);
    const result = await resumed.place(f.handles[0],f.request);
    assert.equal(result.container.containerId,id);
    assert.equal(f.named.size,1);
    assert.equal(f.db.prepare('SELECT units FROM inventory_consumption WHERE item_id=?').get(f.bag).units,1);
    f.restart();
    assert.equal((await resumed.read(f.handles[1],id)).nativeId,100);
    f.named.delete(id);
    await assert.rejects(resumed.place(f.handles[0],f.request),{code:'STASH_NATIVE_MISSING'});
    assert.equal(f.named.size,0);
  } finally { f.db.close(); }
});

test('worker items must match approved container ledger lots and metadata', async () => {
  const f = fixture();
  try {
    const stashes = openStashWorld(f.db,f.options);
    const original = await stashes.place(f.handles[0],f.request);
    const ref = original.container, lot = randomUUID();
    const simulated = f.named.get(ref.containerId);
    simulated.items = [{id:lot,nativeId:200,section:'bandage',condition:1}];
    await assert.rejects(stashes.read(f.handles[1],ref.containerId),{code:'STASH_CONTENTS_UNVERIFIED'});
    f.inventory.grant(f.alpha,lot,{section:'bandage',count:1,ammo:0,condition:0.7});
    const containers = openContainers(f.db,{authorize:() => true});
    containers.transfer(f.alpha,'existing-custody',[{itemId:lot,revision:0,from:{characterId:f.alpha},to:ref}]);
    await assert.rejects(stashes.read(f.handles[1],ref.containerId),{code:'STASH_CONTENTS_UNVERIFIED'});
    simulated.items[0].condition = 0.7;
    const visible = await stashes.read(f.handles[1],ref.containerId);
    assert.equal(visible.items[0].id,lot);
    assert.equal(visible.items[0].nativeId,200);
    simulated.items = [];
    await assert.rejects(stashes.read(f.handles[1],ref.containerId),{code:'STASH_CONTENTS_UNVERIFIED'});
  } finally { f.db.close(); }
});

test('an actor who leaves while the native anchor resolves never spends the backpack', async () => {
  const f = fixture();
  try {
    const worker = {
      async send() {
        f.sessions.delete(f.handles[0]);
        return {status:'anchor',position:origin};
      },
      snapshot() { assert.fail('Placement was never authorized'); },
    };
    const stashes = openStashWorld(f.db,{...f.options,workerFor:() => worker});
    await assert.rejects(stashes.place(f.handles[0],f.request),{code:'STASH_UNAUTHENTICATED'});
    assert.equal(f.inventory.depletion.hasConsumption(f.bag),false);
    assert.equal(f.db.prepare('SELECT count(*) AS count FROM test_native_stashes').get().count,0);
  } finally { f.db.close(); }
});

test('disposable staging and mailbox exchange preserve non-owned files and ignore stale replies', async () => {
  const root = mkdtempSync(join(process.cwd(),'.stash-worker-test-'));
  const marker = join(root,'.zonem-host');
  const gamedata = join(root,'gamedata');
  const scripts = join(gamedata,'scripts');
  const overlay = join(scripts,'zonem_stash_host.script');
  const mailbox = join(root,'mailbox');
  const flag = join(mailbox,'stash-host-test.flag');
  const request = join(mailbox,'stash-host-request.txt');
  const output = join(mailbox,'stash-host-output.txt');
  mkdirSync(mailbox);
  let unstage, channel;
  try {
    assert.throws(() => stageStashHost(root,{disposable:true}),/provisioned/);
    writeFileSync(marker,'worker');
    unstage = stageStashHost(root,{disposable:true});
    assert.throws(() => stageStashHost(root,{disposable:true}),{code:'EEXIST'});
    const worker = {dir:mailbox, snapshot:async () => ({stem:'save-1'})};
    channel = openStashWorker(worker,{level,timeout:500});
    assert.throws(() => openStashWorker(worker,{level}),{code:'EEXIST'});
    const worldId = '1'.repeat(32), containerId = randomUUID();
    const query = channel.send('inspect',{worldId,containerId,position:origin});
    while (!existsSync(request)) await sleep(1);
    const [,epoch,nonce] = readFileSync(request,'utf8').split(' ');
    writeFileSync(output,`STASHHOST1 ${epoch} ${'0'.repeat(32)} missing ${worldId} ${level} ${containerId}\nEND\n`);
    assert.equal(existsSync(flag),true);
    await sleep(80);
    assert.equal(existsSync(request),true);
    writeFileSync(output,`STASHHOST1 ${epoch} ${nonce} ready ${worldId} ${level} ${containerId}\nBOX 100 -220 -20 -168 10 20\nEND\n`);
    assert.equal((await query).nativeId,100);
    assert.equal(existsSync(request),false);
    await channel.close();
    assert.equal(existsSync(flag),false);
    writeFileSync(overlay,'externally edited overlay');
    unstage();
    assert.equal(readFileSync(overlay,'utf8'),'externally edited overlay');
  } finally {
    await channel?.close();
    for (const path of [marker,overlay,output,request,flag]) if (existsSync(path)) unlinkSync(path);
    for (const path of [mailbox,scripts,gamedata,root]) if (existsSync(path)) rmdirSync(path);
  }
});

test('Lua host checkpoints native identity, rejects foreign children and gates writes on the test epoch', async () => {
  const lua = await Lua.create();
  try {
    await lua.doString(readFileSync(new URL('../harness/stash-host.script',import.meta.url),'utf8'));
    const result = await lua.doString(String.raw`
      local world = string.rep("1",32)
      local epoch = string.rep("2",32)
      local stash = "11111111-2222-4333-8444-555555555555"
      local lot = "22222222-2222-4333-8444-555555555555"
      local files = {["zonem/worker-level.txt"]="l01_escape\n"}
      local output = "zonem/stash-host-output.txt"
      local hooks, objects = {}, {}
      local state = {se_object={}}
      local creates = 0
      db = {actor={alive=function() return true end}}
      USE_MARSHAL = true
      getFS = function() return {update_path=function(_,_,name) return name end} end
      io.open = function(path,mode)
          if mode == "rb" and not files[path] then return end
          return {read=function() return files[path] end,write=function(_, ...)
              files[path] = table.concat({...}); return true
          end,close=function() return true end}
      end
      vector = function()
          local p = {}
          function p:set(x,y,z) self.x,self.y,self.z=x,y,z;return self end
          return p
      end
      level = {name=function() return "l01_escape" end, vertex_id=function() return 10 end,
          vertex_position=function() return {x=-220,y=-20,z=-168} end,
          ray_pick=function(start,_,_,_,hit) hit.range=start.y + 20; return true end}
      rq_result = function() return {} end
      rq_target = {rqtStatic=1}
      game_graph = function() return {nearest_vertex=function() return 20 end,
          valid_vertex_id=function(_,id) return id == 20 end,vertex=function()
              return {level_id=function() return 1 end}
          end}
      end
      local sim = {object=function(_,id) return objects[id] end,
          level_name=function() return "l01_escape" end,
          iterate_objects=function(_,fn)
              for _, item in pairs(objects) do if fn(item) then return end end
          end}
      alife = function() return sim end
      IsInvbox = function(_,class) return class == "box" end
      alife_storage_manager = {get_state=function() return state end}
      alife_create = function(section,p,lv,gv)
          assert(section == "inv_backpack")
          creates = creates + 1
          local se = {id=100,parent_id=65535,position=p,m_level_vertex_id=lv,m_game_vertex_id=gv,
              name=function() return "inv_backpack0100" end,section_name=function() return section end,
              clsid=function() return "box" end}
          objects[se.id] = se
          return se
      end
      se_save_var = function(id,name,key,value)
          state.se_object[id] = state.se_object[id] or {name=name}
          state.se_object[id][key] = value
      end
      RegisterScriptCallback = function(name,fn) hooks[name] = fn end
      printf = function(...) error(string.format(...)) end
      local function send(op,suffix)
          files["zonem/stash-host-request.txt"] =
              table.concat({"STASHHOST1",epoch,string.rep(suffix,32),op,world,"l01_escape",stash,"-220","-19.96","-168"}," ")
              .. "\nEND\n"
          hooks.actor_on_update()
          return files[output]
      end
      on_game_start()
      assert(send("create","a") == nil and creates == 0)
      files["zonem/stash-host-test.flag"] = epoch .. "\n"
      assert(send("probe","b"):find(" anchor ",1,true))
      assert(send("create","c"):find("BOX 100 ",1,true))
      assert(send("create","c"):find("BOX 100 ",1,true) and creates == 1)
      hooks.on_game_load()
      assert(send("inspect","d"):find("BOX 100 ",1,true))
      assert(send("create","e"):find("BOX 100 ",1,true) and creates == 1)
      objects[200] = {id=200,parent_id=100,condition=1,name=function() return "bandage0200" end,
          section_name=function() return "bandage" end}
      assert(send("inspect","f"):find(" unmanaged_contents ",1,true))
      se_save_var(200,objects[200]:name(),"zonem_worker_stash_lot_v1",world .. ":" .. stash .. ":" .. lot)
      return send("inspect","0")
    `);
    const decoded = parseStashHostReport(result,{
      epoch:'2'.repeat(32),nonce:'0'.repeat(32),worldId:'1'.repeat(32),level,
      containerId:'11111111-2222-4333-8444-555555555555',
    });
    assert.equal(decoded.nativeId,100);
    assert.equal(decoded.position.gameVertex,20);
    assert.deepEqual(decoded.items,[{
      id:'22222222-2222-4333-8444-555555555555',nativeId:200,section:'bandage',condition:1,
    }]);
  } finally { lua.global.close(); }
});
