import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { sameGeneration, corpseMagazineChange, corpseWeaponTransfer, compareCommonInventory, comparePostDeathItems, parseCommonCasualtyFrame, parseCommonInventoryFrame, renderCommonCasualtyProbe,
  readReconcileItems, renderCommonInventoryProbe, runSquadCommonRoot } from '../harness/squad-common-root.mjs';

const cordon = 'l01_escape', garbage = 'l02_garbage', bar = 'l05_bar';
const tag = 'e'.repeat(32), epoch = '1'.repeat(29);
const frameText = ({ actorLevel = cordon, mode = 'restored', sequence = 1, mark = tag, seed = epoch } = {}) => [
  `squad-inventory-v1 ${mark} ${sequence} ${mode} ${actorLevel} ${seed}`,
  's 12 group stalker_sim_squad_novice 50 l05_bar 3',
  'm 50 stalker_50 sim_default_stalker_1 0 2', 'i 60 50 weapon_60 wpn_pm 0 weapon 0.95 0.95 7 7',
  'i 63 50 pda_63 device_pda 0 other 1 1 - -',
  'm 51 stalker_51 sim_default_stalker_0 0 1', 'i 61 51 weapon_61 wpn_svt40 0 weapon 1 1 0 0',
  'm 52 stalker_52 sim_default_stalker_0 0 1', 'i 62 52 weapon_62 wpn_pm 0 weapon 1 1 1 1',
  'END', '',
].join('\n');

const casualtyFrame = ({ actorLevel = bar, sequence = 1, mark = tag, seed = epoch, dead = true } = {}) => {
  const online = actorLevel === bar ? 1 : 0;
  const commander = dead ? 51 : 50;
  const rows = [50, 51, 52].map((id) => {
    const casualty = id === 50 && dead;
    return [id, `stalker_${id}`, `sim_default_stalker_${id === 50 ? 1 : 0}`, bar, casualty ? 0 : 1,
      online, online, casualty ? 65535 : 12, casualty ? 65535 : commander].join(' ');
  });
  return [`common-casualty-v1 ${mark} ${seed} ${actorLevel} ${sequence} 12 ${dead ? 2 : 3} ${commander}`, ...rows, 'END', ''].join('\n');
};
const trackedItem = (item) => ({ ...item, state: 'same-owner', liveCondition: null });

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

test('casualty evidence binds the actor, epoch, and all original member identities', () => {
  const original = parseCommonInventoryFrame(frameText(), { tag, epoch, actorLevel: cordon });
  const parse = (text) => parseCommonCasualtyFrame(text, { original, epoch, actorLevel: bar });
  assert.deepEqual(parse(casualtyFrame()).members.map(({ id, alive, group }) => [id, alive, group]),
    [[50, false, 65535], [51, true, 12], [52, true, 12]]);
  for (const wrong of [casualtyFrame({ actorLevel: garbage }), casualtyFrame({ seed: '2'.repeat(29) }),
    casualtyFrame().replace('stalker_50 ', 'renamed_50 '), casualtyFrame().replace('50 stalker_50', '51 stalker_50'),
    casualtyFrame().replace(/^50 [^\n]+/m, '50 absent'), casualtyFrame().slice(0, -1)]) assert.equal(parse(wrong), undefined);
});

test('post-death comparison detects a duplicated native identity and distinguishes missing quantities', () => {
  const original = parseCommonInventoryFrame(frameText(), { tag, epoch, actorLevel: cordon });
  const inventory = { ...original, members: structuredClone(original.members.slice(1)),
    squad: { ...original.squad, leaderId: 51 } };
  const [weapon] = original.members[0].items;
  const moved = { ...weapon, parentId: 51 };
  inventory.members[0].items.unshift(moved);
  const owner = { inventory, items: [{ ...trackedItem(moved), state: 'different-owner' }, ...original.members.slice(1)
    .flatMap((member) => member.items.map(trackedItem)), { id: 63, state: 'absent' }] };
  const clone = structuredClone(owner);
  clone.inventory.members[1].items.push({ ...moved, id: 99, parentId: 52 });
  clone.items[1] = { ...clone.items[1], rounds: null, serverRounds: null };
  clone.inventory.members[0].items[1].rounds = null;
  clone.inventory.members[0].items[1].serverRounds = null;
  const result = comparePostDeathItems(original, owner, clone);
  assert.equal(result.match, false);
  assert.ok(result.differences.some((difference) => difference.kind === 'duplicate' && difference.ids.join() === '60,99'));
  assert.ok(result.differences.some(({ id, kind }) => id === 61 && kind === 'unmeasured-quantity'));
  assert.ok(result.differences.some(({ id, kind }) => id === 61 && kind === 'changed-quantity'));
});

