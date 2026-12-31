import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { provisionWorker, recoverWorkerSave, startWorker } from '../dedicated/worker.mjs';
import { renderProgressionProbe } from './progression-probe.mjs';
import { renderProgressionWorker, withoutStartupAutosave } from './progression-worker.mjs';

const level = 'l01_escape';
const taskId = 'task_fanat_training_1';
const usage = 'Usage: node harness/progression-recovery.mjs <source Game> <new run directory> --live';
const stockScript = new URL('../.local/unpacker/scripts/scripts/itms_manager.script', import.meta.url);
const armFile = 'progression-worker-arm.txt';
const auditFile = 'progression-recovery-audit.txt';
const firstFile = 'progression-recovery-first.txt';
const currentFile = 'progression-recovery-out.txt';
const effectNames = ['info', 'received', 'companion', 'task', 'ammo'];
const auditEvents = new Set(['watch', 'error', ...effectNames]);
const nativeStates = new Set(['missing', 'inactive', 'in_progress']);
const statuses = new Set(['normal', 'selected', 'completed', 'fail']);
const validRun = (value) => typeof value === 'string' && value.length === 32 && !/[^0-9a-f]/.test(value);
const validEpoch = (value) => typeof value === 'string' && value.length === 29 && !/[^0-9]/.test(value);
const validMode = (mode) => mode === 'accept' || mode === 'restore';

function integer(value, min, max = Number.MAX_SAFE_INTEGER) {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value ?? '')) return;
  const number = Number(value);
  if (Number.isSafeInteger(number) && number >= min && number <= max) return number;
}

function requireEvidence(passed, message) {
  if (!passed) throw Error(message);
}

export function renderProgressionRecoveryProbe(run, mode) {
  if (!validRun(run) || !validMode(mode)) throw new TypeError('Expected a recovery run ID and mode');
  return readFileSync(new URL('./progression-recovery.script', import.meta.url), 'utf8')
    .replace('__RECOVERY_RUN__', run).replace('__RECOVERY_MODE__', mode);
}

export function parseProgressionObservation(text, { run, bootEpoch, mode }) {
  if (!validRun(run) || !validEpoch(bootEpoch) || !validMode(mode)) throw new TypeError('Invalid expected recovery boot');
  if (typeof text !== 'string' || text.length > 1024 || !text.endsWith('\nEND\n')) return;
  const line = text.slice(0, -5);
  if (/[\r\n]/.test(line)) return;
  const fields = line.split(' ');
  const [version, nonce, epoch, seq, source, map, id, native, present, active, lua, status, stage,
    started, artefact, returned, giverDied, ...counters] = fields;
  const sequence = integer(seq, 1);
  const stageNumber = stage === '-' ? null : integer(stage, 0, 255);
  if (version !== 'progression-recovery-v1' || nonce !== run || epoch !== bootEpoch || source !== mode ||
    map !== level || id !== taskId || !sequence || !nativeStates.has(native) ||
    ![present, active, lua, started, artefact, returned, giverDied].every((bit) => bit === '0' || bit === '1') ||
    (present === '0') !== (native === 'missing') || (active === '1' && native !== 'in_progress') ||
    (lua === '0' ? status !== '-' || stageNumber !== null : !statuses.has(status) || !Number.isInteger(stageNumber)) ||
    counters.length !== effectNames.length || counters.some((value) => integer(value, 0, 1024) === undefined)) return;
  return {
    version: 1, run, bootEpoch, sequence, mode, level: map,
    task: { id, native, present: present === '1', active: active === '1', luaPresent: lua === '1',
      status: status === '-' ? null : status, stage: stageNumber,
      info: { started: started === '1', artefact: artefact === '1', returned: returned === '1', giverDied: giverDied === '1' } },
    effects: Object.fromEntries(effectNames.map((name, index) => [name, Number(counters[index])])),
  };
}

export function verifyProgressionAudit(text, { run, bootEpoch, mode }) {
  requireEvidence(typeof text === 'string' && text.length <= 16384 && text.endsWith('\n'), 'Missing or incomplete progression audit');
  requireEvidence(validRun(run) && validEpoch(bootEpoch) && validMode(mode), 'Invalid expected recovery boot');
  const prefix = `progression-recovery-audit-v1 ${run} ${bootEpoch} ${mode} `;
  const events = text.slice(0, -1).split('\n').map((line) => {
    const event = line.startsWith(prefix) ? line.slice(prefix.length) : undefined;
    requireEvidence(auditEvents.has(event) && event !== 'error', 'Invalid progression callback audit');
    return event;
  });
  let installers = 0;
  while (events[installers] === 'watch') installers++;
  const actions = events.slice(installers);
  const expected = mode === 'accept' ? effectNames : [];
  requireEvidence(installers > 0 && actions.length === expected.length &&
    actions.every((action, index) => action === expected[index]), 'Unexpected Fanatic dialogue side effects');
  return { installers, actions };
}

