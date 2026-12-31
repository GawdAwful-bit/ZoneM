import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { renderProgressionWorker } from '../harness/progression-worker.mjs';
import { parseProgressionObservation, renderProgressionRecoveryProbe, runProgressionRecovery,
  verifyProgressionAudit } from '../harness/progression-recovery.mjs';

const run = 'a'.repeat(32);
const boot = '1'.padStart(29, '0');
const nextBoot = '2'.padStart(29, '0');
const actions = ['info', 'received', 'companion', 'task', 'ammo'];
const task = 'task_fanat_training_1';
const state = {
  baseline: 'missing 0 0 0 - - 0 0 0 0',
  accepted: 'in_progress 1 1 1 selected 0 1 0 0 0',
};
const sample = ({ runId = run, epoch = boot, mode = 'accept', seq = 1, fields = state.baseline, observed = false } = {}) =>
  `progression-recovery-v1 ${runId} ${epoch} ${seq} ${mode} l01_escape ${task} ${fields} ` +
  `${observed ? '1 1 1 1 1' : '0 0 0 0 0'}\nEND\n`;
const audit = ({ runId = run, epoch = boot, mode = 'accept', events = ['watch', ...actions] } = {}) =>
  events.map((event) => `progression-recovery-audit-v1 ${runId} ${epoch} ${mode} ${event}\n`).join('');

test('normalizes the exact task and PDA selection with boot-scoped proof', () => {
  const expected = { run, bootEpoch: boot, mode: 'accept' };
  const input = sample({ seq: 4, fields: state.accepted, observed: true });
  assert.deepEqual(parseProgressionObservation(input, expected), {
    version: 1, run, bootEpoch: boot, sequence: 4, mode: 'accept', level: 'l01_escape',
    task: { id: task, native: 'in_progress', present: true, active: true, luaPresent: true, status: 'selected', stage: 0,
      info: { started: true, artefact: false, returned: false, giverDied: false } },
    effects: { info: 1, received: 1, companion: 1, task: 1, ammo: 1 },
  });
  for (const bad of [input.replace(boot, nextBoot), input.replace(task, 'other'), input.slice(0, -3),
    input.replace('in_progress 1', 'missing 1'), input.replace('in_progress 1 1 1', 'inactive 1 1 1'),
    input.replace('selected 0', 'selected -'), input.replace(' 4 accept ', ' 04 accept ')])
    assert.equal(parseProgressionObservation(bad, expected), undefined);
  assert.equal(parseProgressionObservation(input.replace('in_progress 1 1 1', 'in_progress 1 0 1'), expected).task.active, false);
  assert.deepEqual(verifyProgressionAudit(audit({ events: ['watch', 'watch', ...actions] }), expected), { installers: 2, actions });
  const recovery = { run, bootEpoch: nextBoot, mode: 'restore' };
  assert.deepEqual(verifyProgressionAudit(audit({ epoch: nextBoot, mode: 'restore', events: ['watch'] }), recovery),
    { installers: 1, actions: [] });
  assert.throws(() => verifyProgressionAudit(audit({ epoch: nextBoot, mode: 'restore', events: ['watch', 'ammo'] }), recovery), /side effects/);
  assert.throws(() => verifyProgressionAudit(audit({ events: ['watch', ...actions, 'companion'] }), expected), /side effects/);
  assert.throws(() => verifyProgressionAudit(audit({ epoch: nextBoot }), expected), /Invalid progression callback audit/);
});

