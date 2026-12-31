import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { loadLevelCrossTable } from '../src/portals.mjs';
import { connectSimulation } from '../src/simulation.mjs';
import { parseCounts, planTargets, stockTargetLimit } from './target-capacity-plan.mjs';
import { alignTargetSample, checkHostExpiry, checkRemoval, parseTargetPublication, parseTargetStatus,
  summarizeCoverage } from './target-capacity-status.mjs';

const level = 'l01_escape';
const sampleMs = 90;
const softIo = new Set(['ENOENT', 'EBUSY', 'EACCES', 'EPERM']);
const usage = 'node harness/target-capacity.mjs --live --source DISPOSABLE_GAME --root NEW_RUN_DIR ' +
  '--geometry CORDON_GEOMETRY --spawn PINNED_ALL_SPAWN [--counts 8,16,32] [--limit 8] [--peer-light] [--spacing 20] [--steady-ms 12000]';

function readMailbox(dir, name) {
  const path = join(dir, name);
  try {
    const before = lstatSync(path, { bigint: true });
    if (!before.isFile() || before.size > 8192n) throw Error(`Invalid private mailbox ${name}`);
    const text = readFileSync(path, 'utf8');
    const after = lstatSync(path, { bigint: true });
    if (before.ino !== after.ino || before.mtimeNs !== after.mtimeNs || before.size !== after.size ||
        BigInt(Buffer.byteLength(text)) !== after.size) return;
    return { text, stamp: after.mtimeNs };
  } catch (error) {
    if (!softIo.has(error.code)) throw error;
  }
}

function checkWorker(host) {
  if (host.child.exitCode !== null || host.child.signalCode !== null) throw Error('Disposable worker exited during sampling');
  if (readMailbox(host.dir, 'worker-error.txt')?.text.trim()) throw Error('Worker Lua error. See worker-error.txt in the run.');
}

function sampler(host, plan, start) {
  let lastStatus;
  return function sample(expiry = false) {
    const status = readMailbox(host.dir, 'target-status.txt');
    const raw = readMailbox(host.dir, 'targets.txt');
    const publication = parseTargetPublication(raw?.text);
    if (!publication) return;
    let rows;
    if (status && status.stamp !== lastStatus) {
      lastStatus = status.stamp;
      rows = parseTargetStatus(status.text);
    }
    const { sent, worker } = alignTargetSample(publication, rows, plan);
    // Expiry deliberately freezes a nonempty publication. An empty, freshly
    // written status is then valid without matching the frozen cohort.
    return { at: Math.round(performance.now() - start), revision: publication.sequence, sent,
      worker: expiry && rows?.size === 0 ? [] : worker };
  };
}

async function collect(host, sample, duration, signal, refresh, expiry = false) {
  const samples = [];
  const end = performance.now() + duration;
  while (performance.now() < end) {
    signal.throwIfAborted();
    checkWorker(host);
    refresh?.(performance.now());
    const row = sample(expiry);
    if (row) samples.push(row);
    await delay(sampleMs, undefined, { signal });
  }
  return samples;
}

async function exercise(host, link, plan, steadyMs, signal, result) {
  const deadline = performance.now() + 90000;
  while (!link.ready()) {
    signal.throwIfAborted();
    checkWorker(host);
    if (performance.now() >= deadline) throw Error('No native Cordon population feed within 90 seconds');
    await delay(100, undefined, { signal });
  }
  const start = performance.now();
  const sample = sampler(host, plan, start);
  let refreshedAt;
  const phases = result.samples = {};
  phases.steady = await collect(host, sample, steadyMs, signal, (now) => {
    for (const peer of plan) link.defend(peer, now, false);
    refreshedAt = Math.round(now - start);
  });
  result.coverage = summarizeCoverage(plan, phases.steady);
  const [leaving, stale, ...retained] = plan;
  const leaveAt = Math.round(performance.now() - start);
  link.leave(leaving.id);
  phases.removal = await collect(host, sample, 4500, signal, (now) => {
    for (const peer of retained) link.defend(peer, now, false);
  });
  const ready = (id) => result.coverage.peers.some((peer) => peer.id === id && peer.readySamples > 0);
  result.lifecycle = {
    leave: checkRemoval(phases.removal, leaving.id, leaveAt, 'leave', ready(leaving.id)),
    stale: checkRemoval(phases.removal, stale.id, refreshedAt, 'stale', ready(stale.id)),
    backfilled: plan.filter(({ id }) => result.coverage.neverPublished.includes(id) &&
      phases.removal.some(({ sent }) => sent.includes(id))).map(({ id }) => id),
  };

  link.close();
  const frozenAt = Math.round(performance.now() - start);
  const frozen = parseTargetPublication(readMailbox(host.dir, 'targets.txt')?.text);
  if (!frozen?.rows.size) throw Error('No nonempty published batch to freeze for the native expiry check');
  phases.expiry = await collect(host, sample, 5000, signal, undefined, true);
  result.lifecycle.expiry = checkHostExpiry(phases.expiry, frozen.sequence, frozenAt);
}