test('only reconciles a single measured magazine still on the original offline body', () => {
  const original = parseCommonInventoryFrame(frameText(), { tag, epoch, actorLevel: cordon });
  const inventory = { ...original, members: original.members.slice(1), squad: { ...original.squad, leaderId: 51 } };
  const owner = { inventory, items: original.members.flatMap(m => m.items.map(trackedItem)) };
  const clone = structuredClone(owner);
  Object.assign(clone.items[0], { rounds: 6, serverRounds: 6 });
  assert.deepEqual(corpseMagazineChange(original, owner, clone),
    { id: 60, name: 'weapon_60', section: 'wpn_pm', before: 6, target: 7 });
  for (const patch of [{ online: true }, { name: 'replacement' }, { parentId: 51 }, { rounds: 5 },
    { rounds: 8, serverRounds: 8 }, { state: 'absent' }, { serverCondition: 0.25 }, { serverCondition: null }]) {
    const invalid = structuredClone(clone);
    Object.assign(invalid.items[0], patch);
    assert.equal(corpseMagazineChange(original, owner, invalid), undefined);
  }
  clone.items[1].state = 'absent';
  assert.equal(corpseMagazineChange(original, owner, clone), undefined);
});

test('weapon transfer selects exactly one corpse weapon and the original owner-identified survivor', () => {
  const original = parseCommonInventoryFrame(frameText(), { tag, epoch, actorLevel: cordon });
  const frame = parseCommonCasualtyFrame(casualtyFrame(), { original, epoch, actorLevel: bar });
  const inventory = { ...original, members: original.members.slice(1), squad: { ...original.squad, leaderId: 51 } };
  const clone = { frame, inventory, items: original.members.flatMap(m => m.items.map(trackedItem)) };
  const owner = structuredClone(clone);
  Object.assign(owner.items[0], { state: 'different-owner', parentId: 51 });
  owner.inventory.members[0].items.unshift({ ...owner.items[0] });
  assert.deepEqual(corpseWeaponTransfer(original, owner, clone), { id: 60, name: 'weapon_60', section: 'wpn_pm',
    recipient: 51, recipientName: 'stalker_51', recipientSection: 'sim_default_stalker_0', rounds: 7, serverCondition: 0.95 });
  assert.equal(corpseWeaponTransfer(original, clone, owner), undefined);
  for (const patch of [{ rounds: 6, serverRounds: 6 }, { name: 'replacement' }, { parentId: 65535 }, { online: true },
    { serverCondition: 0.25 }, { serverCondition: null }]) {
    const invalid = structuredClone(clone);
    Object.assign(invalid.items[0], patch);
    assert.equal(corpseWeaponTransfer(original, owner, invalid), undefined);
  }
  const wrongLife = structuredClone(clone);
  wrongLife.frame.members[1].alive = false;
  assert.equal(corpseWeaponTransfer(original, owner, wrongLife), undefined);
});

test('tracked telemetry preserves distinct condition sources and rejects invalid condition claims', () => {
  const original = parseCommonInventoryFrame(frameText(), { tag, epoch, actorLevel: cordon });
  const sample = casualtyFrame();
  const frame = parseCommonCasualtyFrame(sample, { original, epoch, actorLevel: bar });
  const weapon = original.members[0].items[0];
  const parse = (evidence) => readReconcileItems(`${sample.split('\n')[0]}\n${evidence}\nEND\n`, frame, [weapon], tag, 12);
  assert.deepEqual(parse('60 weapon_60 wpn_pm 65535 1 weapon 4 5 0.211764619 0.250980288')[0], {
    id: 60, state: 'ground', name: 'weapon_60', section: 'wpn_pm', parentId: 65535, online: true, kind: 'weapon',
    rounds: 4, serverRounds: 5, serverCondition: 0.211764619, liveCondition: 0.250980288,
  });
  const offline = parse('60 weapon_60 wpn_pm 50 0 weapon 5 5 0 -')[0];
  assert.equal(offline.serverCondition, 0);
  assert.equal(offline.liveCondition, null);
  assert.equal(parse('60 weapon_60 wpn_pm 50 1 weapon - 5 0.25 -')[0].liveCondition, null);
  assert.equal(parse('60 weapon_60 wpn_pm 50 0 weapon 5 5 0.25 0.25'), undefined);
  for (const value of ['NaN', '1.01', '-0.5', 'Infinity']) assert.equal(parse(`60 weapon_60 wpn_pm 50 0 weapon 5 5 ${value} -`), undefined);
});

