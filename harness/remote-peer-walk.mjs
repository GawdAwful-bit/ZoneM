import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync,
  renameSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { startBridge } from '../client/bridge.mjs';
import { connect } from '../client/session.mjs';
import { prepareGame } from '../launcher/controller.mjs';
import { startServer } from '../src/server.mjs';
import { cordon, loadObstructionGeometry } from './movement-obstructions-plan.mjs';
import { validateVisualRoot } from './visual-only.mjs';

const peerId = 'walk-peer';
const viewerId = 'walk-viewer';
const traceLimit = 32 * 1024;
const lane = { left: -233.25, right: -229.75, x: -231.5, z: -161 };
const mailbox = (directory, name) => join(directory, 'remote-peer-walk-' + name + '.txt');

export function loadPeerLane(folder) {
  const geometry = loadObstructionGeometry(folder);
  const points = Array.from({ length: 9 }, (_, index) => {
    const x = lane.x + (index - 4) * 0.5;
    const node = geometry.nearestNode({ x, y: -20, z: lane.z }, { radius: 0.5, maxVertical: 2 });
    if (!node) throw Error('Missing stock AI ground support on the probe lane');
    return { level: cordon, x, y: node.y, z: lane.z };
  });
  const height = points.map(point => point.y);
  if (Math.max(...height) - Math.min(...height) > 0.13) throw Error('Stock lane exceeds the height budget');
  for (const [a, b] of [[points[0], points[8]], [points[8], points[0]]]) {
    if (!geometry.allowsMovement(a, b) || !geometry.allowsPlayerMove(a, b).clear)
      throw Error('Stock lane is obstructed');
  }
  return { geometry, course: { ...lane, y: points[4].y, startY: points[0].y } };
}

export function parsePeerWalk(text, token, leg) {
  if (typeof text !== 'string' || text.length > traceLimit ||
      !/^[a-f0-9]{32}$/.test(token) || !Number.isInteger(leg) || leg < 1 || leg > 4 ||
      !text.endsWith('\nEND\n')) return;
  const rows = text.slice(0, -5).split('\n');
  if (rows.shift() !== 'ZMPEERWALK1 ' + token + ' ' + leg) throw Error('Wrong walk trace session or leg');
  const outcome = rows.pop();
  if (!['reached', 'timeout'].includes(outcome) || !rows.length || rows.length > 180)
    throw Error('Malformed walk trace outcome or sample count');
  let last = -1;
  const samples = rows.map(row => {
    const [type, ms, ...fields] = row.split(' ');
    const peer = fields.length === 9;
    if (type !== 's' || !/^\d{1,4}$/.test(ms) || Number(ms) <= last || Number(ms) > 4000 ||
        peer !== (leg >= 3) || (!peer && (fields.length !== 4 || fields[3] !== '-')))
      throw Error('Malformed walk sample');
    last = Number(ms);
    const coordinates = fields.slice(0, peer ? 9 : 3).map(value => {
      if (!/^-?\d{1,5}\.\d{6}$/.test(value)) throw Error('Invalid walk coordinate');
      return Number(value);
    });
    const point = index => ({ x: coordinates[index], y: coordinates[index + 1], z: coordinates[index + 2] });
    return { ms:last, actor:point(0), ...(peer && { root:point(3), body:point(6) }) };
  });
  if (samples[0].ms !== 0) throw Error('Missing pre-input position');
  return { outcome, samples };
}

const horizontal = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function inspectLeg(trace, course, leg) {
  const { samples, outcome } = trace;
  const dir = leg % 2 ? 1 : -1;
  const from = dir === 1 ? course.left : course.right;
  const to = dir === 1 ? course.right : course.left;
  const near = sample => dir * (sample.actor.x - course.x);
  if (outcome !== 'reached' || samples.length < 10 || Math.abs(samples[0].actor.x - from) > 0.4 ||
      dir * (samples.at(-1).actor.x - to) < -0.01 || Math.abs(samples.at(-1).actor.x - to) > 0.45)
    throw Error('Trial ' + leg + ': actor did not walk between both course banks');

  let closeSamples = 0, minBodyDistance = Infinity, entry, exit;
  for (const [index, sample] of samples.entries()) {
    const { actor, body, root, ms } = sample;
    const previous = samples[index - 1];
    if (Math.abs(actor.z - course.z) > 0.2 || Math.abs(actor.y - course.y) > 0.4)
      throw Error('Trial ' + leg + ': actor left the walking lane');
    if (previous && (ms - previous.ms > 140 || Math.hypot(horizontal(actor, previous.actor), actor.y - previous.actor.y)
        > 0.07 + 0.011 * (ms - previous.ms)))
      throw Error('Trial ' + leg + ': discontinuous movement trace');
    if (root && body) {
      if (horizontal(root, course) > 0.06 || Math.abs(root.y - course.y) > 0.1 ||
          horizontal(root, body) > 0.07 || Math.abs(root.y - body.y) > 0.15)
        throw Error('Trial ' + leg + ': rendered body moved off the peer anchor');
      const distance = horizontal(actor, body);
      if (distance < 0.33 && Math.abs(actor.y - body.y) <= 0.3) closeSamples++;
      minBodyDistance = Math.min(minBodyDistance, distance);
    }
    if (!previous) continue;
    const cross = threshold => {
      const a = near(previous), b = near(sample);
      if (a < threshold && b >= threshold)
        return previous.ms + (ms - previous.ms) * (threshold - a) / (b - a);
    };
    entry ??= cross(-0.65);
    exit ??= cross(0.65);
  }
  if (entry === undefined || exit === undefined || exit <= entry)
    throw Error('Trial ' + leg + ': did not cross the central band');
  if (leg >= 3 && (closeSamples < 2 || minBodyDistance > 0.18))
    throw Error('Trial ' + leg + ': no observed overlap with the rendered body axis');
  return { leg, direction:dir, samples:samples.length, crossingMs:Math.round(exit-entry),
    ...(leg >= 3 && { closeSamples, minBodyDistance }), elapsedMs:samples.at(-1).ms };
}

