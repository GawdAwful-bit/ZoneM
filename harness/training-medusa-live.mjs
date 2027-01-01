import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { entry, level, physicalDirectory, requireEvidence as check, runPaths, selectTaskCheckpoint,
  stageTaskCheckpoint } from './task-display-source.mjs';

const rootXml = 'gamedata/configs/gameplay/dialogs_escape.xml';
const stockFile = new URL('../.local/unpacker/config/configs/gameplay/dialogs_escape.xml', import.meta.url);
const helper = fileURLToPath(new URL('../dedicated/WorkerWindow.exe', import.meta.url));
const dialogHash = '329b2c2306cdd8b57880fd4e4c00d3394ef70fee47d6ef9ebb0fe0f2b4b65191';
const runPattern = /^[a-f0-9]{32}$/;
const epochPattern = /^\d{29}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const objectives = {
  ground: ['task_fanat_training_1_9', '-'],
  carried: ['task_fanat_training_1_10', '-'],
  boxed: ['task_fanat_training_1_8', 'esc_2_12_stalker_fanat'],
  returned: ['task_fanat_training_1_6', 'esc_2_14_village_kmb_restr'],
};
const villageVisitedObjective = ['task_fanat_training_1_7', 'esc_2_12_stalker_fanat'];
const nativeTask = 'task_fanat_training_1';
const nativeInProgress = 1;
const pdaResults = new Set(['match', 'native-state', 'native-task', 'active-task', 'lua-state', 'lua-title',
  'native-title', 'story-id', 'target-id', 'map-spot']);
