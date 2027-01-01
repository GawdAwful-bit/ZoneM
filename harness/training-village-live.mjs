import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { entry, level, physicalDirectory, requireEvidence as check, runPaths,
  selectTaskCheckpoint, stageTaskCheckpoint } from './task-display-source.mjs';

const rootXml = 'gamedata/configs/gameplay/dialogs_escape.xml';
const stockFile = new URL('../.local/unpacker/config/configs/gameplay/dialogs_escape.xml', import.meta.url);
const helper = fileURLToPath(new URL('../dedicated/WorkerWindow.exe', import.meta.url));
const dialogHash = '329b2c2306cdd8b57880fd4e4c00d3394ef70fee47d6ef9ebb0fe0f2b4b65191';
const runPattern = /^[a-f0-9]{32}$/;
const epochPattern = /^\d{29}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const title = 'task_fanat_training_1_7';
const story = 'esc_2_12_stalker_fanat';
const spot = 'secondary_task_location';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeId = value => Number.isInteger(value) && value >= 0 && value < 65535;
const validCondition = value => Number.isInteger(value) && value >= 0 && value <= 10000;
const cleanExit = row => row?.code === 0 && row.signal === null && row.lockReleased === true;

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

export function renderVillageDialog(stock) {
  check(Buffer.isBuffer(stock) && sha256(stock) === dialogHash, 'Pinned escape dialogue SHA-256 mismatch');
  const input = stock.toString('latin1');
  const dialog = '<dialog id="fanat_training_back_to_village">';
  const start = input.indexOf(dialog), end = input.indexOf('</dialog>', start);
  check(start >= 0 && end > start && input.indexOf(dialog, start + 1) < 0, 'Pinned village dialogue missing');
  const reply = '<text>fanat_training_back_to_village_2</text>';
  const body = input.slice(start, end);
  check(body.split(reply).length === 2, 'Pinned village reply changed');
  const patched = body.replace(dialog, '<dialog id="fanat_training_back_to_village" priority="1">')
    .replace(reply, '<text></text>');
  return Buffer.from(input.slice(0, start) + patched + input.slice(end), 'latin1');
}

export function renderVillageProbe(run, mode) {
  check(typeof run === 'string' && runPattern.test(run) && ['drive', 'restore'].includes(mode), 'Invalid village scope');
  return readFileSync(new URL('./training-village-live.script', import.meta.url), 'utf8')
    .replace('__VILLAGE_RUN__', run).replace('__VILLAGE_MODE__', mode);
}

function parseReward(rawId, section, rawUses, scope) {
  const id = Number(rawId), uses = Number(rawUses);
  check(/^\d{1,5}$/.test(rawId) && nativeId(id) && ![scope.actor, scope.fanatic, scope.boxed].includes(id) &&
    /^[0-4]$/.test(rawUses) && (section === 'sharpening_stones' ? uses >= 1
      : ['itm_actor_backpack', 'itm_sleepbag'].includes(section) && uses === 0), 'Invalid stock village reward');
  return { id, section, uses };
}

function sameReward(a, b) {
  return a && b && a.id === b.id && a.section === b.section && a.uses === b.uses;
}

export function parseVillageFrame(text, scope) {
  if (typeof text !== 'string' || !text.endsWith('\nEND\n')) return;
  const [version, run, epoch, mode, sequence, phase, actor, fanatic, boxed, condition, objective,
    target, mapSpot, active, companion, done, id, section, uses, count, ...extra] = text.slice(0, -5).split(' ');
  check(text.length <= 320 && !extra.length && version === 'village-v1' && run === scope.run &&
    epoch === scope.epoch && mode === scope.mode && /^[1-9]\d{0,8}$/.test(sequence) &&
    [actor, fanatic, boxed, condition].every(value => /^\d{1,5}$/.test(value)) &&
    Number(actor) === scope.actor && Number(fanatic) === scope.fanatic && Number(boxed) === scope.boxed &&
    Number(condition) === scope.condition && objective === title && /^\d{1,5}$/.test(count) &&
    Number(count) < 65535, 'Invalid village frame scope');
  let reward = null;
  if (phase === 'ready') {
    check(mode === 'drive' && target === String(scope.fanatic) && mapSpot === spot &&
      active === '1' && companion === '1' && done === '0' && id === '-' && section === '-' && uses === '-',
    'Invalid village readiness evidence');
  } else {
    check(phase === 'complete' && target === '65535' && mapSpot === '-' &&
      active === '0' && companion === '0' && done === '1' && Number(count) > 0, 'Invalid village completion evidence');
    reward = parseReward(id, section, uses, scope);
    check(mode !== 'restore' || sameReward(reward, scope.reward), 'Cold village reward differs from the native grant');
  }
  return { sequence: Number(sequence), phase, actor: scope.actor, fanatic: scope.fanatic,
    boxed: scope.boxed, condition: scope.condition, title, target: Number(target), spot: mapSpot,
    active: active === '1', companion: companion === '1', dialogueDone: done === '1', reward, rewardPoolCount: Number(count) };
}

