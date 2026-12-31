import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Lua } from 'wasmoon-lua5.1';
import { openStashPlacement, openStashPlacementBridge, stashPlacementOverlay } from '../harness/stash-placement.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';

const pose = cordonSpawn(0);
const lotShape = { section: 'itm_backpack', count: 1, condition: 1, ammo: 0 };
const runPrefix = 'b'.repeat(32);
const request = runPrefix + '-1';
const stockAvailable = existsSync(new URL('../.local/unpacker/scripts/scripts/item_backpack.script',import.meta.url));

function worldFixture() {
  const db = new DatabaseSync(':memory:');
  const world = openWorld(db);
  const characterId = world.character('alpha').id;
  const live = { active: true,characterId,pose: { ...pose,id: 'alpha' } };
  world.checkpoint([live]);
  const backpackId = randomUUID();
  const inventory = openInventory(db,{ isStockSection: (section) => section === lotShape.section });
  const scope = { worldId: world.worldId,characterId,generation: randomUUID(),level: pose.level,
    processEpoch: randomUUID(),run: randomUUID() };
  return { db,scope,live,world,inventory,backpackId };
}

async function luaGame(overlay,scope,backpackId) {
  const lua = await Lua.create();
  const stock = overlay.get('item_backpack.script').toString('latin1');
  function block(from,to) {
    const start = stock.indexOf(from);
    const end = stock.indexOf(to,start+from.length);
    assert(start !== -1 && end !== -1);
    return stock.slice(start,end);
  }
  lua.ctx.stock = [
    'UICreateStash = {}',
    'function actor_on_item_take_from_box() end',
    block('function on_game_start()', 'function actor_on_item_use(obj)'),
    block('function actor_on_item_use(obj)', 'function actor_on_item_take_from_box'),
    block('function UICreateStash:InitCallBacks()', 'function UICreateStash:Reset'),
    block('function UICreateStash:OnAccept()', 'function UICreateStash:OnKeyboard'),
  ].join('\n');
  for (const [alias,file] of Object.entries({
    custodyCode: 'zonem_stash_custody.script',
    placementCode: 'zonem_stash_placement.script',
    transportCode: 'zonem_stash_client.script',
    stashCode: 'zonem_stash.script',
  })) lua.ctx[alias] = overlay.get(file).toString();
  lua.ctx.flag = 'STASHBRIDGE1 ' + runPrefix + '\n';
  for (const [key,value] of Object.entries(scope)) lua.ctx[key] = value;
  lua.ctx.levelId = scope.level;
  lua.ctx.backpackId = backpackId;
  await lua.doString(String.raw`
    local function namespace(source)
        local env=setmetatable({},{__index=_G})
        assert(setfenv(assert(loadstring(source)),env))()
        return env
    end
    local handlers, btn = {}, nil
    function RegisterScriptCallback(key,fn) handlers[key]=fn end
    function UnregisterScriptCallback(key,fn) assert(handlers[key]==fn); handlers[key]=nil end
    function ini_file() return {} end
    function getFS() return {update_path=function(_,_,p) return p end} end
    io = {open=function(p,m) if p=='zonem/stash-client-transport.flag' and m=='rb' then
        return {read=function() return flag end,close=function() end} end end}
    utils_data={collect_section=function() return {} end}
    ui_events={BUTTON_CLICKED=1}
    game={translate_string=function(x) return x end}
    local notices, releases, tick = 0,0,100
    actor_menu={set_msg=function(_,label) assert(label=='st_stash_created'); notices=notices+1 end}
    function alife_create() error("Local stash creation forbidden") end
    function alife_release_id() error("Blind release forbidden") end
    function time_global() return tick end
    local storage={se_object={}}
    alife_storage_manager={get_state=function() return storage end}
    function se_save_var(id,name,key,value) storage.se_object[id]={name=name,[key]=value} end
    local actor={id=function() return 0 end,alive=function() return true end,get_current_holder=function() end}
    local bags,online={},{}
    for i=21,22 do
        local name='stock_backpack_'..i
        bags[i]={id=i,parent_id=0,name=function() return name end,section_name=function() return 'itm_backpack' end}
        online[i]={id=function() return i end,name=bags[i].name,section=bags[i].section_name,parent=function() return actor end}
    end
    actor.iterate_inventory=function(_,fn)
        for _,obj in pairs(online) do if fn(nil,obj) then break end end
    end
    db={actor=actor}
    function alife() return {object=function(_,id) return bags[id] end} end
    level={name=function() return levelId end,object_by_id=function(id) return online[id] end}
    function alife_release(target) assert(target==bags[21]); releases=releases+1 end
    function finish_retirement() bags[21],online[21],tick=nil,nil,tick+1 end

    zonem_stash=namespace(stashCode)
    zonem_stash_client=namespace(transportCode)
    zonem_stash_custody=namespace(custodyCode)
    local placement=namespace(placementCode)
    local auth={worldId=worldId,characterId=characterId,level=levelId,generation=generation,
        processEpoch=processEpoch,run=run}
    local trustedDelivery={}
    local allowed
    local function new_driver(enabled)
        return placement.attach({enabled=enabled,disposable=true,
            session=function() return auth end,
            authorize=function(cmd) return allowed==cmd.operationId end,
            delivery=function(delivery,scope)
                if delivery==trustedDelivery and scope==auth then
                    return {section='itm_backpack',count=1,ammo=0,backpackId=backpackId,revision=0}
                end
            end,
        })
    end
    assert(not new_driver(false))
    local driver=assert(new_driver(true))
    assert(not driver.bind_delivery({},bags[22]))
    local binding=assert(driver.bind_delivery(trustedDelivery,bags[21]))
    assert(not driver.bind_delivery(trustedDelivery,bags[22]))
    assert(binding.bagNativeId==21 and binding.nativeName=='stock_backpack_21')
    function do_release(operation,req)
        binding.operationId,binding.request=operation,req
        assert(driver.retire(binding)=='unavailable')
        allowed=operation
        assert(driver.retire(binding)=='pending')
        assert(not driver.observe(binding))
        allowed=nil
    end
    function observed()
        local proof=driver.observe(binding)
        return proof and proof.status
    end
    function stats() return notices..' '..releases..' '..tostring(online[22]~=nil) end
    item_backpack=namespace(stock)
    item_backpack.on_game_start()
    function click(id)
        local window=setmetatable({id=id,section='itm_backpack',Close=function() end,
            AddCallback=function(_,name,_,fn) if name=='btn_ok' then btn=fn end end},
            {__index=item_backpack.UICreateStash})
        window:InitCallBacks()
        btn(window)
    end
    function frame()
        local lines={frameHeader}
        zonem_stash_client.transport_append(lines,sceneFrame,levelId)
        output=table.concat(lines,'\n')..'\nEND\n'
    end
  `);
  return lua;
}

