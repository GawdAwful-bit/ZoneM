import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { copyFile, cp, link, mkdir, readdir, rm, unlink } from 'node:fs/promises';
import net from 'node:net';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { matches, readRender } from './pair.mjs';

const host = '127.0.0.1';
const level = 'l01_escape';
const ids = ['alpha', 'bravo'];
const backoff = 4000;
const usage = 'Usage: node harness/game-supervised.mjs --alpha LAUNCHER --bravo LAUNCHER --server PACKAGE --root NEW_DIRECTORY [--worker WORKER_GAME] [--link-archives]';
const archiveLinkMinimum = 16 * 1024 * 1024;
const linkFallback = new Set(['EXDEV', 'EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'ENOSYS', 'EINVAL']);
const load = (path) => import(pathToFileURL(path).href);
const position = ({ level, x, y, z, yaw }) => ({ level, x, y, z, yaw });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const angle = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const closePose = (a, b) => a && b && a.level === b.level && distance(a, b) < 0.08 && angle(a.yaw, b.yaw) < 0.04;
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

function contains(parent, child) {
  const path = relative(parent, child);
  return !path || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
}

function realDirectory(path) {
  const real = realpathSync(path);
  assert(entry(real)?.isDirectory(), 'Expected a directory at ' + path);
  return real;
}

export function planDirectories(options) {
  for (const key of [...ids, 'server', 'root'])
    assert(options[key], 'Provide --' + key);
  const sources = Object.fromEntries([...ids, 'server', ...(options.worker ? ['worker'] : [])]
    .map((key) => [key, realDirectory(options[key])]));
  const paths = Object.values(sources);
  for (const [index, path] of paths.entries()) {
    assert(paths.slice(index + 1).every((other) => !contains(path, other) && !contains(other, path)),
      'Use separate launcher, server and worker directories');
  }
  const output = resolve(options.root);
  const root = join(realDirectory(dirname(output)), relative(dirname(output), output));
  assert(!entry(root), 'Choose a new --root directory with an existing parent');
  assert(paths.every((path) => !contains(path, root)), 'Place --root outside the input directories');
  return { sources, root };
}

async function copyLocal(source, target, include = () => true) {
  await cp(source, target, {
    recursive: true, force: false, errorOnExist: true, mode: constants.COPYFILE_FICLONE,
    filter(from) {
      if (!include(relative(source, from))) return false;
      const info = entry(from);
      assert(info?.isFile() || info?.isDirectory(), 'Expected a local file or directory at ' + from);
      return true;
    },
  });
}

// Only numbered packed archives in Game/db are read through a shared inode.
// Plain .db files can be databases. Read-only attributes on Windows can make
// unlink fail, so copy those instead of changing attributes on a shared inode.
async function stageLinkedGame(source, target, include, linkedArchives) {
  async function stage(path) {
    if (!include(path)) return;
    const from = join(source, path);
    const to = join(target, path);
    const info = lstatSync(from, { bigint: true });
    if (info.isDirectory()) {
      await mkdir(to);
      for (const name of await readdir(from)) await stage(join(path, name));
      return;
    }
    assert(info.isFile(), 'Expected a local file or directory at ' + from);
    const parts = path.toLowerCase().split(sep);
    if (parts.length > 1 && parts[0] === 'db' && /^[a-z0-9_-]+\.db\d+$/.test(parts.at(-1)) &&
        info.size >= archiveLinkMinimum && (process.platform !== 'win32' || (info.mode & 0o222n) !== 0n)) {
      let linked = false;
      try {
        await link(from, to);
        linked = true;
      } catch (error) {
        if (!linkFallback.has(error.code)) throw error;
      }
      if (linked) {
        linkedArchives.push(to);
        const staged = lstatSync(to, { bigint: true });
        assert(staged.isFile() && staged.dev === info.dev && staged.ino === info.ino,
          'Game archive changed while staging ' + from);
        return;
      }
    }
    await copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  }
  await stage('');
}

export async function stageGame(source, target, linkedArchives) {
  assert(entry(source)?.isDirectory(), 'Expected a local Game directory at ' + source);
  assert(!entry(join(source, 'gamedata/configs/axr_options.ltx.zonem-backup')),
    'Close the source game session and restore its settings before staging ' + source);
  const layout = readFileSync(join(source, 'fsgame.ltx'), 'latin1');
  assert(/^\s*\$app_data_root\$\s*=\s*true\s*\|\s*false\s*\|\s*\$fs_root\$\s*\|\s*appdata\\\s*$/mi.test(layout),
    'Expected the stock game-local appdata path at ' + source);
  const include = (path) => ![
    'appdata', 'zonem-fs.ltx', '.zonem-host.lock',
  ].includes(path.toLowerCase().split(sep)[0]) && !path.toLowerCase().endsWith('.pdb');
  if (linkedArchives) await stageLinkedGame(source, target, include, linkedArchives);
  else await copyLocal(source, target, include);
}

async function stageLauncher(source, target, linkedArchives) {
  await mkdir(target);
  await copyLocal(join(source, 'controller.mjs'), join(target, 'controller.mjs'));
  await copyLocal(join(source, 'payload'), join(target, 'payload'));
  await stageGame(join(source, 'Game'), join(target, 'Game'), linkedArchives);
}

async function portOnLoopback() {
  const probe = net.createServer();
  await new Promise((ready, fail) => {
    probe.once('error', fail);
    probe.listen(0, host, ready);
  });
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

function checkpoint(directory) {
  const db = new DatabaseSync(join(directory, 'data', 'world.sqlite'), { readOnly: true });
  try {
    db.exec('BEGIN');
    const meta = Object.fromEntries(db.prepare('SELECT key, value FROM world_meta').all()
      .map(({ key, value }) => [key, value]));
    const characters = db.prepare('SELECT player, character_id, level, x, y, z, yaw FROM characters ORDER BY player')
      .all().map((row) => ({ ...row }));
    return { meta, characters };
  } finally {
    db.close();
  }
}

export function paired(clients) {
  return clients.every((client, index) => {
    const other = clients[1 - index];
    const players = client.state?.players;
    return players?.length === 2 && players.filter(({ id }) => id === client.id).length === 1 &&
      matches(client, other);
  });
}

export function assertRestored(clients, before, after) {
  assert.deepEqual(after.meta, before.meta, 'World metadata changed after replacement');
  assert.match(before.meta.world_id ?? '', /^[a-f0-9]{32}$/);
  assert(Number.isSafeInteger(Number(before.meta.epoch)) && Number(before.meta.epoch) > 0, 'Missing world clock epoch');
  assert.deepEqual(before.characters.map(({ player }) => player), ids);
  assert.deepEqual(after.characters.map(({ player }) => player), ids);
  assert.notEqual(before.characters[0].character_id, before.characters[1].character_id);
  for (const [index, client] of clients.entries()) {
    const saved = before.characters[index];
    const latest = after.characters[index];
    assert.equal(client.welcomes.length, 2, client.id + ' should receive exactly one replacement welcome');
    const [first, restored] = client.welcomes;
    assert.equal(first.restored, false);
    assert.equal(restored.restored, true);
    for (const welcome of [first, restored]) {
      assert.equal(welcome.id, client.id);
      assert.equal(welcome.worldId, before.meta.world_id);
      assert.equal(welcome.characterId, saved.character_id);
    }
    assert.equal(latest.character_id, saved.character_id);
    assert.deepEqual(position(restored.spawn), position(saved), client.id + ' restored spawn differs from SQLite');
    assert(closePose(client.actor, saved), client.id + ' game actor did not apply restored placement');
    assert(closePose(latest, saved), client.id + ' replacement checkpoint diverged');
  }
}

function readLive(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (!['ENOENT', 'EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
  }
}

function alive(child) {
  return child?.pid && child.exitCode === null && child.signalCode === null;
}

async function stageServer(source, directory, withWorker) {
  await mkdir(directory, { mode: 0o700 });
  const files = ['server.mjs', 'provision.mjs', 'certificate.mjs', 'src', 'master', 'modules'];
  if (withWorker) files.push('worker.mjs', 'controller.mjs', 'zonem_host.script', 'zonem_targets.script');
  if(withWorker && entry(join(source,'WorkerWindow.exe'))?.isFile())files.push('WorkerWindow.exe');
  for (const file of files) await copyLocal(join(source, file), join(directory, file));
  // Provision only a fresh loopback server. Never read the package's account or configuration files.
  writeFileSync(join(directory, 'server.cfg'), [
    'name=Disposable supervised recovery', 'host=127.0.0.1', 'maxPlayers=2',
    'persistCharacters=true', 'public=false', 'allowProfiles=false',
    'enabledModules=', 'simulationGame=', 'garbageGame=',
  ].join('\n') + '\n', { flag: 'wx', mode: 0o600 });
}

// The real supervisor loads this adapter in each dedicated child. The adapter
// reports its own PID over the private stdout pipe and wires in the shared worker.
export function startSupervisor({ directory, server, supervisor, workerDirectory }) {
  const nonce = randomUUID();
  const stopFile = join(directory, 'stop.request');
  const marker = 'zonem-recovery-' + nonce + ' ';
  writeFileSync(join(directory, 'server.mjs'), `
    import { existsSync } from 'node:fs';
    import { run as dedicated } from ${JSON.stringify(pathToFileURL(join(server, 'server.mjs')).href)};
    ${workerDirectory ? `import { connectSimulation } from ${JSON.stringify(pathToFileURL(join(server, 'src/simulation.mjs')).href)};` : ''}
    export async function run() {
      const simulation = ${workerDirectory ? `connectSimulation(${JSON.stringify(workerDirectory)})` : 'undefined'};
      const stop = setInterval(() => {
        if (!existsSync(${JSON.stringify(stopFile)})) return;
        clearInterval(stop);
        process.emit('SIGTERM');
      }, 50);
      stop.unref();
      try {
        const app = await dedicated(${JSON.stringify(server)}, { simulation });
        process.once('SIGTERM', () => simulation?.close());
        console.log(${JSON.stringify(marker)} + process.pid);
        return app;
      } catch (error) {
        simulation?.close();
        throw error;
      }
    }
  `, { flag: 'wx' });
  const proc = spawn(process.execPath, [
    supervisor, '--directory', directory, '--max-restarts', '1', '--backoff-ms', String(backoff),
    '--stop-timeout-ms', '8000',
  ], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const pids = [];
  let output = '', failure, status, crashed = false;
  const append = (line) => { output = (output + line + '\n').slice(-32000); };
  createInterface({ input: proc.stdout }).on('line', (line) => {
    if (!line.startsWith(marker)) return append(line);
    const pid = Number(line.slice(marker.length));
    if (Number.isSafeInteger(pid) && pid > 0 && pid !== proc.pid && pid !== process.pid) pids.push(pid);
    else failure = Error('Invalid dedicated child PID');
  });
  createInterface({ input: proc.stderr }).on('line', append);
  proc.once('error', (error) => { failure = error; });
  const exited = new Promise((done) => proc.once('close', (code, signal) => {
    status = { code, signal };
    done(status);
  }));
  return {
    pids,
    get output() { return output; },
    check() {
      if (failure) throw failure;
      if (status) throw Error('Supervisor exited early: ' + JSON.stringify(status));
    },
    crash() {
      this.check();
      assert(!crashed && pids.length === 1, 'Expected exactly one running dedicated child before the crash');
      process.kill(pids[0], 'SIGKILL');
      crashed = true;
    },
    async stop() {
      if (!status) writeFileSync(stopFile, '');
      const cancel = new AbortController();
      try {
        if (!(await Promise.race([exited, delay(16000, null, { signal: cancel.signal })]))) {
          proc.kill('SIGKILL');
          await exited;
          throw Error('Supervisor did not stop the dedicated child within its deadline');
        }
        return status;
      } finally {
        cancel.abort();
      }
    },
  };
}

async function playClient(client, local, port, signal) {
  const dir = client.launcher;
  const controller = await load(join(dir, 'controller.mjs'));
  const text = readFileSync(join(local, 'player-' + client.id + '.json'), 'utf8');
  const config = controller.profile(text);
  assert(config.host === host && config.port === port && config.id === client.id && config.secure && config.caPem,
    'Invalid disposable loopback TLS invite');
  const file = createHash('sha256').update(JSON.stringify([host, port, client.id])).digest('hex').slice(0, 24) + '.json';
  await mkdir(join(dir, 'Servers'));
  writeFileSync(join(dir, 'Servers', file), text, { mode: 0o600, flag: 'wx' });
  await controller.play(file, {
    signal,
    onStart({ bridge, child, dir }) {
      client.child = child;
      client.bridge = bridge;
      client.dir = dir;
      client.pid = child.pid;
      writeFileSync(join(dir, 'test.flag'), '', { flag: 'wx' });
    },
    onEvent(message) {
      switch (message.type) {
        case 'welcome':
          client.welcomes.push(message);
          break;
        case 'retry':
          client.retries++;
          client.retriedAt = client.actor?.seq;
          client.state = client.scene = client.clock = undefined;
          break;
        case 'state':
        case 'scene':
        case 'clock':
          client[message.type] = message;
          break;
        case 'actor': {
          client.actor = message;
          try {
            const frame = readLive(join(client.dir, 'rendered.txt'));
            if (frame) client.render = readRender(frame);
          } catch (error) {
            client.renderError ??= Error(client.id + ' rendered readback: ' + error.message, { cause: error });
          }
          break;
        }
      }
    },
  });
}

function populationReader(directory, createPopulation) {
  const population = createPopulation(level);
  return () => {
    const raw = readLive(join(directory, 'population-out.txt'));
    const now = performance.now();
    if (!population.ingest(raw, now)) return;
    const sample = population.view({ level, x: -221, y: -20, z: -168 }, now);
    if (sample.length) return { seq: Number(raw.split('\n', 1)[0]), nearby: sample.length };
  };
}

export async function runGameSupervised(options, { signal, progress = console.log } = {}) {
  const { sources, root } = planDirectories(options);
  await mkdir(root, { mode: 0o700 });
  const scratch = join(root, 'session');
  await mkdir(scratch, { mode: 0o700 });
  const server = join(scratch, 'dedicated');
  const supervisor = join(scratch, 'supervised');
  const workerGame = sources.worker && join(scratch, 'worker');
  const clients = ids.map((id) => ({ id, launcher: join(scratch, id), welcomes: [], retries: 0 }));
  const stop = new AbortController();
  const playSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const linkedArchives = options['link-archives'] ? [] : undefined;
  const report = { ok: false, checks: [], nativeWorker: !!workerGame, linkArchives: !!linkedArchives };
  let child, worker, samplePopulation, failure;
  const mark = (name) => {
    report.checks.push(name);
    progress('PASS ' + name);
  };
  async function waitFor(label, sample, timeout = 20000) {
    const deadline = performance.now() + timeout;
    do {
      playSignal.throwIfAborted();
      if (failure) throw failure;
      for (const client of clients) if (client.renderError) throw client.renderError;
      child?.check();
      if (worker && !alive(worker.child)) throw Error('Native worker exited during ' + label);
      const value = sample();
      if (value) return value;
      await delay(40, undefined, { signal: playSignal });
    } while (performance.now() < deadline);
    throw Error('Timed out waiting for ' + label);
  }
  const start = Date.now();
  try {
    progress('Staging fresh launcher and server directories under ' + root);
    const staged = await Promise.allSettled([
      ...clients.map((c) => stageLauncher(sources[c.id], c.launcher, linkedArchives)),
      stageServer(sources.server, server, !!workerGame),
      ...(workerGame ? [stageGame(sources.worker, workerGame, linkedArchives)] : []),
    ]);
    report.linkedArchives = linkedArchives?.length ?? 0;
    for (const result of staged) if (result.status === 'rejected') throw result.reason;
    playSignal.throwIfAborted();
    if (workerGame) {
      const { startWorker } = await load(join(server, 'worker.mjs'));
      const { createPopulation } = await load(join(server, 'src/population.mjs'));
      worker = await startWorker(workerGame, { persist: false });
      report.workerPid = worker.child.pid;
      samplePopulation = populationReader(worker.dir, createPopulation);
      report.workerReady = await waitFor('native worker population', samplePopulation, 120000);
      mark('Native worker is publishing Cordon population');
    }
    await mkdir(supervisor);
    const packaged = join(sources.server, 'supervisor.mjs');
    const supervisorScript = entry(packaged)?.isFile()
      ? packaged : fileURLToPath(new URL('../dedicated/supervisor.mjs', import.meta.url));
    report.supervisor = supervisorScript;
    const { provision } = await load(join(server, 'provision.mjs'));
    const port = await portOnLoopback();
    const { local } = provision(server, {
      name: 'Disposable supervised recovery', host, bind: host, port: String(port), players: ids.join(','),
    });
    child = startSupervisor({ directory: supervisor, server, supervisor: supervisorScript, workerDirectory: worker?.dir });
    await waitFor('original dedicated process', () => child.pids[0]);
    for (const client of clients) {
      client.task = playClient(client, local, port, playSignal).then(() => {
        client.exited = true;
        if (!client.quitting && !playSignal.aborted) failure ??= Error(client.id + ' exited unexpectedly');
      }).catch((error) => {
        if (!playSignal.aborted) failure ??= Error(client.id + ' launcher: ' + error.message, { cause: error });
        else if (error instanceof AggregateError) client.cleanupError = error;
      });
    }
    await waitFor('both original engines, fresh characters and one rendered peer per game', () =>
      clients.every((c) => alive(c.child) && c.welcomes.length === 1 && c.welcomes[0].restored === false && c.clock) &&
      paired(clients), 300000);
    assert.notEqual(clients[0].pid, clients[1].pid);
    report.playerPids = Object.fromEntries(clients.map((c) => [c.id, c.pid]));
    mark('Independent Monolith games authenticated over private loopback TLS');
    const original = clients.map((c) => position(c.actor));
    for (const client of clients) {
      const command = client.bridge.issue('step');
      await waitFor(client.id + ' native step acknowledgement', () => client.actor.command === command);
    }
    await waitFor('both native moves replicated', () => paired(clients) &&
      clients.every((c, index) => distance(c.actor, original[index]) > 0.22));
    const saved = await waitFor('both accepted moves committed to SQLite', () => {
      const world = checkpoint(server);
      if (world.characters.length === 2 && clients.every((c, index) => {
        const row = world.characters[index];
        return row.player === c.id && row.character_id === c.welcomes[0].characterId &&
          closePose(row, c.actor) && distance(row, original[index]) > 0.22;
      })) return world;
    });
    report.before = saved;
    if (worker) {
      report.nativeBefore = await waitFor('native population delivered to both clients', () => {
        const [left, right] = clients.map((c) => c.scene?.rows ?? []);
        const shared = left.filter((row) => right.some((other) => other.id === row.id)).map(({ id }) => id);
        if (shared.length) return shared;
      });
      report.workerBeforeCrash = await waitFor('fresh worker frame before crash', samplePopulation);
    }
    assert(clients.every((c) => c.retries === 0 && c.welcomes.length === 1 && alive(c.child)), 'Connection changed before the dedicated crash');
    const beforeCrash = clients.map((c) => ({ id: c.id, seq: c.actor.seq, command: c.actor.command, clock: c.clock }));
    report.beforeCrash = beforeCrash;
    mark('Both moved poses committed before the crash');
    child.crash();
    await waitFor('both games retry with their offline peer removed', () => clients.every((c, index) =>
      alive(c.child) && c.retries > 0 && c.actor.seq > beforeCrash[index].seq &&
      c.actor.seq > c.retriedAt && c.actor.peers === 0 && c.render?.seq === c.actor.seq &&
      c.render.objects.length === 0));
    report.outage = clients.map(({ id, retries, actor, render }) => ({ id, retries, actor, render }));
    mark('Both live games detected the outage and removed the offline peer');
    await waitFor('supervisor replacement process', () => child.pids[1]);
    assert.notEqual(child.pids[0], child.pids[1]);
    assert.match(child.output, /Server exited \((?:SIGKILL|1)\)\. Restart 1 of 1/);
    await waitFor('one rendered peer after automatic reauthentication', () => paired(clients) &&
      clients.every((c, index) => c.welcomes.length >= 2 && c.clock && alive(c.child) &&
        c.actor.seq > beforeCrash[index].seq && c.actor.command > beforeCrash[index].command &&
        c.state.ack > beforeCrash[index].seq && closePose(c.actor, saved.characters[index])), 45000);
    if (worker) {
      report.nativeAfter = await waitFor('both clients receive the same native entities again', () => {
        const common = report.nativeBefore.filter((id) => clients.every((c) => c.scene?.rows.some((row) => row.id === id)));
        if (common.length) return common;
      });
      report.workerAfterCrash = await waitFor('the original native worker advances after replacement', () => {
        const frame = samplePopulation();
        if (frame?.seq > report.workerBeforeCrash.seq) return frame;
      });
      mark('The original worker advanced and both clients recovered shared native entities');
    }
    // Let the replacement run through a checkpoint interval while the clients stay connected.
    const settled = clients.map((c) => c.state.tick);
    await waitFor('stable recovered clients and fresh state', () =>
      paired(clients) && clients.every((c, index) => alive(c.child) && c.state.tick >= settled[index] + 45));
    report.after = checkpoint(server);
    assertRestored(clients, saved, report.after);
    assert.equal(child.pids.length, 2);
    mark('Replacement restored the same world, clock epoch, characters and poses without duplicate peers');
    for (const client of clients) {
      client.quitting = true;
      client.bridge.issue('quit');
    }
    await waitFor('both games to quit cleanly', () => clients.every((c) => c.exited), 12000);
    const end = await child.stop();
    assert.deepEqual(end, { code: 0, signal: null });
    report.ok = true;
  } catch (error) {
    report.error = error.message;
  } finally {
    stop.abort();
    await Promise.allSettled(clients.map((c) => c.task));
    const errors = clients.flatMap((c) => c.cleanupError ? [c.cleanupError.message] : []);
    try {
      const result = await child?.stop();
      if (result && (result.code !== 0 || result.signal)) errors.push('Supervisor exit: ' + JSON.stringify(result));
    } catch (error) { errors.push(error.message); }
    try {
      await worker?.stop();
    } catch (error) { errors.push(error.message); }
    report.serverPids = child?.pids;
    report.clients = clients.map(({ id, pid, retries, welcomes, actor, render, clock }) =>
      ({ id, pid, retries, welcomes, actor, render, clock }));
    report.elapsedMs = Date.now() - start;
    if (child?.output) writeFileSync(join(root, 'supervisor.log'), child.output);
    try {
      if (!errors.length) {
        // Unlink aliases first so recursive cleanup cannot chmod a shared archive
        // while recovering from a Windows unlink error.
        for (const path of linkedArchives ?? []) await unlink(path);
        await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
      }
    } catch (error) { errors.push(error.message); }
    if (errors.length) {
      report.ok = false;
      report.cleanupErrors = errors;
    }
    writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
  return report;
}

if (import.meta.main) {
  const cancel = new AbortController();
  const interrupted = () => cancel.abort(Error('Recovery harness interrupted'));
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    const { values } = parseArgs({ options: {
      alpha: { type: 'string' }, bravo: { type: 'string' }, server: { type: 'string' },
      root: { type: 'string' }, worker: { type: 'string' }, 'link-archives': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) console.log(usage);
    else {
      if (process.platform !== 'win32') throw Error('The game recovery runner requires Windows');
      const report = await runGameSupervised(values, { signal: cancel.signal });
      console.log('Report ' + join(resolve(values.root), 'report.json'));
      if (!report.ok) throw Error([report.error, ...(report.cleanupErrors ?? [])].filter(Boolean).join('\n'));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
  }
}
