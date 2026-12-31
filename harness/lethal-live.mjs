import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, constants, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { connect } from '../client/session.mjs';
import { createCertificate } from '../dedicated/certificate.mjs';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { openWorld } from '../src/persistence.mjs';
import { createPopulation } from '../src/population.mjs';
import { startServer } from '../src/server.mjs';
import { connectSimulation, trace } from '../src/simulation.mjs';
import { PLAYTEST } from '../src/world.mjs';

const host = '127.0.0.1';
const level = 'l01_escape';
const roles = ['alpha', 'bravo'];
const pm = 'wpn_pm';
const lifeId = /^e(\d{1,5})_\d+$/;
const sectionId = /^[a-zA-Z0-9_.-]{1,96}$/;
const angle = (from, to) => Math.atan2(from.x - to.x, to.z - from.z);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const entry = (file) => lstatSync(file, { throwIfNoEntry: false });
const inLethalWindow = (hp, loss) => hp > 0 && hp <= Math.min(loss.alpha, loss.bravo) + 0.000001;

function read(file, limit = 16384) {
  try {
    const info = entry(file);
    if (!info?.isFile() || info.size > limit) return;
    const text = readFileSync(file, 'utf8');
    if (text.length <= limit) return text;
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
}

export function parseLethalSample(raw, target) {
  if (!raw?.endsWith('\nEND\n') || raw.length > 32768) return;
  const [header, ...rows] = raw.slice(0, -5).split('\n');
  const match = /^(\d+) (\d+) ([a-zA-Z0-9_.-]+) ([01]) (-?\d+\.\d+) (\d+) ([01])$/.exec(header);
  if (!match) return;
  const [, at, id, section, alive, hp, deathTime, overflow] = match;
  if (+id !== +lifeId.exec(target.id)?.[1] || section !== target.section ||
      !Number.isSafeInteger(+at) || !Number.isSafeInteger(+deathTime) || !Number.isFinite(+hp)) return;
  const sample = { at: +at, id: +id, section, alive: alive === '1', hp: +hp, deathTime: +deathTime,
    overflow: overflow === '1', hits: [], terminalHits: [], deaths: [], items: [] };
  const seen = new Set();
  for (const row of rows) {
    const event = /^([hdt]) (\d{1,5})$/.exec(row);
    if (event && +event[2] <= 65535) {
      sample[event[1] === 'h' ? 'hits' : event[1] === 't' ? 'terminalHits' : 'deaths'].push(+event[2]);
      continue;
    }
    const item = /^i (\d{1,5}) (\S+)$/.exec(row);
    if (!item || +item[1] >= 65535 || !sectionId.test(item[2]) || seen.has(+item[1])) return;
    sample.items.push({ id: +item[1], section: item[2] });
    seen.add(+item[1]);
  }
  return sample;
}

function ray(pose, target) {
  const y = pose.y + 1.5;
  const dx = target.x - pose.x, dy = target.y + 1.25 - y, dz = target.z - pose.z;
  const length = Math.hypot(dx, dy, dz);
  return [pose.x, y, pose.z, dx / length, dy / length, dz / length];
}

export function planLethalLanes(rows, previous, geometry, section) {
  for (const target of rows) {
    const last = previous.get(target.id);
    if (!lifeId.test(target.id) || target.kind !== 's' || target.hp < 0.9 ||
        target.nativeStoryId !== undefined || target.scriptStoryId !== undefined ||
        (section && target.section !== section) || target.target !== '-' ||
        !last || last.hp !== target.hp || distance(target, last) > 0.1) continue;
    const lanes = [];
    for (let index = 0; index < 12; index++) {
      const bearing = target.yaw + index * Math.PI / 6;
      const node = geometry.nearestNode({ x: target.x + 1.95 * Math.sin(bearing), y: target.y,
        z: target.z - 1.95 * Math.cos(bearing) }, { radius: 0.55, maxVertical: 0.45 });
      if (!node || distance(node, target) < 1.35 || distance(node, target) > 2.45 || !geometry.allows(node, target) ||
          lanes.some((slot) => distance(slot, node) < 0.8 || distance(slot, node) > 2.75)) continue;
      const pose = { id: roles[lanes.length], level, x: node.x, y: node.y, z: node.z, yaw: angle(node, target) };
      if (trace(pose, ray(pose, target), rows, geometry)?.id !== target.id) continue;
      lanes.push(pose);
      if (lanes.length === 2) return { target, lanes };
    }
  }
}

function database(path, cb) {
  const db = new DatabaseSync(path);
  try { return cb(openWorld(db)); } finally { db.close(); }
}

function chooseToken(alpha, bravo, sample) {
  for (const item of alpha) {
    const id = /^i-(\d+)-\d+$/.exec(item.token);
    if (id && sample.items.some((native) => native.id === +id[1] && native.section === item.section) &&
        bravo.some((peer) => peer.token === item.token && peer.section === item.section &&
          peer.count === item.count && peer.ammo === item.ammo && peer.condition === item.condition))
      return { ...item, engineId: +id[1] };
  }
}

// The worker mailbox is read only here. Its production connector owns every command.
export function monitorLethalMailbox(dir) {
  const operations = new Map();
  function poll() {
    const cmd = /^(\d+) (hit|inspect|claim) (\S+) (\S+)(?: .* ([a-f0-9]{32}))?\n$/.exec(read(join(dir, 'commands.txt')) ?? '');
    if (cmd && !operations.has(+cmd[1])) {
      if (operations.size >= 64) throw Error('Unexpected number of worker commands');
      operations.set(+cmd[1], { sequence: +cmd[1], type: cmd[2], target: cmd[3], item: cmd[4], key: cmd[5] });
    }
    const result = /^(\d+) ([^\r\n]+)\n$/.exec(read(join(dir, 'results.txt')) ?? '');
    const op = operations.get(+result?.[1]);
    if (op) op.result = result[2];
  }
  return { poll, operations: () => [...operations.values()] };
}

export async function runLethalScenario({ dbPath, simulation, geometry, plan, arm, observe, proxyIds, mailbox,
  signal, report = {}, timeout = 8000 }) {
  const { target, lanes } = plan;
  const admissions = [], peers = [];
  let server, fault, heartbeat, watcher, armed;
  Object.assign(report, { passed: false, target, lanes, admissions, calibration: [] });
  const audit = { ...simulation, shoot(pose, action, now, graph, contact) {
    assert.ok(admissions.length < 14, 'Unexpected extra combat admissions');
    admissions.push({ role: pose.id, seq: action.seq, target: contact?.authority.target ?? null, at: now });
    return simulation.shoot(pose, action, now, graph, contact);
  } };
  const accounts = Object.fromEntries(roles.map((id) => [id, randomBytes(32).toString('hex')]));
  const transport = createCertificate(host);

  function check() {
    signal?.throwIfAborted();
    if (fault) throw fault;
  }
  async function until(label, pass, ms = timeout) {
    const deadline = performance.now() + ms;
    while (performance.now() < deadline) {
      check();
      const value = pass();
      if (value) return value;
      await sleep(20, undefined, { signal });
    }
    throw Error(`Timed out waiting for ${label}`);
  }
  function send(peer, actions = []) {
    check();
    peer.session.send({ type: 'scene', seq: ++peer.seq, restored: true, inventory: peer.inventory, actions });
  }
  function inspect(peer, token) {
    const seq = ++peer.action;
    send(peer, [{ seq, type: token ? 'claim' : 'loot', id: target.id, count: 0, ...(token && { token }) }]);
    return seq;
  }
  function fire(shooters) {
    // Validate both rays against the production view immediately before either write.
    const now = performance.now();
    const intents = shooters.map((peer) => {
      const rows = simulation.view(peer.pose, now);
      const row = rows.find(({ id }) => id === target.id);
      assert.ok(row?.hp > 0, 'Enrolled target left the live view');
      const direction = ray(peer.pose, row);
      assert.equal(trace(peer.pose, direction, rows, geometry)?.id, target.id, 'Target moved out of the enrolled firing lane');
      const count = peer.inventory.loaded;
      assert.ok(count > 0, 'The shooter has no observed magazine rounds');
      return { type: 'shot', id: pm, seq: ++peer.action, count, ray: direction };
    });
    return shooters.map((peer, index) => {
      const intent = intents[index];
      peer.inventory.loaded--;
      peer.inventory.pm.loaded--;
      const at = performance.now();
      send(peer, [intent]);
      return { role: peer.id, seq: intent.seq, before: intent.count, after: intent.count - 1, at };
    });
  }
  function sample() {
    const value = observe();
    if (value?.overflow) throw Error('The native probe exceeded its bounded observation capacity');
    return value;
  }
  function admitted(shot) {
    const rows = admissions.filter((row) => row.role === shot.role && row.seq === shot.seq);
    if (!rows.length) return;
    assert.equal(rows.length, 1, 'A single ammo decrement admitted multiple intents');
    assert.equal(rows[0].target, target.id, 'Server admitted a shot at a different target or missed');
    return rows[0];
  }
  try {
    database(dbPath, (world) => world.checkpoint(lanes.map((pose) => ({ pose, characterId: world.character(pose.id).id }))));
    server = await startServer({ host, port: 0, maxPlayers: 2, accounts, transport, playtest: true,
      dbPath, geometry, simulation: audit });
    for (const pose of lanes) {
      const peer = { id: pose.id, seq: 0, action: 0 };
      peers.push(peer);
      peer.session = connect({ host, port: server.port, id: peer.id, token: accounts[peer.id],
        build: PLAYTEST, liveWorld: true, secure: true, caPem: transport.cert, run: `lethal-${peer.id}` }, pose, (message) => {
        if (message.type === 'error' || message.type === 'correction') throw Error(message.code ?? message.type);
        if (message.type === 'welcome') {
          assert.ok(!peer.welcome && message.restored && message.worldId && message.characterId && message.pm);
          assert.equal(message.id, peer.id);
          assert.ok(message.spawn.level === level && distance(pose, message.spawn) < 0.01);
          assert.ok(message.pm.loaded >= 2);
          peer.welcome = message;
          peer.pose = { ...message.spawn, id: peer.id };
          const { loaded, reserve, condition } = message.pm;
          peer.inventory = { weapon: pm, hp: 1, loaded, reserve, compatible: reserve, pm: { ready: true, loaded, condition } };
        }
        if (message.type === 'scene') peer.frame = message;
      }, (error) => { fault ??= Error(`${peer.id}: ${error.message}`); });
    }
    await until('both authenticated Cordon checkpoints', () => peers.every((peer) => peer.inventory));
    assert.notEqual(peers[0].welcome.characterId, peers[1].welcome.characterId);
    heartbeat = setInterval(() => {
      try { for (const peer of peers) send(peer); } catch (error) { fault ??= error; }
    }, 85);
    watcher = setInterval(() => {
      try { mailbox.poll(); } catch (error) { fault ??= error; }
    }, 15);
    await until('both production scene views', () => peers.every((peer) =>
      peer.frame?.rows.some((row) => row.id === target.id && row.hp > 0)));
    const proxies = await until('two distinct ready native shooter proxies', proxyIds, Math.max(timeout, 12000));
    assert.ok(proxies.alpha !== proxies.bravo && proxies.alpha !== +lifeId.exec(target.id)[1] &&
      proxies.bravo !== +lifeId.exec(target.id)[1] && proxies.keys.alpha !== proxies.keys.bravo);
    report.proxies = proxies;
    await arm();
    armed = true;
    let before = await until('read-only native observer', sample);
    const initial = before;
    assert.ok(initial.alive && initial.hp > 0 && !initial.hits.length && !initial.deaths.length);
    const measured = {};
    for (let i = 0; i < 12; i++) {
      if (inLethalWindow(before.hp, measured)) break;
      const shooters = peers.filter((peer) => peer.inventory.loaded > 1);
      const peer = shooters.find((peer) => measured[peer.id] === undefined) ?? shooters.find((peer) => peer.id === roles[i % 2]) ?? shooters[0];
      assert.ok(peer, 'Could not reach the lethal window while reserving a round for each shooter');
      const [shot] = fire([peer]);
      const after = await until(`${peer.id} authenticated shot and native health loss`, () => {
        const current = sample();
        if (!current || current.at <= before.at) return;
        assert.ok(current.alive && !current.deaths.length, 'The NPC died during calibration');
        const newHits = current.hits.slice(before.hits.length);
        assert.ok(newHits.length <= 1 && newHits.every((id) => id === proxies[peer.id]), 'Foreign or duplicate calibration hit');
        if (newHits.length && current.hp < before.hp - 0.0001 && admitted(shot)) return current;
      });
      const loss = before.hp - after.hp;
      measured[peer.id] = Math.min(measured[peer.id] ?? Infinity, loss);
      report.calibration.push({ ...shot, hpBefore: before.hp, hpAfter: after.hp, loss });
      before = after;
    }
    before = sample() ?? before;
    assert.ok(before.alive && before.deaths.length === 0 && before.hits.length === report.calibration.length &&
      inLethalWindow(before.hp, measured),
    'Live health did not reach a window below both independently observed PM losses');
    await until('the latest live NPC impact in both client views', () => peers.every((peer) => peer.frame?.rows.some((row) =>
      row.id === target.id && row.hp > 0 && Math.abs(row.hp - before.hp) <= 0.01)));
    const preBurst = sample();
    assert.ok(preBurst?.alive && preBurst.hits.length === before.hits.length && inLethalWindow(preBurst.hp, measured),
      'The native target left the calibrated lethal window');
    before = preBurst;
    const burst = fire(peers);
    report.burst = { hpBefore: before.hp, isolatedLossFloor: measured, shots: burst,
      sendSkewMs: burst[1].at - burst[0].at };
    assert.ok(report.burst.sendSkewMs <= 10, 'Burst socket writes were more than 10 ms apart');
    const accepted = await until('two ammo-backed admissions against the same target', () => {
      const shots = burst.map(admitted);
      return shots.every(Boolean) && shots;
    });
    report.burst.admissionSkewMs = Math.abs(accepted[0].at - accepted[1].at);
    assert.ok(report.burst.admissionSkewMs <= 100, 'Burst production scene admissions were more than 100 ms apart');
    const death = await until('native death callback and two decoded zero-HP scene views', () => {
      const current = sample();
      if (!current || !current.deathTime || current.alive || current.hp > 0 || !current.deaths.length) return;
      if (peers.every((peer) => peer.frame?.rows.some((row) => row.id === target.id && row.hp === 0))) return current;
    });
    // The connector holds a shot for at most 1.5 s. Inspect only after the second
    // hit has run or expired, so a new mailbox operation cannot obscure it.
    await sleep(1600, undefined, { signal });
    check();
    mailbox.poll();
    const terminal = sample();
    assert.ok(terminal && !terminal.alive && terminal.deathTime === death.deathTime && terminal.hp <= 0);
    const killers = terminal.deaths;
    const nativeHits = terminal.hits.slice(before.hits.length);
    const authors = roles.map((role) => proxies[role]);
    assert.ok(killers.length === 1 && authors.includes(killers[0]), 'Expected one death attributed to an authenticated shooter proxy');
    assert.ok((terminal.terminalHits ?? []).every((id) => authors.includes(id)),
      'Unexpected attacker after native HP reached zero');
    assert.ok(nativeHits.length >= 1 && nativeHits.length <= 2 && new Set(nativeHits).size === nativeHits.length &&
      nativeHits.every((id) => authors.includes(id)), 'Unexpected native hit callback source');
    assert.ok(peers.every((peer) => peer.frame?.rows.some((row) => row.id === target.id && row.hp === 0)), 'A decoded view lost the corpse');
    const commands = mailbox.operations().filter((op) => op.type === 'hit');
    const calibration = commands.slice(0, report.calibration.length);
    const final = commands.slice(report.calibration.length);
    assert.ok(calibration.length === report.calibration.length && calibration.every((op, index) =>
      op.target === target.id && op.result === 'hit' && op.key === proxies.keys[report.calibration[index].role]));
    assert.ok(final.length >= 1 && final.length <= 2 && final.every((op) => op.target === target.id && ['hit', 'none'].includes(op.result)) &&
      final.some((op) => op.result === 'hit' && op.key === proxies.keys[roles[authors.indexOf(killers[0])]]) &&
      final.every((op) => roles.some((role) => proxies.keys[role] === op.key)) && new Set(final.map((op) => op.key)).size === final.length,
    'Unexpected final native hit commands or replies');
    report.death = { ...death, hits: nativeHits, terminalHits: terminal.terminalHits ?? [], callbacks: killers, sceneViews: roles,
      dispatch: final.length === 2 ? 'two-native-commands' : 'one-native-command', commands: final };
    report.ammo = database(dbPath, (world) => peers.map((peer) => {
      const state = world.loadouts.get(peer.welcome.characterId);
      assert.equal(state.loaded, peer.inventory.loaded);
      assert.equal(state.reserve, peer.welcome.pm.reserve);
      assert.deepEqual(world.loot.pending(peer.welcome.characterId), []);
      return { role: peer.id, before: peer.welcome.pm.loaded, after: state.loaded, reserve: state.reserve };
    }));

    const queries = peers.map((peer) => inspect(peer));
    const listed = await until('both native corpse inspections', () => {
      const bodies = peers.map((peer) => peer.frame?.body);
      return bodies.every((body, i) => body?.request === queries[i] && body.target === target.id) && bodies;
    });
    const item = await until('a shared stock item in the engine corpse inventory', () => {
      const current = sample();
      return current && chooseToken(listed[0].rows, listed[1].rows, current);
    });
    const claims = peers.map((peer) => inspect(peer, item.token));
    const outcomes = await until('both contested claim outcomes', () => {
      const results = peers.map((peer) => peer.frame?.body?.outcome);
      return results.every((result, i) => result?.seq === claims[i] && result.token === item.token) && results;
    });
    const winner = outcomes.findIndex((outcome) => outcome.accepted);
    assert.ok(winner >= 0 && outcomes.filter((outcome) => outcome.accepted).length === 1);
    const removed = await until('the exact claimed native item to leave the corpse', () => {
      const current = sample();
      return current && current.at > terminal.at && !current.alive && !current.items.some(({ id }) => id === item.engineId) && current;
    });
    mailbox.poll();
    const [op, ...duplicates] = mailbox.operations().filter((row) => row.type === 'claim');
    assert.ok(!duplicates.length && op?.target === target.id && op.item === item.token && op.result?.startsWith(`item ${item.section} `),
      'Expected exactly one matching native claim and reply');
    const [receipts, lots] = database(dbPath, (world) => [
      peers.map((peer) => world.loot.pending(peer.welcome.characterId)),
      peers.map((peer) => world.inventory.page(peer.welcome.characterId)),
    ]);
    const { section, count, ammo, condition } = item;
    assert.deepEqual(receipts[winner].map((row) => ({ section: row.section, count: row.count, ammo: row.ammo, condition: row.condition })),
      [{ section, count, ammo, condition }]);
    assert.deepEqual(receipts[1 - winner], []);
    assert.deepEqual(lots[winner].map((row) => ({ id: row.id, section: row.section, count: row.count, ammo: row.ammo, condition: row.condition })),
      [{ id: receipts[winner][0].id, section, count, ammo, condition }]);
    assert.deepEqual(lots[1 - winner], []);
    report.loot = { ...item, winner: peers[winner].id, receipt: receipts[winner][0].id, removedAt: removed.at, command: op };
    assert.equal(final.length, 2, 'One burst intent was admitted but no second native command was observed');
    report.passed = true;
    return report;
  } finally {
    clearInterval(heartbeat);
    clearInterval(watcher);
    for (const peer of peers) peer.session?.close();
    try {
      report.commands = mailbox.operations();
      if (armed) report.lastNativeSample = observe();
    } finally {
      await server?.close();
    }
  }
}

export function findLethalProxies(dir, lanes) {
  const targets = read(join(dir, 'targets.txt'));
  const statuses = read(join(dir, 'target-status.txt'));
  if (!targets?.endsWith('\nEND\n') || !statuses?.endsWith('\n')) return;
  const found = { keys: {} };
  for (const pose of lanes) {
    const line = targets.split('\n').find((row) => {
      const [key, x, y, z] = row.split(' ');
      return /^[a-f0-9]{32}$/.test(key) && distance(pose, { x: +x, y: +y, z: +z }) < 0.005;
    });
    const key = line?.split(' ')[0];
    const status = key && statuses.split('\n').find((row) => row.startsWith(`${key} `));
    if (!status) return;
    const [, id, ready, delta] = status.split(' ');
    if (ready !== 'true' || !/^\d{1,5}$/.test(id) || +id >= 65535 || !Number.isFinite(+delta) || +delta > 0.75) return;
    found[pose.id] = +id;
    found.keys[pose.id] = key;
  }
  return found;
}

async function waitForLanes(worker, simulation, geometry, section, signal) {
  const population = createPopulation();
  const deadline = performance.now() + 120000;
  let previous = new Map();
  while (performance.now() < deadline) {
    signal.throwIfAborted();
    const raw = read(join(worker.dir, 'population-out.txt'), 2 * 1024 * 1024);
    const now = performance.now();
    if (raw && simulation.ready() && population.ingest(raw, now)) {
      const rows = raw.split('\n').slice(1, -2).map((row) => population.get(row.split(' ')[1], now)).filter(Boolean);
      const plan = planLethalLanes(rows, previous, geometry, section);
      if (plan) return plan;
      previous = new Map(rows.map((row) => [row.id, row]));
    }
    await sleep(80, undefined, { signal });
  }
  throw Error('No stable ordinary Cordon stalker with two clear, in-range stock graph nodes');
}

export function allocateLethalRoot(sourcePath, rootPath) {
  const source = realpathSync(sourcePath);
  if (!entry(join(source, '.zonem-host'))?.isFile() || entry(join(source, '.zonem-host.lock')))
    throw Error('Use a stopped disposable provisioned worker as the source');
  const requested = resolve(rootPath);
  const root = join(realpathSync(dirname(requested)), relative(dirname(requested), requested));
  const fromSource = relative(source, root);
  if (!fromSource || (!isAbsolute(fromSource) && fromSource !== '..' && !fromSource.startsWith(`..${sep}`)))
    throw Error('Place the fresh run root outside the source worker');
  mkdirSync(root);
  return { source, root };
}

export async function runLethalLive(options = {}, interrupt) {
  const { live, source, root, geometry, spawn, section } = options;
  if (live !== true || ![source, root, geometry, spawn].every((p) => typeof p === 'string' && /^[a-z]:[\\/]/i.test(p)) ||
      (section !== undefined && !/^[a-zA-Z0-9_]{1,96}$/.test(section)))
    throw Error('Use --live --source STOPPED_WORKER --root NEW_DIRECTORY --geometry CORDON_LEVEL --spawn STOCK_ALL_SPAWN [--section STOCK_STALKER_SECTION]');
  if (process.platform !== 'win32') throw Error('The native lethal probe requires Windows');
  const helper = fileURLToPath(new URL('../dedicated/WorkerWindow.exe', import.meta.url));
  if (!entry(helper)?.isFile() || process.env.ZONEM_SHOW_WORKER === '1') throw Error('The hidden worker helper must be enabled');
  interrupt?.throwIfAborted();
  const graph = loadGeometry(geometry, level);
  const paths = allocateLethalRoot(source, root);
  const failure = new AbortController();
  const signal = AbortSignal.any([failure.signal, AbortSignal.timeout(210000), ...(interrupt ? [interrupt] : [])]);
  const report = { version: 1, passed: false };
  const onWarning = (warning) => {
    if (warning.message === 'Could not hide the stock Monolith worker window.') failure.abort(warning);
  };
  let worker, simulation, stopping = false;
  process.on('warning', onWarning);
  try {
    const game = provisionWorker(paths.source, join(paths.root, 'worker'));
    const watcher = fileURLToPath(new URL('./lethal-live.script', import.meta.url));
    const scripts = join(game, 'gamedata', 'scripts');
    mkdirSync(scripts, { recursive: true });
    copyFileSync(watcher, join(scripts, 'zonem_lethal_live.script'), constants.COPYFILE_EXCL);
    signal.throwIfAborted();
    worker = await startWorker(game, { level, spawnPath: spawn, peerVision: true,
      authorizeBoot: () => !signal.aborted });
    worker.child.once('exit', (code, exitSignal) => {
      if (!stopping) failure.abort(Error(`Native worker exited during the run (${code ?? exitSignal})`));
    });
    if (worker.child.exitCode !== null || worker.child.signalCode !== null) throw Error('Native worker exited during startup');
    simulation = connectSimulation(worker.dir, level, { npcCombat: true });
    const plan = await waitForLanes(worker, simulation, graph, section, signal);
    const result = await runLethalScenario({ dbPath: join(paths.root, 'world.sqlite'), simulation, geometry: graph, plan,
      arm: () => writeFileSync(join(worker.dir, 'lethal-watch.txt'), `${lifeId.exec(plan.target.id)[1]} ${plan.target.section}\n`, { flag: 'wx' }),
      observe: () => parseLethalSample(read(join(worker.dir, 'lethal-sample.txt'), 32768), plan.target),
      proxyIds: () => findLethalProxies(worker.dir, plan.lanes), mailbox: monitorLethalMailbox(worker.dir), signal, report });
    return result;
  } catch (error) {
    report.passed = false;
    report.error = error.message;
    throw error;
  } finally {
    simulation?.close();
    try {
      if (worker) {
        stopping = true;
        await worker.stop();
      }
    } catch (error) {
      report.passed = false;
      report.cleanupError = error.message;
      if (!report.error) throw error;
    } finally {
      process.off('warning', onWarning);
      writeFileSync(join(paths.root, 'lethal-live.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    }
  }
}

if (import.meta.main) {
  const interrupt = new AbortController();
  const stop = () => interrupt.abort(Error('Interrupted'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, root: { type: 'string' },
      geometry: { type: 'string' }, spawn: { type: 'string' }, section: { type: 'string' } } });
    console.log(JSON.stringify(await runLethalLive(values, interrupt.signal), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
  finally { process.off('SIGINT', stop); process.off('SIGTERM', stop); }
}