async function luaBoot(mode, epoch) {
  const lua = await Lua.create();
  try {
    Object.assign(lua.ctx, { probe: renderProgressionRecoveryProbe(run, mode), driver: renderProgressionWorker(run),
      run, epoch, mode });
    await lua.doString(String.raw`
      local callbacks, files, calls = {}, {}, {}
      local clock, started = 0, mode == 'restore'
      local object = started and {} or nil
      local npc = { id = function() return 17 end, alive = function() return true end }
      local actor = { alive = function() return true end, get_task = function(_, id, filter)
            assert(id == 'task_fanat_training_1' and type(filter) == 'boolean'); return object end,
        get_task_state = function(_, id) assert(id == 'task_fanat_training_1'); return object and 1 or 3 end,
        is_active_task = function(_, expected) assert(expected == object); return true end }
      db, task, level = {actor=actor}, {in_progress=1, task_dummy=3}, {name=function() return 'l01_escape' end}
      task_manager = { get_task_manager = function() return {task_info={task_fanat_training_1=object and {stage=0,status='selected'} or nil}} end }
      zonem_progression_probe = {fresh_baseline_observed=function() return true end, acceptance_observed=function() return true end}
      function device() return {precache_frame=0} end
      function time_global() return clock end
      function has_alife_info(id) return id == 'start_equippment_handled' or (id == 'fanat_training_start_done' and started) end
      function get_story_object(id) assert(id == 'esc_2_12_stalker_fanat'); return npc end
      function get_object_squad(object) assert(object == npc); return {} end
      function getFS() return {update_path=function(_, root, leaf) assert(root=='$app_data_root$'); return leaf end} end
      function RegisterScriptCallback(name, callback)
        callbacks[name] = callbacks[name] or {}; table.insert(callbacks[name], callback)
      end
      local function emit(name, ...)
        for _, callback in ipairs(callbacks[name] or {}) do callback(...) end
      end
      function give_info(info)
        assert(info == 'fanat_training_start_done'); calls[#calls + 1] = 'info'; started = true
        emit('actor_on_info_callback', actor, info)
      end
      local function action(name, first, second, dialog, phrase)
        assert(started and first == npc and second == actor and dialog == 'fanat_training_start' and phrase == '3')
        calls[#calls + 1] = name
      end
      dialogs_axr_companion = { become_actor_companion = function(...) action('companion', ...) end }
      dialogs_mlr = { give_task_fanat_training_1 = function(...) action('task', ...); object = {} end }
      dialogs = { actor_stalker = function() return true end, is_actor_noob = function() return true end,
        give_suitable_ammo = function(...) action('ammo', ...) end }
      function printf(...) error('Unexpected callback error') end
      io.open = function(path, open_mode)
        if open_mode == 'rb' then
          if not files[path] then return nil end
          return {read=function(_, limit) return files[path]:sub(1, limit) end, close=function() return true end}
        end
        assert(open_mode == 'ab' or open_mode == 'wb')
        if open_mode == 'wb' then files[path] = '' end
        return {write=function(_, ...)
          files[path] = (files[path] or '') .. table.concat({...}); return true
        end, close=function() return true end}
      end
      files['zonem/worker-epoch.txt'] = epoch .. '\n'
      assert(loadstring(probe))(); on_game_start()
      local probe_ready = baseline_ready
      if mode == 'accept' then
        files['zonem/progression-worker-arm.txt'] = run .. '\n'
        assert(loadstring(driver))(); on_game_start()
      end
      emit('actor_on_first_update')
      for _ = 1, 3 do clock = clock + 300; emit('actor_on_update') end
      first_frame = files['zonem/progression-recovery-first.txt']
      latest_frame = files['zonem/progression-recovery-out.txt']
      audit_log = files['zonem/progression-recovery-audit.txt']
      call_history = table.concat(calls, ',')
      assert(type(probe_ready()) == 'boolean')
    `);
    return { first: lua.ctx.first_frame, latest: lua.ctx.latest_frame, audit: lua.ctx.audit_log, calls: lua.ctx.call_history };
  } finally { lua.global.close(); }
}

test('Lua audits one stock phrase dispatch and observes a restored active selection without replay', async () => {
  const first = await luaBoot('accept', boot);
  const second = await luaBoot('restore', nextBoot);
  const accepting = { run, bootEpoch: boot, mode: 'accept' }, restoring = { run, bootEpoch: nextBoot, mode: 'restore' };
  const acceptance = parseProgressionObservation(first.latest, accepting);
  const restored = parseProgressionObservation(second.first, restoring);
  assert.equal(parseProgressionObservation(first.first, accepting).task.native, 'missing');
  assert.equal(acceptance.task.active, true);
  assert.deepEqual(restored.task, acceptance.task);
  assert.equal(restored.sequence, 1);
  assert.equal(parseProgressionObservation(second.latest, restoring).sequence, 3);
  assert.equal(first.calls, 'info,companion,task,ammo');
  assert.equal(second.calls, '');
  assert.deepEqual(verifyProgressionAudit(first.audit, accepting).actions, actions);
  assert.deepEqual(verifyProgressionAudit(second.audit, restoring).actions, []);
});

const extracted = new URL('../.local/unpacker/scripts/scripts/itms_manager.script', import.meta.url);
const missingStock = !existsSync(extracted) && 'Requires the locally extracted pinned Anomaly script';