test('tracks corpse and ground condition without survivor-inventory coverage, and checks survivor evidence', () => {
  const original = parseCommonInventoryFrame(frameText(), { tag, epoch, actorLevel: cordon });
  const inventory = { ...original, members: original.members.slice(1), squad: { ...original.squad, leaderId: 51 } };
  const makeEvidence = () => ({ inventory: structuredClone(inventory), items: original.members.flatMap((m) => m.items.map(trackedItem)) });
  for (const [state, parentId] of [['same-owner', 50], ['ground', 65535]]) {
    const owner = makeEvidence(), clone = makeEvidence();
    Object.assign(owner.items[0], { state, parentId, serverCondition: 0.211764619 });
    Object.assign(clone.items[0], { state, parentId, serverCondition: 0.250980288 });
    const result = comparePostDeathItems(original, owner, clone);
    assert.equal(result.inventory.match, true);
    assert.equal(result.match, false);
    assert.deepEqual(result.differences, [{ id: 60, kind: 'condition-drift',
      owner: { serverCondition: 0.211764619, liveCondition: null }, clone: { serverCondition: 0.250980288, liveCondition: null } }]);
    assert.deepEqual(result.effects.owner, [{ id: 60, kind: 'changed-condition', before: 0.95, after: 0.211764619 }]);
    clone.items[0].serverCondition = null;
    assert.ok(comparePostDeathItems(original, owner, clone).differences.some(({ id, kind }) => id === 60 && kind === 'unmeasured-condition'));
  }
  const owner = makeEvidence(), clone = makeEvidence();
  clone.items.find(({ id }) => id === 61).serverCondition = 0.25;
  const result = comparePostDeathItems(original, owner, clone);
  assert.ok(result.differences.some(({ id, kind }) => id === 61 && kind === 'inconsistent-condition'));
  const online = makeEvidence();
  Object.assign(online.items[0], { online: true, liveCondition: 0.25 });
  assert.ok(comparePostDeathItems(original, online).differences.some(({ id, kind }) => id === 60 && kind === 'inconsistent-condition-views'));
});

test('private Lua export gates travel, native save, and quit to the exact request', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.script = readFileSync(new URL('../harness/squad-common-root.script', import.meta.url), 'utf8');
    lua.ctx.observer = renderCommonInventoryProbe();
    lua.ctx.casualty = renderCommonCasualtyProbe();
    lua.ctx.tag = tag;
    lua.ctx.epoch = epoch;
    await lua.doString(String.raw`
      assert(loadstring(observer))
      assert(loadstring(casualty))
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
      set('squad-common-travel.txt', nil)
      set('worker-level.txt', 'l02_garbage\n')
      local route = epoch .. ' ' .. tag .. ' 12 50 l05_bar stalker_50 sim_default_stalker_1\n'
      local proof = epoch .. ' ' .. tag .. ' 12 50 ' .. string.rep('a',32) .. ' ' .. string.rep('b',32) .. ' 2 ' .. string.rep('c',32) .. '\n'
      set('squad-common-reconcile-authority.txt', proof .. '50 stalker_50 sim_default_stalker_1\n')
      for _, name in ipairs({'travel', 'return-sent', 'kill-sent'}) do set('squad-common-casualty-'..name..'.txt', route) end
      local current, writes = 6, 0
      local command = proof .. '60 weapon_60 wpn_pm 6 7\n'
      local npc = { id=50, name=function() return 'stalker_50' end, section_name=function() return 'sim_default_stalker_1' end,
        group_id=65535, online=false, alive=function() return false end }
      local weapon = { id=60, name=function() return 'weapon_60' end, section_name=function() return 'wpn_pm' end,
        online=false, parent_id=50, get_ammo_elapsed=function() return current end, get_ammo_magsize=function() return 8 end,
        set_ammo_elapsed=function(_, count)
          assert(get('squad-common-magazine-sent.txt') == command)
          writes = writes + 1; current = count
        end }
      squad.npc_count = function() return 2 end
      local objects = {[12]=squad,[50]=npc,[60]=weapon}
      alife = function() return {object=function(_, id) return objects[id] end} end
      device = function() return {precache_frame=0} end
      level.object_by_id = function() return nil end
      IsWeapon = function(o) return o == weapon end
      for _, bad in ipairs({'6 9', '5 7', '6 6'}) do
        set('squad-common-magazine-request.txt', command:gsub('6 7\n$', bad..'\n'))
        callback(); assert(writes == 0)
      end
      set('squad-common-magazine-request.txt', command)
      weapon.parent_id = 51; callback(); assert(writes == 0)
      weapon.parent_id = 50; weapon.online = true; callback(); assert(writes == 0)
      weapon.online = false; callback(); assert(writes == 1 and current == 7)
      assert(get('squad-common-magazine-applied.txt') == command)
      current = 6; callback(); assert(writes == 1)
    `);
  } finally { lua.global.close(); }
});

