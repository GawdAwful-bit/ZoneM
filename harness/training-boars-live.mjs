import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { provisionWorker, recoverWorkerSave, startWorker } from '../dedicated/worker.mjs';
import { openWorld } from '../src/persistence.mjs';
import { openTraining } from '../src/training.mjs';
import { cordonSpawn } from '../src/world.mjs';
import { parseProgressionObservation, renderProgressionRecoveryProbe, verifyProgressionAudit } from './progression-recovery.mjs';
import { parseTrainingBoarsObservation, renderTrainingBoarsProbe } from './training-boars.mjs';
import { entry, physicalDirectory, requireEvidence as check } from './task-display-source.mjs';

const level = 'l01_escape';
const task = 'task_fanat_training_1';
const usage = 'Use --live --source STOPPED_DISPOSABLE_GAME --root NEW_DIRECTORY [--unattended] [--wait-seconds 240]';
const auditName = 'training-boars-live-audit.txt';
const statusName = 'training-boars-live-status.txt';
const nonce = () => randomUUID().replaceAll('-', '');
const dialogPath = join('gamedata', 'configs', 'gameplay', 'dialogs_escape.xml');
const stockDialogPath = new URL('../.local/unpacker/config/configs/gameplay/dialogs_escape.xml', import.meta.url);
const windowHelper = fileURLToPath(new URL('../dedicated/WorkerWindow.exe', import.meta.url));
const stockDialogSha256 = '329b2c2306cdd8b57880fd4e4c00d3394ef70fee47d6ef9ebb0fe0f2b4b65191';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function renderBoarsLiveDriver(run, mode, unattended = false) {
  check(typeof run === 'string' && /^[a-f0-9]{32}$/.test(run) && ['accept', 'progress'].includes(mode),
    'Invalid boars live driver scope');
  return readFileSync(new URL('./training-boars-live.script', import.meta.url), 'utf8')
    .replace('__BOARS_LIVE_RUN__', run).replace('__BOARS_LIVE_MODE__', mode)
    .replace('__BOARS_LIVE_UNATTENDED__', unattended === true ? 'true' : 'false');
}

// These presentation changes make one reply eligible for the engine's own
// auto-advance. The selected graph path, native predicates and effects stay stock.
export function renderUnattendedDialogs(stock, mode) {
  check(Buffer.isBuffer(stock) && sha256(stock) === stockDialogSha256, 'Unattended stock dialogue SHA-256 mismatch');
  check(mode === 'accept' || mode === 'progress', 'Invalid unattended dialogue phase');
  const id = mode === 'accept' ? 'fanat_training_start' : 'fanat_training_boars_death';
  const opening = `<dialog id="${id}">`;
  const text = stock.toString('latin1');
  const offset = text.indexOf(opening), end = text.indexOf('</dialog>', offset);
  check(offset >= 0 && end > offset && text.indexOf(opening, offset + 1) < 0, 'Pinned dialogue block is missing or ambiguous');
  let section = text.slice(offset, end);
  const substitute = (from, to) => {
    check(section.split(from).length === 2, 'Pinned dialogue layout changed at ' + from);
    section = section.replace(from, to);
  };
  substitute(opening, `<dialog id="${id}" priority="1">`);
  substitute(`<text>${id}_1</text>`, '<text></text>');
  if (mode === 'accept') substitute('<next>2</next>', '');
  return Buffer.from(text.slice(0, offset) + section + text.slice(end), 'latin1');
}

export function renderNativeAcceptanceObserver(run) {
  // Native phrase transfer reaches the actor info callback directly. The
  // existing acceptance schema has two slots for script dispatch and receipt.
  const source = renderProgressionRecoveryProbe(run, 'accept');
  const watcher = "    watch(_G, 'give_info', 'info', function(info) return info == start_info end)\n";
  const receive = "if info == start_info then effect('received') end";
  check(source.replaceAll('\r\n', '\n').split(watcher).length === 2 && source.split(receive).length === 2,
    'The stock acceptance observer changed');
  return source.replaceAll('\r\n', '\n').replace(watcher, '')
    .replace(receive, "if info == start_info then effect('info'); effect('received') end");
}

