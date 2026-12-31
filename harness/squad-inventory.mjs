import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';

const level = 'l01_escape';
const control = 'squad-inventory-control.txt';
const output = 'squad-inventory-out.txt';
const tagPattern = /^[a-f0-9]{32}$/;
const token = /^[A-Za-z0-9_.-]{1,96}$/;
const groupSection = /^(?:simulation_stalker|stalker_sim_squad_(?:novice|advanced|veteran)(?:_3_4)?)$/;
const stalkerSection = /^sim_default_stalker_[0-4]$/;
const maxFrame = 192 * 1024;
const conditionTolerance = 1e-6;
const issues = new Set([
  'waiting', 'offline-weapon-unavailable', 'marshal-required', 'roster-unavailable', 'tag-missing', 'member-online', 'online-list', 'item-limit',
  'invalid-child-id', 'alife-missing', 'alife-id', 'alife-parent', 'child-not-in-inventory', 'inventory-not-in-children', 'registry-not-in-children',
  'invalid-item', 'item-online', 'online-parent', 'nested-child', 'invalid-item-class', 'item-class-mismatch',
  'invalid-condition', 'invalid-rounds', 'probe-error',
]);
const transient = new Set([
  'waiting', 'offline-weapon-unavailable', 'roster-unavailable', 'member-online', 'online-list', 'alife-missing', 'alife-id', 'alife-parent', 'child-not-in-inventory',
  'inventory-not-in-children', 'registry-not-in-children', 'item-online', 'online-parent',
]);

function integer(value, min, max) {
  if (!/^(0|[1-9][0-9]*)$/.test(value ?? '')) return;
  const n = Number(value);
  if (Number.isSafeInteger(n) && n >= min && n <= max) return n;
}

function condition(value) {
  if (!/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value ?? '')) return;
  const n = Number(value);
  if (n >= 0 && n <= 1) return n;
}

function parseItem(row, owner) {
  const [marker, rawId, parent, name, section, bound, kind, rawCondition, rawServerCondition, rawRounds, rawServerRounds, end] = row.split(' ');
  const id = integer(rawId, 1, 65534);
  const observed = condition(rawCondition);
  const serverCondition = condition(rawServerCondition);
  if (marker !== 'i' || !id || parent !== String(owner.id) || !token.test(name ?? '') || !token.test(section ?? '') ||
      bound !== (owner.online ? '1' : '0') || observed === undefined || serverCondition === undefined || end !== undefined) return;
  const readsRounds = kind === 'weapon' || (kind === 'box' && owner.online);
  const rounds = readsRounds ? integer(rawRounds, 0, 65535) : null;
  const serverRounds = kind === 'weapon' ? integer(rawServerRounds, 0, 65535) : null;
  if (!['box', 'weapon', 'other'].includes(kind) || rounds === undefined || serverRounds === undefined ||
      (!readsRounds && rawRounds !== '-') || (kind !== 'weapon' && rawServerRounds !== '-') ||
      (!owner.online && (observed !== serverCondition || rounds !== serverRounds))) return;
  return { id, parentId: owner.id, name, section, online: owner.online, kind, condition: observed, serverCondition, rounds, serverRounds };
}

function parseIssueDetail(row) {
  const fields = row.split(' ');
  if (fields.length !== 14 || fields[0] !== 'x') return;
  const [, ownerOnline, inInventory, alifeId, alifeParent, alifeOnline, alifeSection, alifeClass, alifeClsid,
    liveId, liveParent, liveSection, liveClass, liveClsid] = fields;
  if (![ownerOnline, inInventory, alifeOnline].every(value => /^(?:0|1|-)$/.test(value)) ||
      ![alifeId, alifeParent, liveId, liveParent].every(value => value === '-' || integer(value, 0, 65535) !== undefined) ||
      ![alifeClsid, liveClsid].every(value => value === '-' || integer(value, 0, 2147483647) !== undefined) ||
      ![alifeSection, alifeClass, liveSection, liveClass].every(value => token.test(value))) return;
  const asFlag = value => value === '-' ? null : value === '1';
  const asId = value => value === '-' ? null : Number(value);
  const asToken = value => value === '-' ? null : value;
  return {
    ownerOnline: asFlag(ownerOnline), inInventory: asFlag(inInventory),
    alife: { id: asId(alifeId), parentId: asId(alifeParent), online: asFlag(alifeOnline),
      section: asToken(alifeSection), class: asToken(alifeClass), clsid: asId(alifeClsid) },
    live: { id: asId(liveId), parentId: asId(liveParent), section: asToken(liveSection), class: asToken(liveClass), clsid: asId(liveClsid) },
  };
}