const objective = (phase, visited) => phase === 'returned' && visited ? villageVisitedObjective : objectives[phase];
const events = ['pickup', 'taken', 'pack', 'boxed', 'dialogue', 'info', 'companion', 'closed'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeId = value => Number.isInteger(value) && value >= 0 && value < 65535;
const nullableId = value => value === '-' ? null : Number(value);

function read(path, limit, transient = false) {
  try {
    const info = entry(path);
    if (!info && transient) return;
    check(info?.isFile() && info.nlink === 1 && info.size <= limit && (transient || info.size > 0),
      'Expected a bounded private file ' + path);
    const bytes = readFileSync(path);
    check(bytes.length <= limit, 'Private file exceeded its bound');
    return bytes;
  } catch (error) {
    if (!transient || !['EACCES', 'EBUSY', 'ENOENT', 'EPERM'].includes(error.code)) throw error;
  }
}

export function renderMedusaDialog(stock) {
  check(Buffer.isBuffer(stock) && sha256(stock) === dialogHash, 'Pinned escape dialogue SHA-256 mismatch');
  const input = stock.toString('latin1');
  const dialog = '<dialog id="fanat_training_artefact_taken">';
  const start = input.indexOf(dialog), end = input.indexOf('</dialog>', start);
  check(start >= 0 && end > start && input.indexOf(dialog, start + 1) < 0, 'Pinned Medusa dialogue missing');
  const reply = '<text>fanat_training_artefact_taken_2</text>';
  const body = input.slice(start, end);
  check(body.split(reply).length === 2, 'Pinned Medusa reply changed');
  const patched = body.replace(dialog, '<dialog id="fanat_training_artefact_taken" priority="1">')
    .replace(reply, '<text></text>');
  return Buffer.from(input.slice(0, start) + patched + input.slice(end), 'latin1');
}

export function renderMedusaProbe(run, mode) {
  check(typeof run === 'string' && runPattern.test(run) && ['drive', 'restore'].includes(mode), 'Invalid Medusa scope');
  return readFileSync(new URL('./training-medusa-live.script', import.meta.url), 'utf8')
    .replace('__MEDUSA_RUN__', run).replace('__MEDUSA_MODE__', mode);
}

export function parseMedusaFrame(text, scope) {
  if (typeof text !== 'string' || !text.endsWith('\nEND\n') || text.length > 384) return;
  const m = /^medusa-v2 ([a-f0-9]{32}) (\d{29}) (drive|restore) ([1-9]\d{0,8}) (ground|carried|boxed|returned) (\w+) ([\w-]+) (\d{1,5}) (\d{1,5}) (\d{1,5}|-) (\d{1,5}|-) (\d{1,5}|-) ([01])$/.exec(text.slice(0, -5));
  check(m && m[0] === text.slice(0, -5) && m[1] === scope.run && m[2] === scope.epoch && m[3] === scope.mode,
    'Invalid Medusa frame scope');
  const [, , , , sequence, phase, title, target, actor, medusa, boxToken, itemToken, conditionToken, visit] = m;
  const box = nullableId(boxToken), boxed = nullableId(itemToken), condition = nullableId(conditionToken);
  const visited = visit === '1';
  const [expectedTitle, expectedTarget] = objective(phase, visited);
  const combined = phase === 'boxed' || phase === 'returned';
  check(title === expectedTitle && target === expectedTarget &&
    Number(actor) === scope.actor && Number(medusa) === scope.medusa &&
    (combined ? nativeId(boxed) && boxed !== scope.medusa : boxed === null) &&
    (scope.mode === 'restore' ? phase === 'returned' && boxed === scope.boxed && box === null
      : nativeId(box) && box !== scope.medusa && box !== boxed) &&
    (phase === 'ground' ? condition === null : condition !== null && condition >= 0 && condition <= 10000),
    'Invalid Medusa ownership, condition or PDA evidence');
  return { sequence: Number(sequence), phase, title, target, visited, actor: Number(actor), medusa: Number(medusa), box, boxed, condition };
}

export function parseMedusaPda(text, scope) {
  if (typeof text !== 'string' || !text.endsWith('\nEND\n')) return;
  const [version, run, epoch, mode, phase, result, visit, info, title, story, rawExpected, task, rawState,
    active, rawStage, status, luaTitle, rawLuaTarget, titleHex, spot, rawNativeTarget, ...extra] = text.slice(0, -5).split(' ');
  check(text.length <= 768 && !extra.length && version === 'medusa-pda-v1' && run === scope.run && epoch === scope.epoch &&
    mode === scope.mode && Object.hasOwn(objectives, phase) && (mode !== 'restore' || phase === 'returned') &&
    pdaResults.has(result) && /^[01]$/.test(visit) && /^[01]$/.test(info) && /^[01]$/.test(active),
    'Invalid Medusa PDA diagnostic scope');
  const values = [rawExpected, rawState, rawStage, rawLuaTarget, rawNativeTarget];
  check(values.every(value => /^(?:\d{1,5}|-)$/.test(value) && (value === '-' || Number(value) <= 65535)) &&
    [task, status, luaTitle, spot].every(value => /^[A-Za-z0-9_-]{1,64}$/.test(value)) &&
    /^(?:(?:[a-f0-9]{2}){1,128}|-)$/.test(titleHex), 'Invalid native Medusa PDA fields');
  const [id, state, stage, luaTarget, nativeTarget] = values.map(nullableId);
  const visited = visit === '1', dialogueInfo = info === '1';
  const [expectedTitle, expectedStory] = objective(phase, visited);
  check(title === expectedTitle && story === expectedStory, 'Unexpected Medusa PDA expectation');
  if (result === 'match') {
    check(task === nativeTask && state === nativeInProgress && active === '1' && stage === 0 && status === 'selected' &&
      luaTitle === title && titleHex !== '-' && dialogueInfo === (phase === 'returned') &&
      (story === '-' ? id === null && luaTarget === null && nativeTarget === 65535 && spot === '-'
        : nativeId(id) && luaTarget === id && nativeTarget === id && spot === 'secondary_task_location'),
      'Inconsistent matching Medusa PDA diagnostics');
  }
  return { phase, result, visited, dialogueInfo, expected: { title, story, id },
    actual: { task, state, active: active === '1', stage, status, luaTitle, luaTarget,
      nativeTitle: titleHex === '-' ? null : Buffer.from(titleHex, 'hex').toString('utf8'), nativeTarget, spot } };
}

export function parseMedusaAudit(text, scope) {
  if (!text?.endsWith('\n')) return;
  const prefix = `${scope.run} ${scope.epoch} `;
  const lines = text.slice(0, -1).split('\n');
  check(lines[0] === prefix + 'ready ' + scope.mode && lines.length <= events.length + 2,
    'Missing Medusa startup audit or too many events');
  const seen = [];
  let box = null, boxed = null;
  for (const line of lines.slice(1)) {
    const record = /^([a-z]+) ([\w-]+)$/.exec(line.slice(prefix.length));
    check(line.startsWith(prefix) && record, 'Invalid Medusa callback scope');
    const [, name, value] = record;
    if (name === 'refused') throw Error('Native Medusa worker refused ' + value);
    check(scope.mode === 'drive' && name === events[seen.length], 'Unexpected or replayed Medusa action ' + name);
    if (['pickup', 'taken'].includes(name)) check(value === String(scope.medusa), 'Wrong native pickup ID');
    else if (['pack', 'boxed', 'dialogue'].includes(name)) {
      check(/^\d{1,5}$/.test(value) && nativeId(Number(value)), 'Invalid item or speaker receipt');
      if (name === 'pack') box = Number(value);
      if (name === 'boxed') boxed = Number(value);
    } else check(value === 'ok', 'Invalid Medusa dialogue receipt');
    seen.push(name);
  }
  return { seen, box, boxed, complete: seen.length === events.length };
}

function checkpointAt(worker, stem) {
  const assertStopped = () => check(!entry(join(worker, '.zonem-host.lock')), 'The checkpoint worker is still locked');
  assertStopped();
  const saves = physicalDirectory(join(physicalDirectory(join(worker, 'appdata')), 'zonem_saves'));
  const manifest = join(saves, 'zonem-' + level + '.json');
  const checkpoint = selectTaskCheckpoint(JSON.parse(read(manifest, 65536)), stem);
  return { checkpoint, manifest, saves, assertStopped };
}

export function loadMedusaSource(anomaly) {
  const prior = JSON.parse(read(join(anomaly, 'training-anomaly-live-report.json'), 65536));
  check(prior.passed === true && prior.phase === 'complete' && runPattern.test(prior.run ?? '') &&
    [prior.driverEpoch, prior.restoreEpoch].every(value => epochPattern.test(value ?? '')) && prior.driverEpoch !== prior.restoreEpoch &&
    nativeId(prior.advanced?.actor) && nativeId(prior.advanced?.medusa) && prior.advanced.actor !== prior.advanced.medusa &&
    [prior.advanced, prior.restored].every(row => row?.phase === 'ready' && row.title === objectives.ground[0] &&
      row.target === '-' && row.medusa === prior.advanced.medusa && row.actor === prior.advanced.actor) &&
    prior.shutdown?.length === 2 && prior.shutdown.every(row => row.code === 0 && row.signal === null && row.lockReleased === true) &&
    hashPattern.test(prior.pin?.engineSha256 ?? '') && prior.pin?.stockDialogSha256 === dialogHash &&
    runPattern.test(prior.identity?.worldId ?? '') && runPattern.test(prior.identity?.worker ?? '') &&
    typeof prior.identity.owner === 'string' && typeof prior.identity.other === 'string' && prior.identity.owner !== prior.identity.other,
    'Expected a completed anomaly checkpoint with matching cold-restore proof');
  return {
    input: checkpointAt(physicalDirectory(join(anomaly, 'anomaly-restore-worker')), prior.checkpoint),
    identity: prior.identity, engine: prior.pin.engineSha256, actor: prior.restored.actor, medusa: prior.restored.medusa,
    epochs: [prior.driverEpoch, prior.restoreEpoch],
  };
}

export async function runTrainingMedusaLive({ live, source, anomaly, root, stockDialogs = stockFile, waitSeconds = 120 }, {
  provision = provisionWorker, start = startWorker, notify = console.log, signal = new AbortController().signal,
} = {}) {
  check(live === true && source && anomaly && root, 'Use --live --source STOPPED_GAME --anomaly COMPLETED_RUN --root NEW_DIRECTORY');
  check(Number.isSafeInteger(waitSeconds) && waitSeconds >= 1 && waitSeconds <= 900, 'Wait must be 1 to 900 seconds');
  const paths = runPaths({ source, training: anomaly, root });
  source = paths.source;
  root = paths.root;
  mkdirSync(root);
  const run = randomUUID().replaceAll('-', '');
  const report = { passed: false, phase: 'preflight', run, shutdown: [], pda: { drive: {}, restore: {} } };
  const reportPath = join(root, 'training-medusa-live-report.json');
  let host, worker, scope, input;
  const readMail = (dir, name, limit = 1024) => read(join(dir, name), limit, true)?.toString('utf8');

  async function boot(dir, mode, boxed = null) {
    signal.throwIfAborted();
    worker = dir;
    scope = null;
    const scripts = join(dir, 'gamedata', 'scripts'), mail = join(dir, 'appdata', 'zonem');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(mail, { recursive: true });
    writeFileSync(join(scripts, 'zonem_training_medusa_live.script'), renderMedusaProbe(run, mode), { flag: 'wx' });
    const show = process.env.ZONEM_SHOW_WORKER;
    process.env.ZONEM_SHOW_WORKER = '0';
    try {
      host = await start(dir, { level, persist: true, authorizeBoot({ level: map, epoch }) {
        if (scope || map !== level || typeof epoch !== 'string' || !epochPattern.test(epoch) || input.epochs.includes(epoch)) return false;
        input.epochs.push(epoch);
        scope = { run, mode, epoch, actor: input.actor, medusa: input.medusa, boxed };
        writeFileSync(join(mail, 'training-medusa-scope.txt'),
          `${run} ${epoch} ${input.actor} ${input.medusa} ${boxed ?? '-'}\n`, { flag: 'wx' });
        return true;
      } });
    } finally {
      if (show === undefined) delete process.env.ZONEM_SHOW_WORKER;
      else process.env.ZONEM_SHOW_WORKER = show;
    }
    check(scope && readMail(host.dir, 'worker-epoch.txt', 30) === scope.epoch + '\n', 'Worker did not match its authorized epoch');
  }

  async function stop() {
    if (!host) return;
    const current = host;
    host = undefined;
    try { await current.stop(); }
    finally {
      report.shutdown.push({ phase: scope?.mode, code: current.child.exitCode, signal: current.child.signalCode,
        lockReleased: !entry(join(worker, '.zonem-host.lock')) });
    }
    const last = report.shutdown.at(-1);
    check(last.code === 0 && last.signal === null && last.lockReleased, 'Medusa worker shutdown was not clean');
  }

  function audit(dir) {
    const text = readMail(dir, 'training-medusa-audit.txt', 4096);
    if (text) report[scope.mode + 'AuditText'] = text;
    return parseMedusaAudit(text, scope);
  }

  async function wait(phase, wanted, accept) {
    report.phase = phase;
    const until = performance.now() + waitSeconds * 1000;
    while (performance.now() < until) {
      signal.throwIfAborted();
      check(host.child.exitCode === null && host.child.signalCode === null, 'Worker exited during ' + phase);
      const error = readMail(host.dir, 'worker-error.txt', 4096);
      check(!error, 'Worker error during ' + phase + ' ' + (error ?? ''));
      const status = readMail(host.dir, 'training-medusa-status.txt', 256);
      if (status?.endsWith('\n') && status.startsWith(`${run} ${scope.epoch} `)) report.lastStatus = status.trim();
      const approach = readMail(host.dir, 'training-medusa-approach.txt', 256);
      if (approach?.endsWith('\n') && approach.startsWith(`${run} ${scope.epoch} `)) report.lastApproach = approach.trim();
      const detector = readMail(host.dir, 'training-medusa-detector.txt', 256);
      if (detector?.endsWith('\n') && detector.startsWith(`${run} ${scope.epoch} `)) report.lastDetector = detector.trim();
      const proof = audit(host.dir);
      const pda = parseMedusaPda(readMail(host.dir, 'training-medusa-pda.txt', 768), scope);
      if (pda) report.pda[scope.mode][pda.phase] = pda;
      const row = parseMedusaFrame(readMail(host.dir, 'training-medusa-out.txt'), scope);
      if (row && proof && row.phase === wanted && pda?.phase === wanted && pda.result === 'match' &&
          pda.visited === row.visited && pda.expected.title === row.title && pda.expected.story === row.target &&
          accept(row, proof)) return row;
      await delay(125, undefined, { signal });
    }
    const pda = report.pda[scope.mode][wanted];
    const detail = pda && ` PDA ${pda.result}, expected ${pda.expected.title} at ${pda.expected.story}, ` +
      `Lua ${pda.actual.luaTitle} at ${pda.actual.luaTarget}, native target ${pda.actual.nativeTarget}`;
    throw Error('Timed out during ' + phase + (report.lastStatus ? ' (' + report.lastStatus + ')' : '') + (detail ?? ''));
  }

  function arm(action) {
    signal.throwIfAborted();
    writeFileSync(join(host.dir, 'training-medusa-' + action + '.txt'), `${run} ${scope.epoch}\n`, { flag: 'wx' });
  }

  try {
    check(process.platform === 'win32' && entry(helper)?.isFile(), 'Expected the Windows worker hiding helper');
    check(!entry(join(source, rootXml)), 'Source must use archived stock dialogue');
    input = loadMedusaSource(paths.training);
    report.identity = input.identity;
    report.priorCheckpoint = input.input.checkpoint.stem;
    check(sha256(read(join(source, 'bin', 'AnomalyDX11.exe'), 128 * 1024 * 1024)) === input.engine,
      'Source executable differs from the successful anomaly run');
    const overlay = renderMedusaDialog(readFileSync(stockDialogs));
    report.pin = { engineSha256: input.engine, stockDialogSha256: dialogHash, overlaySha256: sha256(overlay) };
    const drive = provision(source, join(root, 'medusa-worker'));
    const restore = provision(source, join(root, 'medusa-restore-worker'));
    await stageTaskCheckpoint(input.input, drive);
    mkdirSync(join(drive, 'gamedata/configs/gameplay'), { recursive: true });
    writeFileSync(join(drive, rootXml), overlay, { flag: 'wx' });
    report.phase = 'boot-medusa';
    await boot(drive, 'drive');
    report.driverEpoch = scope.epoch;
    report.ground = await wait('restored-ground-medusa', 'ground', (_, a) => a.seen.length === 0);
    arm('pickup');
    report.carried = await wait('native-medusa-pickup', 'carried', (row, a) =>
      a.seen.at(-1) === 'taken' && row.sequence > report.ground.sequence && row.box === report.ground.box);
    arm('pack');
    report.boxed = await wait('stock-lead-box-packing', 'boxed', (row, a) =>
      a.seen.at(-1) === 'boxed' && row.sequence > report.carried.sequence &&
      row.box === report.carried.box && a.box === row.box && a.boxed === row.boxed &&
      Math.abs(row.condition - report.carried.condition) <= 2);
    arm('return');
    report.returned = await wait('native-fanatic-return', 'returned', (row, a) => a.complete &&
      row.sequence > report.boxed.sequence && row.boxed === report.boxed.boxed && row.condition === report.boxed.condition);
    report.phase = 'save-medusa-return';
    const snapshot = await host.snapshot();
    check(readMail(host.dir, 'worker-snapshot-saved.txt') === `${snapshot.stem} marshal\n`,
      'Worker did not seal the exact Medusa snapshot and Marshal companion');
    report.checkpoint = snapshot.stem;
    const driveMail = host.dir;
    await stop();
    check(audit(driveMail)?.complete, 'Medusa audit changed during shutdown');
    await stageTaskCheckpoint(checkpointAt(drive, snapshot.stem), restore);
    report.phase = 'boot-medusa-restore';
    await boot(restore, 'restore', report.returned.boxed);
    report.restoreEpoch = scope.epoch;
    report.restored = await wait('cold-restore-medusa-return', 'returned', (row, a) =>
      a.seen.length === 0 && row.condition === report.returned.condition && row.title === report.returned.title &&
      row.target === report.returned.target && row.visited === report.returned.visited);
    const restoreMail = host.dir;
    await stop();
    check(audit(restoreMail)?.seen.length === 0, 'Medusa effects replayed during restore shutdown');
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
  const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, anomaly: { type: 'string' },
    root: { type: 'string' }, 'stock-dialogs': { type: 'string' }, 'wait-seconds': { type: 'string' } } });
  const signal = new AbortController();
  const interrupt = () => signal.abort(Error('Medusa run interrupted'));
  process.on('SIGINT', interrupt);
  try {
    await runTrainingMedusaLive({ ...values, stockDialogs: values['stock-dialogs'],
      waitSeconds: values['wait-seconds'] === undefined ? 120 : Number(values['wait-seconds']) }, { signal: signal.signal });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally { process.off('SIGINT', interrupt); }
}