function boundedText(path, limit = 4096) {
  try {
    const stat = entry(path);
    if (!stat) return;
    check(stat.isFile() && stat.nlink === 1 && stat.size <= limit, 'Unexpected private mailbox: ' + basename(path));
    const text = readFileSync(path, 'utf8');
    check(text.length <= limit, 'Oversized private mailbox: ' + basename(path));
    return text;
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
}

export function parseBoarsLiveAudit(text, { run, epoch, mode }) {
  if (!text?.endsWith('\n')) return;
  const prefix = `${run} ${epoch} `;
  const events = text.slice(0, -1).split('\n').map(line => {
    const parts = line.slice(prefix.length).split(' ');
    check(line.startsWith(prefix) && parts.length === 2, 'Invalid boars live audit scope');
    return { event: parts[0], detail: parts[1] };
  });
  check(events[0]?.event === 'ready' && events[0].detail === mode, 'Invalid boars live audit startup');
  const nativeId = value => /^\d{1,5}$/.test(value) && Number(value) < 65535;
  let roster = null, acceptNpc = null, returnNpc = null, rebound = false;
  const deaths = [], placements = [];
  const flow = events.filter(({ event, detail }, i) => {
    if (event === 'rebind') {
      check(i === 1 && mode === 'accept' && detail === 'startup', 'Unexpected native driver rebind');
      rebound = true;
      return false;
    }
    if (event !== 'place') return true;
    const match = /^(accept|hunt|return),(\d{1,5}),(\d{1,10})$/.exec(detail);
    check(match && (mode === 'accept') === (match[1] === 'accept') && nativeId(match[2]) &&
      Number(match[3]) < 4294967295, 'Invalid unattended placement evidence');
    placements.push({ phase: match[1], id: Number(match[2]), vertex: Number(match[3]) });
    return false;
  });
  for (const [i, { event, detail }] of flow.entries()) {
    if (i === 0) continue;
    if (event === 'refused') throw Error('Native driver refused ' + detail);
    if (mode === 'accept' && i === 1 && event === 'dispatch' && detail === 'accept') continue;
    else if (mode === 'accept' && i === 2 && event === 'accept' && nativeId(detail)) acceptNpc = Number(detail);
    else if (mode === 'accept' && i === 3 && event === 'accept-closed' && detail === 'ok') continue;
    else if (mode === 'progress' && i === 1 && event === 'hunt') {
      const ids = detail.split(',');
      check(ids.length === 4 && ids.every(nativeId) && new Set(ids.map(Number)).size === 4, 'Unexpected native boar roster IDs');
      roster = { squad: Number(ids[0]), members: ids.slice(1).map(Number) };
    } else if (roster && i >= 2 && i <= 4 && event === 'death' && nativeId(detail)) {
      const id = Number(detail);
      check(roster.members.includes(id) && !deaths.includes(id), 'Unexpected or repeated native boar death');
      deaths.push(id);
    } else if (roster && i === 5 && event === 'dispatch' && detail === 'return') continue;
    else if (roster && i === 6 && event === 'return' && nativeId(detail)) returnNpc = Number(detail);
    else if (roster && i === 7 && event === 'return-closed' && detail === 'ok') continue;
    else throw Error('Unexpected native boars live event ' + event);
  }
  return { events, roster, deaths, placements, acceptNpc, returnNpc, rebound, closed: flow.at(-1).event.endsWith('-closed') };
}

export function parseBoarsLiveStatus(text, { run, epoch, mode }) {
  if (!text?.endsWith('\nEND\n')) return;
  const [version, statusRun, statusEpoch, statusMode, generation, ticks, reason, phase, ...values] = text.slice(0, -5).split(' ');
  const fields = ['actor', 'precache', 'story', 'storyLive', 'entity', 'gameVertex', 'levelVertex',
    'checkedVertex', 'distanceCm', 'squad', 'membersInRange'];
  check(version === 'boars-driver-v1' && statusRun === run && statusEpoch === epoch && statusMode === mode &&
    /^[012]$/.test(generation) && /^\d{1,9}$/.test(ticks) &&
    /^[a-z][a-z-]{0,63}$/.test(reason) && ['accept', 'hunt', 'return', '-'].includes(phase) &&
    values.length === fields.length && values.every(value => value === '-' ||
      (/^\d{1,10}$/.test(value) && Number(value) <= 4294967295)), 'Invalid native driver diagnostic');
  return { generation: Number(generation), ticks: Number(ticks), reason, phase: phase === '-' ? null : phase,
    ...Object.fromEntries(fields.map((key, i) => [key, values[i] === '-' ? null : Number(values[i])])) };
}

function progressionFrame(dir, name, expected) {
  const text = boundedText(join(dir, name), 1024);
  if (text?.endsWith('\nEND\n')) {
    const row = parseProgressionObservation(text, expected);
    check(row, 'Invalid progression checkpoint evidence in ' + name);
    return row;
  }
}

function cleanBase(source) {
  for (const name of ['.zonem-host', '.zonem-host.lock', 'appdata/zonem', 'gamedata/configs/axr_options.ltx.zonem-backup'])
    check(!entry(join(source, name)), 'Use a stopped clean disposable Game, found ' + name);
}

export async function runTrainingBoarsLive({ source, root, live, unattended = false, stockDialogs = stockDialogPath,
  engineSha256, waitSeconds = 240 }, {
  provision = provisionWorker, start = startWorker, recover = recoverWorkerSave, notify = console.log,
  pause = delay, signal = new AbortController().signal,
} = {}) {
  check(live === true && source && root, usage);
  check(Number.isSafeInteger(waitSeconds) && waitSeconds > 0 && waitSeconds <= 900, 'Wait must be 1 to 900 seconds per phase');
  signal.throwIfAborted();
  source = physicalDirectory(source);
  const requested = resolve(root);
  root = join(realpathSync(dirname(requested)), basename(requested));
  const suffix = relative(source, root);
  check(suffix && (isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + sep)), 'Run output must be outside the source Game');
  cleanBase(source);
  mkdirSync(root);

  const reportPath = join(root, 'training-boars-live-report.json');
  const report = { passed: false, phase: 'prepare', unattended, run: nonce(), shutdown: [] };
  const { run } = report;
  let db, host, worker, expected, failure, reopened, overlays;

  function install(destination, mode) {
    const scripts = join(destination, 'gamedata', 'scripts');
    mkdirSync(scripts, { recursive: true });
    const add = (name, body) => writeFileSync(join(scripts, `zonem_${name}.script`), body, { flag: 'wx' });
    add('training_boars_live', renderBoarsLiveDriver(run, mode, unattended));
    add('progression_recovery_probe', mode === 'accept'
      ? renderNativeAcceptanceObserver(run) : renderProgressionRecoveryProbe(run, 'restore'));
    if (mode === 'progress') add('training_boars', renderTrainingBoarsProbe(run));
    if (overlays) {
      const xml = join(destination, dialogPath);
      mkdirSync(dirname(xml), { recursive: true });
      writeFileSync(xml, overlays[mode], { flag: 'wx' });
    }
  }

  function audit() {
    const raw = boundedText(join(host.dir, auditName));
    if (raw) report[expected.mode + 'AuditText'] = raw;
    const observation = parseBoarsLiveAudit(raw, expected);
    if (observation) report[expected.mode + 'Audit'] = observation;
    return observation;
  }

  async function wait(phase, predicate) {
    report.phase = phase;
    const deadline = performance.now() + waitSeconds * 1000;
    let status;
    do {
      signal.throwIfAborted();
      check(host.child.exitCode === null && host.child.signalCode === null, 'Worker exited during ' + phase);
      const error = boundedText(join(host.dir, 'worker-error.txt'));
      check(!error, 'Worker reported an error during ' + phase + (error ? ' ' + error.trim() : ''));
      status = parseBoarsLiveStatus(boundedText(join(host.dir, statusName), 512), expected) ?? status;
      if (status) {
        report[expected.mode + 'DriverStatus'] = status;
        if (status.story !== null || status.entity !== null || status.squad !== null)
          report[expected.mode + 'DriverEntityStatus'] = status;
      }
      const survey = audit();
      const result = predicate(survey);
      if (result) return result;
      await pause(125, undefined, { signal });
    } while (performance.now() < deadline);
    throw Error('Timed out during ' + phase + (status
      ? ` (${status.reason}, Lua generation ${status.generation}, ${status.ticks} actor updates)`
      : ' (no complete driver diagnostic)'));
  }

  function arm(action) {
    signal.throwIfAborted();
    writeFileSync(join(host.dir, `training-boars-live-${action}.txt`), `${run} ${expected.epoch}\n`, { flag: 'wx' });
  }

  async function boot(directory, mode, authorize) {
    signal.throwIfAborted();
    worker = directory;
    install(directory, mode);
    expected = undefined;
    const options = { level, persist: true, authorizeBoot(descriptor) {
      const { level: map, epoch } = descriptor;
      if (expected || map !== level || typeof epoch !== 'string' || !/^\d{29}$/.test(epoch) || !authorize(epoch)) return false;
      expected = { run, epoch, mode };
      return true;
    } };
    const visibleBefore = process.env.ZONEM_SHOW_WORKER;
    if (unattended) process.env.ZONEM_SHOW_WORKER = '0';
    try {
      host = await start(directory, options);
    } finally {
      if (unattended) {
        if (visibleBefore === undefined) delete process.env.ZONEM_SHOW_WORKER;
        else process.env.ZONEM_SHOW_WORKER = visibleBefore;
      }
    }
    check(expected && boundedText(join(host.dir, 'worker-epoch.txt'), 30) === expected.epoch + '\n', 'Worker boot did not match its authorized epoch');
  }

  async function stop() {
    if (!host) return;
    const current = host;
    host = undefined;
    try {
      await current.stop();
    } finally {
      report.shutdown.push({ worker: basename(worker), code: current.child.exitCode, signal: current.child.signalCode,
        lockReleased: !entry(join(worker, '.zonem-host.lock')) });
    }
    const result = report.shutdown.at(-1);
    check(result.code === 0 && result.signal === null && result.lockReleased, 'Expected an unforced worker exit and released worker lock');
  }

  function saved(snapshot) {
    check(boundedText(join(host.dir, 'worker-snapshot-saved.txt')) === `${snapshot.stem} marshal\n`,
      'Worker did not seal the exact native snapshot and Marshal companion');
    return snapshot.stem;
  }

  try {
    if (unattended) {
      report.phase = 'pin-unattended';
      check(process.platform === 'win32' && entry(windowHelper)?.isFile(), 'Unattended mode requires the Windows worker window helper');
      check(!entry(join(source, dialogPath)), 'Unattended mode requires stock archived dialogue with no loose dialogs_escape.xml');
      const stock = readFileSync(stockDialogs);
      overlays = {
        accept: renderUnattendedDialogs(stock, 'accept'),
        progress: renderUnattendedDialogs(stock, 'progress'),
      };
      const executable = join(source, 'bin', 'AnomalyDX11.exe');
      const engine = entry(executable);
      check(engine?.isFile() && engine.size > 0 && engine.size < 128 * 1024 * 1024, 'Expected a verified disposable Monolith DX11 executable');
      const observedSha = sha256(readFileSync(executable));
      check(engineSha256 === undefined || engineSha256.toLowerCase() === observedSha, 'Unattended Monolith DX11 SHA-256 mismatch');
      report.pin = { stockDialogsSha256: stockDialogSha256, engineSha256: observedSha,
        engineHashChecked: engineSha256 !== undefined, acceptOverlaySha256: sha256(overlays.accept),
        progressOverlaySha256: sha256(overlays.progress) };
    }
    const dbPath = join(root, 'training.sqlite');
    db = new DatabaseSync(dbPath);
    const world = openWorld(db), training = openTraining(db);
    const names = ['alpha', 'bravo'];
    const [owner, other] = names.map(name => world.character(name).id);
    world.checkpoint([owner, other].map((characterId, i) => ({ characterId, pose: { id: names[i], ...cordonSpawn(i) } })));
    const workerId = nonce();
    report.identity = { worldId: world.worldId, worker: workerId, owner, other };
    const original = provision(source, join(root, 'accept-worker'));
    const replacement = provision(source, join(root, 'progress-worker'));
    let acceptance, acceptBoot;
    report.phase = 'boot-accept';
    await boot(original, 'accept', epoch => {
      acceptBoot = { run, bootEpoch: epoch, mode: 'accept' };
      const scope = { worker: workerId, characterId: owner, workerEpoch: epoch };
      acceptance = training.reserve(scope);
      return !!acceptance && !training.reserve({ ...scope, characterId: other });
    });
    report.acceptEpoch = acceptBoot.bootEpoch;
    const first = await wait('fresh-baseline', survey => survey && progressionFrame(host.dir, 'progression-recovery-first.txt', acceptBoot));
    check(first.sequence === 1 && first.task.native === 'missing' && !first.task.luaPresent &&
      !Object.values(first.task.info).some(Boolean) && !Object.values(first.effects).some(Boolean), 'Fresh worker already has Fanatic progression');
    report.baseline = first;
    notify(unattended ? 'Acceptance worker: running the pinned native Fanatic dialogue.'
      : 'Acceptance worker: approach Fanatic. When the talk window opens, accept stock training, then close the dialogue.');
    arm('accept');
    report.accepted = await wait('accept-stock-dialogue', survey => {
      if (!survey?.closed) return;
      const row = progressionFrame(host.dir, 'progression-recovery-out.txt', acceptBoot);
      if (row?.task.native === 'in_progress' && row.task.active && row.task.stage === 0 &&
          row.task.status === 'selected' && row.task.info.started && Object.values(row.effects).every(n => n === 1)) return row;
    });
    report.phase = 'save-acceptance';
    const checkpoint = saved(await host.snapshot());
    report.checkpoint = checkpoint;
    const retained = await recover(original, replacement, { level });
    check(retained.stem === checkpoint, 'Replacement did not receive the accepted checkpoint');
    const originalMail = host.dir;
    await stop();
    report.acceptanceCallbacks = verifyProgressionAudit(boundedText(join(originalMail, 'progression-recovery-audit.txt'), 16384), acceptBoot);

    let restoreBoot;
    report.phase = 'boot-progress';
    await boot(replacement, 'progress', epoch => {
      restoreBoot = { run, bootEpoch: epoch, mode: 'restore' };
      return epoch !== acceptBoot.bootEpoch;
    });
    report.progressEpoch = restoreBoot.bootEpoch;
    report.restored = await wait('restore-acceptance', survey =>
      survey && progressionFrame(host.dir, 'progression-recovery-first.txt', restoreBoot));
    check(training.confirm(acceptance, { accepted: report.accepted, restored: report.restored, checkpoint }),
      'Accepted and restored evidence did not confirm the owner ledger');
    check(training.snapshot(world.worldId, owner)?.id === task && !training.snapshot(world.worldId, other),
      'Acceptance projection did not preserve owner isolation');
    const scope = { worldId: world.worldId, worker: workerId, characterId: owner, checkpoint, workerEpoch: expected.epoch, run };
    const rival = { ...scope, characterId: other };
    const readStep = phase => {
      const text = boundedText(join(host.dir, 'training-boars-out.txt'), 256);
      if (!text?.endsWith('\nEND\n')) return;
      const row = parseTrainingBoarsObservation(text, scope);
      check(row, 'Invalid native boars objective observation');
      if (row.phase === phase) return row;
      if (phase === 'before') throw Error('Native dialogue advanced before the owner reservation');
    };
    notify(unattended ? 'Progress worker: approaching the stock training squad and waiting for its native deaths.'
      : 'Progress worker: follow the stock PDA marker toward the training boars. The fixture uses native death once all three are online within 45 m.');
    arm('hunt');
    report.before = await wait('observe-stock-squad-death', survey =>
      survey?.deaths.length === 3 && readStep('before'));
    check(!training.reserveBoars(rival, report.before), 'Second character reserved the stock dialogue');
    const action = training.reserveBoars(scope, report.before);
    check(action && !training.reserveBoars(scope, report.before), 'Expected one reservation for the owner');
    notify(unattended ? 'Progress worker: running the pinned native return dialogue.'
      : 'Approach Fanatic again. When the talk window opens, choose the stock reply about killing the boars and close the dialogue.');
    arm('return');
    report.after = await wait('observe-stock-return-dialogue', survey => survey?.closed && readStep('after'));
    check(report.progressAudit.returnNpc === report.acceptAudit.acceptNpc, 'The native return dialogue used a different Fanatic ID');
    check(!training.confirmBoars(rival, action, report.after), 'Second character confirmed the owner step');
    check(training.confirmBoars(scope, action, report.after) && !training.confirmBoars(scope, action, report.after),
      'Expected one owner confirmation and replay refusal');
    report.ownerOnly = true;
    report.replayRefused = true;
    report.phase = 'save-progress';
    report.progressCheckpoint = saved(await host.snapshot());
    const progressMail = host.dir;
    await stop();
    report.restoreCallbacks = verifyProgressionAudit(boundedText(join(progressMail, 'progression-recovery-audit.txt'), 16384), restoreBoot);
    const finalAudit = parseBoarsLiveAudit(boundedText(join(progressMail, auditName)), expected);
    check(finalAudit?.closed && finalAudit.deaths.length === 3, 'Native progress did not remain clean at shutdown');
    report.progressAudit = finalAudit;
    db.close();
    db = undefined;
    reopened = new DatabaseSync(dbPath);
    const persisted = openTraining(reopened);
    report.persisted = persisted.boars(world.worldId, owner);
    check(report.persisted?.title === report.after.title && report.persisted.target === report.after.target &&
      !persisted.boars(world.worldId, other), 'Reopened ledger did not recover the owner-only objective');
    report.phase = 'complete';
    report.passed = true;
    return report;
  } catch (error) {
    failure = error;
    report.error = error.message;
    throw error;
  } finally {
    try { await stop(); } catch (error) { report.shutdownError = error.message; }
    db?.close();
    reopened?.close();
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    notify('Report ' + reportPath);
    if (!failure && report.shutdownError) throw Error(report.shutdownError);
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, source: { type: 'string' }, root: { type: 'string' }, 'wait-seconds': { type: 'string' },
    unattended: { type: 'boolean' }, 'stock-dialogs': { type: 'string' }, 'engine-sha256': { type: 'string' },
  } });
  const abort = new AbortController();
  const interrupt = () => abort.abort(Error('Training boars run interrupted'));
  process.on('SIGINT', interrupt);
  if (!values.unattended) process.env.ZONEM_SHOW_WORKER = '1';
  try {
    await runTrainingBoarsLive({ ...values, stockDialogs: values['stock-dialogs'], engineSha256: values['engine-sha256'],
      waitSeconds: values['wait-seconds'] === undefined ? 240 : Number(values['wait-seconds']) },
      { signal: abort.signal });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally { process.off('SIGINT', interrupt); }
}
