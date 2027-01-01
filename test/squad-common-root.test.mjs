import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { compareCommonInventory, parseCommonInventoryFrame, renderCommonInventoryProbe, runSquadCommonRoot } from '../harness/squad-common-root.mjs';

const cordon = 'l01_escape', garbage = 'l02_garbage';
const tag = 'e'.repeat(32), epoch = '1'.repeat(29);
const frameText = ({ actorLevel = cordon, mode = 'restored', sequence = 1, mark = tag, seed = epoch } = {}) => [
  `squad-inventory-v1 ${mark} ${sequence} ${mode} ${actorLevel} ${seed}`,
  's 12 group stalker_sim_squad_novice 50 l05_bar 3',
  'm 50 stalker_50 sim_default_stalker_1 0 1', 'i 60 50 weapon_60 wpn_pm 0 weapon 0.95 0.95 7 7',
  'm 51 stalker_51 sim_default_stalker_0 0 1', 'i 61 51 weapon_61 wpn_svt40 0 weapon 1 1 0 0',
  'm 52 stalker_52 sim_default_stalker_0 0 1', 'i 62 52 weapon_62 wpn_pm 0 weapon 1 1 1 1',
  'END', '',
].join('\n');

test('evidence is bound to the actual actor map, run tag, and worker epoch', () => {
  const parse = (text) => parseCommonInventoryFrame(text, { tag, epoch, actorLevel: cordon });
  assert.equal(parse(frameText()).squad.id, 12);
  for (const text of [frameText({ actorLevel: garbage }), frameText({ seed: '2'.repeat(29) }),
    frameText({ mark: 'a'.repeat(32) }), frameText().slice(0, -1)]) assert.equal(parse(text), undefined);
});

test('offline comparison rejects changed IDs, ownership, rounds, member status, and squad map', () => {
  const left = parseCommonInventoryFrame(frameText(), { tag, epoch, actorLevel: cordon });
  const right = parseCommonInventoryFrame(frameText({ actorLevel: garbage }), { tag, epoch, actorLevel: garbage });
  assert.deepEqual(compareCommonInventory(left, right).matchingOfflineWeapons, [
    { id: 60, rounds: 7 }, { id: 61, rounds: 0 }, { id: 62, rounds: 1 },
  ]);
  assert.equal(compareCommonInventory(left, right).match, true);
  const mutations = [
    (copy) => { copy.squad.id = 13; },
    (copy) => { copy.squad.map = 'l06_rostok'; },
    (copy) => { copy.members[0].online = true; },
    (copy) => { copy.members[0].items[0].parentId = 51; },
    (copy) => { copy.members[0].items[0].rounds = 6; },
    (copy) => { copy.members[2].items = []; },
  ];
  for (const mutate of mutations) {
    const copy = structuredClone(right);
    mutate(copy);
    assert.equal(compareCommonInventory(left, copy).match, false);
  }
  const withBox = (text, actorLevel) => parseCommonInventoryFrame(text.replace(
    'i 62 52 weapon_62 wpn_pm 0 weapon 1 1 1 1', 'i 62 52 ammo_62 ammo_9x18_fmj 0 box 1 1 - -'), { tag, epoch, actorLevel });
  const measured = compareCommonInventory(withBox(frameText(), cordon), withBox(frameText({ actorLevel: garbage }), garbage));
  assert.equal(measured.match, true);
  assert.deepEqual(measured.unknownRounds, [62]);
});

