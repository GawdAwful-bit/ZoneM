import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(import.meta.url);
const childMode = '--supervised-child';
const report = (message) => console.error(`[supervisor] ${message}`);

function integerOption(value, name, min, max) {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max)
    throw Error(`--${name} must be an integer from ${min} through ${max}.`);
  return Number(value);
}

async function runChild(directory) {
  if (!process.send) throw Error('The internal server entry point requires a supervisor.');
  let app, stopping = false;
  const send = (type) => {
    if (process.connected) process.send({ type }, () => {});
  };
  const shutdown = async () => {
    try {
      await app.stop();
    } catch (error) {
      process.exitCode = 1;
      report(`Server shutdown failed. ${error.message}`);
    }
  };
  function requestStop(notifyServer) {
    if (stopping) return;
    stopping = true;
    send('stopping');
    // A local admin restart can install fresh server handlers in this process.
    if (notifyServer) process.emit('SIGTERM');
    if (app) void shutdown();
  }

  process.on('message', (message) => {
    if (message?.type === 'stop') requestStop(true);
  });
  process.once('disconnect', () => requestStop(true));
  process.on('SIGINT', () => requestStop(false));
  process.on('SIGTERM', () => requestStop(false));
  // The dedicated server can shut down or restart itself through local administration.
  process.channel?.unref();
  try {
    const { run } = await import(pathToFileURL(join(directory, 'server.mjs')).href);
    if (stopping) return;
    app = await run(directory);
    if (stopping) await shutdown();
    else send('ready');
  } catch (error) {
    if (!stopping) {
      send('startup-failed');
      process.exitCode = 1;
      report(`Cannot start server. ${error.message}`);
    }
  }
}

async function supervise(directory, { maxRestarts, backoffMs, stopTimeoutMs }) {
  const cancel = new AbortController();
  let requestChildStop;
  function operatorStop() {
    if (cancel.signal.aborted) return;
    cancel.abort();
    requestChildStop?.();
  }
  process.on('SIGINT', operatorStop);
  process.on('SIGTERM', operatorStop);
  try {
    for (let restarts = 0; !cancel.signal.aborted; restarts++) {
      const child = spawn(process.execPath, [script, childMode, directory], {
        cwd: directory, stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      });
      let ready = false, intentional = false, startupFailed = false, failedToSpawn, timer, forced = false;
      const terminationDeadline = () => {
        timer ??= setTimeout(() => {
          forced = true;
          report('Grace period expired. Terminating the dedicated Node process.');
          child.kill('SIGKILL');
        }, stopTimeoutMs);
      };
      const beginStop = () => {
        intentional = true;
        terminationDeadline();
      };
      requestChildStop = () => {
        beginStop();
        if (child.connected) child.send({ type: 'stop' }, () => {});
      };
      child.on('message', (message) => {
        if (message?.type === 'ready') ready = true;
        if (message?.type === 'startup-failed') {
          startupFailed = true;
          terminationDeadline();
        }
        if (message?.type === 'stopping') beginStop();
      });
      child.on('error', (error) => {
        if (!child.pid) failedToSpawn = error;
        else report(`Dedicated process error. ${error.message}`);
      });
      const { code, signal } = await new Promise((done) => child.once('close', (code, signal) => done({ code, signal })));
      requestChildStop = undefined;
      clearTimeout(timer);

      const failure = code || 1;
      if (intentional || cancel.signal.aborted || signal === 'SIGINT' || signal === 'SIGTERM')
        return forced || (!signal && code !== 0) ? failure : 0;
      if (code === 0) return 0;
      if (failedToSpawn || startupFailed || !ready) {
        report(failedToSpawn ? `Could not launch the dedicated process. ${failedToSpawn.message}`
          : 'Server failed before reporting ready. Check its startup output.');
        return failure;
      }
      if (restarts >= maxRestarts) {
        report('Restart limit reached. Check the server output and restart manually.');
        return failure;
      }
      const wait = Math.min(backoffMs * 2 ** restarts, 30000);
      report(`Server exited (${signal ?? code}). Restart ${restarts + 1} of ${maxRestarts} in ${wait} ms.`);
      try {
        await delay(wait, undefined, { signal: cancel.signal });
      } catch (error) {
        if (!cancel.signal.aborted) throw error;
      }
    }
    return 0;
  } finally {
    process.off('SIGINT', operatorStop);
    process.off('SIGTERM', operatorStop);
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === childMode && args.length === 2) {
    await runChild(args[1]);
  } else {
    try {
      const { values } = parseArgs({
        args,
        options: {
          directory: { type: 'string', default: dirname(script) },
          'max-restarts': { type: 'string', default: '3' },
          'backoff-ms': { type: 'string', default: '1000' },
          'stop-timeout-ms': { type: 'string', default: '45000' },
          help: { type: 'boolean', short: 'h' },
        },
      });
      if (values.help) {
        console.log('Usage: node supervisor.mjs [--directory PATH] [--max-restarts N] [--backoff-ms MS] [--stop-timeout-ms MS]');
      } else {
        process.exitCode = await supervise(resolve(values.directory), {
          maxRestarts: integerOption(values['max-restarts'], 'max-restarts', 0, 20),
          backoffMs: integerOption(values['backoff-ms'], 'backoff-ms', 1, 30000),
          stopTimeoutMs: integerOption(values['stop-timeout-ms'], 'stop-timeout-ms', 1, 300000),
        });
      }
    } catch (error) {
      report(error.message);
      process.exitCode = 1;
    }
  }
}
