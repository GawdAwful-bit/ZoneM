import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { entry, level, physicalDirectory, requireEvidence as check, runPaths, selectTaskCheckpoint,
  stageTaskCheckpoint, taskId } from './task-display-source.mjs';

const dialog = 'fanat_training_anomaly_reached';
const overlayPath = 'gamedata/configs/gameplay/dialogs_escape.xml';
const stockFile = new URL('../.local/unpacker/config/configs/gameplay/dialogs_escape.xml', import.meta.url);
const helper = fileURLToPath(new URL('../dedicated/WorkerWindow.exe', import.meta.url));
const stockHash = '329b2c2306cdd8b57880fd4e4c00d3394ef70fee47d6ef9ebb0fe0f2b4b65191';
const runPattern = /^[a-f0-9]{32}$/;
const epochPattern = /^\d{29}$/;
const effects = ['contact', 'visit', 'dialogue', 'info', 'spawn', 'medusa', 'leave', 'detector', 'box', 'vodka', 'bolts', 'closed'];
const objectives = {
  baseline: ['task_fanat_training_1_4', 'esc_1_11_kmb_restr'],
  visited: ['task_fanat_training_1_5', 'esc_2_12_stalker_fanat'],
  ready: ['task_fanat_training_1_9', '-'],
};
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function plain(path, max) {
  const stat = entry(path);
  check(stat?.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= max, 'Expected a bounded private file ' + path);
  return path;
}

export function renderAnomalyDialog(bytes) {
  check(Buffer.isBuffer(bytes) && sha256(bytes) === stockHash, 'Anomaly stock dialogue SHA-256 mismatch');
  const text = bytes.toString('latin1');
  const open = `<dialog id="${dialog}">`;
  const start = text.indexOf(open), end = text.indexOf('</dialog>', start);
  check(start >= 0 && end > start && text.indexOf(open, start + 1) === -1, 'Pinned anomaly dialogue missing');
  let block = text.slice(start, end).replace(open, `<dialog id="${dialog}" priority="1">`);
  for (const reply of [1, 3, 5, 7, 9]) {
    const display = `<text>${dialog}_${reply}</text>`;
    check(block.split(display).length === 2, 'Pinned anomaly reply changed');
    block = block.replace(display, '<text></text>');
  }
  return Buffer.from(text.slice(0, start) + block + text.slice(end), 'latin1');
}

export function renderAnomalyProbe(run, mode) {
  check(runPattern.test(run) && ['drive', 'restore'].includes(mode), 'Invalid anomaly worker scope');
  return readFileSync(new URL('./training-anomaly-live.script', import.meta.url), 'utf8')
    .replace('__ANOMALY_RUN__', run).replace('__ANOMALY_MODE__', mode);
}

export function parseAnomalyObservation(text, { run, epoch, mode }) {
  if (typeof text !== 'string' || text.length > 384 || !text.endsWith('\nEND\n')) return;
  const line = text.slice(0, -5);
  const m = /^training-anomaly-v1 ([a-f0-9]{32}) (\d{29}) (drive|restore) ([1-9]\d{0,8}) (baseline|visited|ready) (\w+) ([\w-]+) ([0-9]{1,5}|-) (\d{1,5})$/.exec(line);
  check(m && m[0] === line && m[1] === run && m[2] === epoch && m[3] === mode, 'Invalid anomaly worker frame scope');
  const [, , , , sequence, phase, title, target, item, actor] = m;
  check(title === objectives[phase][0] && target === objectives[phase][1] &&
    (phase === 'ready' ? item !== '-' && Number(item) < 65535 : item === '-') && Number(actor) < 65535,
    'Anomaly PDA or Medusa proof did not match the expected state');
  return { sequence: Number(sequence), phase, title, target, medusa: item === '-' ? null : Number(item), actor: Number(actor) };
}

