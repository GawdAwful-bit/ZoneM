import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { startWorker } from '../dedicated/worker.mjs';
import { checkNativeSeedRows, parseNativeSeedReceipt, renderNativeSeed } from './squad-seed-native.mjs';
import { lineageControls, lineageObservation, renderLineageProbes } from './squad-lineage-observation.mjs';
import { committedPair, entry, need, readStable } from './squad-lineage-live-archive.mjs';

export const garbage = 'l02_garbage', darkscape = 'k01_darkscape';
export const captures = {
  casualty: 'squad-casualty-sample.txt', trackedItems: 'squad-reconcile-items-out.txt',
  primaryInventory: 'squad-inventory-out.txt', auxiliaryInventory: 'squad-cohort-inventory-out.txt',
};
const bootPattern = /^[0-9]{29}$/;
const tagPattern = /^[0-9a-f]{32}$/;
const mailbox = (dir, item) => join(dir, `squad-seed-native-${item}.txt`);
const closeFile = (dir, name) => join(dir, `squad-lineage-${name}.txt`);
const nativeMail = ['arm', 'hop', 'export', 'restore', 'return', 'error', 'out', 'command', 'quit'];

function replace(source, old, value) {
  need(source.split(old).length === 2, 'Existing native bridge contract changed');
  return source.replace(old, () => value);
}

export function renderBridge(plan, run) {
  let source = renderNativeSeed(plan, { mode: 'bridge', run });
  source = replace(source, 'restore=false', 'restore=true');
  source = replace(source, "command == 'restore' and spec.mode == 'observe' and spec.restore",
    "command == 'restore' and spec.mode == 'bridge' and spec.restore");
  return replace(source, "command == 'export' and spec.mode == 'bridge' and active == target then",
    "command == 'export' and spec.mode == 'bridge' and active == target and #missing == 0 then");
}

export function renderStop(run) {
  need(tagPattern.test(run), 'Invalid lineage boot scope');
  return readFileSync(new URL('./squad-lineage-live-stop.script', import.meta.url), 'utf8').replace('__LINEAGE_RUN__', run);
}

export function installLineageObservers(root, level, role, run, plan) {
  const scripts = join(root, 'gamedata', 'scripts');
  mkdirSync(scripts, { recursive: true });
  const files = { 'zonem_lineage_stop.script': renderStop(run) };
  if (role === 'bridge') files['zonem_lineage_seed.script'] = renderBridge(plan, run);
  else {
    const probe = renderLineageProbes(level);
    files['zonem_lineage_casualty.script'] = probe.casualty;
    files['zonem_lineage_primary.script'] = probe.primary;
    files['zonem_lineage_auxiliary.script'] = probe.auxiliary;
    if (level === darkscape) files['zonem_lineage_seed.script'] = renderNativeSeed(plan, { mode: 'observe', run });
  }
  for (const [name, source] of Object.entries(files)) writeFileSync(join(scripts, name), source, { flag: 'wx' });
}

const running = child => child.exitCode === null && child.signalCode === null;

function erasePrivate(path) {
  const stat = entry(path);
  if (!stat) return;
  need(stat.isFile() && stat.nlink === 1, 'Refusing an unexpected observer mailbox');
  unlinkSync(path);
}

export async function until(predicate, timeout, signal, label, diagnostics = () => undefined) {
  const end = performance.now() + timeout;
  while (performance.now() < end) {
    signal?.throwIfAborted();
    const value = predicate();
    if (value) return value;
    await delay(125, undefined, { signal });
  }
  const detail = diagnostics();
  throw Error(`Timed out awaiting ${label}${detail ? ` (${detail})` : ''}`);
}

export function liveText(path, maximum = 256) {
  const sample = readStable(path, maximum, true);
  const text = sample?.bytes.toString('ascii');
  if (text?.endsWith('\n')) return text;
}

