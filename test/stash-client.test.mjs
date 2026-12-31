import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { armStashClient, parseStashClientReport, stageDisposableStashClient, stashClientOverlay,
  stashSceneIntent, unstageDisposableStashClient } from '../harness/stash-client.mjs';
import { createScene } from '../src/scene.mjs';
import { createStashScene } from '../src/stash-scene.mjs';

const run = '1'.repeat(32);
const level = 'l01_escape';
const report = `STASHCLIENT1 ${run}\nINTERCEPTED ${level} 0 21 itm_backpack_21\nEND\n`;
const stockPath = new URL('../.local/unpacker/scripts/scripts/item_backpack.script', import.meta.url);
const stock = existsSync(stockPath) ? readFileSync(stockPath) : undefined;
const needsStock = { skip: !stock && 'Pinned extracted Anomaly script is unavailable' };

function temp(t) {
  const workspace = resolve('.');
  const root = mkdtempSync(join(workspace, '.zonem-stash-client-'));
  assert.equal(dirname(root), workspace);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('the verified overlay inserts one pre-spawn branch and preserves all original stock bytes', needsStock, () => {
  const patch = stashClientOverlay(stock).get('item_backpack.script').toString('latin1');
  const injected = /^\tif zonem_stash_client and .*intercept\(self\) then return end\r?\n/m;
  assert.match(patch, injected);
  assert.equal(patch.replace(injected, ''), stock.toString('latin1'));
  assert.ok(patch.indexOf('intercept(self)') < patch.indexOf('local se_obj = alife_create', patch.indexOf('function UICreateStash:OnAccept()')));
  assert.throws(() => stashClientOverlay('not stock'), /verified Anomaly/);
});

test('staging is opt-in, refuses conflicting scripts and cleanup preserves independently edited bytes', needsStock, (t) => {
  const game = temp(t);
  writeFileSync(join(game, 'fsgame.ltx'), 'fixture');
  mkdirSync(join(game, 'db'));
  assert.throws(() => stageDisposableStashClient(game), /disposable/);
  const paths = ['item_backpack.script', 'zonem_stash_client.script'].map((file) => join(game, 'gamedata/scripts', file));
  const clean = stageDisposableStashClient(game, { disposable: true });
  assert.ok(paths.every(existsSync));
  assert.throws(() => stageDisposableStashClient(game, { disposable: true }), /overwrite/);
  clean();
  assert.ok(paths.every((path) => !existsSync(path)));
  stageDisposableStashClient(game, { disposable: true });
  writeFileSync(paths[0], 'independent edit');
  unstageDisposableStashClient(game, { disposable: true });
  assert.equal(readFileSync(paths[0], 'utf8'), 'independent edit');
  assert.equal(existsSync(paths[1]), false);
});

test('the mailbox requires an exact run and removes only its arm file', async (t) => {
  const root = temp(t);
  const path = join(root, 'stash-client.request');
  const response = join(root, `stash-client-${run}.txt`);
  const arm = armStashClient(root, { disposable: true, run });
  assert.throws(() => armStashClient(root, { disposable: true }), /EEXIST/);
  const pending = arm.wait();
  writeFileSync(response, report);
  assert.deepEqual(await pending, parseStashClientReport(report, run));
  arm.close();
  assert.equal(existsSync(path), false);
  assert.equal(readFileSync(response, 'utf8'), report);
  assert.throws(() => armStashClient(root, { disposable: true, run }), /already exists/);
  assert.throws(() => parseStashClientReport(report, '2'.repeat(32)), /generation/);
  assert.throws(() => parseStashClientReport(report.replace('0 21', '21 21'), run), /evidence/);
  const other = armStashClient(root, { disposable: true });
  writeFileSync(path, 'someone else');
  await assert.rejects(other.wait(), /disarmed/);
  other.close();
  assert.equal(readFileSync(path, 'utf8'), 'someone else');
});

test('the actual accept handler follows stock when unarmed and suppresses both native mutations when armed', needsStock, async () => {
  const overlay = stashClientOverlay(stock);
  const source = overlay.get('item_backpack.script').toString('latin1');
  const accept = source.slice(source.indexOf('function UICreateStash:OnAccept()'), source.indexOf('function UICreateStash:OnKeyboard'));
  const lua = await Lua.create();
  try {
    lua.ctx.run = run;
    lua.ctx.accept = accept;
    lua.ctx.hook = overlay.get('zonem_stash_client.script').toString('utf8');
    await lua.doString(`
      local callbacks, files = {}, {}
      local arm = 'zonem/stash-client.request'
      local output = 'zonem/stash-client-'..run..'.txt'
      local bag={id=function() return 21 end,section=function() return 'itm_backpack' end,
        name=function() return 'itm_backpack_21' end}
      local entity={parent_id=0,section_name=bag.section,name=bag.name}
      local actor={alive=function() return true end,id=function() return 0 end,position=function() return {} end,
        level_vertex_id=function() return 7 end,game_vertex_id=function() return 12 end,
        iterate_inventory=function(_,fn) fn(nil,bag) end}
      db={actor=actor}
      bag.parent=function() return actor end
      function alife() return true end
      function alife_object() return entity end
      function vector() return {set=function(_,pos) return pos end} end
      function getFS() return {update_path=function(_,name,path) return path end} end
      function RegisterScriptCallback(name,fn) callbacks[name]=fn end
      io.open=function(path,mode)
        if mode=='rb' and not files[path] then return end
        return {read=function() return files[path] end,close=function() return true end,
          write=function(_,...) files[path]=table.concat({...}); return true end}
      end
      local created,released,closed,spots = 0,0,0,0
      level={name=function() return 'l01_escape' end, object_by_id=function(id) if id==21 then return bag end end,
        map_add_object_spot_ser=function() spots=spots+1 end,
        iterate_nearest=function() end}
      function alife_create() created=created+1; return {id=55} end
      function alife_release_id(id) assert(id==21); released=released+1 end
      function SendScriptCallback() end
      game={translate_string=function(x) return x end}
      actor_menu={set_msg=function() end}
      local storage={}
      alife_storage_manager={get_state=function() return storage end}
      UICreateStash={ id=21, section='itm_backpack', input={GetText=function() return 'fixture' end},
        Close=function() closed=closed+1 end }
      assert(loadstring(hook))()
      zonem_stash_client={intercept=intercept}
      on_game_start()
      assert(loadstring(accept))()
      UICreateStash:OnAccept()
      assert(created==1 and released==1 and spots==1 and closed==1)
      files[arm]='STASHCLIENT1 '..run..'\\n'
      UICreateStash:OnAccept()
      assert(created==1 and released==1 and spots==1 and closed==2 and not files[output])
      UICreateStash:OnAccept()
      callbacks.actor_on_update()
      assert(files[output]=='STASHCLIENT1 '..run..'\\nINTERCEPTED l01_escape 0 21 itm_backpack_21\\nEND\\n')
      assert(created==1 and released==1 and spots==1)
      local changed=string.rep('2',32)
      files[arm]='STASHCLIENT1 '..changed..'\\n'
      UICreateStash:OnAccept()
      entity.parent_id=33
      callbacks.actor_on_update()
      assert(files['zonem/stash-client-'..changed..'.txt']:match('DENIED native%-state%-changed'))
      assert(created==1 and released==1)
      entity.parent_id=0
      local changed_boxes=string.rep('3',32)
      files[arm]='STASHCLIENT1 '..changed_boxes..'\\n'
      UICreateStash:OnAccept()
      level.iterate_nearest=function(_,_,fn) fn({section=function() return 'inv_backpack' end,id=function() return 55 end}) end
      callbacks.actor_on_update()
      assert(files['zonem/stash-client-'..changed_boxes..'.txt']:match('DENIED native%-state%-changed'))
      assert(created==1 and released==1)
      files[arm]=nil
      UICreateStash:OnAccept()
      assert(created==2 and released==2)
    `);
  } finally { lua.global.close(); }
});

test('local interception cannot produce a scene request without matching independently supplied custody', async () => {
  const evidence = parseStashClientReport(report, run);
  const backpackId = randomUUID();
  const custody = { ...evidence, backpackId, revision: 3, exclusive: true };
  assert.throws(() => stashSceneIntent(evidence), /custody/);
  assert.throws(() => stashSceneIntent(evidence, { ...custody, nativeName: 'another_backpack' }), /custody/);
  const stash = stashSceneIntent(evidence, custody);
  assert.deepEqual(stash, { request: run, backpackId, revision: 3 });
  const worldId = 'f'.repeat(32);
  const pose = { level, id: 'alpha', x: 0, y: 0, z: 0 };
  const handle = {};
  const characterId = randomUUID();
  const adapter = createStashScene({ enabled: true, worldId, liveSession: (session) =>
    session === handle && { active: true, characterId, pose }, stashes: {
    async place(session, input) {
      assert.equal(session, handle);
      assert.deepEqual(input, stash);
      return { container: { worldId, level, containerId: randomUUID(), revision: 0 }, position: pose };
    },
  } });
  const message = { type: 'scene', inventory: { weapon: 'wpn_pm', loaded: 8, reserve: 0, hp: 1 }, actions: [], stash };
  const result = await adapter.dispatch(handle, message, createScene().update(pose, message, 1));
  assert.equal(result.ok, true);
  assert.equal(result.request, run);
  await adapter.close();
});

test('production adapter binds stock buttons before GUI creation and emits only approved placement', needsStock, async () => {
  const lua = await Lua.create();
  try {
    const source = stock.toString('latin1');
    const slice = (start, end) => source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
    lua.ctx.handlers = [
      'UICreateStash = {}',
      slice('function UICreateStash:InitCallBacks()', 'function UICreateStash:Reset'),
      slice('function UICreateStash:OnAccept()', 'function UICreateStash:OnKeyboard'),
      slice('function actor_on_item_use(obj)', 'function actor_on_item_take_from_box'),
      'item_backpack={UICreateStash=UICreateStash,actor_on_item_use=actor_on_item_use}',
    ].join('\n');
    lua.ctx.adapter = readFileSync(new URL('../client/gamedata/scripts/zonem_stash.script',import.meta.url),'utf8');
    await lua.doString(String.raw`
      assert(loadstring(handlers))()
      assert(loadstring(adapter))()
      local events, observations, statuses = {}, {}, {}
      local spawned, released, closed, spots, messages = 0,0,0,0,0
      local owner, native, online, member, managed, connected = 0,true,true,true,false,true
      local epoch, map, seq = "first","l01_escape",0
      local world = string.rep("1",32)
      local character = "145fdb8b-d81d-4aba-965a-031a9507be3c"
      local lot = "145fdb8b-d81d-4aba-965a-031a9507be3e"
      local stable = "145fdb8b-d81d-4aba-965a-031a9507be3f"
      local bag={id=function() return 21 end,section=function() return "itm_backpack" end,
        name=function() return "itm_backpack_21" end,parent=function() return {id=function() return owner end} end}
      local se={parent_id=0,section_name=bag.section,name=bag.name}
      local sim={object=function(_,id) if id == 21 and native then return se end end}
      function alife() return sim end
      local actor={id=function() return 0 end,alive=function() return true end,position=function() return {} end,
        get_current_holder=function() return nil end,item_in_slot=function() return nil end,
        level_vertex_id=function() return 7 end,game_vertex_id=function() return 12 end,
        iterate_inventory=function(_,fn) if member then fn(nil,bag) end end}
      db={actor=actor}
      level={name=function() return map end,map_add_object_spot_ser=function() spots=spots+1 end,
        object_by_id=function(id) if id == 21 and online then return bag end end}
      function RegisterScriptCallback(name,fn)
        events[name] = events[name] or {}
        events[name][fn] = true
      end
      function UnregisterScriptCallback(name,fn) events[name][fn] = nil end
      function SendScriptCallback(name,...)
        for fn in pairs(events[name] or {}) do fn(...) end
      end
      RegisterScriptCallback("actor_on_item_use", item_backpack.actor_on_item_use)
      function alife_create() spawned=spawned+1;return {id=55} end
      function alife_release_id(id) assert(id==21);released=released+1 end
      actor_menu={set_msg=function() messages=messages+1 end}
      game={translate_string=function(x) return x end}
      local storage={}
      alife_storage_manager={get_state=function() return storage end}
      local bindings={}
      ui_events={BUTTON_CLICKED=1}
      local gui=setmetatable({section="itm_backpack",id=21,input={GetText=function() return "fixture" end},
        Close=function() closed=closed+1 end,
        AddCallback=function(_,key,event,cb) assert(event==1);bindings[key]=cb end},{__index=UICreateStash})
      local opts={
        managed=function() return managed end,
        session=function() if connected then return {generation=epoch,worldId=world,characterId=character} end end,
        request_id=function() seq=seq+1;return "request-"..seq end,
        on_intent=function(record) observations[#observations+1]=record end,
        on_status=function(status) statuses[#statuses+1]=status end,
      }
      item_backpack.GUI=gui
      assert(install(opts)==nil)
      item_backpack.GUI=nil
      local ctl=assert(install(opts))
      gui:InitCallBacks()
      bindings.btn_ok(gui)
      assert(spawned==1 and released==1 and spots==1 and closed==1 and messages==1)
      managed=true
      connected=false
      bindings.btn_ok(gui)
      assert(spawned==1 and closed==2 and #observations==0 and statuses[#statuses]=="unavailable")
      connected=true
      owner=44
      bindings.btn_ok(gui)
      assert(#observations==0 and closed==3)
      owner=0
      bindings.btn_ok(gui)
      bindings.btn_ok(gui)
      assert(#observations==1 and closed==5 and spots==1 and messages==1 and released==1)
      assert(observations[1].bagNativeId==21 and observations[1].nativeName=="itm_backpack_21")
      assert(not ctl.payload())
      local custody=ctl.intent()
      custody.exclusive,custody.backpackId,custody.revision=true,lot,7
      assert(not ctl.arm(custody))
      native=false
      assert(not ctl.arm(custody))
      online=false
      assert(not ctl.arm(custody))
      member=false
      custody.nativeName="forged"
      assert(not ctl.arm(custody))
      custody.nativeName="itm_backpack_21"
      assert(ctl.arm(custody))
      local intent=ctl.payload()
      assert(intent.request=="request-1" and intent.backpackId==lot and intent.revision==7 and intent.bagNativeId==nil)
      intent.request="mutated"
      assert(ctl.payload().request=="request-1")
      local trigger={section=function() return "itm_actor_backpack" end}
      SendScriptCallback("actor_on_item_use",trigger)
      assert(statuses[#statuses]=="quick_release_unavailable" and messages==1)
      local result={type="stash-result",request="request-1",ok=true,
        container={worldId=world,level=map,containerId=stable,revision=0},position={level=map,x=1,y=2,z=3}}
      assert(ctl.receive("stale",result)==nil)
      assert(ctl.receive(epoch,{type="stash-result",request="unrelated",ok=true})==nil)
      assert(ctl.receive(epoch,{type="stash-result",request="request-1",ok=false,code="STASH_WORKER_TIMEOUT"})==false)
      assert(ctl.payload().request=="request-1" and statuses[#statuses]=="unconfirmed")
      result.container.worldId=string.rep("2",32)
      assert(ctl.receive(epoch,result)==nil)
      result.container.worldId=world
      result.position.x=math.huge
      assert(ctl.receive(epoch,result)==nil)
      result.position.x=1
      SendScriptCallback("actor_on_net_destroy")
      epoch="reconnected"
      assert(not ctl.payload())
      custody.characterId=lot
      assert(not ctl.resume(custody))
      custody.characterId=character
      assert(ctl.resume(custody))
      assert(ctl.payload().request=="request-1" and not ctl.receive("first",result))
      local approved=ctl.receive(epoch,result)
      assert(approved.container.containerId==stable and statuses[#statuses]=="placed")
      assert(not ctl.payload() and not ctl.receive(epoch,result))
      assert(spawned==1 and released==1 and spots==1 and messages==1)
      native,online,member=true,true,true
      bindings.btn_ok(gui)
      assert(ctl.intent().request=="request-2")
      epoch="second"
      assert(not ctl.intent() and not ctl.payload())
      SendScriptCallback("actor_on_net_destroy")
      bindings.btn_ok(gui)
      assert(ctl.intent().generation=="second")
      SendScriptCallback("on_game_load")
      assert(not ctl.intent())
      managed=false
      SendScriptCallback("actor_on_item_use",trigger)
      assert(messages==2)
    `);
  } finally { lua.global.close(); }
});