test('private Lua export gates travel, native save, and quit to the exact request', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.script = readFileSync(new URL('../harness/squad-common-root.script', import.meta.url), 'utf8');
    lua.ctx.observer = renderCommonInventoryProbe();
    lua.ctx.tag = tag;
    lua.ctx.epoch = epoch;
    await lua.doString(String.raw`
      assert(loadstring(observer))
      local files, actions = {}, {}
      local active, tick, callback, save_valid = 'l01_escape', 0, nil, false
      local prefix = '$app_data_root$/zonem/'
      local function set(name, value) files[prefix .. name] = value end
      local function get(name) return files[prefix .. name] end
      local request = epoch .. ' ' .. tag .. ' 12\n'
      local stem = 'zonem_l02_garbage_' .. tag
      getFS = function() return { update_path = function(_, base, path) return base .. '/' .. path end } end
      io = { open = function(path, mode)
        if mode == 'rb' and files[path] == nil then return end
        return { read = function(_, n) return files[path]:sub(1, n) end,
                 write = function(_, text) files[path] = text; return true end, close = function() return true end }
      end }
      local squad = {id = 12, clsid = function() return 1 end, npc_count = function() return 3 end,
                     name = function() return 'group' end, section_name = function() return 'stalker_sim_squad_novice' end}
      clsid = { online_offline_group_s = 1 }
      db = {actor = {alive = function() return true end}}
      level = {name = function() return active end}
      USE_MARSHAL = true
      se_load_var = function(id, name, key)
        assert(id == 12 and name == 'group' and key == 'zonem_squad_inventory_probe')
        return {tag = tag, name = name, section = 'stalker_sim_squad_novice'}
      end
      alife = function() return {object = function(_, id) if id == 12 then return squad end end,
                                level_name = function(_, id) assert(id == 2); return 'l02_garbage' end} end
      game_graph = function() return {valid_vertex_id = function(_, id) return id == 763 end,
        vertex = function(_, id) assert(id == 763); return {level_vertex_id = function() return 99 end,
          level_id = function() return 2 end, level_point = function() return 'destination' end} end} end
      vector = function() return {set = function() return 'angles' end} end
      change_level_now = function(pos, lvid, gvid, angles)
        assert(pos == 'destination' and lvid == 99 and gvid == 763 and angles == 'angles')
        assert(get('squad-common-travel-sent.txt') == request)
        actions[#actions + 1] = 'travel'
      end
      valid_saved_game = function(value) assert(value == stem); return save_valid end
      get_console = function() return {execute = function(_, value) actions[#actions + 1] = value end} end
      time_global = function() tick = tick + 250; return tick end
      RegisterScriptCallback = function(name, callee) assert(name == 'actor_on_update'); callback = callee end
      assert(loadstring(script))()
      on_game_start()
      set('worker-level.txt', 'l01_escape\n')
      set('worker-epoch.txt', string.rep('2', 29) .. '\n')
      set('squad-common-travel.txt', request)
      callback(); assert(#actions == 0)
      set('worker-epoch.txt', epoch .. '\n')
      callback(); callback(); assert(#actions == 1 and actions[1] == 'travel')
      active = 'l02_garbage'
      set('squad-common-export.txt', request:gsub('12\n$', '13\n'))
      callback(); assert(#actions == 1)
      set('squad-common-export.txt', request)
      callback(); callback(); assert(#actions == 2 and actions[2] == 'save ' .. stem)
      assert(get('squad-world-handoff-ready.txt') == nil)
      save_valid = true
      callback(); assert(get('squad-world-handoff-ready.txt') == nil)
      files['$game_saves$/' .. stem .. '.scoc'] = 'marshal'
      callback(); assert(get('squad-world-handoff-ready.txt') == tag .. '\n')
      set('squad-common-quit.txt', request)
      callback(); assert(#actions == 3 and actions[3] == 'quit')
    `);
  } finally { lua.global.close(); }
});

