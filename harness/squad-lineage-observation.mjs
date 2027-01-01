import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parseCommonCasualtyFrame, readReconcileItems, renderCommonCasualtyProbe } from './squad-common-root.mjs';
import { parseInventoryFrame } from './squad-inventory.mjs';

const home = 'l02_garbage', target = 'k01_darkscape';
const eps = 1e-6;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const demand = (value, message) => { if (!value) throw Error(message); };
const condition = value => Number.isFinite(value) && value >= 0 && value <= 1;
const count = value => Number.isInteger(value) && value >= 0 && value <= 65535;

function replace(source, old, value) {
  demand(source.split(old).length === 2, 'Stock inventory probe layout changed');
  return source.replace(old, () => value);
}

function inventoryProbe(level, auxiliary) {
  const stock = readFileSync(new URL('./squad-inventory.script', import.meta.url), 'utf8');
  let source = replace(stock, "local level_name = 'l01_escape'", `local level_name = '${level}'`);
  source = replace(source, '    if not request or not db.actor or level.name() ~= level_name then return end',
    "    if not request or request.mode ~= 'restored' or not db.actor or not db.actor:alive() or\n" +
    '        device().precache_frame > 0 or level.name() ~= level_name then return end');
  source = replace(source, "    local header = table.concat({ 'squad-inventory-v1', request.tag, sequence, status }, ' ')",
    String.raw`    local boot = read('worker-epoch.txt', 30)
    local epoch = boot and boot:match('^(%d+)\n$')
    if not epoch or #epoch ~= 29 then return end
    local header = table.concat({ 'squad-inventory-v1', request.tag, sequence, status, level_name, epoch }, ' ')`);
  if (auxiliary) {
    source = replace(source, 'squad-inventory-control.txt', 'squad-cohort-inventory-control.txt');
    source = replace(source, 'squad-inventory-out.txt', 'squad-cohort-inventory-out.txt');
  }
  return source;
}

/** Restore-only probes, one pair installed in each private stopped-proof worker. */
export function renderLineageProbes(level) {
  demand([home, target].includes(level), 'Lineage probes require a Garbage or Darkscape worker');
  let casualty = renderCommonCasualtyProbe(undefined, { reconcile: true });
  casualty = replace(casualty, '    local live = level.object_by_id(engine_id)', `    local live = level.object_by_id(engine_id)
    if live and (live:id() ~= engine_id or live:name() ~= obj:name() or live:section() ~= obj:section_name() or
        live:alive() ~= obj:alive() or (not obj:alive() and live:death_time() <= 0)) then return end`);
  casualty = replace(casualty, '    local item_rows = { rows[1] }', `    local watched = {}
    for value in ids:gmatch('([^\\n]+)\\n') do
        local id = tonumber(value)
        if not id or watched[id] then return end
        watched[id] = true
    end
    for _, id in ipairs(request) do
        local member = sim:object(id)
        if not member then return end
        for child in sim:get_children(member) do
            local item = sim:object(child)
            if item and item.parent_id == id and not watched[child] then return end
        end
    end
    local item_rows = { rows[1] }`);
  return { casualty, primary: inventoryProbe(level, false), auxiliary: inventoryProbe(level, true) };
}

function watchedItems({ primary, corpseAmmo = [] }) {
  return [...primary.members.flatMap(row => row.items), ...corpseAmmo].sort((a, b) => a.id - b.id);
}

export function lineageControls(baseline) {
  const { primary, auxiliary } = baseline;
  const ids = primary.members.map(row => row.id);
  const items = watchedItems(baseline).map(item => item.id);
  demand(ids.length === 3 && items.length > 0 && items.length <= 512 && new Set(items).size === items.length, 'Invalid original watched inventory');
  return {
    'squad-casualty-watch.txt': `${primary.tag} ${primary.squad.id} ${ids.join(' ')}\n`,
    'squad-reconcile-items.txt': items.join('\n') + '\n',
    'squad-inventory-control.txt': `restore ${primary.tag} ${primary.squad.id}\n`,
    'squad-cohort-inventory-control.txt': `restore ${auxiliary.tag} ${auxiliary.squad.id}\n`,
  };
}

function observedInventory(raw, original, actorLevel, epoch) {
  demand(typeof raw === 'string' && raw.length <= 192 * 1024 && raw.endsWith('\nEND\n'), 'Missing complete lineage inventory');
  const newline = raw.indexOf('\n'), tail = ` ${actorLevel} ${epoch}`;
  const header = raw.slice(0, newline);
  demand(header.endsWith(tail), 'Inventory belongs to a different worker boot or level');
  const frame = parseInventoryFrame(header.slice(0, -tail.length) + raw.slice(newline), original.tag);
  demand(frame?.status === 'restored' && ['id', 'name', 'section', 'map'].every(key => frame.squad[key] === original.squad[key]),
    'Inventory does not match its original native group');
  return frame;
}