export function parseInventoryFrame(text, tag) {
  if (typeof text !== 'string' || text.length > maxFrame || !text.endsWith('\nEND\n')) return;
  const [header, ...rows] = text.slice(0, -5).split('\n');
  const [version, actualTag, rawSeq, status, extra] = header.split(' ');
  const sequence = integer(rawSeq, 1, Number.MAX_SAFE_INTEGER);
  if (version !== 'squad-inventory-v1' || !tagPattern.test(actualTag ?? '') || actualTag !== tag || !sequence || extra !== undefined) return;
  if (status === 'issue') {
    if (rows.length < 1 || rows.length > 2) return;
    const [type, code, rawOwner, rawItem, end] = rows[0].split(' ');
    const owner = integer(rawOwner, 0, 65534);
    const item = integer(rawItem, 0, 65534);
    if (type !== 'd' || !issues.has(code) || owner === undefined || item === undefined || end !== undefined) return;
    const detail = rows.length === 2 ? parseIssueDetail(rows[1]) : undefined;
    if (rows.length === 2 && !detail) return;
    return { sequence, status, issue: { code, owner: owner || null, item: item || null, ...(detail && { detail }) } };
  }
  if (!['selected', 'restored'].includes(status) || rows.length < 2 || rows.length > 537) return;
  const [marker, rawGroup, name, section, rawLeader, map, rawCount, end] = rows[0].split(' ');
  const id = integer(rawGroup, 1, 65534);
  const leaderId = integer(rawLeader, 1, 65534);
  const count = integer(rawCount, 1, 24);
  if (marker !== 's' || !id || !leaderId || leaderId === id || !count || !token.test(name ?? '') ||
      !groupSection.test(section ?? '') || !token.test(map ?? '') || end !== undefined) return;

  const seen = new Set([id]);
  const members = [];
  let rowIndex = 1, lastMember = 0, total = 0;
  for (let i = 0; i < count; i++) {
    const [type, rawId, name, section, bound, rawItems, tail] = (rows[rowIndex++] ?? '').split(' ');
    const memberId = integer(rawId, 1, 65534);
    const childCount = integer(rawItems, 0, 128);
    if (type !== 'm' || !memberId || memberId <= lastMember || seen.has(memberId) || !token.test(name ?? '') ||
        !stalkerSection.test(section ?? '') || !/^[01]$/.test(bound ?? '') || childCount === undefined || tail !== undefined) return;
    lastMember = memberId;
    seen.add(memberId);
    const member = { id: memberId, name, section, online: bound === '1', items: [] };
    let lastItem = 0;
    for (let j = 0; j < childCount; j++) {
      const item = parseItem(rows[rowIndex++] ?? '', member);
      if (!item || item.id <= lastItem || seen.has(item.id) || ++total > 512) return;
      lastItem = item.id;
      seen.add(item.id);
      member.items.push(item);
    }
    members.push(member);
  }
  if (!members.some(member => member.id === leaderId)) return;
  const runtimeBolts = [];
  const childCounts = new Map(members.filter(member => member.online).map(member => [member.id, member.items.length]));
  let lastBolt = 0;
  while (rowIndex < rows.length) {
    const [type, rawId, rawParent, name, section, itemClass, listed, tail] = rows[rowIndex++].split(' ');
    const boltId = integer(rawId, 1, 65534);
    const parentId = integer(rawParent, 1, 65534);
    const count = childCounts.get(parentId);
    if (type !== 'b' || !boltId || boltId <= lastBolt || seen.has(boltId) || count === undefined || count >= 128 ||
        !token.test(name ?? '') || section !== 'bolt' || itemClass !== 'II_BOLT' || !/^[01]$/.test(listed ?? '') ||
        tail !== undefined || ++total > 512) return;
    lastBolt = boltId;
    seen.add(boltId);
    childCounts.set(parentId, count + 1);
    runtimeBolts.push({ id: boltId, parentId, name, section, class: itemClass, inInventory: listed === '1' });
  }
  return { tag, status, sequence, squad: { id, name, section, leaderId, map }, members, runtimeBolts };
}

