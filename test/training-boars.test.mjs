import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Lua } from 'wasmoon-lua5.1';
import { openWorld } from '../src/persistence.mjs';
import { openTraining } from '../src/training.mjs';
import { cordonSpawn } from '../src/world.mjs';
import { parseTrainingBoarsObservation as parse, renderTrainingBoarsProbe, runTrainingBoars } from '../harness/training-boars.mjs';

const task = 'task_fanat_training_1';
const boot = '3'.repeat(29);
const run = '4'.repeat(32);
const checkpoint = 'zonem_l01_escape_' + '5'.repeat(32);
const accepted = {
  version: 1, run: '6'.repeat(32), mode: 'accept', level: 'l01_escape', bootEpoch: '1'.repeat(29), sequence: 5,
  task: { id: task, native: 'in_progress', present: true, active: true, luaPresent: true, stage: 0, status: 'selected',
    info: { started: true, artefact: false, returned: false, giverDied: false } },
  effects: { info: 1, received: 1, companion: 1, task: 1, ammo: 1 },
};
const restored = { ...accepted, mode: 'restore', bootEpoch: '2'.repeat(29), sequence: 1,
  effects: { info: 0, received: 0, companion: 0, task: 0, ammo: 0 } };
const prefix = `ZM_TRAINING_BOARS_1 ${run} ${boot}`;
const before = `${prefix} 1 l01_escape ${task} before task_fanat_training_1_3 esc_2_12_stalker_fanat 0\nEND\n`;
const after = `${prefix} 5 l01_escape ${task} after task_fanat_training_1_4 esc_1_11_kmb_restr 1\nEND\n`;

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-training-boars-'));
  const path = join(root, 'world.sqlite');
  const db = new DatabaseSync(path);
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const world = openWorld(db);
  const characters = ['alpha', 'bravo'].map(id => ({ id, characterId: world.character(id).id }));
  world.checkpoint(characters.map(({ id, characterId }, i) => ({ characterId, pose: { id, ...cordonSpawn(i) } })));
  const [alpha, bravo] = characters.map(row => row.characterId);
  const worker = '7'.repeat(32);
  const training = openTraining(db);
  const acceptance = training.reserve({ worker, characterId: alpha, workerEpoch: accepted.bootEpoch });
  assert.ok(acceptance);
  const scope = { worldId: world.worldId, characterId: alpha, worker, checkpoint, workerEpoch: boot, run };
  return { path, training, scope, bravo, accept: () => training.confirm(acceptance, { accepted, restored, checkpoint }) };
}

test('boar dialogue observation rejects partial, conflicting or unrelated frames', () => {
  const scope = { run, workerEpoch: boot };
  assert.equal(parse(before, scope).phase, 'before');
  assert.equal(parse(after, scope).receipts, 1);
  for (const invalid of [after.slice(0, -2), after + '\n', after.replace(run, '0'.repeat(32)),
    after.replace(boot, '9'.repeat(29)), after.replace('1_4', '1_3'), after.replace(' 1\n', ' 0\n'),
    before.replace('esc_2_12_stalker_fanat', 'other'), after.replace(' 5 ', ' 9007199254740992 ')]) {
    assert.equal(parse(invalid, scope), undefined);
  }
});

test('only the accepted owner can reserve and confirm one ordered step across connections', t => {
  const { path, training, scope, bravo, accept } = setup(t);
  const second = new DatabaseSync(path);
  try {
    const retry = openTraining(second);
    const baseline = parse(before, scope), result = parse(after, scope);
    assert.equal(training.reserveBoars(scope, baseline), undefined);
    assert.equal(accept(), true);
    assert.equal(retry.reserveBoars({ ...scope, characterId: bravo }, baseline), undefined);
    assert.equal(retry.reserveBoars({ ...scope, checkpoint: checkpoint.replaceAll('5', '8') }, baseline), undefined);
    const action = training.reserveBoars(scope, baseline);
    assert.ok(action);
    assert.equal(retry.reserveBoars(scope, baseline), undefined);
    assert.equal(retry.boars(scope.worldId, scope.characterId), undefined);
    assert.equal(retry.confirmBoars({ ...scope, characterId: bravo }, action, result), false);
    assert.equal(retry.confirmBoars({ ...scope, workerEpoch: restored.bootEpoch }, action,
      { ...result, bootEpoch: restored.bootEpoch }), false);
    assert.equal(retry.confirmBoars(scope, action, { ...result, sequence: baseline.sequence }), false);
    assert.equal(retry.confirmBoars(scope, action, { ...result, target: baseline.target }), false);
    assert.equal(retry.confirmBoars(scope, action, result), true);
    assert.equal(training.confirmBoars(scope, action, result), false);
  } finally {
    second.close();
  }
  const reopened = new DatabaseSync(path);
  try {
    const persisted = openTraining(reopened);
    assert.deepEqual(persisted.boars(scope.worldId, scope.characterId),
      { id: task, stage: 0, title: 'task_fanat_training_1_4', target: 'esc_1_11_kmb_restr' });
    assert.equal(persisted.boars(scope.worldId, bravo), undefined);
    assert.equal(persisted.boars('other-world', scope.characterId), undefined);
    assert.deepEqual(persisted.snapshot(scope.worldId, scope.characterId), { id: task, stage: 0, status: 'selected' });
  } finally { reopened.close(); }
});

