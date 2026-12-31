import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { run } from '../dedicated/server.mjs';
import { provisionWorker } from '../dedicated/worker.mjs';
import { createPopulation } from '../src/population.mjs';
import { loadPortals } from '../src/portals.mjs';
import { openStore } from '../src/store.mjs';
import { PLAYTEST } from '../src/world.mjs';

const host = '127.0.0.1';
const levels = ['l01_escape', 'l02_garbage', 'l03_agroprom'];
const [cordon, garbage, agroprom] = levels;
const playerLevels = { keeper: cordon, garbage, 'garbage-peer': garbage, agroprom };
const appdata = (root, level) => join(root, level, 'appdata');
const mailbox = (root, level, name) => join(appdata(root, level), 'zonem', name);
const manifestPath = (root, level) => join(appdata(root, level), 'zonem_saves', 'zonem-' + level + '.json');

function requireEvidence(condition, description) {
  if (!condition) throw Error(description);
}

function present(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function readOptional(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (!['ENOENT', 'EBUSY'].includes(error.code)) throw error;
  }
}

function within(parent, child) {
  const path = relative(parent, child);
  return !path || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
}

export function preflight({ source, portals, root }) {
  source = realpathSync(source);
  portals = realpathSync(portals);
  const requested = resolve(root);
  root = join(realpathSync(dirname(requested)), relative(dirname(requested), requested));
  requireEvidence(!present(root), 'The capacity run root must be new.');
  requireEvidence(!within(source, root) && !within(portals, root), 'The run root must be outside both input trees.');
  requireEvidence(![source, portals, root].some(path => path !== path.trim() || /[\r\n]/.test(path)),
    'Input or output path cannot be represented in server.cfg.');
  requireEvidence(present(join(source, 'bin', 'AnomalyDX11.exe'))?.isFile() &&
    present(join(source, 'fsgame.ltx'))?.isFile() && present(join(source, 'db'))?.isDirectory(),
  'Expected an unpacked private Anomaly worker source.');
  requireEvidence(!present(join(source, 'gamedata', 'configs', 'axr_options.ltx.zonem-backup')),
    'Use a quiescent source with restored launcher settings.');
  const catalogue = loadPortals({
    spawnPath: join(portals, 'spawns', 'all.spawn'),
    sectionsPath: join(portals, 'configs', 'sr_teleport_sections.ltx'),
    levels,
  });
  const poses = {};
  for (const level of levels) {
    const route = catalogue.routes.find(route => route.to === level);
    requireEvidence(route, 'No stock portal arrival for ' + level);
    const { x, y, z, yaw = 0 } = route.arrival;
    poses[level] = { level, x, y, z, yaw };
  }
  return { source, portals, root, poses };
}

export function seedCharacters(database, poses) {
  const accounts = {};
  const players = {};
  mkdirSync(dirname(database), { recursive: true });
  const store = openStore(database, [], true);
  try {
    for (const [id, level] of Object.entries(playerLevels)) {
      accounts[id] = randomBytes(32).toString('hex');
      players[id] = { pose: { ...poses[level], id }, characterId: randomUUID() };
    }
    store.world.checkpoint(Object.values(players));
    return { players, accounts, worldId: store.world.worldId };
  } finally {
    store.close();
  }
}

async function freePort() {
  const probe = net.createServer();
  try {
    await new Promise((done, fail) => {
      probe.once('error', fail);
      probe.listen(0, host, done);
    });
    return probe.address().port;
  } finally {
    if (probe.listening) await new Promise(done => probe.close(done));
  }
}

async function waitFor(label, read, { timeout, signal }) {
  const deadline = performance.now() + timeout;
  do {
    signal?.throwIfAborted();
    const value = read();
    if (value) return value;
    await delay(40, undefined, { signal });
  } while (performance.now() < deadline);
  throw Error('Timed out waiting for ' + label);
}