function fixture(t, diverge = false, casualty = false, { reconcile = false, survivorDrift = false, corpseTransfer = false,
  corpseConditionDrift = false } = {}) {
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
  const killings = [];
  const transfers = [];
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
    const clone = reconcile && name === 'garbage-worker';
    const descendant = directory.split(/[\\/]/).includes('owner-descendant');
    const measurement = reconcile && (descendant || clone || name === 'cordon-worker');
    const reconciledStem = `zonem_${level}_${'b'.repeat(32)}`;
    let actorLevel = level, sequence = 0, dead = descendant || clone && existsSync(join(saves, reconciledStem + '.scop'));
    let moved = !corpseConditionDrift && (!clone || !corpseTransfer || dead);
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
      if (casualty && (name === 'cordon-worker' || clone)) {
        const split = `${seed} ${mark} 12 50 ${bar} stalker_50 sim_default_stalker_1\n`;
        const step = (command) => read(join(dir, `squad-common-casualty-${command}.txt`)) === split;
        const receipt = (command) => writeFileSync(join(dir, `squad-common-casualty-${command}.txt`), split);
        if (step('quit')) { close(); return; }
        if (clone && read(join(dir, 'squad-common-reconcile-close.txt')) === `${seed} ${mark} 12\n`) { close(); return; }
        if (actorLevel === level && !dead && step('travel')) { receipt('travel-sent'); actorLevel = bar; }
        if (actorLevel === bar && !dead && step('kill')) {
          if (clone) assert.match(read(join(dir, 'squad-common-reconcile-authority.txt')),
            new RegExp(`^${seed} ${mark} 12 50 [a-f0-9]{32} [a-f0-9]{32} 2 [a-f0-9]{32}\\n`));
          receipt('kill-sent'); dead = true; killings.push(name);
        }
        if (actorLevel === bar && dead && step('return') && !step('returned')) { receipt('return-sent'); actorLevel = level; receipt('returned'); }
        if (clone && corpseTransfer) {
          const path = (part) => join(dir, `squad-common-transfer-${part}.txt`);
          const command = read(path('request'));
          const acknowledged = (part) => read(path(part)) === command;
          if (command.startsWith(`${seed} ${mark} 12 50 `)) {
            if (actorLevel === garbage && !acknowledged('travel-sent')) {
              writeFileSync(path('travel-sent'), command);
              actorLevel = bar;
            }
            if (actorLevel === bar && acknowledged('apply') && !acknowledged('sent')) {
              assert.match(command, /\n60 weapon_60 wpn_pm 51 stalker_51 sim_default_stalker_0 7\n$/);
              writeFileSync(path('sent'), command);
              moved = true;
              transfers.push(command);
              writeFileSync(path('applied'), command);
            }
            if (actorLevel === bar && acknowledged('applied') && acknowledged('return')) {
              writeFileSync(path('return-sent'), command);
              actorLevel = garbage;
              writeFileSync(path('returned'), command);
            }
          }
        }
      }
      let frame = frameText({ actorLevel, mode, sequence: ++sequence, mark, seed });
      if (diverge && name === 'garbage-worker') frame = frame.replace('0.95 0.95 7 7', '0.95 0.95 8 8');
      if (measurement && dead) {
        frame = frame.replace('50 l05_bar 3', '51 l05_bar 2').replace(/^m 50[^\n]*\ni 60[^\n]*\ni 63[^\n]*\n/m, '');
        if (moved) frame = frame.replace('m 51 stalker_51 sim_default_stalker_0 0 1\n',
          'm 51 stalker_51 sim_default_stalker_0 0 2\ni 60 51 weapon_60 wpn_pm 0 weapon 0.95 0.95 7 7\n');
        if (clone && survivorDrift) frame = frame.replace('1 1 0 0', '1 1 2 2');
      }
      writeFileSync(join(dir, 'squad-inventory-out.txt'), frame);
      if (casualty && existsSync(join(dir, 'squad-casualty-watch.txt'))) {
        const sample = casualtyFrame({ actorLevel, sequence, mark, seed, dead });
        writeFileSync(join(dir, 'squad-casualty-sample.txt'), sample);
        if (measurement && existsSync(join(dir, 'squad-reconcile-items.txt'))) {
          const online = Number(actorLevel === bar);
          const rounds = clone && dead && survivorDrift ? '2 2' : '0 0';
          const weaponCondition = corpseConditionDrift && dead ? (clone ? '0.250980288' : '0.211764619') : '0.95';
          const conditions = (value) => `${value} ${online ? value : '-'}`;
          writeFileSync(join(dir, 'squad-reconcile-items-out.txt'), [sample.split('\n')[0],
            `60 weapon_60 wpn_pm ${dead && moved ? 51 : 50} ${online} weapon 7 7 ${conditions(weaponCondition)}`,
            `61 weapon_61 wpn_svt40 51 ${online} weapon ${rounds} ${conditions(1)}`,
            `62 weapon_62 wpn_pm 52 ${online} weapon 1 1 ${conditions(1)}`,
            dead ? '63 absent' : `63 pda_63 device_pda 50 ${online} other - - ${conditions(1)}`,
            'END', ''].join('\n'));
        }
      }
    };
    const timer = setInterval(tick, 35);
    t.after(() => clearInterval(timer));
    return { child, dir, stop: async () => {
      if ((clone || name === 'cordon-worker') && dead && actorLevel === level && child.exitCode === null) {
        const manifest = save(reconciledStem, 'reconciled game', 'reconciled Marshal');
        writeFileSync(join(saves, `zonem-${level}.json`), JSON.stringify(manifest));
        writeFileSync(join(dir, 'worker-saved.txt'), reconciledStem + ' marshal\n');
      }
      close();
    }, snapshot: async () => {
      if (name === 'cordon-worker' && dead) {
        const manifest = save(reconciledStem, 'owner game', 'owner Marshal');
        writeFileSync(join(saves, 'zonem-' + level + '.json'), JSON.stringify(manifest));
        writeFileSync(join(dir, 'worker-snapshot-saved.txt'), reconciledStem + ' marshal\n');
        return { stem: reconciledStem };
      }
      assert.equal(name, 'seed');
      const manifest = save(seedStem, 'seed game', 'seed Marshal');
      writeFileSync(join(saves, `zonem-${level}.json`), JSON.stringify(manifest));
      writeFileSync(join(dir, 'worker-snapshot-saved.txt'), seedStem + ' marshal\n');
      return { stem: seedStem };
    } };
  }
  return { root, source, start, starts, overlap, active, seedStem, killings, transfers };
}

