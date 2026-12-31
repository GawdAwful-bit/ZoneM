import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { renderProgressionWorker, runProgressionWorker, withoutStartupAutosave } from '../harness/progression-worker.mjs';

const stock = new URL('../.local/unpacker/scripts/scripts/itms_manager.script', import.meta.url);
const missingStock = !existsSync(stock) && 'Requires the locally extracted pinned Anomaly script';
const run = 'a'.repeat(32);

test('autosave overlay accepts only pinned stock and keeps the equipment and ammo paths', { skip: missingStock }, () => {
  const original = readFileSync(stock);
  const overlay = withoutStartupAutosave(original).toString('latin1');
  assert.match(overlay, /db\.actor:iterate_inventory\(damage_items,db\.actor\)/);
  assert.match(overlay, /give_info\("start_equippment_handled"\)/);
  assert.match(overlay, /Override ammo type if required/);
  assert.doesNotMatch(overlay, /exec_console_cmd\("save " \.\. user_name\(\) \.\. " - autosave"\)/);
  assert.throws(() => withoutStartupAutosave(Buffer.concat([original, Buffer.from('\n-- edited')])), /pinned Anomaly/);
});

test('Lua drives the guarded stock phrase once and waits for independent acceptance evidence', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.driver = renderProgressionWorker(run);
    lua.ctx.run = run;
    await lua.doString(String.raw`
      local callback, output, nonce, evidence, baseline, ready, rival
      local flags, calls = {}, {}
      local npc = {alive=function() return true end}
      local state, entry = 3, nil
      local actor = {alive=npc.alive, get_task=function() return nil end, get_task_state=function() return state end}
      db, task, level = {actor=actor}, {in_progress=1}, {name=function() return "l01_escape" end}
      task_manager = {get_task_manager=function() return {task_info={task_fanat_training_1=entry}} end}
      zonem_progression_probe = {fresh_baseline_observed=function() return baseline end,
        acceptance_observed=function() return evidence end}
      function device() return {precache_frame=0} end
      function has_alife_info(id)
        if id == "start_equippment_handled" then return ready end
        return flags[id] == true
      end
      function get_story_object(id) assert(id == "esc_2_12_stalker_fanat"); return npc end
      function get_object_squad(object) assert(object == npc); return {} end
      function give_info(id)
        assert(id == "fanat_training_start_done"); flags[id] = true; calls[#calls+1] = "info"
      end
      local function action(name, first, second, dlg, phrase)
        assert(first == npc and second == actor and dlg == "fanat_training_start" and phrase == "3")
        assert(flags.fanat_training_start_done)
        calls[#calls+1] = name
      end
      dialogs = {actor_stalker=function() return not rival end, is_actor_noob=function() return true end,
        give_suitable_ammo=function(...) action("ammo",...) end}
      dialogs_axr_companion = {become_actor_companion=function(...) action("companion",...) end}
      dialogs_mlr = {give_task_fanat_training_1=function(...)
        action("task",...); state, entry = 1, {stage=0,status="selected"}
      end}
      function getFS() return {update_path=function(_, root, file) assert(root=="$app_data_root$"); return file end} end
      io = {open=function(path, mode)
        if mode == "rb" then
          assert(path == "zonem/progression-worker-arm.txt")
          return {read=function() return nonce end, close=function() end}
        end
        assert(path == "zonem/progression-worker-result.txt" and mode == "wb")
        return {write=function(_, ...) output = table.concat({...}) end, close=function() end}
      end}
      function RegisterScriptCallback(name, fn) assert(name == "actor_on_update"); callback = fn end
      function printf(...) error("Unexpected stock callback failure") end

      assert(loadstring(driver))()
      on_game_start()
      assert(not callback)
      nonce = run .. "\n"
      on_game_start()
      callback()
      baseline = true
      callback()
      assert(#calls == 0 and not output)
      ready = true
      callback()
      assert(table.concat(calls, ",") == "info,companion,task,ammo")
      callback()
      assert(not output)
      evidence = true
      callback()
      callback()
      assert(#calls == 4 and output == run .. " accepted\n")

      assert(loadstring(driver))()
      calls, output, flags, rival = {}, nil, {}, true
      on_game_start()
      callback()
      assert(#calls == 0 and output == run .. " stock-precondition-failed\n")
    `);
  } finally {
    lua.global.close();
  }
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-progression-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'Game');
  mkdirSync(join(source, 'bin'), { recursive: true });
  mkdirSync(join(source, 'db'));
  writeFileSync(join(source, 'bin', 'AnomalyDX11.exe'), 'fixture only');
  writeFileSync(join(source, 'fsgame.ltx'), '$app_data_root$ = true|false|$fs_root$|appdata\\\n');
  return { source, destination: join(dir, 'NewWorker'), live: true };
}