function openPeer(port, id, token, signal) {
  const socket = net.createConnection({ host, port, signal });
  const inbox = createInterface({ input: socket, crlfDelay: Infinity });
  const messages = {};
  let failure;
  let ended = false;
  let tick = -1;
  const closed = new Promise(done => socket.once('close', () => {
    ended = true;
    inbox.close();
    clearInterval(keepalive);
    done();
  }));
  const keepalive = setInterval(() => {
    if (!socket.connecting && !socket.destroyed && !socket.writableEnded)
      socket.write('{"type":"ping"}\n');
  }, 1500);
  keepalive.unref();
  socket.once('error', error => { failure = error; });
  socket.once('connect', () => {
    socket.write(JSON.stringify({ type: 'join', v: 1, build: PLAYTEST, id, token,
      level: cordon, x: 0, y: 0, z: 0 }) + '\n');
  });
  inbox.on('line', line => {
    try {
      const message = JSON.parse(line);
      if (message.type === 'state') tick = message.tick;
      if (['welcome', 'state', 'error'].includes(message.type)) messages[message.type] ??= message;
    } catch {
      failure = Error('Invalid dedicated server response');
      socket.destroy();
    }
  });
  return {
    messages,
    closed: () => ended,
    tick: () => tick,
    check() {
      if (failure) throw failure;
      if (ended) throw Error(id + ' connection closed before receiving its expected response');
    },
    async close() {
      socket.destroy();
      await closed;
    },
  };
}

function residentWorkers(root) {
  const workers = {};
  for (const level of levels) {
    const lock = lstatSync(join(root, level, '.zonem-host.lock'), { bigint: true, throwIfNoEntry: false });
    if (lock) workers[level] = [lock.dev, lock.ino, lock.birthtimeNs].join(':');
  }
  return workers;
}

function readyCount(root, level) {
  return (readOptional(join(root, 'logs', 'server.log')) ?? '').split(/\r?\n/)
    .filter(line => line.trimEnd().endsWith('Anomaly ready in ' + level)).length;
}

async function livePopulation(root, level, options) {
  const parser = createPopulation(level);
  let first;
  return waitFor(level + ' live native frames', () => {
    const text = readOptional(mailbox(root, level, 'population-out.txt'));
    if (!parser.ingest(text, performance.now())) return;
    const lines = text.split('\n');
    const entities = new Map();
    let alive = 0;
    for (const line of lines.slice(1, -2)) {
      const [, id, , , , , hp, , section] = line.split(/[ \t]+/);
      entities.set(id, section);
      if (Number(hp) > 0) alive++;
    }
    if (!alive) return;
    const sequence = Number(lines[0]);
    if (first === undefined) first = sequence;
    else return { first, sequence, alive, entities };
  }, options);
}

async function checkFile(path, record) {
  requireEvidence(Number.isSafeInteger(record?.size) && record.size > 0 &&
    /^[0-9a-f]{64}$/.test(record.sha256) && present(path)?.isFile() &&
    present(path).size === record.size, 'Missing or malformed native checkpoint file: ' + path);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  requireEvidence(hash.digest('hex') === record.sha256, 'Native checkpoint checksum failed: ' + path);
}

export async function checkSave(root, level, previous) {
  const manifest = manifestPath(root, level);
  const saved = JSON.parse(readFileSync(manifest, 'utf8'));
  requireEvidence(saved.version === 1 && saved.level === level &&
    new RegExp('^zonem_' + level + '_[0-9a-f]{32}$').test(saved.stem) &&
    (saved.previous?.stem ?? null) === (previous?.stem ?? null) && saved.stem !== previous?.stem,
  'Invalid checkpoint chain for ' + level);
  const ack = readOptional(mailbox(root, level, 'worker-saved.txt'));
  requireEvidence(ack === saved.stem + ' native\n' || (ack === saved.stem + ' marshal\n' && saved.companion),
    'Missing native save acknowledgement for ' + level);
  const base = join(dirname(manifest), saved.stem);
  await checkFile(base + '.scop', saved);
  if (saved.companion !== null) await checkFile(base + '.scoc', saved.companion);
  return saved;
}

function resumeEvidence(root, level, save, before, after) {
  const manifest = JSON.parse(readFileSync(manifestPath(root, level), 'utf8'));
  requireEvidence(manifest.stem === save.stem && manifest.sha256 === save.sha256,
    'Committed checkpoint changed during startup for ' + level);
  const logs = join(appdata(root, level), 'logs');
  const launch = 'server(' + save.stem + '/single/alife/load)';
  const logged = (present(logs)?.isDirectory() ? readdirSync(logs, { withFileTypes: true }) : [])
    .some(file => file.isFile() && /\.log$/i.test(file.name) &&
      (readOptional(join(logs, file.name)) ?? '').split('\n')
        .some(line => line.includes('command line ') && line.includes(launch)));
  let matchingEntities = 0;
  for (const [id, section] of after.entities)
    if (before.entities.get(id) === section) matchingEntities++;
  requireEvidence(logged || matchingEntities > 0,
    'No stock load command or persisted native entity observed for ' + level);
  return { stem: save.stem, logged, matchingEntities };
}

