import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { enrolledSquad, parseNativeRoster, projectNativeRoster, verifiedRoster } from '../harness/squad-roster-live.mjs';
import { openSquadAuthority } from '../src/squad-authority.mjs';

const group = 'a'.repeat(32);
const tags = ['b', 'c', 'd'].map((char) => char.repeat(32));
const epoch = '1'.padStart(29, '0');
const otherEpoch = '2'.padStart(29, '0');
const source = readFileSync(new URL('../harness/squad-roster-live.script', import.meta.url), 'utf8');
const frame = `squad-roster-live-v1 ${epoch} ${group} 1 17 28\nm 21 ${tags[0]}\nm 28 ${tags[1]}\nm 30 ${tags[2]}\nEND\n`;
const selected = { tag: group, id: 17, leaderId: 28, actorLevel: 'l01_escape', level: 'l01_escape', online: true,
  members: [21, 28, 30].map((id) => ({ id, online: true })) };

test('joins complete epoch-bound native member evidence to the selected stock roster and commander', () => {
  const native = parseNativeRoster(frame, epoch, group);
  assert.deepEqual(verifiedRoster(selected, native), { id: group, commander: tags[1], members: tags });
  assert.equal(parseNativeRoster(frame, otherEpoch, group), undefined);
  assert.equal(parseNativeRoster(frame, epoch, tags[0]), undefined);
  assert.equal(parseNativeRoster(frame.slice(0, -5), epoch, group), undefined);
  assert.equal(parseNativeRoster(frame.replace('m 30', 'm 21'), epoch, group), undefined);
  assert.equal(parseNativeRoster(frame.replace(tags[1], tags[0]), epoch, group), undefined);
  assert.equal(parseNativeRoster(frame.replace('17 28', '17 40'), epoch, group), undefined);
  assert.equal(verifiedRoster({ ...selected, leaderId: 21 }, native), undefined);
  assert.equal(verifiedRoster({ ...selected, members: [{ id: 21, online: false }, ...selected.members.slice(1)] }, native), undefined);
});

test('same-checkpoint same-map clone cannot publish or register the owner’s native tags', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-squad-roster-live-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'authority.sqlite');
  const owner = { level: 'l01_escape', world: '1'.repeat(32) };
  const clone = { level: 'l01_escape', world: '2'.repeat(32) };
  const roster = verifiedRoster(selected, parseNativeRoster(frame, epoch, group));
  const restored = verifiedRoster(selected, parseNativeRoster(frame.replace(epoch, otherEpoch), otherEpoch, group));
  const initial = openSquadAuthority(path);
  try {
    initial.register(roster, owner);
    const lines = tags.map((tag,i) => 'n e' + (21+i) + '_123 squad=' + group + ':' + tag);
    const records = new Map(tags.map((tag, i) => ['e'+(21+i)+'_123', {
      id: 'e'+(21+i)+'_123', hp:1, section:'sim_default_stalker_0', storyKey:'squad:'+group+':'+tag
    }]));
    const observed = (worker, count=3) => enrolledSquad(lines.slice(0,count).join('\n'), records, 1, initial, worker, group.slice(0,24));
    assert.equal(observed(clone), undefined);
    assert.equal(observed(owner, 2), undefined);
    assert.equal(observed(owner).native.leader, 22);
    assert.deepEqual(projectNativeRoster(initial, owner, roster), { ...roster, revision: 1 });
    assert.equal(projectNativeRoster(initial, clone, restored), undefined);
    const falseGroup = { ...restored, id: 'e'.repeat(32) };
    assert.throws(() => initial.register(falseGroup, clone), /UNIQUE/);
    assert.equal(initial.inspect(falseGroup.id), undefined);
  } finally { initial.close(); }
  const reopened = openSquadAuthority(path);
  try {
    assert.equal(projectNativeRoster(reopened, clone, restored), undefined);
    assert.deepEqual(projectNativeRoster(reopened, owner, restored), { ...roster, revision: 1 });
    assert.equal(projectNativeRoster(reopened, owner, { ...restored, commander: tags[0] }), undefined);
  } finally { reopened.close(); }
});

