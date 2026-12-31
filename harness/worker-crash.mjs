import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants, copyFileSync, createReadStream, appendFileSync, lstatSync, mkdirSync, readFileSync,
  realpathSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createPopulation } from '../src/population.mjs';

const level = 'l01_escape';
const workerModule = new URL('../dedicated/worker.mjs', import.meta.url).href;
const serverModule = new URL('../dedicated/server.mjs', import.meta.url).href;
const supervisor = fileURLToPath(new URL('../dedicated/supervisor.mjs', import.meta.url));
const windowHelper = fileURLToPath(new URL('../dedicated/WorkerWindow.exe', import.meta.url));
const probe = fileURLToPath(new URL('./squad-world.script', import.meta.url));
const lock = '.zonem-host.lock';
const manifest = 'zonem-' + level + '.json';
const journal = '.zonem-' + level + '-cleanup.json';
const runConfig = 'crash-harness.json';
const attemptsLog = 'crash-events.jsonl';
const snapshotLog = 'World snapshot committed in ' + level;
const data = root => join(root, 'worker', 'appdata');
const saved = root => join(data(root), 'zonem_saves');
const io = root => join(data(root), 'zonem');
const statusPath = root => join(root, 'logs', 'server.log');
const stamp = /^zonem_l01_escape_[a-f0-9]{32}$/;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function entry(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function read(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
  }
}

function events(root) {
  return (read(join(root, attemptsLog)) ?? '').split('\n').slice(0, -1).map(line => JSON.parse(line));
}

function saveState(root) {
  const raw = read(join(saved(root), manifest));
  if (raw) return { raw, digest: sha256(raw), value: JSON.parse(raw) };
}

async function verifyGeneration(root, generation) {
  assert.ok(generation?.version === 1 && generation.level === level && stamp.test(generation.stem),
    'Expected a committed Cordon manifest');
  for (const [suffix, fingerprint] of [['.scop', generation], ['.scoc', generation.companion]]) {
    const path = join(saved(root), generation.stem + suffix);
    const info = entry(path);
    assert.ok(info?.isFile() && fingerprint && info.size > 0 && info.size === fingerprint.size,
      'Missing or incomplete committed save: ' + path);
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(path)) hash.update(bytes);
    assert.equal(hash.digest('hex'), fingerprint.sha256, 'Corrupt committed save: ' + path);
  }
}

function idle(root) {
  return !entry(join(io(root), 'quit.txt')) && !entry(join(io(root), 'snapshot.txt')) &&
    !entry(join(saved(root), journal));
}

