import assert from 'node:assert/strict';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { parseProgressionLog, renderProgressionProbe, verifyProgression } from '../harness/progression-probe.mjs';

const run = 'a'.repeat(32);
const other = 'b'.repeat(32);
const prefix = `[engine] ZONEM_PROGRESSION_V1 ${run} `;
const base = '1 1 l01_escape missing - - 0 0 0 0';
const active = '1 2 l01_escape in_progress 0 selected 1 0 0 0';
const artefact = '1 3 l01_escape in_progress 0 selected 1 1 0 0';
const completed = '1 4 l01_escape inactive - - 1 1 1 0';
const log = (...rows) => rows.map((line) => prefix + line).join('\r\n');

test('verifies stock acceptance and completion independently of the numeric task stage', () => {
  const input = `ZONEM_PROGRESSION_V1 ${other} ERROR\r\n${log('BEGIN', base, active, artefact, completed)}`;
  assert.deepEqual(verifyProgression(input, run, 'accept').evidence.map((row) => row.native), ['missing', 'in_progress']);
  assert.deepEqual(verifyProgression(input, run, 'complete').evidence.map((row) => row.stage), [null, 0, 0, null]);
  assert.throws(() => verifyProgression(log('BEGIN', base, active), run, 'complete'), /return dialogue/);
  assert.throws(() => verifyProgression(log('BEGIN', base, active, artefact, completed.replace(/0$/, '1')), run, 'complete'), /return dialogue/);
});

test('verifies a new actor lifetime or an ALife restart using the first stable snapshot', () => {
  const sameVm = log('BEGIN', base, active, '2 3 l01_escape in_progress 0 selected 1 0 0 0');
  assert.equal(verifyProgression(sameVm, run, 'reload').evidence.at(-1).epoch, 2);
  const newVm = log('BEGIN', base, active, 'BEGIN', active.replace('1 2 ', '1 1 '));
  assert.equal(verifyProgression(newVm, run, 'reload').evidence.at(-1).generation, 2);
  assert.throws(() => verifyProgression(log('BEGIN', base, active, 'BEGIN', base, active), run, 'reload'), /first snapshot/);
  assert.throws(() => verifyProgression(log('BEGIN', base, active.replace('1 2 ', '2 2 ')), run), /same actor lifetime/);
});

test('rejects errors, bad fields, missing boundaries and sequence gaps', () => {
  assert.throws(() => parseProgressionLog(log('BEGIN'), run), /No progression snapshots/);
  assert.throws(() => parseProgressionLog(log('BEGIN', base, 'ERROR'), run), /could not read/);
  assert.throws(() => parseProgressionLog(log(base), run), /sequence/);
  assert.throws(() => parseProgressionLog(log('BEGIN', base, artefact), run), /sequence/);
  assert.throws(() => parseProgressionLog(log('BEGIN', base, active + ' partial'), run), /Malformed/);
  assert.throws(() => parseProgressionLog(log('BEGIN', base, active.replace('0 selected', '256 selected')), run), /numeric/);
  assert.throws(() => renderProgressionProbe('"\nerror()'), /hexadecimal/);
});

test('Lua 5.1 observer emits read-only, throttled snapshots and handles an ALife restart', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.probe = renderProgressionProbe(run);
    const output = await lua.doString(String.raw`
      local callbacks, logs, flags = {}, {}, {}
      local state, time, precache, current, record = 3, 0, 1, nil, false
      local function denied() error("probe tried to mutate gameplay") end
      local function read_only(v) return setmetatable({}, {__index=v, __newindex=denied}) end
      task = { fail=0, in_progress=1, completed=2, task_dummy=3 }
      task_manager = {get_task_manager=function()
        return {task_info=read_only({task_fanat_training_1=current})}
      end}
      db = {actor=read_only({get_task_state=function(_, id)
        assert(id == "task_fanat_training_1")
        return state
      end, get_task=function(_, id, active_only)
        assert(id == "task_fanat_training_1" and active_only == false)
        return record and {} or nil
      end, set_task_state=denied, give_task=denied, give_info_portion=denied})}
      level = { name=function() return "l01_escape" end }
      function time_global() return time end
      function device() return {precache_frame=precache} end
      function has_alife_info(id) return flags[id] == true end
      function RegisterScriptCallback(name, fn) callbacks[name] = fn end
      function printf(format, ...)
        local args, i = {...}, 0
        logs[#logs+1] = (format:gsub("%%s", function() i = i + 1; return tostring(args[i]) end))
      end

      assert(loadstring(probe))()
      on_game_start()
      callbacks.actor_on_update()
      callbacks.actor_on_first_update()
      callbacks.actor_on_update()
      assert(#logs == 1)
      precache = 0
      callbacks.actor_on_update()
      state = task.in_progress
      current = read_only({stage=0,status="selected"})
      flags.fanat_training_start_done = true
      time = 249
      callbacks.actor_on_update()
      assert(#logs == 2)
      time = 250
      callbacks.actor_on_update()
      time = 500
      callbacks.actor_on_update()
      assert(#logs == 3)
      on_game_start()
      callbacks.actor_on_first_update()
      callbacks.actor_on_update()
      state, current, record = task.task_dummy, nil, true
      time = 750
      callbacks.actor_on_update()
      return table.concat(logs,"\n")
    `);
    assert.equal(verifyProgression(output, run, 'reload').snapshots, 4);
    assert.equal(parseProgressionLog(output, run).at(-1).native, 'inactive');
  } finally {
    lua.global.close();
  }
});