export function inventoryCoverage(frame) {
  const items = frame.members.flatMap(member => member.items);
  return {
    members: frame.members.length,
    onlineMembers: frame.members.filter(member => member.online).length,
    items: items.length,
    onlineItems: items.filter(item => item.online).length,
    offlineItems: items.filter(item => !item.online).length,
    runtimeBolts: frame.runtimeBolts.length,
    ammoBoxes: items.filter(item => item.kind === 'box').length,
    weapons: items.filter(item => item.kind === 'weapon').length,
    measuredRounds: items.filter(item => item.rounds !== null).length,
    unavailableRounds: items.filter(item => item.kind === 'box' && item.rounds === null).map(item => item.id),
    onlineServerConditionDisagreements: items.filter(item => item.online &&
      Math.abs(item.condition - item.serverCondition) > conditionTolerance).map(item => item.id),
    onlineServerRoundDisagreements: items.filter(item => item.online && item.kind === 'weapon' &&
      item.rounds !== item.serverRounds).map(item => item.id),
  };
}

export function compareInventory(before, after) {
  const changes = [], unknownRounds = [], sourceChanges = [], matchingOfflineWeapons = [];
  const difference = (scope, left, right, fields) => {
    for (const field of fields) {
      if (left[field] !== right[field]) changes.push({ scope, id: left.id, field, before: left[field], after: right[field] });
    }
  };
  if (before.tag !== after.tag) changes.push({ scope: 'squad', id: before.squad.id, field: 'tag' });
  difference('squad', before.squad, after.squad, ['id', 'name', 'section', 'leaderId']);
  function compareEntries(scope, original, current, visit) {
    const byId = new Map(current.map(value => [value.id, value]));
    for (const left of original) {
      const right = byId.get(left.id);
      if (right) visit(left, right);
      else changes.push({ scope, id: left.id, field: 'removed' });
      byId.delete(left.id);
    }
    for (const id of byId.keys()) changes.push({ scope, id, field: 'added' });
  }
  const source = (scope, left, right) => {
    if (left.online !== right.online) sourceChanges.push({ scope, id: left.id, online: right.online });
  };
  compareEntries('member', before.members, after.members, (left, right) => {
    difference('member', left, right, ['name', 'section']);
    source('member', left, right);
  });
  compareEntries('item', before.members.flatMap(member => member.items), after.members.flatMap(member => member.items), (left, right) => {
    difference('item', left, right, ['parentId', 'name', 'section', 'kind']);
    source('item', left, right);
    if (Math.abs(left.condition - right.condition) > conditionTolerance)
      changes.push({ scope: 'item', id: left.id, field: 'condition', before: left.condition, after: right.condition });
    if ((left.kind === 'box' || right.kind === 'box') && (left.rounds === null || right.rounds === null))
      unknownRounds.push(left.id);
    else difference('item', left, right, ['rounds']);
    if (left.kind === 'weapon' && right.kind === 'weapon' && !left.online && !right.online &&
        left.parentId === right.parentId && left.name === right.name && left.section === right.section &&
        left.rounds === right.rounds && left.rounds !== null) {
      matchingOfflineWeapons.push({ id: left.id, rounds: left.rounds });
    }
  });
  return { match: changes.length === 0, changes, unknownRounds, sourceChanges, matchingOfflineWeapons };
}

