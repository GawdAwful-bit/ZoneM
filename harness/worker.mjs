// Verify the ordinary packaged server startup path with an isolated game.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPopulation } from '../src/population.mjs';

const [source, game] = process.argv.slice(2);
if (!source || !game) throw Error('Usage: node harness/worker.mjs <server package> <disposable worker>');
const worker = realpathSync(game);
if (/[\r\n]/.test(worker)) throw Error('Invalid worker path');
const root = mkdtempSync(join(tmpdir(), 'zonem-worker-'));
try {
  for (const name of ['server.mjs', 'server.cfg.example', 'worker.mjs', 'controller.mjs',
    'zonem_host.script', 'src', 'modules', 'master', 'certificate.mjs', 'provision.mjs'])
    cpSync(join(source, name), join(root, name), { recursive: true });
  const cfg = readFileSync(join(root, 'server.cfg.example'), 'utf8');
  writeFileSync(join(root, 'server.cfg'), cfg.replace(/^simulationGame=.*$/m, () => 'simulationGame=' + worker));
  const load = (file) => import(pathToFileURL(join(root, file)).href);
  const { run, loadConfig } = await load('server.mjs');
  const { provision } = await load('provision.mjs');
  provision(root, { name:'Worker test', host:'127.0.0.1', bind:'127.0.0.1', players:'alpha,bravo', port:'25451' });
  assert.equal(loadConfig(root).simulationGame, worker);
  const host = await run(root);
  try {
    const population = createPopulation();
    const file = join(worker, 'appdata/zonem/population-out.txt');
    const end = Date.now() + 90000;
    let frames = 0;
    while (frames < 3 && Date.now() < end) {
      await sleep(250);
      if (!existsSync(file)) continue;
      const data = readFileSync(file, 'utf8');
      if (population.ingest(data, performance.now()) && data.includes(' m ') && data.includes(' s ')) frames++;
    }
    assert.equal(frames, 3, 'Expected advancing host snapshots with stalkers and mutants');
    assert.equal(host.server.stats().online, 0);
  } finally {
    await host.stop();
  }
  assert.equal(existsSync(join(worker, '.zonem-host.lock')), false);
  console.log('PASS configured worker advanced with zero players and stopped with the server');
} finally {
  rmSync(root, { recursive:true, force:true, maxRetries:3 });
}
