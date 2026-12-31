import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { run } from '../dedicated/server.mjs';
import { provisionWorker } from '../dedicated/worker.mjs';
import { createPopulation } from '../src/population.mjs';
import { PLAYTEST } from '../src/world.mjs';

const level = 'l01_escape';
const host = '127.0.0.1';
const player = 'autosave-observer';
const snapshotSeconds = 30;
const interval = 100;
const lockFile = '.zonem-host.lock';

function requireEvidence(condition, message) {
  if (!condition) throw Error(message);
}

function entry(path, options = {}) {
  return lstatSync(path, { ...options, throwIfNoEntry: false });
}

function read(path, { native = false } = {}) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || (native && ['EBUSY', 'EPERM', 'EACCES'].includes(error.code))) return;
    throw error;
  }
}

async function waitFor(label, sample, timeout) {
  const limit = performance.now() + timeout;
  do {
    const value = sample();
    if (value) return value;
    await delay(interval);
  } while (performance.now() < limit);
  throw Error('Timed out waiting for ' + label);
}

async function loopbackPort() {
  const probe = net.createServer();
  try {
    await new Promise((ready, fail) => {
      probe.once('error', fail);
      probe.listen(0, host, ready);
    });
    return probe.address().port;
  } finally {
    if (probe.listening) await new Promise(done => probe.close(done));
  }
}

function connect(port, token) {
  const socket = net.createConnection({ host, port });
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  let welcome, tick, failure;
  let ended = false;
  const pulse = setInterval(() => {
    if (!socket.connecting && !socket.writableEnded && !socket.destroyed) socket.write('{"type":"ping"}\n');
  }, 1500);
  pulse.unref();
  const closed = new Promise(done => socket.once('close', () => {
    ended = true;
    lines.close();
    clearInterval(pulse);
    done();
  }));
  socket.on('error', error => { failure ??= error; });
  socket.once('connect', () => {
    socket.write(JSON.stringify({
      type: 'join', id: player, token, v: 1, build: PLAYTEST, level, x: 0, y: 0, z: 0,
    }) + '\n');
  });
  lines.on('line', line => {
    try {
      const message = JSON.parse(line);
      if (message.type === 'welcome') {
        requireEvidence(!welcome && message.id === player && message.spawn?.level === level &&
          typeof message.characterId === 'string' && typeof message.worldId === 'string',
        'Unexpected observer welcome');
        welcome = message;
      }
      if (message.type === 'state') {
        requireEvidence(welcome && Number.isSafeInteger(message.tick) && (tick === undefined || message.tick > tick) &&
          message.players?.some(pose => pose.id === player && pose.level === level), 'Invalid observer gameplay snapshot');
        tick = message.tick;
      }
      if (message.type === 'error') throw Error('Observer received server error ' + message.code);
    } catch (error) {
      failure ??= error;
      socket.destroy();
    }
  });
  return {
    tick() {
      if (failure) throw failure;
      requireEvidence(!ended, 'Observer disconnected before the live snapshots completed');
      return tick;
    },
    async close(graceful, timeout) {
      if (graceful && !ended) {
        socket.end();
        try {
          await waitFor('observer disconnect', () => ended, timeout);
        } finally {
          if (!ended) socket.destroy();
        }
      } else socket.destroy();
      await closed;
    },
  };
}

function workerIdentity(lock) {
  const file = entry(lock, { bigint: true });
  if (file?.isFile()) return [file.dev, file.ino, file.birthtimeNs].join(':');
}

function populationSample(directory) {
  const parser = createPopulation(level);
  let frame;
  return () => {
    const text = read(join(directory, 'population-out.txt'), { native: true });
    if (!parser.ingest(text, performance.now())) return frame;
    const lines = text.split('\n');
    const living = lines.slice(1, -2).filter(line => Number(line.split(/[ \t]+/)[6]) > 0).length;
    frame = { sequence: Number(lines[0]), living };
    return frame;
  };
}

