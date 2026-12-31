import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { parseNativeTaskDisplay, runTaskDisplay, taskDisplayEvidence } from '../harness/task-display.mjs';
import { selectTaskCheckpoint, stageTaskCheckpoint, trainingIdentities } from '../harness/task-display-source.mjs';

const run = 'a'.repeat(32);
const frame = (seq, state, id = 120, nonce = run) => 'ZM_TASK_DISPLAY_1 ' + nonce + ' ' + seq + ' ' + state + ' ' + id + '\nEND\n';
const checkpoint = 'zonem_l01_escape_' + '1'.repeat(32);
const record = (stem, save = 'save', marshal = 'marshal') => {
  const digest = bytes => ({ size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  return { version: 1, level: 'l01_escape', stem, ...digest(save), companion: digest(marshal) };
};

test('entry requires explicit opt-in before inspecting paths', async () => {
  await assert.rejects(runTaskDisplay({}), /--live/);
});

test('requires independent readbacks in order at the same native anchor', () => {
  const baseline = parseNativeTaskDisplay(frame(1, 'absent'), run);
  const visible = parseNativeTaskDisplay(frame(2, 'visible'), run);
  const withdrawn = parseNativeTaskDisplay(frame(3, 'absent'), run);
  assert(taskDisplayEvidence(visible, 'visible', baseline));
  assert(taskDisplayEvidence(withdrawn, 'absent', visible));
  assert.equal(taskDisplayEvidence(baseline, 'absent', visible), false);
  assert.equal(taskDisplayEvidence(parseNativeTaskDisplay(frame(3, 'absent', 121), run), 'absent', visible), false);
  assert.equal(parseNativeTaskDisplay(frame(3, 'absent', 120, 'b'.repeat(32)), run), undefined);
  assert.equal(parseNativeTaskDisplay(frame(3, 'absent').slice(0, -2), run), undefined);
  assert.throws(() => parseNativeTaskDisplay(frame(3, 'visible', 65535), run), /Malformed/);
  assert.throws(() => parseNativeTaskDisplay(frame(0, 'absent'), run), /Malformed/);
});

test('pins the exact retained checkpoint, including both copied digests', async () => {
  const newer = 'zonem_l01_escape_' + '2'.repeat(32);
  const previous = record(checkpoint);
  const manifest = { ...record(newer), previous };
  assert.deepEqual(selectTaskCheckpoint(manifest, checkpoint), previous);
  assert.throws(() => selectTaskCheckpoint(record(newer), checkpoint), /exact training checkpoint/);
  assert.throws(() => selectTaskCheckpoint({ ...previous, companion: null }, checkpoint), /Marshal/);

  const dirs = Array.from({ length: 3 }, () => realpathSync(mkdtempSync(join(tmpdir(), 'zonem-task-display-'))));
  const [saves, good, corrupt] = dirs;
  const manifestPath = join(saves, 'zonem-l01_escape.json');
  const save = join(saves, checkpoint + '.scop');
  const marshal = join(saves, checkpoint + '.scoc');
  const input = { saves, manifest: manifestPath, checkpoint: previous, assertStopped() {} };
  try {
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(save, 'save');
    writeFileSync(marshal, 'marshal');
    await stageTaskCheckpoint(input, good);
    const installed = join(good, 'appdata', 'zonem_saves');
    assert.deepEqual(JSON.parse(readFileSync(join(installed, 'zonem-l01_escape.json'))), previous);
    assert.equal(readFileSync(join(installed, checkpoint + '.scoc'), 'utf8'), 'marshal');
    writeFileSync(marshal, 'MARSHAL');
    await assert.rejects(stageTaskCheckpoint(input, corrupt), /fingerprint/);
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true });
  }
});