export function parseAnomalyAudit(text, { run, epoch, mode }) {
  if (!text?.endsWith('\n')) return;
  const prefix = `${run} ${epoch} `;
  const lines = text.slice(0, -1).split('\n');
  check(lines[0] === prefix + 'ready ' + mode && lines.length <= effects.length + 2, 'Invalid anomaly startup audit');
  const seen = [];
  let medusa = null;
  for (const line of lines.slice(1)) {
    const m = /^([a-z]+) ([\w-]+)$/.exec(line.slice(prefix.length));
    check(line.startsWith(prefix) && m, 'Invalid anomaly callback audit scope');
    if (m[1] === 'refused') throw Error('Native anomaly worker refused ' + m[2]);
    check(mode === 'drive' && m[1] === effects[seen.length], 'Unexpected or replayed anomaly callback ' + m[1]);
    if (m[1] === 'medusa') {
      check(/^\d{1,5}$/.test(m[2]) && Number(m[2]) < 65535, 'Invalid native Medusa ID');
      medusa = Number(m[2]);
    } else check(m[2] === 'ok', 'Invalid anomaly callback result');
    seen.push(m[1]);
  }
  return { effects: seen, medusa, finished: seen.length === effects.length };
}

function bounded(path, limit) {
  try {
    const stat = entry(path);
    if (!stat) return;
    check(stat.isFile() && stat.nlink === 1 && stat.size <= limit, 'Unexpected anomaly mailbox ' + path);
    const data = readFileSync(path, 'utf8');
    check(data.length <= limit, 'Anomaly mailbox exceeded its bound');
    return data;
  } catch (e) {
    if (!['EACCES', 'EBUSY', 'ENOENT', 'EPERM'].includes(e.code)) throw e;
  }
}

function checkpointAt(worker, stem, alsoStopped = () => {}) {
  const assertStopped = () => {
    check(!entry(join(worker, '.zonem-host.lock')), 'Checkpoint worker must be stopped');
    alsoStopped();
  };
  assertStopped();
  const saves = physicalDirectory(join(physicalDirectory(join(worker, 'appdata')), 'zonem_saves'));
  const manifest = join(saves, 'zonem-' + level + '.json');
  const checkpoint = selectTaskCheckpoint(JSON.parse(readFileSync(plain(manifest, 65536))), stem);
  return { checkpoint, saves, manifest, assertStopped };
}

export function loadAnomalySource(training) {
  const prior = JSON.parse(readFileSync(plain(join(training, 'training-boars-live-report.json'), 65536)));
  check(prior.passed === true && prior.unattended === true && prior.ownerOnly === true && prior.replayRefused === true &&
    prior.after?.title === objectives.baseline[0] && prior.after?.target === objectives.baseline[1] &&
    prior.after.bootEpoch === prior.progressEpoch && prior.after.run === prior.run && prior.after.receipts === 1 &&
    epochPattern.test(prior.progressEpoch ?? '') && runPattern.test(prior.run ?? '') &&
    /^[a-f0-9]{64}$/.test(prior.pin?.engineSha256 ?? ''), 'Expected a successful unattended boar return report');
  const path = join(training, 'training.sqlite');
  function assertClosed() {
    for (const suffix of ['-wal', '-shm', '-journal'])
      check(!entry(path + suffix), 'Prior training database must be closed');
  }
  const input = checkpointAt(physicalDirectory(join(training, 'progress-worker')), prior.progressCheckpoint, assertClosed);
  const db = new DatabaseSync(plain(path, 64 * 1024 * 1024), { readOnly: true });
  try {
    const worldId = db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value;
    const rows = db.prepare('SELECT player,character_id,level FROM characters ORDER BY player').all();
    const receipts = db.prepare(`SELECT t.worker,t.character,t.checkpoint,t.loaded,b.run,b.epoch,b.observed
      FROM native_training AS t JOIN native_training_boars AS b ON t.worker=b.worker WHERE b.observed IS NOT NULL`).all();
    const row = receipts[0], { identity } = prior;
    check(rows.length === 2 && rows.every((p, i) => p.player === ['alpha', 'bravo'][i] && p.level === level) &&
      rows[0].character_id !== rows[1].character_id && receipts.length === 1 && runPattern.test(worldId ?? '') &&
      worldId === identity?.worldId && rows[0].character_id === row.character && row.character === identity.owner &&
      rows[1].character_id === identity.other && row.worker === identity.worker &&
      row.checkpoint === prior.checkpoint && row.loaded === prior.progressEpoch && row.epoch === prior.progressEpoch &&
      row.run === prior.run && row.observed === prior.after.sequence,
      'The prior checkpoint evidence does not match the durable boar owner receipt');
    return { input, identity, priorEpoch: prior.progressEpoch, engineSha256: prior.pin.engineSha256 };
  } finally { db.close(); }
}