export async function exerciseCapacity(app, root, seed, report, options) {
  const peers = new Map();
  let pinned;
  function roster(expected) {
    const resident = residentWorkers(root);
    const actual = Object.keys(resident);
    requireEvidence(actual.join() === expected.join(), 'Unexpected worker roster: ' + actual.join(', '));
    if (resident[cordon]) {
      pinned ??= resident[cordon];
      requireEvidence(resident[cordon] === pinned, 'Pinned Cordon worker restarted');
    }
    return resident;
  }
  function record(phase, expected, details = {}) {
    roster(expected);
    report.phases.push({ phase, resident: expected, ...details });
    console.log('Capacity check: ' + phase);
  }
  async function joinPeer(id, denied = false) {
    const peer = openPeer(app.server.port, id, seed.accounts[id], options.signal);
    peers.set(id, peer);
    await waitFor(id + ' authenticated welcome', () => {
      const { welcome, error } = peer.messages;
      if (welcome) return true;
      if (error) throw Error(id + ' join returned ' + error.code);
      peer.check();
    }, options);
    const { welcome } = peer.messages;
    const { characterId, pose } = seed.players[id];
    requireEvidence(welcome.id === id && welcome.worldId === seed.worldId && welcome.restored &&
      welcome.characterId === characterId && welcome.spawn?.level === pose.level &&
      ['x', 'y', 'z', 'yaw'].every(key => welcome.spawn[key] === pose[key]),
    'Character checkpoint was not restored for ' + id);
    await waitFor(id + (denied ? ' capacity rejection' : ' first gameplay state'), () => {
      const { error, state } = peer.messages;
      if (denied && error?.code === 'ZONE_UNAVAILABLE' && !state) return true;
      if (error) throw Error(id + ' join returned ' + error.code);
      if (state && !denied) return true;
      requireEvidence(!state, 'Occupied worker was evicted to admit ' + id);
      peer.check();
    }, options);
    if (denied) {
      await waitFor(id + ' rejected connection to close', peer.closed, options);
      peers.delete(id);
    }
  }
  async function leave(id, count) {
    await peers.get(id).close();
    peers.delete(id);
    await waitFor(id + ' zone holder release', () => app.server.stats().online === count, options);
  }
  async function active(id) {
    const peer = peers.get(id);
    const tick = peer.tick();
    await waitFor(id + ' advancing gameplay tick', () => {
      peer.check();
      return peer.tick() > tick;
    }, options);
  }
  function evidence(population) {
    return { firstSequence: population.first, sequence: population.sequence, living: population.alive };
  }
  try {
    await joinPeer('keeper');
    const c1 = await livePopulation(root, cordon, options);
    record('Cordon online', [cordon], { population: evidence(c1) });

    await joinPeer('garbage');
    const g1 = await livePopulation(root, garbage, options);
    const initial = roster([cordon, garbage]);
    record('Garbage admitted', [cordon, garbage], { population: evidence(g1) });

    await joinPeer('garbage-peer');
    const shared = await livePopulation(root, garbage, options);
    requireEvidence(roster([cordon, garbage])[garbage] === initial[garbage] &&
      readyCount(root, garbage) === 1 && shared.sequence > g1.sequence &&
      !present(manifestPath(root, garbage)), 'Garbage worker was not reused');
    record('Second Garbage session reused its resident worker', [cordon, garbage], { population: evidence(shared) });
    await leave('garbage-peer', 2);

    await joinPeer('agroprom', true);
    await waitFor('rejected Agroprom holder release', () => app.server.stats().online === 2, options);
    await active('garbage');
    requireEvidence(roster([cordon, garbage])[garbage] === initial[garbage] &&
      readyCount(root, agroprom) === 0 && !present(appdata(root, agroprom)) &&
      !present(manifestPath(root, garbage)), 'An occupied worker was disturbed by capacity rejection');
    record('Occupied Garbage protected from eviction', [cordon, garbage], { rejection: 'ZONE_UNAVAILABLE' });
    await leave('garbage', 1);

    await joinPeer('garbage');
    const gBefore = await livePopulation(root, garbage, options);
    requireEvidence(roster([cordon, garbage])[garbage] === initial[garbage] &&
      readyCount(root, garbage) === 1 && gBefore.sequence > shared.sequence &&
      !present(manifestPath(root, garbage)), 'Empty resident Garbage did not retain its running worker');
    record('Vacant Garbage reused its resident worker', [cordon, garbage], { population: evidence(gBefore) });
    await leave('garbage', 1);

    await joinPeer('agroprom');
    const a1 = await livePopulation(root, agroprom, options);
    roster([cordon, agroprom]);
    const gSave = await checkSave(root, garbage);
    record('Empty Garbage evicted for Agroprom', [cordon, agroprom],
      { evictedCheckpoint: gSave.stem, population: evidence(a1) });
    await leave('agroprom', 1);

    await joinPeer('garbage');
    const g2 = await livePopulation(root, garbage, options);
    roster([cordon, garbage]);
    const aSave = await checkSave(root, agroprom);
    requireEvidence(readyCount(root, garbage) === 2, 'Garbage did not start a second worker');
    record('Garbage reloaded after Agroprom eviction', [cordon, garbage], {
      evictedCheckpoint: aSave.stem, resumed: resumeEvidence(root, garbage, gSave, gBefore, g2),
      population: evidence(g2),
    });
    await leave('garbage', 1);

    await joinPeer('agroprom');
    const a2 = await livePopulation(root, agroprom, options);
    roster([cordon, agroprom]);
    const gSave2 = await checkSave(root, garbage, gSave);
    requireEvidence(readyCount(root, agroprom) === 2 && readyCount(root, cordon) === 1,
      'Unexpected Agroprom or Cordon start count');
    await active('keeper');
    record('Agroprom reloaded while Cordon stayed online', [cordon, agroprom], {
      evictedCheckpoint: gSave2.stem, resumed: resumeEvidence(root, agroprom, aSave, a1, a2),
      population: evidence(a2),
    });
    return { aSave, gSave2 };
  } finally {
    await Promise.all([...peers.values()].map(peer => peer.close()));
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: 'string' }, portals: { type: 'string' }, root: { type: 'string' },
    'timeout-ms': { type: 'string', default: '180000' }, preflight: { type: 'boolean' },
    help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node harness/zone-capacity.mjs --source DIR --portals DIR --root NEW_DIR [--preflight] [--timeout-ms 180000]');
    return;
  }
  requireEvidence(values.source && values.portals && values.root, 'Specify --source, --portals and --root.');
  const timeout = Number(values['timeout-ms']);
  requireEvidence(/^\d+$/.test(values['timeout-ms']) && timeout >= 1000 && timeout <= 600000,
    '--timeout-ms must be an integer between 1000 and 600000.');
  const { source, portals, root, poses } = preflight(values);
  if (values.preflight) {
    console.log(JSON.stringify({ source, portals, root, poses }, null, 2));
    return;
  }

  mkdirSync(root);
  const report = { maxZoneWorkers: 2, levels, phases: [], passed: false };
  try {
    for (const level of levels) provisionWorker(source, join(root, level));
    const seed = seedCharacters(join(root, 'data', 'world.sqlite'), poses);
    writeFileSync(join(root, 'accounts.json'), JSON.stringify(seed.accounts) + '\n', { flag: 'wx', mode: 0o600 });
    writeFileSync(join(root, 'server.cfg'), [
      'name=ZoneM zone capacity harness', 'host=' + host, 'port=' + await freePort(),
      'maxZoneWorkers=2', 'persistSimulation=true', 'persistCharacters=true', 'snapshotSeconds=3600',
      'simulationGame=' + join(root, cordon), 'garbageGame=' + join(root, garbage),
      'agropromGame=' + join(root, agroprom), 'portalDir=' + portals, '',
    ].join('\n'), { flag: 'wx' });

    const abort = new AbortController();
    const cancel = () => abort.abort();
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    let app;
    let saves;
    let exerciseError;
    try {
      app = await run(root);
      saves = await exerciseCapacity(app, root, seed, report, { timeout, signal: abort.signal });
    } catch (error) {
      exerciseError = error;
    } finally {
      try {
        await app?.stop();
        if (app) await waitFor('native worker shutdown', () => !Object.keys(residentWorkers(root)).length, { timeout });
      } catch (error) {
        if (!exerciseError) throw error;
        report.shutdownError = error.message;
      } finally {
        process.off('SIGINT', cancel);
        process.off('SIGTERM', cancel);
      }
    }
    if (exerciseError) throw exerciseError;
    const cSave = await checkSave(root, cordon);
    const aSave2 = await checkSave(root, agroprom, saves.aSave);
    report.finalCheckpoints = { [cordon]: cSave.stem, [garbage]: saves.gSave2.stem, [agroprom]: aSave2.stem };
    report.phases.push({ phase: 'Clean shutdown', resident: [] });
    report.passed = true;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log('Capacity report written to ' + join(root, 'report.json'));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
