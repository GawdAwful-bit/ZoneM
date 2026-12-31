import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { parseStashReport, runStashProbe, stageDisposableStashProbe, stashOverlay } from '../harness/stash-probe.mjs';

const stockPath = new URL('../.local/unpacker/scripts/scripts/item_backpack.script', import.meta.url);
const script = readFileSync(new URL('../harness/stash-probe.script', import.meta.url), 'utf8');
const evidence = [
  'STASH1 run-1 1 l01_escape',
  'FIXTURE 12 bandage',
  'PLACED named 13 11 l01_escape 7 19',
  'MENU lua_stock 13',
  'MOVED deposit 13 12 bandage',
  'CONTENTS named 13 12 bandage 1',
  'MOVED withdraw 13 12 bandage',
  'ABSENT 13 12 1',
  'TRIGGER 15 14',
  'PLACED equipped 16 14 l01_escape 7 19',
  'CONTENTS equipped 16 12 bandage 2',
  'RESULT passed',
  'END',
  '',
].join('\n');

test('stash evidence requires the same item, menu box, actor and connection run', () => {
  const result = parseStashReport(evidence, 'run-1');
  assert.equal(result.named.nativeId, 13);
  assert.equal(result.withdrawal.itemNativeId, 12);
  assert.equal(result.equipped.contents.onlineEntries, 2);
  assert.throws(() => parseStashReport(evidence, 'run-2'), /generation/);
  assert.throws(() => parseStashReport(evidence.replace('MOVED withdraw 13', 'MOVED withdraw 16'), 'run-1'), /move/);
  assert.throws(() => parseStashReport(evidence.replace('ABSENT 13 12 1', 'ABSENT 13 12 2'), 'run-1'), /ownership/);
  assert.throws(() => parseStashReport(evidence.replace('RESULT passed', 'RESULT timeout_menu'), 'run-1'), /timeout_menu/);
  assert.throws(() => parseStashReport(evidence.replace('END\n', ''), 'run-1'), /Incomplete/);
});

test('overlay refuses unverified stock scripts', () => {
  assert.throws(() => stashOverlay({ stock: Buffer.from('alife_release(backpack)') }), /verified Anomaly/);
});

test('pinned overlay adds exactly two hooks and preserves a preexisting loose script',
  { skip: !existsSync(stockPath) }, () => {
    const stock = readFileSync(stockPath);
    const overlay = stashOverlay({ stock });
    const patched = overlay.get('item_backpack.script').toString('latin1');
    assert.equal((patched.match(/zonem_stash_probe\.capture_placement/g) ?? []).length, 2);
    assert.equal(patched.replace(/^.*zonem_stash_probe\.capture_placement[^\n]*\n/gm, ''), stock.toString('latin1'));
    const root = mkdtempSync(join(process.cwd(), '.stash-overlay-test-'));
    const db = join(root, 'db');
    const fsgame = join(root, 'fsgame.ltx');
    const gamedata = join(root, 'gamedata');
    const scripts = join(gamedata, 'scripts');
    const loose = join(scripts, 'item_backpack.script');
    mkdirSync(db);
    writeFileSync(fsgame, '');
    try {
      assert.throws(() => stageDisposableStashProbe(root, { stock }), /designated disposable/);
      const cleanup = stageDisposableStashProbe(root, { disposable: true, stock });
      assert.deepEqual(readFileSync(loose), overlay.get('item_backpack.script'));
      cleanup();
      assert(!existsSync(loose));
      writeFileSync(loose, 'another script');
      assert.throws(() => stageDisposableStashProbe(root, { disposable: true, stock }), /overwrite/);
      assert.equal(readFileSync(loose, 'utf8'), 'another script');
      assert(!existsSync(join(scripts, 'zonem_stash_probe.script')));
    } finally {
      if (existsSync(loose)) unlinkSync(loose);
      if (existsSync(scripts)) rmdirSync(scripts);
      if (existsSync(gamedata)) rmdirSync(gamedata);
      unlinkSync(fsgame);
      rmdirSync(db);
      rmdirSync(root);
    }
  });

