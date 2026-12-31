import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { compareInventory, inventoryCoverage, parseInventoryFrame, runSquadInventory } from '../harness/squad-inventory.mjs';

const tag = 'e'.repeat(32);
const source = readFileSync(new URL('../harness/squad-inventory.script', import.meta.url), 'utf8');
const frameText = [
  'squad-inventory-v1 ' + tag + ' 1 selected',
  's 12 group stalker_sim_squad_novice 50 l01_escape 2',
  'm 50 stalker_50 sim_default_stalker_1 1 2',
  'i 60 50 weapon_60 wpn_pm 1 weapon 0.95 0.97 7 8',
  'i 61 50 ammo_61 ammo_9x18_fmj 1 box 1 1 0 -',
  'm 51 stalker_51 sim_default_stalker_0 0 1',
  'i 62 51 ammo_62 ammo_12x70_buck 0 box 1 1 - -',
  'END', '',
].join('\n');

test('inventory frames bind globally unique IDs to exact owners and distinguish zero from unavailable rounds', () => {
  const sample = parseInventoryFrame(frameText, tag);
  assert.equal(sample.members[0].items[1].rounds, 0);
  assert.equal(sample.members[1].items[0].rounds, null);
  const coverage = inventoryCoverage(sample);
  assert.deepEqual(coverage, {
    members: 2, onlineMembers: 1, items: 3, onlineItems: 2, offlineItems: 1, runtimeBolts: 0, ammoBoxes: 2, weapons: 1,
    measuredRounds: 2, unavailableRounds: [62], onlineServerConditionDisagreements: [60], onlineServerRoundDisagreements: [60],
  });
  for (const broken of [
    frameText.slice(0, -1), frameText.replace('50 l01_escape', '49 l01_escape'),
    frameText.replace('i 60 50', 'i 60 51'), frameText.replace('i 62 51', 'i 61 51'),
    frameText.replace('i 62 51', 'i 51 51'), frameText.replace('0 box 1 1 - -', '0 box 1 1 0 -'),
    frameText.replace('1 box 1 1 0 -', '1 box 1 1 - -'), frameText.replace('1 weapon 0.95', '1 weapon NaN'),
    frameText.replace('1 weapon 0.95', '1 weapon 1.005'), frameText.replace('0.97 7 8', '0.97 65536 8'),
    frameText.replace('1 weapon 0.95', '0 weapon 0.95'), frameText.replace('0 box 1 1 - -', '0 box 1 0.9 - -'),
  ]) assert.equal(parseInventoryFrame(broken, tag), undefined);
  assert.equal(parseInventoryFrame(frameText, 'b'.repeat(32)), undefined);
});

test('runtime bolt telemetry cannot impersonate a durable item or attach to an offline owner', () => {
  const bolt = 'b 73 50 bolt_73 bolt II_BOLT 1';
  const sample = withBolt => frameText.replace('\nEND\n', '\n' + withBolt + '\nEND\n');
  const withBolt = parseInventoryFrame(sample(bolt), tag);
  assert.deepEqual(withBolt.runtimeBolts, [{ id: 73, parentId: 50, name: 'bolt_73', section: 'bolt', class: 'II_BOLT', inInventory: true }]);
  assert.equal(inventoryCoverage(withBolt).runtimeBolts, 1);
  assert.equal(compareInventory(parseInventoryFrame(frameText, tag), withBolt).match, true);
  for (const invalid of [bolt.replace('73 50', '73 51'), bolt.replace('73 50', '60 50'), bolt.replace('II_BOLT', 'II_FOOD')])
    assert.equal(parseInventoryFrame(sample(invalid), tag), undefined);
});

test('comparison detects item movement and differing measured values and reports source changes', () => {
  const before = parseInventoryFrame(frameText, tag);
  const after = structuredClone(before);
  const [left, right] = after.members;
  left.items[0].rounds = 4;
  left.items[0].condition = 0.8;
  const moved = left.items.pop();
  right.items.push({ ...moved, parentId: right.id, online: false, rounds: null });
  const comparison = compareInventory(before, after);
  assert.equal(comparison.match, false);
  assert.deepEqual(comparison.changes.map(change => [change.id, change.field]), [
    [60, 'condition'], [60, 'rounds'], [61, 'parentId'],
  ]);
  assert.deepEqual(comparison.unknownRounds, [61, 62]);
  assert.deepEqual(comparison.sourceChanges, [{ scope: 'item', id: 61, online: false }]);
  assert.equal(compareInventory(before, before).match, true);
});

