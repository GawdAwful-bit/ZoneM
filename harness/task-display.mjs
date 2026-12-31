import { backgroundGame } from './background-client.mjs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { startBridge } from '../client/bridge.mjs';
import { connect } from '../client/session.mjs';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { prepareGame } from '../launcher/controller.mjs';
import { startServer } from '../src/server.mjs';
import { openTraining } from '../src/training.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';
import { openTaskProjectionObserver, stageTaskProjection } from './task-projection.mjs';
import { trainingProjection, trainingReceiver } from './training-view.mjs';
import { entry, level, loadTrainingArtifacts, requireEvidence, runPaths, stageTaskCheckpoint, taskId,
  trainingIdentities } from './task-display-source.mjs';

const host = '127.0.0.1';
const disposable = { disposable: true };
const usage = 'Use Node 24+ on Windows with --live --source CLEAN_DISPOSABLE_GAME --training COMPLETED_TRAINING_DIR --root NEW_RUN_DIR';
const sidecar = new URL('./task-display.script', import.meta.url);
const scriptRoot = new URL('../client/gamedata/scripts/', import.meta.url);
const nonce = () => randomBytes(16).toString('hex');
const activeTask = row => row?.id === taskId && row.stage === 0 && row.status === 'selected';
const running = child => child.exitCode === null && child.signalCode === null;

export function parseNativeTaskDisplay(bytes, run) {
  if (!/^[a-f0-9]{32}$/.test(run ?? '') || typeof bytes !== 'string' || !bytes.endsWith('\nEND\n')) return;
  const row = /^ZM_TASK_DISPLAY_1 ([a-f0-9]{32}) ([1-9]\d{0,9}) (absent|visible|no-anchor|no-title|local-task|unexpected-spot|error) (0|[1-9]\d{0,4})\nEND\n$/.exec(bytes);
  requireEvidence(row && Number(row[2]) <= 2147483647 && Number(row[4]) < 65535, 'Malformed native task display readback');
  if (row[1] === run) return { seq: Number(row[2]), state: row[3], anchor: Number(row[4]) };
}

export function taskDisplayEvidence(sample, expected, previous) {
  return sample?.state === expected && (!previous || (sample.seq > previous.seq && sample.anchor === previous.anchor));
}

function mailboxFile(path, max = 512, fresh = false) {
  try {
    const info = entry(path);
    if (!info) return;
    requireEvidence(info.isFile() && info.nlink === 1 && info.size <= max, 'Invalid disposable mailbox file: ' + path);
    const age = Date.now() - info.mtimeMs;
    if (fresh && (age < -250 || age > 1000)) return;
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
  }
}

