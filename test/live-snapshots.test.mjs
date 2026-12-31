import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runLiveSnapshots } from '../harness/live-snapshots.mjs';

function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'zonem-live-snapshots-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const source = join(parent, 'source');
  for (const [name, text] of [
    ['bin/AnomalyDX11.exe', 'Fixture. No executable.'],
    ['db/configs/configs.db0', 'Fixture archive'],
    ['fsgame.ltx', '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
      '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\n'],
  ]) {
    const path = join(source, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return { source, root: join(parent, 'private run') };
}

async function fixtureServer(t) {
  const dedicated = new URL('../dedicated/server.mjs?live-snapshot-test', import.meta.url).href;
  const worker = new URL('../dedicated/worker.mjs?live-snapshot-test', import.meta.url).href;
  const fixtureKey = Symbol.for('zonem.fixture.live-snapshots');
  const schedules = [];
  const requests = [];
  let observation = 0;
  let spawns = 0;

  Object.defineProperty(globalThis, fixtureKey, { configurable: true, value: {
    timer(callback, milliseconds, ...args) {
      if (milliseconds === 30000) {
        schedules.push(milliseconds);
        // The accelerated timer can otherwise expire while Windows is
        // still starting the fixture or the observer is logging in.
        const generation = schedules.length;
        const timer = setTimeout(() => {
          if (observation < generation) timer.refresh();
          else callback(...args);
        }, 800);
        return timer;
      }
      return setTimeout(callback, milliseconds, ...args);
    },
    spawn(_, args, { cwd }) {
      spawns++;
      assert.ok(args.includes('server(all/single/alife/new)'));
      const child = new EventEmitter();
      const data = join(cwd, 'appdata');
      const mailbox = join(data, 'zonem');
      const saves = join(data, 'zonem_saves');
      let sequence = 0;
      const seen = new Set();
      function finish(code, signal) {
        clearInterval(timer);
        child.exitCode = code;
        child.signalCode = signal;
        child.emit('close', code, signal);
      }
      function answer(command, receipt, stopping) {
        const path = join(mailbox, command);
        if (!existsSync(path)) return;
        const stem = /^save (zonem_l01_escape_[0-9a-f]{32})\n$/.exec(readFileSync(path, 'utf8'))?.[1];
        if (!stem || seen.has(stem)) return;
        seen.add(stem);
        requests.push({ stem, stopping, sequence });
        writeFileSync(join(saves, stem + '.scop'), 'native world at frame ' + sequence);
        writeFileSync(join(saves, stem + '.scoc'), 'native script state at frame ' + sequence);
        writeFileSync(join(mailbox, receipt), stem + ' marshal\n');
        if (stopping) finish(0, null);
      }
      const timer = setInterval(() => {
        writeFileSync(join(mailbox, 'population-out.txt'),
          ++sequence + '\nn e1_fixture 0 0 0 0 1 s stalker actors/test.ogf -\nEND\n');
        answer('snapshot.txt', 'worker-snapshot-saved.txt', false);
        answer('quit.txt', 'worker-saved.txt', true);
      }, 30);
      Object.assign(child, {
        exitCode: null, signalCode: null,
        kill() { finish(null, 'SIGTERM'); return true; },
      });
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
  } });
  const fixtureSource = "globalThis[Symbol.for('zonem.fixture.live-snapshots')]";
  const spawnStub = 'data:text/javascript,' + encodeURIComponent('export const spawn = ' + fixtureSource + '.spawn;');
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === dedicated && specifier === './worker.mjs')
        return { url: worker, shortCircuit: true };
      if (context.parentURL === worker && specifier === 'node:child_process')
        return { url: spawnStub, shortCircuit: true };
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (url === dedicated)
        return { ...loaded, source: 'const setTimeout = ' + fixtureSource + '.timer;\n' + loaded.source.toString() };
      return loaded;
    },
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis[fixtureKey];
  });
  return { run: (await import(dedicated)).run, schedules, requests, spawns: () => spawns,
    observed: generation => { observation = generation; } };
}

test('dedicated scheduler commits two live saves over a single TCP session and rotates at shutdown',
  { timeout: 12000 }, async t => {
    const input = fixture(t);
    const server = await fixtureServer(t);
    const report = await runLiveSnapshots(input, { start: server.run, timeout: 6500, observed: server.observed });
    assert.equal(report.passed, true);
    assert.equal(report.snapshotSeconds, 30);
    assert.equal(server.spawns(), 1);
    assert.deepEqual(server.schedules, [30000, 30000, 30000]);
    assert.deepEqual(server.requests.map(save => save.stopping), [false, false, true]);
    assert.deepEqual(report.live.map(save => save.stem), server.requests.slice(0, 2).map(save => save.stem));
    for (const [i, save] of report.live.entries()) {
      assert.ok(save.after.tick > save.before.tick);
      assert.ok(save.after.sequence > save.before.sequence);
      assert.ok(save.before.sequence <= server.requests[i].sequence);
      assert.ok(save.after.sequence > server.requests[i].sequence);
    }
    assert.deepEqual(report.shutdown, {
      retired: server.requests[0].stem, retained: server.requests[1].stem, stem: server.requests[2].stem,
    });
    assert.deepEqual(JSON.parse(readFileSync(join(input.root, 'report.json'), 'utf8')), report);
    const config = readFileSync(join(input.root, 'server.cfg'), 'utf8');
    assert.match(config, /^host=127\.0\.0\.1$/m);
    assert.match(config, /^snapshotSeconds=30$/m);
    assert.equal(existsSync(join(input.root, 'worker', '.zonem-host.lock')), false);
    assert.equal(existsSync(join(input.source, 'appdata')), false);
  });

test('harness refuses an existing output and a new output beneath its source', async t => {
  const input = fixture(t);
  await assert.rejects(runLiveSnapshots({ ...input, root: dirname(input.source) }), /must be new/);
  const nested = join(input.source, 'worker');
  await assert.rejects(runLiveSnapshots({ ...input, root: nested }), /outside the source/);
  assert.equal(existsSync(nested), false);
});