function stub(receipt = true) {
  const child = { exitCode: null, signalCode: null };
  const start = async (root, settings) => {
    assert.deepEqual(settings, { level: 'l01_escape', persist: false });
    assert.ok(existsSync(join(root, '.zonem-host')));
    const dir = join(root, 'appdata', 'zonem');
    const run = readFileSync(join(dir, 'progression-worker-arm.txt'), 'utf8').trim();
    mkdirSync(join(root, 'appdata', 'zonem_saves'));
    mkdirSync(join(root, 'appdata', 'logs'));
    assert.match(readFileSync(join(root, 'gamedata', 'scripts', 'itms_manager.script'), 'latin1'), /Disposable progression worker skips/);
    if (receipt) writeFileSync(join(dir, 'progression-worker-result.txt'), run + ' accepted\n');
    return { child, dir, stop: async () => {
      child.exitCode = 0;
      const marker = `ZONEM_PROGRESSION_V1 ${run} `;
      writeFileSync(join(root, 'appdata', 'logs', 'engine.log'),
        ['BEGIN', '1 1 l01_escape missing - - 0 0 0 0', '1 2 l01_escape in_progress 0 selected 1 0 0 0']
          .map((line) => marker + line).join('\n'));
    } };
  };
  return { start, child };
}

test('provisions a fresh copy and verifies the flushed log after normal no-save shutdown', { skip: missingStock }, async (t) => {
  const options = fixture(t);
  const { start, child } = stub();
  const result = await runProgressionWorker(options, { start });
  assert.equal(child.exitCode, 0);
  assert.equal(result.check, 'accept');
  assert.equal(result.saves, 0);
  assert.equal(existsSync(join(result.worker, 'gamedata', 'scripts', 'itms_manager.script')), false);
  assert.equal(existsSync(join(result.worker, 'appdata', 'zonem', 'progression-worker-arm.txt')), false);
  assert.equal(existsSync(join(options.source, 'appdata')), false);
  await assert.rejects(runProgressionWorker(options, { start }), /new disposable worker directory/);
});

test('a missing acceptance receipt times out and still stops the worker and removes the driver', { skip: missingStock }, async (t) => {
  const options = fixture(t);
  const { start, child } = stub(false);
  await assert.rejects(runProgressionWorker(options, { start, timeoutMs: 10 }),
    (error) => /Timed out/.test(error.cause?.message));
  assert.equal(child.exitCode, 0);
  assert.equal(existsSync(join(options.destination, 'gamedata', 'scripts', 'zonem_progression_worker.script')), false);
});

test('requires the explicit live flag before provisioning', async () => {
  await assert.rejects(runProgressionWorker({ source: 'Game', destination: 'Worker' }), /--live/);
});

test('only an internal startup transfer completed before progression can be cleaned up', {skip:missingStock}, async t => {
  for (const valid of [true,false]) {
    const options=fixture(t);
    const worker=stub();
    const start=async (root,opts)=>{
      const host=await worker.start(root,opts);
      const stop=host.stop;
      host.stop=async ()=>{
        await stop();
        const file=join(root,'appdata','logs','engine.log');
        const original=readFileSync(file,'utf8');
        const transfer="* Game Player - autosave.scop is successfully saved to file 'game/player - autosave.scop'\n"+
          "* Game player - autosave is successfully loaded from file 'game/player - autosave.scop'\n";
        writeFileSync(file,valid?transfer+original:original+'\n'+transfer);
        for(const ext of ['scop','scoc']) writeFileSync(join(root,'appdata','zonem_saves','player - autosave.'+ext),'fixture');
      };
      return host;
    };
    const probe=runProgressionWorker(options,{start});
    if(valid){
      const result=await probe;
      assert.equal(result.startupTransfers,1);
      assert.equal(result.saves,0);
    }else await assert.rejects(probe,/Unexpected native save/);
  }
});
