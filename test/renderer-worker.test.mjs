import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeRendererLog } from '../harness/renderer-worker.mjs';
import { marker, rendererProbe, rendererSources } from '../native/renderer-worker.mjs';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (root, ...args) => execFileSync('git', ['--no-lazy-fetch', '-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

function checkout(t, crlf = false) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-renderer-worker-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').toString().trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  for (const path of new Set([...rendererSources, ...workerSources])) {
    const source = git(reference, 'show', `${enginePin}:${path}`).toString('latin1').replaceAll('\r\n', '\n');
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), crlf ? source.replaceAll('\n', '\r\n') : source, 'latin1');
  }
  return root;
}

const pinned = { skip: !existsSync(reference) && 'Pinned local reference is unavailable.' };

test('stock probe is read-only by default and applies exact CRLF insertions to the disposable checkout', pinned, (t) => {
  const root = checkout(t, true);
  const files = rendererSources.map((file) => join(root, file));
  const before = files.map((file) => readFileSync(file, 'latin1'));
  assert.equal(rendererProbe(root).applied, false);
  assert.deepEqual(files.map((file) => readFileSync(file, 'latin1')), before);
  assert.equal(rendererProbe(root, { apply: true }).applied, true);
  for (const [i, file] of files.entries()) {
    const after = readFileSync(file, 'latin1');
    assert.match(after, /ZM_RENDERER_PROBE_V1/);
    assert.doesNotMatch(after, /(?<!\r)\n/);
    assert.equal(after.replace(/^([\t ]*)if \(g_pGameLevel && g_pGameLevel->bReady && !dwPrecacheFrame\)\r\n(?=\1\{\r\n\1    static const bool reported)/gm, '')
      .replace(/^([\t ]*)\{\r\n\1    static const bool (?:reported|enabled) = \[\] \{\r\n[\s\S]*?^\1\}\r\n/gm, ''), before[i]);
  }
  assert.throws(() => rendererProbe(root, { apply: true }), /differs/);
  assert.throws(() => rendererProbe(reference, { apply: true }), /read-only/);
});

test('worker probe composes with the full hidden worker patch and refuses drift and hard links', pinned, (t) => {
  const root = checkout(t);
  assert.throws(() => rendererProbe(root, { variant: 'worker' }), /Apply the existing/);
  workerMode(root, { apply: true });
  const first = join(root, rendererSources[0]);
  const before = readFileSync(first);
  const path = join(root, 'src/Layers/xrRenderDX10/dx10HW.cpp');
  const source = readFileSync(path);
  writeFileSync(path, Buffer.concat([source, Buffer.from('\n// drift')]));
  const options = { variant: 'worker', apply: true };
  assert.throws(() => rendererProbe(root, options), /differs/);
  assert.deepEqual(readFileSync(first), before);
  writeFileSync(path, source);
  const alias = join(root, 'alias');
  linkSync(path, alias);
  assert.throws(() => rendererProbe(root, options), /Unsafe renderer source/);
  assert.deepEqual(readFileSync(first), before);
  rmSync(alias);
  rendererProbe(root, options);
  assert.match(readFileSync(join(root, 'src/xrEngine/device.cpp'), 'latin1'),
    /skipWorkerRender[\s\S]+ZM_RENDERER_PROBE_V1 worker-steady-skip[\s\S]+steady-state scene drawing/);
  assert.match(readFileSync(first, 'latin1'), new RegExp(`ZM_RENDERER_PROBE_V1 begin worker ${enginePin}`));
});

const sample = (variant, events) => [
  'Monolith uninstrumented log line',
  `[16:20:35.002] ${marker} begin ${variant} ${enginePin}`,
  ...events.map((event) => `${marker} ${event}`),
  '',
].join('\r\n');

test('log evidence distinguishes the capability probe, level setup and worker skip', () => {
  const capture = sample('worker', ['main-window-create', 'capability-device-and-chain', 'hardware-device-create',
    'hwnd-swap-chain-create', 'loop-enter', 'level-collision-load', 'level-render-load', 'level-render-ready',
    'present-submit', 'frame-update', 'worker-steady-skip', 'level-render-load', 'level-render-ready',
    'loop-return', 'device-destroy-return']);
  const report = analyzeRendererLog(capture);
  assert.equal(report.complete, true);
  assert.equal(report.variant, 'worker');
  assert.deepEqual(report.levels, { loadAttempts: 2, ready: 2 });
  assert.ok(report.observed.includes('hardware-device-create'));
  assert.ok(report.observed.includes('worker-steady-skip'));
  assert.ok(report.unobserved.includes('steady-render-dispatch'));
  assert.deepEqual(report.events[0], { event: 'begin', line: 2 });
  assert.equal(analyzeRendererLog(sample('stock', ['loop-enter'])).complete, false);
  assert.throws(() => analyzeRendererLog(capture + capture), /multiple probe sessions/);
  assert.throws(() => analyzeRendererLog(capture.replace(enginePin, '0'.repeat(40))), /Invalid pin/);
  assert.throws(() => analyzeRendererLog(sample('stock', ['worker-steady-skip'])), /Unexpected/);
  assert.throws(() => analyzeRendererLog(sample('stock', ['future-message'])), /Unknown/);
  assert.throws(() => analyzeRendererLog(sample('stock', ['present-submit', 'present-submit'])), /Duplicate/);
  assert.throws(() => analyzeRendererLog('No instrumentation.'), /No renderer probe start/);
});

test('CLI distinguishes incomplete capture from malformed input', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-renderer-log-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'engine.log');
  const cli = fileURLToPath(new URL('../harness/renderer-worker.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, [cli, path, '--require-complete'], { encoding: 'utf8' });
  writeFileSync(path, sample('stock', ['loop-enter']));
  const partial = run();
  assert.equal(partial.status, 1, partial.stderr);
  assert.equal(JSON.parse(partial.stdout).complete, false);
  writeFileSync(path, sample('stock', ['loop-enter', 'frame-update', 'loop-return', 'device-destroy-return']));
  assert.equal(run().status, 0);
  writeFileSync(path, 'unrelated');
  assert.equal(run().status, 2);
});
