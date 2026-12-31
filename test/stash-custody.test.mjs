import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openStashCustody } from '../harness/stash-custody.mjs';
import { openStashWorld } from '../harness/stash-world.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';

const pose = cordonSpawn(0);
const section = 'itm_backpack';
const stock = {section,count:1,ammo:0,condition:1};

function fixture(t, filename = ':memory:', cleanup = () => {}) {
  const db = new DatabaseSync(filename);
  t.after(() => {
    try { db.close(); } finally { cleanup(); }
  });
  const world = openWorld(db);
  const characterId = world.character('alpha').id;
  world.checkpoint([{characterId,pose:{id:'alpha',...pose}}]);
  const inventory = openInventory(db,{isStockSection:(value) => value === section});
  const first = randomUUID(), second = randomUUID();
  for (const id of [first,second]) inventory.grant(characterId,id,stock);
  const run = 'projection-run-one';
  const acknowledged = db.prepare('INSERT OR REPLACE INTO projected_items VALUES (?, ?, ?)');
  acknowledged.run(first,characterId,run);
  const projection = {
    worldId:world.worldId,characterId,level:pose.level,generation:randomUUID(),processEpoch:randomUUID(),
    run,actorNativeId:0,bagNativeId:21,nativeName:'itm_backpack0021',backpackId:first,revision:0,
  };
  const {processEpoch,run:_run,backpackId,revision,...publicEvidence} = projection;
  const intent = {...publicEvidence,request:'named-stash-1'};
  const live = {active:true,characterId,pose};
  let saves=0, absent=false, release=0, single=true, wrongProof=false;
  let pause;
  const native = {
    async retire(command) {
      assert.ok(custody.holds(backpackId));
      assert.ok(custody.authorization(command));
      release++;
      await pause?.();
      absent=true;
      return 'pending';
    },
    async observe(command) {
      if (absent) return {...command,status:'retired',processEpoch:wrongProof ? randomUUID() : processEpoch};
    },
    async checkpoint() { return {stem:'save-'+ ++saves}; },
  };
  const options = {enabled:true,worldId:world.worldId,nativeFor:() => native,exclusive:() => single,timeout:30};
  const custody = openStashCustody(db,options);
  return {db,world,custody,options,projection,intent,live,inventory,first,second,native,
    releases:() => release, snapshots:() => saves, pause(probe) { pause=probe; },
    foreignProof(value) { wrongProof=value; }, soleCopy(value) { single=value; },
    reproject() { acknowledged.run(first,characterId,'replacement'); },
  };
}

test('independent exact projection is required and only the retired request can authorize the lot spend', async (t) => {
  const f = fixture(t);
  assert.equal(await f.custody.resolveCustody(f.intent),undefined);
  assert.equal(f.custody.registerProjection({...f.projection,backpackId:f.second}),false);
  assert.equal(f.custody.registerProjection({...f.projection,revision:1}),false);
  assert.equal(f.custody.registerProjection(f.projection),true);
  assert.equal(f.custody.registerProjection({...f.projection,nativeName:'replaced'}),false);
  assert.equal(await f.custody.resolveCustody({...f.intent,bagNativeId:22}),undefined);
  f.soleCopy(false);
  assert.equal(await f.custody.resolveCustody(f.intent),undefined);
  f.soleCopy(true);
  const result = await f.custody.resolveCustody(f.intent);
  assert.deepEqual(result,{...f.intent,backpackId:f.first,revision:0,section,count:1,exclusive:true});
  assert.equal(f.snapshots(),2);
  assert.deepEqual(await openStashCustody(f.db,f.options).resolveCustody(f.intent),result);
  assert.equal(await f.custody.resolveCustody({...f.intent,request:'other'}),undefined);
  assert.equal(f.releases(),1);
  const {request,backpackId,revision} = result;
  const requestPayload = {request,backpackId,revision};
  assert.equal(f.custody.permitRequest(f.live,{...requestPayload,request:'wrong'}),false);
  assert.equal(f.custody.permitRequest(f.live,{...requestPayload,revision:1}),false);
  assert.equal(f.custody.permitRequest(f.live,requestPayload),true);

  const boxes = new Map();
  let generation=0;
  const worker = {
    async send(op, ref) {
      if (op === 'probe') return {status:'anchor',position:ref.position};
      if (op === 'create') boxes.set(ref.containerId,{status:'ready',nativeId:80,position:ref.position,items:[]});
      return boxes.get(ref.containerId);
    },
    async snapshot() { return {stem:'stash-save-'+ ++generation}; },
  };
  const world = openStashWorld(f.db,{enabled:true,worldId:f.world.worldId,liveSession:() => f.live,
    placement:() => pose,reachable:() => true,canSpend:f.custody.canSpend,workerFor:() => worker});
  function place(input) {
    if (!f.custody.permitRequest(f.live,input)) throw Error('Custody denied');
    return world.place('trusted-session',input);
  }
  assert.throws(() => place({...requestPayload,request:'rerouted'}),/Custody denied/);
  const placed = await place(requestPayload);
  assert.deepEqual(await place(requestPayload),placed);
  assert.equal(boxes.size,1);
  assert.equal(f.inventory.depletion.hasConsumption(f.first),true);
  assert.equal(f.inventory.depletion.hasConsumption(f.second),false);
  f.reproject();
  assert.equal(f.custody.permitRequest(f.live,requestPayload),false);
});

