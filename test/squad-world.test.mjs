import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { parseSquadFrame, runSquadWorld, sameSquad } from '../harness/squad-world.mjs';

const tag = 'a'.repeat(32);
const source = readFileSync(new URL('../harness/squad-world.script', import.meta.url), 'utf8');

test('stock Lua methods select and tag the existing ordinary squad and restore without tagging a replacement', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.probe = source;
    lua.ctx.tag = tag;
    await lua.doString(String.raw`
      local files, callbacks, objects, tags = {}, {}, {}, {}
      local now, writes, calls = 0, 0, 0
      local loaded, jumps, quits, saves = 'l01_escape', {}, 0, 0
      local handoff_stem = 'zonem_l02_garbage_' .. tag
      local save_valid = false
      local section = 'stalker_sim_squad_novice'
      USE_MARSHAL = true
      clsid = { online_offline_group_s = 123 }
      db = { actor = { alive = function() return true end } }
      level = { name = function() return loaded end }
      function getFS()
        return { update_path = function(_, root, leaf)
          assert(root == '$app_data_root$' or root == '$game_saves$')
          return root == '$game_saves$' and 'saves/' .. leaf or leaf
        end }
      end
      function RegisterScriptCallback(name, callback) callbacks[name] = callback end
      function time_global() return now end
      function get_object_story_id() end
      function IsStalker(object) return object.group_id ~= nil end
      function se_save_var(id, name, key, value)
        assert(objects[id]:name() == name and key == 'zonem_squad_world_probe')
        writes = writes + 1
        tags[id] = value
      end
      function se_load_var(id, name, key)
        if key == 'companion' then return false end
        assert(key == 'zonem_squad_world_probe')
        return tags[id]
      end
      io.open = function(path, mode)
        if mode == 'rb' then
          if not files[path] then return nil end
          return { read = function(_, count) return files[path]:sub(1, count) end, close = function() end }
        end
        assert(mode == 'wb' and (path == 'zonem/squad-world-out.txt' or path == 'zonem/squad-world-wait.txt' or path:find('-sent.txt', 1, true) or
          path == 'zonem/squad-world-handoff-ready.txt'))
        return {
          write = function(_, ...) files[path] = table.concat({...}); return true end,
          close = function() return true end,
        }
      end
      local all = { squads = {} }
      sim_board = { get_sim_board = function() return all end }
      function game_graph()
        return {
          valid_vertex_id = function(_, id) return id == 366 or id == 763 end,
          vertex = function(_, id) return {
            level_id = function() return id == 366 and 1 or 2 end,
            level_vertex_id = function() return id == 366 and 21 or 35 end,
            level_point = function() return { x = id } end,
          } end
        }
      end
      local sim = {
        object = function(_, id) return objects[id] end,
        has_info = function(_, id, flag) assert(flag == 'npcx_is_companion'); return false end,
        level_name = function(_, id) return id == 1 and 'l01_escape' or 'l02_garbage' end,
      }
      function alife() return sim end
      function vector()
        return { set = function(_, x, y, z) return { x = x, y = y, z = z } end }
      end
      function get_console()
        return { execute = function(_, command)
          if command == 'quit' then
            quits = quits + 1
          else
            assert(command == 'save ' .. handoff_stem)
            saves = saves + 1
          end
        end }
      end
      function valid_saved_game(stem)
        assert(stem == handoff_stem)
        return save_valid
      end
      function change_level_now(pos, lvid, gvid, angle)
        assert(pos.x == gvid and angle.x == 0 and angle.y == 0 and angle.z == 0)
        assert((gvid == 763 and lvid == 35 and loaded == 'l01_escape') or
               (gvid == 366 and lvid == 21 and loaded == 'l02_garbage'))
        jumps[#jumps + 1] = gvid
      end

      local function member(id, squad)
        local object = {
          id = id, m_story_id = 4294967295, group_id = squad, online = false,
          name = function() return 'stalker_' .. id end,
          section_name = function() return 'sim_default_stalker_1' end,
          alive = function() return true end,
          health = function() return 0.75 end
        }
        objects[id] = object
        return { id = id, object = object }
      end
      local function group(id, members, leader, story)
        local squad = {
          id = id, common = true, player_id = 'stalker', m_story_id = story or 4294967295,
          m_game_vertex_id = 366, m_level_vertex_id = 338146, online = false,
          name = function() return 'squad_' .. id end,
          section_name = function() return section end,
          clsid = function() return clsid.online_offline_group_s end,
          commander_id = function() calls = calls + 1; return leader end,
          npc_count = function() return #members end,
          squad_members = function()
            local i = 0
            return function() i = i + 1; return members[i] end
          end,
        }
        objects[id], all.squads[id] = squad, true
        return squad
      end
      group(4, { member(32,4), member(33,4), member(34,4) }, 32, 25)
      group(5, { member(41,5), member(42,5), member(43,5) }, 999)
      group(8, { member(11,8) }, 11)
      local existing = group(12, { member(51,12), member(50,12) }, 51)
      files['zonem/squad-world-control.txt'] = 'select ' .. tag .. '\n'
      local function load_probe()
        local instance = {}
        setmetatable(instance, { __index = _G })
        local script = assert(loadstring(probe))
        setfenv(script, instance)
        script()
        instance.on_game_start()
      end
      local function update()
        now = now + 500
        callbacks.actor_on_update()
        return files['zonem/squad-world-out.txt']
      end
      load_probe()
      assert(not update() and writes == 0, 'no private worker marker')
      files['zonem/worker-level.txt'] = 'l01_escape\n'
      USE_MARSHAL = false
      assert(update():find('marshal-required', 1, true) and writes == 0)
      USE_MARSHAL = true
      before = update()
      assert(tags[12] and tags[12].tag == tag and writes == 1)
      assert(calls >= 3 and not tags[4] and not tags[5] and not tags[8])
      assert(update():find('selected', 1, true) and writes == 1)

      -- Replace Lua module state without losing the simulated Marshal table.
      files['zonem/squad-world-control.txt'] = 'restore ' .. tag .. ' 12\n'
      existing.m_game_vertex_id = 763
      existing.m_level_vertex_id = 188617
      load_probe()
      files['zonem/squad-world-leg-1.txt'] = tag .. '\n'
      restored = update()
      assert(writes == 1 and #jumps == 0, 'baseline restore must not perform travel')
      local saved_tag = tags[12]
      tags[12] = nil
      assert(update():find('tag-missing', 1, true) and writes == 1)
      assert(not tags[8], 'restore never selects or tags another living squad')

      tags[12] = saved_tag
      existing.m_game_vertex_id = 366
      files['zonem/squad-world-control.txt'] = 'restore ' .. tag .. ' 12 travel\n'
      load_probe()
      travel_cordon = update()
      assert(#jumps == 1 and jumps[1] == 763)
      assert(files['zonem/squad-world-leg-1-sent.txt'] == tag .. '\n')
      update()
      assert(#jumps == 1, 'outbound request accepted only once')
      loaded = 'l02_garbage'
      load_probe()
      travel_garbage = update()
      assert(#jumps == 1 and writes == 1, 'native reconnect leaves the squad tag alone')
      files['zonem/squad-world-leg-2.txt'] = 'wrong tag\n'
      update()
      assert(#jumps == 1)
      files['zonem/squad-world-leg-2.txt'] = tag .. '\n'
      update()
      assert(#jumps == 2 and jumps[2] == 366)
      loaded = 'l01_escape'
      load_probe()
      travel_return = update()
      assert(#jumps == 2 and writes == 1, 'return cannot replay the outbound request')
      files['zonem/squad-world-abort.txt'] = tag .. '\n'
      update()
      assert(quits == 0, 'leave ordinary Cordon shutdown to the worker')
      loaded = 'l02_garbage'
      load_probe()
      update()
      assert(quits == 1 and #jumps == 2, 'interrupted Garbage leg can quit without another move')

      -- Only explicit relocation in the disposable worker can move a squad.
      files['zonem/squad-world-abort.txt'] = nil
      files['zonem/squad-world-control.txt'] = 'restore ' .. tag .. ' 12 relocate\n'
      files['zonem/squad-world-leg-1-sent.txt'] = nil
      files['zonem/squad-world-leg-2-sent.txt'] = nil
      files['zonem/squad-world-leg-1.txt'] = nil
      files['zonem/squad-world-leg-2.txt'] = nil
      loaded = 'l01_escape'
      local moves, bound = 0, {}
      SIMBOARD = {
        smarts_by_names = {
          gar_smart = {id=75,m_game_vertex_id=763,position={distance_to_sqr=function()return 42 end}},
          esc_smart = {id=76,m_game_vertex_id=366,position={distance_to_sqr=function()return 1 end}}
        },
        assign_squad_to_smart = function(self,squad,id) assert(squad==existing and id==75);squad.smart_id=id end
      }
      files['zonem/squad-world-control.txt'] = 'restore ' .. tag .. ' 12 handoff\n'
      function level.object_by_id(id) return bound[id] end
      function TeleportSquad(squad, pos, lvid, gvid)
        assert(squad == existing and gvid == 763 and lvid == 35 and pos.x == 763)
        moves = moves + 1
        squad.m_game_vertex_id = gvid
        objects[50].m_game_vertex_id = gvid
      end
      load_probe()
      files['zonem/squad-world-move.txt'] = 'stale\n'
      local prev = update()
      assert(moves == 0)
      files['zonem/squad-world-move.txt'] = tag .. '\n'
      update()
      assert(update() == prev and moves == 1, 'wait for every member to arrive')
      assert(files['zonem/squad-world-wait.txt']:find('member-level', 1, true))
      objects[51].m_game_vertex_id = 763
      moved = update()
      loaded = 'l02_garbage'
      load_probe()
      objects[50].online, objects[51].online = true, true
      assert(update() == moved, 'ALife flags alone are insufficient')
      for i=50,51 do
        local id = i
        bound[id] = { id = function() return id end, alive = function() return true end }
      end
      active = update()
      assert(moves == 1, 'do not relocate twice after reconnect')
      assert(existing.scripted_target == 'gar_smart' and existing.smart_id == 75)
      files['zonem/squad-world-control.txt'] = 'restore ' .. tag .. ' 12 handoff\n'
      files['zonem/squad-world-leg-1-sent.txt'] = tag .. '\n'
      load_probe()
      files['zonem/squad-world-handoff-save.txt'] = 'wrong\n'
      update()
      assert(saves == 0, 'foreign request must not save')
      files['zonem/squad-world-handoff-save.txt'] = tag .. '\n'
      update()
      assert(saves == 1 and not files['zonem/squad-world-handoff-ready.txt'])
      save_valid = true
      update()
      assert(saves == 1 and not files['zonem/squad-world-handoff-ready.txt'], 'wait for the Marshal pair')
      files['saves/' .. handoff_stem .. '.scoc'] = 'marshal'
      update()
      assert(saves == 1 and files['zonem/squad-world-handoff-ready.txt'] == tag .. '\n')

      files['zonem/worker-level.txt'] = 'l02_garbage\n'
      files['zonem/squad-world-control.txt'] = 'restore ' .. tag .. ' 12 garbage\n'
      files['zonem/squad-world-move-sent.txt'] = nil
      load_probe()
      imported = update()
      assert(writes == 1 and moves == 1 and saves == 1 and #jumps == 2)

    `);
    const before = parseSquadFrame(lua.ctx.before, tag);
    const restored = parseSquadFrame(lua.ctx.restored, tag);
    assert.equal(before.status, 'selected');
    assert.equal(before.id, 12);
    assert.equal(before.leaderId, 51);
    assert.deepEqual(before.members.map(member => member.id), [50, 51]);
    assert.equal(before.level, 'l01_escape');
    assert.equal(restored.status, 'restored');
    assert.equal(restored.level, 'l02_garbage');
    assert.equal(restored.gameVertex, 763);
    assert.equal(sameSquad(before, restored), true);
    assert.equal(sameSquad(before, { ...restored, leaderId: 50 }), false);
    const moved = parseSquadFrame(lua.ctx.moved, tag);
    const active = parseSquadFrame(lua.ctx.active, tag);
    assert.equal(moved.level, 'l02_garbage');
    assert.equal(moved.actorLevel, 'l01_escape');
    assert.ok(moved.members.every(m => !m.online));
    assert.ok(active.members.every(m => m.online));
    assert.equal(active.actorLevel, 'l02_garbage');
    assert.ok(sameSquad(before, active));
    const imported = parseSquadFrame(lua.ctx.imported, tag);
    assert.equal(imported.actorLevel, 'l02_garbage');
    assert.ok(imported.members.every(member => member.online));
    assert.ok(sameSquad(before, imported));
    const cordon = parseSquadFrame(lua.ctx.travel_cordon, tag);
    const garbage = parseSquadFrame(lua.ctx.travel_garbage, tag);
    const returned = parseSquadFrame(lua.ctx.travel_return, tag);
    assert.deepEqual([cordon.actorLevel, garbage.actorLevel, returned.actorLevel],
      ['l01_escape', 'l02_garbage', 'l01_escape']);
    assert.ok(cordon.sequence < garbage.sequence && garbage.sequence < returned.sequence);
    assert.equal(garbage.level, 'l01_escape');
    assert.equal(garbage.online, false);
    assert.ok(garbage.members.every(member => !member.online));
    assert.equal(sameSquad(before, garbage), true);
    assert.equal(sameSquad(before, returned), true);
  } finally {
    lua.global.close();
  }
});