test('checkpoint evidence identifies only matching offline weapon rounds, including zero', () => {
  const text = frameText.replace('0 1\ni 62', '0 2\ni 62')
    .replace('END\n', 'i 63 51 rifle_63 wpn_svt40 0 weapon 1 1 0 0\nEND\n');
  const before = parseInventoryFrame(text, tag);
  assert.deepEqual(compareInventory(before, before).matchingOfflineWeapons, [{ id: 63, rounds: 0 }]);
  assert.equal(parseInventoryFrame(text.replace('weapon 1 1 0 0', 'weapon 1 1 0 1'), tag), undefined);

  const changed = parseInventoryFrame(text.replace('weapon 1 1 0 0', 'weapon 1 1 3 3'), tag);
  const comparison = compareInventory(before, changed);
  assert.deepEqual(comparison.matchingOfflineWeapons, []);
  assert.deepEqual(comparison.changes, [{ scope: 'item', id: 63, field: 'rounds', before: 0, after: 3 }]);

  const online = parseInventoryFrame(text.replace('stalker_51 sim_default_stalker_0 0', 'stalker_51 sim_default_stalker_0 1')
    .replace('0 box 1 1 - -', '1 box 1 1 0 -').replace('0 weapon 1 1 0 0', '1 weapon 1 1 0 0'), tag);
  assert.deepEqual(compareInventory(before, online).matchingOfflineWeapons, []);
});