test('ambiguous retirement and mismatched process evidence stay fenced without a second dispatch', async (t) => {
  const f = fixture(t);
  assert.ok(f.custody.registerProjection(f.projection));
  f.foreignProof(true);
  assert.equal(await f.custody.resolveCustody(f.intent),undefined);
  assert.equal(f.custody.holds(f.first),true);
  assert.equal(f.custody.unsubmittedPlacement(f.projection),undefined);
  assert.equal(f.custody.canSpend(f.live,f.first),false);
  assert.equal(f.releases(),1);
  assert.equal(f.snapshots(),0);
  const resumed = openStashCustody(f.db,f.options);
  f.foreignProof(false);
  assert.equal((await resumed.resolveCustody(f.intent)).backpackId,f.first);
  assert.equal(f.releases(),1);
});

test('automatic placement recovery requires a single retired request with current lot evidence', async (t) => {
  const f = fixture(t);
  f.db.prepare('INSERT INTO projected_items VALUES (?, ?, ?)').run(f.second,f.projection.characterId,f.projection.run);
  const other = { ...f.projection,backpackId: f.second,bagNativeId: 22,nativeName: 'itm_backpack0022' };
  assert(f.custody.registerProjection(f.projection));
  assert(f.custody.registerProjection(other));
  assert.equal((await f.custody.resolveCustody(f.intent)).backpackId,f.first);
  assert.deepEqual(f.custody.unsubmittedPlacement(f.projection),
    { request: f.intent.request,backpackId: f.first,revision: f.projection.revision });
  const otherIntent = { ...f.intent,bagNativeId: other.bagNativeId,nativeName: other.nativeName,request: 'other-stash' };
  assert.equal((await f.custody.resolveCustody(otherIntent)).backpackId,f.second);
  assert.equal(f.custody.unsubmittedPlacement(f.projection),undefined);
  f.db.prepare('INSERT INTO inventory_consumption (item_id,units) VALUES (?,1)').run(f.second);
  f.reproject();
  assert.equal(f.custody.unsubmittedPlacement(f.projection),undefined);
  assert.equal(f.releases(),2);
});

test('cancellation after the durable latch preserves the fence and permits only observation on retry', async (t) => {
  const f = fixture(t);
  assert.ok(f.custody.registerProjection(f.projection));
  const control = new AbortController();
  const queued = Promise.withResolvers();
  const finish = Promise.withResolvers();
  f.pause(() => { queued.resolve(); return finish.promise; });
  const pending = f.custody.resolveCustody(f.intent,{signal:control.signal});
  await queued.promise;
  control.abort();
  finish.resolve();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(f.custody.holds(f.first),true);
  assert.equal(f.custody.canSpend(f.live,f.first),false);
  assert.equal((await f.custody.resolveCustody(f.intent)).exclusive,true);
  assert.equal(f.releases(),1);
});