async function checkNativeCasualtyLua(reconcile, transfer = false) {
  const lua = await Lua.create();
  try {
    lua.ctx.control = readFileSync(new URL('../harness/squad-common-root.script', import.meta.url), 'utf8');
    lua.ctx.observer = renderCommonCasualtyProbe(undefined, { reconcile });
    lua.ctx.reconcile = reconcile;
    lua.ctx.transfer = transfer;
    lua.ctx.tag = tag;
    lua.ctx.epoch = epoch;
    await lua.doString(String.raw`
      local home = reconcile and 'l02_garbage' or 'l01_escape'
      local return_edge = reconcile and 763 or 366
      local files, tick, callback, active, alive, travels, kills = {}, 0, nil, home, true, 0, 0
      local request = epoch .. ' ' .. tag .. ' 12 50 l05_bar stalker_50 sim_default_stalker_1\n'
      local prefix = 'squad-common-casualty-'
      local actor = {alive = function() return true end}
      db, USE_MARSHAL = {actor = actor}, true
      level = {name = function() return active end}
      device = function() return {precache_frame = 0} end
      time_global = function() tick = tick + 500; return tick end
      RegisterScriptCallback = function(name, callee) assert(name == 'actor_on_update'); callback = callee end
      getFS = function() return {update_path = function(_, _, name) return name:sub(7) end} end
      io = {open = function(path, mode)
        if mode == 'rb' and not files[path] then return end
        return {read = function(_, n) return files[path]:sub(1, n) end, close = function() return true end,
          write = function(_, ...) files[path] = table.concat({...}); return true end}
      end}
      local vertex = function(id) return {level_vertex_id = function() return id == return_edge and 17 or 90 end,
        level_id = function() return id == return_edge and 1 or 5 end, level_point = function() return home end} end
      game_graph = function() return {valid_vertex_id = function(_, id) return id == return_edge or id == 765 end,
        vertex = function(_, id) return vertex(id) end} end
      vector = function() return {set = function() return 'angles' end} end
      local squad = {id = 12, name = function() return 'group' end, section_name = function() return 'squad_section' end,
        clsid = function() return 1 end, npc_count = function() return alive and 3 or 2 end,
        commander_id = function() return alive and 50 or 51 end}
      local members = {}
      for id = 50, 52 do
        members[id] = {id = id, m_story_id = 65535, m_game_vertex_id = 765, m_level_vertex_id = 90,
          position = 'bar', group_id = 12, online = false, name = function() return 'stalker_' .. id end,
          section_name = function() return id == 50 and 'sim_default_stalker_1' or 'sim_default_stalker_0' end,
          alive = function() return id ~= 50 or alive end}
      end
      squad.squad_members = function()
        local id = 49
        return function()
          id = id + 1
          if id <= 52 then return { id = id, object = members[id] } end
        end
      end
      clsid = {online_offline_group_s = 1}
      se_load_var = function() return {tag = tag, name = 'group', section = 'squad_section'} end
      IsStalker = function(obj) return members[obj.id] == obj end
      get_object_story_id = function() return nil end
      local weapon = {id = 60, parent_id = 50, online = true, condition = 0.25, name = function() return 'weapon_60' end,
        section_name = function() return 'wpn_pm' end, get_ammo_elapsed = function() return 5 end}
      IsWeapon = function(obj) return obj == weapon end
      IsAmmo = function() return false end
      alife = function() return {object = function(_, id) return id == 12 and squad or id == 60 and weapon or members[id] end,
        level_name = function(_, id) return id == 1 and home or 'l05_bar' end} end
      level.object_by_id = function(id)
        if active ~= 'l05_bar' then return end
        if id == 60 then return {id = function() return 60 end, section = weapon.section_name, parent = function() return nil end,
          get_ammo_in_magazine = function() return 4 end, condition = function() return 0.21 end} end
        return {id = function() return id end, section = members[id].section_name, alive = members[id].alive,
          kill = function(self, killer, bypass)
            assert(id == 50 and killer == (reconcile and self or actor) and bypass == false and files[prefix .. 'kill-sent.txt'] == request)
            kills = kills + 1; alive = false; members[50].group_id = 65535; weapon.parent_id = 65535
          end}
      end
      change_level_now = function(pos, lvid, edge, angles)
        assert(angles == 'angles')
        if edge == 765 then
          assert(pos == 'bar' and lvid == 90 and files[prefix .. 'travel-sent.txt'] == request)
          active = 'l05_bar'
        else
          assert(edge == return_edge and pos == home and lvid == 17 and files[prefix .. 'return-sent.txt'] == request)
          active = home
        end
        for _, member in pairs(members) do member.online = active == 'l05_bar' end
        travels = travels + 1
      end

      assert(loadstring(control))(); on_game_start()
      local drive = callback
      files['worker-level.txt'] = home .. '\n'
      files['worker-epoch.txt'] = string.rep('2', 29) .. '\n'
      files[prefix .. 'travel.txt'] = request
      drive(); assert(travels == 0 and kills == 0)
      files['worker-epoch.txt'] = epoch .. '\n'
      if reconcile then
        drive(); assert(travels == 0)
        local prefix = epoch .. ' ' .. tag .. ' 12 50 ' .. string.rep('a', 32) .. ' ' .. string.rep('b', 32)
        local roster = ' 2 ' .. string.rep('c', 32) .. '\n50 stalker_50 sim_default_stalker_1\n' ..
          '51 stalker_51 sim_default_stalker_0\n52 stalker_52 sim_default_stalker_0\n'
        files['squad-common-reconcile-authority.txt'] = prefix .. roster:gsub('stalker_52 ', 'wrong_52 ')
        drive(); assert(travels == 0)
        files['squad-common-reconcile-authority.txt'] = prefix .. roster
      end
      drive(); assert(travels == 1 and kills == 0)
      files[prefix .. 'kill.txt'] = request:gsub('stalker_50', 'stalker_51')
      drive(); assert(kills == 0)
      files[prefix .. 'kill.txt'] = request
      if reconcile then
        members[52].group_id = 17
        drive(); assert(kills == 0)
        members[52].group_id = 12
      end
      drive(); drive(); assert(kills == 1 and not alive)

      assert(loadstring(observer))(); on_game_start()
      files['squad-casualty-watch.txt'] = tag .. ' 12 50 51 52\n'
      if reconcile then files['squad-reconcile-items.txt'] = '60\n' end
      callback()
      assert(files['squad-casualty-sample.txt']:find('50 stalker_50 sim_default_stalker_1 l05_bar 0 1 1 65535 65535', 1, true))
      if reconcile then
        assert(files['squad-reconcile-items-out.txt']:find('60 weapon_60 wpn_pm 65535 1 weapon 4 5 0.25 0.21', 1, true))
        local object_by_id = level.object_by_id
        level.object_by_id = function(id) if id ~= 60 then return object_by_id(id) end end
        callback()
        assert(files['squad-reconcile-items-out.txt']:find('60 weapon_60 wpn_pm 65535 1 weapon - 5 0.25 -', 1, true))
        level.object_by_id = object_by_id
      end
      files[prefix .. 'return.txt'] = request
      drive(); drive()
      assert(travels == 2 and kills == 1 and files[prefix .. 'returned.txt'] == request)
      if transfer then
        local t = 'squad-common-transfer-'
        local header = files['squad-common-reconcile-authority.txt']:match('^([^\n]+)\n')
        local command = header .. '\n60 weapon_60 wpn_pm 51 stalker_51 sim_default_stalker_0 5\n'
        local moves, single, capacity, distance, client_parent = 0, true, 20, 1, 50
        local lootable = {wpn_pm = true}
        xr_corpse_detection = {lootable_table = lootable}
        ini_sys = {line_exist = function(_, _, field) return field ~= 'can_take' end,
          r_bool = function(_, _, field) assert(field == 'use_single_item_rule'); return single end,
          r_float = function(_, _, field) assert(field == 'inv_max_weight'); return capacity end}
        weapon.parent_id, weapon.online = 50, false
        squad.squad_members = function()
          local i = 50
          return function() i = i + 1; if i <= 52 then return {id = i, object = members[i]} end end
        end
        local make_sim = alife
        alife = function()
          local sim = make_sim()
          sim.get_children = function(_, owner)
            local emitted
            return function()
              if not emitted and weapon.parent_id == owner.id then emitted = true; return 60 end
            end
          end
          return sim
        end
        local live_weapon = {id = function() return 60 end, section = weapon.section_name, is_weapon = function() return true end,
          get_ammo_in_magazine = function() return 5 end, weight = function() return 2 end}
        local function actor_object(id)
          return {id = function() return id end, alive = members[id].alive,
            position = function() return {distance_to_sqr = function() return distance end} end,
            level_vertex_id = function() return 90 end, accessible = function() return true end,
            deadbody_can_take_status = function() return true end, deadbody_closed_status = function() return false end,
            get_total_weight_force_update = function() return 3 end, get_current_outfit = function() return nil end,
            iterate_inventory = function(self, cb) if client_parent == id then cb(self, live_weapon) end end,
            transfer_item = function(_, item, target)
              assert(id == 50 and item == live_weapon and target:id() == 51 and files[t .. 'sent.txt'] == command)
              moves = moves + 1
            end}
        end
        live_weapon.parent = function() return actor_object(client_parent) end
        level.object_by_id = function(id)
          if active ~= 'l05_bar' then return end
          if id == 60 then return live_weapon end
          return actor_object(id)
        end
        local travel = change_level_now
        change_level_now = function(pos, lvid, edge, angles)
          assert(files[t .. (edge == 765 and 'travel-sent.txt' or 'return-sent.txt')] == command)
          travel(pos, lvid, edge, angles)
          weapon.online = active == 'l05_bar'
        end

        files[t .. 'request.txt'] = command:gsub('stalker_51 ', 'stalker_52 ')
        drive(); assert(travels == 2)
        files[t .. 'request.txt'] = command
        drive(); assert(travels == 3 and moves == 0)
        files[t .. 'apply.txt'] = command
        drive(); assert(moves == 0 and not files[t .. 'sent.txt'])
        single, capacity = false, 4
        drive(); assert(moves == 0)
        capacity, distance = 20, 10
        drive(); assert(moves == 0)
        distance, lootable.wpn_pm = 1, nil
        drive(); assert(moves == 0)
        lootable.wpn_pm = true
        drive(); drive(); assert(moves == 1 and not files[t .. 'applied.txt'])
        weapon.parent_id = 51
        drive(); assert(moves == 1 and not files[t .. 'applied.txt'])
        client_parent = 51
        drive(); assert(files[t .. 'applied.txt'] == command)
        files[t .. 'return.txt'] = command
        drive(); drive(); assert(travels == 4 and moves == 1 and files[t .. 'returned.txt'] == command)
      end
      files['worker-epoch.txt'] = string.rep('3', 29) .. '\n'
      drive(); assert(travels == (transfer and 4 or 2) and kills == 1)
      if reconcile then
        local quits = 0
        get_console = function() return {execute = function(_, value) assert(value == 'quit'); quits = quits + 1 end} end
        files['squad-common-reconcile-close.txt'] = epoch .. ' ' .. tag .. ' 12\n'
        drive(); assert(quits == 0)
        files['squad-common-reconcile-close.txt'] = string.rep('3', 29) .. ' ' .. tag .. ' 12\n'
        drive(); assert(quits == 1 and kills == 1)
      end
    `);
  } finally { lua.global.close(); }
}

