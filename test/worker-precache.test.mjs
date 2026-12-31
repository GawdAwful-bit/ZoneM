import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeWorkerPrecache, compareWorkerPrecacheLogs } from '../harness/worker-precache.mjs';
import { marker, sourcePath, workerPrecache } from '../native/worker-precache.mjs';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (root, ...args) => execFileSync('git', ['--no-lazy-fetch', '-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

function directory(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-worker-precache-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test('the pinned worker keeps the initial ready draw, one tick per frame and the final stock End', {
  skip: !existsSync(reference) && 'Pinned local reference is unavailable.',
}, (t) => {
  const root = directory(t);
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').toString().trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  for (const file of workerSources) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    const original = git(reference, 'show', `${enginePin}:${file}`).toString('latin1');
    writeFileSync(path, original.replace(/\r?\n/g, '\r\n'), 'latin1');
  }

  const path = join(root, sourcePath);
  assert.throws(() => workerPrecache(root, { apply: true }), /Apply the existing/);
  workerMode(root, { apply: true });
  const before = readFileSync(path, 'latin1');
  const otherSources = workerSources.filter((file) => file !== sourcePath);
  const unchanged = otherSources.map((file) => readFileSync(join(root, file)));
  assert.throws(() => workerPrecache(reference, { apply: true }), /read-only/);
  assert.equal(workerPrecache(root).applied, false);
  assert.equal(readFileSync(path, 'latin1'), before);
  writeFileSync(path, before + '\r\n// local edit', 'latin1');
  assert.throws(() => workerPrecache(root, { apply: true }), /differs/);
  assert.ok(readFileSync(path, 'latin1').endsWith('// local edit'));
  writeFileSync(path, before, 'latin1');
  const alias = join(root, 'linked-source');
  linkSync(path, alias);
  assert.throws(() => workerPrecache(root, { apply: true }), /Unsafe/);
  rmSync(alias);

  assert.equal(workerPrecache(root, { apply: true }).applied, true);
  const applied = readFileSync(path, 'latin1');
  assert.doesNotMatch(applied, /(?<!\r)\n/);
  const code = applied.replaceAll('\r\n', '\n');
  assert.match(code, /IsZoneMWorkerMode\(\) && GetEnvironmentVariableW\(L"ZONEM_WORKER_PRECACHE", setting, 2\) == 1/);
  assert.match(code, /pApp->LoadDraw\(\);\s+return;/);
  assert.match(code, /FrameMove\(\);[\s\S]+mView.build_camera_dir\(vCameraPosition, vCameraDirection, vCameraTop\);[\s\S]+return b_is_Active && g_appLoaded && g_pGameLevel && g_pGameLevel->bReady &&\s+g_loading_events.empty\(\) && !Paused\(\) && !IsMainMenuActive\(\);/);
  assert.match(code, /zoneMPrecacheDrewReadyFrame && dwPrecacheFrame > 1 && !g_bRendering && readyPrecache\(\)/);
  assert.match(code, /if \(!skipWorkerRender && !bypassPrecacheFrame && b_is_Active && Begin\(\)\)[\s\S]+seqRender\.Process\(rp_Render\);[\s\S]+End\(\);\s+if \(readyDevicePrecache && zoneMPrecachePlan == devicePrecachePlan\)\s+zoneMPrecacheDrewReadyFrame = true;/);
  assert.match(code, /secondary_tasks\.wait\(\);\s+}[\s\S]+OnFrameSkipped\(\);[\s\S]+if \(bypassPrecacheFrame && zoneMPrecachePlan == precachePlanAtFrame &&\s+dwPrecacheFrame == precacheAtFrame && !g_bRendering && readyPrecache\(\)\)\s+{\s+AdvancePrecacheCountdown\(dwPrecacheFrame\);/);
  const end = code.slice(code.indexOf('void CRenderDevice::End(void)'), code.indexOf('void CRenderDevice::PreCache('));
  assert.match(end, /AdvancePrecacheCountdown\(dwPrecacheFrame\);[\s\S]+if \(!dwPrecacheFrame\)[\s\S]+updateGamma\(\)[\s\S]+precache_light\.destroy\(\)[\s\S]+Sound->set_master_volume\(1.f\)[\s\S]+ResourcesDestroyNecessaryTextures\(\)[\s\S]+Memory\.mem_compact\(\)[\s\S]+m_pRender->End\(\);/);
  assert.match(code, /void AdvancePrecacheCountdown\(u32& remaining\)\s+{\s+::Sound->set_master_volume\(0.f\);\s+--remaining;/);
  assert.match(code, /if \(bypassPrecacheFrame\)\s+std::this_thread::sleep_until\(workerFrameStart \+ std::chrono::milliseconds\(16\)\);/);
  assert.deepEqual(otherSources.map((file) => readFileSync(join(root, file))), unchanged);
  assert.throws(() => workerPrecache(root, { apply: true }), /differs/);
});

const record = (mode, event, plan, frame, before, after) =>
  `[12:00:04.662] ${marker} ${enginePin} ${mode} ${event} ${plan} ${frame} ${before} ${after}\r\n`;
const steady = '* [12:00:05.226]  ZoneM worker: steady-state scene drawing and presentation disabled\r\n';
function session(mode, middle, finish = true) {
  return record(mode, 'plan', 1, 0, 0, 0) + record(mode, 'plan', 2, 1, 0, 3) +
    record(mode, 'device', 2, 2, 3, 2) + record(mode, middle, 2, 3, 2, 1) +
    (finish ? record(mode, 'device', 2, 4, 1, 0) + steady : '');
}

test('verifies completed matching plans and refuses first, final or repeated CPU ticks', () => {
  const control = session('control', 'device');
  const bypass = session('bypass', 'cpu');
  const report = compareWorkerPrecacheLogs(control, bypass);
  assert.equal(report.verified, true);
  assert.equal(report.bypassedDeviceTicks, 1);
  assert.deepEqual(report.comparedPlans, [{ id: 2, requested: 3, device: 2, cpu: 1 }]);
  assert.equal(compareWorkerPrecacheLogs(control, session('bypass', 'cpu', false)).verified, false);
  assert.equal(compareWorkerPrecacheLogs(control, session('bypass', 'device')).verified, false);
  assert.throws(() => analyzeWorkerPrecache(bypass.replace('device 2 2 3 2', 'cpu 2 2 3 2')), /allowed middle/);
  assert.throws(() => analyzeWorkerPrecache(bypass.replace('device 2 4 1 0', 'cpu 2 4 1 0')), /allowed middle/);
  assert.throws(() => analyzeWorkerPrecache(bypass.replace('cpu 2 3 2 1', 'cpu 2 2 2 1')), /allowed middle/);
  assert.throws(() => analyzeWorkerPrecache(control.replace('device 2 3 2 1', 'cpu 2 3 2 1')), /allowed middle/);
  assert.throws(() => analyzeWorkerPrecache(bypass + bypass), /Discontinuous/);
  const replaced = analyzeWorkerPrecache(session('bypass', 'cpu', false) + record('bypass', 'plan', 3, 4, 1, 20));
  assert.equal(replaced.plans[1].replaced, true);
});

test('the offline CLI distinguishes unverified and malformed captures', (t) => {
  const root = directory(t);
  const control = join(root, 'control.log');
  const bypass = join(root, 'bypass.log');
  writeFileSync(control, session('control', 'device'));
  writeFileSync(bypass, session('bypass', 'cpu'));
  const cli = fileURLToPath(new URL('../harness/worker-precache.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, [cli, control, bypass, '--require-verified'], { encoding: 'utf8' });
  assert.equal(run().status, 0);
  writeFileSync(bypass, session('bypass', 'cpu', false));
  assert.equal(run().status, 1);
  writeFileSync(bypass, 'unrelated');
  assert.equal(run().status, 2);
});
