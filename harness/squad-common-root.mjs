import { randomBytes } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { provisionWorker, recoverWorkerSave, startWorker } from '../dedicated/worker.mjs';
import { stageSquadHandoff } from '../src/squad-handoff.mjs';
import { compareInventory, inventoryCoverage, parseInventoryFrame } from './squad-inventory.mjs';

const cordon = 'l01_escape', garbage = 'l02_garbage';
const usage = 'Usage: node harness/squad-common-root.mjs --live --source CLOSED_GAME --root NEW_DIR';
const inventoryOut = 'squad-inventory-out.txt';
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

export function renderCommonInventoryProbe(stock = readFileSync(new URL('./squad-inventory.script', import.meta.url), 'utf8')) {
  const replacements = [
    ["if read('worker-level.txt', 32) ~= level_name .. '\\n' then return end",
      "local assigned = read('worker-level.txt', 32)\n    if assigned ~= level_name .. '\\n' and assigned ~= 'l02_garbage\\n' then return end"],
    ['    local members, seen = {}, {}',
      "    if count ~= 3 or squad.online ~= false or map == level_name or map == 'l02_garbage' then return end\n" +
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
  ];
  for (const [old, next] of replacements) {
    requireEvidence(stock.split(old).length === 2, 'The inventory probe contract changed');
    stock = stock.replace(old, () => next);
  }
  return stock;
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

function checkpoint(root) {
  const raw = read(join(root, 'appdata', 'zonem_saves', `zonem-${cordon}.json`), 4096);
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

export async function runSquadCommonRoot({ live, source: sourcePath, root: rootPath }, {
  start = startWorker, timeoutMs = 100_000, signal = new AbortController().signal,
} = {}) {
  if (live !== true || !sourcePath || !rootPath) throw Error(usage);
  requireEvidence(Number.isSafeInteger(timeoutMs) && timeoutMs > 0, 'Invalid common-root trial timeout');
  signal = AbortSignal.any([signal, AbortSignal.timeout(600_000)]);
  signal.throwIfAborted();
  const { source, root } = allocate(sourcePath, rootPath);
  const seed = join(root, 'seed'), cordonRoot = join(root, 'cordon-worker');
  const transition = join(root, 'worker'), garbageRoot = join(root, 'garbage-worker');
  const tag = randomBytes(16).toString('hex');
  const report = { outcome: 'failed', tag, comparisons: {}, pairs: [] };
  const hosts = new Set();
  const probe = renderCommonInventoryProbe();

  function provision(directory) {
    provisionWorker(source, directory);
    const scripts = join(directory, 'gamedata', 'scripts');
    mkdirSync(scripts, { recursive: true });
    writeFileSync(join(scripts, 'zonem_squad_inventory_probe.script'), probe, { flag: 'wx' });
    if (directory === transition) copyFileSync(new URL('./squad-common-root.script', import.meta.url),
      join(scripts, 'zonem_squad_common_root.script'), constants.COPYFILE_EXCL);
  }

  async function boot(directory, level, selected) {
    signal.throwIfAborted();
    const mail = join(directory, 'appdata', 'zonem');
    mkdirSync(mail, { recursive: true });
    writeFileSync(join(mail, 'squad-inventory-control.txt'), selected ? `restore ${tag} ${selected}\n` : `select-offline-weapon ${tag}\n`, { flag: 'wx' });
    const host = await start(directory, { level, persist: true });
    const node = { host, highest: new Map(), directory };
    hosts.add(node);
    node.epoch = /^([0-9]{29})\n$/.exec(read(join(host.dir, 'worker-epoch.txt'), 30) ?? '')?.[1];
    requireEvidence(node.epoch && host.dir === mail, 'Missing private worker epoch or mailbox');
    return node;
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
    try {
      if (node.request && running(node.host)) {
        writeFileSync(join(node.host.dir, 'squad-common-quit.txt'), node.request, { flag: 'wx' });
        await until(() => !running(node.host), () => 'transition worker shutdown', 15000, new AbortController().signal);
      }
    } finally {
      try { await node.host.stop(); }
      catch (error) {
        if (!node.request || node.host.child.exitCode !== 0 || node.host.child.signalCode !== null ||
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
    match('before checkpoint', await next(original, cordon, 'selected'));
    const { stem } = await original.host.snapshot();
    requireEvidence(read(join(original.host.dir, 'worker-snapshot-saved.txt'), 96) === `${stem} marshal\n`,
      'Common root requires the verified native and Marshal snapshot');
    match('after checkpoint', await next(original, cordon, 'selected'));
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
    const stopped = await Promise.allSettled([stop(sourceWorker), stop(targetWorker)]);
    const failures = stopped.filter((event) => event.status === 'rejected').map((event) => event.reason);
    if (failures.length) throw new AggregateError(failures, 'Could not stop both observing workers');
    report.outcome = Object.values(report.comparisons).some((item) => item.unknownRounds.length) ? 'measured-match' : 'passed';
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
  const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, root: { type: 'string' } } });
  if (!values.live || !values.source || !values.root) throw Error(usage);
  if (process.platform !== 'win32') throw Error('The native common-root squad trial requires Windows');
  const cancel = new AbortController();
  const abort = () => cancel.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    const report = await runSquadCommonRoot({ ...values }, { signal: cancel.signal });
    console.log(`${report.outcome}. Report: ${join(values.root, 'report.json')}`);
    if (report.outcome === 'measured-match') process.exitCode = 2;
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
