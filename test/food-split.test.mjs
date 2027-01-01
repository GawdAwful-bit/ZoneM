import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openFoodSplitLedger, parseFoodSplitEvidence, verifyFoodSplitTransition } from '../harness/food-split-ledger.mjs';
import { stockRoots } from '../harness/food-sections.mjs';
import { verifyFoodSplitStock } from '../harness/food-split-live.mjs';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';

function scope(boot, serial) {
  return { epoch: String(boot).repeat(29), lease: String(boot).repeat(32), serial };
}
function bag(boot, serial, counts, absent = null) {
  return { ...scope(boot, serial), owner: 6, total: counts.reduce((a, b) => a + b[1], 0),
    items: counts.map(([id, uses]) => ({ id, name: 'mre' + id, uses, onlineOwner: 6, alifeOwner: 6 })), absent };
}

test('parses only scoped complete native ownership and use observations', () => {
  const { epoch, lease, serial } = scope(1, 2);
  const raw = `FOODSPLIT1 ${epoch} ${lease} ${serial}\nBAG 6 2 3\nMRE 26 mre26 2 6 6\nMRE 51 mre51 1 6 6\nABSENT -\nEND\n`;
  assert.deepEqual(parseFoodSplitEvidence(raw, scope(1, 2)), bag(1, 2, [[26, 2], [51, 1]]));
  assert.equal(parseFoodSplitEvidence(raw, scope(2, 2)), undefined);
  assert.equal(parseFoodSplitEvidence(raw, scope(1, 9)), undefined);
  assert.equal(parseFoodSplitEvidence(raw.slice(0, -4), scope(1, 2)), undefined);
  for (const invalid of [raw.replace('mre51 1 6 6', 'mre51 1 6 8'), raw.replace('MRE 51', 'MRE 26'),
    raw.replace('BAG 6 2 3', 'BAG 6 2 2'), raw.replace('ABSENT -', 'ABSENT 51')]) {
    assert.throws(() => parseFoodSplitEvidence(invalid, scope(1, 2)), /ownership|total/);
  }
});

test('split, combine and cold restore reject changed identity, duplication and missing release', () => {
  const original = bag(1, 2, [[26, 3]]);
  const split = bag(1, 3, [[26, 2], [51, 1]]);
  verifyFoodSplitTransition('split', original, split);
  assert.throws(() => verifyFoodSplitTransition('split', original, bag(1, 3, [[27, 2], [51, 1]])), /original ID/);
  assert.throws(() => verifyFoodSplitTransition('split', original, bag(1, 3, [[26, 3], [51, 1]])), /conserve/);
  assert.throws(() => verifyFoodSplitTransition('restore-split', split, bag(2, 1, [[26, 2], [52, 1]])), /Cold restore/);
  assert.throws(() => verifyFoodSplitTransition('restore-split', split, { ...split, serial: 5 }), /Cold restore/);
  const cold = bag(2, 1, [[26, 2], [51, 1]]);
  verifyFoodSplitTransition('restore-split', split, cold);
  verifyFoodSplitTransition('combine', cold, bag(2, 2, [[26, 3]], 51));
  assert.throws(() => verifyFoodSplitTransition('combine', cold, bag(2, 2, [[51, 3]], 26)), /retain the target/);
  assert.throws(() => verifyFoodSplitTransition('combine', cold, bag(2, 2, [[26, 3]])), /both registries/);
});

