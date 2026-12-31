// Run against two disposable, fully installed launcher directories and a fresh
// server package. Exercise the same controller and TLS path as the Join button.
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  copyFileSync,
  mkdirSync,
  statSync,
  cpSync,
} from 'node:fs';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { matches, readRender } from './pair.mjs';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';

const { values } = parseArgs({
  options: {
    alpha: { type: 'string' },
    bravo: { type: 'string' },
    server: { type: 'string' },
    internet: { type: 'boolean', default: false },
    geometry: { type: 'string' },
  },
});
if (!values.alpha || !values.bravo || !values.server)
  throw Error('Provide --alpha, --bravo and --server package directories.');
const started = Date.now();
const report = resolve('artifacts', 'playtest-' + started);
const root = join(report, 'private-server');
const clients = ['alpha', 'bravo'].map((id) => ({
  id,
  path: realpathSync(values[id]),
  welcomes: 0,
  gaits: new Set(),
}));
if (clients[0].path === clients[1].path) throw Error('Use separate test installations');
const load = (file) => import(pathToFileURL(file).href);
for (const c of clients) {
  const game = join(c.path, 'Game');
  c.dir = join(game, 'appdata/zonem');
  if (existsSync(c.dir)) throw Error('Use disposable installations without an appdata/zonem directory');
  c.shots = join(game, 'appdata/screenshots');
  c.controller = await load(join(c.path, 'controller.mjs'));
  c.cli = (...args) => {
    const result = spawnSync(join(c.path, 'node.exe'), [join(c.path, 'controller.mjs'), ...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
    });
    if (result.status !== 0) throw Error('Controller failed on ' + args[0] + ' ' + result.stderr);
    return result.stdout;
  };
}
mkdirSync(root, { recursive: true });
for (const path of [
  'server.mjs',
  'server.cfg.example',
  'src',
  'modules',
  'master',
  'provision.mjs',
  'certificate.mjs',
])
  cpSync(join(values.server, path), join(root, path), { recursive: true });
copyFileSync(join(root, 'server.cfg.example'), join(root, 'server.cfg'));
const { run } = await load(join(root, 'server.mjs'));
const { provision } = await load(join(root, 'provision.mjs'));
const probe = net.createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const { local } = provision(root, {
  name: 'ZoneM TLS test',
  host: '127.0.0.1',
  players: 'alpha,bravo',
  port: String(port),
  bind: '127.0.0.1',
});
if (values.geometry) {
  const cfg = join(root, 'server.cfg');
  const path = realpathSync(values.geometry);
  if (/[\r\n]/.test(path)) throw Error('Invalid geometry path');
  writeFileSync(
    cfg,
    readFileSync(cfg, 'utf8').replace(/^geometryDir=.*$/m, () => 'geometryDir=' + path),
  );
}
let master, descriptor;
if (values.internet) {
  const { startMaster } = await import('../master/master.mjs');
  const { createCertificate } = await load(join(root, 'certificate.mjs'));
  const host = '127.0.0.1';
  const { cert, key } = createCertificate(host);
  master = await startMaster({ host, publicHost: host, port: 0, cert, key });
  descriptor = { type: 'zonem-directory', v: 1, host, port: master.port, caPem: cert };
  writeFileSync(join(root, 'ZoneM-directory.json'), JSON.stringify(descriptor));
  const cfg = join(root, 'server.cfg');
  writeFileSync(cfg, readFileSync(cfg, 'utf8').replace('public=false', 'public=true'));
}
const control = new AbortController();
const { signal } = control;
const cancel = () => control.abort(Error('Test interrupted'));
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);
const deadline = setTimeout(() => control.abort(Error('Playtest timed out')), 190000);
const checks = [];
const sample = () =>
  clients.map(({ id, pid, actor, render, welcomes, gaits }) => ({
    id,
    pid,
    actor,
    render,
    welcomes,
    gaits: [...gaits],
  }));
