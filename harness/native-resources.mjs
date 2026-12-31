import { execFile } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const sampler = fileURLToPath(new URL('./native-resources.ps1', import.meta.url));
const gib = 1024 ** 3;
const timeoutMs = 25_000;
const defaults = Object.freeze({
  workers: 1, clients: 0, workerCommit: 4 * gib, clientCommit: 5 * gib, workerRam: 3 * gib, clientRam: 4 * gib,
  commitReserve: 4 * gib, ramReserve: 2 * gib, systemReserve: 12 * gib, tempReserve: 3 * gib, testReserve: 5 * gib,
  pagefileGrowth: 8 * gib, tempWrites: 0, testWrites: 0,
});
const budgets = new Map([
  ['--worker-commit-gib', 'workerCommit'], ['--client-commit-gib', 'clientCommit'],
  ['--worker-ram-gib', 'workerRam'], ['--client-ram-gib', 'clientRam'],
  ['--commit-reserve-gib', 'commitReserve'], ['--ram-reserve-gib', 'ramReserve'],
  ['--system-free-gib', 'systemReserve'], ['--temp-free-gib', 'tempReserve'], ['--test-free-gib', 'testReserve'],
  ['--pagefile-growth-gib', 'pagefileGrowth'], ['--temp-write-gib', 'tempWrites'], ['--test-write-gib', 'testWrites'],
]);
const roles = ['system', 'temp', 'test'];
const validBytes = (value) => Number.isSafeInteger(value) && value >= 0;

export function parseResourceArgs(args) {
  const options = { ...defaults, pids: [], requireHeadroom: false };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag !== '--sample-pid' && seen.has(flag)) throw Error(`Duplicate option ${flag}.`);
    seen.add(flag);
    if (flag === '--require-headroom') {
      options.requireHeadroom = true;
      continue;
    }
    const value = args[++i];
    if (!value || value.startsWith('--')) throw Error(`Missing value for ${flag}.`);
    if (flag === '--test-root') options.testRoot = value;
    else if (flag === '--workers' || flag === '--clients') {
      if (!/^(0|[1-9][0-9]?)$/.test(value) || Number(value) > 64) throw Error(`${flag} must be between 0 and 64.`);
      options[flag.slice(2)] = Number(value);
    } else if (flag === '--sample-pid') {
      if (!/^[1-9][0-9]{0,9}$/.test(value) || Number(value) > 0x7fffffff || options.pids.includes(Number(value)) ||
          options.pids.length >= 16) throw Error('Supply at most 16 distinct positive sample PIDs.');
      options.pids.push(Number(value));
    } else if (budgets.has(flag)) {
      if (!/^(?:0|[1-9][0-9]{0,4})(?:\.[0-9]{1,3})?$/.test(value) || Number(value) > 16384)
        throw Error(`${flag} must be between 0 and 16384 GiB with up to three decimal places.`);
      options[budgets.get(flag)] = Math.ceil(Number(value) * gib);
    } else throw Error(`Unknown option ${flag}.`);
  }
  if (!options.testRoot) throw Error('Supply --test-root for the intended disposable test path.');
  return options;
}

function existingDirectory(path, allowMissing = false) {
  // Require a local drive path before filesystem access. The test destination may not exist yet.
  if (/^[\\/]{2}|^[a-z]:(?![/\\])/i.test(path)) throw Error('Use a local fixed-drive path.');
  let current = resolve(path);
  if (!/^[a-z]:\\/i.test(current)) throw Error('Use a local fixed-drive path.');
  while (true) {
    try {
      if (!statSync(current).isDirectory()) throw Error('The resource path must be a directory.');
      const physical = realpathSync.native(current);
      if (!/^[a-z]:\\/i.test(physical)) throw Error('Expected a local directory.');
      return physical;
    } catch (error) {
      const parent = dirname(current);
      if (!allowMissing || error.code !== 'ENOENT' || parent === current) throw error;
      current = parent;
    }
  }
}