const entry = path => lstatSync(path, { throwIfNoEntry: false });

function requireEvidence(value, message) {
  if (!value) throw Error(message);
}

function readBounded(path, limit) {
  try {
    const info = entry(path);
    if (info?.isFile() && info.size <= limit) {
      const text = readFileSync(path, 'latin1');
      if (text.length <= limit) return text;
    }
  } catch (error) {
    if (!['ENOENT', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
  }
}

function reader(worker, tag, mode, report, signal) {
  let highest = 0;
  return async phase => {
    const deadline = performance.now() + 100000;
    do {
      signal.throwIfAborted();
      requireEvidence(worker.child.exitCode === null && worker.child.signalCode === null, 'Worker exited during ' + phase);
      requireEvidence(!entry(join(worker.dir, 'worker-error.txt')), 'Worker reported an error during ' + phase);
      const frame = parseInventoryFrame(readBounded(join(worker.dir, output), maxFrame), tag);
      if (frame && frame.sequence > highest) {
        highest = frame.sequence;
        if (frame.status === mode) return frame;
        if (frame.status === 'issue') {
          report.probeIssues[phase] = frame.issue;
          requireEvidence(transient.has(frame.issue.code), 'Inventory probe stopped during ' + phase + ' (' + frame.issue.code + ')');
        }
      }
      await delay(100, undefined, { signal });
    } while (performance.now() < deadline);
    throw Error('Timed out during ' + phase + ' (' + (report.probeIssues[phase]?.code ?? 'no complete probe frame') + ')');
  };
}

function checkpoint(worker, { stem, previous, live = false } = {}) {
  const app = join(worker, 'appdata');
  const saves = join(app, 'zonem_saves');
  const current = JSON.parse(readBounded(join(saves, 'zonem-' + level + '.json'), 8192) ?? 'null');
  requireEvidence(current?.version === 1 && current.level === level && /^zonem_l01_escape_[a-f0-9]{32}$/.test(current.stem) &&
    (!stem || current.stem === stem) && current.stem !== previous && current.previous?.stem === previous,
  'Unexpected native checkpoint chain');
  const receipt = live ? 'worker-snapshot-saved.txt' : 'worker-saved.txt';
  requireEvidence(readBounded(join(app, 'zonem', receipt), 96) === current.stem + ' marshal\n',
    'The worker did not acknowledge a marshaled checkpoint');
  for (const [ext, record] of [['.scop', current], ['.scoc', current.companion]]) {
    const info = entry(join(saves, current.stem + ext));
    requireEvidence(info?.isFile() && info.size === record?.size && info.size > 0 && /^[a-f0-9]{64}$/.test(record.sha256),
      'Invalid committed checkpoint file ' + ext);
  }
  return current;
}

export async function runSquadInventory({ source, root, requireOfflineWeapon = false, signal = new AbortController().signal }) {
  signal.throwIfAborted();
  source = realpathSync(source);
  const target = resolve(root);
  const parent = dirname(target);
  root = join(realpathSync(parent), relative(parent, target));
  const fromSource = relative(source, root);
  requireEvidence(!entry(root), 'The run root must be new');
  requireEvidence(fromSource && (isAbsolute(fromSource) || fromSource === '..' || fromSource.startsWith('..' + sep)),
    'Place the run root outside the source Game');
  mkdirSync(root);
  const worker = join(root, 'worker');
  const dir = join(worker, 'appdata', 'zonem');
  const tag = randomBytes(16).toString('hex');
  const report = {
    outcome: 'failed', tag, requireOfflineWeapon, frames: {}, coverage: {}, comparisons: {}, checkpoints: {}, probeIssues: {},
  };

  async function withWorker(mode, selected, work) {
    signal.throwIfAborted();
    rmSync(join(dir, output), { force: true });
    const select = requireOfflineWeapon ? 'select-offline-weapon ' : 'select ';
    const command = selected ? 'restore ' + tag + ' ' + selected : select + tag;
    writeFileSync(join(dir, control), command + '\n');
    const host = await startWorker(worker, { level, persist: true });
    let failure;
    try {
      const next = reader(host, tag, mode, report, signal);
      await work(host, async phase => {
        const frame = await next(phase);
        report.frames[phase] = frame;
        report.coverage[phase] = inventoryCoverage(frame);
        return frame;
      });
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      try { await host.stop(); }
      catch (error) {
        if (!failure) throw error;
        report.shutdownError = error.message;
      }
    }
  }

  try {
    provisionWorker(source, worker);
    const scripts = join(worker, 'gamedata', 'scripts');
    mkdirSync(scripts, { recursive: true });
    copyFileSync(fileURLToPath(new URL('./squad-inventory.script', import.meta.url)),
      join(scripts, 'zonem_squad_inventory_probe.script'), constants.COPYFILE_EXCL);
    mkdirSync(dir, { recursive: true });

    await withWorker('selected', null, async (host, next) => {
      const initial = await next('selected');
      const before = await next('beforeCheckpoint');
      report.comparisons.startup = compareInventory(initial, before);
      requireEvidence(report.coverage.beforeCheckpoint.items > 0, 'Selected squad has no direct ALife inventory to compare');
      const live = await host.snapshot();
      report.checkpoints.live = checkpoint(worker, { stem: live.stem, live: true });
      // Discard the first observed frame in case it was produced while the save finished.
      await next('checkpointBoundary');
      report.comparisons.live = compareInventory(before, await next('afterCheckpoint'));
    });
    report.checkpoints.shutdown = checkpoint(worker, { previous: report.checkpoints.live.stem });

    await withWorker('restored', report.frames.beforeCheckpoint.squad.id, async (_host, next) => {
      const after = report.frames.afterCheckpoint;
      report.comparisons.restart = compareInventory(after, await next('afterRestart'));
      report.comparisons.settled = compareInventory(after, await next('afterRestartSettled'));
    });
    report.checkpoints.afterRestart = checkpoint(worker, { previous: report.checkpoints.shutdown.stem });
    const { live, restart, settled } = report.comparisons;
    const restarted = new Set(restart.matchingOfflineWeapons.map(weapon => weapon.id));
    const settledIds = new Set(settled.matchingOfflineWeapons.map(weapon => weapon.id));
    report.offlineWeaponsAcrossRestart = live.matchingOfflineWeapons
      .filter(weapon => restarted.has(weapon.id) && settledIds.has(weapon.id));

    requireEvidence(Object.values(report.comparisons).every(comparison => comparison.match),
      'The stock inventory or roster changed during the run. See report comparisons');
    requireEvidence(!requireOfflineWeapon || report.offlineWeaponsAcrossRestart.length > 0,
      'No weapon had matching offline round counts in the checkpoint and restart observations');
    report.outcome = Object.values(report.comparisons).some(comparison => comparison.unknownRounds.length) ? 'partial' : 'passed';
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    const path = join(root, 'report.json');
    writeFileSync(path, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log('Squad inventory report written to ' + path);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, source: { type: 'string' }, root: { type: 'string' }, help: { type: 'boolean' },
    'require-offline-weapon': { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node harness/squad-inventory.mjs --live --source DIR --root NEW_DIR [--require-offline-weapon]');
    return;
  }
  requireEvidence(values.live && values.source && values.root, 'Specify --live, --source and --root to run the disposable worker');
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    const { outcome } = await runSquadInventory({
      source: values.source, root: values.root, requireOfflineWeapon: values['require-offline-weapon'], signal: abort.signal,
    });
    console.log(outcome === 'passed' ? 'Verified stock squad inventory across checkpoint and restart.' :
      'Verified item identities and measured fields. Offline ammo-box round coverage is partial.');
    if (outcome === 'partial') process.exitCode = 2;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
