import { createHash, randomBytes } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { provisionWorker, recoverWorkerSave, startWorker } from '../dedicated/worker.mjs';
import { openSquadAuthority, squadCheckpointSeal } from '../src/squad-authority.mjs';
import { stageSquadHandoff } from '../src/squad-handoff.mjs';
import { compareInventory, inventoryCoverage, parseInventoryFrame } from './squad-inventory.mjs';

const cordon = 'l01_escape', garbage = 'l02_garbage';
const usage = 'Usage: node harness/squad-common-root.mjs --live [--casualty-split | --owner-checkpoint | --owner-cohort-checkpoint | --reconcile-clone [--transfer-corpse-weapon]] --source CLOSED_GAME --root NEW_DIR';
const inventoryOut = 'squad-inventory-out.txt';
const cohortControl = 'squad-cohort-inventory-control.txt';
const cohortOut = 'squad-cohort-inventory-out.txt';
const casualtyOut = 'squad-casualty-sample.txt';
const reconcileItemsOut = 'squad-reconcile-items-out.txt';
// Keep the same tolerance as the independently sampled survivor inventory.
const conditionTolerance = 1e-6;
const validCondition = (value) => Number.isFinite(value) && value >= 0 && value <= 1;
const sameCondition = (a, b) => validCondition(a) && validCondition(b) && Math.abs(a - b) <= conditionTolerance;

function parseTrackedCondition(value) {
  if (value === '-') return null;
  if (/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value ?? '') && validCondition(+value)) return +value;
}
const maxFrame = 128 * 1024;
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
const running = (host) => host.child.exitCode === null && host.child.signalCode === null;

function requireEvidence(condition, message) {
  if (!condition) throw Error(message);
}