test('mailbox requires test.flag and accepts only the requested complete report', async () => {
  const root = mkdtempSync(join(process.cwd(), '.stash-mailbox-test-'));
  const flag = join(root, 'test.flag');
  const request = join(root, 'stash-probe.request');
  const report = join(root, 'stash-probe-run-1.txt');
  try {
    await assert.rejects(runStashProbe(root, { run: 'run-1' }), /test.flag/);
    writeFileSync(flag, '');
    const pending = runStashProbe(root, { run: 'run-1', timeout: 2_000 });
    assert.equal(readFileSync(request, 'utf8'), 'STASH1 run-1\n');
    await sleep(5);
    unlinkSync(request);
    writeFileSync(report, evidence);
    assert.equal((await pending).itemNativeId, 12);
    await assert.rejects(runStashProbe(root, { run: 'run-1' }), /already exists/);
  } finally {
    for (const file of [flag, request, report]) if (existsSync(file)) unlinkSync(file);
    rmdirSync(root);
  }
});

test('Lua probe drives stock endpoints and waits for native ownership and menu evidence', async () => {
  const lua = await Lua.create();
  try {
    await lua.doString(script);
    const raw = await lua.doString(String.raw`
      local scripts = {}
      local request = "zonem/stash-probe.request"
      local report = "zonem/stash-probe-run-1.txt"
      local files = {[request]="STASH1 run-1\n"}
      local clock, next_id, calls = 1, 10, {}
      local online, server, stashes = {}, {}, {}
      local function called(name)
          calls[name] = (calls[name] or 0) + 1
      end
      local pos = {x=0,y=0,z=0}
      local sim = {object=function(_, id) return server[id] end, level_name=function() return "l01_escape" end}
      alife = function() return sim end
      alife_storage_manager = {get_state=function() return {player_created_stashes=stashes} end}
      game_graph = function()
          return {valid_vertex_id=function() return true end, vertex=function()
              return {level_id=function() return 1 end}
          end}
      end
      clsid = {equ_backpack="bag"}
      IsInvbox = function(object, class) return (object and object:clsid() or class) == "box" end
      IsAmmo = function() return false end
      IsWeapon = IsAmmo
      level = {name=function() return "l01_escape" end, object_by_id=function(id) return online[id] end}
      time_global = function() return clock end
      getFS = function() return {update_path=function(_, _, path) return path end} end
      printf = function(...) error(string.format(...)) end
      io.open = function(path, mode)
          if mode == "rb" and files[path] == nil then return end
          return {
              read=function() return files[path] end,
              write=function(_, first, last) files[path] = first .. last; return true end,
              close=function() return true end,
          }
      end
      os.remove = nil
      os.rename = nil
      RegisterScriptCallback = function(name, fn)
          local list = scripts[name] or {}
          list[#list+1] = fn
          scripts[name] = list
      end
      function SendScriptCallback(name, ...)
          for _, fn in ipairs(scripts[name] or {}) do fn(...) end
      end
      local function create(id, section, class, owner)
          local se = {id=id,parent_id=owner or 65535,position=pos,m_game_vertex_id=7,m_level_vertex_id=19,
              name=function() return "native_" .. id end,
              section_name=function() return section end, clsid=function() return class end}
          local object = {id=function() return id end,section=se.section_name,name=se.name,clsid=se.clsid,
              position=function() return pos end,parent=function() return online[se.parent_id] end,
              condition=function() return 1 end,inv_box_closed_status=function() return false end,
              inv_box_can_take_status=function() return true end}
          local function iterate(_, fn, value)
              for parent, item in pairs(server) do
                  if item.parent_id == id and fn(value, online[parent]) then return end
              end
          end
          object.iterate_inventory, object.iterate_inventory_box = iterate, iterate
          object.is_inv_box_empty = function()
              for _, item in pairs(server) do if item.parent_id == id then return false end end
              return true
          end
          online[id],server[id] = object,se
          return object,se
      end
      local actor = create(1, "actor","actor")
      db = {actor=actor}
      actor.alive = function() return true end
      actor.get_current_holder = function() return nil end
      local equipped
      actor.item_in_slot = function(_, slot)
          assert(slot == 13)
          return online[equipped]
      end
      actor.move_to_slot = function(_, bag, slot, silent)
          assert(slot == 13 and silent)
          equipped = bag:id()
          called("equip")
      end
      alife_create_item = function(section, owner)
          called("seed")
          next_id = next_id + 1
          local class = section == "itm_backpack" and "bag" or "item"
          local _, se = create(next_id, section, class, owner:id())
          return se
      end
      local function menu(box)
          local gui = {mode="loot",npc_id=box:id(),shown=true,CC={}}
          function gui:IsShown() return self.shown end
          gui.CC.actor_bag = {GetCell_ID=function(_, id) return server[id].parent_id == 1 end}
          gui.CC.npc_bag = {GetCell_ID=function(_, id) return server[id].parent_id == box:id() end}
          function gui:Cond_Move(object, from)
              return self.CC[from]:GetCell_ID(object:id())
          end
          function gui:Action_Move(object, from)
              called("move")
              local se = server[object:id()]
              if from == "actor_bag" then
                  se.parent_id = box:id()
                  SendScriptCallback("actor_on_item_put_in_box", box, object)
              else
                  SendScriptCallback("actor_on_item_take_from_box", box, object)
                  local remove = {stash_id=box:id()}
                  hide_hud_inventory()
                  SendScriptCallback("actor_on_stash_remove", remove)
                  assert(remove.cancel == true)
                  se.parent_id = 1
              end
          end
          return gui
      end
      ui_inventory = {}
      hide_hud_inventory = function()
          if ui_inventory.GUI then ui_inventory.GUI.shown = false end
      end
      GetActorMenu = function() return {IsShown=function() return false end} end
      local function place(path, bag)
          next_id = next_id + 1
          local box, se = create(next_id, "inv_backpack", "box")
          box.use = function(self, who)
              assert(who == actor)
              called("use_box")
              ui_inventory.GUI = menu(self)
              SendScriptCallback("ActorMenu_on_before_init_mode", "loot", {}, box)
          end
          stashes[box:id()] = bag:section()
          assert(capture_placement(path, bag, se))
          SendScriptCallback("server_entity_on_unregister", server[bag:id()])
          online[bag:id()],server[bag:id()] = nil,nil
          if path == "named" then
              SendScriptCallback("actor_on_stash_create", {stash_id=box:id(),stash_section=bag:section()})
          else
              server[12].parent_id = box:id()
              server[15].parent_id = box:id()
          end
      end
      item_backpack = {}
      item_backpack.func_stash = function(bag)
          called("named_dialog")
          item_backpack.GUI = {id=bag:id(), IsShown=function() return true end, input={SetText=function() end},
              OnAccept=function() place("named", bag) end}
      end
      RegisterScriptCallback("actor_on_item_use", function(trigger)
          assert(trigger:section() == "itm_actor_backpack")
          called("equipped_use")
          place("equipped", online[equipped])
      end)
      on_game_start()
      SendScriptCallback("actor_on_update")
      assert(files[request] and calls.seed == nil)
      files["zonem/test.flag"] = ""
      for i=1,40 do
          clock = clock + 151
          SendScriptCallback("actor_on_update")
          if files[report] then break end
      end
      assert(calls.seed == 4 and calls.equip == 1 and calls.move == 2 and calls.equipped_use == 1)
      assert(calls.use_box == 1 and calls.named_dialog == 1)
      return files[report]
    `);
    const result = parseStashReport(raw, 'run-1');
    assert.equal(result.equipped.triggerNativeId, 15);
    assert.equal(raw, evidence);
  } finally {
    lua.global.close();
  }
});