test('frame parser refuses stale tags, partial frames, duplicate members, and unverified leaders', () => {
  const group = 's 12 squad_12 simulation_stalker 51 2 0 l01_escape 366 338146';
  const a = 'm 50 stalker_50 sim_default_stalker_1 0 7.5e-1';
  const b = 'm 51 stalker_51 sim_default_stalker_0 1 1';
  const input = ['squad-world-v1 ' + tag + ' 1 selected', group, a, b, 'END', ''].join('\n');
  assert.equal(parseSquadFrame(input, tag).members[0].health, 0.75);
  for (const malformed of [
    input.slice(0,-1), input.replace(b,a), input.replace('51 2 0', '49 2 0'),
    input.replace('51 2 0', '51 1 0'), input.replace('m 50', 'm 12'),
    input.replace('338146', '4294967295'), input.replace('7.5e-1', '0'),
  ]) assert.equal(parseSquadFrame(malformed, tag), undefined);
  assert.equal(parseSquadFrame(input, 'b'.repeat(32)), undefined);
});

test('harness refuses to put a worker inside the source or reuse an existing root', async t => {
  const parent = mkdtempSync(join(tmpdir(), 'zonem-squad-world-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const source = join(parent, 'source');
  mkdirSync(source);
  await assert.rejects(runSquadWorld({ source, root: join(source, 'out') }), /outside the source Game/);
  await assert.rejects(runSquadWorld({ source, root: parent }), /run root must be new/);
  assert.deepEqual(readdirSync(source), []);
});