// Loaded by the real supervisor in its disposable dedicated Node child.
// Holds the native ChildProcess handle. No callers provide an OS PID to kill.
export async function runCrashServer(root) {
  const settings = JSON.parse(readFileSync(join(root, runConfig), 'utf8'));
  const worker = join(realpathSync(root), 'worker');
  const ownToken = randomUUID();
  let ownedChild, poll;
  const log = (event, fields = {}) => appendFileSync(join(root, attemptsLog),
    JSON.stringify({ event, owner: process.pid, instance: ownToken, ...fields }) + '\n');
  const hookKey = Symbol.for('zonem.worker-crash.spawn');
  globalThis[hookKey] = function spawnOwned(executable, args, options) {
    const privateExecutable = join(worker, 'bin', 'AnomalyDX11.exe');
    if (ownedChild?.pid && executable === windowHelper &&
        args.length === 4 && args[0] === '-WorkerId' && args[1] === String(ownedChild.pid) &&
        args[2] === '-WorkerExe' && args[3] === privateExecutable)
      return spawn(executable, args, options);
    if (executable !== privateExecutable || options.cwd !== worker || ownedChild)
      throw Error('Crash harness refused to instrument anything except its single private worker launch.');
    rmSync(join(io(root), 'squad-world-out.txt'), { force: true });
    const state = saveState(root);
    const launch = args.find(arg => /^server\(.+\/single\/alife\/(?:new|load)\)$/.test(arg));
    const fixtureArgs = [settings.fixture, JSON.stringify(args)];
    ownedChild = settings.fixture ? spawn(process.execPath, fixtureArgs, options) : spawn(executable, args, options);
    const child = ownedChild;
    child.once('spawn', () => log('worker-start', {
      pid: child.pid, launch, digest: state?.digest ?? null,
      epoch: read(join(io(root), 'worker-epoch.txt'))?.trim(),
    }));
    child.once('close', (code, signal) => log('worker-exit', { pid: child.pid, code, signal }));
    return child;
  };

  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === workerModule && specifier === 'node:child_process') {
        const code = "export const spawn = globalThis[Symbol.for('zonem.worker-crash.spawn')];";
        return { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
      if (settings.fixture && url === serverModule) {
        const clock = 'const setTimeout = (fn, ms, ...args) => globalThis.setTimeout(fn, ms === 30000 ? 1000 : ms, ...args);\n';
        return { ...result, source: clock + result.source.toString() };
      }
      return result;
    },
  });
  process.once('exit', code => {
    log('server-exit', { code, lockPresent: Boolean(entry(join(worker, lock))),
      digest: saveState(root)?.digest ?? null, idle: idle(root) });
  });
  poll = setInterval(() => {
    try {
      if (read(join(root, 'worker-crash-stop.txt')) === settings.token + '\n') {
        clearInterval(poll);
        process.emit('SIGTERM');
        return;
      }
      const request = read(join(root, 'worker-crash-request.json'));
      if (!request) return;
      let body;
      try { body = JSON.parse(request); } catch { return; }
      if (body.token !== settings.token || body.instance !== ownToken) return;
      const child = ownedChild;
      const state = saveState(root);
      assert.ok(child?.pid && child.exitCode === null && child.signalCode === null, 'Private worker is already stopped.');
      assert.ok(idle(root) && state?.digest === body.digest, 'Worker had a pending save or changed its committed manifest.');
      assert.match(body.tag, /^[a-f0-9]{32}$/);
      assert.ok(Number.isInteger(body.id) && body.id >= 1 && body.id <= 65534);
      rmSync(join(root, 'worker-crash-request.json'));
      writeFileSync(join(io(root), 'squad-world-control.txt'), 'restore ' + body.tag + ' ' + body.id + '\n');
      assert.ok(child.kill('SIGKILL'), 'Could not terminate the private child handle.');
      log('native-crash', { pid: child.pid, stem: state.value.stem, digest: state.digest, idle: true });
    } catch (error) {
      log('instrumentation-error', { message: error.message });
      clearInterval(poll);
      process.emit('SIGTERM');
    }
  }, 40);
  poll.unref();

  try {
    const { run } = await import(serverModule);
    const app = await run(root);
    log('server-ready');
    return app;
  } catch (error) {
    clearInterval(poll);
    throw error;
  } finally {
    hooks.deregister();
  }
}

async function loopbackPort() {
  const listener = createServer();
  try {
    await new Promise((ready, fail) => {
      listener.once('error', fail);
      listener.listen(0, '127.0.0.1', ready);
    });
    return listener.address().port;
  } finally {
    if (listener.listening) await new Promise(done => listener.close(done));
  }
}

function allocate(source, root) {
  source = realpathSync(source);
  const requested = resolve(root);
  const parent = realpathSync(dirname(requested));
  root = join(parent, relative(dirname(requested), requested));
  const suffix = relative(source, root);
  assert.ok(!entry(root), 'Use a new disposable run root.');
  assert.ok(suffix && (isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + sep)),
    'Keep the run root outside the source game.');
  mkdirSync(root);
  return { source, root };
}

