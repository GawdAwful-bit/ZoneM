import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const supervisor = fileURLToPath(new URL('../dedicated/supervisor.mjs', import.meta.url));

function fixture(t, runBody) {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-supervisor-'));
  const marker = join(directory, 'operator-stop');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'server.mjs'), `
    import { appendFileSync, writeFileSync } from 'node:fs';
    export async function run(directory) {
      if (directory !== process.cwd()) throw Error('Incorrect working directory');
      appendFileSync('starts.txt', 'start\\n');
      ${runBody}
    }
  `);
  // Send a console-style signal from within the supervisor to test Ctrl+C on Windows too.
  const preload = join(directory, 'preload.mjs');
  writeFileSync(preload, `
    import { existsSync } from 'node:fs';
    const timer = setInterval(() => {
      if (!existsSync(${JSON.stringify(marker)})) return;
      clearInterval(timer);
      process.emit('SIGINT');
    }, 10);
    timer.unref();
  `);
  return { directory, marker, preload };
}

async function runSupervisor(t, runBody, { args = [], stopAt } = {}) {
  const { directory, marker, preload } = fixture(t, runBody);
  const child = spawn(process.execPath, [
    '--import', pathToFileURL(preload).href, supervisor, '--directory', directory, '--backoff-ms', '10', ...args,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let stopSent = false;
  const collect = (chunk) => {
    output += chunk.toString();
    if (stopAt?.test(output) && !stopSent) {
      stopSent = true;
      writeFileSync(marker, '');
    }
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  let code, signal;
  try {
    [code, signal] = await once(child, 'close');
  } finally {
    clearTimeout(timer);
  }
  assert.equal(signal, null, output);
  const starts = join(directory, 'starts.txt');
  return { code, output, starts: existsSync(starts) ? readFileSync(starts, 'utf8').trim().split('\n').length : 0, directory };
}

test('supervisor retries ready crashes with exponential backoff and stops at the budget', async (t) => {
  const result = await runSupervisor(t, `
    setTimeout(() => process.exit(23), 30);
    return { stop() {} };
  `, { args: ['--max-restarts', '2'] });
  assert.equal(result.code, 23, result.output);
  assert.equal(result.starts, 3);
  assert.match(result.output, /Restart 1 of 2 in 10 ms/);
  assert.match(result.output, /Restart 2 of 2 in 20 ms/);
  assert.match(result.output, /Restart limit reached/);
});

test('supervisor stops on misconfiguration before readiness and bounds leaked startup handles', async (t) => {
  const result = await runSupervisor(t, `
    setInterval(() => {}, 1000);
    throw Error('Invalid test configuration');
  `, { args: ['--stop-timeout-ms', '50'] });
  assert.equal(result.code, 1, result.output);
  assert.equal(result.starts, 1);
  assert.match(result.output, /Invalid test configuration/);
  assert.match(result.output, /Grace period expired/);
  assert.match(result.output, /failed before reporting ready/);
});

test('a clean exit is final and the IPC channel does not keep the server alive', async (t) => {
  const result = await runSupervisor(t, `
    setTimeout(() => {}, 30);
    return { stop() {} };
  `);
  assert.equal(result.code, 0, result.output);
  assert.equal(result.starts, 1);
  assert.doesNotMatch(result.output, /Restart /);
});

test('operator Ctrl+C calls the child shutdown over IPC and never restarts a shutdown error', async (t) => {
  const result = await runSupervisor(t, `
    const timer = setInterval(() => {}, 1000);
    console.log('Fixture running');
    return { async stop() {
      writeFileSync('stopped.txt', 'clean path reached');
      clearInterval(timer);
      throw Error('Fixture shutdown failure');
    } };
  `, { stopAt: /Fixture running/ });
  assert.equal(result.code, 1, result.output);
  assert.equal(result.starts, 1);
  assert.equal(readFileSync(join(result.directory, 'stopped.txt'), 'utf8'), 'clean path reached');
  assert.match(result.output, /Fixture shutdown failure/);
  assert.doesNotMatch(result.output, /Restart /);
});

test('operator Ctrl+C cancels a pending restart', async (t) => {
  const result = await runSupervisor(t, `
    setTimeout(() => process.exit(23), 30);
    return { stop() {} };
  `, { args: ['--backoff-ms', '1500'], stopAt: /Restart 1 of 3 in 1500 ms/ });
  assert.equal(result.code, 0, result.output);
  assert.equal(result.starts, 1);
});

test('IPC shutdown reaches the active signal handler after an in-process restart', async (t) => {
  const result = await runSupervisor(t, `
    const timer = setInterval(() => {}, 1000);
    setTimeout(() => {
      process.once('SIGTERM', () => {
        writeFileSync('stopped.txt', 'replacement stopped');
        clearInterval(timer);
      });
      console.log('Replacement running');
    }, 30);
    return { stop() {} };
  `, { stopAt: /Replacement running/ });
  assert.equal(result.code, 0, result.output);
  assert.equal(result.starts, 1);
  assert.equal(readFileSync(join(result.directory, 'stopped.txt'), 'utf8'), 'replacement stopped');
});

test('operator Ctrl+C stops an unresponsive child after the grace period without restarting it', async (t) => {
  const result = await runSupervisor(t, `
    setInterval(() => {}, 1000);
    console.log('Fixture running');
    return { stop: () => new Promise(() => {}) };
  `, { args: ['--stop-timeout-ms', '50'], stopAt: /Fixture running/ });
  assert.equal(result.code, 1, result.output);
  assert.equal(result.starts, 1);
  assert.match(result.output, /Grace period expired/);
  assert.doesNotMatch(result.output, /Restart /);
});