async function runSize(options, plan, signal) {
  const requested = plan.length;
  const folder = `peers-${String(requested).padStart(2, '0')}`;
  const result = { requested, folder, stockPublicationLimit: stockTargetLimit,
    expectedStockExclusions: Math.max(0, requested - stockTargetLimit), plan, cleanSave: false };
  let host, link;
  try {
    signal.throwIfAborted();
    const worker = provisionWorker(options.source, join(options.root, folder));
    host = await startWorker(worker, { level, persist: true, spawnPath: options.spawn, peerVision: !!options['peer-light'] });
    link = connectSimulation(host.dir, level, { npcCombat: true, targetLimit:options.limit });
    await exercise(host, link, plan, options.steadyMs, signal, result);
  } catch (error) {
    result.error = error.message;
  } finally {
    link?.close();
    if (host) {
      try {
        // The worker save receipt is emitted only after the native target
        // manager releases its entities, items, and callbacks.
        await host.stop();
        result.cleanSave = true;
      } catch (error) {
        result.shutdownError = error.message;
      }
    }
  }
  const { coverage, lifecycle } = result;
  result.lifecyclePassed = !!(result.cleanSave && lifecycle?.leave.passed && lifecycle.stale.passed && lifecycle.expiry.passed);
  result.stockCapObserved = !!(options.limit===stockTargetLimit && result.expectedStockExclusions && coverage?.maxPublished === stockTargetLimit &&
    coverage.neverPublished.length === result.expectedStockExclusions);
  if (options['peer-light'] && result.samples?.steady) {
    const illuminated = result.samples.steady.map(sample=>({...sample,
      worker:sample.worker?.filter(row=>row.light) ?? null}));
    result.light = summarizeCoverage(plan, illuminated);
  }
  result.passed = !result.error && result.lifecyclePassed && coverage?.fullCoverage === true &&
    (!options['peer-light'] || result.light?.fullCoverage === true);
  return result;
}

function configuration() {
  const { values } = parseArgs({ options: { 'peer-light': {type:'boolean'}, live: { type: 'boolean' }, help: { type: 'boolean' },
    source: { type: 'string' }, root: { type: 'string' }, geometry: { type: 'string' }, spawn: { type: 'string' },
    limit: { type: 'string', default: '8' }, counts: { type: 'string', default: '8,16,32' }, spacing: { type: 'string', default: '20' },
    'steady-ms': { type: 'string', default: '12000' } } });
  if (values.help) return;
  if (!values.live || !values.source || !values.root || !values.geometry || !values.spawn) throw Error(usage);
  if (process.platform !== 'win32') throw Error('The native Anomaly DX11 worker probe requires Windows');
  const counts = parseCounts(values.counts);
  values.limit=Number(values.limit);
  if (!Number.isInteger(values.limit) || values.limit<1 || values.limit>32) throw Error('Invalid target limit');
  const steadyMs = Number(values['steady-ms']);
  if (!Number.isInteger(steadyMs) || steadyMs < 8000 || steadyMs > 60000) throw Error('Use 8000–60000 --steady-ms');
  const source = realpathSync(values.source);
  const root = resolve(values.root);
  const parent = realpathSync(dirname(root));
  const canonicalRoot = join(parent, basename(root));
  const fromSource = relative(source, canonicalRoot);
  if (!fromSource || (!isAbsolute(fromSource) && fromSource !== '..' && !fromSource.startsWith('..' + sep)))
    throw Error('Place the new run directory outside the disposable source Game');
  if (lstatSync(join(source, '.zonem-host.lock'), { throwIfNoEntry: false }))
    throw Error('The source worker is locked. Supply a stopped disposable Game');
  return { ...values, source, root: canonicalRoot, counts, steadyMs, spacing: Number(values.spacing) };
}

async function main() {
  const options = configuration();
  if (!options) return console.log(usage);
  const geometry = loadGeometry(options.geometry, level);
  const crossTable = loadLevelCrossTable(options.spawn, level);
  const plan = planTargets(geometry, Math.max(...options.counts), options.spacing, crossTable);
  mkdirSync(options.root);
  // Only the probe's own disposable worker children inherit these flags.
  process.env.ZONEM_WORKER_ACTIVE_OBJECTS = '0';
  process.env.ZONEM_WORKER_PEER_SCHEDULE = '0';
  process.env.ZONEM_SHOW_WORKER = '0';
  const stop = new AbortController();
  const interrupt = () => stop.abort(Error('Probe interrupted'));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const runs = [];
  try {
    for (const count of options.counts) {
      if (stop.signal.aborted) break;
      console.log(`Sampling ${count} peers in a fresh Cordon worker`);
      const result = await runSize(options, plan.slice(0, count), stop.signal);
      runs.push(result);
      console.log(`${count} peers: ${result.coverage?.maxPublished ?? 0} published, ` +
        `${result.coverage?.maxReady ?? 0} native ready together, ${result.passed ? 'passed' : 'coverage not verified'}` +
        (result.stockCapObserved ? ` (${result.expectedStockExclusions} excluded by stock publication)` : ''));
    }
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    const passed = runs.length === options.counts.length && runs.every((run) => run.passed);
    writeFileSync(join(options.root, 'target-capacity.json'), JSON.stringify({ limit:options.limit, counts: options.counts,
      spacing: options.spacing, steadyMs: options.steadyMs, interrupted: stop.signal.aborted, passed, runs }, null, 2) + '\n',
    { flag: 'wx' });
    if (!passed) process.exitCode = 1;
  }
}

if (import.meta.main) {
  try { await main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