function itemState(row, direct = false) {
  if (row.state === 'absent') return { id: row.id, absent: true };
  demand(!['unknown', 'identity-drift'].includes(row.state) && condition(row.serverCondition) &&
    (row.kind !== 'weapon' || (count(row.rounds) && row.rounds === row.serverRounds)) &&
    (row.kind !== 'box' || count(row.rounds)), 'Unmeasured or inconsistent native item state');
  const liveCondition = direct ? row.condition : row.liveCondition;
  demand(!row.online || condition(liveCondition) && Math.abs(liveCondition - row.serverCondition) <= eps,
    'Live and serialized item condition disagree');
  return { id: row.id, parentId: row.parentId, name: row.name, section: row.section, kind: row.kind,
    condition: row.serverCondition, rounds: row.rounds };
}

function inventoryState(frame, expected, online) {
  demand(frame.members.length === expected.length, 'Incomplete direct survivor inventory');
  return frame.members.map((row, index) => {
    const wanted = expected[index];
    demand(row.id === wanted.id && row.name === wanted.name && row.section === wanted.section && row.online === online && row.items.length > 0,
      'Direct inventory member or activation differs');
    return { id: row.id, name: row.name, section: row.section, items: row.items.map(item => itemState(item, true)) };
  });
}

/** Compute compared fields from the original native probe strings. */
export function lineageObservation(raw, baseline, { level, epoch }) {
  const { primary, auxiliary, deadId, successor, corpseAmmo = [] } = baseline;
  demand([home, target].includes(level) && /^[0-9]{29}$/.test(epoch) && Number.isFinite(raw?.skewMs) && raw.skewMs >= 0 && raw.skewMs <= 3000,
    'Missing scoped and overlapping lineage observation');
  const online = level === target;
  const frame = parseCommonCasualtyFrame(raw.casualty, { original: primary, epoch, actorLevel: level });
  demand(frame?.count === 2 && frame.commander === successor &&
    frame.members.every(row => row.online === online && row.live === online && row.alive === (row.id !== deadId) &&
      row.group === (row.id === deadId ? 65535 : primary.squad.id) && row.commander === (row.id === deadId ? 65535 : successor)),
    'Native survivors, detached casualty or activation differs');
  const primaryInventory = observedInventory(raw.primaryInventory, primary, level, epoch);
  const intactInventory = observedInventory(raw.auxiliaryInventory, auxiliary, level, epoch);
  demand(primaryInventory.squad.leaderId === successor && intactInventory.squad.leaderId === auxiliary.squad.leaderId &&
    intactInventory.runtimeBolts.length === 0, 'Native commander or intact roster differs');
  const initial = watchedItems(baseline);
  demand(typeof raw.trackedItems === 'string' && raw.trackedItems.length <= 192 * 1024, 'Missing bounded watched-item evidence');
  const tracked = readReconcileItems(raw.trackedItems, frame, initial, primary.tag, primary.squad.id);
  demand(tracked && tracked.length > 0, 'Watched item rows do not match the casualty sample');
  const surviving = primary.members.filter(row => row.id !== deadId);
  const direct = inventoryState(primaryInventory, surviving, online);
  const intact = inventoryState(intactInventory, auxiliary.members, false);
  demand(isDeepStrictEqual(intact, inventoryState(auxiliary, auxiliary.members, false)), 'Intact cohort inventory differs from the adopted seed');
  const sealedAmmo = new Map(corpseAmmo.map(row => [row.id, row]));
  const trackedState = tracked.map(row => {
    const saved = sealedAmmo.get(row.id);
    if (!saved) return itemState(row);
    demand(row.state === 'same-owner' && row.online === online && row.rounds === (online ? saved.rounds : null),
      'Native corpse ammo differs from the sealed generation');
    // Offline loose rounds are read from the verified native generation. Online
    // the probe must independently report the same count from the live object.
    return itemState({ ...row, rounds: saved.rounds });
  });
  const held = direct.flatMap(row => row.items).sort((a, b) => a.id - b.id);
  const attached = trackedState.filter(item => surviving.some(row => row.id === item.parentId));
  demand(isDeepStrictEqual(held, attached) && trackedState.every(item => item.absent || item.parentId === 65535 ||
    frame.members.some(row => row.id === item.parentId)) && initial.some(row => row.kind === 'weapon'),
    'Watched items and actual survivor ownership disagree');

  // Online flags and client-only bolts are checked by the native probes but do
  // not describe durable ALife identity or persisted inventory.
  return { sequence: frame.sequence, primaryInventorySequence: primaryInventory.sequence, auxiliaryInventorySequence: intactInventory.sequence,
    primary: digest({ id: primary.squad.id, commander: frame.commander,
      members: frame.members.map(({ id, name, section, map, alive, group, commander }) => ({ id, name, section, map, alive, group, commander })),
      tracked: trackedState }), auxiliary: digest({ squad: intactInventory.squad, members: intact }) };
}
