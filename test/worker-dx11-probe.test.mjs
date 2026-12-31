import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeWorkerDx11Log, compareWorkerDx11Logs } from '../harness/worker-dx11-probe.mjs';
import { marker, sourcePath, workerDx11Probe } from '../native/worker-dx11-probe.mjs';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (root, ...args) => execFileSync('git', ['--no-lazy-fetch', '-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

function directory(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-worker-dx11-probe-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test('preflights the pinned worker and changes only the R4 renderer-list capability call', {
  skip: !existsSync(reference) && 'Pinned local reference is unavailable.',
}, (t) => {
  const root = directory(t);
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').toString().trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  for (const file of [...workerSources, sourcePath]) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    const original = git(reference, 'show', `${enginePin}:${file}`).toString('latin1');
    writeFileSync(path, original.replace(/\r?\n/g, '\r\n'), 'latin1');
  }

  const path = join(root, sourcePath);
  assert.throws(() => workerDx11Probe(root, { apply: true }), /Apply the existing/);
  workerMode(root, { apply: true });
  const before = readFileSync(path, 'latin1');
  const workerFiles = workerSources.map((file) => readFileSync(join(root, file)));
  assert.throws(() => workerDx11Probe(reference, { apply: true }), /read-only/);
  assert.equal(workerDx11Probe(root).status, 'ready');
  assert.equal(readFileSync(path, 'latin1'), before);
  writeFileSync(path, before + '\r\n// local edit', 'latin1');
  assert.throws(() => workerDx11Probe(root, { apply: true }), /differs/);
  assert.ok(readFileSync(path, 'latin1').endsWith('// local edit'));
  writeFileSync(path, before, 'latin1');
  const alias = join(root, 'linked-source');
  linkSync(path, alias);
  assert.throws(() => workerDx11Probe(root, { apply: true }), /Unsafe/);
  rmSync(alias);

  assert.equal(workerDx11Probe(root, { apply: true }).status, 'applied');
  const applied = readFileSync(path, 'latin1');
  assert.doesNotMatch(applied, /(?<!\r)\n/);
  const start = applied.indexOf('            wchar_t setting[2]');
  const after = applied.indexOf('            //FreeLibrary(hRender);', start);
  assert.ok(start > applied.indexOf('void CEngineAPI::CreateRendererList()') && after > start);
  const block = applied.slice(start, after);
  assert.match(block, /IsZoneMWorkerMode\(\) &&\s+GetEnvironmentVariableW\(L"ZONEM_WORKER_DX11_PROBE", setting, 2\) == 1/);
  assert.match(block, /if \(deferProbe\)\s*{\s*\/\/[^\r\n]+\s+bSupports_r4 = true;\s*Log\("[^"\r\n]+ bypass 0 0 deferred"\);\s*}\s*else if \(workerExperiment\)/);
  assert.match(block, /bSupports_r4 = test_dx11_rendering\(\);\s+Msg\("[^"\r\n]+ control 1 %llu %s"/);
  assert.match(block, /else\s+bSupports_r4 = test_dx11_rendering\(\);\s*$/);
  assert.equal(applied.slice(0, start) + '            bSupports_r4 = test_dx11_rendering();\r\n' + applied.slice(after), before);
  assert.deepEqual(workerSources.map((file) => readFileSync(join(root, file))), workerFiles);
  assert.equal(workerDx11Probe(root, { apply: true }).status, 'already-applied');
});

const control = `[15:20:01.049] ${marker} ${enginePin} control 1 36 passed\r\n`;
const bypass = `${marker} ${enginePin} bypass 0 0 deferred\n`;
const boot = '* [15:20:01.245]  [x-ray]: Starting Main Loop\r\n' +
  '* [x-ray]: Handled Necessary Textures Destruction\r\n' +
  '* [15:20:04.232]  ZoneM worker: steady-state scene drawing and presentation disabled\r\n';

test('compares the capability call separately from native startup milestones', () => {
  const report = compareWorkerDx11Logs(control + boot, bypass + boot);
  assert.equal(report.verified, true);
  assert.equal(report.capabilityProbeCallsRemoved, 1);
  assert.equal(report.controlTestElapsedMs, 36);
  assert.equal(report.bypass.result, 'deferred');
  assert.equal(compareWorkerDx11Logs(control + boot, bypass).verified, false);
  assert.equal(compareWorkerDx11Logs(control + boot, bypass + boot.replace('Handled Necessary Textures Destruction', 'other')).verified, false);
  assert.equal(compareWorkerDx11Logs(control.replace('passed', 'failed'), bypass + boot).verified, false);
  assert.throws(() => compareWorkerDx11Logs(bypass + boot, control + boot), /in that order/);
  assert.throws(() => analyzeWorkerDx11Log(bypass + bypass + boot), /one worker DX11/);
  assert.throws(() => analyzeWorkerDx11Log(bypass.replace('0 0 deferred', '1 0 deferred')), /Invalid/);
  assert.throws(() => analyzeWorkerDx11Log(control.replace(enginePin, 'wrong')), /Invalid/);
  assert.throws(() => analyzeWorkerDx11Log(boot + bypass), /single capability/);
});

test('offline CLI gates complete experiment evidence without launching any process beyond the parser', (t) => {
  const root = directory(t);
  const a = join(root, 'control.log');
  const b = join(root, 'bypass.log');
  writeFileSync(a, control + boot);
  writeFileSync(b, bypass + boot);
  const cli = fileURLToPath(new URL('../harness/worker-dx11-probe.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, [cli, a, b, '--require-verified'], { encoding: 'utf8' });
  assert.equal(run().status, 0);
  writeFileSync(b, bypass);
  assert.equal(run().status, 1);
  writeFileSync(b, 'not a worker log');
  assert.equal(run().status, 2);
});