function fingerprintFields(record) {
  return Number.isSafeInteger(record?.size) && record.size > 0 && /^[0-9a-f]{64}$/.test(record.sha256);
}

function validGeneration(record) {
  return record?.version === 1 && record.level === level &&
    /^zonem_l01_escape_[0-9a-f]{32}$/.test(record.stem) && fingerprintFields(record) &&
    (record.companion === null || fingerprintFields(record.companion));
}

async function verifyFile(path, record) {
  const file = entry(path);
  requireEvidence(file?.isFile() && file.size === record.size, 'Native save size mismatch: ' + path);
  const sha256 = createHash('sha256');
  for await (const bytes of createReadStream(path)) sha256.update(bytes);
  requireEvidence(sha256.digest('hex') === record.sha256, 'Native save checksum mismatch: ' + path);
}

async function verifyGeneration(saves, record) {
  requireEvidence(validGeneration(record), 'Invalid native save generation');
  const stem = join(saves, record.stem);
  await verifyFile(stem + '.scop', record);
  if (record.companion) await verifyFile(stem + '.scoc', record.companion);
  else requireEvidence(!entry(stem + '.scoc'), 'Native generation has an untracked sidecar');
}

function verifyPrevious(current, previous) {
  const retained = current.previous;
  if (!previous) {
    requireEvidence(retained === undefined, 'First live save unexpectedly has a previous generation');
    return;
  }
  requireEvidence(validGeneration(retained) && current.stem !== previous.stem && retained.stem === previous.stem &&
    retained.size === previous.size && retained.sha256 === previous.sha256 &&
    retained.companion?.size === previous.companion?.size &&
    retained.companion?.sha256 === previous.companion?.sha256,
  'Manifest did not retain the previous generation and fingerprints');
}

function requireCleanSave(saves, directory) {
  for (const path of [join(saves, '.zonem-' + level + '-cleanup.json'), join(directory, 'snapshot.txt')])
    requireEvidence(!entry(path), 'Save left a pending transaction: ' + path);
}

function initialize(source, requested) {
  source = realpathSync(source);
  const absolute = resolve(requested);
  const root = join(realpathSync(dirname(absolute)), relative(dirname(absolute), absolute));
  const fromSource = relative(source, root);
  requireEvidence(!entry(root), 'The autosave run root must be new.');
  requireEvidence(fromSource && (isAbsolute(fromSource) || fromSource === '..' || fromSource.startsWith('..' + sep)),
    'Place the autosave run root outside the source.');
  requireEvidence(root === root.trim() && !/[\r\n]/.test(root), 'Run root cannot be written to server.cfg.');
  mkdirSync(root);
  return { source, root };
}