test('Lua export observes native ownership and rejects ambiguous, unsupported, and replacement entities', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = source;
    lua.ctx.tag = tag;
    await lua.doString(String.raw`
      local files, server, online, children, tags = {}, {}, {}, {}, {}
      local tick, writes, callback = 0, 0
      local squads = { [8] = true, [12] = true }
      local function iter(list)
        local i = 0
        return function() i = i + 1; return list[i] end
      end
      local function native(id, name, section, object)
        object.id, object.name, object.section_name = id, function() return name end, function() return section end
        object.clsid = object.clsid or function() return 2 end
        server[id], children[id] = object, {}
        return object
      end
      local function stalker(id, group, bound)
        return native(id, 'stalker_' .. id, 'sim_default_stalker_1', {
          group_id = group, m_story_id = 4294967295, online = bound, alive = function() return true end,
        })
      end
      local function group(id, members, story)
        local pairs = {}
        for _, member in ipairs(members) do pairs[#pairs + 1] = { id = member.id, object = member } end
        return native(id, 'squad_' .. id, 'stalker_sim_squad_novice', {
          m_story_id = story, player_id = 'stalker', common = true, m_game_vertex_id = 15,
          clsid = function() return 123 end, npc_count = function() return #members end,
          commander_id = function() return pairs[1].id end, squad_members = function() return iter(pairs) end,
        })
      end
      local bound, offline = stalker(50, 12, true), stalker(51, 12, false)
      group(8, { stalker(42, 8, false) }, 5)
      group(12, { offline, bound }, 4294967295)
      local pistol = native(60, 'weapon_60', 'wpn_pm', {
        parent_id = 50, online = true, condition = 0.97, kind = 'weapon', get_ammo_elapsed = function() return 8 end,
      })
      local shell = native(61, 'ammo_61', 'ammo_12x70_buck', { parent_id = 51, online = false, condition = 1, kind = 'box' })
      local grenade = native(62, 'ammo_62', 'ammo_vog25', { parent_id = 50, online = true, condition = 1 })
      local snack = native(63, 'snack_63', 'bread', { parent_id = 51, online = false, condition = 1 })
      children[50], children[51] = { 62, 60, 73 }, { 63, 61 }
      local inventory = {}
      local function game_item(item, kind, condition, rounds)
        local obj = {
          id = function() return item.id end, section = function() return item:section_name() end,
          parent = function() return online[item.parent_id] end,
          condition = function() return condition end, is_ammo = function() return kind == 'box' end,
          clsid = item.clsid,
          is_weapon = function() return kind == 'weapon' end,
          ammo_get_count = function() return rounds end, get_ammo_in_magazine = function() return rounds end,
        }
        online[item.id] = obj
        return obj
      end
      inventory[1], inventory[2] = game_item(pistol, 'weapon', 0.95, 7), game_item(grenade, 'box', 1, 0)
      local bolt_class, bolt_parent = 225, 50
      local bolt = {
        id = function() return 73 end, section = function() return 'bolt' end, name = function() return 'bolt_73' end,
        clsid = function() return bolt_class end, parent = function() return online[bolt_parent] end,
      }
      inventory[3], online[73] = bolt, bolt
      online[50] = {
        id = function() return 50 end, name = bound.name, section = bound.section_name, alive = bound.alive,
        iterate_inventory = function(_, visitor, owner)
          assert(owner == online[50]); for _, item in ipairs(inventory) do if visitor(owner, item) then return end end
        end,
      }

      USE_MARSHAL = true
      clsid = { online_offline_group_s = 123, obj_bolt = 225 }
      db = { actor = {} }
      level = { name = function() return 'l01_escape' end, object_by_id = function(id) return online[id] end }
      local classes = {
        ammo_vog25 = 'S_VOG25', wpn_pm = 'WP_PM', wpn_svt40 = 'WP_SVD',
        ammo_12x70_buck = 'AMMO_S', bread = 'II_FOOD', bolt = 'II_BOLT',
      }
      ini_sys = { section_exist = function(_, section) return classes[section] ~= nil end,
        r_string_ex = function(_, section, key) assert(key == 'class'); return classes[section] end }
      function getFS() return { update_path = function(_, _, leaf) return leaf end } end
      function RegisterScriptCallback(name, handler) assert(name == 'actor_on_update'); callback = handler end
      function time_global() return tick end
      function get_object_story_id() end
      function IsStalker(object) return object.group_id ~= nil end
      function IsAmmo(object) return object.kind == 'box' end
      function IsWeapon(object) return object.kind == 'weapon' end
      function se_save_var(id, name, key, value)
        assert(server[id]:name() == name and key == 'zonem_squad_inventory_probe')
        assert(id == 12 and not tags[id]); writes = writes + 1; tags[id] = value
      end
      function se_load_var(id, _, key) if key ~= 'companion' then return tags[id] end end
      sim_board = { get_sim_board = function() return { squads = squads } end }
      function game_graph()
        return { valid_vertex_id = function(_, id) return id == 15 end,
          vertex = function() return { level_id = function() return 1 end } end }
      end
      local squad_map = 'l01_escape'
      local sim = {
        object = function(_, id) return server[id] end,
        get_children = function(_, object) return iter(children[object.id]) end,
        iterate_objects = function(_, visit) for _, obj in pairs(server) do if visit(obj) then return end end end,
        has_info = function() return false end, level_name = function() return squad_map end,
      }
      function alife() return sim end
      io.open = function(path, mode)
        if mode == 'rb' then
          if files[path] then return { read = function() return files[path] end, close = function() end } end
          return
        end
        assert(mode == 'wb' and path == 'zonem/squad-inventory-out.txt')
        return { write = function(_, ...) files[path] = table.concat({...}) end, close = function() end }
      end
      local function load_probe()
        local env = setmetatable({}, { __index = _G })
        local script = assert(loadstring(source))
        setfenv(script, env)
        script()
        env.on_game_start()
      end
      local function update()
        tick = tick + 1000; callback(); return files['zonem/squad-inventory-out.txt']
      end
      files['zonem/squad-inventory-control.txt'] = 'select ' .. tag .. '\n'
      load_probe()
      assert(update() == nil and writes == 0)
      files['zonem/worker-level.txt'] = 'l01_escape\n'
      files['zonem/squad-inventory-control.txt'] = 'select-offline-weapon ' .. tag .. '\n'
      load_probe()
      missing_offline_weapon = update()
      assert(writes == 0)
      local offline_rounds = 10
      native(74, 'rifle_74', 'wpn_svt40', {
        parent_id = 51, online = false, condition = 0.9, kind = 'weapon',
        get_ammo_elapsed = function() return offline_rounds end,
      })
      children[51][3] = 74
      assert(update():find('offline-weapon-unavailable', 1, true) and writes == 0)
      squad_map = 'l02_garbage'
      initial = update()
      assert(writes == 1)
      offline_rounds = 65536
      invalid_offline_rounds = update()
      offline_rounds = 10
      bolt_class = 226
      unknown_runtime = update()
      bolt_class, bolt_parent = 225, 51
      missing_bolt_parent = update()
      bolt_parent = 50
      native(73, 'other_73', 'bread', { parent_id = 51, online = true, condition = 1 })
      wrong_bolt_mapping = update()
      server[73] = snack
      wrong_lookup_id = update()
      server[73], children[73] = nil, nil
      inventory[3] = nil
      bolt_only_child = update()
      inventory[3] = bolt
      shell.parent_id = 50
      bad_parent = update()
      shell.parent_id = 51
      children[51] = { 63, 74 }
      missing_child = update()
      children[51] = { 63, 61, 74 }
      grenade.online = false
      mismatched_online = update()
      grenade.online = true
      children[63] = { 64 }
      nested = update()
      children[63] = {}
      snack.condition = -1
      invalid_value = update()
      snack.condition = 1
      files['zonem/squad-inventory-control.txt'] = 'restore ' .. tag .. ' 12\n'
      inventory[3], online[73], children[50][3] = nil, nil, nil
      load_probe()
      restored = update()
      tags[12] = nil
      untagged = update()
      assert(writes == 1)
      server[74], children[74], children[51][3] = nil, nil, nil
      files['zonem/squad-inventory-control.txt'] = 'select ' .. tag .. '\n'
      load_probe()
      squad_map = 'l01_escape'
      ordinary_selection = update()
      assert(writes == 2)
    `);
    const before = parseInventoryFrame(lua.ctx.initial, tag);
    const restored = parseInventoryFrame(lua.ctx.restored, tag);
    assert.equal(before.status, 'selected');
    assert.equal(restored.status, 'restored');
    assert.equal(before.squad.leaderId, 51);
    assert.deepEqual(before.members.map(member => member.items.map(item => [item.id, item.rounds])),
      [[[60, 7], [62, 0]], [[61, null], [63, null], [74, 10]]]);
    assert.equal(before.members[1].items[2].serverRounds, 10);
    assert.deepEqual(compareInventory(before, restored).matchingOfflineWeapons, [{ id: 74, rounds: 10 }]);
    assert.equal(parseInventoryFrame(lua.ctx.ordinary_selection, tag).status, 'selected');
    assert.equal(before.runtimeBolts[0].id, 73);
    assert.equal(before.runtimeBolts[0].inInventory, true);
    assert.equal(restored.runtimeBolts.length, 0);
    assert.equal(parseInventoryFrame(lua.ctx.bolt_only_child, tag).runtimeBolts[0].inInventory, false);
    assert.equal(compareInventory(before, restored).match, true);
    for (const [field, code, owner, item] of [
      ['missing_offline_weapon', 'offline-weapon-unavailable', null, null],
      ['invalid_offline_rounds', 'invalid-rounds', 51, 74],
      ['bad_parent', 'alife-parent', 51, 61], ['missing_child', 'registry-not-in-children', 51, 61],
      ['mismatched_online', 'item-online', 50, 62], ['nested', 'nested-child', 51, 63],
      ['invalid_value', 'invalid-item', 51, 63], ['untagged', 'tag-missing', null, null],
      ['unknown_runtime', 'alife-missing', 50, 73], ['missing_bolt_parent', 'alife-missing', 50, 73],
      ['wrong_bolt_mapping', 'alife-parent', 50, 73], ['wrong_lookup_id', 'alife-id', 50, 73],
    ]) {
      const issue = parseInventoryFrame(lua.ctx[field], tag).issue;
      assert.deepEqual({ code: issue.code, owner: issue.owner, item: issue.item }, { code, owner, item });
    }
    const wrongMapping = parseInventoryFrame(lua.ctx.wrong_bolt_mapping, tag).issue.detail;
    assert.deepEqual(wrongMapping, {
      ownerOnline: true, inInventory: true,
      alife: { id: 73, parentId: 51, online: true, section: 'bread', class: 'II_FOOD', clsid: 2 },
      live: { id: 73, parentId: 50, section: 'bolt', class: 'II_BOLT', clsid: 225 },
    });
  } finally {
    lua.global.close();
  }
});

test('harness refuses existing destinations and roots inside the source without writing files', async t => {
  const parent = mkdtempSync(join(tmpdir(), 'zonem-squad-inventory-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const source = join(parent, 'Game');
  mkdirSync(source);
  await assert.rejects(runSquadInventory({ source, root: parent }), /root must be new/);
  await assert.rejects(runSquadInventory({ source, root: join(source, 'out') }), /outside the source Game/);
  assert.deepEqual(readdirSync(source), []);
});
