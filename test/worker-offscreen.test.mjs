import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeWorkerOffscreen } from '../harness/worker-offscreen.mjs';
import { workerDx11Probe } from '../native/worker-dx11-probe.mjs';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';
import { marker, offscreenSources, workerOffscreen } from '../native/worker-offscreen.mjs';
import { workerPrecache } from '../native/worker-precache.mjs';
import { marker as softwareMarker, softwareSources, workerSoftware } from '../native/worker-software.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
import { tmpdir } from 'node:os';
const scratch = tmpdir();
const git = (root, ...args) => execFileSync('git', ['--no-lazy-fetch', '-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

test('offscreen applies last and preserves the complete software and precache stack outside its six sources', {
  skip: (!existsSync(reference) || !existsSync(scratch)) && 'Local pin or temporary directory is unavailable.',
}, (t) => {
  const parent = realpathSync.native(scratch);
  const root = mkdtempSync(join(parent, 'zonem-offscreen-test-'));
  t.after(() => {
    const location = realpathSync.native(root);
    assert.match(relative(parent, location), /^zonem-offscreen-test-[A-Za-z0-9]+$/);
    rmSync(location, { recursive: true, force: true, maxRetries: 3 });
  });
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').toString().trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  const paths = [...new Set([...workerSources, ...softwareSources, ...offscreenSources, 'src/xrEngine/EngineAPI.cpp'])];
  for (const file of paths) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    const original = git(reference, 'show', `${enginePin}:${file}`).toString('latin1');
    writeFileSync(path, original.replace(/\r?\n/g, '\r\n'), 'latin1');
  }
  assert.throws(() => workerOffscreen(root, { apply: true }), /software patch first/);
  assert.throws(() => workerOffscreen(reference, { apply: true }), /read-only/);
  workerMode(root, { apply: true });
  workerDx11Probe(root, { apply: true });
  workerPrecache(root, { apply: true });
  workerSoftware(root, { apply: true });
  const before = new Map(paths.map((path) => [path, readFileSync(join(root, path), 'latin1')]));
  assert.equal(workerOffscreen(root).applied, false);
  const last = offscreenSources.at(-1);
  writeFileSync(join(root, last), before.get(last) + '\r\n// drift', 'latin1');
  assert.throws(() => workerOffscreen(root, { apply: true }), /differs/);
  assert.equal(readFileSync(join(root, offscreenSources[0]), 'latin1'), before.get(offscreenSources[0]));
  writeFileSync(join(root, last), before.get(last), 'latin1');
  const alias = join(root, 'alias');
  linkSync(join(root, last), alias);
  assert.throws(() => workerOffscreen(root, { apply: true }), /Unsafe/);
  rmSync(alias);
  assert.equal(workerOffscreen(root, { apply: true }).applied, true);
  for (const path of paths.filter((file) => !offscreenSources.includes(file)))
    assert.equal(readFileSync(join(root, path), 'latin1'), before.get(path));
  const [hw, probe, backend, bus, render, combine] = offscreenSources.map((file) => {
    const source = readFileSync(join(root, file), 'latin1');
    assert.doesNotMatch(source, /(?<!\r)\n/);
    return source.replaceAll('\r\n', '\n');
  });
  assert.match(hw, /IsZoneMWorkerMode\(\) && GetEnvironmentVariableW\(L"ZONEM_WORKER_OFFSCREEN", setting, 2\) == 1 && setting\[0\] == L'1'/);
  assert.match(hw, /if \(offscreen\) RequireZoneMOffscreen\(warp \? S_OK : E_INVALIDARG, "warp-required"\);[\s\S]+CreateD3D\(\)/);
  assert.match(hw, /if \(offscreen\)\s+RequireZoneMOffscreen\(!m_pSwapChain \? S_OK : E_FAIL, "unexpected-swapchain"\);\s+else if \(warp\)\s+{\s+RequireZoneMSoftware\(m_pFactory->CreateSwapChainForHwnd/);
  assert.match(hw, /if \(!IsZoneMOffscreenWorker\(\)\)\s+{\s+const HRESULT resized = m_pSwapChain->ResizeBuffers/);
  assert.match(hw, /if \(m_pSwapChain && !is_windowed\) \{\s+m_pSwapChain->SetFullscreenState/);
  assert.match(hw, /IsZoneMOffscreenWorker\(\) && IsZoneMWarpWorker\(\) &&\s+GetEnvironmentVariableW\(L"ZONEM_WORKER_SMALL_SURFACE"/);
  assert.match(hw, /ZoneMCompactSurface\(rect\) \|\| \(GetClientRect\(_hw->m_hWnd/);
  assert.match(hw, /CHW::selectResolution[\s\S]+ZoneMCompactSurface\(compact\)[\s\S]+small-surface"\);\s+return;[\s\S]+GetClientRect\(Device\.m_hWnd/);
  assert.match(hw, /pDevice->CreateTexture2D\(&color, nullptr, &pBuffer\), "create-color"\);[\s\S]+CreateRenderTargetView\(pBuffer[\s\S]+CreateDepthStencilView\(pDepthStencil/);
  for (const file of [probe, backend]) {
    assert.doesNotMatch(file, /ZoneMCompactSurface/);
    assert.match(file, /extern void RequireZoneMOffscreen\(HRESULT result, const char\* stage\);/);
  }
  assert.match(probe, /if \(IsZoneMOffscreenWorker\(\)\)\s+{[\s\S]+capability-skipped"\);\s+return true;\s+}\s+HMODULE hD3D11/);
  assert.match(backend, /GetDeviceRemovedReason\(\), "device-removed"\);\s+return dsOK;[\s\S]+Present\(0, DXGI_PRESENT_TEST\)/);
  assert.match(backend, /!IsZoneMOffscreenWorker\(\) &&\n#endif\n\s+!Device.m_SecondViewport[\s\S]+m_pSwapChain->Present\(present_interval/);
  assert.match(backend, /IsZoneMOffscreenWorker\(\)\) return false;\s+#endif\s+if \(hTargetMon == NULL\)/);
  for (const source of [bus, render, combine])
    assert.match(source, /if \(IsZoneMOffscreenWorker\(\)\)[^\n]+GetZoneMOffscreenColor\(\);\s+else[^\n]+m_pSwapChain->GetBuffer/);
});

const event = (body) => `[13:11:04.120] ${marker} ${enginePin} ${body}\r\n`;
const software = (body) => `${softwareMarker} ${enginePin} warp ${body}\r\n`;
const complete = software('device-created software B100') + event('target 640 480') +
  '* [x-ray]: Starting Main Loop\r\n' + event('frame-end') +
  '* ZoneM worker: steady-state scene drawing and presentation disabled\r\n';

test('offline trace requires real WARP, a texture-backed frame, steady simulation and teardown', () => {
  const report = analyzeWorkerOffscreen(event('capability-skipped') + complete + event('target 800 600') + event('destroyed'));
  assert.equal(report.ready, true);
  assert.equal(report.smallSurface, false);
  const compact = event('small-surface') + complete.replace('640 480', '640 360');
  const reset = analyzeWorkerOffscreen(compact + event('small-surface') + event('target 640 360') + event('destroyed'));
  assert.equal(reset.ready && reset.smallSurface, true);
  assert.throws(() => analyzeWorkerOffscreen(compact + event('target 1280 720')), /compact target/);
  assert.throws(() => analyzeWorkerOffscreen(event('small-surface') + complete), /compact target/);
  assert.deepEqual(report.targets, [{ width: 640, height: 480 }, { width: 800, height: 600 }]);
  assert.equal(analyzeWorkerOffscreen(complete).ready, false);
  assert.equal(analyzeWorkerOffscreen(complete + event('failure device-removed 887A0005')).ready, false);
  assert.throws(() => analyzeWorkerOffscreen(software('chain-created windowed') + complete), /presenting/);
  assert.throws(() => analyzeWorkerOffscreen(software('capability-request warp-driver') + complete), /capability/);
  assert.throws(() => analyzeWorkerOffscreen(complete.replace('device-created software', 'device-created hardware')), /WARP/);
  assert.throws(() => analyzeWorkerOffscreen(complete + complete), /WARP/);
});
