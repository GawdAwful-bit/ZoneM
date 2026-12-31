import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { stageSquadHandoff } from '../src/squad-handoff.mjs';

const tag = 'a'.repeat(32);
const stem = 'zonem_l02_garbage_' + tag;
const lock = '.zonem-host.lock';
const sha256 = data => createHash('sha256').update(data).digest('hex');

function write(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-squad-handoff-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const original = join(root, 'worker');
  const destination = join(root, 'garbage-worker');
  const saves = join(original, 'appdata', 'zonem_saves');
  const receipt = join(original, 'appdata', 'zonem', 'squad-world-handoff-ready.txt');
  const save = Buffer.from('Native checkpoint fixture');
  const companion = Buffer.from('Marshal tag and inventory fixture');
  write(join(root, '.squad-handoff'), tag + '\n');
  for (const dir of [original, destination]) write(join(dir, '.zonem-host'), 'Private fixture worker\n');
  write(receipt, tag + '\n');
  write(join(saves, stem + '.scop'), save);
  write(join(saves, stem + '.scoc'), companion);
  write(join(saves, 'zonem-l01_escape.json'), 'Previous private Cordon generation');
  return { root, original, destination, saves, receipt, save, companion };
}

test('cold handoff publishes only the acknowledged matching save pair and leaves the old worker fenced', async t => {
  const { root, original, destination, saves, save, companion } = fixture(t);
  const copied = join(destination, 'appdata', 'zonem_saves');
  const manifest = await stageSquadHandoff(root, tag);
  assert.deepEqual(manifest, {
    version: 1, level: 'l02_garbage', stem, size: save.length, sha256: sha256(save),
    companion: { size: companion.length, sha256: sha256(companion) },
  });
  assert.deepEqual(readdirSync(copied).sort(), [stem + '.scop', stem + '.scoc', 'zonem-l02_garbage.json'].sort());
  assert.deepEqual(JSON.parse(readFileSync(join(copied, 'zonem-l02_garbage.json'), 'utf8')), manifest);
  assert.deepEqual(readFileSync(join(copied, stem + '.scop')), save);
  assert.deepEqual(readFileSync(join(copied, stem + '.scoc')), companion);
  assert.match(readFileSync(join(original, lock), 'utf8'), /Retired by disposable squad handoff/);
  assert.equal(readFileSync(join(saves, 'zonem-l01_escape.json'), 'utf8'), 'Previous private Cordon generation');
  assert.equal(existsSync(join(destination, lock)), false);
  await assert.rejects(stageSquadHandoff(root, tag), /freshly provisioned/);
});

test('a source still locked or a busy destination blocks handoff and preserves both live locks', async t => {
  const { root, original, destination } = fixture(t);
  write(join(original, lock), 'original live lock');
  await assert.rejects(stageSquadHandoff(root, tag), { code: 'EEXIST' });
  assert.equal(readFileSync(join(original, lock), 'utf8'), 'original live lock');
  rmSync(join(original, lock));
  write(join(destination, lock), 'destination live lock');
  await assert.rejects(stageSquadHandoff(root, tag), { code: 'EEXIST' });
  assert.equal(readFileSync(join(destination, lock), 'utf8'), 'destination live lock');
  assert.equal(existsSync(join(original, lock)), false);
  assert.equal(existsSync(join(destination, 'appdata')), false);
});

test('incomplete or unacknowledged export leaves the destination empty and source recoverable', async t => {
  const { root, original, destination, saves, receipt } = fixture(t);
  await assert.rejects(stageSquadHandoff(root, 'b'.repeat(32)), /private squad handoff run marker/);
  write(receipt, 'b'.repeat(32) + '\n');
  await assert.rejects(stageSquadHandoff(root, tag), /mismatched native handoff/);
  write(receipt, tag + '\n');
  rmSync(join(saves, stem + '.scoc'));
  await assert.rejects(stageSquadHandoff(root, tag), /incomplete.*native save/);
  assert.deepEqual(readdirSync(destination), ['.zonem-host']);
  assert.equal(existsSync(join(original, lock)), false);
  assert.equal(existsSync(join(saves, stem + '.scop')), true);
});

test('native worker adapter can open the staged Garbage generation and refuses the retired source', async t => {
  const { root, original, destination } = fixture(t);
  for (const directory of [original, destination]) {
    write(join(directory, 'bin', 'AnomalyDX11.exe'), 'Not an executable');
    write(join(directory, 'db', 'base.db0'), 'Fixture archive');
    write(join(directory, 'fsgame.ltx'), '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
      '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\n');
  }
  const imported = await stageSquadHandoff(root, tag);
  const module = new URL('../dedicated/worker.mjs?squad-handoff-fixture', import.meta.url).href;
  const key = Symbol.for('zonem.squad-handoff.fixture');
  const starts = [];
  globalThis[key] = (_, args, options) => {
    starts.push({ args, directory: options.cwd });
    const child = new EventEmitter();
    child.exitCode = child.signalCode = null;
    queueMicrotask(() => child.emit('spawn'));
    return child;
  };
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === module && specifier === 'node:child_process')
        return { url: 'data:text/javascript,export const spawn=globalThis[Symbol.for("zonem.squad-handoff.fixture")];',
          shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  try {
    const { startWorker } = await import(module);
    await assert.rejects(startWorker(original, { persist: true }), /Worker is locked/);
    const host = await startWorker(destination, { level: 'l02_garbage', persist: true });
    try {
      assert.equal(starts.length, 1);
      assert.equal(starts[0].directory, destination);
      assert.ok(starts[0].args.includes('server(' + imported.stem + '/single/alife/load)'));
      assert.equal(readFileSync(join(host.dir, 'worker-level.txt'), 'utf8'), 'l02_garbage\n');
    } finally {
      host.child.exitCode = 0;
      host.child.emit('close', 0, null);
      await assert.rejects(host.stop(), /exited before a save could be requested/);
    }
    assert.equal(existsSync(join(destination, lock)), false);
    assert.equal(existsSync(join(original, lock)), true);
  } finally {
    hooks.deregister();
    delete globalThis[key];
  }
});
