import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { readGatedPortalBatch } from './portal-gated-batch-plan.mjs';
import { trackGatedPortalBatch } from './portal-gated-batch-trace.mjs';
import { stageGatedPortalBatch } from './portal-gated-batch.mjs';

const routeIds = ['esc_space_restrictor_to_darkscape_1', 'ds_space_restrictor_to_escape'];
const stamp = /^[0-9a-f]{32}$/;
const src = new URL('./portal-gated-drive.script', import.meta.url);
const mailbox = (dir, name) => join(dir, `portal-drive-${name}.txt`);
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

export function renderGatedPortalDriver(manifest) {
  const { tag, plan } = manifest;
  if (!stamp.test(tag)) throw Error('Invalid portal run tag');
  if (Array.isArray(manifest.requested)) {
    const targets = plan.legs.filter(leg => leg.target).map(leg => leg.id);
    if (!targets.length || (manifest.requested.length && (targets.length !== manifest.requested.length ||
        targets.some((id,i) => id !== manifest.requested[i])))) throw Error('Stock itinerary does not match requested directions');
    if (plan.version !== 1 || plan.start !== 'l01_escape' || !plan.legs.length || plan.legs.length > 256 ||
        plan.legs.at(-1).to !== plan.start || plan.legs.some((leg, i) =>
          leg.step !== i+1 || leg.from !== (i ? plan.legs[i-1].to : plan.start) || leg.from === leg.to))
      throw Error('Expected a continuous audited stock round trip from Cordon');
  } else if (plan.legs.length !== 2 || plan.legs.some((leg, index) => leg.id !== routeIds[index])) {
    throw Error('The native driver requires the staged two-leg stock Darkscape round trip');
  }
  const known = plan.knownFactions;
  const map = (names) => `{ ${names.map((name) => {
    if (!/^[a-z0-9_]{1,128}$/.test(name)) throw Error('Invalid stock route token');
    return `["${name}"] = true`;
  }).join(', ')} }`;
  const point = ({ x, y, z }) => {
    if (![x, y, z].every((n) => Number.isFinite(n) && Math.abs(n) <= 100000)) throw Error('Invalid stock approach position');
    return `{${[x, y, z].join(', ')}}`;
  };
  const routes = plan.legs.map((leg) => {
    const { id, from, to, changer, path } = leg;
    if (![id, from, to, changer, path].every((name) => /^[a-z0-9_]{1,128}$/.test(name))) throw Error('Invalid stock route token');
    return `    { id = "${id}", from = "${from}", to = "${to}", changer = "${changer}", path = "${path}", ` +
      `trigger = ${point(leg.trigger)}, handoff = ${point(leg.handoff)}, known = ${map(known)}, groups = ${map(leg.gate.groups)}` +
      `${leg.gate.paid ? ', paid = true' : ''} },`;
  }).join('\n');
  return readFileSync(src, 'utf8').replace('__DRIVE_TAG__', tag).replace('__DRIVE_ROUTES__', `{\n${routes}\n}`);
}

function safeRead(path, limit = 512) {
  try {
    const info = entry(path);
    if (!info) return;
    if (!info.isFile() || info.size > limit) throw Error(`Unexpected driver mailbox at ${path}`);
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
  }
}

function traceTail(path, tracker) {
  let consumed = 0;
  return () => {
    const text = safeRead(path, 512 * 1024);
    if (text === undefined) return;
    if (text.length < consumed) throw Error('Native observer trace was truncated');
    const end = text.lastIndexOf('\n') + 1;
    if (end <= consumed) return;
    for (const line of text.slice(consumed, end - 1).split('\n')) tracker.ingest(line);
    consumed = end;
  };
}

function arm(path, data) {
  const next = `${path}.new`;
  writeFileSync(next, data, { flag: 'wx' });
  renameSync(next, path);
}

async function runLeg(host, leg, tracker, readTrace, tag, timeoutMs, signal) {
  arm(mailbox(host.dir, 'arm'), `${tag} ${leg.step}\n`);
  const before = performance.now();
  while (tracker.current?.step === leg.step) {
    signal.throwIfAborted();
    if (host.child.exitCode !== null || host.child.signalCode !== null) throw Error(`Native worker exited on ${leg.id}`);
    const error = safeRead(mailbox(host.dir, 'error'));
    if (entry(join(host.dir, 'worker-error.txt'))) throw Error('Native worker reported an error');
    if (error?.startsWith(tag + ' ')) throw Error(error.trim().slice(tag.length + 1));
    readTrace();
    if (tracker.current?.step === leg.step && performance.now() - before >= timeoutMs) {
      throw Error(`Timed out waiting for ${tracker.phase} on ${leg.id}`);
    }
    if (tracker.current?.step === leg.step) await delay(200, undefined, { signal });
  }
  const result = tracker.report();
  if (result.error) throw Error(result.error);
  const approach = safeRead(mailbox(host.dir, `approach-${leg.step}`)) === tag + '\n';
  const entered = safeRead(mailbox(host.dir, `enter-${leg.step}`)) === tag + '\n';
  if (!approach || !entered) throw Error(`Missing driver approach or key receipt on ${leg.id}`);
  return { id: leg.id, approach, entered, elapsedMs: Math.round(performance.now() - before) };
}

