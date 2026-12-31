import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { encodePortalContact, parseContactReceipt, planPortalContact, verifyContactEvidence } from '../harness/portal-contact.mjs';

const tag = 'c'.repeat(32);
const cordon = 'l01_escape', garbage = 'l02_garbage';
const point = (level, x, y, z) => ({ level, x, y, z, levelVertexId: 21, gameVertexId: 763 });

function fixture() {
  const routes = [[cordon, garbage, 'esc_space_restrictor_to_garbage_1'],
    [garbage, cordon, 'gar_space_restrictor_to_escape_1']].map(([from, to, id]) => ({
    id, from, to, silent: true, changer: `${from}_changer`, handoff: point(from, 10, 5, 0),
    nativeTrigger: point(from, 10, 5, 0), arrival: point(to, 20, 6, 2),
  }));
  const native = routes.map(({ id, from, arrival }) => ({
    routes: [id], source: { level: from }, arrival, serializedEnabled: true, status: 'cross-map', angles: { x: 0, y: 1, z: 0 },
  }));
  return { inventory: { catalogue: { routes }, native }, proof: {
    version: 1, ok: true, complete: true, scripted: routes.map((route) => ({ ...route, lookup: 'passed', geometryStatus: 'passed' })),
  } };
}

test('plans the reciprocal stock handoffs and refuses an ambiguous packet destination', () => {
  const { inventory, proof } = fixture();
  const legs = planPortalContact(inventory, proof);
  assert.deepEqual(legs.map(({ path }) => path), ['esc_space_restrictor_to_garbage_drop', 'gar_space_restrictor_to_escape_1_drop']);
  assert.equal(legs[0].from, cordon);
  assert.equal(legs[1].to, cordon);
  inventory.native.push({ ...inventory.native[0], routes: [] });
  assert.throws(() => planPortalContact(inventory, proof), /unique verified silent changer/);
});

test('encodes only source placement and requires matching actor, handoff and unmodified packet evidence', () => {
  const { inventory, proof } = fixture();
  const [leg] = planPortalContact(inventory, proof);
  const request = encodePortalContact(tag, leg);
  assert.equal(request, `${tag} 1 ${cordon} l01_escape_changer esc_space_restrictor_to_garbage_drop 10.00000000 5.00000000 0.00000000\n`);
  assert.ok(!request.includes(garbage));
  const placement = parseContactReceipt(`${tag} 1 ${cordon} 0 10 0 5 0 10 5 0 10 5 0\n`, tag, leg, 'placed');
  const text = `${tag} 1 ${cordon} 0 763 21 10 5 0 20 6 2 0 1 0\n`;
  const packet = parseContactReceipt(text, tag, leg, 'packet');
  const arrival = { actorId: 0, level: garbage };
  assert.doesNotThrow(() => verifyContactEvidence(leg, placement, packet, arrival));
  for (const wrong of [undefined, { ...packet, gameVertexId: 764 }, { ...packet, source: { x: 0, y: 0, z: 0 } }]) {
    assert.throws(() => verifyContactEvidence(leg, placement, wrong, arrival), /mismatched native contact evidence/);
  }
  assert.throws(() => verifyContactEvidence(leg, placement, packet, { ...arrival, actorId: 7 }), /mismatched native contact evidence/);
  for (const invalid of [text.replace(' 1 ', ' 2 '), text.replace(' 763 ', ' NaN '), text + 'trailing', text.slice(0, -1)]) {
    assert.equal(parseContactReceipt(invalid, tag, leg, 'packet'), undefined);
  }
});