test('two different checkpoint generations are required and a new connection reads the retired receipt', async (t) => {
  const workspace = realpathSync(process.cwd());
  const root = mkdtempSync(join(workspace,'.stash-custody-test-'));
  assert.equal(dirname(root),workspace);
  const filename = join(root,'world.sqlite');
  const f = fixture(t,filename,() => rmSync(root,{recursive:true,force:true}));
  assert.ok(f.custody.registerProjection(f.projection));
  const checkpoint = f.native.checkpoint;
  f.native.checkpoint = async () => ({stem:'older-save'});
  assert.equal(await f.custody.resolveCustody(f.intent),undefined);
  assert.equal(f.custody.canSpend(f.live,f.first),false);
  f.native.checkpoint = checkpoint;
  assert.equal((await f.custody.resolveCustody(f.intent)).exclusive,true);
  const another = new DatabaseSync(filename);
  try {
    const recovered = openStashCustody(another,f.options);
    assert.equal(recovered.canSpend(f.live,f.first),true);
    assert.equal((await recovered.resolveCustody(f.intent)).backpackId,f.first);
    assert.equal(f.releases(),1);
  } finally { another.close(); }
});

test('native retirement selects the tagged CSE, waits across engine ticks and verifies three views of absence', async () => {
  const lua = await Lua.create();
  try {
    await lua.doString(readFileSync(new URL('../dedicated/zonem_stash_custody.script',import.meta.url),'utf8'));
    await lua.doString(String.raw`
      local cfg={worldId=string.rep("a",32),characterId="11111111-2222-4333-8444-555555555555",
        generation="22222222-2222-4333-8444-555555555555",
        processEpoch="33333333-2222-4333-8444-555555555555",run="tracked-run"}
      local id="44444444-2222-4333-8444-555555555555"
      local bag={id=21,parent_id=0,name=function() return "itm_backpack0021" end,
        section_name=function() return "itm_backpack" end}
      local actor={id=function() return 0 end,alive=function() return true end,get_current_holder=function() end}
      local item={id=function() return 21 end,name=bag.name,section=bag.section_name,parent=function() return actor end}
      local se,online,inv,clock,calls,allowed=bag,item,true,100,0,false
      actor.iterate_inventory=function(_,fn) if inv then fn(nil,item) end end
      local sim={object=function(_,id) if id==21 then return se end end}
      alife=function() return sim end
      level={name=function() return "l01_escape" end,object_by_id=function(id) if id==21 then return online end end}
      db={actor=actor}
      time_global=function() return clock end
      local state={se_object={}}
      alife_storage_manager={get_state=function() return state end}
      se_save_var=function(id,name,key,value) state.se_object[id]={name=name,[key]=value} end
      alife_release=function(target)
        assert(target==bag)
        calls=calls+1
        error("after enqueue")
      end
      local ctl=attach({enabled=true,session=function() return cfg end,authorize=function() return allowed end})
      local lot={backpackId=id,revision=9,section="itm_backpack",count=1,ammo=0}
      assert(not ctl.bind_projection(lot,{id=21,name=bag.name}))
      online,inv=nil,false
      local binding=assert(ctl.bind_projection(lot,bag))
      binding.operationId="55555555-2222-4333-8444-555555555555"
      binding.request="named-stash-1"
      assert(ctl.retire(binding)=="unavailable" and calls==0)
      allowed=true
      assert(ctl.retire(binding)=="unavailable" and calls==0)
      online,inv=item,true
      bag.parent_id=4
      assert(ctl.retire(binding)=="unavailable" and calls==0)
      bag.parent_id=0
      local record=state.se_object[21]
      state.se_object[21]={name=bag:name()}
      assert(ctl.retire(binding)=="unavailable" and calls==0)
      state.se_object[21]=record
      assert(ctl.retire(binding)=="pending" and calls==1)
      assert(ctl.retire(binding)=="pending" and calls==1)
      se=nil
      assert(not ctl.observe(binding))
      clock=101
      assert(not ctl.observe(binding))
      online=nil
      assert(not ctl.observe(binding))
      inv=false
      local result=assert(ctl.observe(binding))
      assert(result.status=="retired" and result.backpackId==id and result.revision==9)
      se={id=21}
      assert(not ctl.observe(binding))
      se=nil
      cfg.generation="66666666-2222-4333-8444-555555555555"
      assert(not ctl.observe(binding))
    `);
  } finally { lua.global.close(); }
});