export async function sampleWindowsResources(options) {
  if (process.platform !== 'win32') throw Error('Live native resource sampling requires Windows.');
  const shell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = '& {\n' + readFileSync(sampler, 'utf8') + '\n} -TestPath $env:ZONEM_RESOURCE_TEST_PATH' +
    ' -TempPath $env:ZONEM_RESOURCE_TEMP_PATH -ProcessIds $env:ZONEM_RESOURCE_PIDS';
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command];
  const env = {
    ...process.env,
    ZONEM_RESOURCE_TEST_PATH: existingDirectory(options.testRoot, true),
    ZONEM_RESOURCE_TEMP_PATH: existingDirectory(tmpdir()),
    ZONEM_RESOURCE_PIDS: options.pids.join(','),
  };
  let result;
  try { result = await execute(shell, args, { env, windowsHide: true, timeout: timeoutMs, maxBuffer: 32 * 1024 }); }
  catch (error) {
    if (error.killed) throw Error(`Windows resource sampling exceeded ${timeoutMs / 1000} seconds.`);
    throw Error('Windows resource sampling failed. Check local CIM memory counters, volume access, and PowerShell policy.');
  }
  return JSON.parse(result.stdout);
}

function balance(availableBytes, requiredBytes) {
  return { availableBytes, requiredBytes, shortfallBytes: Math.max(0, requiredBytes - availableBytes) };
}

export function assessNativeResources(snapshot, options) {
  const memory = snapshot?.memory;
  if (!memory || !validBytes(memory.availableRamBytes) || !validBytes(memory.committedBytes) ||
      !validBytes(memory.commitLimitBytes) || !memory.commitLimitBytes)
    throw Error('Missing or invalid Windows memory counters.');

  const commit = balance(Math.max(0, memory.commitLimitBytes - memory.committedBytes),
    options.commitReserve + options.workers * options.workerCommit + options.clients * options.clientCommit);
  const ram = balance(memory.availableRamBytes,
    options.ramReserve + options.workers * options.workerRam + options.clients * options.clientRam);
  const reserves = [options.systemReserve, options.tempReserve, options.testReserve];
  const planned = [options.pagefileGrowth, options.tempWrites, options.testWrites];
  const groups = new Map();
  for (const [index, role] of roles.entries()) {
    const sample = snapshot.volumes?.[role];
    if (!sample || typeof sample.id !== 'string' || !sample.id || typeof sample.drive !== 'string' ||
        !/^(?:[A-Z])?$/i.test(sample.drive) || !validBytes(sample.freeBytes))
      throw Error(`Missing or invalid ${role} volume measurement.`);
    const id = sample.id.toLowerCase();
    const group = groups.get(id) ?? { drive: sample.drive || null, uses: [], freeBytes: sample.freeBytes, reserve: 0, writes: 0 };
    group.uses.push(role);
    group.drive ??= sample.drive || null;
    group.freeBytes = Math.min(group.freeBytes, sample.freeBytes);
    group.reserve = Math.max(group.reserve, reserves[index]);
    group.writes += planned[index];
    groups.set(id, group);
  }
  const volumes = [...groups.values()].map(({ drive, uses, freeBytes, reserve, writes }) => ({
    drive, uses, reserveBytes: reserve, plannedWriteBytes: writes, ...balance(freeBytes, reserve + writes),
  }));

  if (!Array.isArray(snapshot.processes) || snapshot.processes.length !== options.pids.length)
    throw Error('Invalid sample process list.');
  const processes = options.pids.map((pid) => {
    const sample = snapshot.processes.find((item) => item?.pid === pid);
    if (!sample || !['sampled', 'unavailable'].includes(sample.state)) throw Error('Invalid sample process record.');
    const { state, privateBytes, workingSetBytes, peakWorkingSetBytes } = sample;
    if (state === 'unavailable') return { pid, state };
    if (![privateBytes, workingSetBytes, peakWorkingSetBytes].every(validBytes)) throw Error('Invalid sample process counters.');
    return { pid, state, privateBytes, workingSetBytes, peakWorkingSetBytes };
  });

  return {
    fits: [commit, ram, ...volumes].every(({ shortfallBytes }) => shortfallBytes === 0),
    trial: {
      workers: options.workers, clients: options.clients,
      workerCommitBytes: options.workerCommit, workerRamBytes: options.workerRam,
      clientCommitBytes: options.clientCommit, clientRamBytes: options.clientRam,
    },
    memory: { committedBytes: memory.committedBytes, commitLimitBytes: memory.commitLimitBytes, commit, ram },
    volumes, processes,
  };
}

const usage = 'Usage: node harness/native-resources.mjs --test-root PATH [--workers N] [--clients N] [--sample-pid PID] [--require-headroom]';

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage + '\nGiB overrides: ' + [...budgets.keys()].join(' '));
  } else {
    try {
      const options = parseResourceArgs(args);
      const result = assessNativeResources(await sampleWindowsResources(options), options);
      console.log(JSON.stringify(result, null, 2));
      if (options.requireHeadroom && !result.fits) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}
