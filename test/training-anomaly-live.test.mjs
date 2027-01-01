import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { loadAnomalySource, parseAnomalyAudit, parseAnomalyObservation, renderAnomalyDialog,
  renderAnomalyProbe, runTrainingAnomalyLive } from '../harness/training-anomaly-live.mjs';
import { stageTaskCheckpoint } from '../harness/task-display-source.mjs';

const run = 'a'.repeat(32), epoch = '1'.repeat(29);
const scope = { run, epoch, mode: 'drive' };
const stock = new URL('../.local/unpacker/config/configs/gameplay/dialogs_escape.xml', import.meta.url);
const hash = input => createHash('sha256').update(input).digest('hex');

test('overlay changes only anomaly reply presentation in the exact pinned stock file', { skip: !existsSync(stock) }, () => {
  const bytes = readFileSync(stock);
  let patched = renderAnomalyDialog(bytes).toString('latin1');
  const id = 'fanat_training_anomaly_reached';
  const start = patched.indexOf(`<dialog id="${id}" priority="1">`);
  const end = patched.indexOf('</dialog>', start);
  let block = patched.slice(start, end).replace(' priority="1"', '');
  for (const phrase of [1, 3, 5, 7, 9]) block = block.replace('<text></text>', `<text>${id}_${phrase}</text>`);
  patched = patched.slice(0, start) + block + patched.slice(end);
  assert.equal(patched, bytes.toString('latin1'));
  assert.throws(() => renderAnomalyDialog(Buffer.from('wrong edition')), /SHA-256 mismatch/);
});

test('refuses wrong epochs, duplicated stock effects and a PDA result without its Medusa ID', () => {
  const frame = `training-anomaly-v1 ${run} ${epoch} drive 5 ready task_fanat_training_1_9 - 25 0\nEND\n`;
  assert.equal(parseAnomalyObservation(frame, scope).medusa, 25);
  assert.equal(parseAnomalyObservation(frame.slice(0, -1), scope), undefined);
  assert.throws(() => parseAnomalyObservation(frame, { ...scope, mode: 'restore' }), /frame scope/);
  assert.throws(() => parseAnomalyObservation(frame.replace(' 25 ', ' - '), scope), /Medusa proof/);
  const audit = list => list.map(name => `${run} ${epoch} ${name}\n`).join('');
  assert.throws(() => parseAnomalyAudit(audit(['ready drive', 'contact ok', 'contact ok']), scope), /replayed/);
  assert.throws(() => parseAnomalyAudit(audit(['ready drive', 'refused lua-vm-restarted']), scope), /lua-vm-restarted/);
  assert.throws(() => parseAnomalyAudit(audit(['ready restore', 'contact ok']), { ...scope, mode: 'restore' }), /replayed/);
});