test('Lua uses one stock handoff and observes the native packet without changing its cursor or skipping stock code', async () => {
  const { inventory, proof } = fixture();
  const legs = planPortalContact(inventory, proof);
  const lua = await Lua.create();
  try {
    lua.ctx.probe = readFileSync(new URL('../harness/portal-contact.script', import.meta.url), 'utf8');
    lua.ctx.tag = tag;
    lua.ctx.forward = encodePortalContact(tag, legs[0]);
    lua.ctx.back = encodePortalContact(tag, legs[1]);
    await lua.doString(String.raw`
      local files = { ['zonem/portal-contact-arm.txt'] = tag .. '\n' }
      local moves, calls, quits, now, loaded, enabled = 0, 0, 0, 0, 'l01_escape', false
      local pos = { x = 0, y = 5, z = 0 }
      local update
      function getFS() return { update_path = function(_, _, leaf) return leaf end } end
      function RegisterScriptCallback(event, callback) assert(event == 'actor_on_update'); update = callback end
      function time_global() return now end
      function device() return { precache_frame = 0 } end
      function vector() return { set = function(_, x, y, z) return { x = x, y = y, z = z } end } end
      function get_console() return { execute = function(_, command) assert(command == 'quit'); quits = quits + 1 end } end
      level = { name = function() return loaded end }
      local function stock(packet)
        assert(packet:r_tell() == 2)
        calls = calls + 1
        return 'stock-result'
      end
      CALifeUpdateManager__on_before_change_level = stock
      local function pkt()
        local cursor = 2
        return { r_tell = function() return cursor end, r_seek = function(_, to) cursor = to end,
          r_u16 = function() cursor = cursor + 2; return 763 end,
          r_u32 = function() cursor = cursor + 4; return 21 end,
          r_vec3 = function(_, ...)
            assert(select('#',...) == 0)
            cursor = cursor + 12
            return cursor == 20 and {x=20,y=6,z=2} or {x=0,y=1,z=0}
          end }
      end
      local gvid = function() return loaded == 'l01_escape' and 366 or 763 end
      db = { actor = { id = function() return 0 end, alive = function() return true end,
          level_vertex_id = function() return 21 end, game_vertex_id = gvid, position = function() return pos end,
          set_actor_position = function(_, point)
            assert(point.x == 10 and point.y == 5 and point.z == 0)
            pos = point
            moves = moves + 1
            assert(CALifeUpdateManager__on_before_change_level(pkt()) == 'stock-result')
          end }, storage = { [10] = { object = {
            name = function() return loaded .. '_changer' end, id = function() return 10 end,
            is_level_changer_enabled = function() return enabled end,
            position = function() return { x = 10, y = 5, z = 0 } end,
          } } } }
      function game_graph() return { valid_vertex_id = function(_, id) return id == 366 or id == 763 end,
        vertex = function(_, id) return { level_id = function() return id == 366 and 1 or 2 end } end } end
      function alife() return { actor = function() return { id = 0 } end,
        level_name = function(_, id) return id == 1 and 'l01_escape' or 'l02_garbage' end } end
      function patrol(name)
        assert(name == 'esc_space_restrictor_to_garbage_drop' or name == 'gar_space_restrictor_to_escape_1_drop')
        return { point = function(_, index) assert(index == 0); return { x = 10, y = 5, z = 0 } end }
      end
      io.open = function(path, mode)
        if mode == 'rb' then
          if not files[path] then return nil end
          return { read = function(_, count) return files[path]:sub(1, count) end, close = function() end }
        end
        assert(mode == 'wb')
        return { write = function(_, text) files[path] = text; return true end, close = function() return true end }
      end
      local function reload()
        CALifeUpdateManager__on_before_change_level = stock
        local instance = setmetatable({}, { __index = _G })
        local script = assert(loadstring(probe))
        setfenv(script, instance)
        script()
        instance.on_game_start()
      end
      local function sample() now = now + 500; update() end
      reload()
      files['zonem/portal-contact-enter.txt'] = forward
      sample(); assert(moves == 0 and calls == 0)
      enabled = true
      sample(); assert(moves == 1 and calls == 1)
      assert(files['zonem/portal-contact-packet-1.txt']:find(tag .. ' 1 l01_escape 0 763 21', 1, true))
      reload(); sample(); assert(moves == 1)
      loaded, pos = 'l02_garbage', { x = 0, y = 5, z = 0 }
      files['zonem/portal-contact-enter.txt'] = back
      reload(); sample(); assert(moves == 2 and calls == 2)
      assert(files['zonem/portal-contact-packet-2.txt']:find(tag .. ' 2 l02_garbage', 1, true))
      files['zonem/portal-contact-quit.txt'] = tag .. '\n'
      sample(); assert(quits == 1)
    `);
  } finally {
    lua.global.close();
  }
});