test('private owner retains one MRE lot through database reopen, failed writes and receipt replay', t => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-food-split-'));
  const path = join(root, 'food.sqlite');
  let db = new DatabaseSync(path);
  t.after(() => { db?.close(); rmSync(root, { recursive: true, force: true }); });
  let world = openWorld(db), ledger = openFoodSplitLedger(db);
  const owner = world.character('owner').id, rival = world.character('rival').id;
  const lot = 'one-private-mre';
  world.checkpoint([{ characterId: owner, pose: { id: 'owner', ...cordonSpawn(0) } },
    { characterId: rival, pose: { id: 'rival', ...cordonSpawn(1) } }]);
  const baseline = bag(1, 1, []), seed = bag(1, 2, [[26, 3]]), split = bag(1, 3, [[26, 2], [51, 1]]);
  const coldSplit = bag(2, 1, [[26, 2], [51, 1]]), combined = bag(2, 2, [[26, 3]], 51);
  const coldCombined = bag(3, 1, [[26, 3]], 51);
  ledger.initialize(owner, lot, baseline);
  assert.throws(() => ledger.record(rival, lot, 'seed', baseline, seed), /another character/);
  assert.throws(() => ledger.record(owner, lot, 'split', seed, split), /out of order/);
  assert.deepEqual(ledger.record(owner, lot, 'seed', baseline, seed), { stage: 1, replayed: false });
  db.exec(`CREATE TRIGGER force_failed_advance BEFORE UPDATE ON food_split_fixture BEGIN
    SELECT RAISE(ABORT,'test interruption'); END;`);
  assert.throws(() => ledger.record(owner, lot, 'split', seed, split), /test interruption/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM food_split_evidence').get().n, 1);
  assert.deepEqual(ledger.state(owner, lot), { stage: 1, evidence: seed });
  db.exec('DROP TRIGGER force_failed_advance');
  ledger.record(owner, lot, 'split', seed, split);
  db.close();
  db = new DatabaseSync(path);
  world = openWorld(db);
  ledger = openFoodSplitLedger(db);
  assert.equal(world.character('owner').id, owner);
  assert.deepEqual(ledger.expect(owner, lot, 'restore-split'), split);
  ledger.record(owner, lot, 'restore-split', split, coldSplit);
  ledger.record(owner, lot, 'combine', coldSplit, combined);
  ledger.record(owner, lot, 'restore-combined', combined, coldCombined);
  assert.deepEqual(ledger.record(owner, lot, 'combine', coldSplit, combined), { stage: 4, replayed: true });
  assert.throws(() => ledger.record(owner, lot, 'combine', coldSplit, { ...combined, serial: 3 }), /Conflicting/);
  assert.equal(ledger.state(owner, lot).evidence.total, 3);
  assert.equal(db.prepare('SELECT count(*) AS n FROM food_split_fixture').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM food_split_evidence').get().n, 5);
});

test('pinned native sidecar dispatches the real Lua split and drag callbacks and waits for both registries', {
  skip: !existsSync(stockRoots.configs) && !existsSync(stockRoots.scripts) && 'private stock extraction unavailable',
}, async () => {
  await verifyFoodSplitStock();
  const lua = await Lua.create();
  try {
    Object.assign(lua.ctx, {
      probe: readFileSync(new URL('../harness/food-split-native.script', import.meta.url), 'utf8'),
      binder: readFileSync(join(stockRoots.scripts, 'bind_item.script'), 'latin1'),
      menu: readFileSync(join(stockRoots.scripts, 'actor_menu_inventory.script'), 'latin1'),
    });
    await lua.doString(String.raw`
      local files, inventory, online, server, now = {}, {}, {}, {}, 0
      local hooks, next_id, released, sounds = {}, 26, false, 0
      local actor = {afterFirstUpdate=true, id=function() return 6 end, alive=function() return true end}
      actor.iterate_inventory=function(_, fn, ctx)
        for _, item in pairs(inventory) do if fn(ctx,item) then return end end
      end
      db={actor=actor}; AC_ID=6; EDDListType={iActorBag=2}
      function RegisterScriptCallback(name, fn)
        hooks[name]=hooks[name] or {}; table.insert(hooks[name], fn)
      end
      function SendScriptCallback(name, ...)
        for _, fn in ipairs(hooks[name] or {}) do fn(...) end
      end
      function getFS() return {update_path=function(_, _, leaf) return leaf end} end
      io.open=function(path, access)
        if access=='rb' and not files[path] then return end
        if access=='wb' then files[path]='' end
        return {read=function(_, n) return files[path]:sub(1,n) end,
          write=function(_, ...) files[path]=files[path]..table.concat({...}); return true end,
          close=function() return true end}
      end
      function time_global() return now end
      function device() return {precache_frame=0,is_paused=function() return false end} end
      function printf(...) error(string.format(...)) end
      function printdbg() end
      local server_actor={id=6}
      function alife() return {object=function(_, id) return id==6 and server_actor or server[id] end,
        get_children=function(_, owner) assert(owner==server_actor); return next,server,nil end} end
      function alife_object(id) return server[id] end
      function IsItem(kind) return kind=='multiuse' end
      function alife_create_item(section, owner, config)
        assert(section=='mre' and owner==actor)
        local id, uses=next_id, config.uses
        next_id=next_id+25
        local name=function() return 'mre'..id end
        local item={id=function() return id end, name=name, parent=function() return actor end,
          section=function() return section end, get_remaining_uses=function() return uses end,
          get_max_uses=function() return 3 end, set_remaining_uses=function(_, n) uses=n end}
        local se={id=id,parent_id=6,name=name,section_name=function() return section end}
        inventory[id],online[id],server[id]=item,item,se
        return se
      end
      function alife_release(se)
        assert(se.id==51 and not released)
        inventory[se.id],server[se.id],released=nil,nil,true
      end
      itms_manager={play_item_sound=function() sounds=sounds+1 end}
      level={name=function() return 'l01_escape' end,object_by_id=function(id) return online[id] end}
      game={translate_string=function(key) return key end}
      function system_ini() return {r_string=function(_, _, key)
        return ({class='II_FOOD',script_binding='bind_item.bind',use1_action_functor='bind_item.func_separate'})[key]
      end,r_u32=function() return 3 end,r_bool=function() return true end} end
      bind_item=setmetatable({}, {__index=_G})
      bind_item.class=function(name) return function() bind_item[name]={} end end
      setfenv(assert(loadstring(binder)),bind_item)(); bind_item.on_game_start()
      actor_menu_inventory=setmetatable({}, {__index=_G})
      setfenv(assert(loadstring(menu)),actor_menu_inventory)()
      local function boot(mode, n)
        hooks.actor_on_update, hooks.on_game_load, hooks.actor_on_net_destroy=nil,nil,nil
        local epoch, lease=string.rep(n,29),string.rep(n,32)
        files['zonem/food-split.flag']='FOODSPLIT1 '..epoch..' '..lease..' '..mode..'\n'
        files['zonem/worker-epoch.txt']=epoch..'\n'
        files['zonem/worker-level.txt']='l01_escape\n'
        files['zonem/food-split.in'],files['zonem/food-split.out']=nil,nil
        assert(loadstring(probe))(); on_game_start()
        return function(serial, op, arg)
          files['zonem/food-split.in']='FOODSPLIT1 '..epoch..' '..lease..' '..serial..' '..op..' '..arg..'\n'
        end
      end
      local function advance(ms) now=now+ms; SendScriptCallback('actor_on_update') end
      local function observe(serial, op, arg)
        send(serial,op,arg); advance(1); advance(1); advance(1500)
        return files['zonem/food-split.out']
      end
      send=boot('fresh','1')
      local extra={id=90,parent_id=6,section_name=function() return 'mre' end}
      server[90]=extra
      assert(observe(1,'sample','-')==nil)
      server[90]=nil; advance(1); advance(1500)
      assert(files['zonem/food-split.out']:match('BAG 6 0 0'))
      assert(observe(2,'seed','1'):match('MRE 26 mre26 3 6 6'))
      assert(observe(3,'split','2'):match('MRE 26 mre26 2 6 6\nMRE 51 mre51 1 6 6'))
      advance(5000); assert(next_id==76)
      send=boot('combine','2')
      assert(observe(1,'sample','-'):match('BAG 6 2 3'))
      send(2,'combine','1'); advance(1); advance(1); advance(1500)
      assert(released and sounds==1 and not files['zonem/food-split.out']:match('ABSENT 51'))
      online[51]=nil; advance(1); advance(1500)
      assert(files['zonem/food-split.out']:match('MRE 26 mre26 3 6 6\nABSENT 51'))
      send=boot('read','3')
      assert(observe(1,'sample','51'):match('BAG 6 1 3'))
      SendScriptCallback('on_game_load')
      send(2,'combine','1'); advance(1500); assert(sounds==1 and next_id==76)
    `);
  } finally { lua.global.close(); }
});