test('exact retained return save and owner receipt are required before staging a cold copy', async t => {
  await assert.rejects(runTrainingAnomalyLive({}), /--live/);
  const base = mkdtempSync(join(tmpdir(), 'zonem-anomaly-checkpoint-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'boars');
  const native = join(root, 'progress-worker', 'appdata', 'zonem_saves');
  mkdirSync(native, { recursive: true });
  const stem = 'zonem_l01_escape_' + 'b'.repeat(32), acceptance = 'zonem_l01_escape_' + 'c'.repeat(32);
  const version = 1, level = 'l01_escape';
  const file = 'native save fixture', companion = 'Marshal fixture';
  const checkpoint = { version, level, stem, size: file.length, sha256: hash(file),
    companion: { size: companion.length, sha256: hash(companion) } };
  writeFileSync(join(native, stem + '.scop'), file);
  writeFileSync(join(native, stem + '.scoc'), companion);
  writeFileSync(join(native, 'zonem-l01_escape.json'), JSON.stringify({
    ...checkpoint, stem: 'zonem_l01_escape_' + 'd'.repeat(32), previous: checkpoint,
  }));
  const identity = { worldId: 'c'.repeat(32), worker: 'd'.repeat(32), owner: 'alpha-id', other: 'bravo-id' };
  const report = { passed: true, unattended: true, ownerOnly: true, replayRefused: true, run, progressEpoch: epoch,
    progressCheckpoint: stem, checkpoint: acceptance, identity, pin: { engineSha256: hash('engine') },
    after: { title: 'task_fanat_training_1_4', target: 'esc_1_11_kmb_restr', bootEpoch: epoch, run, receipts: 1, sequence: 4 } };
  const reportPath = join(root, 'training-boars-live-report.json');
  writeFileSync(reportPath, JSON.stringify(report));
  const db = new DatabaseSync(join(root, 'training.sqlite'));
  db.exec(`CREATE TABLE world_meta(key,value);
    CREATE TABLE characters(player,character_id,level);
    CREATE TABLE native_training(worker,character,checkpoint,loaded);
    CREATE TABLE native_training_boars(worker,run,epoch,observed);`);
  db.prepare('INSERT INTO world_meta VALUES (?,?)').run('world_id', identity.worldId);
  const insert = db.prepare('INSERT INTO characters VALUES (?,?,?)');
  insert.run('alpha', identity.owner, level);
  insert.run('bravo', identity.other, level);
  db.prepare('INSERT INTO native_training VALUES (?,?,?,?)').run(identity.worker, identity.owner, acceptance, epoch);
  db.prepare('INSERT INTO native_training_boars VALUES (?,?,?,?)').run(identity.worker, run, epoch, 4);
  db.close();
  const source = loadAnomalySource(root);
  assert.equal(source.input.checkpoint.stem, stem);
  const fresh = join(root, 'fresh');
  mkdirSync(fresh);
  await stageTaskCheckpoint(source.input, fresh);
  assert.equal(readFileSync(join(fresh, 'appdata', 'zonem_saves', stem + '.scoc'), 'utf8'), companion);
  assert.equal(JSON.parse(readFileSync(join(fresh, 'appdata', 'zonem_saves', 'zonem-l01_escape.json'))).stem, stem);
  await t.test('controller seals and cold-loads the new checkpoint on a separate hidden epoch', {
    skip: process.platform !== 'win32' || !existsSync(stock) ||
      !existsSync(new URL('../dedicated/WorkerWindow.exe', import.meta.url)),
  }, async () => {
    const game = join(base, 'game'), output = join(base, 'run');
    mkdirSync(join(game, 'bin'), { recursive: true });
    writeFileSync(join(game, 'bin', 'AnomalyDX11.exe'), 'engine');
    const workers = [];
    const result = await runTrainingAnomalyLive({ source: game, training: root, root: output, live: true, waitSeconds: 3 }, {
      notify() {},
      provision(_, destination) { mkdirSync(destination); return destination; },
      async start(destination, { authorizeBoot }) {
        const restore = destination.endsWith('restore-worker');
        const mode = restore ? 'restore' : 'drive', boot = (restore ? '3' : '2').repeat(29);
        assert.equal(process.env.ZONEM_SHOW_WORKER, '0');
        assert.equal(authorizeBoot({ level, epoch: boot }), true);
        const overlay = join(destination, 'gamedata', 'configs', 'gameplay', 'dialogs_escape.xml');
        assert.equal(existsSync(overlay), !restore);
        const script = readFileSync(join(destination, 'gamedata', 'scripts', 'zonem_training_anomaly_live.script'), 'utf8');
        const id = /^local run, mode = "([a-f0-9]{32})"/m.exec(script)[1];
        assert.equal(readFileSync(join(destination, 'appdata', 'zonem_saves',
          (restore ? workers[0].saved : stem) + '.scop'), 'utf8'), file);
        const dir = join(destination, 'appdata', 'zonem');
        mkdirSync(dir, { recursive: true });
        const write = (name, value) => writeFileSync(join(dir, name), value);
        const emit = (state, events) => {
          write('training-anomaly-audit.txt', ['ready ' + mode, ...events].map(e => `${id} ${boot} ${e}\n`).join(''));
          write('training-anomaly-out.txt', `training-anomaly-v1 ${id} ${boot} ${mode} ${state}\nEND\n`);
        };
        const ready = '4 ready task_fanat_training_1_9 - 25 0';
        const touched = ['contact ok', 'visit ok'];
        write('worker-epoch.txt', boot + '\n');
        emit(restore ? ready : '1 baseline task_fanat_training_1_4 esc_1_11_kmb_restr - 0', []);
        let interval;
        if (!restore) interval = setInterval(() => {
          if (existsSync(join(dir, 'training-anomaly-dialogue.txt'))) {
            emit(ready, [...touched, 'dialogue ok', 'info ok', 'spawn ok', 'medusa 25',
              'leave ok', 'detector ok', 'box ok', 'vodka ok', 'bolts ok', 'closed ok']);
            clearInterval(interval);
          } else if (existsSync(join(dir, 'training-anomaly-contact.txt'))) {
            emit('2 visited task_fanat_training_1_5 esc_2_12_stalker_fanat - 0', touched);
          }
        }, 25);
        const child = { exitCode: null, signalCode: null };
        const saved = 'zonem_l01_escape_' + 'e'.repeat(32);
        const worker = { dir, child, saved, async snapshot() {
          const saves = join(destination, 'appdata', 'zonem_saves');
          writeFileSync(join(saves, saved + '.scop'), file);
          writeFileSync(join(saves, saved + '.scoc'), companion);
          writeFileSync(join(saves, 'zonem-l01_escape.json'), JSON.stringify({ ...checkpoint, stem: saved }));
          write('worker-snapshot-saved.txt', saved + ' marshal\n');
          return { stem: saved };
        }, async stop() {
          clearInterval(interval);
          child.exitCode = 0;
        } };
        workers.push(worker);
        return worker;
      },
    });
    assert.equal(result.passed, true);
    assert.equal(result.driverEpoch, '2'.repeat(29));
    assert.equal(result.restoreEpoch, '3'.repeat(29));
    assert.equal(result.advanced.medusa, result.restored.medusa);
    assert.ok(workers.every(worker => worker.child.exitCode === 0));
  });
  writeFileSync(reportPath, JSON.stringify({ ...report, after: { ...report.after, sequence: 5 } }));
  assert.throws(() => loadAnomalySource(root), /durable boar owner receipt/);
});

test('Lua waits for the stock restrictor and dispatches only native talk before observing the six stock actions', async () => {
  const lua = await Lua.create();
  try {
    Object.assign(lua.ctx, { source: renderAnomalyProbe(run, 'drive'), run, epoch });
    await lua.doString(String.raw`
      local callbacks, files, now = {}, {}, 0
      local dialog, task_id = 'fanat_training_anomaly_reached', 'task_fanat_training_1'
      local done, visited, talking, start_dialog, item
      local area, fanatic = 'esc_1_11_kmb_restr', 'esc_2_12_stalker_fanat'
      local function point(x)
        return {x=x, distance_to=function(self, other) return math.abs(self.x - other.x) end}
      end
      function vector() return {set=function(_, x) return point(x) end} end
      local actor_pos = point(0)
      local zone = {section=function() return 'space_restrictor' end,
        position=function() return point(12) end, inside=function(_, p) return math.abs(p.x - 12) <= 1 end}
      local native = {get_id=function() return task_id end,
        get_title=function() return 'task_fanat_training_1_' .. (done and '9' or (visited and '5' or '4')) end,
        get_map_object_id=function() return done and 65535 or (visited and 19 or 18) end,
        get_map_location=function() return done and '' or 'secondary_task_location' end}
      local npc = {id=function() return 19 end, position=function() return point(21) end,
        alive=function() return true end, is_talking=function() return false end,
        is_talk_enabled=function() return true end,
        set_start_dialog=function(_, d) start_dialog=d end, restore_default_start_dialog=function() start_dialog=nil end}
      local native_objects = {
        [18]={m_game_vertex_id=386, position=point(12)},
        [19]={m_game_vertex_id=386, position=point(21)},
      }
      local sim = {level_name=function() return 'l01_escape' end, objects=function() return item and {[25]=item} or {} end}
      function alife() return sim end
      function game_graph() return {valid_vertex_id=function(_, id) return id == 386 end,
        vertex=function() return {level_id=function() return 1 end} end} end
      function get_story_object_id(key) return key == area and 18 or 19 end
      function get_object_story_id(id) return id == 18 and area or fanatic end
      function get_story_se_object(key) return native_objects[get_story_object_id(key)] end
      function get_story_object() return npc end
      function has_alife_info(key)
        return (key == 'visit_esc_1_11_kmb_restr' and visited) or (key == 'fanat_training_anomaly_reached_done' and done) or
          key == 'fanat_training_start_done' or key == 'fanat_training_boars_death_done'
      end
      local count = 0
      local function stock_action() count=count+1 end
      dialogs_mlr = {
        spawn_1_11_af_medusa_kmb=function()
          count=count+1
          item={id=25, parent_id=65535, m_game_vertex_id=386, position=point(-249.4523),
            section_name=function() return 'af_medusa' end}
        end,
        give_det_adva_from_fanat=stock_action, give_lead_box_from_fanat=stock_action,
        give_antirad_from_fanat=stock_action, give_bolts_from_fanat=stock_action,
      }
      dialogs_axr_companion = {remove_companions_from_squad=stock_action}
      local actor = {id=function() return 0 end, alive=function() return true end, get_task_state=function() return 1 end,
        get_task=function() return native end, is_active_task=function(_, record) return record == native end,
        position=function() return actor_pos end,
        set_actor_position=function(_, pos, skip, keep) assert(not skip and not keep); actor_pos=pos end,
        is_talking=function() return talking == true end, get_talking_npc=function() return npc end,
        stop_talk=function() talking=false end}
      function actor:run_talk_dialog(partner, forced)
        assert(visited and not done and partner == npc and not forced and start_dialog == dialog)
        talking=true; done=true
        callbacks.actor_on_info_callback(actor, 'fanat_training_anomaly_reached_done')
        dialogs_mlr.spawn_1_11_af_medusa_kmb(actor,npc,dialog,'1')
        dialogs_axr_companion.remove_companions_from_squad(actor,npc,dialog,'1')
        dialogs_mlr.give_det_adva_from_fanat(npc,actor,dialog,'2')
        dialogs_mlr.give_lead_box_from_fanat(npc,actor,dialog,'4')
        dialogs_mlr.give_antirad_from_fanat(npc,actor,dialog,'6')
        dialogs_mlr.give_bolts_from_fanat(npc,actor,dialog,'8')
      end
      db, task = {actor=actor}, {in_progress=1}
      level = {present=function() return true end, name=function() return 'l01_escape' end,
        object_by_id=function(id) return id == 18 and zone or npc end, vertex_id=function(p) return p.x end,
        vertex_position=point, vertex_in_direction=function(id, _, range) return id+range end}
      game = {translate_string=function(title) return title end}
      task_manager = {get_task_manager=function()
        local target; if not done then target=visited and 19 or 18 end
        return {task_info={[task_id]={stage=0,status='selected',current_title=native:get_title(),current_target=target}}}
      end}
      function device() return {precache_frame=0} end
      function time_global() return now end
      function getFS() return {update_path=function(_, _, leaf) return leaf end} end
      function RegisterScriptCallback(name, cb) callbacks[name]=cb end
      function printf(...) end
      io.open = function(path, mode)
        if mode == 'rb' and not files[path] then return end
        if mode == 'wb' then files[path]='' end
        return {read=function(_, n) return files[path]:sub(1,n) end,
          write=function(_, ...) files[path]=(files[path] or '')..table.concat({...}); return true end,
          close=function() return true end}
      end
      local function tick() now=now+200; callbacks.actor_on_update() end
      local function arm(key) files['zonem/training-anomaly-'..key..'.txt']=run..' '..epoch..'\n' end
      local out = 'zonem/training-anomaly-out.txt'
      files['zonem/worker-epoch.txt']=epoch..'\n'
      assert(loadstring(source))(); on_game_start()
      tick(); baseline=files[out]
      arm('contact'); tick(); assert(zone:inside(actor_pos) and not visited and count == 0)
      visited=true; callbacks.actor_on_info_callback(actor,'visit_esc_1_11_kmb_restr')
      tick(); arrived=files[out]; assert(count == 0)
      arm('dialogue'); tick(); tick(); tick(); tick()
      assert(count == 6 and not talking and not start_dialog)
      result=files[out]
      audit=files['zonem/training-anomaly-audit.txt']
    `);
    assert.equal(parseAnomalyObservation(lua.ctx.baseline, scope).phase, 'baseline');
    assert.equal(parseAnomalyObservation(lua.ctx.arrived, scope).phase, 'visited');
    const after = parseAnomalyObservation(lua.ctx.result, scope);
    const audit = parseAnomalyAudit(lua.ctx.audit, scope);
    assert.equal(audit.finished, true);
    assert.equal(after.medusa, audit.medusa);
    assert.equal(after.medusa, 25);
  } finally { lua.global.close(); }
});