function ensureWorker(node) {
  need(running(node.host.child) && !entry(join(node.host.dir, 'worker-error.txt')),
    'Private lineage worker exited or reported a startup error');
  const error = liveText(mailbox(node.host.dir, 'error'));
  need(!error?.startsWith(node.run + ' '), 'Private native seed observer reported an error');
}

async function stopObserver(node, allowedLevel, timeout) {
  const { host, scope, root } = node, child = host.child;
  let failure;
  try {
    need(running(child), 'Observer exited before its scoped stop request');
    writeFileSync(closeFile(host.dir, 'close'), scope + '\n', { flag: 'wx' });
    await until(() => !running(child), timeout, undefined, 'scoped native observer exit');
  } catch (error) {
    failure = error;
    if (running(child)) child.kill();
    await until(() => !running(child), 10000, undefined, 'terminated private lineage observer');
  }
  try { await host.stop(); }
  catch (error) { if (!/exited before a save could be requested/.test(error.message)) throw error; }
  if (failure) throw failure;
  const receipt = liveText(closeFile(host.dir, 'closed'));
  need(child.exitCode === 0 && child.signalCode === null && !entry(join(root, '.zonem-host.lock')) &&
    (allowedLevel === undefined ? receipt?.startsWith(scope + ' ') : receipt === `${scope} ${allowedLevel}\n`),
    'Observer did not stop cleanly with its scoped native receipt');
  committedPair(root, node.level, node.generation);
}

export async function inLineageWorker({ root, level, role, run, generation, baseline, timeout, signal, start = startWorker, expectedExitLevel = level }, observe) {
  signal.throwIfAborted();
  committedPair(root, level, generation);
  const dir = join(root, 'appdata', 'zonem');
  let epoch, scope;
  const host = await start(root, { level, persist: true, squadTracking: true, authorizeBoot(info) {
    need(info.level === level && bootPattern.test(info.epoch), 'Unexpected private lineage boot');
    ({ epoch } = info);
    scope = `${run} ${epoch} ${level}`;
    for (const name of ['close-arm', 'close', 'closed']) erasePrivate(closeFile(dir, name));
    for (const name of nativeMail) erasePrivate(mailbox(dir, name));
    for (const file of Object.values(captures)) erasePrivate(join(dir, file));
    writeFileSync(closeFile(dir, 'close-arm'), scope + '\n', { flag: 'wx' });
    if (role !== 'bridge') for (const [file, value] of Object.entries(lineageControls(baseline))) {
      const path = join(dir, file);
      if (entry(path)) need(liveText(path, 4096) === value, 'Existing private native roster control changed');
      else writeFileSync(path, value, { flag: 'wx' });
    }
    if (role === 'bridge' || level === darkscape) writeFileSync(mailbox(dir, 'arm'), `${run} ${epoch}\n`, { flag: 'wx' });
    return true;
  } });
  const node = { root, level, role, run, scope, epoch, host, generation, timeout, signal };
  let result, failure;
  try {
    need(host.dir === dir && host.squadEpoch === epoch && liveText(join(dir, 'worker-epoch.txt')) === epoch + '\n', 'Native worker boot identity changed');
    result = await observe(node);
  } catch (error) { failure = error; }
  try { await stopObserver(node, failure ? undefined : expectedExitLevel, Math.min(15000, timeout)); }
  catch (error) { throw failure ? new AggregateError([failure, error], `${failure.message}. Cleanup: ${error.message}`) : error; }
  if (failure) throw failure;
  return { epoch, result };
}

export function takeObservation(dir, baseline, context) {
  const pieces = Object.entries(captures).map(([key, file]) => [key, readStable(join(dir, file), 192 * 1024, true)]);
  const missing = pieces.filter(([, part]) => !part).map(([key]) => captures[key]);
  need(!missing.length, `Missing stable native probe output: ${missing.join(', ')}`);
  const times = pieces.map(([, part]) => part.at);
  const raw = Object.fromEntries(pieces.map(([key, part]) => [key, part.bytes.toString('utf8')]));
  raw.skewMs = Math.max(...times) - Math.min(...times);
  return { raw, evidence: lineageObservation(raw, baseline, context) };
}

