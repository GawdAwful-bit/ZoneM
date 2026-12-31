import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from '../src/server.mjs';
import { startBridge } from '../client/bridge.mjs';
import { parseGameArgs, runGame } from './game.mjs';

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const angle = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

export function readRender(text) {
  if (text.startsWith('ERR ')) throw Error(text.trim());
  if (!text.endsWith('\nEND\n')) return;
  const [header, ...lines] = text.slice(0, -5).split('\n');
  const seq = /^ZM2 (\d+)$/.exec(header);
  if (!seq) return;
  const objects = [];
  for (const line of lines) {
    if (!line) continue;
    const [id, ...values] = line.split(' ');
    const gait = values.length === 6 ? values.pop() : undefined;
    if (gait !== undefined && !['walk', 'run', 'idle','crouch','lowwalk'].includes(gait)) throw Error('Bad motion readback');
    const [x, y, z, yaw, height] = values.map(Number);
    if (!/^[\w-]+$/.test(id) || values.length !== 5 || ![x, y, z, yaw, height].every(Number.isFinite))
      throw Error('Bad transform readback');
    objects.push({ id, x, y, z, yaw, height, ...(gait ? { gait } : {}) });
  }
  return { seq: Number(seq[1]), objects };
}

export function matches(viewer, other) {
  const { actor, render, state } = viewer;
  if (!other.actor || !actor || !state || !render || render.seq !== actor.seq || !state.ack) return false;
  if (actor.level !== other.actor.level || actor.peers !== 1 || render.objects.length !== 1) return false;
  const observed = render.objects[0];
  const network = state.players.find((p) => p.id === other.id);
  return (
    observed.id === other.id &&
    observed.height > 1.1 &&
    observed.height < 2.1 &&
    network &&
    [network, observed].every((p) => distance(p, other.actor) < 0.08 && angle(p.yaw, other.actor.yaw) < 0.04)
  );
}

