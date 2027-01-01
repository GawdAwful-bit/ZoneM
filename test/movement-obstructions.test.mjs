import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { classifyObstruction, cordon, obstructionTrials } from '../harness/movement-obstructions-plan.mjs';
import { encodeObstructionTrials, parseObstructionTrace, replayObstructionTrial } from '../harness/movement-obstructions-trace.mjs';

const tag = 'd'.repeat(32);
const position = (x, at = 0) => ({ level: cordon, x, y: 0, z: 0, flags: 0, at });
const clipsWall = (from, to) => (from.x < 1) !== (to.x < 1);
const wall = {
  allows: (from, to) => !clipsWall(from, to),
  allowsMovement: (from, to) => !clipsWall(from, to),
  allowsPlayerMove: (from, to) => clipsWall(from, to) ? { clear: false, material: 19 } : { clear: true },
};
const brush = { ...wall, allowsMovement: () => true, allowsPlayerMove: () => ({ clear: true }) };
const nominal = { from: position(0), to: position(2) };

test('separates foliage from solid structure and repeats both directions', () => {
  const passable = classifyObstruction(brush, nominal.from, nominal.to);
  const solid = classifyObstruction(wall, nominal.from, nominal.to);
  assert.equal(passable.kind, 'brush');
  assert.equal(solid.kind, 'wall');
  assert.equal(solid.materialName, 'wooden_board');
  assert.equal(classifyObstruction({ ...wall, allowsPlayerMove: (a, b) => clipsWall(a, b) ?
    { clear: false, material: 39 } : { clear: true } }, nominal.from, nominal.to), undefined);
  const trials = obstructionTrials([passable, solid], 3);
  assert.equal(trials.length, 12);
  assert.equal(trials.filter((trial) => trial.kind === 'wall' && trial.direction === 'reverse').length, 3);
});

test('requires complete ordered native samples and holds authority on a separately forged wall crossing', () => {
  const planned = [{ ...nominal, id: 1, kind: 'wall' }];
  const trace = `movement-obstructions-v1 ${tag}\nmove 1 0 0 0 0 0\nmove 1 600 .5 0 0 0\n`;
  assert.equal(parseObstructionTrace(trace, tag, planned), undefined);
  const complete = trace.replace(' .5 ', ' 0.5 ') +
    'move 1 1800 0.51 0 0 0\nmove 1 2000 0.51 0 0 0\nstop 1 elapsed\nEND\n';
  const [trial] = parseObstructionTrace(complete, tag, planned);
  const result = replayObstructionTrial(trial, wall);
  assert.equal(result.passed, true);
  for (const mode of Object.values(result.modes)) {
    assert.equal(mode.forged.code, 'OBSTRUCTED');
    assert.equal(mode.forged.ack, 0);
    assert.equal(mode.ack, 3);
  }
  assert.equal(parseObstructionTrace(complete.replace('1800', '500'), tag, planned), undefined);
  assert.equal(parseObstructionTrace(complete.replace(' 0.51 ', ' NaN '), tag, planned), undefined);
  assert.equal(parseObstructionTrace(complete.replace('stop 1', 'stop 2'), tag, planned), undefined);
});

test('preserves capsule audit diagnostics when a legitimate native sample would be denied', () => {
  const trial = { ...nominal, kind: 'brush', reason: 'reached', samples: [position(0), position(0.5, 200), position(2, 800)] };
  const mode = replayObstructionTrial(trial, { ...brush, allowsPlayerMove: (from, to) =>
    to.x > 1 ? { clear: false, kind: 'blocked', material: 7 } : { clear: true } });
  assert.equal(mode.native.passed, true);
  assert.equal(mode.passed, false);
  assert.deepEqual(mode.modes.audit.rejections, []);
  assert.equal(mode.modes.audit.notices[0].material, 7);
  assert.equal(mode.modes.enforce.ack, 1);
  assert.equal(mode.modes.enforce.rejections[0].reported.x, 2);
  assert.equal(mode.modes.enforce.rejections[0].kept.x, 0.5);
});

test('Lua places once per trial with zero initial velocity then drives stock inputs', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = readFileSync(new URL('../harness/movement-obstructions.script', import.meta.url), 'utf8');
    lua.ctx.plan = encodeObstructionTrials(tag, [1, 2].map(id => ({ ...nominal, id, kind: 'brush' })));
    await lua.doString(String.raw`
      local files = { ['zonem/movement-obstructions-plan.txt'] = plan }
      local now, placements, presses, holds, releases = 0, 0, 0, 0, 0
      local callback, release, position
      function getFS() return { update_path = function(_, _, leaf) return leaf end } end
      function time_global() return now end
      function device() return { precache_frame = 0 } end
      function IsMoveState(name) assert(name == 'mcCrouch'); return false end
      function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z,getH=function() return 1 end} end} end
      function RegisterScriptCallback(name, fn)
        if name == 'actor_on_update' then callback = fn else release = fn end
      end
      key_bindings = { kFWD = 1 }
      function bind_to_dik(key) assert(key == 1); return 17 end
      level = { name = function() return 'l01_escape' end,
        press_action = function(key) assert(key == 17); presses = presses + 1 end,
        hold_action = function(key) assert(key == 17); holds = holds + 1; position.x = math.min(2, position.x + 0.5) end,
        release_action = function(key) assert(key == 17); releases = releases + 1 end }
      db = { actor = { alive = function() return true end, get_current_holder = function() end,
        position = function() return position end,
        set_actor_direction = function(_, h, p) assert(h == -1 and p == 0) end,
        set_actor_position = function(_, p, exact, keepSpeed)
          placements = placements + 1
          assert(exact and keepSpeed == false)
          position = { x = p.x, y = p.y, z = p.z }
        end } }
      io.open = function(path, mode)
        if mode == 'rb' then
          if not files[path] then return end
          return {read=function(_,n) return files[path]:sub(1,n) end,close=function() return true end}
        end
        if mode == 'wb' then files[path] = '' end
        return {write=function(_,s) files[path]=(files[path] or '')..s; return true end,close=function() return true end}
      end
      assert(loadstring(source))()
      on_game_start()
      for i = 1, 35 do
        now = now + 100
        callback()
      end
      assert(placements == 2 and presses == 2 and holds == 8 and releases == 2)
      assert(not files['zonem/movement-obstructions-error.txt'])
      assert(files['zonem/movement-obstructions-trace.txt']:sub(-19) == 'stop 2 reached\nEND\n')
      release(); assert(releases == 2)
    `);
  } finally {
    lua.global.close();
  }
});