export async function collectLineage(node, baseline) {
  let issue, prior;
  const frames = [];
  for (let i = 0; i < 2; i++) {
    const frame = await until(() => {
      ensureWorker(node);
      let observed;
      try { observed = takeObservation(node.host.dir, baseline, node); }
      catch (error) { issue = error.message; return; }
      if (!observed || prior && !['sequence', 'primaryInventorySequence', 'auxiliaryInventorySequence'].every(key =>
        observed.evidence[key] > prior[key])) return;
      return observed;
    }, node.timeout, node.signal, 'advancing complete lineage probes', () => issue);
    if (prior) need(prior.primary === frame.evidence.primary && prior.auxiliary === frame.evidence.auxiliary, 'Native cohort changed in the same boot');
    prior = frame.evidence;
    frames.push(frame.raw);
  }
  return { generation: node.generation, frames };
}

function command(node, name) { writeFileSync(mailbox(node.host.dir, 'command'), `${node.run} ${node.epoch} ${name}\n`); }

function seedReceipt(node, plan) {
  ensureWorker(node);
  return parseNativeSeedReceipt(liveText(mailbox(node.host.dir, 'out'), 4096), plan, node.run, node.epoch);
}

export async function exportFromBridge(node, plan) {
  const sample = callback => () => { const receipt = seedReceipt(node, plan); return receipt && callback(receipt); };
  const wait = (label, accept) => until(sample(accept), node.timeout, node.signal, label);
  const first = await wait('verified bridge Garbage roster', row => row.level === garbage && row);
  await wait('advancing bridge Garbage roster', row => row.level === garbage && row.actor === first.actor && row.sequence > first.sequence);
  command(node, 'hop');
  const arrived = await wait('live native Darkscape roster', row => row.level === darkscape && row.actor === first.actor &&
    plan.groups[0].members.every(member => row.members.some(sample => sample.id === member.id && sample.online)) && row);
  await wait('advancing native Darkscape roster before identity restore', row => row.level === darkscape && row.actor === first.actor &&
    row.sequence > arrived.sequence && plan.groups[0].members.every(member => row.members.some(sample => sample.id === member.id && sample.online)));
  if (arrived.missing) {
    command(node, 'restore');
    await wait('verified bridge identity restore', row => row.level === darkscape && row.actor === first.actor && row.missing === 0 &&
      liveText(mailbox(node.host.dir, 'restore')) === `${node.run} ${node.epoch}\n`);
  }
  command(node, 'export');
  const exported = await wait('verified native Darkscape save and Marshal companion', row => row.level === darkscape && row.actor === first.actor &&
    row.exported && row.missing === 0 && row);
  return { arrived, exported, stem: `zonem_${darkscape}_${node.run}`, restoredIdentityRecords: arrived.missing };
}

export async function capturePopulation(node, plan) {
  const frames = [];
  let sequence = 0, observerSequence = 0;
  for (let i = 0; i < 2; i++) {
    const frame = await until(() => {
      const receipt = seedReceipt(node, plan);
      const raw = liveText(join(node.host.dir, 'population-out.txt'), 2 * 1024 * 1024);
      const evidence = receipt?.missing === 0 && receipt.sequence > observerSequence && checkNativeSeedRows(raw, plan, receipt, node.epoch, true);
      if (evidence?.sequence > sequence) return { raw, ...evidence, observerSequence: receipt.sequence, actor: receipt.actor };
    }, node.timeout, node.signal, 'authentic squad-v1 rows with retained identity tags');
    sequence = frame.sequence;
    observerSequence = frame.observerSequence;
    frames.push(frame);
  }
  need(frames[0].actor === frames[1].actor && isDeepStrictEqual(frames[0].evidence, frames[1].evidence),
    'Native squad publication identities changed in one boot');
  return frames;
}