export async function runTrainingAnomalyLive({ source, training, root, live, stockDialogs = stockFile, waitSeconds = 120 }, {
  provision = provisionWorker, start = startWorker, notify = console.log, signal = new AbortController().signal,
} = {}) {
  check(live === true && source && training && root, 'Use --live --source STOPPED_GAME --boars COMPLETED_RUN --root NEW_DIRECTORY');
  check(Number.isSafeInteger(waitSeconds) && waitSeconds >= 1 && waitSeconds <= 900, 'Wait must be 1 to 900 seconds');
  ({ source, training, root } = runPaths({ source, training, root }));
  mkdirSync(root);
  const run = randomUUID().replaceAll('-', '');
  const report = { passed: false, phase: 'preflight', run, shutdown: [] };
  let host, directory, scope;
  const reportPath = join(root, 'training-anomaly-live-report.json');
  const usedEpochs = new Set();
  const read = (path, limit = 1024) => bounded(join(host.dir, path), limit);

  async function boot(target, mode) {
    signal.throwIfAborted();
    directory = target;
    scope = null;
    const scripts = join(target, 'gamedata', 'scripts');
    mkdirSync(scripts, { recursive: true });
    writeFileSync(join(scripts, 'zonem_training_anomaly_live.script'), renderAnomalyProbe(run, mode), { flag: 'wx' });
    const show = process.env.ZONEM_SHOW_WORKER;
    process.env.ZONEM_SHOW_WORKER = '0';
    try {
      host = await start(target, { level, persist: true, authorizeBoot({ level: map, epoch }) {
        if (scope || map !== level || typeof epoch !== 'string' || !epochPattern.test(epoch) || usedEpochs.has(epoch)) return false;
        usedEpochs.add(epoch);
        scope = { run, epoch, mode };
        return true;
      } });
    } finally {
      if (show === undefined) delete process.env.ZONEM_SHOW_WORKER;
      else process.env.ZONEM_SHOW_WORKER = show;
    }
    check(scope && read('worker-epoch.txt', 30) === scope.epoch + '\n', 'Worker reported a foreign boot epoch');
  }

  async function stop() {
    if (!host) return;
    const worker = host;
    host = undefined;
    try { await worker.stop(); }
    finally {
      report.shutdown.push({ mode: scope?.mode, code: worker.child.exitCode,
        signal: worker.child.signalCode, lockReleased: !entry(join(directory, '.zonem-host.lock')) });
    }
    const outcome = report.shutdown.at(-1);
    check(outcome.code === 0 && outcome.signal === null && outcome.lockReleased, 'Anomaly worker did not stop cleanly');
  }

  async function wait(phase, wanted, accept) {
    report.phase = phase;
    const deadline = performance.now() + waitSeconds * 1000;
    while (performance.now() < deadline) {
      signal.throwIfAborted();
      check(host.child.exitCode === null && host.child.signalCode === null, 'Worker exited during ' + phase);
      const error = read('worker-error.txt', 4096);
      check(!error, 'Worker reported an error during ' + phase + ' ' + (error ?? ''));
      const status = read('training-anomaly-status.txt', 256);
      if (status?.endsWith('\n') && status.startsWith(`${run} ${scope.epoch} `)) report.lastStatus = status.trim();
      const text = read('training-anomaly-audit.txt', 4096);
      if (text) report[scope.mode + 'AuditText'] = text;
      const audit = parseAnomalyAudit(text, scope);
      const row = parseAnomalyObservation(read('training-anomaly-out.txt'), scope);
      if (row && audit && row.phase === wanted && accept(row, audit)) return row;
      await delay(125, undefined, { signal });
    }
    throw Error('Timed out during ' + phase + (report.lastStatus ? ' (' + report.lastStatus + ')' : ''));
  }

  function arm(name) {
    signal.throwIfAborted();
    writeFileSync(join(host.dir, 'training-anomaly-' + name + '.txt'), `${run} ${scope.epoch}\n`, { flag: 'wx' });
  }

  try {
    check(process.platform === 'win32' && entry(helper)?.isFile(), 'Expected the Windows worker hiding helper');
    check(!entry(join(source, overlayPath)), 'Source must use archived stock dialogue');
    const prior = loadAnomalySource(training);
    report.identity = prior.identity;
    report.priorCheckpoint = prior.input.checkpoint.stem;
    usedEpochs.add(prior.priorEpoch);
    const engine = join(source, 'bin', 'AnomalyDX11.exe');
    check(sha256(readFileSync(plain(engine, 128 * 1024 * 1024))) === prior.engineSha256,
      'Monolith executable does not match the successful boar run');
    const overlay = renderAnomalyDialog(readFileSync(stockDialogs));
    report.pin = { engineSha256: prior.engineSha256, stockDialogSha256: stockHash, overlaySha256: sha256(overlay) };
    const drive = provision(source, join(root, 'anomaly-worker'));
    const restore = provision(source, join(root, 'anomaly-restore-worker'));
    await stageTaskCheckpoint(prior.input, drive);
    mkdirSync(join(drive, 'gamedata/configs/gameplay'), { recursive: true });
    writeFileSync(join(drive, overlayPath), overlay, { flag: 'wx' });
    report.phase = 'boot-anomaly';
    await boot(drive, 'drive');
    report.driverEpoch = scope.epoch;
    report.baseline = await wait('restore-boar-return', 'baseline', (_, a) => a.effects.length === 0);
    notify('Verified the boar-return checkpoint. Entering the stock anomaly restrictor.');
    arm('contact');
    report.visited = await wait('stock-restrictor-entry', 'visited', (row, a) =>
      row.actor === report.baseline.actor && row.sequence > report.baseline.sequence && a.effects.at(-1) === 'visit');
    arm('dialogue');
    report.advanced = await wait('stock-anomaly-dialogue', 'ready', (row, a) => a.finished && a.medusa === row.medusa &&
      row.actor === report.visited.actor && row.sequence > report.visited.sequence);
    report.phase = 'save-anomaly';
    const snapshot = await host.snapshot();
    check(read('worker-snapshot-saved.txt') === `${snapshot.stem} marshal\n`, 'Missing exact anomaly snapshot and Marshal receipt');
    report.checkpoint = snapshot.stem;
    const driveMail = host.dir;
    await stop();
    check(parseAnomalyAudit(bounded(join(driveMail, 'training-anomaly-audit.txt'), 4096), scope)?.finished, 'Anomaly audit changed during shutdown');
    await stageTaskCheckpoint(checkpointAt(drive, snapshot.stem), restore);
    report.phase = 'boot-cold-restore';
    await boot(restore, 'restore');
    report.restoreEpoch = scope.epoch;
    report.restored = await wait('cold-restore-anomaly', 'ready', (row, a) =>
      a.effects.length === 0 && row.medusa === report.advanced.medusa && row.actor === report.advanced.actor);
    const restoreMail = host.dir;
    await stop();
    check(parseAnomalyAudit(bounded(join(restoreMail, 'training-anomaly-audit.txt'), 4096), scope)?.effects.length === 0,
      'Anomaly effects replayed during restore shutdown');
    report.phase = 'complete';
    report.passed = true;
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    try { await stop(); } catch (error) { report.shutdownError = error.message; }
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    notify('Report ' + reportPath);
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, boars: { type: 'string' },
    root: { type: 'string' }, 'stock-dialogs': { type: 'string' }, 'wait-seconds': { type: 'string' } } });
  const abort = new AbortController();
  const interrupt = () => abort.abort(Error('Anomaly run interrupted'));
  process.on('SIGINT', interrupt);
  try {
    await runTrainingAnomalyLive({ ...values, training: values.boars, stockDialogs: values['stock-dialogs'],
      waitSeconds: values['wait-seconds'] === undefined ? 120 : Number(values['wait-seconds']) }, { signal: abort.signal });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally { process.off('SIGINT', interrupt); }
}
