import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { origin, planPortalTour } from '../harness/portal-live-plan.mjs';
import { encodePortalLiveLeg, observePortalSettle, parsePortalLiveFrame } from '../harness/portal-live.mjs';

const tag = 'a'.repeat(32);
const garbage = 'l02_garbage', lab = 'labx8', fake = 'fake_start';
const levels = { [origin]: {}, [garbage]: {}, [lab]: {}, [fake]: {} };

function route(objectId, from, to, overrides = {}) {
  return { objectId, name: `changer_${objectId}`, source: { level: from }, target: to,
    arrival: { level: to, gameVertexId: 765, levelVertexId: 30, x: 7, y: 8, z: 9 },
    angles: { x: 0, y: 1, z: 0 }, routes: [], status: 'cross-map', geometryStatus: 'passed', ...overrides };
}

test('builds an ordered directed round trip, prefers a scripted sibling, and reports unsupported cold starts', () => {
  const edges = [route(1, origin, garbage), route(3, origin, garbage, { routes: ['esc_to_gar'] }),
    route(4, garbage, lab), route(5, lab, origin), route(6, fake, origin),
    route(7, origin, fake, { geometryStatus: 'unavailable' })];
  const plan = planPortalTour(levels, edges);
  assert.deepEqual(plan.visited, [origin, garbage, lab]);
  assert.deepEqual(plan.unvisited, [fake]);
  assert.deepEqual(plan.legs.map(({ objectId }) => objectId), [3, 4, 5]);
  assert.deepEqual(plan.coldStarts, [origin, garbage]);
  assert.deepEqual(plan.coldStartUnavailable, [lab, fake]);
  assert.deepEqual(planPortalTour(levels, edges, [lab, garbage]).legs.map(({ objectId }) => objectId), [3, 4, 5, 3, 4, 5]);
  assert.throws(() => planPortalTour(levels, edges, [fake]), /No verified directed path/);
  assert.throws(() => planPortalTour(levels, edges, ['forged']), /stock waypoint/);
});

test('rejects stale, incomplete, malformed or unauthorized mailbox text', () => {
  const text = `portal-live-v1 ${tag} 4 ${garbage} 0 30 765 7.00000000 8.00000000 -9.00000000\nEND\n`;
  assert.deepEqual(parsePortalLiveFrame(text, tag), {
    sequence: 4, level: garbage, actorId: 0, levelVertexId: 30, gameVertexId: 765, x: 7, y: 8, z: -9,
  });
  for (const broken of [text.replace(' 4 ', ' 0 '), text.replace(' 765 ', ' 65535 '), text.replace('8.00000000', 'NaN'),
    text.replace(' 30 ', ' -1 '), text.replace(garbage, '../lab'), text.slice(0, -1), text + '\n']) {
    assert.equal(parsePortalLiveFrame(broken, tag), undefined);
  }
  assert.equal(parsePortalLiveFrame(text, 'b'.repeat(32)), undefined);
  const leg = { ...route(1, origin, garbage), step: 1, from: origin, to: garbage };
  assert.equal(encodePortalLiveLeg(tag, leg), `${tag} 1 ${origin} ${garbage} 765 30 7.00000000 8.00000000 9.00000000 0.00000000 1.00000000 0.00000000\n`);
  assert.throws(() => encodePortalLiveLeg(tag, { ...leg, to: lab }), /Invalid native portal command/);
});

test('requires stable samples near the authored landing and resets on actor replacement or motion', () => {
  const previous = { level: garbage, actorId: 1, x: 7, y: 8, z: 9, settled: 2 };
  assert.equal(observePortalSettle(previous, { ...previous, y: 8.1 }, previous), 3);
  assert.equal(observePortalSettle(previous, { ...previous, y: 9 }, previous), 1);
  assert.equal(observePortalSettle(previous, { ...previous, actorId: 2 }, previous), 1);
  assert.equal(observePortalSettle(previous, { ...previous, x: 14 }, previous), 0);
});

test('Lua probe observes the native actor, sends the stock command once across Lua reload, and quits away', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = readFileSync(new URL('../harness/portal-live.script', import.meta.url), 'utf8');
    lua.ctx.tag = tag;
    lua.ctx.command = encodePortalLiveLeg(tag, { ...route(1, origin, garbage), step: 1, from: origin, to: garbage });
    await lua.doString(String.raw`
      local files = { ['zonem/portal-live-arm.txt'] = tag .. '\n' }
      local sent, quits, now, loaded = 0, 0, 0, 'l01_escape'
      local observer
      function getFS() return { update_path = function(_, _, leaf) return leaf end } end
      function RegisterScriptCallback(event, callback) assert(event == 'actor_on_update'); observer = callback end
      function time_global() return now end
      function device() return { precache_frame = 0 } end
      function vector() return { set = function(_, x, y, z) return { x = x, y = y, z = z } end } end
      function get_console() return { execute = function(_, line) assert(line == 'quit'); quits = quits + 1 end } end
      level = { name = function() return loaded end }
      local gvid = function() return loaded == 'l01_escape' and 366 or 765 end
      db = { actor = { id = function() return 7 end, alive = function() return true end,
        level_vertex_id = function() return 30 end, game_vertex_id = gvid,
        position = function() return { x = 7, y = 8, z = 9 } end } }
      function game_graph() return { valid_vertex_id = function(_, id) return id == 366 or id == 765 end,
        vertex = function(_, id) return { level_id = function() return id == 366 and 1 or 2 end } end } end
      function alife() return { actor = function() return { id = 7 } end,
        level_name = function(_, id) return id == 1 and 'l01_escape' or 'l02_garbage' end } end
      function change_level_now(pos, lvid, gvid, angles)
        assert(loaded == 'l01_escape' and lvid == 30 and gvid == 765 and pos.x == 7 and angles.y == 1)
        sent = sent + 1
      end
      io.open = function(path, mode)
        if mode == 'rb' then
          if not files[path] then return nil end
          return { read = function(_, count) return files[path]:sub(1, count) end, close = function() return true end }
        end
        assert(mode == 'wb')
        return { write = function(_, text) files[path] = text; return true end, close = function() return true end }
      end
      local function reload()
        local instance = setmetatable({}, { __index = _G })
        local script = assert(loadstring(source))
        setfenv(script, instance)
        script()
        instance.on_game_start()
      end
      local function sample() now = now + 500; observer() end
      reload(); sample()
      assert(files['zonem/portal-live-out.txt']:find(tag .. ' 1 l01_escape', 1, true))
      files['zonem/portal-live-travel.txt'] = command
      sample(); assert(sent == 1)
      reload(); sample(); assert(sent == 1)
      loaded = 'l02_garbage'
      reload(); sample()
      assert(files['zonem/portal-live-out.txt']:find(tag .. ' 4 l02_garbage', 1, true))
      files['zonem/portal-live-quit.txt'] = tag .. '\n'
      sample(); assert(quits == 1)
    `);
  } finally {
    lua.global.close();
  }
});
