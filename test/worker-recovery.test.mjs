import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { provisionWorker, recoverWorkerSave } from '../dedicated/worker.mjs';
import { runWorkerRecovery } from '../harness/worker-recovery.mjs';

function write(root, name, data) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

test('supervised crash leaves the running orphan protected and a fresh worker loads the committed generation', {
  timeout: 25000,
}, async (t) => {
  assert.deepEqual(await runWorkerRecovery({ signal: t.signal }), {
    ok: true, restartBlocked: true, orphanSurvived: true, committedGenerationsRecovered: 2, resumed: true,
  });
});

test('recovery rejects corrupt save pairs and preserves source and destination locks', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-worker-recovery-errors-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'game fixture');
  const locked = join(root, 'locked');
  const fresh = join(root, 'fresh');
  const level = 'l01_escape';
  const stem = `zonem_${level}_${'2'.repeat(32)}`;
  const manifest = `appdata/zonem_saves/zonem-${level}.json`;
  const sidecar = `appdata/zonem_saves/${stem}.scoc`;
  const lock = '.zonem-host.lock';
  const record = (data) => ({ size: Buffer.byteLength(data), sha256: createHash('sha256').update(data).digest('hex') });
  write(source, 'bin/AnomalyDX11.exe', 'Never launched');
  write(source, 'fsgame.ltx', '$app_data_root$ = true | false | $fs_root$ | appdata\\\n');
  write(source, 'db/base.db0', 'fixture archive');
  provisionWorker(source, locked);
  provisionWorker(source, fresh);
  write(locked, lock, 'source lock');
  const committed = JSON.stringify({
    version: 1, level, stem, ...record('save'), companion: record('script state'),
  });
  write(locked, manifest, committed);
  write(locked, `appdata/zonem_saves/${stem}.scop`, 'save');
  write(locked, sidecar, 'script tamps');

  await assert.rejects(recoverWorkerSave(locked, fresh, { level }), /Script save checksum mismatch/);
  assert.ok(!existsSync(join(fresh, 'appdata')));
  assert.ok(!existsSync(join(fresh, lock)));
  assert.equal(readFileSync(join(locked, lock), 'utf8'), 'source lock');
  assert.equal(readFileSync(join(locked, manifest), 'utf8'), committed);

  write(locked, sidecar, 'script state');
  write(fresh, lock, 'other owner');
  await assert.rejects(recoverWorkerSave(locked, fresh, { level }), { code: 'EEXIST' });
  assert.equal(readFileSync(join(fresh, lock), 'utf8'), 'other owner');
  rmSync(join(fresh, lock));
  write(fresh, 'appdata/keep.txt', 'existing destination data');
  await assert.rejects(recoverWorkerSave(locked, fresh, { level }), /freshly provisioned worker/);
  assert.equal(readFileSync(join(fresh, 'appdata/keep.txt'), 'utf8'), 'existing destination data');
  assert.equal(readFileSync(join(locked, manifest), 'utf8'), committed);
});