const driveEvents = ['dialogue', 'info', 'dismiss', 'complete', 'reward', 'closed'];
export function parseVillageAudit(text, scope) {
  if (typeof text !== 'string' || !text.endsWith('\n')) return;
  const prefix = scope.run + ' ' + scope.epoch + ' ';
  const lines = text.slice(0, -1).split('\n');
  check(lines[0] === prefix + 'ready ' + scope.mode && lines.length <= driveEvents.length + 2,
    'Missing village startup audit or too many events');
  const seen = [];
  let reward = null;
  for (const line of lines.slice(1)) {
    const record = /^([a-z]+) ([\w -]+)$/.exec(line.slice(prefix.length));
    check(line.startsWith(prefix) && record, 'Invalid village callback scope');
    const [, name, value] = record;
    if (name === 'refused') throw Error('Native village worker refused ' + value);
    check(scope.mode === 'drive' && !seen.includes(name) && driveEvents.includes(name), 'Unexpected village callback ' + name);
    if (name === 'dialogue' || name === 'dismiss') {
      check(value === String(scope.fanatic), 'Village callback used a different speaker');
    } else if (name === 'info' || name === 'closed') {
      check(value === 'ok', 'Invalid village dialogue evidence');
    } else if (name === 'complete') {
      check(value === '2', 'Expected native task.completed');
    } else {
      const [id, section, uses, ...rest] = value.split(' ');
      check(!rest.length, 'Invalid village reward audit');
      reward = parseReward(id, section, uses, scope);
    }
    const predecessor = { info: 'dialogue', dismiss: 'info', complete: 'dismiss', reward: 'complete', closed: 'dismiss' }[name];
    check(!predecessor || seen.includes(predecessor), 'Village callbacks arrived out of order');
    seen.push(name);
  }
  return { seen, reward, complete: driveEvents.length === seen.length };
}

function checkpointAt(worker, stem) {
  const assertStopped = () => check(!entry(join(worker, '.zonem-host.lock')), 'The checkpoint worker is still locked');
  assertStopped();
  check(read(join(worker, '.zonem-host'), 128).toString('utf8') === 'ZoneM host worker\n',
    'Expected the stopped private worker marker');
  const saves = physicalDirectory(join(physicalDirectory(join(worker, 'appdata')), 'zonem_saves'));
  const manifest = join(saves, 'zonem-' + level + '.json');
  const checkpoint = selectTaskCheckpoint(JSON.parse(read(manifest, 65536)), stem);
  return { checkpoint, manifest, saves, assertStopped };
}

export function loadVillageSource(medusa) {
  const prior = JSON.parse(read(join(medusa, 'training-medusa-live-report.json'), 65536));
  const epochs = [prior.driverEpoch, prior.restoreEpoch];
  check(prior.passed === true && prior.phase === 'complete' && runPattern.test(prior.run ?? '') &&
    epochs.every(value => typeof value === 'string' && epochPattern.test(value)) && new Set(epochs).size === 2 &&
    Array.isArray(prior.shutdown) && prior.shutdown.length === 2 && prior.shutdown[0].phase === 'drive' &&
    prior.shutdown[1].phase === 'restore' && prior.shutdown.every(cleanExit) &&
    hashPattern.test(prior.pin?.engineSha256 ?? '') && prior.pin?.stockDialogSha256 === dialogHash,
  'Expected a completed native Medusa run with two clean shutdowns');
  const { returned, restored } = prior;
  const fanatic = prior.pda?.restore?.returned?.expected?.id;
  check(nativeId(fanatic) && [returned, restored].every(row => row?.phase === 'returned' &&
    row.visited === true && row.target === story && row.title === title && nativeId(row.actor) &&
    nativeId(row.medusa) && nativeId(row.boxed) && validCondition(row.condition) &&
    new Set([row.actor, row.medusa, row.boxed, fanatic]).size === 4) &&
    ['actor', 'medusa', 'boxed', 'condition'].every(key => restored[key] === returned[key]),
  'Expected the unchanged boxed Medusa and visited-village objective');
  check(['drive', 'restore'].every(mode => {
    const pda = prior.pda?.[mode]?.returned;
    const actual = pda?.actual;
    return pda?.phase === 'returned' && pda.result === 'match' && pda.visited === true && pda.dialogueInfo === true &&
      pda.expected?.title === title && pda.expected?.story === story && pda.expected?.id === fanatic &&
      actual?.task === 'task_fanat_training_1' && actual.state === 1 && actual.active === true && actual.stage === 0 &&
      actual.status === 'selected' && actual.luaTitle === title && actual.luaTarget === fanatic &&
      actual.nativeTarget === fanatic && actual.spot === spot && typeof actual.nativeTitle === 'string' &&
      actual.nativeTitle.length > 0;
  }), 'Expected matching real Fanatic PDA data in both Medusa boots');
  return {
    input: checkpointAt(physicalDirectory(join(medusa, 'medusa-restore-worker')), prior.checkpoint),
    engine: prior.pin.engineSha256, epochs, actor: restored.actor, fanatic, boxed: restored.boxed,
    condition: restored.condition,
  };
}