test('native Lua tags only the exact bound three-member roster and restores the saved tags read-only', async () => {
  const lua = await Lua.create();
  try {
    Object.assign(lua.ctx, { probe: source, group, epoch, otherEpoch, firstTag: tags[0], secondTag: tags[1], thirdTag: tags[2] });
    await lua.doString(String.raw`
      local control = 'zonem/squad-roster-live-control.txt'
      local output = 'zonem/squad-roster-live-out.txt'
      local epoch_path = 'zonem/worker-epoch.txt'
      local files = { [epoch_path] = epoch .. '\n', ['zonem/worker-level.txt'] = 'l01_escape\n' }
      local saved, objects, bound, rows, writes, clock, callback = {}, {}, {}, {}, 0, 0, nil
      USE_MARSHAL = true
      db = { actor = {} }
      clsid = { online_offline_group_s = 9 }
      level = { name = function() return 'l01_escape' end, object_by_id = function(id) return bound[id] end }
      function getFS() return { update_path = function(_, _, file) return file end } end
      function time_global() return clock end
      function RegisterScriptCallback(name, handler) assert(name == 'actor_on_update'); callback = handler end
      function alife() return { object = function(_, id) return objects[id] end } end
      function IsStalker(object) return object.group_id ~= nil end
      io.open = function(file, mode)
        if mode == 'rb' then
          if not files[file] then return end
          return { read = function(_, size) return files[file]:sub(1, size) end, close = function() end }
        end
        assert(mode == 'wb' and file == output)
        return { write = function(_, ...) files[file] = table.concat({...}) end, close = function() end }
      end
      function se_load_var(id, name, key)
        assert(objects[id]:name() == name)
        if key == 'zonem_squad_world_probe' then
          assert(id == 17)
          return { tag = group, name = 'native_squad', section = 'simulation_stalker' }
        end
        assert(key == 'zonem_squad_roster_live_member')
        return saved[id]
      end
      function se_save_var(id, name, key, value)
        assert(key == 'zonem_squad_roster_live_member' and objects[id]:name() == name)
        writes = writes + 1
        saved[id] = value
      end
      for _, id in ipairs({30, 21, 28}) do
        local member = { id = id, group_id = 17, online = true, alive = function() return true end,
          name = function() return 'native_' .. id end, section_name = function() return 'sim_default_stalker_1' end }
        objects[id], bound[id] = member, member
        rows[#rows + 1] = { id = id, object = member }
      end
      objects[17] = { id = 17, online = true, clsid = function() return 9 end,
        npc_count = function() return 3 end, commander_id = function() return 28 end,
        name = function() return 'native_squad' end, section_name = function() return 'simulation_stalker' end,
        squad_members = function()
          local index = 0
          return function() index = index + 1; return rows[index] end
        end }
      local function boot() assert(loadstring(probe))(); on_game_start() end
      local function tick() clock = clock + 600; callback() end
      local function assign(request_epoch)
        files[control] = 'assign ' .. request_epoch .. ' ' .. group .. ' 17 21:' .. firstTag .. ' 28:' .. secondTag .. ' 30:' .. thirdTag .. '\n'
      end
      boot()
      assign(otherEpoch); tick()
      assert(not files[output] and writes == 0)
      assign(epoch)
      bound[28] = nil; tick()
      assert(not files[output] and writes == 0)
      bound[28] = objects[28]; tick()
      assert(writes == 3 and files[output])
      assigned = files[output]
      tick(); assert(writes == 3)
      files[output], files[epoch_path] = nil, otherEpoch .. '\n'
      files[control] = 'restore ' .. otherEpoch .. ' ' .. group .. ' 17\n'
      boot(); tick()
      assert(writes == 3 and files[output])
      restored = files[output]
      files[output], saved[28] = nil, nil
      tick(); assert(writes == 3 and not files[output])
    `);
    assert.equal(lua.ctx.assigned, frame);
    assert.equal(lua.ctx.restored, frame.replace(epoch, otherEpoch));
  } finally { lua.global.close(); }
});