test('stock casualty Lua requires a bound live leader and executes exactly one kill', () => checkNativeCasualtyLua(false));
test('clone Lua requires the exact roster authorization, attributes death to self and rejects its stale epoch', () => checkNativeCasualtyLua(true));
test('native transfer uses corpse-to-survivor events once and waits for both inventory views', () => checkNativeCasualtyLua(true, true));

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

test('records a durable casualty from the owner and refuses the surviving clone', async (t) => {
  const { start, source, root, active } = fixture(t, false, true);
  const report = await runSquadCommonRoot({ live: true, source, root, 'casualty-split': true }, { start, timeoutMs: 3000 });
  assert.equal(report.outcome, 'passed');
  assert.equal(report.casualty.outcome, 'passed');
  assert.equal(report.casualty.casualty.count, 2);
  assert.equal(report.casualty.afterClone.count, 3);
  assert.equal(report.casualty.returned.actorLevel, cordon);
  assert.deepEqual(report.casualty.authority, { revision: 2, dead: [report.casualty.memberTags[50]], cloneRejected: true, durable: true });
  assert.equal(existsSync(join(root, 'garbage-worker', 'appdata', 'zonem', 'squad-common-casualty-kill.txt')), false);
  assert.equal(active.size, 0);
});

test('replays one durable death only in the disposable clone and reopens it with the survivors', async (t) => {
  const { start, source, root, active, starts, killings } = fixture(t, false, true, { reconcile: true });
  const report = await runSquadCommonRoot({ live: true, source, root, 'reconcile-clone': true }, { start, timeoutMs: 3000 });
  const replay = report.reconciliation;
  assert.deepEqual(starts, ['seed', 'worker', 'cordon-worker', 'garbage-worker', 'garbage-worker']);
  assert.deepEqual(killings, ['cordon-worker', 'garbage-worker']);
  assert.equal(active.size, 0);
  assert.equal(report.outcome, 'reconciled-with-inventory-drift');
  assert.equal(replay.clone.world, report.casualty.worlds.clone.world);
  assert.equal(replay.before.frame.count, 3);
  assert.equal(replay.cold.frame.count, 2);
  assert.notEqual(replay.cold.frame.epoch, replay.applied.frame.epoch);
  assert.deepEqual(replay.cold.frame.members.filter((member) => member.alive).map((member) => member.id), [51, 52]);
  assert.equal(replay.cold.items[0].parentId, 51);
  assert.deepEqual(replay.inventory.cold.comparison.changes, [{ scope: 'item', id: 60, field: 'added' }]);
  assert.deepEqual(replay.postDeath.cold.effects.owner, [{ id: 60, kind: 'transferred-to-survivor', previousParent: 50, parentId: 51 },
    { id: 63, kind: 'disappeared', previousParent: 50 }]);
  assert.deepEqual(replay.postDeath.cold.effects.clone, replay.postDeath.cold.effects.owner);
  assert.equal(replay.postDeath.cold.match, true);
  assert.deepEqual(replay.handoff, { status: 'fixture-only', ownerAndCloneMatch: true });
  assert.deepEqual(replay.commands, { before: { ordinaryMailboxes: [] }, beforeKill: { ordinaryMailboxes: [] },
    beforeStop: { ordinaryMailboxes: [] }, changedPrivateReceipts: [], afterCold: { ordinaryMailboxes: [] } });
});

