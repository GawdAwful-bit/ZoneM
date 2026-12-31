import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { provisionWorker, recoverWorkerSave } from '../dedicated/worker.mjs';

const supervisor = fileURLToPath(new URL('../dedicated/supervisor.mjs', import.meta.url));
const serverModule = new URL('../dedicated/server.mjs', import.meta.url).href;
const workerModule = new URL('../dedicated/worker.mjs', import.meta.url).href;
const level = 'l01_escape';
const manifestName = `zonem-${level}.json`;
const workerLock = '.zonem-host.lock';
const crashCode = 73;

function write(root, name, data) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

function records(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line));
}

function seedSaves(worker) {
  const root = join(worker, 'appdata', 'zonem_saves');
  const record = (data) => ({ size: Buffer.byteLength(data), sha256: createHash('sha256').update(data).digest('hex') });
  function generation(character) {
    const stem = `zonem_${level}_${character.repeat(32)}`;
    const native = `native ${character}`;
    const script = `script ${character}`;
    write(root, stem + '.scop', native);
    write(root, stem + '.scoc', script);
    return { version: 1, level, stem, ...record(native), companion: record(script) };
  }
  const previous = generation('1');
  const current = { ...generation('2'), previous };
  write(root, manifestName, JSON.stringify(current) + '\n');
  return { root, current };
}

function installFixture(directory) {
  const fake = join(directory, 'native-fixture.mjs');
  write(directory, 'native-fixture.mjs', `
    import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const [root, args] = process.argv.slice(2);
    const game = process.cwd();
    const dir = join(game, 'appdata', 'zonem');
    let seq = 0;
    appendFileSync(join(root, 'native-runs.jsonl'), JSON.stringify({ game, pid: process.pid, args: JSON.parse(args) }) + '\\n');
    setInterval(() => {
      if (existsSync(join(game, 'fixture-stop'))) {
        writeFileSync(join(game, 'fixture-exited'), 'owned fixture exited');
        process.exit(0);
      }
      const quit = join(dir, 'quit.txt');
      if (existsSync(quit)) {
        const stem = /^save (zonem_l01_escape_[0-9a-f]{32})\\n$/.exec(readFileSync(quit, 'utf8'))?.[1];
        if (stem) {
          writeFileSync(join(game, 'appdata', 'zonem_saves', stem + '.scop'), 'fixture clean shutdown save');
          writeFileSync(join(game, 'appdata', 'zonem_saves', stem + '.scoc'), 'fixture clean shutdown script state');
          writeFileSync(join(dir, 'worker-saved.txt'), stem + ' marshal\\n');
        }
        writeFileSync(join(game, 'fixture-exited'), 'owned fixture exited');
        process.exit(0);
      }
      try {
        writeFileSync(join(dir, 'population-out.txt'), ++seq + '\\nEND\\n');
        writeFileSync(join(game, 'fixture-heartbeat'), String(seq));
      } catch (error) {
        if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      }
    }, 30);
    setTimeout(() => process.exit(0), 20000).unref();
  `);
  write(directory, 'server.mjs', `
    import { appendFileSync, existsSync, readFileSync, unlinkSync } from 'node:fs';
    import { registerHooks } from 'node:module';
    import { join } from 'node:path';
    import { randomUUID } from 'node:crypto';

    export async function run(directory) {
      const fake = ${JSON.stringify(fake)};
      const mock = \x60
        import { spawn as realSpawn } from 'node:child_process';
        import { join, relative } from 'node:path';
        export function spawn(executable, args, options) {
          const relativeGame = relative(\x24{JSON.stringify(directory)}, options.cwd);
          if (!['locked-worker', 'fresh-worker'].includes(relativeGame) ||
              executable !== join(options.cwd, 'bin', 'AnomalyDX11.exe'))
            throw Error('Fixture refused to start a non-fixture executable');
          return realSpawn(process.execPath, [\x24{JSON.stringify(fake)}, \x24{JSON.stringify(directory)}, JSON.stringify(args)],
            { ...options, detached: true, stdio: 'ignore' });
        }
      \x60;
      const hooks = registerHooks({
        resolve(specifier, context, next) {
          if (specifier === 'node:child_process' && context.parentURL === ${JSON.stringify(workerModule)})
            return { url: 'data:text/javascript,' + encodeURIComponent(mock), shortCircuit: true };
          return next(specifier, context);
        }
      });
      let app;
      try {
        const { run } = await import(${JSON.stringify(serverModule)});
        app = await run(directory);
      } finally { hooks.deregister(); }
      const token = randomUUID();
      appendFileSync(join(directory, 'server-runs.jsonl'), JSON.stringify({ token, pid: process.pid }) + '\\n');
      const timer = setInterval(() => {
        const crash = join(directory, 'crash.request');
        if (existsSync(crash) && readFileSync(crash, 'utf8') === token) {
          unlinkSync(crash);
          process.exit(${crashCode});
        }
        if (existsSync(join(directory, 'server-stop'))) {
          clearInterval(timer);
          process.emit('SIGTERM');
        }
      }, 20);
      timer.unref();
      return app;
    }
  `);
}