export function adjudicatePeerWalk(traces, course) {
  if (traces.length !== 4) throw Error('Four complete directional trials are required');
  const results = traces.map((trace, index) => inspectLeg(trace, course, index + 1));
  for (let index = 0; index < 2; index++) {
    const control = results[index], occupied = results[index + 2];
    if (occupied.crossingMs > control.crossingMs * 1.6 + 120)
      throw Error('Trial ' + occupied.leg + ': peer lane transit too slow relative to control');
  }
  return results;
}

function readSample(filename, limit = traceLimit) {
  try {
    const file = lstatSync(filename);
    if (!file.isFile() || file.size > limit) throw Error('Invalid or oversized probe file');
    const data = readFileSync(filename, 'utf8');
    if (data.length > limit) throw Error('Oversized probe file');
    return data;
  } catch (error) {
    if (!['ENOENT', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
  }
}

function stageClient(root) {
  const dir = join(root, 'gamedata', 'scripts');
  mkdirSync(dir, { recursive:true });
  const shipped = new URL('../client/gamedata/scripts/', import.meta.url);
  for (const name of readdirSync(shipped)) {
    if (/^zonem(?:_[a-z]+)*\.script$/.test(name))
      writeFileSync(join(dir, name), readFileSync(new URL(name, shipped)), { flag:'wx' });
  }
  writeFileSync(join(dir, 'zonem_remote_peer_walk_probe.script'),
    readFileSync(new URL('./remote-peer-walk.script', import.meta.url)), { flag:'wx' });
}

async function runLive({ root:input, geometry:geometryDir, output, mode, signal }) {
  if (process.platform !== 'win32') throw Error('The native peer walk requires Windows');
  const root = validateVisualRoot(input);
  if (lstatSync(join(root, 'zonem-fs.ltx'), { throwIfNoEntry:false })) throw Error('Expected a fresh disposable launch layout');
  const { geometry, course } = loadPeerLane(geometryDir);
  const outputPath = resolve(output);
  const resultPath = join(realpathSync(dirname(outputPath)), basename(outputPath));
  const fd = openSync(resultPath, 'wx');
  const dir = join(root, 'appdata', 'zonem');
  const tag = randomBytes(16).toString('hex');
  const report = { ok:false, mode, course, traces:[], acknowledgements:[], shutdown:null };
  const accounts = Object.fromEntries([viewerId, peerId].map(id => [id, randomBytes(32).toString('hex')]));
  let failure, server, bridge, bot, heartbeat, boot, game, closed, actor, roster, exit, admitted;

  function fail(reason) { failure ??= reason; }
  async function wait(label, check, timeout) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const err = readSample(mailbox(dir, 'error'), 512);
      if (err?.startsWith(tag + ' ')) throw Error(err.slice(tag.length + 1).trim());
      if (failure) throw failure;
      if (closed) throw Error('Native client exited while waiting for ' + label);
      const value = check();
      if (value) return value;
      await sleep(30, undefined, { signal });
    }
    throw Error('Timed out waiting for ' + label);
  }
  function command(name, value) {
    const path = mailbox(dir, name);
    writeFileSync(path + '.tmp', value, { flag:'wx' });
    renameSync(path + '.tmp', path);
  }
  try {
    signal.throwIfAborted();
    stageClient(root);
    mkdirSync(dir, { recursive:true });
    writeFileSync(join(dir, 'replica.txt'), 'client', { flag:'wx' });
    command('plan', [tag, course.left, course.right, course.startY, course.z, mode].join(' ') + '\n');
    boot = prepareGame(root);
    game = spawn(join(root, 'bin', 'AnomalyDX11.exe'), boot.args, { cwd:root, stdio:'ignore', windowsHide:true });
    exit = new Promise(done => {
      game.once('error', fail);
      game.once('close', (code, exitSignal) => {
        closed = { code, signal:exitSignal };
        done(closed);
      });
    });
    await wait('settled client and expected attachment constructor',
      () => readSample(mailbox(dir, 'ready'), 80) === tag + ' ' + mode + '\n', 180000);
    server = await startServer({ host:'127.0.0.1', port:0, accounts, geometry,
      maxPlayers:2, persistCharacters:false });
    const config = id => ({ host:'127.0.0.1', port:server.port, id, token:accounts[id] });
    bridge = startBridge(dir, config(viewerId), {
      onError:fail,
      onEvent(message) {
        if (message.type === 'actor') actor = message;
        if (message.type === 'state') roster = message;
      },
    });
    const accepted = () => roster?.players.find(player => player.id === viewerId && player.level === cordon);
    const visible = () => roster?.players.some(player => player.id === peerId);
    await wait('viewer replication', accepted, 10000);
    for (const leg of [1, 2, 3, 4]) {
      if (leg === 3) {
        const anchor = { level:cordon, x:course.x, y:course.y, z:course.z, yaw:0 };
        bot = connect(config(peerId), anchor, message => {
          if (message.type === 'error' || message.type === 'correction') return fail(Error('Peer admission failed: ' + message.code));
          if (message.type === 'state')
            admitted = message.players.some(player => player.id === peerId && player.level === cordon &&
              horizontal(player, anchor) < 0.001 && Math.abs(player.y - anchor.y) < 0.001);
        }, fail);
        heartbeat = setInterval(() => bot.send({ type:'ping' }), 1500);
        await wait('stationary authenticated peer', () => admitted && visible(), 10000);
      }
      command('go', tag + ' ' + leg + '\n');
      const tracePath = mailbox(dir, 'leg-' + leg);
      report.traces.push(tracePath);
      const trace = await wait('walk leg ' + leg,
        () => parsePeerWalk(readSample(tracePath), tag, leg), 10000);
      const last = trace.samples.at(-1).actor;
      const acceptedLeg = await wait('server acceptance of leg ' + leg, () => {
        const pose = accepted();
        const direction = leg % 2 ? 1 : -1;
        if (pose && actor?.command === 0 && direction * (pose.x - last.x) >= -0.12 &&
            horizontal(pose, last) <= 0.4 && Math.abs(pose.y - last.y) <= 0.3 &&
            Number.isSafeInteger(roster.ack) && roster.ack > (report.acknowledgements.at(-1)?.ack ?? 0))
          return { leg, ack:roster.ack, x:pose.x, y:pose.y, z:pose.z };
      }, 3000);
      report.acknowledgements.push(acceptedLeg);
      (report.observed ??= []).push(trace);
    }
    bot.close();
    clearInterval(heartbeat);
    await wait('server and rendered peer removal',
      () => !visible() && readSample(mailbox(dir, 'departed'), 80) === tag + '\n', 5000);
    report.departureVerified = true;
    report.results = adjudicatePeerWalk(report.observed, course);
    report.ok = true;
  } catch (error) {
    report.error = error.message;
  } finally {
    clearInterval(heartbeat);
    bot?.close();
    try {
      if (game && !closed) {
        command('quit', tag + '\n');
        await Promise.race([exit, sleep(7000, undefined, { ref:false })]);
      }
      if (game && !closed) {
        game.kill();
        await Promise.race([exit, sleep(5000, undefined, { ref:false })]);
        throw Error('Native client did not exit on the probe quit command');
      }
      if (game && (closed?.code !== 0 || closed?.signal)) throw Error('Native client exit was unclean');
    } catch (error) {
      report.ok = false;
      report.shutdownError = error.message;
      if (game && !closed) {
        game.kill();
        await Promise.race([exit, sleep(5000, undefined, { ref:false })]);
      }
    } finally {
      report.shutdown = closed;
      for (const cleanup of [() => bridge?.stop(), () => server?.close(), () => { if (!game || closed) boot?.restore(); }]) {
        try { await cleanup(); }
        catch (error) {
          report.ok = false;
          (report.cleanupErrors ??= []).push(error.message);
        }
      }
      delete report.observed;
      try { writeFileSync(fd, JSON.stringify(report, null, 2) + '\n'); }
      finally { closeSync(fd); }
    }
  }
  console.log(resultPath);
  if (!report.ok) process.exitCode = 1;
}

if (import.meta.main) {
  const controller = new AbortController();
  const cancel = () => controller.abort(Error('Peer walk interrupted'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const { values } = parseArgs({ options: {
      live:{ type:'boolean' }, root:{ type:'string' }, output:{ type:'string' },
      geometry:{ type:'string', default:fileURLToPath(new URL('../.local/geometry13/stock-surface/levels/l01_escape', import.meta.url)) },
      mode:{ type:'string', default:'visual' },
    } });
    if (!values.live || !values.root || !values.output || !['visual', 'stock'].includes(values.mode))
      throw Error('Usage: node harness/remote-peer-walk.mjs --live --root <disposable-game> --output <new-report.json> [--mode visual|stock] [--geometry <stock-cordon>]');
    await runLive({ ...values, signal:controller.signal });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