function launchSupervisor(root) {
  const child = spawn(process.execPath, [supervisor, '--directory', root, '--max-restarts', '1',
    '--backoff-ms', '500', '--stop-timeout-ms', '170000'],
  { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const log = join(root, 'supervisor.log');
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', chunk => appendFileSync(log, chunk));
  const state = {};
  child.once('error', error => { state.error = error; });
  child.once('close', (code, signal) => { state.closed = { code, signal }; });
  return state;
}

async function waitFor(description, poll, { timeout, signal, launcher, allowClose = false }) {
  const until = performance.now() + timeout;
  do {
    signal?.throwIfAborted();
    if (launcher.error) throw launcher.error;
    const value = poll();
    if (value) return value;
    if (launcher.closed && !allowClose) throw Error('Supervisor exited while waiting for ' + description);
    await delay(50, undefined, { signal });
  } while (performance.now() < until);
  throw Error('Timed out waiting for ' + description);
}

function livePopulation(root) {
  const parser = createPopulation(level);
  return () => {
    const text = read(join(io(root), 'population-out.txt'));
    if (!parser.ingest(text, performance.now())) return;
    const rows = text.trimEnd().split('\n');
    if (rows.slice(1, -1).some(line => Number(line.split(/[ \t]+/)[6]) > 0)) return Number(rows[0]);
  };
}

export async function runWorkerCrash({ source, root, signal, fixture, timeout = 150000 }) {
  signal?.throwIfAborted();
  ({ source, root } = allocate(source, root));
  const token = randomUUID();
  const tag = randomBytes(16).toString('hex');
  const report = { passed: false, native: !fixture };
  let launcher;
  try {
    const { provisionWorker } = await import(workerModule);
    const { parseSquadFrame, sameSquad } = await import('./squad-world.mjs');
    const worker = provisionWorker(source, join(root, 'worker'));
    const scripts = join(worker, 'gamedata', 'scripts');
    mkdirSync(scripts, { recursive: true });
    copyFileSync(probe, join(scripts, 'zonem_squad_world_probe.script'), constants.COPYFILE_EXCL);
    mkdirSync(io(root), { recursive: true });
    writeFileSync(join(io(root), 'squad-world-control.txt'), 'select ' + tag + '\n', { flag: 'wx' });
    writeFileSync(join(root, runConfig), JSON.stringify({ token, fixture }), { flag: 'wx', mode: 0o600 });
    writeFileSync(join(root, 'server.mjs'), 'export { runCrashServer as run } from ' + JSON.stringify(import.meta.url) + ';\n',
      { flag: 'wx' });
    writeFileSync(join(root, 'server.cfg'), [
      'name=ZoneM worker crash fixture', 'host=127.0.0.1', 'port=' + await loopbackPort(),
      'simulationGame=worker', 'persistSimulation=true', 'snapshotSeconds=30', '',
    ].join('\n'), { flag: 'wx' });

    signal?.throwIfAborted();
    launcher = launchSupervisor(root);
    const wait = (description, poll) => waitFor(description, () => {
      const fault = events(root).find(event => event.event === 'instrumentation-error');
      if (fault) throw Error(fault.message);
      return poll();
    }, { timeout, signal, launcher });
    const getEvents = name => events(root).filter(event => event.event === name);
    const first = await wait('first dedicated generation', () => getEvents('server-ready')[0]);
    const firstWorker = getEvents('worker-start')[0];
    assert.equal(firstWorker.instance, first.instance);

    const selected = await wait('stock squad tag', () => {
      const frame = parseSquadFrame(read(join(io(root), 'squad-world-out.txt')), tag);
      if (frame?.status === 'selected') return frame;
    });
    const countCommits = () => (read(statusPath(root)) ?? '').split(/\r?\n/)
      .filter(line => line.endsWith(snapshotLog)).length;
    // A save already in progress could have captured its Lua state before selection.
    const baselineCommits = countCommits() + Number(!idle(root));
    const checkpoint = await wait('a scheduled native checkpoint after tagging', () => {
      const state = saveState(root);
      if (countCommits() > baselineCommits && idle(root) && state) return state;
    });
    await verifyGeneration(root, checkpoint.value);
    assert.equal(read(join(io(root), 'worker-snapshot-saved.txt')), checkpoint.value.stem + ' marshal\n');
    const beforeCrash = livePopulation(root);
    const firstAfterCommit = await wait('native population after the checkpoint', beforeCrash);
    const advancedAfterCommit = await wait('native population advancing before the crash', beforeCrash);
    assert.ok(advancedAfterCommit > firstAfterCommit);
    report.committed = checkpoint.value;

    writeFileSync(join(root, 'worker-crash-request.json'), JSON.stringify({
      token, instance: first.instance, digest: checkpoint.digest, tag, id: selected.id,
    }), { flag: 'wx' });
    const crash = await wait('abrupt termination of the first native child', () => getEvents('native-crash')[0]);
    assert.equal(crash.pid, firstWorker.pid);
    assert.equal(crash.instance, first.instance);
    assert.equal(crash.digest, checkpoint.digest);
    assert.equal(crash.idle, true);
    const oldExit = await wait('first server exit after worker loss', () => getEvents('server-exit')[0]);
    const workerExit = getEvents('worker-exit')[0];
    assert.equal(workerExit.instance, first.instance);
    assert.equal(workerExit.pid, firstWorker.pid);
    assert.ok(workerExit.signal || workerExit.code !== 0, 'The native worker unexpectedly exited cleanly.');
    assert.equal(oldExit.instance, first.instance);
    assert.equal(oldExit.code, 1);
    assert.equal(oldExit.lockPresent, false);
    assert.equal(oldExit.idle, true);
    assert.equal(oldExit.digest, checkpoint.digest);
    report.crash = { worker: workerExit, server: oldExit, noPendingSave: crash.idle,
      firstAfterCommit, advancedAfterCommit };

    const second = await wait('supervised dedicated restart', () => getEvents('server-ready')[1]);
    const secondWorker = getEvents('worker-start')[1];
    assert.notEqual(second.instance, first.instance);
    assert.equal(secondWorker.instance, second.instance);
    assert.notEqual(secondWorker.epoch, firstWorker.epoch);
    assert.equal(secondWorker.launch, 'server(' + checkpoint.value.stem + '/single/alife/load)');
    assert.equal(secondWorker.digest, checkpoint.digest);
    const recoveredPopulation = livePopulation(root);
    const firstSequence = await wait('first recovered native population', recoveredPopulation);
    const advancingSequence = await wait('advancing recovered native population', recoveredPopulation);
    assert.ok(advancingSequence > firstSequence);
    const restored = await wait('saved native squad tag after restart', () => {
      const frame = parseSquadFrame(read(join(io(root), 'squad-world-out.txt')), tag);
      if (frame?.status === 'restored') return frame;
    });
    assert.ok(sameSquad(selected, restored), 'The restart did not recover the tagged stock commander and roster.');
    report.recovery = { launch: secondWorker.launch, firstSequence, advancingSequence, squad: restored };

    // Signal only the disposable supervisor child through its private stop mailbox.
    const beforeStop = saveState(root);
    writeFileSync(join(root, 'worker-crash-stop.txt'), token + '\n', { flag: 'wx' });
    const exit = await waitFor('graceful shutdown after recovery', () => launcher.closed,
      { timeout, signal, launcher, allowClose: true });
    assert.deepEqual(exit, { code: 0, signal: null });
    assert.equal(getEvents('worker-start').length, 2, 'Expected exactly one native replacement.');
    assert.match(read(join(root, 'supervisor.log')), /Server exited \(1\)\. Restart 1 of 1/);
    assert.match(read(join(root, 'supervisor.log')), /The Anomaly simulation exited in l01_escape/);
    assert.ok(!entry(join(worker, lock)));
    const final = saveState(root).value;
    assert.notEqual(final.stem, beforeStop.value.stem);
    const latestLive = read(join(io(root), 'worker-snapshot-saved.txt'));
    assert.ok(final.previous?.stem === beforeStop.value.stem || latestLive === final.previous?.stem + ' marshal\n',
      'Graceful shutdown lost the recovered save lineage.');
    assert.equal(read(join(io(root), 'worker-saved.txt')), final.stem + ' marshal\n');
    await verifyGeneration(root, final);
    await verifyGeneration(root, final.previous);
    report.shutdown = final;
    report.passed = true;
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    try {
      if (launcher && !launcher.closed && !launcher.error) {
        if (!entry(join(root, 'worker-crash-stop.txt')))
          writeFileSync(join(root, 'worker-crash-stop.txt'), token + '\n', { flag: 'wx' });
        await waitFor('disposable supervisor cleanup', () => launcher.closed,
          { timeout: Math.max(timeout, 160000), launcher, allowClose: true });
      }
    } catch (error) {
      report.cleanupError = error.message;
      if (!report.error) throw error;
    } finally {
      writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
      console.log('Worker crash report written to ' + join(root, 'report.json'));
    }
  }
}

if (import.meta.main) {
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    const { values } = parseArgs({ options: {
      live: { type: 'boolean' }, help: { type: 'boolean' }, source: { type: 'string' }, root: { type: 'string' },
    } });
    if (values.help) console.log('Usage: node harness/worker-crash.mjs --live --source DIR --root NEW_DIR');
    else {
      assert.ok(values.live && values.source && values.root, 'Specify --live, --source and --root for the disposable native crash run.');
      await runWorkerCrash({ ...values, signal: abort.signal });
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
