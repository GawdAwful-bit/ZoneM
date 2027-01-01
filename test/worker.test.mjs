import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';

const stockFiles = {
  'bin/AnomalyDX11.exe': 'Fixture text, not an executable',
  'db/configs/configs.db0': 'Stock archive fixture',
  'fsgame.ltx': '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
    '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\n',
  'gamedata/configs/axr_options.ltx': 'Stock settings',
  'gamedata/scripts/stock.script': 'Stock script',
};
const privateFiles = {
  'AppData/zonem/commands.txt': 'Launcher mailbox',
  'AppData/savedgames/example.scop': 'Launcher save',
  'gamedata/scripts/ZoneM.script': 'Launcher script',
  'gamedata/scripts/zonem_render.script': 'Launcher render script',
  'gamedata/scripts/zonem_host.script': 'Old host script',
  'zonem-fs.ltx': 'Old ZoneM layout',
  '.zonem-host.lock': 'Source lock',
};

function write(root, name, content) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function fixture(t) {
  const sandbox = mkdtempSync(join(tmpdir(), 'zonem-worker-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const source = join(sandbox, 'Launcher Game');
  const destination = join(sandbox, 'workers', 'Private Game');
  for (const [name, content] of Object.entries({ ...stockFiles, ...privateFiles }))
    write(source, name, content);
  return { sandbox, source, destination };
}

let mockId = 0;
async function mockWorker(t, clock = { now: 0 }, io = {}) {
  const key = `zonem-test-worker-${++mockId}`;
  globalThis[Symbol.for(key)] = {
    now: () => clock.now,
    open: (...args) => (io.open ?? open)(...args),
    delay: (...args) => (io.delay ?? delay)(...args),
    spawn(_, args, {env}) {
      const child = new EventEmitter();
      Object.assign(child, {
        args, env, exitCode: null, signalCode: null,
        close(code) {
          this.exitCode = code;
          this.emit('close', code, null);
        },
        kill() {
          this.signalCode = 'SIGTERM';
          this.emit('close', null, this.signalCode);
        },
      });
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
  };
  t.after(() => delete globalThis[Symbol.for(key)]);
  const workerModule = new URL(`../dedicated/worker.mjs?mock=${key}`, import.meta.url).href;
  const mock = `const fixture = globalThis[Symbol.for(${JSON.stringify(key)})];
    export const spawn=fixture.spawn, open=fixture.open, performance={now:fixture.now};
    export const setTimeout=fixture.delay;`;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === workerModule &&
          ['node:child_process', 'node:perf_hooks', 'node:fs/promises', 'node:timers/promises'].includes(specifier))
        return { url: 'data:text/javascript,' + encodeURIComponent(mock), shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  try {
    return (await import(workerModule)).startWorker;
  } finally {
    hooks.deregister();
  }
}

test('provisioning copies stock files, skips launcher state, and isolates mutable settings', (t) => {
  const { source, destination } = fixture(t);
  write(source, '.zonem-host', 'Old source marker');
  assert.equal(provisionWorker(source, destination), realpathSync(destination));
  for (const [name, content] of Object.entries(stockFiles))
    assert.equal(readFileSync(join(destination, name), 'utf8'), content);
  for (const name of Object.keys(privateFiles))
    assert.equal(existsSync(join(destination, name)), false, name);
  assert.equal(existsSync(join(destination, 'AppData')), false);
  assert.equal(readFileSync(join(destination, '.zonem-host'), 'utf8'), 'ZoneM host worker\n');

  write(destination, 'gamedata/configs/axr_options.ltx', 'Worker settings');
  for (const [name, content] of Object.entries({
    ...stockFiles,
    ...privateFiles,
    '.zonem-host': 'Old source marker',
  }))
    assert.equal(readFileSync(join(source, name), 'utf8'), content);
  assert.throws(() => provisionWorker(source, destination), { code: 'EEXIST' });
  assert.equal(
    readFileSync(join(destination, 'gamedata/configs/axr_options.ltx'), 'utf8'),
    'Worker settings',
  );
});

test('provisioning refuses a launcher settings backup without creating a worker', (t) => {
  const { source, destination } = fixture(t);
  const backup = 'gamedata/configs/axr_options.ltx.zonem-backup';
  write(source, backup, 'Original launcher settings');
  assert.throws(() => provisionWorker(source, destination), /restore its settings/);
  assert.equal(existsSync(destination), false);
  assert.equal(readFileSync(join(source, backup), 'utf8'), 'Original launcher settings');
  assert.equal(readFileSync(join(source, 'gamedata/configs/axr_options.ltx'), 'utf8'), 'Stock settings');
});

test('provisioning rejects a destination inside the source, including through an alias', (t) => {
  const { sandbox, source } = fixture(t);
  const alias = join(sandbox, 'Game alias');
  symlinkSync(source, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const destination of [source, join(source, 'nested', 'worker'), join(alias, 'nested', 'worker')])
    assert.throws(() => provisionWorker(source, destination), /outside the launcher Game directory/);
  assert.equal(existsSync(join(source, 'nested')), false);
});

test('startup rejects an unmarked game and preserves a worker lock and its mailboxes', async (t) => {
  const { source, destination } = fixture(t);
  await assert.rejects(startWorker(source), /\.zonem-host/);
  provisionWorker(source, destination);
  write(destination, '.zonem-host.lock', 'Other worker');
  write(destination, 'appdata/zonem/commands.txt', 'Other worker command');
  await assert.rejects(startWorker(destination), { code: 'EEXIST' });
  assert.equal(readFileSync(join(destination, '.zonem-host.lock'), 'utf8'), 'Other worker');
  assert.equal(readFileSync(join(destination, 'appdata/zonem/commands.txt'), 'utf8'), 'Other worker command');
});

test('startup releases its own lock when the mailbox directory cannot be created', async (t) => {
  const { source, destination } = fixture(t);
  provisionWorker(source, destination);
  write(destination, 'appdata/zonem', 'File in place of mailbox directory');
  await assert.rejects(startWorker(destination), /Expected a real directory/);
  assert.equal(existsSync(join(destination, '.zonem-host.lock')), false);
  assert.equal(
    readFileSync(join(destination, 'appdata/zonem'), 'utf8'),
    'File in place of mailbox directory',
  );
});

test('only new simulation profiles select reduced texture detail',async t=>{
  const {source,destination}=fixture(t);
  const start=await mockWorker(t);
  provisionWorker(source,destination);
  const profile=join(destination,'appdata/zonem-user.ltx');
  const custom='texture_lod 1\n';
  for (const expected of [4,1]) {
    const worker=await start(destination);
    const settings=readFileSync(profile,'utf8');
    assert.match(settings,new RegExp('^texture_lod '+expected+'$','m'));
    if (expected===1) assert.equal(settings,custom);
    const stopping=worker.stop();
    worker.child.close(0);
    await stopping;
    if (expected===4) writeFileSync(profile,custom);
  }
});

test('peer vision is confined to the requested worker and never mutates the process environment',async t=>{
  const {source,destination}=fixture(t);
  const start=await mockWorker(t);
  await assert.rejects(start(destination,{peerVision:'yes'}),/peerVision must be a boolean/);
  provisionWorker(source,destination);
  const keys=['ZONEM_WORKER_ACTIVE_OBJECTS','ZONEM_WORKER_PEER_SCHEDULE','ZONEM_WORKER_PEER_LIGHT'];
  const original=keys.map(key=>process.env[key]);
  for(const enabled of [true,false]){
    const worker=await start(destination,{peerVision:enabled});
    assert.deepEqual(keys.map(key=>worker.child.env[key]),enabled?['0','1','1']:original);
    assert.deepEqual(keys.map(key=>process.env[key]),original);
    const stopping=worker.stop();
    worker.child.close(0);
    await stopping;
  }
});

test('startup rejects unsupported levels before touching the destination', async (t) => {
  const { destination } = fixture(t);
  await assert.rejects(startWorker(destination, { level: 'unknown' }), /Unsupported worker level/);
  assert.equal(existsSync(destination), false);
});

test('persistent workers commit complete stock saves, resume them, and preserve them through failures', async (t) => {
  const { source, destination } = fixture(t);
  provisionWorker(source, destination);
  const level = 'l02_garbage';
  const dir = join(destination, 'appdata', 'zonem');
  const saves = join(destination, 'appdata', 'zonem_saves');
  const manifest = join(saves, `zonem-${level}.json`);
  const journal = join(saves, `.zonem-${level}-cleanup.json`);
  const settings = join(destination, 'gamedata', 'configs', 'axr_options.ltx');

  const start = await mockWorker(t);
  function nativeRecord(stem) {
    return {
      version: 1, level, stem, size: 17,
      sha256: createHash('sha256').update('Native game state').digest('hex'),
      companion: { size: 18, sha256: createHash('sha256').update('Stock script state').digest('hex') },
    };
  }
  function writeNativeFiles(stem) {
    write(saves, stem + '.scop', 'Native game state');
    write(saves, stem + '.scoc', 'Stock script state');
    write(saves, stem + '.dds', 'Stock screenshot');
  }
  function hasGeneration(stem, present) {
    for (const ext of ['.scop', '.scoc', '.dds'])
      assert.equal(existsSync(join(saves, stem + ext)), present, stem + ext);
  }
  function writeJournal(pending, base, retired) {
    writeFileSync(journal, JSON.stringify({ version: 1, level, pending, base, retired }));
  }
  async function save(worker) {
    const stopped = worker.stop();
    const stem = readFileSync(join(dir, 'quit.txt'), 'utf8')
      .match(/^save (zonem_l02_garbage_[0-9a-f]{32})\n$/)[1];
    writeNativeFiles(stem);
    write(dir, 'worker-saved.txt', stem + ' marshal\n');
    worker.child.close(0);
    await stopped;
    assert.equal(existsSync(journal), false);
    return stem;
  }

  const first = await start(destination, { level, persist: true, squadTracking:true, squadEnrollment:true });
  assert.match(first.squadEnrollment, /^[a-f0-9]{24}$/);
  assert.equal(readFileSync(join(dir, 'squad-enroll.txt'),'utf8'), first.squadEpoch + ' ' + first.squadEnrollment + '\n');
  const epoch = () => readFileSync(join(dir, 'worker-epoch.txt'), 'utf8');
  const firstEpoch = epoch();
  assert.match(firstEpoch, /^\d{29}\n$/);
  assert.equal(first.dir, dir);
  assert.ok(first.child.args.includes('server(all/single/alife/new)'));
  assert.match(readFileSync(settings, 'utf8'), /new_game_map = train_hangar/);
  const stem = await save(first);
  const saved = readFileSync(manifest, 'utf8');
  assert.deepEqual(JSON.parse(saved), nativeRecord(stem));
  assert.equal(readFileSync(settings, 'utf8'), 'Stock settings');

  const resumed = await start(destination, { level, persist: true });
  assert.notEqual(epoch(), firstEpoch);
  assert.equal(existsSync(join(dir, 'squad-enroll.txt')),false);
  assert.ok(resumed.child.args.includes(`server(${stem}/single/alife/load)`));
  assert.doesNotMatch(readFileSync(settings, 'utf8'), /character_creation|new_game_map|new_game_loadout/);
  assert.equal(existsSync(join(dir, 'worker-saved.txt')), false);
  const failedStop = resumed.stop();
  resumed.child.close(0);
  await assert.rejects(failedStop, /did not validate/);
  assert.equal(readFileSync(manifest, 'utf8'), saved);

  const interrupted = await start(destination, { level, persist: true });
  const interruptedStop = interrupted.stop();
  const interruptedStem = readFileSync(join(dir, 'quit.txt'), 'utf8').match(/^save (\w+)\n$/)[1];
  writeNativeFiles(interruptedStem);
  write(dir, 'worker-saved.txt', interruptedStem + ' marshal\n');
  interrupted.child.close(23);
  await assert.rejects(interruptedStop, /did not exit cleanly/);
  assert.equal(readFileSync(manifest, 'utf8'), saved);
  hasGeneration(interruptedStem, false);
  assert.equal(existsSync(journal), false);

  write(saves, stem + '.scoc', 'Corrupted');
  await assert.rejects(start(destination, { level, persist: true }), /Script save checksum mismatch/);
  assert.equal(existsSync(join(destination, '.zonem-host.lock')), false);
  const temporary = await start(destination, { level });
  assert.ok(temporary.child.args.includes('server(all/single/alife/new)'));
  await assert.rejects(temporary.snapshot(), /require persistence/);
  const temporaryStop = temporary.stop();
  assert.equal(readFileSync(join(dir, 'quit.txt'), 'utf8'), 'quit\n');
  temporary.child.close(0);
  await temporaryStop;
  assert.equal(readFileSync(manifest, 'utf8'), saved);
  writeNativeFiles(stem);

  const unrelated = `zonem_${level}_0123456789abcdef0123456789abcdef`;
  const otherLevel = 'zonem_l01_escape_0123456789abcdef0123456789abcdef';
  writeNativeFiles(unrelated);
  writeNativeFiles(otherLevel);
  write(saves, 'player - autosave.scop', 'Stock autosave');

  const secondStem = await save(await start(destination, { level, persist: true }));
  assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')), {
    ...nativeRecord(secondStem), previous: nativeRecord(stem),
  });
  hasGeneration(stem, true);
  const thirdStem = await save(await start(destination, { level, persist: true }));
  hasGeneration(stem, false);
  hasGeneration(secondStem, true);
  hasGeneration(thirdStem, true);

  // The process died before publishing the pending generation.
  const abandoned = `zonem_${level}_${'a'.repeat(32)}`;
  writeNativeFiles(abandoned);
  writeJournal(abandoned, thirdStem, secondStem);
  const recovered = await start(destination, { level, persist: true });
  assert.ok(recovered.child.args.includes(`server(${thirdStem}/single/alife/load)`));
  hasGeneration(abandoned, false);
  hasGeneration(secondStem, true);
  assert.equal(existsSync(journal), false);
  recovered.child.close(23);
  await assert.rejects(recovered.stop(), /exited before a save could be requested/);

  // The manifest was published, but the process died before retiring its old backup.
  const fourthStem = `zonem_${level}_${'b'.repeat(32)}`;
  writeNativeFiles(fourthStem);
  writeJournal(fourthStem, thirdStem, secondStem);
  writeFileSync(manifest, JSON.stringify({ ...nativeRecord(fourthStem), previous: nativeRecord(thirdStem) }));
  const afterCommit = await start(destination, { level, persist: true });
  assert.ok(afterCommit.child.args.includes(`server(${fourthStem}/single/alife/load)`));
  hasGeneration(secondStem, false);
  hasGeneration(thirdStem, true);
  hasGeneration(fourthStem, true);
  hasGeneration(unrelated, true);
  hasGeneration(otherLevel, true);
  assert.equal(readFileSync(join(saves, 'player - autosave.scop'), 'utf8'), 'Stock autosave');
  assert.equal(existsSync(journal), false);
  afterCommit.child.close(23);
  await assert.rejects(afterCommit.stop(), /exited before a save could be requested/);

  writeJournal(otherLevel, fourthStem, thirdStem);
  await assert.rejects(start(destination, { level, persist: true }), /Invalid worker save cleanup journal/);
  hasGeneration(otherLevel, true);
  hasGeneration(thirdStem, true);
  hasGeneration(fourthStem, true);
  assert.equal(existsSync(join(destination, '.zonem-host.lock')), false);
});

async function liveFixture(t) {
  const { source, destination } = fixture(t);
  provisionWorker(source, destination);
  const clock = { now: 0 };
  const io = {};
  const startMock = await mockWorker(t, clock, io);
  const level = 'l02_garbage';
  const start = () => startMock(destination, { level, persist: true });
  const dir = join(destination, 'appdata', 'zonem');
  const saves = join(destination, 'appdata', 'zonem_saves');
  const manifest = join(saves, `zonem-${level}.json`);
  const journal = join(saves, `.zonem-${level}-cleanup.json`);
  const request = join(dir, 'snapshot.txt');
  const quit = join(dir, 'quit.txt');
  const readStem = (file = request) => readFileSync(file, 'utf8').match(/^save (zonem_l02_garbage_[0-9a-f]{32})\n$/)[1];
  const record = () => JSON.parse(readFileSync(manifest, 'utf8'));
  const receipt = (stem, mode = 'marshal') => write(dir, 'worker-snapshot-saved.txt', `${stem} ${mode}\n`);
  const pair = (stem, name = stem) => {
    write(saves, stem + '.scop', `Native state of ${name}`);
    write(saves, stem + '.scoc', `Script state of ${name}`);
    write(saves, stem + '.dds', 'Native thumbnail');
  };
  const files = (stem, present) => {
    for (const ext of ['.scop', '.scoc', '.dds']) assert.equal(existsSync(join(saves, stem + ext)), present, stem + ext);
  };
  async function capture(worker) {
    const snapshot = worker.snapshot();
    const stem = readStem();
    pair(stem);
    receipt(stem);
    assert.deepEqual(await snapshot, { stem });
    return stem;
  }
  async function finish(worker, stopping = worker.stop()) {
    for (let attempt = 0; !existsSync(quit) && attempt < 20; attempt++) await delay(10);
    const stem = readStem(quit);
    pair(stem);
    write(dir, 'worker-saved.txt', stem + ' marshal\n');
    worker.child.close(0);
    await stopping;
    return stem;
  }
  return { start, clock, io, destination, dir, saves, manifest, journal, request, quit, readStem, record, receipt,
    pair, files, capture, finish };
}

test('persistent shutdown grants one exit grace only for the requested save receipt', async (t) => {
  const cases = [
    { name: 'clean exit with a marshal receipt', grace: true, reply: stem => `${stem} marshal\n` },
    { name: 'clean exit with a native receipt', grace: true, reply: stem => `${stem} native\n`, native: true },
    { name: 'no exit before grace expires', grace: true, reply: stem => `${stem} marshal\n`, force: true },
    { name: 'missing required sidecar at clean exit', grace: true, reply: stem => `${stem} marshal\n`, incomplete: true },
    { name: 'previous generation receipt', reply: (_, old) => `${old} marshal\n` },
    { name: 'partial receipt', reply: stem => `${stem} marshal` },
    { name: 'receipt absent at deadline' },
  ];
  for (const scenario of cases) await t.test(scenario.name, async (t) => {
    const f = await liveFixture(t);
    const first = await f.finish(await f.start());
    const baseline = readFileSync(f.manifest, 'utf8');
    const worker = await f.start();
    const timers = [];
    f.io.delay = (ms, value, { signal }) => new Promise((resolve, reject) => {
      timers.push({ ms, expire: () => resolve(value) });
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const stop = worker.stop();
    const terminated = !scenario.grace || scenario.force;
    const finished = terminated ? assert.rejects(stop, /did not exit cleanly/) :
      scenario.incomplete ? assert.rejects(stop, /Expected a nonempty native save/) : stop;
    const stem = f.readStem(f.quit);
    f.pair(stem);
    if (scenario.native || scenario.incomplete) unlinkSync(join(f.saves, stem + '.scoc'));
    if (scenario.reply) write(f.dir, 'worker-saved.txt', scenario.reply(stem, first));

    assert.deepEqual(timers.map(timer => timer.ms), [30000]);
    timers[0].expire();
    await new Promise(setImmediate);
    if (scenario.grace) {
      assert.deepEqual(timers.map(timer => timer.ms), [30000, 15000]);
      assert.equal(worker.child.signalCode, null);
      assert.equal(readFileSync(f.manifest, 'utf8'), baseline);
      if (scenario.force) timers[1].expire();
      else worker.child.close(0);
    }
    await finished;
    assert.deepEqual(timers.map(timer => timer.ms), scenario.grace ? [30000, 15000, 5000] : [30000, 5000]);
    assert.equal(worker.child.signalCode, terminated ? 'SIGTERM' : null);
    if (terminated || scenario.incomplete) {
      assert.equal(readFileSync(f.manifest, 'utf8'), baseline);
      f.files(stem, false);
    } else {
      assert.equal(f.record().stem, stem);
      assert.equal(f.record().previous.stem, first);
      assert.equal(f.record().companion === null, Boolean(scenario.native));
    }
  });
});

test('live snapshots coalesce, rotate in place, and finish before a concurrent final save', async (t) => {
  const f = await liveFixture(t);
  const worker = await f.start();
  const first = await f.capture(worker);
  const second = await f.capture(worker);
  assert.equal(f.record().previous.stem, first);

  const pending = worker.snapshot();
  assert.strictEqual(worker.snapshot(), pending);
  const third = f.readStem();
  assert.notEqual(third, second);
  assert.equal(f.record().stem, second);
  // Files and a stale or incomplete receipt do not commit a generation.
  f.pair(third);
  write(f.dir, 'worker-snapshot-saved.txt', third + ' marshal');
  await delay(120);
  assert.equal(f.record().stem, second);
  assert.equal(worker.child.exitCode, null);

  const stop = worker.stop();
  await assert.rejects(worker.snapshot(), /stopping/);
  assert.equal(existsSync(f.quit), false);
  f.receipt(third);
  assert.deepEqual(await pending, { stem: third });
  assert.equal(f.record().stem, third);
  assert.equal(f.record().previous.stem, second);
  f.files(first, false);
  f.files(second, true);
  f.files(third, true);
  assert.equal(worker.child.exitCode, null);
  assert.equal(existsSync(f.request), false);

  const final = await f.finish(worker, stop);
  assert.equal(f.record().stem, final);
  assert.equal(f.record().previous.stem, third);
  f.files(second, false);
  f.files(third, true);
  f.files(final, true);
  const resumed = await f.start();
  assert.ok(resumed.child.args.includes(`server(${final}/single/alife/load)`));
  assert.equal(existsSync(join(f.dir, 'worker-snapshot-saved.txt')), false);
  await f.finish(resumed);
});

test('live snapshots require the script file and an unoccupied request mailbox', async (t) => {
  const f = await liveFixture(t);
  const worker = await f.start();
  const good = await f.capture(worker);
  const committed = readFileSync(f.manifest, 'utf8');
  writeFileSync(f.request, 'Existing request');
  await assert.rejects(worker.snapshot(), { code: 'EEXIST' });
  assert.equal(readFileSync(f.request, 'utf8'), 'Existing request');
  unlinkSync(f.request);

  const unavailable = worker.snapshot();
  f.receipt(f.readStem(), 'unavailable');
  await assert.rejects(unavailable, /could not start a live save/);
  const missing = worker.snapshot();
  const broken = f.readStem();
  write(f.saves, broken + '.scop', 'Native without script state');
  f.receipt(broken);
  await assert.rejects(missing, /nonempty native save/);
  f.files(broken, false);
  f.files(good, true);
  assert.equal(readFileSync(f.manifest, 'utf8'), committed);
  assert.equal(existsSync(f.journal), false);
  assert.equal(worker.child.exitCode, null);
  await f.finish(worker);
});

test('a timed-out live generation remains tracked until the subsequent final save exits', async (t) => {
  const f = await liveFixture(t);
  const worker = await f.start();
  const good = await f.capture(worker);
  const pending = worker.snapshot();
  const late = f.readStem();
  f.pair(late);
  f.receipt(late, 'native');
  f.clock.now += 31000;
  await assert.rejects(pending, /Timed out/);
  assert.equal(f.record().stem, good);
  assert.equal(existsSync(f.request), false);
  assert.equal(JSON.parse(readFileSync(f.journal)).pending, late);
  assert.equal(worker.child.exitCode, null);
  f.files(late, true);
  await assert.rejects(worker.snapshot(), /unresolved until the worker stops/);

  const stop = worker.stop();
  assert.equal(JSON.parse(readFileSync(f.journal)).abandoned, late);
  f.receipt(late);
  const final = await f.finish(worker, stop);
  assert.equal(f.record().stem, final);
  assert.equal(f.record().previous.stem, good);
  f.files(late, false);
  assert.equal(existsSync(f.journal), false);
});

test('a process exit during a live snapshot preserves the manifest and releases the lock', async (t) => {
  const f = await liveFixture(t);
  const worker = await f.start();
  const good = await f.capture(worker);
  const pending = worker.snapshot();
  const abandoned = f.readStem();
  f.pair(abandoned);
  f.receipt(abandoned);
  worker.child.close(23);
  await assert.rejects(pending, /exited during a snapshot/);
  f.files(abandoned, false);
  assert.equal(f.record().stem, good);
  assert.equal(existsSync(f.journal), false);

  const resumed = await f.start();
  assert.ok(resumed.child.args.includes(`server(${good}/single/alife/load)`));
  assert.equal(existsSync(f.request), false);
  await f.finish(resumed);
});

test('process close waits for in-flight fingerprinting before reclaiming a live generation', async (t) => {
  const f = await liveFixture(t);
  const worker = await f.start();
  const good = await f.capture(worker);
  const pending = worker.snapshot();
  const abandoned = f.readStem();
  const { promise: opening, resolve: markOpening } = Promise.withResolvers();
  const { promise: unblocked, resolve: unblock } = Promise.withResolvers();
  f.io.open = async (path, ...args) => {
    if (path === join(f.saves, abandoned + '.scop')) {
      markOpening();
      await unblocked;
    }
    return open(path, ...args);
  };
  const rejected = assert.rejects(pending, /exited during a snapshot/);
  f.pair(abandoned);
  f.receipt(abandoned);
  await opening;
  worker.child.close(23);
  try {
    assert.equal(existsSync(join(f.destination, '.zonem-host.lock')), true);
    f.files(abandoned, true);
  } finally {
    unblock();
  }
  await rejected;
  await assert.rejects(worker.stop(), /exited before a save/);
  f.files(abandoned, false);
  assert.equal(f.record().stem, good);
  assert.equal(existsSync(join(f.destination, '.zonem-host.lock')), false);
});

test('startup reconciles an interrupted final save that also owns an abandoned live generation', async (t) => {
  const f = await liveFixture(t);
  const worker = await f.start();
  const first = await f.capture(worker);
  const committed = await f.finish(worker);
  const late = `zonem_l02_garbage_${'a'.repeat(32)}`;
  const interrupted = `zonem_l02_garbage_${'b'.repeat(32)}`;
  f.pair(late);
  f.pair(interrupted);
  write(f.dir, 'snapshot.txt', `save ${late}\n`);
  f.receipt(late);
  writeFileSync(f.journal, JSON.stringify({
    version: 1, level: 'l02_garbage', pending: interrupted, base: committed, retired: first, abandoned: late,
  }));
  writeFileSync(f.manifest + '.tmp', 'Interrupted manifest write');
  writeFileSync(f.journal + '.tmp', 'Interrupted journal write');

  const resumed = await f.start();
  assert.ok(resumed.child.args.includes(`server(${committed}/single/alife/load)`));
  f.files(late, false);
  f.files(interrupted, false);
  f.files(first, true);
  f.files(committed, true);
  for (const path of [f.request, f.journal, f.journal + '.tmp', f.manifest + '.tmp', join(f.dir, 'worker-snapshot-saved.txt')])
    assert.equal(existsSync(path), false, path);
  await f.finish(resumed);
});

test('Lua live save waits for safe proxy cleanup and both save files, then resumes combat', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
    await lua.doString(String.raw`
      local assigned = 'k02_trucks_cemetery'
      local now, files, callbacks = 0, {}, {}
      local console, native = {}, {}
      local managers, updates = 0, 0
      local key = string.rep('a', 32)
      local prefix = 'zonem_' .. assigned .. '_'
      local saved, canceled, unsupported, final = prefix .. string.rep('a', 32), prefix .. string.rep('b', 32),
          prefix .. string.rep('c', 32), prefix .. string.rep('d', 32)
      USE_MARSHAL = true
      function get_console()
          return { execute = function(_, cmd) console[#console+1] = cmd end }
      end
      function valid_saved_game(stem) return native[stem] end
      function time_global() return now end
      function RegisterScriptCallback(name, fn) callbacks[name] = fn end
      function getFS() return {update_path = function(_, _, name) return name end} end
      io.open = function(name, mode)
          if mode == 'rb' then
              if not files[name] then return nil end
              return {read = function() return files[name] end, close = function() return true end}
          end
          return {
              write = function(_, ...) files[name] = table.concat({...}); return true end,
              close = function() return true end
          }
      end
      db = {actor = {id = function() return 1 end, alive = function() return true end}, storage = {}}
      level = {name = function() return assigned end, object_by_id = function() end}
      local sim = {switch_distance = function() return 2000 end, object = function() end}
      function alife() return sim end
      ini_sys = {r_float_ex = function() return 2000 end}
      zonem_targets = {start = function(host_active)
          assert(host_active())
          managers = managers + 1
          local clears, emitted = 0, false
          return {
              clear = function() clears = clears + 1; return clears >= 2 end,
              safe_to_save = function() return clears >= 3 end,
              owns = function() return false end,
              status = function() return {} end,
              update = function(peers)
                  assert(clears == 0 and #peers == 1 and peers[1].id == key)
                  updates = updates + 1
                  if emitted then return {} end
                  emitted = true
                  return {{seq=1,target=key,source=2,power=1,hitType=1,direction={1,0,0}}}
              end,
          }
      end}
      assert(loadstring(source))()
      on_game_start()
      local function tick()
          now = now + 100
          callbacks.actor_on_update()
          assert(not files['zonem/worker-error.txt'], files['zonem/worker-error.txt'])
      end
      files['zonem/worker-level.txt'] = assigned .. '\n'
      files['zonem/targets.txt'] = '1\n' .. key .. ' 0 0 0\nEND\n'
      tick()
      assert(managers == 1 and updates == 1 and files['zonem/attacks.txt']:match('^1 '))
      files['zonem/snapshot.txt'] = 'save zonem_l01_escape_' .. string.rep('a', 32) .. '\n'
      tick()
      assert(updates == 2 and #console == 0)

      files['zonem/snapshot.txt'] = 'save ' .. saved .. '\n'
      tick()
      tick()
      assert(#console == 0 and updates == 2 and not files['zonem/worker-snapshot-saved.txt'])
      tick()
      assert(console[1] == 'save ' .. saved and #console == 1)
      local frame = files['zonem/population-out.txt']
      native[saved] = true
      tick()
      tick()
      assert(files['zonem/population-out.txt'] ~= frame)
      assert(updates == 2 and not files['zonem/worker-snapshot-saved.txt'])
      files[saved .. '.scoc'] = 'script state'
      tick()
      assert(files['zonem/worker-snapshot-saved.txt'] == saved .. ' marshal\n')
      assert(not files['zonem/worker-saved.txt'] and #console == 1)
      assert(managers == 2 and updates == 3 and files['zonem/attacks.txt']:match('^2 '))
      tick()
      assert(updates == 4 and managers == 2 and #console == 1)

      files['zonem/snapshot.txt'] = 'save ' .. canceled .. '\n'
      tick()
      tick()
      tick()
      assert(console[2] == 'save ' .. canceled and #console == 2)
      files['zonem/snapshot.txt'] = nil
      tick()
      assert(managers == 3 and updates == 5 and files['zonem/attacks.txt']:match('^3 '))
      assert(files['zonem/worker-snapshot-saved.txt'] == saved .. ' marshal\n')

      USE_MARSHAL = false
      files['zonem/snapshot.txt'] = 'save ' .. unsupported .. '\n'
      tick()
      assert(files['zonem/worker-snapshot-saved.txt'] == unsupported .. ' unavailable\n')
      assert(updates == 6 and #console == 2)
      USE_MARSHAL = true
      files['zonem/quit.txt'] = 'save ' .. final .. '\n'
      tick()
      tick()
      tick()
      assert(console[3] == 'save ' .. final and #console == 3)
      native[final], files[final .. '.scoc'] = true, 'script state'
      tick()
      assert(console[4] == 'quit' and #console == 4)
      assert(files['zonem/worker-saved.txt'] == final .. ' marshal\n')
    `);
  } finally {
    lua.global.close();
  }
});

for (const assigned of ['l01_escape', 'l02_garbage']) {
  test(`host publishes population and services the mailbox only in ${assigned}`, async () => {
    const lua = await Lua.create();
    try {
      lua.ctx.assigned = assigned;
      lua.ctx.source = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
      await lua.doString(String.raw`
        local now, current, files, callbacks = 0, assigned, {}, {}
        local console, valid = {}, false
        local stem = 'zonem_' .. assigned .. '_' .. string.rep('a', 32)
        USE_MARSHAL = assigned == 'l02_garbage'
        function get_console() return { execute = function(_, cmd) console[#console+1] = cmd end } end
        function valid_saved_game(name) assert(name == stem); return valid end
        local other = assigned == 'l01_escape' and 'l02_garbage' or 'l01_escape'
        local radius = 750
        local sim = {switch_distance=function(_,value) radius=value or radius; return radius end,
          object=function() return nil end}
        function alife() return sim end
        ini_sys = {r_float_ex=function() return 2000 end}
        function time_global() return now end
        function RegisterScriptCallback(name, fn) callbacks[name] = fn end
        function getFS() return { update_path = function(_, _, name) return name end } end
        io.open = function(name, mode)
          if mode == 'rb' then
            if not files[name] then return nil end
            return { read = function() return files[name] end, close = function() return true end }
          end
          return {
            write = function(_, ...) files[name] = table.concat({...}); return true end,
            close = function() return true end
          }
        end
        db = { actor = { id = function() return 1 end, alive = function() return true end }, storage = {[2] = {}} }
        local npc = {
          id = function() return 2 end,
          is_stalker = function() return true end,
          name = function() return 'test_stalker' end,
          section = function() return 'stalker' end,
          position = function() return {x=1,y=2,z=3} end,
          direction = function() return nil end,
          alive = function() return true end,
          health = 1,
          get_visual_name = function() return 'actors/stalker' end
        }
        level = {
          name = function() return current end,
          object_by_id = function(id) if id == 2 then return npc end end
        }
        assert(loadstring(source))()
        on_game_start()
        local function update(map)
          current, now = map, now + 250
          callbacks.actor_on_update()
          assert(not files['zonem/worker-error.txt'], files['zonem/worker-error.txt'])
        end
        update(assigned)
        assert(not files['zonem/population-out.txt'])

        files['zonem/worker-level.txt'] = assigned .. '\n'
        files['zonem/commands.txt'] = '1 probe e2 -\n'
        update(other)
        assert(not files['zonem/population-out.txt'] and not files['zonem/results.txt'])
        update(assigned)
        assert(radius==2000)
        local frame = assert(files['zonem/population-out.txt'])
        assert(frame:match('^1\nn e2_') and frame:match('actors/stalker %-\nEND\n$'), frame)
        assert(files['zonem/results.txt'] == '1 none\n')

        files['zonem/commands.txt'] = '2 probe e2 -\n'
        files['zonem/worker-level.txt'] = other .. '\n'
        update(other)
        assert(files['zonem/population-out.txt'] == frame and files['zonem/results.txt'] == '1 none\n')
        update(assigned)
        assert(files['zonem/population-out.txt']:match('^2\n'))
        assert(files['zonem/results.txt'] == '2 none\n')

        files['zonem/quit.txt'] = 'save ' .. stem .. '\n'
        update(other)
        assert(#console == 0)
        update(assigned)
        assert(#console == 1 and console[1] == 'save ' .. stem)
        update(assigned)
        assert(#console == 1 and not files['zonem/worker-saved.txt'])
        valid = true
        if USE_MARSHAL then
          update(assigned)
          assert(#console == 1 and not files['zonem/worker-saved.txt'])
          files[stem .. '.scoc'] = 'state'
        end
        update(assigned)
        assert(#console == 2 and console[2] == 'quit')
        assert(files['zonem/worker-saved.txt'] == stem .. (USE_MARSHAL and ' marshal\n' or ' native\n'))
        update(assigned)
        assert(#console == 2)
      `);
    } finally {
      lua.global.close();
    }
  });
}

test('a declined boot cannot start native dialogue or retain the worker lock',async t=>{
  const {source,destination}=fixture(t);
  const start=await mockWorker(t);
  provisionWorker(source,destination);
  let seen;
  await assert.rejects(start(destination,{authorizeBoot({level,epoch}){
    assert.equal(level,'l01_escape');
    assert.match(epoch,/^[0-9]{29}$/);
    seen=epoch;
    return false;
  }}),/not authorized/);
  assert.ok(seen);
  const worker=await start(destination,{authorizeBoot:({epoch})=>epoch!==seen});
  const stopped=worker.stop();
  worker.child.close(0);
  await stopped;
});