function worker() {
  let box,creates=0,stems=0;
  return {
    async send(op,ref) {
      if (op === 'probe') return { status: 'anchor',position: ref.position };
      if (op === 'create') {
        creates++;
        box = { status: 'ready',nativeId: 50,position: ref.position,items: [] };
      }
      return box;
    },
    async snapshot() { return { stem: 'stash_' + ++stems }; },
    creates: () => creates,
  };
}

test('stock dialog yields one guarded request for an already delivered exact native backpack',
  { skip: !stockAvailable && 'Pinned Anomaly source unavailable' }, async () => {
    const root = mkdtempSync(join(resolve('.'),'.zonem-stash-placement-'));
    const f = worldFixture();
    let lua,bridge;
    try {
      assert.throws(() => stashPlacementOverlay(),/disposable/);
      const overlay = stashPlacementOverlay({ disposable: true });
      lua = await luaGame(overlay,f.scope,f.backpackId);
      const nativeId = { actorNativeId: 0,bagNativeId: 21,nativeName: 'stock_backpack_21' };
      const binding = { ...f.scope,...nativeId,backpackId: f.backpackId,revision: 0 };
      let saves=0,exclusive=true;
      const owner = {
        async retire(cmd) {
          assert(placement.holds(f.backpackId));
          lua.ctx.op = cmd.operationId;
          lua.ctx.request = cmd.request;
          await lua.doString('do_release(op,request); finish_retirement()');
          return 'pending';
        },
        async observe(cmd) {
          return await lua.doString('return observed()') === 'retired' ? { ...cmd,status: 'retired' } : undefined;
        },
        async checkpoint() { return { stem: 'actor_' + ++saves }; },
      };
      const placement = openStashPlacement(f.db,{
        enabled: true,disposable: true,worldId: f.scope.worldId,ownerFor: () => owner,exclusive: () => exclusive,
      });
      assert.equal(placement.registerProjection(owner,binding),false);
      assert.equal(f.db.prepare('SELECT count(*) AS n FROM inventory_items').get().n,0);
      f.inventory.grant(f.scope.characterId,f.backpackId,lotShape);
      const delivery = f.world.liveInventory(f.scope.characterId,f.scope.run);
      assert.deepEqual(delivery.next(),[{ id: f.backpackId,...lotShape }]);
      assert.equal(placement.registerProjection(owner,binding),false);
      delivery.acknowledge([f.backpackId]);
      assert.equal(placement.registerProjection({},binding),false);
      assert.equal(placement.registerProjection(owner,binding),true);
      const host = worker();
      const stashes = placement.openAuthority(f.db,{ enabled: true,worldId: f.scope.worldId,
        liveSession: () => f.live,placement: () => pose,reachable: () => true,workerFor: () => host,
        canSpend: () => true });
      const payload = { request,backpackId: f.backpackId,revision: 0 };
      await assert.rejects(stashes.place({},payload),{ code: 'STASH_BACKPACK_UNAVAILABLE' });
      bridge = openStashPlacementBridge({ disposable: true,journalPath: join(root,'bridge.sqlite'),
        resolveCustody: placement.resolveCustody });
      const stash = bridge.stash;
      const { worldId,characterId,level,generation } = f.scope;
      stash.session({ worldId,characterId,level,generation });
      let seq=0;
      async function exchange() {
        lua.ctx.frameHeader = f.scope.generation + ' ' + (++seq) + ' 1 wpn_pm 8 32';
        lua.ctx.sceneFrame = [f.scope.generation + ' 0 0 0 0',...stash.rows(),'END',''].join('\n');
        await lua.doString('frame()');
        const msg = { type: 'scene',seq };
        stash.attach(lua.ctx.output,msg,10000,true);
        return msg.stash;
      }
      await exchange();
      exclusive=false;
      assert.equal(await placement.resolveCustody({ ...f.scope,...nativeId,request }),undefined);
      exclusive=true;
      assert.equal(await placement.resolveCustody({ ...f.scope,...nativeId,bagNativeId: 22,request }),undefined);
      await lua.doString('click(21)');
      assert.equal(await exchange(),undefined);
      for (let i=0;i<32 && !stash.rows().some((row) => row.startsWith('stash-arm '));i++) await setImmediate();
      assert.equal(await lua.doString('return stats()'),'0 1 true');
      assert.equal(saves,2);
      assert.equal(f.inventory.depletion.hasConsumption(f.backpackId),false);
      assert.deepEqual(await exchange(),payload,JSON.stringify({ rows: stash.rows(),native: lua.ctx.output }));
      await assert.rejects(stashes.place({}, { ...payload,request: 'forged' }),{ code: 'STASH_BACKPACK_UNAVAILABLE' });
      const placed = await stashes.place({},payload);
      assert.equal(host.creates(),1);
      assert.deepEqual(await stashes.place({},payload),placed);
      assert.equal(host.creates(),1);
      assert.equal(f.inventory.depletion.hasConsumption(f.backpackId),true);
      assert.equal(f.db.prepare('SELECT count(*) AS n FROM inventory_items').get().n,1);
      assert(stash.receive({ type: 'stash-result',request,ok: true,...placed }));
      await exchange();
      assert.equal(await lua.doString('return stats()'),'1 1 true');
    } finally {
      await bridge?.close();
      lua?.global.close();
      f.db.close();
      rmSync(root,{ recursive: true,force: true,maxRetries: 3 });
    }
  });