export async function runNative(source, work, plan, timeoutMs, requested, purchase, freshStart) {
  if (purchase && freshStart) throw Error('Choose a purchase rehearsal or a fresh-start rehearsal');
  source = realpathSync(source);
  const location = resolve(work);
  work = join(realpathSync(dirname(location)), relative(dirname(location), location));
  const child = relative(source, work);
  if (parse(source).root.toLowerCase() !== 'e:\\' || parse(work).root.toLowerCase() !== 'e:\\' ||
      !child || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`))) {
    throw Error('Use an E: source and a new E: work folder outside that source game');
  }
  mkdirSync(work);
  const report = { version: 1, ok: false, actions: [] };
  const control = new AbortController();
  const cancel = () => control.abort(Error('Native portal drive interrupted'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  let host, tracker, worker, tag;
  try {
    const stage = join(work, 'stage');
    const manifest = stageGatedPortalBatch(stage, plan, requested);
    tag = manifest.tag;
    tracker = trackGatedPortalBatch(plan, tag, purchase);
    worker = provisionWorker(source, join(work, 'worker'));
    await purchase?.stage({ worker, tag });
    await freshStart?.stage({ worker, tag });
    const scripts = join(worker, 'gamedata', 'scripts');
    const dir = join(worker, 'appdata', 'zonem');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(dir, { recursive: true });
    const observer = 'zonem_portal_gated_batch.script';
    copyFileSync(join(stage, 'gamedata', 'scripts', observer), join(scripts, observer), constants.COPYFILE_EXCL);
    writeFileSync(join(scripts, 'zonem_portal_gated_drive.script'), renderGatedPortalDriver(manifest), { flag: 'wx' });
    control.signal.throwIfAborted();
    host = freshStart ? await freshStart.start({ worker, tag, control }) : await startWorker(worker, { persist: !!purchase });
    report.pid = host.child.pid;
    report.trace = join(host.dir, `portal-gated-${tag}.txt`);
    const readTrace = traceTail(report.trace, tracker);
    if (purchase) report.purchase = await purchase.run({ host, tag, signal: control.signal });
    if (freshStart) report.creation = await freshStart.ready({ host, tag, signal: control.signal });
    for (const leg of plan.legs) {
      console.error(`Checking stock portal ${leg.id}`);
      report.actions.push(await runLeg(host, leg, tracker, readTrace, tag, timeoutMs, control.signal));
    }
    report.ok = tracker.report().ok && report.actions.length === plan.legs.length;
    if (report.ok && freshStart) report.checkpoint = await freshStart.finish({ host, tag, evidence: tracker.report(), signal: control.signal });
  } catch (error) {
    report.ok = false;
    report.error = error.message;
    tracker?.abort(error.message);
  } finally {
    report.evidence = tracker?.report();
    if (host) {
      try { if (!freshStart && (!purchase || !report.ok)) writeFileSync(mailbox(host.dir, 'quit'), tag + '\n', { flag: 'wx' }); }
      catch (error) { report.quitError = error.message; }
      try {
        await host.stop();
        report.stop = { code: host.child.exitCode, signal: host.child.signalCode, lockReleased: !entry(join(worker, '.zonem-host.lock')) };
        if (report.stop.code !== 0 || report.stop.signal || !report.stop.lockReleased) throw Error('Unclean native worker shutdown');
      } catch (error) {
        report.ok = false;
        report.stopError = error.message;
      }
    }
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    writeFileSync(join(work, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(join(work, 'report.json'));
  return report;
}

if (import.meta.main) {
  const local = fileURLToPath(new URL('../.local/', import.meta.url));
  try {
    const { values } = parseArgs({ options: {
      target: { type: 'string', multiple: true }, batch: { type: 'boolean' }, live: { type: 'boolean' }, source: { type: 'string' }, work: { type: 'string' },
      audit: { type: 'string', default: join(local, 'portal-batch', 'combined-coverage.json') },
      'portal-dir': { type: 'string', default: join(local, 'mapdata8') }, unpacker: { type: 'string', default: join(local, 'unpacker') },
      'timeout-ms': { type: 'string', default: '120000' },
    } });
    const timeoutMs = Number(values['timeout-ms']);
    if (values.live && (process.platform !== 'win32' || !values.source || !values.work || !Number.isInteger(timeoutMs) ||
        timeoutMs < 10000 || timeoutMs > 180000)) throw Error('Live mode requires Windows, --source GAME, --work NEW_DIR and valid timeout');
    if (values.batch && values.target) throw Error('Choose either --batch or named --target directions');
    const requested = values.batch ? [] : values.target ?? routeIds;
    const plan = readGatedPortalBatch({ audit: values.audit, portalDir: values['portal-dir'], unpacker: values.unpacker, requested });
    if (values.live) {
      const report = await runNative(values.source, values.work, plan, timeoutMs, requested);
      if (!report.ok) process.exitCode = 1;
    }
    else console.log(JSON.stringify(plan, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