const noEffects = (observation) => effectNames.every((name) => observation.effects[name] === 0);
const acceptedOnce = (observation) => effectNames.every((name) => observation.effects[name] === 1);
const noAdvance = ({ artefact, returned, giverDied }) => !artefact && !returned && !giverDied;

function accepted(task) {
  return task.native === 'in_progress' && task.present && task.active && task.luaPresent && task.status === 'selected' &&
    task.stage === 0 && task.info.started && noAdvance(task.info);
}

function missing(observation) {
  const { task } = observation;
  return observation.sequence === 1 && task.native === 'missing' && !task.present && !task.active && !task.luaPresent &&
    task.status === null && task.stage === null && !task.info.started && noAdvance(task.info) && noEffects(observation);
}

function optionalFile(path, limit = 1024) {
  try {
    const stat = lstatSync(path);
    requireEvidence(stat.isFile() && stat.size <= limit, `Unexpected recovery mailbox: ${path}`);
    const value = readFileSync(path, 'utf8');
    if (value.length <= limit) return value;
  } catch (error) {
    if (!['ENOENT', 'EACCES', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
  }
}

async function observation(host, expected, file, { timeoutMs, signal, after = 0, match = () => true }) {
  const deadline = performance.now() + timeoutMs;
  do {
    signal.throwIfAborted();
    requireEvidence(host.child.exitCode === null && host.child.signalCode === null, 'Native recovery worker exited before observation');
    requireEvidence(!optionalFile(join(host.dir, 'worker-error.txt'), 4096), 'Native worker reported an error');
    const audit = optionalFile(join(host.dir, auditFile), 16384);
    requireEvidence(!audit?.includes(' error\n'), 'Progression observer could not read an exact stock task state');
    const frame = optionalFile(join(host.dir, file));
    if (frame?.endsWith('\nEND\n')) {
      const parsed = parseProgressionObservation(frame, expected);
      requireEvidence(parsed, 'Invalid authoritative progression observation');
      if (parsed.sequence > after && match(parsed)) return parsed;
    }
    await delay(50, undefined, { signal });
  } while (performance.now() < deadline);
  throw Error(`Timed out waiting for a ${expected.mode} progression observation (${file})`);
}

export async function runProgressionRecovery({ source, destination, live }, {
  provision = provisionWorker, start = startWorker, recover = recoverWorkerSave, timeoutMs = 90_000,
  signal = new AbortController().signal,
} = {}) {
  if (live !== true || !source || !destination) throw Error(usage);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw Error('Invalid recovery observation timeout');
  signal = AbortSignal.any([signal, AbortSignal.timeout(480000)]);
  signal.throwIfAborted();
  source = realpathSync(source);
  const requested = resolve(destination);
  const root = join(realpathSync(dirname(requested)), basename(requested));
  const suffix = relative(source, root);
  requireEvidence(suffix && (isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + sep)),
    'Choose a new disposable run directory outside the source Game');
  const overlay = withoutStartupAutosave(readFileSync(stockScript));
  mkdirSync(root);
  const run = randomUUID().replaceAll('-', '');
  const report = { passed: false, run, task: taskId };
  const hosts = new Map();
  let failure;

  function install(worker, mode) {
    const scripts = join(worker, 'gamedata', 'scripts');
    const mail = join(worker, 'appdata', 'zonem');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(mail, { recursive: true });
    writeFileSync(join(scripts, 'zonem_progression_recovery_probe.script'), renderProgressionRecoveryProbe(run, mode), { flag: 'wx' });
    if (mode === 'accept') {
      const driver = renderProgressionWorker(run);
      const guard = 'if not zonem_progression_probe.fresh_baseline_observed()';
      requireEvidence(driver.split(guard).length === 2, 'The stock acceptance driver guard changed');
      writeFileSync(join(scripts, 'zonem_progression_probe.script'), renderProgressionProbe(run), { flag: 'wx' });
      writeFileSync(join(scripts, 'zonem_progression_worker.script'), driver.replace(guard,
        'if not zonem_progression_recovery_probe.baseline_ready() or not zonem_progression_probe.fresh_baseline_observed()'), { flag: 'wx' });
      writeFileSync(join(scripts, 'itms_manager.script'), overlay, { flag: 'wx' });
      writeFileSync(join(mail, armFile), run + '\n', { flag: 'wx' });
    }
  }

  async function boot(worker, mode) {
    signal.throwIfAborted();
    const host = await start(worker, { level, persist: true });
    hosts.set(host, worker);
    const raw = optionalFile(join(host.dir, 'worker-epoch.txt'), 30);
    const bootEpoch = raw?.slice(0, -1);
    requireEvidence(validEpoch(bootEpoch) && raw === bootEpoch + '\n', 'Missing worker epoch');
    return { host, expected: { run, bootEpoch, mode } };
  }

  async function stop(host) {
    const worker = hosts.get(host);
    await host.stop();
    hosts.delete(host);
    requireEvidence(host.child.exitCode === 0 && host.child.signalCode === null &&
      !lstatSync(join(worker, '.zonem-host.lock'), { throwIfNoEntry: false }), 'Expected a clean recovery worker exit');
  }

  try {
    const original = provision(source, join(root, 'accept-worker'));
    const replacement = provision(source, join(root, 'restore-worker'));
    install(original, 'accept');
    const first = await boot(original, 'accept');
    const options = { signal, timeoutMs };
    report.baseline = await observation(first.host, first.expected, firstFile, options);
    requireEvidence(missing(report.baseline), 'Acceptance worker did not start with a clean Fanatic task');
    report.accepted = await observation(first.host, first.expected, currentFile, {
      ...options, after: report.baseline.sequence, match: (row) => {
        const receipt = optionalFile(join(first.host.dir, 'progression-worker-result.txt'));
        if (receipt?.endsWith('\n')) requireEvidence(receipt === `${run} accepted\n`, 'The stock acceptance driver failed');
        return receipt === `${run} accepted\n` && accepted(row.task) && acceptedOnce(row);
      },
    });

    const snapshot = await first.host.snapshot();
    requireEvidence(optionalFile(join(first.host.dir, 'worker-snapshot-saved.txt')) === `${snapshot.stem} marshal\n`,
      'Fanatic checkpoint must contain its native save and Marshal companion');
    report.checkpointObservation = await observation(first.host, first.expected, currentFile, {
      ...options, after: report.accepted.sequence,
    });
    requireEvidence(accepted(report.checkpointObservation.task) && acceptedOnce(report.checkpointObservation),
      'Fanatic task changed during the checkpoint');
    const retained = await recover(original, replacement, { level });
    requireEvidence(retained.stem === snapshot.stem, 'The replacement did not receive the exact accepted checkpoint');
    report.checkpoint = retained.stem;
    await stop(first.host);
    report.acceptAudit = verifyProgressionAudit(optionalFile(join(first.host.dir, auditFile), 16384), first.expected);

    install(replacement, 'restore');
    const restored = await boot(replacement, 'restore');
    requireEvidence(restored.host.child !== first.host.child && restored.expected.bootEpoch !== first.expected.bootEpoch,
      'The checkpoint must be loaded by a separate worker boot');
    report.restored = await observation(restored.host, restored.expected, firstFile, options);
    const same = (row) => JSON.stringify(row.task) === JSON.stringify(report.accepted.task) && noEffects(row);
    requireEvidence(report.restored.sequence === 1 && same(report.restored), 'First restored task differs from the accepted state');
    report.restoredAdvancing = await observation(restored.host, restored.expected, currentFile, {
      ...options, after: report.restored.sequence,
    });
    requireEvidence(same(report.restoredAdvancing), 'Task state or dialogue actions changed after restore');
    await stop(restored.host);
    report.restoreAudit = verifyProgressionAudit(optionalFile(join(restored.host.dir, auditFile), 16384), restored.expected);
    report.passed = true;
    return report;
  } catch (error) {
    failure = error;
    report.error = error.message;
    throw error;
  } finally {
    const shutdown = await Promise.allSettled([...hosts.keys()].map(stop));
    const errors = shutdown.filter((result) => result.status === 'rejected').map((result) => result.reason.message);
    if (errors.length) report.shutdownErrors = errors;
    writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    if (!failure && errors.length) throw Error(errors.join('\n'));
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ options: { live: { type: 'boolean' } }, allowPositionals: true });
  if (positionals.length !== 2 || !values.live) throw Error(usage);
  if (process.platform !== 'win32') throw Error('Native progression recovery requires Windows');
  const cancel = new AbortController();
  const abort = () => cancel.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    const report = await runProgressionRecovery({ source: positionals[0], destination: positionals[1], live: true },
      { signal: cancel.signal });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
