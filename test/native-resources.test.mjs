import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { assessNativeResources, parseResourceArgs, sampleWindowsResources } from '../harness/native-resources.mjs';

const gib = 1024 ** 3;
const base = ['--test-root', 'E:\\ZoneM\\.local'];
const volume = (id, drive, free) => ({ id, drive, freeBytes: free * gib });
const snapshot = {
  memory: { commitLimitBytes: 50 * gib, committedBytes: 38 * gib, availableRamBytes: 10 * gib },
  volumes: { system: volume('system-id', 'C', 25), temp: volume('test-id', 'E', 15), test: volume('TEST-ID', 'E', 17) },
  processes: [],
};

test('commit and RAM use separate additional process budgets', () => {
  const result = assessNativeResources(snapshot, parseResourceArgs([...base, '--workers', '2', '--clients', '1']));
  assert.equal(result.fits, false);
  assert.deepEqual(result.memory.commit, { availableBytes: 12 * gib, requiredBytes: 17 * gib, shortfallBytes: 5 * gib });
  assert.deepEqual(result.memory.ram, { availableBytes: 10 * gib, requiredBytes: 12 * gib, shortfallBytes: 2 * gib });
  assert.equal(result.volumes.length, 2);
  assert.deepEqual(result.volumes[1].uses, ['temp', 'test']);
  const overLimit = assessNativeResources({ ...snapshot, memory: { ...snapshot.memory, committedBytes: 51 * gib } },
    parseResourceArgs([...base, '--workers', '0']));
  assert.equal(overLimit.memory.commit.availableBytes, 0);
});

test('same-volume writes add and free-space floors share the highest reserve', () => {
  const allOnSystem = { ...snapshot, volumes: {
    system: volume('same', 'C', 25), temp: volume('SAME', 'C', 24), test: volume('same', '', 26),
  } };
  const options = parseResourceArgs([...base, '--workers', '0', '--test-write-gib', '4', '--temp-write-gib', '1']);
  const report = assessNativeResources(allOnSystem, options);
  assert.equal(report.fits, false);
  assert.deepEqual(report.volumes, [{
    drive: 'C', uses: ['system', 'temp', 'test'], reserveBytes: 12 * gib, plannedWriteBytes: 13 * gib,
    availableBytes: 24 * gib, requiredBytes: 25 * gib, shortfallBytes: gib,
  }]);
  assert.equal(assessNativeResources(allOnSystem, { ...options, pagefileGrowth: 7 * gib }).fits, true);
});

test('accepts bounded decimal overrides and explicit process inputs only', () => {
  const options = parseResourceArgs([...base, '--worker-ram-gib', '3.125', '--sample-pid', '101', '--sample-pid', '102']);
  assert.equal(options.workerRam, 3.125 * gib);
  const report = assessNativeResources({ ...snapshot, processes: [
    { pid: 102, state: 'unavailable' },
    { pid: 101, state: 'sampled', privateBytes: 1456, workingSetBytes: 2000, peakWorkingSetBytes: 2300, name: 'private' },
  ] }, options);
  assert.deepEqual(report.processes, [
    { pid: 101, state: 'sampled', privateBytes: 1456, workingSetBytes: 2000, peakWorkingSetBytes: 2300 },
    { pid: 102, state: 'unavailable' },
  ]);
  assert.throws(() => assessNativeResources({ ...snapshot, memory: { ...snapshot.memory, commitLimitBytes: null } }, options), /memory/);
  assert.throws(() => assessNativeResources({ ...snapshot, volumes: {} }, options), /volume/);
  assert.throws(() => assessNativeResources(snapshot, options), /process/);
  for (const invalid of [
    [], [...base, '--workers', '65'], [...base, '--workers', '-1'], [...base, '--workers', '1e1'],
    [...base, '--test-write-gib', '1e2'], [...base, '--ram-reserve-gib', '16385'],
    [...base, '--sample-pid', '101', '--sample-pid', '101'], [...base, '--sample-pid', '2147483648'],
    [...base, '--workers', '1', '--workers', '2'], [...base, '--bogus', 'x'],
  ]) assert.throws(() => parseResourceArgs(invalid));
});

test('Windows adapter can read system counters and only its own requested process', {
  skip: process.platform !== 'win32' || process.env.ZONEM_NATIVE_RESOURCES_LIVE_TEST !== '1',
}, async () => {
  const destination = join(process.cwd(), `native-resources-missing-${randomUUID()}`, 'worker');
  const options = parseResourceArgs(['--test-root', destination, '--sample-pid', String(process.pid), '--workers', '0']);
  const report = assessNativeResources(await sampleWindowsResources(options), options);
  assert.ok(report.memory.commitLimitBytes > 0);
  assert.ok(report.volumes.some(({ uses }) => uses.includes('system')));
  assert.ok(report.volumes.some(({ uses }) => uses.includes('test')));
  assert.deepEqual(report.processes.map(({ pid, state }) => ({ pid, state })), [{ pid: process.pid, state: 'sampled' }]);
  assert.ok(report.processes[0].privateBytes > 0);
  assert.equal(existsSync(dirname(destination)), false);
});