function launchReplica(game, args) {
  const child = spawn(join(game, 'bin', 'AnomalyDX11.exe'), args, { cwd: game, windowsHide: true, stdio: 'ignore' });
  const exited = new Promise(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  return { child, exited };
}

function denyTraining(frame) {
  requireEvidence(!Object.hasOwn(frame, 'training') && !Object.hasOwn(frame, 'objective'),
    'The authenticated nonowner received private training data');
}

export async function runTaskDisplay({ source, training, root, live, inspectSeconds = '0' }, parent) {
  requireEvidence(process.platform === 'win32' && live === true && source && training && root, usage);
  requireEvidence(/^(0|[1-9]\d?)$/.test(inspectSeconds) && Number(inspectSeconds) <= 60,
    'Use an inspection window from 0 to 60 seconds');
  const inspectionMs = 1000 * Number(inspectSeconds);
  const control = new AbortController();
  const helper = fileURLToPath(new URL('../dedicated/WorkerWindow.exe', import.meta.url));
  if (!inspectionMs) requireEvidence(entry(helper)?.isFile(), 'Build the Windows worker window helper before unattended testing');
  const signal = AbortSignal.any([control.signal, AbortSignal.timeout(360000), ...(parent ? [parent] : [])]);
  ({ source, training, root } = runPaths({ source, training, root }));
  const artifacts = loadTrainingArtifacts(training);
  signal.throwIfAborted();
  mkdirSync(root);
  const run = nonce();
  const report = { passed: false, run, task: taskId, checkpoint: artifacts.checkpoint.stem };
  const accounts = { alpha: nonce() + nonce(), bravo: nonce() + nonce() };
  const dbPath = join(root, 'training.sqlite');
  let worker, observer, db, server, nonowner, receiver, bridge, replica, boot, identities, mail;
  let keepalive;
  let armed = false, receiving = false, stopping = false, failure, error, workerEpoch;
  let ownerWelcome, ownerScenes = 0, delivered, nonownerWelcome, nonownerScenes = 0;
  const fail = issue => { failure ??= issue; };

  function health() {
    signal.throwIfAborted();
    if (failure) throw failure;
    if (worker) {
      requireEvidence(running(worker.child), 'The native task source exited early');
      requireEvidence(!mailboxFile(join(worker.dir, 'worker-error.txt'), 4096), 'The native task source reported an error');
    }
    if (replica && !stopping) requireEvidence(running(replica.child), 'The receiving game exited early');
  }

  async function until(label, predicate, ms = 90000) {
    const deadline = performance.now() + ms;
    do {
      health();
      const result = predicate();
      if (result) return result;
      await delay(65, undefined, { signal });
    } while (performance.now() < deadline);
    throw Error('Timed out waiting for ' + label);
  }

  function readNative() {
    const observed = parseNativeTaskDisplay(mailboxFile(join(mail, 'task-display-' + run + '.native'), 160, true), run);
    if (observed && !['absent', 'visible', 'no-anchor', 'no-title'].includes(observed.state))
      throw Error('Native receiving game returned ' + observed.state);
    return observed;
  }

  function config(id) {
    return { host, port: server.port, id, token: accounts[id], build: PLAYTEST, run };
  }

  function welcome(frame, id) {
    return frame.id === id && frame.worldId === identities.worldId && frame.characterId === identities[id] &&
      frame.spawn?.level === level;
  }

  function sampleNonowner(seq) {
    nonowner.send({ type: 'scene', seq, actions: [], restored: true,
      inventory: { hp: 1, weapon: 'none', loaded: 0, reserve: 0 } });
  }

  try {
    copyFileSync(artifacts.dbPath, dbPath, constants.COPYFILE_EXCL);
    artifacts.assertStopped();
    db = new DatabaseSync(dbPath);
    identities = trainingIdentities(db, artifacts);
    const ledger = openTraining(db);
    const workerGame = provisionWorker(source, join(root, 'task-worker'));
    const receiverGame = provisionWorker(source, join(root, 'task-receiver'));
    for (const game of [workerGame, receiverGame]) {
      mkdirSync(join(game, 'gamedata', 'scripts'), { recursive: true });
      stageTaskProjection(game, disposable);
    }
    const scripts = join(receiverGame, 'gamedata', 'scripts');
    for (const name of ['zonem.script', 'zonem_render.script', 'zonem_loot.script', 'zonem_loadout.script']) {
      copyFileSync(new URL(name, scriptRoot), join(scripts, name), constants.COPYFILE_EXCL);
    }
    writeFileSync(join(scripts, 'zonem_task_display.script'), readFileSync(sidecar, 'utf8').replace('__TASK_DISPLAY_RUN__', run), { flag: 'wx' });
    await stageTaskCheckpoint(artifacts, workerGame);
    const workerMail = join(workerGame, 'appdata', 'zonem');
    mkdirSync(workerMail);
    writeFileSync(join(workerMail, 'test.flag'), '', { flag: 'wx' });
    observer = openTaskProjectionObserver(workerMail, disposable);
    health();
    worker = await startWorker(workerGame, { level, persist: true, authorizeBoot(scope) {
      workerEpoch = scope.epoch;
      return !signal.aborted && scope.level === level && workerEpoch !== artifacts.source && workerEpoch !== artifacts.loaded;
    } });
    report.workerEpoch = workerEpoch;
    report.sourceObservation = await until('a fresh native source task with the pinned stock objective', () => {
      const row = observer.read();
      return row?.active && row;
    });

    const projection = trainingProjection({ ledger, disposable: true, observer: { read: () => armed ? observer.read() : undefined } });
    server = await startServer({ host, port: 0, playtest: true, accounts, dbPath, maxPlayers: 2, training: projection });
    nonowner = connect(config('bravo'), cordonSpawn(1), frame => {
      if (frame.type === 'error') throw Error('Nonowner login or scene rejected: ' + frame.code);
      if (frame.type === 'welcome') {
        requireEvidence(!nonownerWelcome && welcome(frame, 'bravo'), 'Unexpected nonowner identity');
        denyTraining(frame);
        nonownerWelcome = true;
      } else if (frame.type === 'scene') {
        denyTraining(frame);
        nonownerScenes++;
      }
    }, fail);
    await until('the authenticated nonowner welcome', () => nonownerWelcome, 10000);
    keepalive = setInterval(() => nonowner.send({ type: 'ping' }), 3000);
    keepalive.unref();
    sampleNonowner(1);
    await until('a nonowner scene before projection', () => nonownerScenes === 1, 10000);

    mail = join(receiverGame, 'appdata', 'zonem');
    mkdirSync(mail, { recursive: true });
    for (const [name, contents] of [['test.flag', ''], ['replica.txt', 'client'], ['task-display.flag', run + '\n']]) {
      writeFileSync(join(mail, name), contents, { flag: 'wx' });
    }
    boot = prepareGame(receiverGame);
    bridge = startBridge(mail, config('alpha'), {
      onError: fail,
      onEvent(frame) {
        if (stopping) return;
        if (frame.type === 'retry' || frame.type === 'outside') throw Error('Receiving bridge lost its original online session');
        if (frame.type === 'welcome') {
          requireEvidence(!ownerWelcome && welcome(frame, 'alpha') && activeTask(frame.training), 'Unexpected owner identity or receipt');
          ownerWelcome = true;
        }
        if (frame.type === 'scene') {
          requireEvidence(ownerWelcome && activeTask(frame.training), 'The owner lost the training receipt');
          ownerScenes++;
          if (!receiving) requireEvidence(!Object.hasOwn(frame, 'objective'), 'Objective reached the client before arming');
          if (receiving && receiver.receive(frame) && frame.objective?.active) delivered = frame.objective.seq;
        }
      },
    });
    replica = launchReplica(receiverGame, boot.args);
    if (!inspectionMs) backgroundGame(helper, receiverGame, replica.child, control);
    replica.exited.then(result => { if (result.error) fail(result.error); });

    report.baseline = await until('a clean owner baseline and native scene', () => {
      const observed = readNative();
      requireEvidence(observed?.state !== 'visible', 'Marker existed before authenticated projection');
      return ownerScenes > 0 && taskDisplayEvidence(observed, 'absent') && observed;
    });
    receiver = trainingReceiver(mail, disposable);
    receiving = armed = true;
    report.visible = await until('the native localized secondary task marker', () => {
      const observed = readNative(), status = receiver.status();
      return delivered && status?.state === 'visible' &&
        taskDisplayEvidence(observed, 'visible', report.baseline) && { ...observed, objectiveSeq: status.seq };
    }, 20000);

    sampleNonowner(2);
    await until('a nonowner scene during owner projection', () => nonownerScenes === 2, 5000);
    requireEvidence(receiver.status()?.state === 'visible' && taskDisplayEvidence(readNative(), 'visible', report.baseline),
      'Owner marker was not visible during the nonowner scene check');
    if (inspectionMs) {
      console.log('Native marker visible. Open the PDA map and enable secondary objectives for manual inspection.');
      await delay(inspectionMs, undefined, { signal });
      health();
      requireEvidence(receiver.status()?.state === 'visible' && taskDisplayEvidence(readNative(), 'visible', report.baseline),
        'Marker did not remain visible through the inspection window');
    }
    report.nonownerScenes = nonownerScenes;
    report.ownerOnly = true;

    await until('the stock objective immediately before withdrawal', () => observer.read()?.active, 3000);
    const beforeWithdrawal = ownerScenes;
    armed = false;
    report.withdrawn = await until('native marker expiry while the owner stays online', () => {
      const observed = readNative(), status = receiver.status();
      return ownerScenes > beforeWithdrawal && mailboxFile(join(mail, 'link.txt')) === 'online' &&
        status?.state === 'expired' && status.seq >= report.visible.objectiveSeq &&
        taskDisplayEvidence(observed, 'absent', report.visible) &&
        { ...observed, objectiveSeq: status.seq };
    }, 15000);
    await until('the stock objective still active after withdrawal', () => observer.read()?.active, 3000);
    receiver.close();

    stopping = true;
    bridge.issue('quit');
    const result = await Promise.race([replica.exited, delay(15000, { timeout: true }, { ref: false, signal })]);
    requireEvidence(result.code === 0 && result.signal === null, 'Receiving game did not exit cleanly');
    report.passed = true;
  } catch (issue) {
    error = issue;
    report.error = issue.message;
  } finally {
    const cleanupErrors = [];
    async function cleanup(action) {
      try { await action(); } catch (issue) { cleanupErrors.push(issue.message); }
    }
    stopping = true;
    await cleanup(() => receiver?.close());
    await cleanup(() => bridge?.stop());
    clearInterval(keepalive);
    await cleanup(() => nonowner?.close());
    await cleanup(() => observer?.close());
    await Promise.all([
      cleanup(async () => {
        if (replica && running(replica.child)) {
          replica.child.kill();
          await replica.exited;
        }
        boot?.restore();
      }),
      cleanup(async () => {
        if (!worker) return;
        await worker.stop();
        requireEvidence(worker.child.exitCode === 0 && worker.child.signalCode === null &&
          !entry(join(root, 'task-worker', '.zonem-host.lock')), 'Source worker did not stop cleanly');
      }),
      cleanup(async () => { await server?.close(); db?.close(); }),
    ]);
    if (cleanupErrors.length) {
      report.passed = false;
      report.cleanupErrors = cleanupErrors;
      error ??= Error(cleanupErrors.join('\n'));
    }
    writeFileSync(join(root, 'task-display-report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
  if (error) throw error;
  return report;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { source: { type: 'string' }, training: { type: 'string' },
    root: { type: 'string' }, live: { type: 'boolean' }, 'inspect-seconds': { type: 'string' } } });
  const controller = new AbortController();
  const interrupt = () => controller.abort(Error('Interrupted'));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const report = await runTaskDisplay({ ...values, inspectSeconds: values['inspect-seconds'] }, controller.signal);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