async function loopbackPort() {
  const listener = createServer();
  await new Promise((done, fail) => {
    listener.once('error', fail);
    listener.listen(0, '127.0.0.1', done);
  });
  const { port } = listener.address();
  await new Promise((done) => listener.close(done));
  return port;
}

function launch(root) {
  const child = spawn(process.execPath, [
    supervisor, '--directory', root, '--max-restarts', '1', '--backoff-ms', '60', '--stop-timeout-ms', '2000',
  ], { cwd: root, env: { ...process.env, ZONEM_SHOW_WORKER: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const state = { child, output: '' };
  const collect = (chunk) => { state.output = (state.output + chunk).slice(-16000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  child.on('error', (error) => { state.error = error; });
  state.exit = new Promise((done) => child.once('close', (code, signal) => {
    state.closed = { code, signal };
    done(state.closed);
  }));
  return state;
}

export async function runWorkerRecovery({ signal } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-worker-recovery-'));
  const source = join(root, 'source-game');
  const orphan = join(root, 'locked-worker');
  const fresh = join(root, 'fresh-worker');
  const generations = join(root, 'server-runs.jsonl');
  const nativeRuns = join(root, 'native-runs.jsonl');
  const launches = [];
  const deadline = performance.now() + 16000;
  async function waitFor(label, predicate, allowClosed = false) {
    for (;;) {
      signal?.throwIfAborted();
      const active = launches.at(-1);
      if (active?.error) throw active.error;
      const result = predicate();
      if (result) return result;
      if (!allowClosed && active?.closed) throw Error(`Supervisor exited while waiting for ${label}.`);
      if (performance.now() >= deadline) throw Error(`Timed out waiting for ${label}.`);
      await delay(30);
    }
  }
  try {
    write(source, 'bin/AnomalyDX11.exe', 'This is fixture text, not an executable');
    write(source, 'db/base.db0', 'fixture archive');
    write(source, 'fsgame.ltx', '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
      '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\n');
    provisionWorker(source, orphan);
    provisionWorker(source, fresh);
    installFixture(root);
    const { root: saves, current } = seedSaves(orphan);
    const state = readFileSync(join(saves, manifestName), 'utf8');
    const port = await loopbackPort();
    function configure(worker) {
      write(root, 'server.cfg', `port=${port}\nsimulationGame=${worker}\npersistSimulation=true\n`);
    }
    configure(orphan);
    const first = launch(root);
    launches.push(first);
    const owner = await waitFor('the real dedicated server and its mock native worker', () => records(generations)[0]);
    const started = records(nativeRuns)[0];
    assert.equal(started.game, orphan);
    assert.ok(started.args.includes(`server(${current.stem}/single/alife/load)`));
    assert.notEqual(owner.pid, started.pid);

    const pending = `zonem_${level}_${'3'.repeat(32)}`;
    const journal = `.zonem-${level}-cleanup.json`;
    write(saves, pending + '.scop', 'uncommitted partial save');
    const journalData = JSON.stringify({ version: 1, level, pending, base: current.stem, retired: current.previous.stem });
    write(saves, journal, journalData);
    write(root, 'crash.request', owner.token);
    const stopped = await waitFor('one supervisor restart blocked by the old worker lock', () => first.closed, true);
    assert.equal(stopped.code, 1, first.output);
    assert.match(first.output, /Server exited \(73\). Restart 1 of 1/);
    assert.match(first.output, /Worker is locked/);
    assert.equal(records(generations).length, 1);
    assert.equal(records(nativeRuns).length, 1);
    assert.ok(existsSync(join(orphan, workerLock)));
    const heartbeat = join(orphan, 'fixture-heartbeat');
    const seq = Number(readFileSync(heartbeat, 'utf8'));
    await waitFor('the original native fixture still running after its owner died',
      () => Number(readFileSync(heartbeat, 'utf8')) > seq, true);
    assert.equal(readFileSync(join(saves, manifestName), 'utf8'), state);
    assert.equal(readFileSync(join(saves, journal), 'utf8'), journalData);

    const recovered = await recoverWorkerSave(orphan, fresh, { level });
    assert.equal(recovered.stem, current.stem);
    assert.equal(recovered.previous, current.previous.stem);
    const copied = join(fresh, 'appdata', 'zonem_saves');
    assert.deepEqual(readdirSync(copied).sort(), [
      manifestName, ...[current, current.previous].flatMap(({ stem }) => [stem + '.scop', stem + '.scoc']),
    ].sort());
    assert.equal(readFileSync(join(saves, pending + '.scop'), 'utf8'), 'uncommitted partial save');
    assert.ok(existsSync(join(orphan, workerLock)));

    // This mailbox exists only in the mock native process created by this fixture.
    write(orphan, 'fixture-stop', '');
    await waitFor('the owned orphan fixture to exit', () => existsSync(join(orphan, 'fixture-exited')), true);
    assert.ok(existsSync(join(orphan, workerLock)));
    configure(fresh);
    const second = launch(root);
    launches.push(second);
    await waitFor('the dedicated server to start on the recovered worker', () => records(generations)[1]);
    const restarted = records(nativeRuns)[1];
    assert.equal(restarted.game, fresh);
    assert.ok(restarted.args.includes(`server(${current.stem}/single/alife/load)`));
    write(root, 'server-stop', '');
    const clean = await waitFor('the recovered server to shut down', () => second.closed, true);
    assert.deepEqual(clean, { code: 0, signal: null });
    assert.ok(!existsSync(join(fresh, workerLock)));
    assert.equal(readFileSync(join(saves, manifestName), 'utf8'), state);
    assert.equal(readFileSync(join(saves, journal), 'utf8'), journalData);
    return { ok: true, restartBlocked: true, orphanSurvived: true, committedGenerationsRecovered: 2, resumed: true };
  } catch (error) {
    throw Error(`${error.message}\n${launches.map(({ output }) => output).join('\n')}`, { cause: error });
  } finally {
    for (const worker of [orphan, fresh]) {
      if (existsSync(worker)) write(worker, 'fixture-stop', '');
    }
    for (const instance of launches) {
      const timer = new AbortController();
      try {
        if (!(await Promise.race([instance.exit.then(() => true), delay(2000, false, { signal: timer.signal })]))) {
          instance.child.kill('SIGKILL');
          await instance.exit;
        }
      } finally { timer.abort(); }
    }
    const startedWorkers = records(nativeRuns);
    const cleanupDeadline = performance.now() + 1000;
    while (performance.now() < cleanupDeadline && startedWorkers.some(({ game }) =>
      [orphan, fresh].includes(game) && !existsSync(join(game, 'fixture-exited')))) await delay(30);
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

if (import.meta.main) {
  if (process.argv.length !== 2) {
    console.log('Usage: node harness/worker-recovery.mjs');
    process.exitCode = process.argv[2] === '--help' ? 0 : 1;
  } else {
    try {
      console.log(JSON.stringify(await runWorkerRecovery()));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
