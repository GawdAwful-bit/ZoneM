import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeRendererSkip } from '../harness/renderer-skip.mjs';
import { counters, marker, rendererSkip } from '../native/renderer-skip.mjs';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (root, ...args) => execFileSync('git', ['--no-lazy-fetch', '-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

function checkout(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-renderer-skip-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').toString().trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  for (const file of workerSources) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    const source = git(reference, 'show', `${enginePin}:${file}`).toString('latin1').replace(/\r?\n/g, '\r\n');
    writeFileSync(path, source, 'latin1');
  }
  return root;
}

test('pinned transformer retains the normal frame, loading, precache and task boundaries', {
  skip: !existsSync(reference) && 'Pinned local reference is unavailable.',
}, (t) => {
  const root = checkout(t);
  const device = join(root, 'src/xrEngine/device.cpp');
  assert.throws(() => rendererSkip(root, { apply: true }), /Apply the existing/);
  workerMode(root, { apply: true });
  const before = readFileSync(device, 'latin1');
  assert.equal(rendererSkip(root).applied, false);
  assert.equal(readFileSync(device, 'latin1'), before);
  assert.throws(() => rendererSkip(reference, { apply: true }), /read-only/);
  writeFileSync(device, before + '\r\n// drift', 'latin1');
  assert.throws(() => rendererSkip(root, { apply: true }), /differs/);
  assert.ok(readFileSync(device, 'latin1').endsWith('// drift'));
  writeFileSync(device, before, 'latin1');
  const alias = join(root, 'alias');
  linkSync(device, alias);
  assert.throws(() => rendererSkip(root, { apply: true }), /Unsafe/);
  rmSync(alias);
  assert.equal(rendererSkip(root, { apply: true }).applied, true);
  const applied = readFileSync(device, 'latin1');
  assert.doesNotMatch(applied, /(?<!\r)\n/);
  const code = applied.replaceAll('\r\n', '\n');
  assert.match(code, /IsZoneMWorkerMode\(\) && GetEnvironmentVariableW\(L"ZONEM_RENDERER_SKIP", value, 2\) == 1/);
  assert.match(code, /skipWorkerRender = !measureRender && workerSteady/);
  assert.match(code, /g_loading_events\.front\(\)\(\)[\s\S]+pApp->LoadDraw\(\);\n\t\tif \(measureRender\) \+\+zoneMRendererCounters\.loadPumps;\n\t\treturn;/);
  assert.match(code, /dwPrecacheFrame--;[\s\S]*if \(!dwPrecacheFrame\)[\s\S]*ResourcesDestroyNecessaryTextures\(\)[\s\S]*\+\+zoneMRendererCounters\.precacheCompletions;[\s\S]*m_pRender->End\(\)/);
  assert.match(code, /FrameMove\(\);[\s\S]*secondary_tasks\.run\(&XRay::Engine::GameThread\);[\s\S]*if \(!skipWorkerRender && b_is_Active && Begin\(\)\)/);
  assert.match(code, /const bool steadyDispatch = experimentalSteady && g_pGameLevel && g_pGameLevel->bReady &&\s*!dwPrecacheFrame && g_loading_events.empty\(\) && !Device.Paused\(\) && !IsMainMenuActive\(\);/);
  assert.match(code, /\+\+zoneMRendererCounters\.steadySkips;\s*frame_skipped = true;\s*}\s*else\s*{[\s\S]*seqRender\.Process\(rp_Render\);[\s\S]*Statistic->Show\(\);\s*}\s*}\s*End\(\);/);
  assert.match(code, /PROF_EVENT\("secondary_tasks.wait"[^\n]+\n\s*secondary_tasks\.wait\(\);\s*}[\s\S]*OnFrameSkipped\(\);[\s\S]*ReportZoneMRendererSkip\(renderExperiment, "sample"\);/);
  assert.equal((code.match(/seqRender\.Process\(rp_Render\);/g) ?? []).length, 1);
  assert.throws(() => rendererSkip(root, { apply: true }), /differs/);
});

function record(mode, phase, values = {}) {
  return `${marker} ${enginePin} ${mode} ${phase} ${counters.map((name) => values[name] ?? 0).join(' ')}\r\n`;
}

const first = {
  updates: 120, joins: 120, begins: 120, ends: 120, dispatches: 30, steadySkips: 90,
  precacheTicks: 15, precacheCompletions: 1, loadPumps: 10,
};
const later = { ...first, updates: 240, joins: 240, begins: 240, ends: 240, steadySkips: 210 };

test('log verifier separates sample, completion, loading and scene evidence', () => {
  const prefix = '[10:30:00.000] ' + record('skip', 'start') + record('skip', 'sample', first);
  const complete = prefix + record('skip', 'sample', later) + record('skip', 'finish', later);
  const report = analyzeRendererSkip(complete);
  assert.deepEqual(report.counts, { ...later, steadyDraws: 0 });
  assert.equal(report.verified, true);
  assert.equal(report.samples, 2);
  assert.equal(analyzeRendererSkip(prefix).finished, false);
  assert.equal(analyzeRendererSkip(prefix + record('skip', 'finish', first)).verified, false);
  const observed = { ...later, steadySkips: 0, steadyDraws: 210, dispatches: 240 };
  const observedFirst = { ...first, steadySkips: 0, steadyDraws: 90, dispatches: 120 };
  assert.equal(analyzeRendererSkip(record('observe', 'start') + record('observe', 'sample', observedFirst) +
    record('observe', 'sample', observed) + record('observe', 'finish', observed)).verified, true);
  assert.throws(() => analyzeRendererSkip(complete + complete), /single/);
  assert.throws(() => analyzeRendererSkip(prefix + record('skip', 'finish', { ...later, ends: 239 })), /contradict/);
  assert.throws(() => analyzeRendererSkip(prefix + record('skip', 'finish', { ...later, steadyDraws: 1 })), /contradict/);
  assert.throws(() => analyzeRendererSkip(prefix + record('skip', 'finish', later)), /missing frame samples/);
  assert.throws(() => analyzeRendererSkip(prefix + record('skip', 'sample', { ...first, loadPumps: 0 })), /backwards/);
  assert.throws(() => analyzeRendererSkip(prefix + record('skip', 'sample', { ...first })), /boundary/);
  assert.throws(() => analyzeRendererSkip(prefix.replace(enginePin, 'unknown')), /Invalid/);
  assert.throws(() => analyzeRendererSkip('Normal engine text'), /No renderer skip/);
});

test('CLI can gate a valid but unverified capture', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-renderer-skip-log-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'worker.log');
  writeFileSync(file, record('skip', 'start'));
  const cli = fileURLToPath(new URL('../harness/renderer-skip.mjs', import.meta.url));
  const run = (...flags) => spawnSync(process.execPath, [cli, file, ...flags], { encoding: 'utf8' });
  assert.equal(run().status, 0);
  assert.equal(run('--require-verified').status, 1);
  writeFileSync(file, 'unrelated');
  assert.equal(run('--require-verified').status, 2);
});
