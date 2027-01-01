import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Lua } from 'wasmoon-lua5.1';
import { parseBoarsLiveAudit, parseBoarsLiveStatus, renderBoarsLiveDriver, renderNativeAcceptanceObserver, renderUnattendedDialogs,
  runTrainingBoarsLive } from '../harness/training-boars-live.mjs';

const task = 'task_fanat_training_1';
const level = 'l01_escape';
const run = 'ab'.repeat(16);
const epoch = '1'.repeat(29);
const stockDialogPath = new URL('../.local/unpacker/config/configs/gameplay/dialogs_escape.xml', import.meta.url);
const haveStock = existsSync(stockDialogPath);

test('unattended overlays preserve native predicates, actions and info transfer on both selected paths', { skip: !haveStock }, () => {
  const source = readFileSync(stockDialogPath);
  const accept = renderUnattendedDialogs(source, 'accept').toString('latin1');
  const progress = renderUnattendedDialogs(source, 'progress').toString('latin1');
  const stock = source.toString('latin1');
  for (const [id, patched, addDecline] of [['fanat_training_start', accept, true], ['fanat_training_boars_death', progress, false]]) {
    const undoPresentation = patched.replace(`<dialog id="${id}" priority="1">`, `<dialog id="${id}">`);
    const start = undoPresentation.indexOf(`<dialog id="${id}">`);
    const end = undoPresentation.indexOf('</dialog>', start);
    let restored = undoPresentation.slice(start, end).replace('<text></text>', `<text>${id}_1</text>`);
    if (addDecline) restored = restored.replace('<next>1</next>', '<next>1</next>\r\n\t\t\t\t<next>2</next>')
      .replace('<next>2</next>\r\n\t\t\t\t\r\n', '<next>2</next>\r\n');
    assert.equal(undoPresentation.slice(0, start) + restored + undoPresentation.slice(end), stock);
  }
  const changed = Buffer.from(source);
  changed[changed.length - 1] ^= 1;
  assert.throws(() => renderUnattendedDialogs(changed, 'accept'), /SHA-256 mismatch/);
});