async function check(name, predicate, ms = 16000) {
  const limit = Date.now() + ms;
  for (;;) {
    signal.throwIfAborted();
    if (predicate()) break;
    if (Date.now() > limit) throw Error('Timed out waiting for ' + name);
    await sleep(40);
  }
  console.log('PASS', name);
  checks.push({ name, ms: Date.now() - started, clients: sample() });
}
async function issue(c, cmd) {
  const seq = c.bridge.issue(cmd);
  await check(c.id + ' ' + cmd, () => c.actor.command === seq);
}
const [a, b] = clients;
const both = () => matches(a, b) && matches(b, a);
const result = { ok: false, checks, stats: [] };
let host;
async function stop() {
  if (host) {
    result.stats.push(host.server.stats());
    await host.stop();
    host = undefined;
  }
}
try {
  host = await run(root);
  for (const c of clients) {
    let file;
    if (values.internet) {
      const { browser, player } = await load(join(c.path, 'payload/launcher/browser.mjs'));
      c.catalogRoot = join(report, 'browser-' + c.id);
      c.profileDir = join(c.catalogRoot, 'Profile');
      const catalog = browser(c.catalogRoot, c.controller.query, c.profileDir);
      catalog.configure(descriptor);
      const person = player(c.catalogRoot, c.id, c.profileDir);
      c.label = c.id;
      c.id = person.id;
      let listing;
      for (let attempt = 0; attempt < 20 && !listing; attempt++) {
        listing = (await catalog.list('internet')).servers.find((s) => s.joinable);
        if (!listing) await sleep(100);
      }
      if (!listing) throw Error('Packaged server not discovered.');
      file = listing.file;
      c.catalog = catalog;
      await check(
        c.label + ' discovers server with persistent player ID',
        () => player(c.catalogRoot, undefined, c.profileDir).id === c.id,
      );
    } else {
      const invite = join(local, 'player-' + c.id + '.json');
      file =
        createHash('sha256')
          .update(JSON.stringify(['127.0.0.1', port, c.id]))
          .digest('hex')
          .slice(0, 24) + '.json';
      if (existsSync(join(c.path, 'Servers', file))) throw Error('Unexpected existing test invite');
      c.cli('import', invite);
      c.file = file;
      // query right here. A synchronous CLI list would block this in-process server.
      const info = await c.controller.query(c.controller.profile(readFileSync(invite, 'utf8')));
      if (!info.online) throw Error('Server offline');
    }
    mkdirSync(c.dir, { recursive: true });
    c.owned = true;
    c.task = c.controller
      .play(file, {
        profileDir: c.profileDir,
        catalogRoot: c.catalogRoot,
        signal,
        onStart({ bridge, child, dir }) {
          c.pid = child.pid;
          c.bridge = bridge;
          writeFileSync(join(dir, 'test.flag'), '', { flag: 'wx' });
        },
        onEvent(m) {
          if (m.type === 'welcome') {
            c.welcomes++;
            if (!c.firstWelcome) c.firstWelcome = m;
            c.welcome = m;
          }
          if (m.type === 'supply') c.item = m;
          if (m.type === 'clock') c.clock = m;
          if (m.type === 'interaction') c.outcome = m.code;
          if (m.type === 'state') c.state = m;
          if (m.type === 'actor') {
            c.actor = m;
            try {
              const frame = readRender(readFileSync(join(c.dir, 'rendered.txt'), 'utf8'));
              if (frame) {
                c.render = frame;
                for (const o of frame.objects) c.gaits.add(o.gait);
              }
            } catch (e) {
              if (e.code !== 'ENOENT' && e.code !== 'EBUSY') control.abort(e);
            }
          }
        },
      })
      .then(() => {
        c.exited = true;
        if (!c.quitting) control.abort(Error('Unexpected game exit'));
      })
      .catch((err) => control.abort(err));
  }
  await check(
    'automatic TLS join and separate Cordon spawns',
    () =>
      a.pid &&
      b.pid &&
      a.pid !== b.pid &&
      both() &&
      Math.abs(a.actor.x - b.actor.x) > 1.65 &&
      Math.abs(a.actor.yaw - b.actor.yaw) > 2.5,
    135000,
  );
  if (values.geometry)
    await check('both clients joined a geometry-enabled server', () =>
      clients.every((c) => c.welcome.manifest.geometry),
    );
  function caseMatches(c) {
    if (!c.item) return false;
    const { owner, revision } = c.item;
    const expected = owner === null ? 'ground 1' : owner === c.id ? 'mine 0' : 'held 0';
    try {
      const text = readFileSync(join(c.dir, 'case-render.txt'), 'utf8');
      if (text.startsWith('ERR')) throw Error(text);
      return text === revision + ' ' + expected;
    } catch (e) {
      if (!['ENOENT', 'EBUSY', 'EPERM'].includes(e.code)) throw e;
      return false;
    }
  }
  const inSync = () =>
    caseMatches(a) && caseMatches(b) && a.item.revision === b.item.revision && a.item.owner === b.item.owner;
  function skyMatches(c) {
    if (!c.clock) return false;
    try {
      const text = readFileSync(join(c.dir, 'sky.txt'), 'utf8');
      if (text.startsWith('ERR')) throw Error(text);
      const [m, weather] = text.split(' ');
      const diff = Math.abs(Number(m) - c.clock.minute);
      return weather === c.clock.weather && Math.min(diff, 1440 - diff) <= 2;
    } catch (e) {
      if (!['ENOENT', 'EBUSY', 'EPERM'].includes(e.code)) throw e;
      return false;
    }
  }
  await check('both game clocks and weather match the server', () => clients.every(skyMatches));
  await check('both clients render the shared case', () => inSync() && a.item.owner === null);
  await check(
    'independent persistent characters in the same world',
    () =>
      a.welcome.characterId &&
      b.welcome.characterId &&
      a.welcome.characterId !== b.welcome.characterId &&
      a.welcome.worldId === b.welcome.worldId,
  );
  await sleep(1500);
  await issue(b, 'lookdown');
  await sleep(500);
  await Promise.all(clients.map((c) => issue(c, 'screenshot')));
  await check('both screenshots', () =>
    clients.every(
      (c) =>
        (c.shot = readdirSync(c.shots).find(
          (f) => /\.jpg$/i.test(f) && statSync(join(c.shots, f)).mtimeMs >= started,
        )),
    ),
  );
  const standing = b.render.objects[0].height;
  await issue(a, 'crouch');
  await check(
    'remote crouch animation lowers the measured skeleton',
    () => b.render.objects[0]?.gait === 'crouch' && b.render.objects[0].height < standing - 0.2,
  );
  await issue(a, 'stand');
  await check('standing pose returns after crouch', () => both() && b.render.objects[0].gait === 'idle');
  for (const c of clients) {
    const origin = c.actor.x;
    const viewer = c === a ? b : a;
    viewer.gaits.clear();
    await issue(c, 'walk');
    await check(c.id + ' walking animation requested', () => viewer.gaits.has('walk') && both());
    await issue(c, 'restore');
    await check(
      c.id + ' idle restored',
      () => both() && Math.abs(c.actor.x - origin) < 0.08 && viewer.render.objects[0].gait === 'idle',
    );
    viewer.gaits.clear();
    await issue(c, 'step');
    await check(
      c.id + ' run animation and motion observed',
      () => viewer.gaits.has('run') && both() && Math.abs(c.actor.x - origin) > 0.22,
    );
    await issue(c, 'restore');
    await check(c.id + ' return observed', () => both() && Math.abs(c.actor.x - origin) < 0.2);
  }
  await Promise.all(clients.map((c) => issue(c, 'usecase')));
  await check(
    'one winner for concurrent pickup and both clients remove the case',
    () =>
      inSync() &&
      a.item.owner &&
      clients.filter((c) => c.outcome === 'TAKEN').length === 1 &&
      clients.some((c) => ['OCCUPIED', 'STALE_ITEM'].includes(c.outcome)),
  );
  const winner = a.item.owner === a.id ? a : b;
  const recipient = winner === a ? b : a;
  await issue(winner, 'givecase');
  await check('nearby player receives the case', () => inSync() && a.item.owner === recipient.id);
  await issue(recipient, 'usecase');
  await check('both clients see the dropped case', () => inSync() && a.item.owner === null);
  await issue(winner, 'usecase');
  await check('pickup after drop', () => inSync() && a.item.owner === winner.id);
  const yaw = a.actor.yaw;
  await issue(a, 'turn');
  await check('heading replicated', () => both() && Math.abs(a.actor.yaw - yaw) > 0.3);
  await issue(a, 'step');
  await check(
    'movement accepted before checkpoint',
    () => both() && Math.abs(a.actor.x - a.firstWelcome.spawn.x) > 0.22,
  );
  await sleep(350);
  const savedX = a.actor.x;
  await stop();
  await check('offline peers removed', () =>
    clients.every((c) => !c.actor.peers && c.render?.objects.length === 0),
  );
  await sleep(1100);
  host = await run(root);
  await check('both reconnected after server restart', () => clients.every((c) => c.welcomes >= 2) && both());
  await check(
    'restart restores world, characters and accepted positions',
    () =>
      clients.every(
        (c) =>
          c.welcome.restored &&
          c.welcome.characterId === c.firstWelcome.characterId &&
          c.welcome.worldId === c.firstWelcome.worldId,
      ) && Math.abs(a.welcome.spawn.x - savedX) < 0.15,
  );
  await check('case ownership survived the restart', () => inSync() && a.item.owner === winner.id);
  for (const c of [b, a]) {
    c.quitting = true;
    await issue(c, 'quit');
    await check(c.id + ' clean exit', () => c.exited);
    if (c === b)
      await check(
        'survivor clears departed model',
        () => a.actor.peers === 0 && a.render.objects.length === 0,
      );
  }
  if (values.internet) {
    await stop();
    const { listServers } = await import('../master/directory.mjs');
    const remaining = await listServers(descriptor);
    await check('graceful game shutdown unlists the server', () => remaining.length === 0);
  }
  result.ok = true;
} catch (e) {
  result.error = e.message;
  result.last = sample();
  console.error(e.message);
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  control.abort();
  await Promise.allSettled(clients.map((c) => c.task));
  await stop();
  await master?.close();
  for (const c of clients) {
    if (c.file) c.cli('remove', c.file);
    if (c.shot) copyFileSync(join(c.shots, c.shot), join(report, (c.label ?? c.id) + '.jpg'));
    if (c.owned) {
      for (const name of [
        'actor.txt',
        'world.txt',
        'world.txt.tmp',
        'link.txt',
        'test.flag',
        'rendered.txt',
        'action.txt',
        'case-render.txt',
        'sky.txt',
        'supply.txt',
        'supply.txt.tmp',
      ]) {
        const file = join(c.dir, name);
        if (existsSync(file)) unlinkSync(file);
      }
      const { rmdirSync } = await import('node:fs');
      if (!readdirSync(c.dir).length) rmdirSync(c.dir);
    }
  }
  writeFileSync(join(report, 'report.json'), JSON.stringify(result, null, 2));
  console.log('Playtest report', report);
}