function fixture(t, diverge = false) {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'zonem-common-root-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const source = join(work, 'Game'), root = join(work, 'trial');
  mkdirSync(join(source, 'bin'), { recursive: true });
  mkdirSync(join(source, 'db'));
  writeFileSync(join(source, 'bin', 'AnomalyDX11.exe'), 'inert fixture');
  writeFileSync(join(source, 'fsgame.ltx'), '$app_data_root$ = true|false|$fs_root$|appdata\\\n');
  const active = new Map();
  const overlap = new Set();
  const starts = [];
  const seedStem = 'zonem_l01_escape_' + 'a'.repeat(32);
  const read = (path) => existsSync(path) ? readFileSync(path, 'utf8') : '';
  const fingerprint = (value) => ({ size: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex') });

  async function start(directory, { level, persist }) {
    assert.equal(persist, true);
    const name = basename(directory), dir = join(directory, 'appdata', 'zonem'), saves = join(directory, 'appdata', 'zonem_saves');
    const lock = join(directory, '.zonem-host.lock');
    const [command, mark, id] = read(join(dir, 'squad-inventory-control.txt')).trim().split(' ');
    const mode = command === 'restore' ? 'restored' : 'selected';
    assert.equal(mode, name === 'seed' ? 'selected' : 'restored');
    if (mode === 'restored') assert.equal(id, '12');
    starts.push(name);
    const seed = String(starts.length).padStart(29, '0');
    const child = { pid: starts.length, exitCode: null, signalCode: null };
    let actorLevel = level, sequence = 0;
    mkdirSync(saves, { recursive: true });
    writeFileSync(join(dir, 'worker-epoch.txt'), seed + '\n');
    writeFileSync(lock, name, { flag: 'wx' });
    active.set(name, child);
    if (active.size > 1) overlap.add([...active.keys()].join(','));
    const request = `${seed} ${mark} 12\n`;
    const save = (stem, native, marshal) => {
      writeFileSync(join(saves, stem + '.scop'), native);
      writeFileSync(join(saves, stem + '.scoc'), marshal);
      return { version: 1, level, stem, ...fingerprint(native), companion: fingerprint(marshal) };
    };
    const close = () => {
      clearInterval(timer);
      if (child.exitCode !== null) return;
      child.exitCode = 0;
      active.delete(name);
      unlinkSync(lock);
    };
    const tick = () => {
      if (name === 'worker') {
        if (read(join(dir, 'squad-common-quit.txt')) === request) { close(); return; }
        if (actorLevel === cordon && read(join(dir, 'squad-common-travel.txt')) === request) {
          writeFileSync(join(dir, 'squad-common-travel-sent.txt'), request, { flag: 'wx' });
          actorLevel = garbage;
        }
        if (read(join(dir, 'squad-common-export.txt')) === request && !existsSync(join(dir, 'squad-world-handoff-ready.txt'))) {
          save('zonem_' + garbage + '_' + mark, 'derived game', 'derived Marshal');
          writeFileSync(join(dir, 'squad-world-handoff-ready.txt'), mark + '\n');
        }
      }
      let frame = frameText({ actorLevel, mode, sequence: ++sequence, mark, seed });
      if (diverge && name === 'garbage-worker') frame = frame.replace('0.95 0.95 7 7', '0.95 0.95 8 8');
      writeFileSync(join(dir, 'squad-inventory-out.txt'), frame);
    };
    const timer = setInterval(tick, 35);
    t.after(() => clearInterval(timer));
    return { child, dir, stop: async () => close(), snapshot: async () => {
      assert.equal(name, 'seed');
      const manifest = save(seedStem, 'seed game', 'seed Marshal');
      writeFileSync(join(saves, `zonem-${level}.json`), JSON.stringify(manifest));
      writeFileSync(join(dir, 'worker-snapshot-saved.txt'), seedStem + ' marshal\n');
      return { stem: seedStem };
    } };
  }
  return { root, source, start, starts, overlap, active, seedStem };
}

test('forks one byte-verified checkpoint and measures advances only with two distinct active maps', async (t) => {
  const { start, starts, overlap, active, source, root, seedStem } = fixture(t);
  const report = await runSquadCommonRoot({ live: true, source, root }, { start, timeoutMs: 3000 });
  assert.equal(report.outcome, 'passed');
  assert.deepEqual(starts, ['seed', 'worker', 'cordon-worker', 'garbage-worker']);
  assert.deepEqual([...overlap], ['cordon-worker,garbage-worker']);
  assert.equal(active.size, 0);
  assert.equal(report.commonCheckpoint.manifest.stem, seedStem);
  assert.equal(report.commonCheckpoint.copies.length, 2);
  assert.notEqual(report.garbageCheckpoint.sha256, report.commonCheckpoint.manifest.sha256);
  assert.equal(report.pairs.length, 2);
  for (const level of ['cordon', 'garbage']) {
    assert.equal(report.pairs[1][level].squad.id, report.original.squad.id);
    assert.ok(report.pairs[1][level].sequence > report.pairs[0][level].sequence);
    assert.ok(report.pairs.every((pair) => pair.receiptSkewMs <= 3000));
  }
  assert.equal(existsSync(join(source, 'appdata')), false);
  assert.equal(existsSync(join(root, 'worker', '.zonem-host.lock')), true);
});

test('records branch divergence and closes both workers without accepting a pair', async (t) => {
  const { start, source, root, active } = fixture(t, true);
  await assert.rejects(runSquadCommonRoot({ live: true, source, root }, { start, timeoutMs: 3000 }), /inventory diverged in Garbage/);
  const report = JSON.parse(readFileSync(join(root, 'report.json'), 'utf8'));
  assert.equal(report.outcome, 'failed');
  assert.equal(report.pairs.length, 0);
  assert.equal(active.size, 0);
  const failure = Object.entries(report.comparisons).find(([name]) => name.startsWith('Garbage'));
  assert.deepEqual(failure?.[1].changes, [{ scope: 'item', id: 60, field: 'rounds', before: 7, after: 8 }]);
  assert.equal(report.rejectedObservation.frame.actorLevel, garbage);
});
