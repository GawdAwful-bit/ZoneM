import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openManagedReceiptRuntime } from '../dedicated/receipt-runtime.mjs';
import { openReceiptJournal, receiptClaimLine } from '../src/receipt-journal.mjs';
import { openStore } from '../src/store.mjs';
import { cordonSpawn } from '../src/world.mjs';

const level = 'l01_escape', sequence = 7, target = '17', token = 'i-17-100';
const grant = Object.freeze({ id: 'ae605bde-e490-4a3f-8c88-818fbf15fe6c', section: 'ammo_9x18_fmj', count: 1, condition: 1, ammo: 7 });
const beforeShutdown = Object.freeze({ state: 'available', token });
const afterShutdown = Object.freeze({ state: 'depleted', token });

// Expected state across the abrupt exit and after both restart attempts.
const phases = {
  reserved:                        { retained: [false, false], refusal: /missing the exact published/ },
  'published-no-attempt':           { retained: [false, false], refusal: /missing a definitive/ },
  'attempt-without-result':         { retained: [false, false], refusal: /missing a definitive/ },
  'ambiguous-none':                 { retained: [false, false], refusal: /missing a definitive/ },
  'mismatched-rejection':           { retained: [false, false], refusal: /missing a definitive/ },
  'pre-release-rejection':          { retained: [false, null] },
  'positive-mailbox':               { retained: [false, true] },
  'confirmed-before-credit':        { retained: [true, true], confirms: true },
  'world-commit-before-retirement': { retained: [true, true], credited: true },
  'retired-after-credit':           { retained: [null, null], credited: true },
  'shutdown-save-unsealed':         { retained: [false, true], stopped: true },
  'shutdown-save-sealed':           { retained: [false, null], stopped: true, sealed: true },
  'sealed-unbound-positive':        { retained: [false, null], stopped: true, sealed: true, unbound: true },
};
export const receiptCrashPhases = Object.freeze(Object.keys(phases));

function write(root, name, content) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { flush: true });
}

function fixture(root) {
  const worker = join(root, 'worker'), app = join(worker, 'appdata');
  return { root, worker, dir: join(app, 'zonem'), saves: join(app, 'zonem_saves'),
    db: join(root, 'world.sqlite'), lock: join(worker, '.zonem-host.lock'),
    manifest: join(app, 'zonem_saves', `zonem-${level}.json`) };
}

