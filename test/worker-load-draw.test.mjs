import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareWorkerLoadDraw, readWorkerLoadDraw } from '../harness/worker-load-draw.mjs';
import { marker, sourcePath, workerLoadDraw } from '../native/worker-load-draw.mjs';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';
import { marker as offscreen, offscreenSources, workerOffscreen } from '../native/worker-offscreen.mjs';
import { workerPrecache } from '../native/worker-precache.mjs';
import { marker as software, softwareSources, workerSoftware } from '../native/worker-software.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (root, ...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
  { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString('latin1');

test('applies the loading-only bypass to the real pinned offscreen stack', { skip: !existsSync(reference) }, t => {
  const temp = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(temp, 'zonem-worker-load-draw-test-'));
  t.after(() => {
    const path = realpathSync.native(root);
    assert.match(relative(temp, path), /^zonem-worker-load-draw-test-[A-Za-z0-9]+$/);
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  });
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  const paths = [...new Set([...workerSources, ...softwareSources, ...offscreenSources])];
  for (const path of paths) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, git(reference, 'show', `${enginePin}:${path}`).replace(/\r?\n/g, '\r\n'), 'latin1');
  }
  assert.throws(() => workerLoadDraw(reference, { apply: true }), /read-only/);
  assert.throws(() => workerLoadDraw(root), /offscreen worker patch first/);
  workerMode(root, { apply: true });
  workerPrecache(root, { apply: true });
  workerSoftware(root, { apply: true });
  workerOffscreen(root, { apply: true });

  const read = path => readFileSync(join(root, path), 'latin1');
  const before = new Map(paths.map(path => [path, read(path)]));
  assert.deepEqual(workerLoadDraw(root), { applied: false, pin: enginePin, files: [sourcePath] });
  assert.equal(read(sourcePath), before.get(sourcePath));
  const source = join(root, sourcePath), alias = join(root, 'alias.cpp');
  linkSync(source, alias);
  assert.throws(() => workerLoadDraw(root, { apply: true }), /Unsafe/);
  unlinkSync(alias);
  writeFileSync(source, before.get(sourcePath) + '// drift\r\n', 'latin1');
  assert.throws(() => workerLoadDraw(root, { apply: true }), /differs/);
  writeFileSync(source, before.get(sourcePath), 'latin1');
  assert.equal(workerLoadDraw(root, { apply: true }).applied, true);
  for (const path of paths.filter(path => path !== sourcePath)) assert.equal(read(path), before.get(path));
  assert.throws(() => workerLoadDraw(root, { apply: true }), /differs/);

  const after = read(sourcePath);
  assert.doesNotMatch(after, /(?<!\r)\n/);
  const patched = after.replaceAll('\r\n', '\n');
  assert.ok(/IsZoneMWorkerMode\(\) && IsZoneMOffscreenWorker\(\) && IsZoneMWarpWorker\(\) &&\s*GetEnvironmentVariableW\(L"ZONEM_WORKER_LOAD_DRAW", setting, 2\) == 1/.test(patched));
  const loadDraw = patched.slice(patched.indexOf('PROTECT_API void CApplication::LoadDraw()'), patched.indexOf('void CApplication::LoadTitleInt('));
  assert.ok(/if \(g_appLoaded\) return;\s*Device.dwFrame \+= 1;/.test(loadDraw));
  assert.ok(/ll_dwReference > 0;[\s\S]+const bool hasPrecache = Device.dwPrecacheFrame != 0;[\s\S]+&& !hasPrecache/.test(loadDraw));
  assert.ok(/!g_bRendering && !g_dedicated_server && !g_bBenchmark && !g_SASH.IsRunning\(\) && !use_reshade && !ScreenshotPending\(\)/.test(loadDraw));
  assert.ok(/eligible && loadDrawMode == ZoneMLoadDraw::Skip && zoneMLoadDrawCounts.eligibleSubmitted != 0\)\s*\{\s*FPU::m24r\(\);[^\n]+\s*\+\+zoneMLoadDrawCounts.skipped;\s*return;/.test(loadDraw));
  assert.ok(/if \(!Device.Begin\(\)\)[\s\S]+load_draw_internal\(\);\s*Device.End\(\);[\s\S]+if \(eligible\) \+\+zoneMLoadDrawCounts.eligibleSubmitted;/.test(loadDraw));
  assert.ok(/if \(1 == ll_dwReference\)[\s\S]+zoneMLoadDrawCounts = \{\};[\s\S]+g_appLoaded = FALSE;[\s\S]+m_pRender->LoadBegin\(\);/.test(patched));
  assert.ok(/if \(0 == ll_dwReference\)[\s\S]+g_appLoaded = TRUE;[\s\S]+ReportZoneMLoadDraw\(loadDrawMode\);/.test(patched));
});

const event = value => `${offscreen} ${enginePin} ${value}\r\n`;
const plan = (mode, counts, { pid = 7, number = 1 } = {}) => `${marker} ${enginePin} ${pid} ${mode} ${number} ${counts}\r\n`;
const capture = (plans, { width = 640, steady = true } = {}) => `${software} ${enginePin} warp device-created software B100\r\n` +
  event(`target ${width} 360`) + '* [x-ray]: Starting Main Loop\r\n' + event('frame-end') + plans +
  (steady ? '* ZoneM worker: steady-state scene drawing and presentation disabled\r\n' : '') + event('destroyed');

test('compares intact offscreen runs and requires an actual repeated load frame reduction', () => {
  const baseline = capture(plan('control', '7 6 1 0 4 2'));
  const measured = capture(plan('skip', '8 3 0 5 1 2', { pid: 8 }));
  const result = compareWorkerLoadDraw(baseline, measured);
  assert.equal(result.bypassedDeviceAttempts, 5);
  assert.deepEqual(result.skip.plans[0], { calls: 8, submitted: 3, declined: 0, skipped: 5, eligibleSubmitted: 1, precacheProtected: 2 });
  assert.throws(() => compareWorkerLoadDraw(capture(plan('control', '3 3 0 0 1 2')), measured), /No corresponding/);
  assert.throws(() => compareWorkerLoadDraw(baseline, capture(plan('skip', '8 3 0 5 1 2', { pid: 8 }), { width: 880 })), /matching target/);
  assert.throws(() => readWorkerLoadDraw(capture(plan('skip', '8 3 0 5 1 2'), { steady: false }), 'skip'), /ready simulation/);
  assert.throws(() => readWorkerLoadDraw(capture(plan('skip', '8 3 0 5 0 2')), 'skip'), /missing initial/);
  assert.throws(() => readWorkerLoadDraw(capture(plan('skip', '8 3 0 5 1 3')), 'skip'), /Inconsistent/);
  assert.throws(() => readWorkerLoadDraw(capture(plan('control', '8 3 0 5 1 2')), 'control'), /Inconsistent/);
  assert.throws(() => readWorkerLoadDraw(capture(plan('control', '1 1 0 0 1 0', { number: 2 })), 'control'), /Inconsistent/);
  assert.throws(() => readWorkerLoadDraw(capture(plan('control', '1 1 0 0 1 0') + plan('control', '1 1 0 0 1 0', { pid: 9, number: 2 })), 'control'), /mixed/);
});