function mockRecovery({ drift = false, lateReplay = false } = {}) {
  const temporary = mkdtempSync(join(tmpdir(), 'zonem-progression-recovery-'));
  const source = join(temporary, 'Game'), destination = join(temporary, 'Run');
  mkdirSync(source);
  const order = [];
  let runId, ownerLive, snapshot, staged;
  return {
    order, params: { source, destination, live: true },
    deps: {
      timeoutMs: 300,
      provision(name, directory) {
        assert.equal(name, realpathSync(source));
        mkdirSync(directory);
        return directory;
      },
      recover(original, replacement, settings) {
        assert.equal(basename(original), 'accept-worker');
        assert.equal(basename(replacement), 'restore-worker');
        assert.ok(ownerLive && snapshot);
        assert.equal(settings.level, 'l01_escape');
        assert.equal(existsSync(join(replacement, 'appdata')), false);
        order.push('recover committed copy');
        staged = true;
        return { stem: snapshot };
      },
      start(directory, settings) {
        assert.deepEqual(settings, { level: 'l01_escape', persist: true });
        const dir = join(directory, 'appdata', 'zonem');
        const scripts = join(directory, 'gamedata', 'scripts');
        const child = { exitCode: null, signalCode: null };
        const write = (file, data) => writeFileSync(join(dir, file), data);
        const accept = basename(directory) === 'accept-worker';
        const epoch = accept ? boot : nextBoot;
        write('worker-epoch.txt', epoch + '\n');
        if (accept) {
          runId = readFileSync(join(dir, 'progression-worker-arm.txt'), 'utf8').trim();
          assert.match(readFileSync(join(scripts, 'zonem_progression_worker.script'), 'utf8'), /zonem_progression_recovery_probe.baseline_ready/);
          write('progression-recovery-first.txt', sample({ runId }));
          write('progression-recovery-out.txt', sample({ runId, seq: 2, fields: state.accepted, observed: true }));
          write('progression-worker-result.txt', runId + ' accepted\n');
          write('progression-recovery-audit.txt', audit({ runId }));
          order.push('boot accept');
          ownerLive = true;
        } else {
          assert.ok(!ownerLive && staged);
          assert.equal(existsSync(join(dir, 'progression-worker-arm.txt')), false);
          assert.deepEqual(existsSync(join(scripts, 'zonem_progression_worker.script')), false);
          const fields = drift ? state.accepted.replace('1 1 1 selected', '1 0 1 selected') : state.accepted;
          write('progression-recovery-first.txt', sample({ runId, epoch, mode: 'restore', fields }));
          write('progression-recovery-out.txt', sample({ runId, epoch, mode: 'restore', seq: 2, fields: state.accepted }));
          write('progression-recovery-audit.txt', audit({ runId, epoch, mode: 'restore', events: ['watch'] }));
          order.push('boot restore');
        }
        return {
          dir, child,
          snapshot() {
            assert.equal(accept, true);
            snapshot = 'zonem_l01_escape_' + runId;
            write('worker-snapshot-saved.txt', `${snapshot} marshal\n`);
            write('progression-recovery-out.txt', sample({ runId, seq: 3, fields: state.accepted, observed: true }));
            order.push('snapshot');
            return { stem: snapshot };
          },
          stop() {
            child.exitCode = 0;
            if (accept) ownerLive = false;
            if (!accept && lateReplay)
              write('progression-recovery-audit.txt', audit({ runId, epoch, mode: 'restore', events: ['watch', 'companion'] }));
            order.push(accept ? 'stop accept' : 'stop restore');
          },
        };
      },
    },
  };
}

test('coordinator replaces the stopped actor process using the exact managed snapshot and no second driver', { skip: missingStock }, async () => {
  const { params, deps, order } = mockRecovery();
  const report = await runProgressionRecovery(params, deps);
  assert.equal(report.passed, true);
  assert.deepEqual(report.accepted.task, report.restored.task);
  assert.notEqual(report.accepted.bootEpoch, report.restored.bootEpoch);
  assert.deepEqual(report.restoreAudit.actions, []);
  assert.deepEqual(order, ['boot accept', 'snapshot', 'recover committed copy', 'stop accept', 'boot restore', 'stop restore']);
  assert.deepEqual(JSON.parse(readFileSync(join(params.destination, 'report.json'), 'utf8')), report);
});

test('coordinator rejects first-frame PDA drift and a callback replay after the final frame', { skip: missingStock }, async () => {
  for (const [fault, error] of [[{ drift: true }, /First restored task differs/],
    [{ lateReplay: true }, /Unexpected Fanatic dialogue side effects/]]) {
    const { params, deps, order } = mockRecovery(fault);
    await assert.rejects(runProgressionRecovery(params, deps), error);
    assert.equal(order.at(-1), 'stop restore');
    const report = JSON.parse(readFileSync(join(params.destination, 'report.json'), 'utf8'));
    assert.equal(report.passed, false);
    assert.match(report.error, error);
  }
});