test('withholds the clone save when its survivor rounds differ from the actual owner', async (t) => {
  const { start, source, root, starts, active } = fixture(t, false, true, { reconcile: true, survivorDrift: true });
  await assert.rejects(runSquadCommonRoot({ live: true, source, root, 'reconcile-clone': true }, { start, timeoutMs: 3000 }),
    /Unsafe post-death owner\/clone inventory evidence at after/);
  const { reconciliation } = JSON.parse(readFileSync(join(root, 'report.json'), 'utf8'));
  assert.deepEqual(reconciliation.postDeath.after.differences, [{ id: 61, kind: 'changed-quantity',
    owner: { rounds: 0, serverRounds: 0 }, clone: { rounds: 2, serverRounds: 2 } }]);
  assert.deepEqual(reconciliation.handoff, { status: 'withheld' });
  assert.equal(reconciliation.checkpoint, undefined);
  assert.equal(existsSync(join(root, 'garbage-worker', 'appdata', 'zonem', 'worker-saved.txt')), false);
  assert.deepEqual(starts, ['seed', 'worker', 'cordon-worker', 'garbage-worker']);
  assert.equal(active.size, 0);
});

test('the owner checkpoint path keeps both fingerprints and never runs death on the receiver', async (t) => {
  const { start, source, root, active, killings, transfers } = fixture(t, false, true, { reconcile: true });
  const report = await runSquadCommonRoot({ live: true, source, root, 'owner-checkpoint': true }, { start, timeoutMs: 3000 });
  assert.equal(report.outcome, 'passed');
  const { lineage, authority, handoff } = report.reconciliation;
  assert.deepEqual(lineage.phases, ['restoredOwner', 'arrival', 'exported', 'cold', 'advancing']);
  assert.equal(handoff.status, 'verified-descendant-only');
  assert.equal(authority.cloneAuthorized, false);
  assert.equal(authority.revision, 2);
  assert.deepEqual(killings, ['cordon-worker']);
  assert.equal(transfers.length, 0);
  assert.equal(active.size, 0);
  const { sealed } = lineage;
  assert.equal(sameGeneration(sealed, sealed), true);
  for (const delta of [{ stem: 'other' }, { sha256: '1'.repeat(64) }, { companion: { ...sealed.companion, size: 0 } }])
    assert.equal(sameGeneration(sealed, { ...sealed, ...delta }), false);
});