export async function runTrainingVillageLive({ live, source, medusa, root, stockDialogs = stockFile, waitSeconds = 120 }, {
  signal = new AbortController().signal,
} = {}) {
  check(live === true && source && medusa && root, 'Use --live --source STOPPED_GAME --medusa COMPLETED_RUN --root NEW_DIRECTORY');
  check(Number.isSafeInteger(waitSeconds) && waitSeconds >= 1 && waitSeconds <= 900, 'Wait must be 1 to 900 seconds');
  const paths = runPaths({ source, training: medusa, root });
  ({ source, root } = paths);
  const run = randomUUID().replaceAll('-', '');
  let host, worker, scope, input;
  const report = { passed: false, phase: 'preflight', run, shutdown: [] };
  const reportPath = join(root, 'training-village-live-report.json');
  const readMail = (dir, name, limit = 1024) => read(join(dir, name + '.txt'), limit, true)?.toString('utf8');
  const mailName = name => 'training-village-' + name;

  async function boot(dir, mode, reward = null) {
    signal.throwIfAborted();
    worker = dir;
    scope = null;
    const scripts = join(dir, 'gamedata', 'scripts'), mail = join(dir, 'appdata', 'zonem');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(mail, { recursive: true });
    writeFileSync(join(scripts, 'zonem_training_village_live.script'), renderVillageProbe(run, mode), { flag: 'wx' });
    const show = process.env.ZONEM_SHOW_WORKER;
    process.env.ZONEM_SHOW_WORKER = '0';
    try {
      host = await startWorker(dir, { level, persist: true, authorizeBoot({ level: map, epoch }) {
        if (scope || map !== level || typeof epoch !== 'string' || !epochPattern.test(epoch) || input.epochs.includes(epoch)) {
          return false;
        }
        input.epochs.push(epoch);
        scope = { run, mode, epoch, actor: input.actor, fanatic: input.fanatic, boxed: input.boxed,
          condition: input.condition, reward };
        const item = reward ? [reward.id, reward.section, reward.uses] : ['-', '-', '-'];
        writeFileSync(join(mail, mailName('scope') + '.txt'),
          [run, epoch, scope.actor, scope.fanatic, scope.boxed, scope.condition, ...item].join(' ') + '\n', { flag: 'wx' });
        return true;
      } });
    } finally {
      if (show === undefined) delete process.env.ZONEM_SHOW_WORKER;
      else process.env.ZONEM_SHOW_WORKER = show;
    }
    check(scope && readMail(host.dir, 'worker-epoch', 30) === scope.epoch + '\n', 'Worker did not match its authorized epoch');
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
    check(cleanExit(report.shutdown.at(-1)), 'Village worker shutdown was not clean');
  }

  function audit(dir) {
    const text = readMail(dir, mailName('audit'), 2048);
    if (text) report[scope.mode + 'AuditText'] = text;
    return parseVillageAudit(text, scope);
  }

  async function wait(phase, wanted, accept) {
    report.phase = phase;
    const until = performance.now() + waitSeconds * 1000;
    while (performance.now() < until) {
      signal.throwIfAborted();
      check(host.child.exitCode === null && host.child.signalCode === null, 'Worker exited during ' + phase);
      const error = readMail(host.dir, 'worker-error', 4096);
      check(!error, 'Worker error during ' + phase + ' ' + (error ?? ''));
      const status = readMail(host.dir, mailName('status'), 256);
      if (status?.endsWith('\n') && status.startsWith(run + ' ' + scope.epoch + ' ')) report.lastStatus = status.trim();
      const proof = audit(host.dir);
      const row = parseVillageFrame(readMail(host.dir, mailName('out'), 320), scope);
      if (row && proof && row.phase === wanted && accept(row, proof)) return row;
      await delay(125, undefined, { signal });
    }
    throw Error('Timed out during ' + phase + (report.lastStatus ? ' (' + report.lastStatus + ')' : ''));
  }

  mkdirSync(root);
  try {
    signal.throwIfAborted();
    check(process.platform === 'win32' && entry(helper)?.isFile(), 'Expected the Windows worker hiding helper');
    check(!entry(join(source, rootXml)), 'Source must use archived stock dialogue');
    input = loadVillageSource(paths.training);
    report.priorCheckpoint = input.input.checkpoint.stem;
    check(sha256(read(join(source, 'bin', 'AnomalyDX11.exe'), 128 * 1024 * 1024)) === input.engine,
      'Source executable differs from the successful Medusa run');
    const overlay = renderVillageDialog(readFileSync(stockDialogs));
    report.pin = { engineSha256: input.engine, stockDialogSha256: dialogHash, overlaySha256: sha256(overlay) };
    const drive = provisionWorker(source, join(root, 'village-worker'));
    const restore = provisionWorker(source, join(root, 'village-restore-worker'));
    await stageTaskCheckpoint(input.input, drive);
    mkdirSync(join(drive, 'gamedata/configs/gameplay'), { recursive: true });
    writeFileSync(join(drive, rootXml), overlay, { flag: 'wx' });
    report.phase = 'boot-village';
    await boot(drive, 'drive');
    report.driverEpoch = scope.epoch;
    report.before = await wait('native-village-dialogue-ready', 'ready', (_, proof) => proof.seen.length === 0);
    signal.throwIfAborted();
    const arm = join(host.dir, mailName('arm') + '.txt');
    writeFileSync(arm + '.part', run + ' ' + scope.epoch + '\n', { flag: 'wx' });
    renameSync(arm + '.part', arm);
    report.completed = await wait('native-village-completion', 'complete', (row, proof) =>
      proof.complete && row.sequence > report.before.sequence && sameReward(row.reward, proof.reward) &&
      row.rewardPoolCount === report.before.rewardPoolCount + 1);
    report.phase = 'save-village-completion';
    const snapshot = await host.snapshot();
    check(readMail(host.dir, 'worker-snapshot-saved') === snapshot.stem + ' marshal\n',
      'Worker did not seal the exact village snapshot and Marshal companion');
    const driveMail = host.dir;
    await stop();
    const proof = audit(driveMail);
    check(proof?.complete && sameReward(proof.reward, report.completed.reward), 'Village audit changed during shutdown');
    report.checkpoint = snapshot.stem;
    await stageTaskCheckpoint(checkpointAt(drive, snapshot.stem), restore);
    report.phase = 'boot-village-restore';
    await boot(restore, 'restore', report.completed.reward);
    report.restoreEpoch = scope.epoch;
    report.restored = await wait('cold-restore-village-completion', 'complete', (row, cold) =>
      cold.seen.length === 0 && row.rewardPoolCount === report.completed.rewardPoolCount);
    const restoreMail = host.dir;
    await stop();
    check(audit(restoreMail)?.seen.length === 0, 'Village effects replayed during restore shutdown');
    report.phase = 'complete';
    report.passed = true;
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    try { await stop(); } catch (error) { report.shutdownError = error.message; }
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log('Report ' + reportPath);
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, medusa: { type: 'string' },
    root: { type: 'string' }, 'stock-dialogs': { type: 'string' }, 'wait-seconds': { type: 'string' } } });
  const signal = new AbortController();
  const interrupt = () => signal.abort(Error('Village run interrupted'));
  process.on('SIGINT', interrupt);
  try {
    await runTrainingVillageLive({ ...values, stockDialogs: values['stock-dialogs'],
      waitSeconds: values['wait-seconds'] === undefined ? 120 : Number(values['wait-seconds']) }, { signal: signal.signal });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally { process.off('SIGINT', interrupt); }
}