async function pair(values) {
  const root = resolve(values.root);
  const ids = ['alpha', 'bravo'];
  const packaged = Boolean(values.alpha || values.bravo || values['server-package']);
  if (packaged && !(values.alpha && values.bravo && values['server-package']))
    throw Error('Package tests need both launcher folders (--alpha and --bravo) and --server-package');
  const gameRoot = (id) => (packaged ? resolve(values[id], 'Game') : join(root, id));
  if (realpathSync(gameRoot('alpha')) === realpathSync(gameRoot('bravo')))
    throw Error('Use separate game installations');
  const serverFactory = packaged
    ? (await import(pathToFileURL(resolve(values['server-package'], 'src/server.mjs')))).startServer
    : startServer;
  if (
    !values.save &&
    !values.fresh &&
    ids.every((id) => existsSync(join(gameRoot(id), 'appdata/savedgames/zonemfixture.scop')))
  ) {
    values.save = 'zonemfixture';
  }
  if (values.fresh && values.save) throw Error('Choose either --fresh or --save');
  const clients = ids.map((id) => ({ id, done: Promise.withResolvers() }));
  for (const c of clients) {
    c.startBridge = packaged
      ? (await import(pathToFileURL(resolve(values[c.id], 'payload/client/bridge.mjs')))).startBridge
      : startBridge;
    if (packaged)
      for (const file of ['zonem.script', 'zonem_render.script', 'zonem_loot.script'])
        if (!existsSync(join(gameRoot(c.id), 'gamedata/scripts', file)))
          throw Error('Package missing ' + file);
  }
  const [a, b] = clients;
  const output = resolve('artifacts/pair-' + Date.now());
  const checks = [];
  const started = Date.now();
  const control = new AbortController();
  const { signal } = control;
  const abort = (error) => control.abort(error);
  const accounts = Object.fromEntries(ids.map((id) => [id, randomBytes(32).toString('hex')]));
  const server = await serverFactory({ port: 0, accounts, maxPlayers: 2 });
  const timeout = setTimeout(
    () => abort(Error('Paired scenario deadline exceeded')),
    Number(values.timeout) * 1000,
  );
  const sample = () =>
    clients.map(({ id, pid, actor, state, render }) => ({ id, pid, actor, ack: state?.ack, render }));
  function launch(c) {
    const task = async (dir, opts) => {
      c.pid = opts.pid;
      const failure = () => abort(opts.signal.reason);
      opts.signal.addEventListener('abort', failure, { once: true });
      c.bridge = c.startBridge(
        dir,
        { id: c.id, port: server.port, token: accounts[c.id] },
        {
          onError: abort,
          onEvent(msg) {
            if (msg.type === 'state') c.state = msg;
            if (msg.type !== 'actor') return;
            if (!Number.isFinite(msg.yaw)) return abort(Error(c.id + ' needs Monolith script attachments'));
            c.actor = msg;
            try {
              const rendered = readRender(readFileSync(join(dir, 'rendered.txt'), 'utf8'));
              if (rendered) c.render = rendered;
            } catch (error) {
              if (error.code !== 'ENOENT') abort(error);
            }
          },
        },
      );
      try {
        await c.done.promise;
        return { id: c.id, pid: c.pid, level: c.actor?.level, seq: c.actor?.seq };
      } finally {
        opts.signal.removeEventListener('abort', failure);
        c.bridge.stop();
      }
    };
    return runGame({ ...values, root: gameRoot(c.id) }, task, join(output, c.id), signal).catch((error) => {
      abort(error);
      return { ok: false, error: error.message };
    });
  }
  async function check(label, condition, limit = 15000) {
    const until = Date.now() + limit;
    for (;;) {
      signal.throwIfAborted();
      if (condition()) break;
      if (Date.now() >= until) throw Error('Timed out waiting for ' + label);
      await sleep(30);
    }
    checks.push({ label, ms: Date.now() - started, clients: sample() });
    console.error('PASS', label);
  }
  async function command(c, verb) {
    const request = c.bridge.issue(verb);
    await check(c.id + ' acknowledges ' + verb, () => c.actor.command === request);
  }
  function both() {
    return matches(a, b) && matches(b, a);
  }
  async function quit(c) {
    await command(c, 'quit');
    c.done.resolve();
  }

  mkdirSync(output, { recursive: true });
  const tasks = clients.map(launch);
  const report = { ok: false, packaged, checks };
  try {
    if (!values.preflight) {
      await check(
        'two live Monolith actors',
        () =>
          a.pid &&
          b.pid &&
          a.pid !== b.pid &&
          clients.every((c) => c.actor?.level === 'l01_escape' && c.state?.ack > 0) &&
          server.stats().online === 2,
        Number(values.timeout) * 1000,
      );
      await sleep(550);
      await Promise.all(clients.map((c) => command(c, c.id)));
      await check(
        'mutual engine transforms and facing',
        () => both() && distance(a.actor, b.actor) > 1.4 && angle(a.actor.yaw, b.actor.yaw) > 2.6,
      );
      const baseline = clients.map((c) => c.actor);
      if (values.screenshot) {
        await sleep(2400);
        await Promise.all(clients.map((c) => command(c, 'screenshot')));
        await sleep(1300);
      }
      for (const [index, c] of clients.entries()) {
        await command(c, 'step');
        await check(
          c.id + ' movement rendered remotely',
          () => both() && distance(c.actor, baseline[index]) > 0.24,
        );
        await command(c, 'restore');
        await check(
          c.id + ' return rendered remotely',
          () => both() && distance(c.actor, baseline[index]) < 0.2,
        );
      }
      const yaw = a.actor.yaw;
      await command(a, 'turn');
      await check('stationary change of heading', () => both() && angle(a.actor.yaw, yaw) > 0.3);
      await quit(b);
      await check(
        'survivor removes departed model',
        () =>
          server.stats().online === 1 &&
          a.actor.peers === 0 &&
          a.render?.seq === a.actor.seq &&
          a.render.objects.length === 0,
      );
      await quit(a);
    }
    report.clients = await Promise.all(tasks);
    signal.throwIfAborted();
    report.ok = true;
  } catch (error) {
    report.error = error.message;
    report.last = sample();
    abort(error);
    for (const c of clients) c.done.resolve();
    report.clients = await Promise.all(tasks);
    console.error(report.error, JSON.stringify(report.last));
    process.exitCode = 1;
  } finally {
    clearTimeout(timeout);
    report.server = server.stats();
    await server.close();
    writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ok: report.ok, output, checks: checks.length, server: report.server }));
  }
}

if (import.meta.main) {
  const values = parseGameArgs({
    root: { type: 'string', default: '.local/pair' },
    fresh: { type: 'boolean', default: false },
    alpha: { type: 'string' },
    bravo: { type: 'string' },
    'server-package': { type: 'string' },
  });
  await pair(values);
}