function read(path, limit = 1024) {
  try {
    const info = entry(path);
    if (!info?.isFile() || info.size > limit) return;
    const text = readFileSync(path, 'utf8');
    if (Buffer.byteLength(text) <= limit) return text;
  } catch (error) {
    if (!['ENOENT', 'EACCES', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
  }
}

function adaptProbe(stock, replacements) {
  for (const [old, next] of replacements) {
    requireEvidence(stock.split(old).length === 2, 'The native probe contract changed');
    stock = stock.replace(old, () => next);
  }
  return stock;
}

export function renderCommonInventoryProbe(stock = readFileSync(new URL('./squad-inventory.script', import.meta.url), 'utf8'), { reconcile = false } = {}) {
  return adaptProbe(stock, [
    ["if read('worker-level.txt', 32) ~= level_name .. '\\n' then return end",
      "local assigned = read('worker-level.txt', 32)\n    if assigned ~= level_name .. '\\n' and assigned ~= 'l02_garbage\\n' then return end"],
    ['    local members, seen = {}, {}',
      `    if ${reconcile ? '(count ~= 3 and count ~= 2)' : 'count ~= 3'} or squad.online ~= false or map == level_name or map == 'l02_garbage' then return end\n` +
      '    local members, seen = {}, {}'],
    ['        local member_name, member_section = member:name(), member:section_name()',
      '        local vertex = member.m_game_vertex_id\n' +
      '        if member.online ~= false or not integer(vertex, 0, 65534) or not graph:valid_vertex_id(vertex) or\n' +
      '            sim:level_name(graph:vertex(vertex):level_id()) ~= map then return end\n' +
      '        local member_name, member_section = member:name(), member:section_name()'],
    ['if not request or not db.actor or level.name() ~= level_name then return end',
      "if not request or not db.actor or not db.actor:alive() or device().precache_frame > 0 or\n" +
      "        (level.name() ~= level_name and level.name() ~= 'l02_garbage') then return end"],
    ["local header = table.concat({ 'squad-inventory-v1', request.tag, sequence, status }, ' ')",
      "local seed = read('worker-epoch.txt', 30)\n    local epoch = seed and seed:match('^(%d+)\\n$')\n" +
      "    if not epoch or #epoch ~= 29 then return end\n" +
      "    local header = table.concat({ 'squad-inventory-v1', request.tag, sequence, status, level.name(), epoch }, ' ')"],
  ]);
}

export function renderCohortInventoryProbe() {
  return adaptProbe(renderCommonInventoryProbe(), [
    ['squad-inventory-control.txt', cohortControl], ['squad-inventory-out.txt', cohortOut],
    ["tag = value:match('^select%-offline%-weapon ([a-f0-9]+)\\n$')\n    if tag and #tag == 32 then return { mode = 'selected', tag = tag, offline_weapon = true } end",
      "local excluded\n    tag, excluded = value:match('^select%-offline%-weapon ([a-f0-9]+) ([%w_]+)\\n$')\n" +
      "    if tag and #tag == 32 then return { mode = 'selected', tag = tag, offline_weapon = true, excluded = excluded } end"],
    ['if group and ((offline_weapon and not on_map)', 'if group and group.map ~= request.excluded and ((offline_weapon and not on_map)'],
  ]);
}

function inventoryDigest(frame) {
  return createHash('sha256').update(JSON.stringify([frame.squad, frame.members, frame.runtimeBolts])).digest('hex');
}

export function compareCohortInventory(original, frame) {
  const comparison = compareCommonInventory(original, frame);
  return { ...comparison, match: comparison.match && comparison.unknownRounds.length === 0 &&
    inventoryDigest(original) === inventoryDigest(frame) };
}

function cohortRoster(frame) {
  const tags = new Map(frame.members.map((member) => [member.id, createHash('sha256')
    .update(JSON.stringify([frame.tag, frame.squad.id, member.id, member.name, member.section])).digest('hex').slice(0, 32)]));
  return { id: frame.tag, commander: tags.get(frame.squad.leaderId), members: [...tags.values()] };
}

export function renderCommonCasualtyProbe(stock = readFileSync(new URL('./squad-casualty-live.script', import.meta.url), 'utf8'), { reconcile = false } = {}) {
  const probe = adaptProbe(stock, [
    ['local last, request', 'local last, request, sequence\nsequence = 0'],
    ["    local record = se_load_var(engine_id, obj:name(), 'zonem_squad_roster_live_member')\n    if not record or record.group ~= request.tag then return engine_id .. ' unbound' end",
      "    if obj.id ~= engine_id or not IsStalker(obj) then return engine_id .. ' unbound' end"],
    ["{ engine_id, record.tag, map,", "{ engine_id, obj:name(), obj:section_name(), map,"],
    ["    if not request then", "    if not db.actor or not db.actor:alive() or device().precache_frame > 0 then return end\n    if not request then"],
    ["local tag, a, b, c = line:match('^([a-f0-9]+) (%d+) (%d+) (%d+)\\n$')",
      "local tag, group, a, b, c = line:match('^([a-f0-9]+) (%d+) (%d+) (%d+) (%d+)\\n$')"],
    ['request = { tag = tag, tonumber(a), tonumber(b), tonumber(c) }',
      'request = { tag = tag, group = tonumber(group), tonumber(a), tonumber(b), tonumber(c) }'],
    ['    local rows = {}', `    local sim = alife()
    local group = sim and sim:object(request.group)
    if not USE_MARSHAL or not group or group.id ~= request.group or group:clsid() ~= clsid.online_offline_group_s then return end
    local saved = se_load_var(group.id, group:name(), 'zonem_squad_inventory_probe')
    if type(saved) ~= 'table' or saved.tag ~= request.tag or saved.name ~= group:name() or saved.section ~= group:section_name() then return end
    local file = io.open(path('worker-epoch.txt'), 'rb')
    if not file then return end
    local seed = file:read(31)
    file:close()
    local epoch = seed and seed:match('^(%d+)\\n$')
    if not epoch or #epoch ~= 29 then return end
    sequence = sequence + 1
    local rows = { table.concat({ 'common-casualty-v1', request.tag, epoch, level.name(), sequence,
        group.id, group:npc_count(), group:commander_id() }, ' ') }`],
    ['pcall(describe, alife(), id)', 'pcall(describe, sim, id)'],
  ]);
  if (!reconcile) return probe;
  return adaptProbe(probe, [["    if out then out:write(table.concat(rows, '\\n'), '\\nEND\\n'); out:close() end", `    if out then out:write(table.concat(rows, '\\n'), '\\nEND\\n'); out:close() end
    local watch = io.open(path('squad-reconcile-items.txt'), 'rb')
    if not watch then return end
    local ids = watch:read(4097)
    watch:close()
    if not ids or #ids > 4096 or ids:sub(-1) ~= '\\n' then return end
    local item_rows = { rows[1] }
    local function measured_condition(get)
        local ok, value = pcall(get)
        if ok and type(value) == 'number' and value >= 0 and value <= 1 then return string.format('%.9g', value) end
        return '-'
    end
    for value in ids:gmatch('([^\\n]+)\\n') do
        local id = tonumber(value)
        if not id or id < 1 or id >= 65535 or id % 1 ~= 0 or #item_rows > 512 then return end
        local item = sim:object(id)
        local ok, row = pcall(function()
            if not item then
                if level.object_by_id(id) then return end
                return id .. ' absent'
            end
            if item.id ~= id or type(item.parent_id) ~= 'number' or type(item.online) ~= 'boolean' then return end
            local name, section = item:name(), item:section_name()
            local live = level.object_by_id(id)
            if live and not item.online then return end
            if live then
                local parent = live:parent()
                local parent_id = parent and parent:id() or 65535
                if live:id() ~= id or live:section() ~= section or parent_id ~= item.parent_id then live = nil end
            end
            local kind, rounds, server_rounds = 'other', '-', '-'
            if IsWeapon(item) then
                kind, server_rounds = 'weapon', item:get_ammo_elapsed()
                if item.online then
                    if live then rounds = live:get_ammo_in_magazine() end
                else rounds = server_rounds end
            elseif IsAmmo(item) then
                kind = 'box'
                if live then rounds = live:ammo_get_count() end
            end
            local server_condition = measured_condition(function() return item.condition end)
            local live_condition = live and measured_condition(function() return live:condition() end) or '-'
            return table.concat({ id, name, section, item.parent_id, item.online and 1 or 0, kind, rounds, server_rounds,
                server_condition, live_condition }, ' ')
        end)
        item_rows[#item_rows + 1] = ok and row or id .. ' unknown'
    end
    local output = io.open(path('${reconcileItemsOut}'), 'wb')
    if output then output:write(table.concat(item_rows, '\\n'), '\\nEND\\n'); output:close() end`]]);
}

export function parseCommonCasualtyFrame(text, { original, epoch, actorLevel }) {
  if (typeof text !== 'string' || text.length > 4096 || !text.endsWith('\nEND\n')) return;
  const [header, ...lines] = text.slice(0, -5).split('\n');
  const parts = header.split(' ');
  const [version, tag, seed, map, seq, id, size, commander] = parts;
  const nativeId = (value) => /^[1-9][0-9]{0,4}$/.test(value) && Number(value) < 65535;
  const sequence = Number(seq);
  if (parts.length !== 8 || version !== 'common-casualty-v1' || tag !== original.tag || !/^[0-9]{29}$/.test(epoch) ||
      seed !== epoch || map !== actorLevel || !/^[1-9][0-9]*$/.test(seq) || !Number.isSafeInteger(sequence) ||
      id !== String(original.squad.id) || !/^[23]$/.test(size) || !nativeId(commander) || lines.length !== original.members.length) return;
  const members = lines.map((line, i) => {
    const [id, name, section, map, alive, online, live, group, lead, extra] = line.split(' ');
    const expected = original.members[i];
    if (id !== String(expected.id) || name !== expected.name || section !== expected.section || map !== original.squad.map ||
        ![alive, online, live].every((flag) => flag === '0' || flag === '1') ||
        ![String(original.squad.id), '65535'].includes(group) || !(nativeId(lead) || lead === '65535') || extra !== undefined) return;
    return { id: +id, name, section, map, alive: alive === '1', online: online === '1', live: live === '1', group: +group, commander: +lead };
  });
  if (members.every(Boolean)) return { actorLevel, epoch, sequence, count: +size, commander: +commander, members };
}

export function readReconcileItems(text, frame, originalItems, tag, group) {
  if (!text?.endsWith('\nEND\n')) return;
  const [header, ...rows] = text.slice(0, -5).split('\n');
  if (header !== `common-casualty-v1 ${tag} ${frame.epoch} ${frame.actorLevel} ${frame.sequence} ${group} ${frame.count} ${frame.commander}` ||
      rows.length !== originalItems.length) return;
  const items = rows.map((row, index) => {
    const [id, name, section, rawParent, online, kind, rawRounds, rawServer, rawCondition, rawLiveCondition, extra] = row.split(' ');
    const item = originalItems[index];
    if (id !== String(item.id)) return;
    if (['absent', 'unknown'].includes(name) && section === undefined) return { id: item.id, state: name };
    const count = (value) => /^\d{1,5}$/.test(value) && +value <= 65535;
    const serverCondition = parseTrackedCondition(rawCondition), liveCondition = parseTrackedCondition(rawLiveCondition);
    if (!section || !count(rawParent) || !/^[01]$/.test(online) || !['weapon', 'box', 'other'].includes(kind) ||
        !(rawRounds === '-' || count(rawRounds)) || !(rawServer === '-' || count(rawServer)) || extra !== undefined ||
        (kind === 'weapon' ? rawServer === '-' || (online === '0' && rawRounds !== rawServer) : rawServer !== '-') ||
        ((kind === 'other' || (kind === 'box' && online === '0')) && rawRounds !== '-') ||
        serverCondition === undefined || liveCondition === undefined || (online === '0' && liveCondition !== null)) return;
    const parentId = +rawParent;
    return { id: item.id, state: item.name !== name || item.section !== section || item.kind !== kind ? 'identity-drift' :
      item.parentId === parentId ? 'same-owner' : parentId === 65535 ? 'ground' : 'different-owner', name, section, parentId, online: online === '1',
    kind, rounds: rawRounds === '-' ? null : +rawRounds, serverRounds: rawServer === '-' ? null : +rawServer,
    serverCondition, liveCondition };
  });
  return items.every(Boolean) ? items : undefined;
}

function measuredWeaponCondition(item) {
  return validCondition(item.serverCondition) && (item.online ? validCondition(item.liveCondition) : item.liveCondition === null);
}

function conditionReading({ id, serverCondition, liveCondition }) {
  return { id, serverCondition, liveCondition };
}

function weaponConditionViewsDiffer(item) {
  return item.kind === 'weapon' && item.online && measuredWeaponCondition(item) && !sameCondition(item.serverCondition, item.liveCondition);
}

/** Compare the branches' post-death evidence without relabeling, merging or crediting items. */
export function comparePostDeathItems(original, owner, clone) {
  const initial = original.members.flatMap((member) => member.items);
  const initialIds = new Set(initial.map(({ id }) => id));
  const originalMembers = new Set(original.members.map(({ id }) => id));
  const survivors = new Set(owner.inventory.members.map(({ id }) => id));
  const effects = { owner: [], clone: [] }, differences = [];

  function index(side, evidence) {
    const observed = new Map(evidence.items.map((item) => [item.id, item]));
    const held = new Map(), names = new Map();
    if (evidence.frame && evidence.frame.commander !== evidence.inventory.squad.leaderId)
      differences.push({ side, kind: 'inconsistent-commander', casualty: evidence.frame.commander, inventory: evidence.inventory.squad.leaderId });
    for (const { id: member, items } of evidence.inventory.members) {
      for (const item of items) {
        const previous = held.get(item.id);
        if (previous) differences.push({ side, id: item.id, kind: 'duplicate', parents: [previous.parentId, member] });
        held.set(item.id, item);
      }
    }
    for (const item of [...evidence.items, ...held.values()]) {
      if (!item.name) continue;
      const key = `${item.section}:${item.name}`;
      const previous = names.get(key);
      if (previous !== undefined && previous !== item.id) differences.push({ side, kind: 'duplicate', ids: [previous, item.id] });
      else names.set(key, item.id);
    }
    for (const item of held.values()) {
      if (!initialIds.has(item.id)) differences.push({ side, id: item.id, kind: 'untracked-item', parentId: item.parentId });
    }
    for (const item of initial) {
      const row = observed.get(item.id), holding = held.get(item.id);
      if (!row || ['identity-drift', 'unknown'].includes(row.state)) {
        differences.push({ side, id: item.id, kind: 'unverified-item', evidence: row });
        continue;
      }
      if ((row.state === 'absent' && holding) || (row.state !== 'absent' && survivors.has(row.parentId) !== Boolean(holding)) ||
          (holding && ['name', 'section', 'parentId', 'online', 'kind', 'rounds', 'serverRounds'].some((key) => holding[key] !== row[key])))
        differences.push({ side, id: item.id, kind: 'inconsistent-parent-or-quantity', tracked: row, inventory: holding });
      if (row.state === 'absent') {
        effects[side].push({ id: item.id, kind: 'disappeared', previousParent: item.parentId });
        continue;
      }
      if (row.kind === 'weapon') {
        if (!measuredWeaponCondition(row)) differences.push({ side, kind: 'unmeasured-condition', ...conditionReading(row) });
        if (weaponConditionViewsDiffer(row)) differences.push({ side, kind: 'inconsistent-condition-views', ...conditionReading(row) });
        if (validCondition(row.serverCondition) && validCondition(item.serverCondition) && !sameCondition(item.serverCondition, row.serverCondition))
          effects[side].push({ id: item.id, kind: 'changed-condition', before: item.serverCondition, after: row.serverCondition });
        if (holding && (!sameCondition(holding.serverCondition, row.serverCondition) ||
            !sameCondition(holding.condition, row.online ? row.liveCondition : row.serverCondition)))
          differences.push({ side, id: item.id, kind: 'inconsistent-condition',
            tracked: { serverCondition: row.serverCondition, liveCondition: row.liveCondition },
            inventory: { serverCondition: holding.serverCondition, condition: holding.condition } });
      }
      if (row.parentId !== 65535 && !originalMembers.has(row.parentId))
        differences.push({ side, id: item.id, kind: 'outside-roster-parent', parentId: row.parentId });
      if (row.parentId !== item.parentId && survivors.has(row.parentId)) effects[side].push({ id: item.id,
        kind: 'transferred-to-survivor', previousParent: item.parentId, parentId: row.parentId });
      if (item.rounds !== null && row.rounds !== null && row.rounds !== item.rounds)
        effects[side].push({ id: item.id, kind: 'changed-quantity', before: item.rounds, after: row.rounds });
      if ((row.kind === 'weapon' || row.kind === 'box') && row.rounds === null)
        differences.push({ side, id: item.id, kind: 'unmeasured-quantity' });
    }
    return observed;
  }

  const left = index('owner', owner);
  if (!clone) return { match: differences.length === 0, effects, differences };
  const right = index('clone', clone);
  for (const { id } of initial) {
    const a = left.get(id), b = right.get(id);
    if (!a || !b) continue;
    if ((a.state === 'absent') !== (b.state === 'absent')) {
      differences.push({ id, kind: 'disappeared', owner: a.state, clone: b.state });
      continue;
    }
    if (a.state === 'absent' || b.state === 'absent') continue;
    if (a.parentId !== b.parentId) differences.push({ id, kind: 'parent-drift', owner: a.parentId, clone: b.parentId });
    if (a.rounds !== b.rounds || a.serverRounds !== b.serverRounds) differences.push({ id, kind: 'changed-quantity',
      owner: { rounds: a.rounds, serverRounds: a.serverRounds }, clone: { rounds: b.rounds, serverRounds: b.serverRounds } });
    if (a.kind === 'weapon' && b.kind === 'weapon' && measuredWeaponCondition(a) && measuredWeaponCondition(b) &&
        (!sameCondition(a.serverCondition, b.serverCondition) || a.online !== b.online ||
          (a.online && !sameCondition(a.liveCondition, b.liveCondition)))) differences.push({ id, kind: 'condition-drift',
      owner: { serverCondition: a.serverCondition, liveCondition: a.liveCondition },
      clone: { serverCondition: b.serverCondition, liveCondition: b.liveCondition } });
  }
  const inventory = compareInventory(owner.inventory, clone.inventory);
  return { match: differences.length === 0 && inventory.match && inventory.sourceChanges.length === 0,
    effects, differences, inventory };
}

// Disposable replay only. Never amend survivor weapons, change an item's parent,
// create an item, or resolve more than one ambiguous outcome at a time.
export function corpseMagazineChange(original, owner, clone) {
  const result = comparePostDeathItems(original, owner, clone);
  if (!result.inventory.match || result.inventory.sourceChanges.length || result.differences.length !== 1) return;
  const [{ kind, id }] = result.differences;
  if (kind !== 'changed-quantity') return;
  const victim = original.squad.leaderId;
  const weapon = original.members.find(m => m.id === victim)?.items.find(item => item.id === id);
  if (weapon?.kind !== 'weapon' || weapon.parentId !== victim || weapon.online ||
      !Number.isInteger(weapon.rounds) || weapon.rounds < 1 || weapon.rounds !== weapon.serverRounds) return;
  const [a, b] = [owner, clone].map(e => e.items.find(item => item.id === id));
  for (const item of [a, b]) {
    if (!item || item.state !== 'same-owner' || item.parentId !== victim || item.online !== false ||
        item.name !== weapon.name || item.section !== weapon.section || item.kind !== 'weapon' ||
        !Number.isInteger(item.rounds) || item.rounds < 0 || item.rounds > weapon.rounds ||
        item.rounds !== item.serverRounds) return;
  }
  return { id, name: weapon.name, section: weapon.section, before: b.rounds, target: a.rounds };
}

export function corpseWeaponTransfer(original, owner, clone) {
  const comparison = comparePostDeathItems(original, owner, clone);
  if (comparison.differences.length !== 1 || comparison.inventory.changes.length !== 1 ||
      comparison.inventory.sourceChanges.length || comparison.inventory.unknownRounds.length) return;
  const [{ id, kind, owner: destination, clone: source }] = comparison.differences;
  const [{ id: inventoryId, field, scope }] = comparison.inventory.changes;
  const victim = original.squad.leaderId;
  if (kind !== 'parent-drift' || source !== victim || destination === victim || id !== inventoryId || scope !== 'item' || field !== 'removed') return;
  const weapon = original.members.find((member) => member.id === victim)?.items.find((item) => item.id === id);
  const survivor = original.members.find((member) => member.id === destination);
  const holder = owner.inventory.members.find((member) => member.id === destination);
  const both = [owner, clone];
  if (weapon?.kind !== 'weapon' || weapon.parentId !== victim || weapon.online !== false || !survivor ||
      holder?.name !== survivor.name || holder?.section !== survivor.section ||
      !both.every(({ frame }) => frame?.members.some((m) => m.id === victim && !m.alive && m.group === 65535) &&
        frame?.members.some((m) => m.id === destination && m.alive && m.group === original.squad.id))) return;
  const [a, b] = both.map(({ items }) => items.find((item) => item.id === id));
  if (![a, b].every((item) => item?.kind === 'weapon' && item.name === weapon.name && item.section === weapon.section &&
      item.online === false && Number.isInteger(item.rounds) && item.rounds >= 0 && item.rounds <= 65535 &&
      item.rounds === item.serverRounds) || a.rounds !== b.rounds || a.state !== 'different-owner' || b.state !== 'same-owner') return;
  return { id, name: weapon.name, section: weapon.section, recipient: destination, recipientName: survivor.name,
    recipientSection: survivor.section, rounds: a.rounds, serverCondition: a.serverCondition };
}

export function parseCommonInventoryFrame(text, { tag, epoch, actorLevel }) {
  if (typeof text !== 'string' || text.length > maxFrame || !text.endsWith('\nEND\n') ||
      !/^[0-9]{29}$/.test(epoch) || ![cordon, garbage].includes(actorLevel)) return;
  const newline = text.indexOf('\n');
  const suffix = ` ${actorLevel} ${epoch}`;
  const header = text.slice(0, newline);
  if (!header.endsWith(suffix)) return;
  const frame = parseInventoryFrame(header.slice(0, -suffix.length) + text.slice(newline), tag);
  if (frame) return { ...frame, epoch, actorLevel };
}

export function compareCommonInventory(original, current) {
  const comparison = compareInventory(original, current);
  const coverage = inventoryCoverage(current);
  const sameMap = original.squad.map === current.squad.map;
  if (!sameMap) comparison.changes.push({ scope: 'squad', id: original.squad.id, field: 'map',
    before: original.squad.map, after: current.squad.map });
  const offline = current.members.length === 3 && current.squad.map !== cordon && current.squad.map !== garbage &&
    [cordon, garbage].includes(current.actorLevel) && current.squad.map !== current.actorLevel &&
    coverage.onlineMembers === 0 && coverage.onlineItems === 0 && coverage.runtimeBolts === 0 &&
    current.members.every(({ items }) => items.length > 0);
  return { ...comparison, offline, coverage,
    match: offline && sameMap && comparison.match &&
      comparison.sourceChanges.length === 0 && comparison.matchingOfflineWeapons.length > 0 };
}

export function sameGeneration(a, b) {
  const sameFile = (x, y) => x?.size > 0 && x.size === y?.size &&
    /^[a-f0-9]{64}$/.test(x.sha256) && x.sha256 === y.sha256;
  return Boolean(a?.stem && a.stem === b?.stem && sameFile(a, b) && sameFile(a.companion, b.companion));
}

function checkpoint(root, level = cordon) {
  const raw = read(join(root, 'appdata', 'zonem_saves', `zonem-${level}.json`), 4096);
  requireEvidence(raw, 'Missing common-root checkpoint manifest');
  const manifest = JSON.parse(raw);
  const proof = ({ size, sha256 } = {}) => Number.isSafeInteger(size) && size > 0 && /^[a-f0-9]{64}$/.test(sha256);
  requireEvidence(proof(manifest) && manifest.companion && proof(manifest.companion), 'Common root requires both native save fingerprints');
  return manifest;
}

function allocate(sourcePath, rootPath) {
  const source = realpathSync(sourcePath);
  requireEvidence(entry(source)?.isDirectory() && !entry(join(source, '.zonem-host.lock')) &&
    !entry(join(source, 'gamedata', 'configs', 'axr_options.ltx.zonem-backup')), 'Use a closed disposable source Game');
  const requested = resolve(rootPath), parent = dirname(requested);
  const root = join(realpathSync(parent), relative(parent, requested));
  const fromSource = relative(source, root);
  requireEvidence(fromSource && (isAbsolute(fromSource) || fromSource === '..' || fromSource.startsWith('..' + sep)),
    'Place the new trial root outside the source Game');
  mkdirSync(root, { mode: 0o700 });
  return { source, root };
}

export async function runSquadCommonRoot({ live, source: sourcePath, root: rootPath, 'casualty-split': casualtySplit = false,
  'owner-checkpoint': ownerSingle = false, 'owner-cohort-checkpoint': ownerCohort = false,
  'reconcile-clone': replay = false, 'transfer-corpse-weapon': transferCorpseWeapon = false }, {
  start = startWorker, timeoutMs = 100_000, signal = new AbortController().signal,
} = {}) {
  if (live !== true || !sourcePath || !rootPath) throw Error(usage);
  const ownerCheckpoint = ownerSingle || ownerCohort;
  requireEvidence([ownerSingle, ownerCohort, replay].every((mode) => typeof mode === 'boolean') && !(ownerSingle && ownerCohort) &&
    !(ownerCheckpoint && (replay || transferCorpseWeapon || casualtySplit)), 'Use exactly one owner-checkpoint mode');
  const reconcileClone = ownerCheckpoint || replay;
  requireEvidence(typeof casualtySplit === 'boolean' && typeof reconcileClone === 'boolean', 'Invalid casualty split mode');
  requireEvidence(typeof transferCorpseWeapon === 'boolean' && (!transferCorpseWeapon || reconcileClone),
    'Weapon transfer requires --reconcile-clone');
  requireEvidence(Number.isSafeInteger(timeoutMs) && timeoutMs > 0, 'Invalid common-root trial timeout');
  const withCasualty = casualtySplit || reconcileClone;
  signal = AbortSignal.any([signal, AbortSignal.timeout(reconcileClone ? 1_200_000 : withCasualty ? 900_000 : 600_000)]);
  signal.throwIfAborted();
  const { source, root } = allocate(sourcePath, rootPath);
  const seed = join(root, 'seed'), cordonRoot = join(root, 'cordon-worker');
  const transition = join(root, 'worker'), garbageRoot = join(root, 'garbage-worker');
  const tag = randomBytes(16).toString('hex');
  const report = { outcome: 'failed', tag, comparisons: {}, pairs: [] };
  const cohort = ownerCohort ? { tag: randomBytes(16).toString('hex'), comparisons: {} } : undefined;
  if (cohort) report.cohort = cohort;
  const hosts = new Set();
  const probe = renderCommonInventoryProbe();

  function provision(directory, descendant = false) {
    provisionWorker(source, directory);
    const scripts = join(directory, 'gamedata', 'scripts');
    mkdirSync(scripts, { recursive: true });
    const reconcile = descendant || (reconcileClone && directory === garbageRoot);
    const measurement = reconcile || (reconcileClone && directory === cordonRoot);
    writeFileSync(join(scripts, 'zonem_squad_inventory_probe.script'), measurement ? renderCommonInventoryProbe(undefined, { reconcile: true }) : probe, { flag: 'wx' });
    if (cohort) writeFileSync(join(scripts, 'zonem_squad_cohort_inventory.script'), renderCohortInventoryProbe(), { flag: 'wx' });
    if (directory === transition || (withCasualty && directory === cordonRoot) || reconcile) copyFileSync(new URL('./squad-common-root.script', import.meta.url),
      join(scripts, 'zonem_squad_common_root.script'), constants.COPYFILE_EXCL);
    if (withCasualty && (descendant || [cordonRoot, garbageRoot].includes(directory)))
      writeFileSync(join(scripts, 'zonem_squad_casualty_live.script'), renderCommonCasualtyProbe(undefined, { reconcile: measurement }), { flag: 'wx' });
  }

  async function boot(directory, level, selected, { cold = false } = {}) {
    signal.throwIfAborted();
    const mail = join(directory, 'appdata', 'zonem');
    mkdirSync(mail, { recursive: true });
    const control = join(mail, 'squad-inventory-control.txt');
    const request = selected ? `restore ${tag} ${selected}\n` : `select-offline-weapon ${tag}\n`;
    if (cold) requireEvidence(read(control) === request, 'The clone lost its original inventory binding');
    else writeFileSync(control, request, { flag: 'wx' });
    if (cohort?.original && directory !== seed) {
      const auxiliary = join(mail, cohortControl), binding = `restore ${cohort.tag} ${cohort.original.squad.id}\n`;
      if (cold) requireEvidence(read(auxiliary) === binding, 'The receiver lost its intact cohort binding');
      else writeFileSync(auxiliary, binding, { flag: 'wx' });
    }
    const host = await start(directory, { level, persist: true });
    const node = { host, highest: new Map(), directory };
    hosts.add(node);
    node.epoch = /^([0-9]{29})\n$/.exec(read(join(host.dir, 'worker-epoch.txt'), 30) ?? '')?.[1];
    requireEvidence(node.epoch && host.dir === mail, 'Missing private worker epoch or mailbox');
    return node;
  }

  async function nextCohort(node, actorLevel, phase, mode = 'restored') {
    node.cohortSequences ??= new Map();
    const frame = await until(() => {
      requireEvidence(running(node.host) && !entry(join(node.host.dir, 'worker-error.txt')), 'A cohort worker exited or reported an error');
      const raw = read(join(node.host.dir, cohortOut), maxFrame);
      if (node.cohortPreviousFrame && raw === node.cohortPreviousFrame) return;
      const observed = parseCommonInventoryFrame(raw, { tag: cohort.tag, epoch: node.epoch, actorLevel });
      if (observed?.status === 'issue') {
        cohort.latestIssue = observed.issue;
        if (node.cohortSequences.has(actorLevel) || ['marshal-required', 'tag-missing'].includes(observed.issue.code))
          throw Error(`Intact cohort evidence was lost at ${phase}: ${JSON.stringify(observed.issue)}`);
      }
      if (observed?.status === mode && observed.sequence > (node.cohortSequences.get(actorLevel) ?? 0)) return observed;
    }, () => `intact cohort ${phase}`);
    node.cohortPreviousFrame = undefined;
    node.cohortSequences.set(actorLevel, frame.sequence);
    const comparison = compareCohortInventory(cohort.original ?? frame, frame);
    cohort.comparisons[phase] = { sequence: frame.sequence, epoch: frame.epoch, actorLevel, comparison };
    if (!comparison.match) cohort.rejected = { phase, frame };
    requireEvidence(comparison.match, `Intact cohort identity or measured inventory diverged at ${phase}`);
    delete cohort.latestIssue;
    return frame;
  }

  function current(node, actorLevel, mode) {
    requireEvidence(running(node.host) && !entry(join(node.host.dir, 'worker-error.txt')), 'A private worker exited or reported an error');
    const frame = parseCommonInventoryFrame(read(join(node.host.dir, inventoryOut), maxFrame), { tag, epoch: node.epoch, actorLevel });
    if (!frame || frame.sequence <= (node.highest.get(actorLevel) ?? 0)) return;
    if (frame.status === 'issue') {
      node.issue = frame.issue;
      if (node.highest.has(actorLevel) || ['marshal-required', 'tag-missing'].includes(frame.issue.code))
        throw Error(`${actorLevel} lost verified squad evidence: ${JSON.stringify(frame.issue)}`);
      return;
    }
    if (frame.status !== mode) throw Error(`Unexpected ${actorLevel} inventory mode ${frame.status}`);
    node.highest.set(actorLevel, frame.sequence);
    return frame;
  }

  async function runCasualtySplit(ownerNode, cloneNode) {
    const { original } = report;
    const { id, map, leaderId } = original.squad;
    const leader = original.members.find((member) => member.id === leaderId);
    const stockItems = original.members.flatMap((member) => member.items).sort((a, b) => a.id - b.id);
    requireEvidence(leader && /^[\w.\-]+$/.test(leader.name) && /^\w+$/.test(leader.section) && /^\w+$/.test(map),
      'Original squad cannot bind the casualty control');
    const watch = `${tag} ${id} ${original.members.map((member) => member.id).join(' ')}\n`;
    for (const node of [ownerNode, cloneNode]) writeFileSync(join(node.host.dir, 'squad-casualty-watch.txt'), watch, { flag: 'wx' });
    if (reconcileClone) {
      requireEvidence(stockItems.length > 0 && stockItems.length <= 512, 'Invalid tracked item count');
      const tracked = stockItems.map(({ id }) => `${id}\n`).join('');
      for (const node of [ownerNode, cloneNode]) writeFileSync(join(node.host.dir, 'squad-reconcile-items.txt'), tracked, { flag: 'wx' });
    }
    const path = join(root, 'casualty-authority.sqlite');
    const memberTags = new Map(original.members.map((member) => [member.id, createHash('sha256')
      .update(JSON.stringify([tag, id, member.id, member.name, member.section])).digest('hex').slice(0, 32)]));
    const deadTag = memberTags.get(leaderId);
    const roster = { id: tag, commander: deadTag, members: [...memberTags.values()] };
    const result = report.casualty = { outcome: 'failed', map, nativeVictim: leaderId, memberTags: Object.fromEntries(memberTags) };

    const intact = (frame, online) => frame.count === 3 && frame.commander === leaderId && frame.members.every((member) =>
      member.alive && member.online === online && member.live === online && member.group === id && member.commander === leaderId);
    const split = (frame, online = true) => frame.count === 2 && frame.commander !== leaderId && frame.members.some((member) =>
      member.id === frame.commander && member.alive) && frame.members.every((member) => member.id === leaderId ?
      !member.alive && member.online === member.live && (online || !member.online) && member.group === 65535 :
      member.alive && member.online === online && member.live === online && member.group === id && member.commander === frame.commander);

    function sample(node, actorLevel) {
      requireEvidence(running(node.host) && !entry(join(node.host.dir, 'worker-error.txt')),
        'A private worker stopped during the casualty split');
      return parseCommonCasualtyFrame(read(join(node.host.dir, casualtyOut), 4096), { original, epoch: node.epoch, actorLevel });
    }

    function fresh(node, actorLevel, check, label, after = 0, destination = result) {
      return until(() => {
        const frame = sample(node, actorLevel);
        if (frame) destination.latest = frame;
        return frame?.sequence > after && check(frame) && frame;
      }, () => label);
    }

    function observeTracked(node, actorLevel, predicate, phase, diagnostics, after = 0, accept = () => true) {
      return until(() => {
        const frame = sample(node, actorLevel);
        const rawItems = read(join(node.host.dir, reconcileItemsOut), maxFrame);
        if (frame) diagnostics.latest = frame;
        else diagnostics.latestRaw = read(join(node.host.dir, casualtyOut), 4096);
        if (!frame || frame.sequence <= after || !predicate(frame)) return;
        const items = readReconcileItems(rawItems, frame, stockItems, tag, id);
        if (!items) return;
        if (actorLevel === map) {
          // During activation or a native reparent the two views can arrive
          // in different frames. A missing live sample never becomes a CSE value.
          const incomplete = items.filter((item, index) => stockItems[index].kind === 'weapon' &&
            item.state !== 'absent' && !measuredWeaponCondition(item));
          if (incomplete.length) {
            diagnostics.incompleteWeaponConditions = incomplete;
            return;
          }
          delete diagnostics.incompleteWeaponConditions;
        }
        if (accept(items)) return { frame, items, conditionViewDifferences: items.filter(weaponConditionViewsDiffer).map(conditionReading) };
      }, () => `bound ${phase} and tracked ALife items`);
    }

    function control(node) {
      const request = `${node.epoch} ${tag} ${id} ${leaderId} ${map} ${leader.name} ${leader.section}\n`;
      const file = (name) => join(node.host.dir, `squad-common-casualty-${name}.txt`);
      return { request, file, command(name) { writeFileSync(file(name), request, { flag: 'wx' }); },
        receipt(name) { return read(file(`${name}-sent`), 384) === request; } };
    }

    async function returnHome(node, level, route, { preserveCheckpoint = false } = {}) {
      route.command('return');
      await until(() => {
        requireEvidence(running(node.host), 'The casualty worker exited before returning to its assigned map');
        return route.receipt('return') && read(route.file('returned'), 384) === route.request;
      }, () => `casualty branch actor to return to ${level}`);
      if (cohort) {
        node.cohortPreviousFrame = read(join(node.host.dir, cohortOut), maxFrame);
        node.cohortSequences?.delete(level);
      }
      if (!preserveCheckpoint) node.casualtyRequest = undefined;
      return { actorLevel: level, epoch: node.epoch };
    }

    async function reconcile(untouched, owner, clone) {
      const reconciliation = report.reconciliation = { outcome: 'failed', owner, clone, commands: {}, inventory: {},
        ownerCommands: {}, postDeath: {}, handoff: { status: 'withheld' } };
      const observeItems = (node, actorLevel, predicate, phase, after, accept) =>
        observeTracked(node, actorLevel, predicate, phase, reconciliation, after, accept);

      const verifyAuthority = () => {
        requireEvidence(authority.worker(garbage, cloneNode.directory).world === clone.world &&
          authority.worker(cordon, ownerNode.directory).world === owner.world && authority.revision(tag, clone) === undefined,
        'The clone no longer has its original nonowner identity');
        const state = authority.observeRoster(tag, owner, []);
        requireEvidence(state?.revision === 2 && state.owner.world === owner.world && state.transfer === null &&
          state.squad.commander === deadTag && JSON.stringify(state.squad.members) === JSON.stringify([...memberTags.values()].sort()) &&
          state.dead.size === 1 && state.dead.has(deadTag), 'The durable authority no longer matches the original casualty');
        return state;
      };
      const checkMail = (node, stage, output = reconciliation.commands) => {
        const found = ['commands.txt', 'commands.txt.tmp', 'results.txt'].filter((name) => entry(join(node.host.dir, name)));
        output[stage] = { ordinaryMailboxes: found };
        requireEvidence(found.length === 0, 'Unexpected gameplay command or result in a reconciliation worker');
      };
      const readSurvivorInventory = async (node, level, phase, accept = () => true) => {
        const frame = await until(() => {
          requireEvidence(running(node.host), 'A worker exited before its post-death survivor inventory was observed');
          const observed = parseCommonInventoryFrame(read(join(node.host.dir, inventoryOut), maxFrame),
            { tag, epoch: node.epoch, actorLevel: level });
          return observed?.status === 'restored' && observed.members.length === 2 && accept(observed) && observed;
        }, () => `${phase} survivor inventory`);
        const survivors = untouched.members.filter((member) => member.id !== leaderId);
        const expected = { ...untouched, squad: { ...untouched.squad, leaderId: result.casualty.commander }, members: survivors };
        const comparison = compareInventory(expected, frame);
        reconciliation.inventory[phase] = { frame, comparison };
        requireEvidence(frame.squad.id === id && frame.squad.name === original.squad.name && frame.squad.section === original.squad.section &&
          frame.squad.map === map && frame.members.length === survivors.length &&
          frame.members.every((member, index) => member.id === survivors[index].id && member.name === survivors[index].name &&
            member.section === survivors[index].section && !member.online), 'Post-death inventory evidence lost the original survivors');
        return frame;
      };
      const privateFiles = ['travel', 'travel-sent', 'kill', 'kill-sent', 'return', 'return-sent', 'returned'];
      const checkRoute = (route, output) => {
        const changed = privateFiles.filter((name) => read(route.file(name), 384) !== route.request);
        output.changedPrivateReceipts = changed;
        requireEvidence(changed.length === 0, 'A branch death command or receipt changed');
      };
      const postDeath = async (node, level, phase, after = 0, accept, acceptItems) => {
        const inventory = await readSurvivorInventory(node, level, phase, accept);
        const evidence = await observeItems(node, level, (frame) => split(frame, false), `${phase} post-death`, after, acceptItems);
        return { ...evidence, inventory };
      };
      const compareBranches = (phase, ownerEvidence, cloneEvidence) => {
        const comparison = comparePostDeathItems(untouched, ownerEvidence, cloneEvidence);
        reconciliation.postDeath[phase] = comparison;
        requireEvidence(comparison.match, `Unsafe post-death owner/clone inventory evidence at ${phase}`);
      };

      const route = control(cloneNode);
      const ownerRoute = control(ownerNode);
      checkMail(cloneNode, 'before');
      checkMail(ownerNode, 'afterDeath', reconciliation.ownerCommands);
      checkRoute(ownerRoute, reconciliation.ownerCommands);
      verifyAuthority();
      requireEvidence(route.request.length <= 384, 'Clone control exceeds the private protocol bounds');
      reconciliation.ownerAfterDeath = await postDeath(ownerNode, cordon, 'ownerAfterDeath');
      reconciliation.postDeath.ownerBaseline = comparePostDeathItems(untouched, reconciliation.ownerAfterDeath);
      requireEvidence(reconciliation.postDeath.ownerBaseline.match, 'Unsafe post-death owner inventory evidence before clone replay');
      if (ownerCheckpoint) {
        // This is a new whole-world descendant. Never copy over the independent branch.
        const lineage = join(root, 'owner-descendant');
        const bridge = join(lineage, 'worker'), receiver = join(lineage, 'garbage-worker');
        const saved = reconciliation.lineage = { phases: [] };
        if (cohort) saved.cohort = {};
        const digest = ({ frame, items, inventory }) => createHash('sha256').update(JSON.stringify([
          frame.commander, frame.members, items, inventory.squad, inventory.members,
        ])).digest('hex');
        const generation = (manifest) => ({ stem: manifest.stem, native: manifest.sha256, marshal: manifest.companion.sha256 });
        const measure = async (node, level, phase, after) => {
          if (!cohort) return postDeath(node, level, phase, after);
          const [primary, auxiliary] = await Promise.all([
            postDeath(node, level, phase, after).then((frame) => ({ frame, received: performance.now() })),
            nextCohort(node, level, phase).then((frame) => ({ frame, received: performance.now() })),
          ]);
          const skewMs = Math.abs(primary.received - auxiliary.received);
          requireEvidence(primary.frame.frame.epoch === node.epoch && auxiliary.frame.epoch === node.epoch &&
            primary.frame.frame.actorLevel === level && auxiliary.frame.actorLevel === level && skewMs <= 3000,
          `Cohort samples did not overlap in one worker epoch at ${phase}`);
          saved.cohort[phase] = { auxiliary: auxiliary.frame, primarySequence: primary.frame.frame.sequence, skewMs };
          return primary.frame;
        };
        const cohortEvidence = (observed, phase) => [
          { squad: roster, dead: observed.frame.members.filter((member) => !member.alive).map((member) => memberTags.get(member.id)), evidence: digest(observed) },
          { squad: cohort.roster, dead: [], evidence: inventoryDigest(saved.cohort[phase].auxiliary) },
        ];
        const bindObserver = (node) => {
          node.observerRequest = `${node.epoch} ${tag} ${id}\n`;
          writeFileSync(join(node.host.dir, 'squad-common-owner-observer.txt'), node.observerRequest, { flag: 'wx' });
        };
        const sealWorker = (proof) => writeFileSync(join(proof.root, '.zonem-host.lock'), squadCheckpointSeal(proof),
          { flag: 'wx', flush: true });
        const originalControl = checkpoint(cloneNode.directory, garbage);
        verifyAuthority();
        await stop(cloneNode);
        const snapshot = await ownerNode.host.snapshot();
        const manifest = saved.sealed = checkpoint(ownerNode.directory);
        requireEvidence(manifest.stem === snapshot.stem && manifest.stem !== report.commonCheckpoint.manifest.stem &&
          read(join(ownerNode.host.dir, 'worker-snapshot-saved.txt'), 96) === `${manifest.stem} marshal\n`,
          'The casualty owner did not seal a fresh native and Marshal generation');
        let batchSource;
        if (cohort) {
          const sealedOwner = saved.sealedOwner = await measure(ownerNode, cordon, 'sealedOwner', reconciliation.ownerAfterDeath.frame.sequence);
          compareBranches('sealedOwner', reconciliation.ownerAfterDeath, sealedOwner);
          const state = verifyAuthority();
          requireEvidence(authority.revision(cohort.roster.id, owner) === 1 &&
            authority.observeRoster(cohort.roster.id, owner, [])?.dead.size === 0,
          'The intact cohort squad no longer belongs to the sealed source');
          batchSource = { worker: owner, root: ownerNode.directory, state: 'retired', epoch: ownerNode.epoch, generation: generation(manifest),
            squads: cohortEvidence(sealedOwner, 'sealedOwner').map((observation, index) => ({ ...observation, revision: index === 0 ? state.revision : 1 })) };
        }
        checkRoute(ownerRoute, reconciliation.ownerCommands);
        checkMail(ownerNode, 'sealed', reconciliation.ownerCommands);
        requireEvidence(!entry(route.file('kill')) && !entry(route.file('travel')), 'Unexpected replay on the control');
        mkdirSync(lineage);
        writeFileSync(join(lineage, '.squad-handoff'), tag + '\n', { flag: 'wx', flush: true });
        for (const directory of [bridge, receiver]) provision(directory, true);
        const reserved = cohort && authority.reserveCheckpointDestination({ source: batchSource, root: receiver, level: garbage });
        if (cohort) requireEvidence(reserved && reserved.world !== clone.world, 'Could not reserve the fresh cohort receiver');
        const observeDescendant = directory => {
          const dir = join(directory, 'appdata', 'zonem');
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, 'squad-casualty-watch.txt'), watch, { flag: 'wx' });
          writeFileSync(join(dir, 'squad-reconcile-items.txt'), stockItems.map(item => item.id + '\n').join(''), { flag: 'wx' });
        };
        await recoverWorkerSave(ownerNode.directory, bridge, { level: cordon });
        ownerNode.casualtyRequest = ownerRoute.request;
        await stop(ownerNode);
        if (cohort) sealWorker(batchSource);
        observeDescendant(bridge);
        const copied = checkpoint(bridge);
        requireEvidence(sameGeneration(manifest, copied), 'Restored worker does not have the owner generation');
        const inspect = async (node, level, phase, after = 0, adopted = false) => {
          const observed = await measure(node, level, phase, after);
          saved[phase] = observed;
          checkMail(node, phase);
          requireEvidence(!['kill', 'kill-sent', 'travel', 'return'].some(name => entry(control(node).file(name))) &&
            !['transfer', 'magazine'].some(action => entry(join(node.host.dir, 'squad-common-' + action + '-request.txt'))),
          'A descendant received an unexpected replay command');
          compareBranches(phase, cohort ? saved.sealedOwner : reconciliation.ownerAfterDeath, observed);
          if (cohort) requireEvidence(cohortEvidence(observed, phase).every(({ evidence }, index) => evidence === batchSource.squads[index].evidence),
            `Native cohort digest diverged at ${phase}`);
          if (!adopted) verifyAuthority();
          saved.phases.push(phase);
          return observed;
        };
        const resumed = await boot(bridge, cordon, id);
        requireEvidence(resumed.epoch !== ownerNode.epoch, 'Owner restart reused a worker epoch');
        await inspect(resumed, cordon, 'restoredOwner');
        const request = `${resumed.epoch} ${tag} ${id}\n`;
        const send = name => writeFileSync(join(resumed.host.dir, 'squad-common-' + name + '.txt'), request, { flag: 'wx' });
        send('owner');
        send('travel');
        resumed.request = request;
        const arrival = await inspect(resumed, garbage, 'arrival');
        requireEvidence(read(join(resumed.host.dir, 'squad-common-travel-sent.txt'), 80) === request, 'Missing owner travel receipt');
        send('export');
        await until(() => read(join(resumed.host.dir, 'squad-world-handoff-ready.txt'), 33) === tag + '\n',
          () => 'owner Garbage export');
        await inspect(resumed, garbage, 'exported', arrival.frame.sequence);
        await stop(resumed);
        saved.staged = await stageSquadHandoff(lineage, tag);
        observeDescendant(receiver);
        const cold = await boot(receiver, garbage, id);
        requireEvidence(![ownerNode, cloneNode, resumed].some(node => node.epoch === cold.epoch), 'Receiver reused a worker epoch');
        if (cohort) bindObserver(cold);
        const first = await inspect(cold, garbage, 'cold');
        const last = await inspect(cold, garbage, 'advancing', first.frame.sequence);
        if (!cohort) bindObserver(cold);
        await stop(cold);
        requireEvidence(sameGeneration(manifest, checkpoint(ownerNode.directory)) &&
          sameGeneration(saved.staged, checkpoint(receiver, garbage)), 'Checkpoint changed during owner verification');
        const state = verifyAuthority();
        const target = reserved || authority.worker(garbage, receiver);
        requireEvidence(target.world !== clone.world, 'Receiver must be independent of the stale control');
        if (cohort) {
          const batchTarget = { worker: target, root: receiver, state: 'verified-cold', epoch: cold.epoch,
            generation: generation(saved.staged), origin: generation(copied),
            first: { epoch: cold.epoch, sequence: first.frame.sequence, squads: cohortEvidence(first, 'cold') },
            last: { epoch: cold.epoch, sequence: last.frame.sequence, squads: cohortEvidence(last, 'advancing') } };
          sealWorker(batchTarget);
          saved.batch = { source: batchSource, destination: batchTarget };
          requireEvidence(await authority.adoptWorldCheckpoint(saved.batch), 'The complete sealed cohort was not adopted');
          reconciliation.handoff = { status: 'adopted-fresh-cohort', source: owner, destination: target };
          authority.close();
          authority = undefined;
          authority = openSquadAuthority(path);
          const verifyOwners = () => batchSource.squads.map(({ squad, dead, revision }) => {
            const current = authority.observeRoster(squad.id, target, []);
            const denied = (worker) => authority.revision(squad.id, worker) === undefined && authority.observeRoster(squad.id, worker, []) === undefined;
            const staleOwnerDenied = denied(owner), independentCloneDenied = denied(clone);
            requireEvidence(staleOwnerDenied && independentCloneDenied && current?.revision === revision + 1 && current.owner.world === target.world &&
              current.transfer === null && current.dead.size === dead.length && dead.every((member) => current.dead.has(member)),
            `Cohort squad ${squad.id} did not retain sole authority and deaths`);
            return { id: squad.id, revision: current.revision, dead: [...current.dead], staleOwnerDenied, independentCloneDenied };
          });
          reconciliation.authority = { owner: target, squads: verifyOwners(), cloneAuthorized: false };
          const observerFiles = ['squad-common-owner-observer.txt', 'squad-common-reconcile-close.txt'];
          for (const name of observerFiles) {
            const file = join(cold.host.dir, name);
            requireEvidence(read(file, 96) === cold.observerRequest, 'The prior cold observer receipt changed');
            unlinkSync(file);
          }
          const targetSeal = join(receiver, '.zonem-host.lock');
          requireEvidence(read(targetSeal, 512) === squadCheckpointSeal(batchTarget), 'The receiver seal changed after adoption');
          unlinkSync(targetSeal);
          const restarted = await boot(receiver, garbage, id, { cold: true });
          bindObserver(restarted);
          requireEvidence(![ownerNode, cloneNode, resumed, cold].some((node) => node.epoch === restarted.epoch), 'Cohort restart reused a worker epoch');
          requireEvidence(authority.worker(garbage, receiver).world === target.world, 'Cohort restart lost its reserved world identity');
          const retry = await inspect(restarted, garbage, 'adoptedCold', 0, true);
          await inspect(restarted, garbage, 'adoptedAdvancing', retry.frame.sequence, true);
          reconciliation.authority.squads = verifyOwners();
          await stop(restarted);
          requireEvidence(sameGeneration(saved.staged, checkpoint(receiver, garbage)) &&
            read(join(ownerNode.directory, '.zonem-host.lock'), 512) === squadCheckpointSeal(batchSource), 'Restart changed the cohort generation or source retirement');
          saved.restartedEpoch = restarted.epoch;
          saved.control = { original: originalControl.stem, retainedWorld: clone.world };
          reconciliation.outcome = 'passed';
          delete reconciliation.latest;
          delete reconciliation.latestRaw;
          return;
        }
        const source = { worker: owner, state: 'retired', native: manifest.sha256, marshal: manifest.companion.sha256,
          squad: roster, dead: [...state.dead], evidence: digest(reconciliation.ownerAfterDeath) };
        const destination = { worker: target, state: 'verified-cold', native: saved.staged.sha256, marshal: saved.staged.companion.sha256,
          squad: roster, dead: last.frame.members.filter(m => !m.alive).map(m => memberTags.get(m.id)), evidence: digest(last),
          originNative: copied.sha256, originMarshal: copied.companion.sha256, first: first.frame.sequence, last: last.frame.sequence };
        requireEvidence(digest(first) === destination.evidence && authority.adoptCheckpoint(tag, { source, destination,
          expectedRevision: state.revision }), 'New checkpoint did not match the retiring owner');
        authority.close();
        authority = openSquadAuthority(path);
        const current = authority.observeRoster(tag, target, []);
        requireEvidence(!authority.observeRoster(tag, owner, []) && !authority.observeRoster(tag, clone, []) &&
          current?.revision === 3 && current.dead.size === 1 && current.dead.has(deadTag) &&
          authority.worker(garbage, receiver).world === target.world, 'Descendant did not retain sole authority after reopening');
        saved.control = { original: originalControl.stem, retainedWorld: clone.world };
        reconciliation.authority = { revision: current.revision, owner: current.owner, dead: [...current.dead], cloneAuthorized: false };
        reconciliation.handoff = { status: 'adopted-fresh-descendant', ownerAndCloneMatch: false, source, destination };
        reconciliation.outcome = 'passed';
        delete reconciliation.latest;
        delete reconciliation.latestRaw;
        return;
      }
      reconciliation.before = await observeItems(cloneNode, garbage, (frame) => intact(frame, false), 'before replay');
      requireEvidence(reconciliation.before.items.every((item, index) => item.state === 'same-owner' && !item.online &&
        item.rounds === stockItems[index].rounds && item.serverRounds === stockItems[index].serverRounds &&
        (item.kind !== 'weapon' || sameCondition(item.serverCondition, stockItems[index].serverCondition))),
        'Tracked clone item ownership, rounds or condition diverged before replay');
      const proof = `${cloneNode.epoch} ${tag} ${id} ${leaderId} ${owner.world} ${clone.world} 2 ${deadTag}\n` +
        original.members.map((member) => `${member.id} ${member.name} ${member.section}\n`).join('');
      requireEvidence(proof.length <= 1024 && original.members.every(({ name, section }) => /^[\w.\-]+$/.test(name) && /^\w+$/.test(section)),
        'Original roster cannot be represented in the clone authorization');
      const proofPath = join(cloneNode.host.dir, 'squad-common-reconcile-authority.txt');
      writeFileSync(proofPath, proof, { flag: 'wx', flush: true });

      route.command('travel');
      cloneNode.casualtyRequest = route.request;
      reconciliation.online = await observeItems(cloneNode, map, (frame) => route.receipt('travel') && intact(frame, true), 'online before replay');
      verifyAuthority();
      checkMail(cloneNode, 'beforeKill');
      requireEvidence(read(proofPath, 1024) === proof && reconciliation.online.items.every((item) => item.state === 'same-owner'),
        'Clone inventory or authorization diverged before the one-shot kill');
      route.command('kill');
      reconciliation.applied = await observeItems(cloneNode, map, (frame) => route.receipt('kill') && split(frame),
        'after stock self-attributed death', reconciliation.online.frame.sequence);
      reconciliation.returned = await returnHome(cloneNode, garbage, route, { preserveCheckpoint: true });
      reconciliation.after = await postDeath(cloneNode, garbage, 'after');
      reconciliation.ownerAtComparison = await postDeath(ownerNode, cordon, 'ownerAtComparison', reconciliation.ownerAfterDeath.frame.sequence);
      reconciliation.postDeath.ownerDuringReplay = comparePostDeathItems(untouched, reconciliation.ownerAfterDeath, reconciliation.ownerAtComparison);
      requireEvidence(reconciliation.postDeath.ownerDuringReplay.match, 'Owner inventory changed during clone replay');
      const change = corpseMagazineChange(untouched, reconciliation.ownerAtComparison, reconciliation.after);
      const transfer = transferCorpseWeapon && corpseWeaponTransfer(untouched, reconciliation.ownerAtComparison, reconciliation.after);
      let verifyTransfer = () => {};
      if (transfer) {
        const fields = [transfer.name, transfer.section, transfer.recipientName, transfer.recipientSection];
        requireEvidence(fields.every((field) => /^[\w.\-]+$/.test(field)), 'Weapon transfer identities exceed the command contract');
        const request = `${proof.split('\n')[0]}\n${transfer.id} ${transfer.name} ${transfer.section} ${transfer.recipient} ` +
          `${transfer.recipientName} ${transfer.recipientSection} ${transfer.rounds}\n`;
        const file = (name) => join(cloneNode.host.dir, `squad-common-transfer-${name}.txt`);
        const exact = (name) => read(file(name), 512) === request;
        const send = (name) => writeFileSync(file(name), request, { flag: 'wx', flush: true });
        requireEvidence(request.length <= 512 && !entry(file('sent')), 'Invalid or reused weapon transfer request');
        reconciliation.transfer = { change: transfer, before: comparePostDeathItems(untouched, reconciliation.ownerAtComparison, reconciliation.after) };
        verifyAuthority();
        checkRoute(route, reconciliation.commands);
        checkMail(cloneNode, 'beforeTransferTravel');
        requireEvidence(read(proofPath, 1024) === proof, 'Clone authorization changed before transfer travel');
        send('request');
        reconciliation.transfer.online = await observeItems(cloneNode, map, (frame) => exact('travel-sent') && split(frame),
          'online corpse and survivor for native weapon transfer');
        const sameWeapon = (item) => item.id === transfer.id && item.name === transfer.name && item.section === transfer.section &&
          item.kind === 'weapon' && item.rounds === transfer.rounds && item.serverRounds === transfer.rounds &&
          sameCondition(item.serverCondition, transfer.serverCondition) && (!item.online || sameCondition(item.liveCondition, transfer.serverCondition));
        requireEvidence(reconciliation.transfer.online.items.some((item) => sameWeapon(item) && item.parentId === leaderId && item.online),
          'The original weapon moved or changed before the transfer command');
        reconciliation.transfer.ownerBeforeApply = await postDeath(ownerNode, cordon, 'ownerBeforeTransfer', reconciliation.ownerAtComparison.frame.sequence);
        requireEvidence(comparePostDeathItems(untouched, reconciliation.ownerAtComparison, reconciliation.transfer.ownerBeforeApply).match &&
          read(proofPath, 1024) === proof && exact('request'), 'Owner or authorization changed before the transfer command');
        verifyAuthority();
        checkMail(cloneNode, 'beforeTransfer');
        send('apply');
        await until(() => exact('applied'), () => 'native weapon transfer confirmation');
        const receivedWeapon = (items) => items.some((item) => sameWeapon(item) && item.parentId === transfer.recipient);
        reconciliation.transfer.applied = await observeItems(cloneNode, map, (frame) => split(frame),
          'native weapon holder after transfer', reconciliation.transfer.online.frame.sequence,
          (items) => receivedWeapon(items) && items.some((item) => sameWeapon(item) && item.online));
        send('return');
        await until(() => exact('returned'), () => 'transfer observer to return to Garbage');
        reconciliation.corrected = await postDeath(cloneNode, garbage, 'correctedTransfer', 0, (frame) =>
          frame.members.some((member) => member.id === transfer.recipient && member.items.some(sameWeapon)), receivedWeapon);
        reconciliation.ownerAfterCorrection = await postDeath(ownerNode, cordon, 'ownerAfterTransfer', reconciliation.transfer.ownerBeforeApply.frame.sequence);
        requireEvidence(comparePostDeathItems(untouched, reconciliation.transfer.ownerBeforeApply, reconciliation.ownerAfterCorrection).match,
          'Owner inventory changed during weapon transfer');
        verifyTransfer = () => {
          const receipts = ['request', 'travel-sent', 'apply', 'sent', 'applied', 'return', 'return-sent', 'returned'];
          reconciliation.transfer.receipts = Object.fromEntries(receipts.map((name) => [name, exact(name)]));
          requireEvidence(Object.values(reconciliation.transfer.receipts).every(Boolean), 'Weapon transfer command evidence changed');
        };
        verifyTransfer();
        compareBranches('after', reconciliation.ownerAfterCorrection, reconciliation.corrected);
      } else if (change) {
        verifyAuthority();
        checkRoute(route, reconciliation.commands);
        checkMail(cloneNode, 'beforeMagazine');
        requireEvidence(read(proofPath, 1024) === proof, 'Clone authorization changed before magazine update');
        const header = proof.split('\n')[0];
        const request = `${header}\n${change.id} ${change.name} ${change.section} ${change.before} ${change.target}\n`;
        const controlFile = name => join(cloneNode.host.dir, `squad-common-magazine-${name}.txt`);
        requireEvidence(request.length <= 512 && !read(controlFile('sent'), 512), 'Invalid or reused magazine request');
        reconciliation.magazine = { change, before: comparePostDeathItems(untouched, reconciliation.ownerAtComparison, reconciliation.after) };
        writeFileSync(controlFile('request'), request, { flag: 'wx', flush: true });
        await until(() => read(controlFile('applied'), 512) === request, () => 'native corpse magazine confirmation');
        const confirmed = await observeItems(cloneNode, garbage, frame => split(frame, false),
          'corrected magazine', reconciliation.after.frame.sequence);
        reconciliation.corrected = await postDeath(cloneNode, garbage, 'corrected', confirmed.frame.sequence);
        reconciliation.ownerAfterCorrection = await postDeath(ownerNode, cordon, 'ownerAfterCorrection',
          reconciliation.ownerAtComparison.frame.sequence);
        requireEvidence(read(controlFile('sent'), 512) === request && read(controlFile('request'), 512) === request &&
          comparePostDeathItems(untouched, reconciliation.ownerAtComparison, reconciliation.ownerAfterCorrection).match,
        'Owner or receipt changed during magazine replay');
        compareBranches('after', reconciliation.ownerAfterCorrection, reconciliation.corrected);
      } else compareBranches('after', reconciliation.ownerAtComparison, reconciliation.after);
      checkMail(cloneNode, 'beforeStop');
      const checkReceipts = () => {
        checkRoute(route, reconciliation.commands);
        checkRoute(ownerRoute, reconciliation.ownerCommands);
        requireEvidence(read(proofPath, 1024) === proof, 'Clone replay authorization changed');
        verifyTransfer();
      };
      checkReceipts();
      verifyAuthority();
      cloneNode.casualtyRequest = undefined;
      await stop(cloneNode);
      const saved = checkpoint(cloneNode.directory, garbage);
      requireEvidence(saved.stem !== report.garbageCheckpoint.stem &&
        read(join(cloneNode.host.dir, 'worker-saved.txt'), 96) === `${saved.stem} marshal\n`, 'Clone did not commit a fresh Marshal checkpoint');
      reconciliation.checkpoint = saved;
      const cold = await boot(cloneNode.directory, garbage, id, { cold: true });
      requireEvidence(cold.epoch !== cloneNode.epoch, 'Cold clone reload reused its previous command epoch');
      cold.observerRequest = `${cold.epoch} ${tag} ${id}\n`;
      reconciliation.cold = await postDeath(cold, garbage, 'cold');
      reconciliation.ownerAtCold = await postDeath(ownerNode, cordon, 'ownerAtCold', reconciliation.ownerAtComparison.frame.sequence);
      reconciliation.postDeath.ownerDuringReload = comparePostDeathItems(untouched, reconciliation.ownerAtComparison, reconciliation.ownerAtCold);
      requireEvidence(reconciliation.postDeath.ownerDuringReload.match, 'Owner inventory changed during clone reload');
      compareBranches('cold', reconciliation.ownerAtCold, reconciliation.cold);
      checkReceipts();
      checkMail(cold, 'afterCold');
      checkMail(ownerNode, 'afterCold', reconciliation.ownerCommands);
      const state = verifyAuthority();
      reconciliation.authority = { revision: state.revision, owner: state.owner, dead: [...state.dead], cloneAuthorized: false };
      await stop(cold);
      requireEvidence(checkpoint(cold.directory, garbage).stem === saved.stem, 'Cold observer replaced the comparison checkpoint');
      reconciliation.handoff = { status: 'fixture-only', ownerAndCloneMatch: true };
      delete reconciliation.latest;
      delete reconciliation.latestRaw;
      reconciliation.outcome = Object.values(reconciliation.inventory).some(({ comparison }) => !comparison.match || comparison.sourceChanges.length) ||
        Object.values(reconciliation.postDeath.cold.effects).some((effects) => effects.length) ?
        'reconciled-with-inventory-drift' : 'passed';
    }

    let authority = openSquadAuthority(path);
    try {
      const owner = authority.worker(cordon, ownerNode.directory), clone = authority.worker(garbage, cloneNode.directory);
      requireEvidence(owner.world !== clone.world, 'Both branches resolved to one durable squad world');
      result.worlds = { owner, clone };
      result.beforeOwner = await fresh(ownerNode, cordon, (frame) => intact(frame, false), 'offline Cordon casualty baseline');
      result.beforeClone = await fresh(cloneNode, garbage, (frame) => intact(frame, false), 'offline Garbage casualty control');
      authority.register(roster, owner);
      if (cohort) authority.register(cohort.roster, owner);
      requireEvidence(authority.revision(tag, owner) === 1 && authority.revision(tag, clone) === undefined,
        'Expected one authority owner for the intact squad');

      const ownerRoute = control(ownerNode);
      ownerRoute.command('travel');
      ownerNode.casualtyRequest = ownerRoute.request;
      result.onlineOwner = await fresh(ownerNode, map, (frame) => ownerRoute.receipt('travel') && intact(frame, true), 'tagged squad to come online on its stock map');
      ownerRoute.command('kill');
      result.casualty = await fresh(ownerNode, map, (frame) => ownerRoute.receipt('kill') && split(frame),
        'stock leader death, detached body and two surviving members', result.onlineOwner.sequence);
      const dead = result.casualty.members.filter((member) => !member.alive).map((member) => memberTags.get(member.id));
      const recorded = authority.observeRoster(tag, owner, dead);
      requireEvidence(recorded?.revision === 2 && recorded.dead.size === 1 && recorded.dead.has(deadTag), 'Death did not advance authority once');
      if (reconcileClone) result.ownerOnlineItems = await observeTracked(ownerNode, map, (frame) => split(frame),
        'owner after stock death', result, result.onlineOwner.sequence);

      const oldClone = sample(cloneNode, garbage);
      result.afterClone = await fresh(cloneNode, garbage, (frame) => intact(frame, false),
        'post-death living Garbage clone', oldClone?.sequence ?? result.beforeClone.sequence);
      const baseline = current(cloneNode, garbage, 'restored');
      if (baseline) match('casualty control baseline', baseline);
      const untouched = await next(cloneNode, garbage, 'restored');
      match('casualty control after death', untouched);
      requireEvidence(running(ownerNode.host) && running(cloneNode.host), 'Both branches must remain live through the casualty comparison');

      authority.close();
      authority = undefined;
      authority = openSquadAuthority(path);
      requireEvidence(authority.worker(cordon, ownerNode.directory).world === owner.world &&
        authority.worker(garbage, cloneNode.directory).world === clone.world, 'Squad world identity changed after reopen');
      const cloneDeaths = result.afterClone.members.filter((member) => !member.alive).map((member) => memberTags.get(member.id));
      requireEvidence(authority.observeRoster(tag, clone, cloneDeaths) === undefined && authority.revision(tag, clone) === undefined,
        'Living clone acquired authority to overwrite the casualty');
      const confirmed = authority.observeRoster(tag, owner, cloneDeaths);
      requireEvidence(confirmed?.revision === 2 && confirmed.dead.size === 1 && confirmed.dead.has(deadTag) &&
        confirmed.owner.world === owner.world && confirmed.transfer === null, 'The persisted death was lost after a stale full-roster observation');
      result.authority = { revision: confirmed.revision, dead: [...confirmed.dead], cloneRejected: true, durable: true };

      result.returned = await returnHome(ownerNode, cordon, ownerRoute);
      delete result.latest;
      result.outcome = 'passed';
      if (reconcileClone) {
        try { await reconcile(untouched, owner, clone); }
        catch (error) {
          const route = control(cloneNode);
          report.reconciliation.commands.onFailure = Object.fromEntries(['travel', 'travel-sent', 'kill', 'kill-sent', 'return', 'return-sent', 'returned']
            .map((name) => {
              const text = read(route.file(name), 384);
              return [name, text === route.request ? 'bound' : text === undefined ? 'unavailable' : 'mismatch'];
            }));
          throw error;
        }
      }
    } finally { authority?.close(); }
  }

  async function until(check, label, deadlineMs = timeoutMs, cancellation = signal) {
    const end = performance.now() + deadlineMs;
    do {
      cancellation.throwIfAborted();
      const result = check();
      if (result) return result;
      await delay(175, undefined, { signal: cancellation });
    } while (performance.now() < end);
    throw Error('Timed out waiting for ' + label());
  }

  const next = (node, actorLevel, mode) => until(() => current(node, actorLevel, mode),
    () => `${actorLevel} ${mode} inventory evidence (${JSON.stringify(node.issue ?? null)})`);

  function match(name, currentFrame, original = report.original) {
    report.comparisons[name] = compareCommonInventory(original, currentFrame);
    if (!report.comparisons[name].match) {
      report.rejectedObservation = { name, frame: currentFrame };
      throw Error(`Offline stock identity or inventory diverged in ${name}`);
    }
  }

  async function stop(node) {
    if (!hosts.has(node)) return;
    const privateQuit = node.request ?? node.casualtyRequest ?? node.observerRequest;
    try {
      if (privateQuit && running(node.host)) {
        const quit = node.observerRequest ? 'squad-common-reconcile-close.txt' :
          node.casualtyRequest ? 'squad-common-casualty-quit.txt' : 'squad-common-quit.txt';
        try {
          writeFileSync(join(node.host.dir, quit), privateQuit, { flag: 'wx' });
          await until(() => !running(node.host), () => 'private worker shutdown', 15000, new AbortController().signal);
        } catch (error) {
          if ((node.casualtyRequest || node.observerRequest) && running(node.host)) node.host.child.kill();
          throw error;
        }
      }
    } finally {
      try { await node.host.stop(); }
      catch (error) {
        if (!privateQuit || node.host.child.exitCode !== 0 || node.host.child.signalCode !== null ||
            !/exited before a save could be requested/.test(error.message)) throw error;
      } finally { hosts.delete(node); }
    }
    requireEvidence(node.host.child.exitCode === 0 && node.host.child.signalCode === null &&
      !entry(join(node.directory, '.zonem-host.lock')), 'Expected a clean private worker exit');
  }

  try {
    for (const directory of [seed, cordonRoot, transition, garbageRoot]) provision(directory);
    writeFileSync(join(root, '.squad-handoff'), tag + '\n', { flag: 'wx', flush: true });
    const original = await boot(seed, cordon);
    report.original = await next(original, cordon, 'selected');
    match('selection', report.original);
    if (cohort) {
      writeFileSync(join(original.host.dir, cohortControl), `select-offline-weapon ${cohort.tag} ${report.original.squad.map}\n`, { flag: 'wx' });
      const auxiliary = await nextCohort(original, cordon, 'selection', 'selected');
      const nativeIds = (frame) => [frame.squad.id, ...frame.members.flatMap((member) => [member.id, ...member.items.map((item) => item.id)])];
      const primaryIds = new Set(nativeIds(report.original));
      requireEvidence(auxiliary.squad.map !== report.original.squad.map && nativeIds(auxiliary).every((id) => !primaryIds.has(id)),
        'The cohort requires two disjoint stock squads on different foreign maps');
      cohort.original = auxiliary;
      cohort.roster = cohortRoster(auxiliary);
    }
    match('before checkpoint', await next(original, cordon, 'selected'));
    const { stem } = await original.host.snapshot();
    requireEvidence(read(join(original.host.dir, 'worker-snapshot-saved.txt'), 96) === `${stem} marshal\n`,
      'Common root requires the verified native and Marshal snapshot');
    match('after checkpoint', await next(original, cordon, 'selected'));
    if (cohort) await nextCohort(original, cordon, 'seedCheckpoint', 'selected');
    const manifest = checkpoint(seed);
    const copies = [];
    for (const directory of [cordonRoot, transition]) {
      const copy = await recoverWorkerSave(seed, directory, { level: cordon });
      const cloned = checkpoint(directory);
      requireEvidence(copy.stem === stem && manifest.stem === stem && cloned.stem === stem &&
        cloned.size === manifest.size && cloned.sha256 === manifest.sha256 &&
        cloned.companion.size === manifest.companion.size && cloned.companion.sha256 === manifest.companion.sha256,
      'A branch did not receive the verified common checkpoint');
      copies.push(copy);
    }
    report.commonCheckpoint = { manifest, copies };
    await stop(original);

    const selected = report.original.squad.id;
    const branch = await boot(transition, cordon, selected);
    match('transition root', await next(branch, cordon, 'restored'));
    if (cohort) await nextCohort(branch, cordon, 'transitionRoot');
    const request = `${branch.epoch} ${tag} ${selected}\n`;
    writeFileSync(join(branch.host.dir, 'squad-common-travel.txt'), request, { flag: 'wx' });
    branch.request = request;
    match('after native Garbage arrival', await next(branch, garbage, 'restored'));
    requireEvidence(read(join(branch.host.dir, 'squad-common-travel-sent.txt'), 80) === request, 'Missing stock actor travel receipt');
    writeFileSync(join(branch.host.dir, 'squad-common-export.txt'), request, { flag: 'wx' });
    await until(() => {
      const observed = current(branch, garbage, 'restored');
      if (observed) match('while exporting Garbage', observed);
      return read(join(branch.host.dir, 'squad-world-handoff-ready.txt'), 33) === tag + '\n';
    }, () => 'verified Garbage branch export');
    match('after Garbage export', await next(branch, garbage, 'restored'));
    if (cohort) await nextCohort(branch, garbage, 'transitionExport');
    await stop(branch);
    report.garbageCheckpoint = await stageSquadHandoff(root, tag);

    const sourceWorker = await boot(cordonRoot, cordon, selected);
    const targetWorker = await boot(garbageRoot, garbage, selected);
    const pids = [sourceWorker.host.child.pid, targetWorker.host.child.pid];
    requireEvidence(sourceWorker.epoch !== targetWorker.epoch && pids.every((pid) => Number.isSafeInteger(pid) && pid > 0) && pids[0] !== pids[1],
      'The two maps must have distinct worker processes and epochs');
    report.workers = { cordon: { epoch: sourceWorker.epoch, pid: pids[0] }, garbage: { epoch: targetWorker.epoch, pid: pids[1] } };
    // Consume the latest existing frame before measuring advances from both actors.
    const leftBaseline = current(sourceWorker, cordon, 'restored');
    if (leftBaseline) match('Cordon sampling baseline', leftBaseline);
    const rightBaseline = current(targetWorker, garbage, 'restored');
    if (rightBaseline) match('Garbage sampling baseline', rightBaseline);
    for (let pair = 1; pair <= 2; pair++) {
      const observed = [undefined, undefined];
      await until(() => {
        const receivedMs = performance.now();
        const left = current(sourceWorker, cordon, 'restored');
        const right = current(targetWorker, garbage, 'restored');
        if (left) { match(`Cordon pair ${pair}`, left); observed[0] = { frame: left, receivedMs }; }
        if (right) { match(`Garbage pair ${pair}`, right); observed[1] = { frame: right, receivedMs }; }
        return observed[0] && observed[1] && Math.abs(observed[0].receivedMs - observed[1].receivedMs) <= 3000;
      }, () => 'concurrent Cordon and Garbage inventory frames');
      requireEvidence(running(sourceWorker.host) && running(targetWorker.host), 'The worker observations did not overlap');
      const [left, right] = observed;
      match(`cross-map pair ${pair}`, right.frame, left.frame);
      report.pairs.push({ cordon: left.frame, garbage: right.frame, receiptSkewMs: Math.abs(left.receivedMs - right.receivedMs) });
    }
    if (cohort) await Promise.all([nextCohort(sourceWorker, cordon, 'originalBranch'), nextCohort(targetWorker, garbage, 'independentBranch')]);
    if (withCasualty) await runCasualtySplit(sourceWorker, targetWorker);
    const stopped = await Promise.allSettled([stop(sourceWorker), stop(targetWorker)]);
    const failures = stopped.filter((event) => event.status === 'rejected').map((event) => event.reason);
    if (failures.length) throw new AggregateError(failures, 'Could not stop both observing workers');
    report.outcome = report.reconciliation?.outcome === 'reconciled-with-inventory-drift' ? report.reconciliation.outcome :
      Object.values(report.comparisons).some((item) => item.unknownRounds.length) ? 'measured-match' : 'passed';
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    const stopped = await Promise.allSettled([...hosts].map(stop));
    const failures = stopped.filter((event) => event.status === 'rejected').map((event) => event.reason.message);
    if (failures.length) report.shutdownErrors = failures;
    writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, 'casualty-split': { type: 'boolean' }, 'reconcile-clone': { type: 'boolean' },
    'owner-checkpoint': { type: 'boolean' }, 'owner-cohort-checkpoint': { type: 'boolean' }, 'transfer-corpse-weapon': { type: 'boolean' },
    source: { type: 'string' }, root: { type: 'string' },
  } });
  if (!values.live || !values.source || !values.root) throw Error(usage);
  if (process.platform !== 'win32') throw Error('The native common-root squad trial requires Windows');
  const cancel = new AbortController();
  const abort = () => cancel.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    const report = await runSquadCommonRoot({ ...values }, { signal: cancel.signal });
    console.log(`${report.outcome}. Report: ${join(values.root, 'report.json')}`);
    if (['measured-match', 'reconciled-with-inventory-drift'].includes(report.outcome)) process.exitCode = 2;
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