function optional(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

// Keep startWorker's real filesystem, launcher preparation, checkpoint, and
// receipt code. Intercept only its executable spawn, even on Windows.
async function workerAdapter(f, suffix, nativeState, allowSpawn) {
  const launches = [];
  const identity = `${suffix}-${randomUUID()}`;
  const key = Symbol.for(`zonem-receipt-crash:${identity}`);
  globalThis[key] = (executable, args, options) => {
    launches.push(args);
    assert.ok(allowSpawn, 'The receipt fence allowed a worker spawn');
    assert.equal(executable, join(f.worker, 'bin', 'AnomalyDX11.exe'));
    assert.equal(options.cwd, f.worker);
    const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
    const close = (code, signal) => {
      clearInterval(timer);
      Object.assign(child, { exitCode: code, signalCode: signal });
      child.emit('close', code, signal);
    };
    const timer = setInterval(() => {
      const stem = /^save (zonem_l01_escape_[a-f\d]{32})\n$/.exec(optional(join(f.dir, 'quit.txt')) ?? '')?.[1];
      if (!stem) return;
      write(f.saves, `${stem}.scop`, JSON.stringify(nativeState()));
      write(f.saves, `${stem}.scoc`, JSON.stringify({ fixture: true, token }));
      write(f.dir, 'worker-saved.txt', `${stem} marshal\n`);
      close(0, null);
    }, 20);
    child.kill = () => close(null, 'SIGKILL');
    queueMicrotask(() => child.emit('spawn'));
    return child;
  };
  const url = new URL(`../dedicated/worker.mjs?receipt-crash=${identity}`, import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url && specifier === 'node:child_process') {
        const code = `export const spawn=globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(key))})];`;
        return { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  try { return { ...await import(url), launches }; }
  finally { hooks.deregister(); delete globalThis[key]; }
}

function character(world, name) {
  const { id } = world.character(name);
  world.checkpoint([{ characterId: id, pose: { ...cordonSpawn(0), id: name } }]);
  return id;
}

async function runChild({ root, phase, challenge }) {
  assert.ok(receiptCrashPhases.includes(phase));
  assert.equal(realpathSync(root), root);
  assert.equal(dirname(root), realpathSync(tmpdir()));
  assert.ok(basename(root).startsWith('zonem-receipt-crash-'));
  assert.equal(typeof challenge, 'string');
  assert.equal(readFileSync(join(root, '.receipt-crash-fixture'), 'utf8'), challenge);
  const f = fixture(root);
  const source = join(root, 'Game');
  for (const [name, content] of Object.entries({
    'bin/AnomalyDX11.exe': 'Inert fixture, never executed',
    'db/base.db0': 'Synthetic fixture',
    'fsgame.ltx': '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
      '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\n',
  })) write(source, name, content);
  let liveState = beforeShutdown;
  const { provisionWorker, startWorker } = await workerAdapter(f, 'writer', () => liveState, true);
  provisionWorker(source, f.worker);
  const runtime = openManagedReceiptRuntime(f.db);
  const store = openStore(f.db, [], true);
  const { world } = store;
  const claimant = character(world, 'scout'), other = character(world, 'guide');
  const initialAmmo = world.loadouts.get(claimant).reserve, otherAmmo = world.loadouts.get(other).reserve;
  const prior = runtime.forWorker(level, f.worker);
  const warmup = await startWorker(f.worker, { persist: true, ...prior.workerOptions });
  await warmup.stop();
  prior.sealShutdown(warmup);
  const baseline = JSON.parse(readFileSync(f.manifest, 'utf8')).stem;
  const current = runtime.forWorker(level, f.worker);
  const host = await startWorker(f.worker, { persist: true, ...current.workerOptions });
  const { receiptJournal: journal, workerEpoch: epoch } = current.simulationOptions(host);
  const worker = { level, epoch };
  const claim = { worker, sequence, characterId: claimant, target, token, grant };
  write(f.dir, 'commands.txt.tmp', receiptClaimLine(worker, sequence, target, token));
  journal.reserve(claim);

  function crashBarrier() {
    // Atomic file publication works inside the synchronous journal transaction.
    // The parent must kill this process before this function can return.
    write(root, 'ready.tmp', JSON.stringify({ claimant, other, initialAmmo, otherAmmo, baseline, claim, liveState }));
    renameSync(join(root, 'ready.tmp'), join(root, 'ready.json'));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15000);
    throw Error('Crash harness controller missed its kill barrier');
  }

  if (phase === 'reserved') return crashBarrier();
  renameSync(join(f.dir, 'commands.txt.tmp'), join(f.dir, 'commands.txt'));
  if (phase === 'published-no-attempt') return crashBarrier();
  if (phase === 'pre-release-rejection' || phase === 'mismatched-rejection') {
    const rejectedToken = phase === 'pre-release-rejection' ? token : 'i-17-101';
    write(f.dir, 'results.txt', `${sequence} rejected-v1 ${epoch} ${target} ${rejectedToken}\n`);
    return crashBarrier();
  }
  const attempt = `${sequence} attempt-v1 ${epoch} ${target} ${token}\n`;
  if (!phases[phase].unbound) liveState = afterShutdown;
  if (phase === 'attempt-without-result') {
    write(f.dir, 'results.txt', attempt);
    return crashBarrier();
  }
  if (phase === 'ambiguous-none') {
    write(f.dir, 'results.txt', `${attempt}${sequence} none\n`);
    return crashBarrier();
  }
  const item = `${sequence} item ${grant.section} 1 1 ${grant.ammo}\n`;
  const positive = phases[phase].unbound ? item : attempt + item;
  write(f.dir, 'results.txt', positive);
  if (phases[phase].credited || phases[phase].confirms) {
    assert.equal(journal.recordReply(worker, positive).confirmed, true);
    if (!phases[phase].credited) return crashBarrier();
    assert.equal(journal.apply(grant.id, (id, value) => {
      const status = world.confirmLoot(id, value);
      assert.equal(status, 'queued');
      if (phase === 'world-commit-before-retirement') crashBarrier();
      return status;
    }), 'queued');
  }
  if (phases[phase].stopped) {
    await host.stop();
    if (phases[phase].sealed) current.sealShutdown(host);
  }
  crashBarrier();
}

async function killAtBarrier(f, phase, challenge) {
  const child = fork(fileURLToPath(import.meta.url), [], { execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const exited = once(child, 'exit');
  exited.catch(() => {});
  let failure;
  child.on('message', (message) => { failure = message.error; });
  child.send({ root: f.root, phase, challenge });
  const ready = join(f.root, 'ready.json');
  try {
    const deadline = performance.now() + 12000;
    while (!existsSync(ready) && child.exitCode === null && child.signalCode === null && !failure && performance.now() < deadline)
      await delay(25);
    assert.ok(existsSync(ready) && child.exitCode === null && child.signalCode === null && !failure,
      failure ?? `Child did not reach the ${phase} crash barrier`);
    assert.equal(child.kill('SIGKILL'), true);
    const [code, signal] = await exited;
    assert.equal(code, null);
    assert.equal(signal, 'SIGKILL');
    return JSON.parse(readFileSync(ready, 'utf8'));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  }
}

function inspect(f, proof) {
  const store = openStore(f.db, [], true);
  const { world } = store;
  const journal = openReceiptJournal(`${f.db}.native-receipts.sqlite`, { worldId: world.worldId });
  const boots = new DatabaseSync(`${f.db}.native-receipt-boots.sqlite`, { readOnly: true });
  try {
    return {
      claim: journal.list(), cursor: journal.lastSequence(proof.claim.worker),
      claimant: world.loot.pending(proof.claimant), claimantAmmo: world.loadouts.get(proof.claimant).reserve,
      other: world.loot.pending(proof.other), otherAmmo: world.loadouts.get(proof.other).reserve,
      boot: { ...boots.prepare('SELECT epoch, shutdown_hash FROM receipt_worker_boots WHERE level=?').get(level) },
    };
  } finally { boots.close(); journal.close(); store.close(); }
}

function assertState(state, proof, retained, credited) {
  assert.equal(state.cursor, sequence);
  assert.deepEqual(state.claim, retained === null ? [] : [{ ...proof.claim, confirmed: retained }]);
  assert.deepEqual(state.claimant, credited ? [grant] : []);
  assert.equal(state.claimantAmmo, proof.initialAmmo + (credited ? grant.ammo : 0));
  assert.deepEqual(state.other, []);
  assert.equal(state.otherAmmo, proof.otherAmmo);
}

export async function runReceiptCrash(phase) {
  assert.ok(receiptCrashPhases.includes(phase), `Unknown crash phase ${phase}`);
  const expected = phases[phase];
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'zonem-receipt-crash-'));
  const f = fixture(root);
  try {
    const challenge = randomUUID();
    writeFileSync(join(root, '.receipt-crash-fixture'), challenge, { flag: 'wx' });
    const proof = await killAtBarrier(f, phase, challenge);
    const before = inspect(f, proof);
    assertState(before, proof, expected.retained[0], expected.credited);
    assert.equal(before.boot.epoch, proof.claim.worker.epoch);
    assert.equal(Boolean(before.boot.shutdown_hash), Boolean(expected.sealed));

    const manifest = readFileSync(f.manifest, 'utf8');
    const { stem } = JSON.parse(manifest);
    const native = readFileSync(join(f.saves, `${stem}.scop`), 'utf8');
    const companion = readFileSync(join(f.saves, `${stem}.scoc`), 'utf8');
    const savedState = JSON.parse(native);
    assert.deepEqual(savedState, expected.stopped && !expected.unbound ? afterShutdown : beforeShutdown);
    assert.equal(stem === proof.baseline, !expected.stopped);
    const evidence = ['commands.txt', 'commands.txt.tmp', 'results.txt', 'worker-level.txt', 'worker-epoch.txt', 'quit.txt', 'worker-saved.txt']
      .map((name) => [join(f.dir, name), optional(join(f.dir, name))]);
    evidence.push([f.manifest, manifest], [join(f.saves, `${stem}.scop`), native], [join(f.saves, `${stem}.scoc`), companion]);
    const { startWorker, launches } = await workerAdapter(f, 'reader', () => savedState, Boolean(expected.sealed));

    async function restart({ blockedBy, diagnostic = false } = {}) {
      const runtime = openManagedReceiptRuntime(f.db);
      try {
        const gate = runtime.forWorker(level, f.worker);
        const start = startWorker(f.worker, { persist: true, ...gate.workerOptions });
        if (blockedBy) return await assert.rejects(start, blockedBy);
        const host = await start.catch((error) => {
          if (diagnostic && /missing a definitive|does not match|unbound/i.test(error.message)) return undefined;
          throw error;
        });
        if (!host) return;
        try { gate.simulationOptions(host); }
        finally { await host.stop(); }
        gate.sealShutdown(host);
        return launches.at(-1).find((arg) => arg.startsWith('server('));
      } finally { runtime.close(); }
    }

    const staleLock = existsSync(f.lock);
    assert.equal(staleLock, !expected.stopped);
    if (staleLock) {
      await restart({ blockedBy: /locked|owns this worker/i });
      assert.deepEqual(inspect(f, proof), before);
      // The only holder was the reaped child. Its fake native worker was an
      // EventEmitter in that same process. Never unlock a real worker here.
      unlinkSync(f.lock);
    }

    const blockedBy = expected.sealed ? undefined : expected.refusal ?? /shutdown checkpoint/;
    const loaded = await restart({ blockedBy, diagnostic: expected.unbound });
    const recoveredSealed = expected.sealed && Boolean(loaded);
    if (expected.sealed && !expected.unbound) assert.ok(loaded);
    if (recoveredSealed) assert.equal(loaded, `server(${stem}/single/alife/load)`);
    const retained = expected.unbound && !loaded ? false : expected.retained[1];
    const recovered = inspect(f, proof);
    assertState(recovered, proof, retained, expected.credited || recoveredSealed);
    await restart({ blockedBy, diagnostic: expected.unbound && !loaded });
    const repeated = inspect(f, proof);
    assertState(repeated, proof, retained, expected.credited || recoveredSealed);
    assert.equal(launches.length, recoveredSealed ? 2 : 0);
    if (!recoveredSealed) {
      for (const [path, content] of evidence) assert.equal(optional(path), content);
      assert.deepEqual(recovered.boot, before.boot);
      assert.deepEqual(repeated, recovered);
    }
    const restartOutcome = recoveredSealed ? (expected.unbound ? 'unsafe-fixture-admitted' : 'recovered') : 'fenced';
    return { phase, staleLock, restart: restartOutcome, spawns: launches.length,
      journalAfterCrash: expected.retained[0], journalAfterRestart: retained,
      grants: repeated.claimant.length, extraRounds: repeated.claimantAmmo - proof.initialAmmo,
      savedState: savedState.state, stateAtCrash: proof.liveState.state };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 2 });
  }
}

if (import.meta.main) {
  if (process.send) {
    const [input] = await once(process, 'message');
    try { await runChild(input); }
    catch (error) {
      process.exitCode = 1;
      process.send({ error: error.stack }, () => process.disconnect());
    }
  } else {
    const selected = process.argv.slice(2);
    for (const phase of selected.length ? selected : receiptCrashPhases) {
      const result = await runReceiptCrash(phase);
      console.log(JSON.stringify(result));
      if (result.restart === 'unsafe-fixture-admitted') process.exitCode = 2;
    }
  }
}