test('disposable harness dispatches stock input once and withholds uncertain transitions', async t => {
  const { training, scope, bravo, accept } = setup(t);
  assert.equal(accept(), true);
  let calls = 0;
  const harness = { disposable: true, training, scope,
    readObservation: phase => phase === 'before' ? before : after.slice(0, 20),
    playStockDialogue: () => { calls++; } };
  await assert.rejects(runTrainingBoars({ ...harness, disposable: false }), /disposable/);
  assert.equal(await runTrainingBoars({ ...harness, scope: { ...scope, characterId: bravo } }), false);
  assert.equal(await runTrainingBoars(harness), false);
  assert.equal(await runTrainingBoars({ ...harness, readObservation: phase => phase === 'before' ? before : after }), false);
  assert.equal(calls, 1);
  assert.equal(training.boars(scope.worldId, scope.characterId), undefined);
});

test('Lua waits for stock squad, dialogue receipt and exact PDA update before confirming', async t => {
  const { training, scope, accept } = setup(t);
  assert.equal(accept(), true);
  const lua = await Lua.create();
  try {
    Object.assign(lua.ctx, { script: renderTrainingBoarsProbe(run), epoch: boot });
    await lua.doString(String.raw`
      local callbacks, files, clock = {}, {['zonem/worker-epoch.txt'] = epoch .. '\n'}, 0
      local task_id = 'task_fanat_training_1'
      local done_info = 'fanat_training_boars_death_done'
      local dead, done, updated = false, false, false
      local native = {get_id=function() return task_id end,
        get_title=function() return updated and 'translated:task_fanat_training_1_4' or 'task_fanat_training_1_3' end,
        get_map_object_id=function() return updated and 2 or 1 end,
        get_map_location=function() return 'secondary_task_location' end}
      local current = { stage=0, status='selected', current_title='task_fanat_training_1_3', current_target=1 }
      local targets = {'esc_2_12_stalker_fanat', 'esc_1_11_kmb_restr'}
      db = {actor={alive=function() return true end, get_task_state=function() return 1 end,
        get_task=function() return native end, is_active_task=function(_, obj) return obj == native end}}
      task, level, game = {in_progress=1}, {present=function() return true end, name=function() return 'l01_escape' end},
        {translate_string=function(key) return 'translated:' .. key end}
      task_manager = {get_task_manager=function() return {task_info = {[task_id]=current}} end}
      function get_story_object_id(key) for id, name in ipairs(targets) do if name == key then return id end end end
      function get_object_story_id(id) return targets[id] end
      function device() return {precache_frame=0} end
      function time_global() return clock end
      function has_alife_info(id)
        return id == 'fanat_training_start_done' or (dead and id == 'esc_5_12_boars_training_squad_death')
          or (done and id == done_info)
      end
      function getFS() return {update_path=function(_, _, leaf) return leaf end} end
      function RegisterScriptCallback(name, callback) callbacks[name] = callback end
      io.open = function(path, mode)
        if mode == 'rb' and not files[path] then return nil end
        return {read=function(_, size) return files[path]:sub(1, size) end,
          write=function(_, value) files[path] = value; return true end,
          close=function() return true end}
      end
      local function tick()
        clock = clock + 100
        callbacks.actor_on_update()
        return files['zonem/training-boars-out.txt']
      end
      assert(loadstring(script))(); on_game_start()
      callbacks.actor_on_first_update()
      assert(tick() == '')
      dead = true
      observed_before = tick()
      function stock_input()
        done = true
        assert(tick() == '')
        callbacks.actor_on_info_callback(db.actor, done_info)
        assert(tick() == '')
        updated = true
        current.current_title, current.current_target = 'task_fanat_training_1_4', 2
        observed_after = tick()
      end
      function invalidate()
        callbacks.actor_on_info_callback(db.actor, done_info)
        assert(tick() == '')
        assert(loadstring(script))(); on_game_start()
        assert(files['zonem/training-boars-out.txt'] == '')
      end
    `);
    assert.equal(parse(lua.ctx.observed_before, scope).phase, 'before');
    assert.equal(await runTrainingBoars({ disposable: true, training, scope,
      readObservation: phase => lua.ctx[`observed_${phase}`], playStockDialogue: () => lua.doString('stock_input()') }), true);
    await lua.doString('invalidate()');
  } finally { lua.global.close(); }
});