test('requires exactly one confirmed owner bound to the checkpoint and both boot epochs', () => {
  const db = new DatabaseSync(':memory:');
  const alpha = randomUUID(), bravo = randomUUID();
  const source = '1'.repeat(29), loaded = '2'.repeat(29), worldId = 'b'.repeat(32);
  try {
    db.exec('CREATE TABLE world_meta(key,value); CREATE TABLE characters(player,character_id,level); ' +
      'CREATE TABLE native_training(character,source,loaded,checkpoint);');
    db.prepare("INSERT INTO world_meta VALUES('world_id',?)").run(worldId);
    db.prepare("INSERT INTO characters VALUES('alpha',?,'l01_escape'),('bravo',?,'l01_escape')").run(alpha, bravo);
    db.prepare('INSERT INTO native_training VALUES(?,?,?,?)').run(alpha, source, loaded, checkpoint);
    const evidence = { source, loaded, checkpoint: { stem: checkpoint } };
    assert.deepEqual(trainingIdentities(db, evidence), { worldId, alpha, bravo });
    assert.throws(() => trainingIdentities(db, { ...evidence, loaded: source }), /exact native checkpoint/);
    db.prepare('UPDATE native_training SET character=?').run(bravo);
    assert.throws(() => trainingIdentities(db, evidence), /expected owner/);
  } finally {
    db.close();
  }
});

test('Lua observer reports only exact native hint readback and fails on a stock task or foreign spot', async () => {
  const lua = await Lua.create();
  const script = readFileSync(new URL('../harness/task-display.script', import.meta.url), 'utf8')
    .replace('__TASK_DISPLAY_RUN__', run);
  try {
    await lua.doString([
      'tick_time, rows, info = 0, {}, {}',
      'function time_global() return tick_time end',
      'function RegisterScriptCallback(_, fn) callback = fn end',
      'function getFS() return {update_path=function(_,_,path) return path end} end',
      "io.open = function(path, mode)",
      "  if mode == 'rb' and armed then return {read=function() return '" + run + "\\n' end,close=function() end} end",
      "  if mode == 'wb' then return {write=function(_,value) output=value end,close=function() end} end",
      'end',
      'level = {present=function() return true end, name=function() return "l01_escape" end}',
      'level.map_get_object_spots_by_id = function(id) assert(id==120) return rows end',
      'level.map_add_object_spot = function() error("map mutation") end',
      'level.map_remove_object_spot = level.map_add_object_spot',
      'game = {translate_string=function(k) assert(k=="task_fanat_training_1_1") return "Stock title" end}',
      'function get_story_object_id(s) if s == "esc_2_14_boars_kmb_restr" then return 120 end end',
      'function get_object_story_id(id) if id == 120 then return "esc_2_14_boars_kmb_restr" end end',
      'function alife() return {object=function(_,id) assert(id==120) return {m_game_vertex_id=630,m_level_vertex_id=260611,',
      '  section_name=function() return "space_restrictor" end} end} end',
      'db = {actor={alive=function() return true end,get_task=function(_,_,flag) assert(flag==false) return native end}}',
      'task_manager = {get_task_manager=function() return {task_info=info} end}',
      'function has_alife_info() return false end',
      'function sample() tick_time=tick_time+100;callback() end',
      script,
      'on_game_start();sample();assert(output==nil)',
    ].join('\n'));
    async function observe(setup, seq, state) {
      await lua.doString(setup + ';sample()');
      assert.equal(await lua.doString('return output'), frame(seq, state));
    }
    await observe('armed=true', 1, 'absent');
    await observe('rows={{spot_type="secondary_task_location",text="[ZoneM] Stock title"}}', 2, 'visible');
    await observe('rows[2]={spot_type="secondary_task_location",text="foreign"}', 3, 'unexpected-spot');
    await observe('rows={};native={}', 4, 'local-task');
    await observe('native=nil;info.task_fanat_training_1={}', 5, 'local-task');
    await observe('info={}', 6, 'absent');
  } finally {
    lua.global.close();
  }
});