test('a proved retirement survives loss of the first native arm and resumes from the bridge journal', async () => {
  const root = mkdtempSync(join(resolve('.'),'.zonem-stash-placement-replay-'));
  const { db,scope,backpackId } = worldFixture();
  const journalPath = join(root,'bridge.sqlite');
  let bridge,newBridge;
  try {
    let begin,complete;
    const started = new Promise((fn) => { begin=fn; });
    const release = new Promise((fn) => { complete=fn; });
    bridge = openStashPlacementBridge({ disposable: true,journalPath,async resolveCustody(evidence) {
      begin();
      await release;
      return { ...evidence,backpackId,revision: 0,section: 'itm_backpack',count: 1,exclusive: true };
    } });
    bridge.stash.session(scope);
    bridge.stash.attach('header\nstash-intent ' + request + ' 0 21 stock_backpack_21\nEND\n',{ seq: 1 },10000,true);
    await started;
    bridge.stash.reset();
    complete();
    await bridge.close();
    newBridge = openStashPlacementBridge({ disposable: true,journalPath,
      resolveCustody: () => { throw Error('Must resume the committed proof'); } });
    newBridge.stash.session({ ...scope,generation: randomUUID() });
    assert(newBridge.stash.rows().includes('stash-resume ' + request + ' ' + backpackId + ' 0'));
    const outgoing = { type: 'scene',seq: 1 };
    newBridge.stash.attach('header\nstash-payload ' + request + ' ' + backpackId + ' 0\nEND\n',outgoing,10000,true);
    assert.deepEqual(outgoing.stash,{ request,backpackId,revision: 0 });
  } finally {
    await newBridge?.close();
    await bridge?.close();
    db.close();
    rmSync(root,{ recursive: true,force: true,maxRetries: 3 });
  }
});