test('live coordinator clones a committed save and restarts only the registered private worker', { timeout: 10000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-squad-live-coordinator-'));
  const game = join(directory, 'game'), root = join(directory, 'run');
  mkdirSync(game);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const events = [], checkpoints = new Map(), active = new Set();
  const nativeIds = [21, 28, 30];
  const key = Symbol.for('zonem.squad-roster-live.fixture');
  let boot = 0;
  globalThis[key] = {
    provisionWorker(source, target) {
      assert.equal(source, game);
      mkdirSync(target);
    },
    recoverWorkerSave(owner, clone) {
      assert.ok(active.has(owner));
      const saved = checkpoints.get(owner);
      assert.equal(saved.stem, 'snapshot');
      checkpoints.set(clone, { ...saved });
      events.push('clone committed pair');
      return { stem: saved.stem };
    },
    startWorker(worker) {
      const name = basename(worker), dir = join(worker, 'appdata', 'zonem');
      const control = readFileSync(join(dir, 'squad-world-control.txt'), 'utf8').trim().split(' ');
      const [mode, tag] = control;
      let memberTags = checkpoints.get(worker)?.tags;
      if (mode === 'restore') assert.ok(memberTags);
      const epoch = String(++boot).padStart(29, '0');
      active.add(worker);
      events.push(`boot ${name} ${mode}`);
      writeFileSync(join(dir, 'worker-epoch.txt'), epoch + '\n');
      let sequence = 0;
      const child = { exitCode: null, signalCode: null };
      const timer = setInterval(() => {
        const stock = [`squad-world-v1 ${tag} ${++sequence} ${mode === 'select' ? 'selected' : 'restored'} l01_escape`,
          's 17 native17 simulation_stalker 28 3 1 l01_escape 1 2',
          ...nativeIds.map((id) => `m ${id} native${id} sim_default_stalker_1 1 1`), 'END', ''];
        writeFileSync(join(dir, 'squad-world-out.txt'), stock.join('\n'));
        let request;
        try { request = readFileSync(join(dir, 'squad-roster-live-control.txt'), 'utf8').trim().split(' '); }
        catch (error) { if (error.code === 'ENOENT') return; throw error; }
        if (request[0] === 'assign') memberTags = request.slice(4).map((pair) => pair.split(':')[1]);
        if (memberTags) writeFileSync(join(dir, 'squad-roster-live-out.txt'),
          [`squad-roster-live-v1 ${epoch} ${tag} ${sequence} 17 28`,
            ...nativeIds.map((id, index) => `m ${id} ${memberTags[index]}`), 'END', ''].join('\n'));
      }, 20);
      return {
        dir, child,
        snapshot() {
          events.push('snapshot owner');
          checkpoints.set(worker, { tags: memberTags, stem: 'snapshot' });
          writeFileSync(join(dir, 'worker-snapshot-saved.txt'), 'snapshot marshal\n');
          return { stem: 'snapshot' };
        },
        stop() {
          if (!active.delete(worker)) return;
          clearInterval(timer);
          child.exitCode = 0;
          events.push(`stop ${name}`);
          checkpoints.set(worker, { tags: memberTags, stem: 'shutdown' });
          writeFileSync(join(dir, 'worker-saved.txt'), 'shutdown marshal\n');
        },
      };
    },
  };
  const module = new URL('../harness/squad-roster-live.mjs?fixture-coordinator', import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === module && specifier === '../dedicated/worker.mjs') {
        const source = 'const fixture = globalThis[Symbol.for("zonem.squad-roster-live.fixture")];' +
          'export const { provisionWorker, recoverWorkerSave, startWorker } = fixture;';
        return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const { runNativeSquadRoster } = await import(module);
    const report = await runNativeSquadRoster({ source: game, root, signal: AbortSignal.timeout(5000) });
    assert.equal(report.passed, true);
    assert.deepEqual(report.samples.map(({ published }) => published.map(({ world }) => world)),
      [[report.owner.world], [report.owner.world], [], [report.owner.world], [report.owner.world]]);
    assert.deepEqual(events, ['boot owner select', 'snapshot owner', 'clone committed pair', 'boot clone restore',
      'stop owner', 'boot owner restore', 'stop clone', 'stop owner']);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'report.json'), 'utf8')), report);
    assert.equal(active.size, 0);
  } finally {
    hooks.deregister();
    delete globalThis[key];
  }
});