test('live audit binds the exact roster and refuses repeated or foreign native events', () => {
  const scope = { run, epoch, mode: 'progress' };
  const text = events => events.map(event => `${run} ${epoch} ${event}\n`).join('');
  const base = ['ready progress', 'hunt 5,6,7,8', 'death 7', 'death 6'];
  assert.equal(parseBoarsLiveAudit(text(base), scope).deaths.length, 2);
  assert.throws(() => parseBoarsLiveAudit(text([...base, 'death 6']), scope), /repeated native boar death/);
  assert.throws(() => parseBoarsLiveAudit(text([...base, 'return 19']), scope), /Unexpected native/);
  assert.throws(() => parseBoarsLiveAudit(text(base), { ...scope, epoch: '2'.repeat(29) }), /audit scope/);
  assert.throws(() => parseBoarsLiveAudit(text([...base, 'refused native-callback-error']), scope), /native-callback-error/);
  assert.throws(() => parseBoarsLiveAudit(text(['ready accept', 'accept 19']), { ...scope, mode: 'accept' }), /Unexpected native/);
  assert.match(renderNativeAcceptanceObserver(run), /effect\('info'\); effect\('received'\)/);
  assert.doesNotMatch(renderNativeAcceptanceObserver(run), /watch\(_G, 'give_info'/);
});

test('Lua sends native death to the exact online stock roster and opens only the armed return dialogue', async () => {
  const lua = await Lua.create();
  try {
    Object.assign(lua.ctx, { driver: renderBoarsLiveDriver(run, 'progress'), run, epoch });
    await lua.doString(String.raw`
      local files, callbacks = {}, {}
      local now, killed, talked, on_map = 0, 0, 0, false
      local flags = {}
      local function pos() return {distance_to=function() return 2 end} end
      local npc = {alive=function() return true end, id=function() return 19 end,
        is_talk_enabled=function() return true end, is_talking=function() return false end, position=pos}
      local actor = {alive=function() return true end, id=function() return 1 end, position=pos,
        is_talking=function() return talked == 1 end, get_talking_npc=function() return npc end,
        run_talk_dialog=function(_, partner, flag)
          assert(partner == npc and not flag); talked = talked + 1
        end,
        get_task_state=function() return 1 end}
      local group = {id=5, section_name=function() return 'esc_5_12_boars_training_squad' end,
        npc_count=function() return 3 end}
      local picks, objects = {}, {}
      for id=6, 8 do
        local se = {id=id, group_id=5, online=true, alive=function() return true end,
          section_name=function() return 'boar_normal' end}
        picks[#picks+1] = {id=id, object=se}
        objects[id] = {alive=function() return true end, section=function() return 'boar_normal' end,
          position=pos, kill=function(_, by, bypass)
            assert(by == actor and not bypass)
            killed = killed + 1
            callbacks.squad_on_npc_death(group, se, {id=1})
            if killed == 3 then flags.esc_5_12_boars_training_squad_death = true end
          end}
      end
      group.squad_members = function()
        local i=0
        return function() i=i+1; return picks[i] end
      end
      sim_board = {get_sim_board=function() return {squads={[5]=true, [9]=true}} end}
      function alife() return {object=function(_, id)
        if id == 5 then return group end
        return {section_name=function() return 'unrelated' end}
      end} end
      db, task = {actor=actor}, {in_progress=1}
      level = {present=function() return true end, name=function() return 'l01_escape' end,
        object_by_id=function(id) if on_map then return objects[id] end end}
      function has_alife_info(id) return flags[id] == true end
      function get_story_object(id) assert(id == 'esc_2_12_stalker_fanat'); return npc end
      function get_story_object_id() return 19 end
      function get_story_se_object() return nil end
      function getFS() return {update_path=function(_, _, leaf) return leaf end} end
      function device() return {precache_frame=0} end
      function time_global() return now end
      function RegisterScriptCallback(name, fn) callbacks[name]=fn end
      io.open = function(path, access)
        if access == 'rb' and not files[path] then return end
        return {read=function(_, n) return files[path]:sub(1,n) end,
          write=function(_, ...) files[path]=(files[path] or '')..table.concat({...}); return true end,
          close=function() return true end}
      end
      local function tick() now=now+100; callbacks.actor_on_update() end
      files['zonem/worker-epoch.txt'] = epoch .. '\n'
      assert(loadstring(driver))(); on_game_start()
      tick(); assert(killed == 0)
      files['zonem/training-boars-live-hunt.txt'] = run .. ' ' .. epoch .. '\n'
      tick(); assert(killed == 0)
      on_map=true
      tick(); tick(); assert(killed == 3 and talked == 0)
      files['zonem/training-boars-live-return.txt'] = run .. ' ' .. epoch .. '\n'
      tick(); tick(); assert(killed == 3 and talked == 1)
      result=files['zonem/training-boars-live-audit.txt']
    `);
    const audit = parseBoarsLiveAudit(lua.ctx.result, { run, epoch, mode: 'progress' });
    assert.deepEqual(audit.deaths, [6, 7, 8]);
    assert.equal(audit.returnNpc, 19);
  } finally { lua.global.close(); }
});

test('unattended Lua rebinds after startup reload, reports placement and fences a reload after dispatch', async () => {
  const lua = await Lua.create();
  try {
    Object.assign(lua.ctx, { driver: renderBoarsLiveDriver(run, 'accept', true), run, epoch });
    await lua.doString(String.raw`
      local files, callbacks, clock = {}, {}, 0
      local selected, moved, calls, talking, restored, started, equipment
      local function pos(x) return {x=x, distance_to=function(self, other) return math.abs(self.x-other.x) end} end
      local se = {id=19, m_game_vertex_id=500, m_level_vertex_id=200, position=pos(3)}
      local npc = {alive=function() return true end, id=function() return 19 end,
        position=function() return se.position end, is_talk_enabled=function() return true end,
        is_talking=function() return false end,
        set_start_dialog=function(_, id) selected=id end,
        restore_default_start_dialog=function() restored=true end}
      local actor = {alive=function() return true end, id=function() return 1 end, position=function() return pos(moved or 30) end,
        is_talking=function() return talking == true end, get_task=function() return nil end,
        get_talking_npc=function() return npc end,
        set_actor_position=function(_, point, skip, keep)
          assert(not skip and not keep and point.x == 5); moved=point.x
        end,
        run_talk_dialog=function(_, partner, disable_break)
          assert(partner == npc and selected == 'fanat_training_start' and not disable_break)
          assert(not calls); calls=1; talking=true
        end,
        stop_talk=function() talking=false end}
      db, dialogs = {actor=actor}, {actor_stalker=function() return true end, is_actor_noob=function() return true end}
      level = {present=function() return true end, name=function() return 'l01_escape' end,
        vertex_id=function(point) return point.x == 5 and 201 or 200 end,
        vertex_position=function(id) return pos(id == 201 and 5 or 3) end,
        vertex_in_direction=function(start, _, distance) assert(start == 200 and distance == 2.6); return 201 end}
      function vector() return {set=function(self) return self end} end
      function alife() return {level_name=function() return 'l01_escape' end} end
      function game_graph() return {valid_vertex_id=function(_, id) return id == 500 end,
        vertex=function() return {level_id=function() return 1 end} end} end
      function get_story_object() if moved then return npc end end
      function get_story_object_id() return 19 end
      function get_story_se_object() return se end
      function has_alife_info(id)
        return (id == 'start_equippment_handled' and equipment) or (id == 'fanat_training_start_done' and started)
      end
      function device() return {precache_frame=0} end
      function time_global() return clock end
      function getFS() return {update_path=function(_, _, leaf) return leaf end} end
      function RegisterScriptCallback(name, fn) callbacks[name]=fn end
      io.open = function(path, access)
        if access == 'rb' and not files[path] then return end
        if access == 'wb' then files[path]='' end
        return {read=function(_, n) return files[path]:sub(1,n) end,
          write=function(_, ...) files[path]=(files[path] or '')..table.concat({...}); return true end,
          close=function() return true end}
      end
      local function tick() clock=clock+100; callbacks.actor_on_update() end
      files['zonem/worker-epoch.txt'] = epoch .. '\n'
      assert(loadstring(driver))(); on_game_start()
      on_game_start() -- Repeated hook in the same Lua VM must not report a rebind.
      tick(); assert(not moved and not calls)
      callbacks = {}
      assert(loadstring(driver))(); on_game_start()
      files['zonem/training-boars-live-accept.txt'] = run .. ' ' .. epoch .. '\n'
      for i=1,3 do clock=clock+100 end
      tick(); assert(not moved and not calls)
      waiting=files['zonem/training-boars-live-status.txt']
      equipment=true
      for i=1,3 do clock=clock+100 end
      tick(); assert(moved and not calls)
      status=files['zonem/training-boars-live-status.txt']
      tick(); assert(talking and restored and calls == 1)
      dispatch=files['zonem/training-boars-live-audit.txt']
      tick(); assert(talking and calls == 1)
      started=true
      tick(); assert(not talking and calls == 1)
      result=files['zonem/training-boars-live-audit.txt']
      -- Recreate a VM after action dispatch and before its result was committed.
      local _, issued = dispatch:find('dispatch accept\n')
      files['zonem/training-boars-live-audit.txt']=dispatch:sub(1, assert(issued))
      callbacks = {}
      assert(loadstring(driver))(); on_game_start()
      assert(not callbacks.actor_on_update and calls == 1)
      refused=files['zonem/training-boars-live-audit.txt']
    `);
    const audit = parseBoarsLiveAudit(lua.ctx.result, { run, epoch, mode: 'accept' });
    assert.equal(audit.closed, true);
    assert.equal(audit.rebound, true);
    assert.deepEqual(audit.placements, [{ phase: 'accept', id: 19, vertex: 201 }]);
    const status = parseBoarsLiveStatus(lua.ctx.status, { run, epoch, mode: 'accept' });
    assert.deepEqual([status.generation, status.reason, status.story, status.storyLive, status.entity, status.gameVertex,
      status.levelVertex, status.checkedVertex], [2, 'placement-sent', 19, null, 19, 500, 200, 201]);
    const waiting = parseBoarsLiveStatus(lua.ctx.waiting, { run, epoch, mode: 'accept' });
    assert.equal(waiting.reason, 'waiting-stock-equipment');
    assert.ok(waiting.ticks > 0 && status.ticks > waiting.ticks);
    assert.throws(() => parseBoarsLiveStatus(lua.ctx.status, { run, epoch, mode: 'progress' }), /Invalid native driver diagnostic/);
    assert.throws(() => parseBoarsLiveAudit(lua.ctx.refused, { run, epoch, mode: 'accept' }), /lua-restart-after-driver-progress/);
  } finally { lua.global.close(); }
});

function trial(t, { refused = false, unattended = false } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'zonem-training-boars-live-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const source = join(base, 'source'), root = join(base, 'trial');
  mkdirSync(source);
  if (unattended) {
    mkdirSync(join(source, 'bin'));
    writeFileSync(join(source, 'bin', 'AnomalyDX11.exe'), 'fixture only');
  }
  const hosts = [];
  const report = () => JSON.parse(readFileSync(join(root, 'training-boars-live-report.json'), 'utf8'));
  const services = {
    notify() {},
    provision(_, destination) { mkdirSync(destination); return destination; },
    recover(original, destination) {
      assert.equal(hosts[0].root, original);
      assert.equal(hosts[0].child.exitCode, null);
      assert.ok(existsSync(destination));
      return { stem: hosts[0].stem };
    },
    async start(destination, options) {
      const accept = destination.endsWith('accept-worker');
      const mode = accept ? 'accept' : 'progress';
      const boot = (accept ? '1' : '2').repeat(29);
      assert.equal(options.authorizeBoot({ level, epoch: boot }), true);
      const content = readFileSync(join(destination, 'gamedata', 'scripts', 'zonem_training_boars_live.script'), 'utf8');
      if (unattended) {
        assert.equal(process.env.ZONEM_SHOW_WORKER, '0');
        assert.match(content, /local unattended = true/);
        const xml = readFileSync(join(destination, 'gamedata', 'configs', 'gameplay', 'dialogs_escape.xml'), 'latin1');
        assert.match(xml, new RegExp(accept ? 'fanat_training_start" priority="1"' : 'fanat_training_boars_death" priority="1"'));
      }
      const id = /local run, mode = "([a-f0-9]{32})"/.exec(content)[1];
      const dir = join(destination, 'appdata', 'zonem');
      mkdirSync(dir, { recursive: true });
      const write = (name, value) => writeFileSync(join(dir, name), value);
      const audit = events => write('training-boars-live-audit.txt', events.map(line => `${id} ${boot} ${line}\n`).join(''));
      const watched = accept ? 'accept' : 'restore';
      const watch = events => write('progression-recovery-audit.txt',
        events.map(line => `progression-recovery-audit-v1 ${id} ${boot} ${watched} ${line}\n`).join(''));
      const frame = (seq, body) => `progression-recovery-v1 ${id} ${boot} ${seq} ${watched} ${level} ${task} ${body}\nEND\n`;
      const objective = (seq, body) => write('training-boars-out.txt', `ZM_TRAINING_BOARS_1 ${id} ${boot} ${seq} ${level} ${task} ${body}\nEND\n`);
      const snapshot = 'in_progress 1 1 1 selected 0 1 0 0 0';
      const starting = accept ? 'missing 0 0 0 - - 0 0 0 0' : snapshot;
      write('worker-epoch.txt', boot + '\n');
      write('progression-recovery-first.txt', frame(1, starting + ' 0 0 0 0 0'));
      audit(['ready ' + mode]);
      watch(['watch']);
      const child = { exitCode: null, signalCode: null };
      const stem = 'zonem_l01_escape_' + (accept ? 'a' : 'b').repeat(32);
      const host = { root: destination, dir, child, stem, audit, watch,
        async snapshot() { write('worker-snapshot-saved.txt', stem + ' marshal\n'); return { stem }; },
        async stop() { child.exitCode = 0; },
        poll() {
          const armed = verb => existsSync(join(dir, `training-boars-live-${verb}.txt`));
          if (accept && armed('accept')) {
            watch(['watch', 'info', 'received', 'companion', 'task', 'ammo']);
            write('progression-recovery-out.txt', frame(4, snapshot + ' 1 1 1 1 1'));
            audit(['ready accept', 'rebind startup', 'dispatch accept', 'accept 19', 'accept-closed ok']);
          } else if (!accept && armed('hunt')) {
            const events = ['ready progress', 'hunt 5,6,7,8', 'death 6', 'death 7', 'death 8'];
            if (refused) {
              audit([...events, 'refused native-callback-error']);
            } else if (armed('return')) {
              audit([...events, 'dispatch return', 'return 19', 'return-closed ok']);
              objective(4, 'after task_fanat_training_1_4 esc_1_11_kmb_restr 1');
            } else {
              audit(events);
              objective(1, 'before task_fanat_training_1_3 esc_2_12_stalker_fanat 0');
            }
          }
        },
      };
      hosts.push(host);
      return host;
    },
    async pause() { hosts.at(-1).poll(); },
  };
  return { source, root, services, hosts, report };
}

test('opt-in coordinator restores acceptance, seals progress and verifies the reopened owner receipt', async t => {
  const { source, root, services, hosts, report } = trial(t);
  await assert.rejects(runTrainingBoarsLive({ source, root }, services), /--live/);
  assert.equal(existsSync(root), false);
  const result = await runTrainingBoarsLive({ source, root, live: true }, services);
  assert.equal(result.passed, true);
  assert.equal(result.ownerOnly && result.replayRefused, true);
  assert.equal(result.persisted.target, 'esc_1_11_kmb_restr');
  assert.equal(result.progressCheckpoint, hosts[1].stem);
  assert.ok(hosts.every(host => host.child.exitCode === 0));
  assert.deepEqual(report(), result);
});

test('unattended coordinator stages two pinned overlays and requests hidden workers', {
  skip: !haveStock || process.platform !== 'win32' || !existsSync(new URL('../dedicated/WorkerWindow.exe', import.meta.url)),
}, async t => {
  const { source, root, services, report } = trial(t, { unattended: true });
  const before = process.env.ZONEM_SHOW_WORKER;
  const result = await runTrainingBoarsLive({ source, root, live: true, unattended: true }, services);
  assert.equal(process.env.ZONEM_SHOW_WORKER, before);
  assert.equal(result.passed, true);
  assert.equal(report().unattended, true);
  assert.match(report().pin.engineSha256, /^[a-f0-9]{64}$/);
  assert.equal(existsSync(join(source, 'gamedata')), false);
});

test('coordinator records precise native refusals and still stops both disposable workers', async t => {
  const { source, root, services, hosts, report } = trial(t, { refused: true });
  await assert.rejects(runTrainingBoarsLive({ source, root, live: true }, services), /native-callback-error/);
  assert.ok(hosts.every(host => host.child.exitCode === 0));
  assert.equal(report().phase, 'observe-stock-squad-death');
  assert.match(report().error, /Native driver refused native-callback-error/);
  assert.equal(report().passed, false);
});