test('owner checkpoint recovery rejects a divergent receiver even with the correct casualty', async (t) => {
  const { start, source, root, active, killings } = fixture(t, false, true, { reconcile: true, survivorDrift: true });
  await assert.rejects(runSquadCommonRoot({ live: true, source, root, 'owner-checkpoint': true },
    { start, timeoutMs: 3000 }), /Unsafe post-death owner\/clone inventory evidence at cold/);
  assert.deepEqual(killings, ['cordon-worker']);
  assert.equal(active.size, 0);
});

test('withholds the clone save when only the inherited corpse weapon condition diverges', async (t) => {
  const { start, source, root, active } = fixture(t, false, true, { reconcile: true, corpseConditionDrift: true });
  await assert.rejects(runSquadCommonRoot({ live: true, source, root, 'reconcile-clone': true, 'transfer-corpse-weapon': true },
    { start, timeoutMs: 3000 }), /Unsafe post-death owner\/clone inventory evidence at after/);
  const report = JSON.parse(readFileSync(join(root, 'report.json'), 'utf8'));
  const { reconciliation, casualty } = report;
  assert.equal(casualty.ownerOnlineItems.items[0].liveCondition, 0.211764619);
  assert.equal(reconciliation.applied.items[0].liveCondition, 0.250980288);
  assert.equal(reconciliation.postDeath.after.inventory.match, true);
  assert.deepEqual(reconciliation.postDeath.after.differences, [{ id: 60, kind: 'condition-drift',
    owner: { serverCondition: 0.211764619, liveCondition: null }, clone: { serverCondition: 0.250980288, liveCondition: null } }]);
  assert.equal(reconciliation.checkpoint, undefined);
  assert.equal(reconciliation.magazine, undefined);
  assert.equal(reconciliation.transfer, undefined);
  assert.equal(active.size, 0);
});

test('opt-in transfers one corpse weapon and verifies the same survivor on the cold clone', async (t) => {
  const { start, source, root, transfers, active } = fixture(t, false, true, { reconcile: true, corpseTransfer: true });
  const report = await runSquadCommonRoot({ live: true, source, root, 'reconcile-clone': true, 'transfer-corpse-weapon': true },
    { start, timeoutMs: 3000 });
  const { reconciliation } = report;
  assert.equal(transfers.length, 1);
  assert.equal(active.size, 0);
  assert.deepEqual(reconciliation.transfer.before.differences, [{ id: 60, kind: 'parent-drift', owner: 51, clone: 50 }]);
  assert.ok(Object.values(reconciliation.transfer.receipts).every(Boolean));
  assert.equal(reconciliation.postDeath.cold.match, true);
  assert.equal(reconciliation.cold.items[0].parentId, 51);
  assert.equal(reconciliation.cold.items[0].rounds, 7);
  assert.equal(reconciliation.handoff.status, 'fixture-only');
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