export async function runLiveSnapshots({ source, root }, { start = run, timeout = 95000, observed } = {}) {
  ({ source, root } = initialize(source, root));
  const report = { level, snapshotSeconds, live: [], passed: false };
  const worker = join(root, 'worker');
  const data = join(worker, 'appdata');
  const directory = join(data, 'zonem');
  const saves = join(data, 'zonem_saves');
  const manifest = join(saves, 'zonem-' + level + '.json');
  const lock = join(worker, lockFile);
  const serverLog = join(root, 'logs', 'server.log');
  const readManifest = () => {
    const raw = read(manifest);
    if (raw !== undefined) return JSON.parse(raw);
  };
  let app, observer;
  try {
    provisionWorker(source, worker);
    const token = randomBytes(32).toString('hex');
    writeFileSync(join(root, 'accounts.json'), JSON.stringify({ [player]: token }) + '\n', { flag: 'wx', mode: 0o600 });
    writeFileSync(join(root, 'server.cfg'), [
      'name=ZoneM live snapshot harness', 'host=' + host, 'port=' + await loopbackPort(),
      'simulationGame=' + worker, 'persistSimulation=true', 'snapshotSeconds=' + snapshotSeconds, '',
    ].join('\n'), { flag: 'wx' });

    app = await start(root);
    const originalWorker = workerIdentity(lock);
    requireEvidence(originalWorker && !readManifest(), 'Expected a fresh running Cordon worker');
    observer = connect(app.server.port, token);
    const samplePopulation = populationSample(directory);
    function measure() {
      requireEvidence(workerIdentity(lock) === originalWorker, 'Cordon worker changed during live autosave');
      const tick = observer.tick();
      const frame = samplePopulation();
      if (tick !== undefined && frame?.living) return { tick, ...frame };
    }
    let before = await waitFor('gameplay tick and living Cordon population', measure, timeout);
    let first, previous;
    for (let generation = 1; generation <= 2; generation++) {
      observed?.(generation);
      const current = await waitFor('scheduled save ' + generation, () => {
        const sample = measure();
        const requested = entry(join(directory, 'snapshot.txt'));
        const saved = readManifest();
        const log = read(serverLog) ?? '';
        requireEvidence(!log.includes('Audit save-error'), 'Dedicated server reported a persistence error');
        const completed = log.split(/\r?\n/).filter(line => line.endsWith('World snapshot committed in ' + level)).length;
        requireEvidence(completed <= generation, 'Observed more scheduled commits than expected');
        if (completed === generation && saved && saved.stem !== previous?.stem) return saved;
        if (!requested && (!saved || saved.stem === previous?.stem) && sample) before = sample;
      }, timeout);
      requireEvidence(validGeneration(current) && current.companion !== null, 'Scheduled save lacks native script state');
      verifyPrevious(current, previous);
      requireEvidence(read(join(directory, 'worker-snapshot-saved.txt'), { native: true }) === current.stem + ' marshal\n',
        'Missing native live save acknowledgement');
      requireCleanSave(saves, directory);

      const boundary = measure();
      const after = await waitFor('advanced gameplay tick and population after save ' + generation, () => {
        const sample = measure();
        if (sample && sample.tick > (boundary?.tick ?? before.tick) &&
            sample.sequence > (boundary?.sequence ?? before.sequence)) return sample;
      }, timeout);
      await verifyGeneration(saves, current);
      if (previous) await verifyGeneration(saves, current.previous);
      requireEvidence(app.server.stats().online === 1, 'Observer was not online across the scheduled save');
      report.live.push({ generation, stem: current.stem, before, after });
      console.log('Verified scheduled Cordon save ' + generation + ': ' + current.stem);
      first ??= current;
      previous = current;
      before = after;
    }

    await observer.close(true, timeout);
    observer = undefined;
    await waitFor('server-side observer departure', () => app.server.stats().online === 0, timeout);
    await app.stop();
    await waitFor('Cordon worker lock release', () => !entry(lock), timeout);
    app = undefined;
    const final = readManifest();
    requireEvidence(validGeneration(final) && final.stem !== first.stem, 'Missing distinct graceful shutdown save');
    verifyPrevious(final, previous);
    const ack = read(join(directory, 'worker-saved.txt'));
    requireEvidence(ack === final.stem + ' native\n' || (ack === final.stem + ' marshal\n' && final.companion),
      'Missing native shutdown save acknowledgement');
    await verifyGeneration(saves, final);
    await verifyGeneration(saves, final.previous);
    requireCleanSave(saves, directory);
    for (const suffix of ['.scop', '.scoc', '.dds'])
      requireEvidence(!entry(join(saves, first.stem + suffix)), 'First generation survived final rotation');
    report.shutdown = { stem: final.stem, retained: final.previous.stem, retired: first.stem };
    report.passed = true;
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    try {
      await observer?.close(false, timeout);
      if (app) {
        await app.stop();
        await waitFor('Cordon worker cleanup', () => !entry(lock), timeout);
      }
    } catch (error) {
      report.cleanupError = error.message;
      if (!report.error) throw error;
    } finally {
      writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
      console.log('Autosave report written to ' + join(root, 'report.json'));
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: 'string' }, root: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node harness/live-snapshots.mjs --source DIR --root NEW_DIR');
    return;
  }
  requireEvidence(values.source && values.root, 'Specify --source and --root.');
  await runLiveSnapshots(values);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
