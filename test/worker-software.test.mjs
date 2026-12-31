import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeWorkerSoftware } from '../harness/worker-software.mjs';
import { workerDx11Probe } from '../native/worker-dx11-probe.mjs';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';
import { workerPrecache } from '../native/worker-precache.mjs';
import { marker, softwareSources, workerSoftware } from '../native/worker-software.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (root, ...args) => execFileSync('git', ['--no-lazy-fetch', '-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

function directory(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-worker-software-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test('the pinned WARP patch composes after both optional startup experiments and leaves their files alone', {
  skip: !existsSync(reference) && 'Pinned local reference is unavailable.',
}, (t) => {
  const root = directory(t);
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').toString().trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  const sourcePaths = [...new Set([...workerSources, ...softwareSources, 'src/xrEngine/EngineAPI.cpp'])];
  for (const file of sourcePaths) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    const original = git(reference, 'show', `${enginePin}:${file}`).toString('latin1');
    writeFileSync(path, original.replace(/\r?\n/g, '\r\n'), 'latin1');
  }

  assert.throws(() => workerSoftware(root, { apply: true }), /Apply the existing/);
  workerMode(root, { apply: true });
  assert.equal(workerSoftware(root).applied, false);
  workerDx11Probe(root, { apply: true });
  workerPrecache(root, { apply: true });
  const before = new Map(sourcePaths.map((file) => [file, readFileSync(join(root, file), 'latin1')]));
  assert.throws(() => workerSoftware(reference, { apply: true }), /read-only/);
  assert.equal(workerSoftware(root).applied, false);
  const render = join(root, softwareSources[2]);
  writeFileSync(render, before.get(softwareSources[2]) + '\r\n// drift', 'latin1');
  assert.throws(() => workerSoftware(root, { apply: true }), /differs/);
  assert.equal(readFileSync(join(root, softwareSources[0]), 'latin1'), before.get(softwareSources[0]));
  writeFileSync(render, before.get(softwareSources[2]), 'latin1');
  const alias = join(root, 'linked-source');
  linkSync(render, alias);
  assert.throws(() => workerSoftware(root, { apply: true }), /Unsafe/);
  rmSync(alias);

  assert.equal(workerSoftware(root, { apply: true }).applied, true);
  for (const file of sourcePaths.filter((path) => !softwareSources.includes(path)))
    assert.equal(readFileSync(join(root, file), 'latin1'), before.get(file));
  const [hw, probe, renderer, gamma] = softwareSources.map((file) => {
    const text = readFileSync(join(root, file), 'latin1');
    assert.doesNotMatch(text, /(?<!\r)\n/);
    return text.replaceAll('\r\n', '\n');
  });
  assert.match(hw, /IsZoneMWorkerMode\(\) && GetEnvironmentVariableW\(L"ZONEM_WORKER_SOFTWARE", setting, 2\) == 1/);
  assert.match(hw, /EnumWarpAdapter\(IID_PPV_ARGS\(&m_pAdapter\)\);[\s\S]+m_SupportsVRR = false;[\s\S]+return;[\s\S]+SelectAdapterAndOutput\(MonitorFromWindow/);
  assert.match(hw, /D3D11CreateDevice\(\s+warp \? m_pAdapter : nullptr,\s+warp \? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE/);
  assert.match(hw, /actual.Flags & DXGI_ADAPTER_FLAG_SOFTWARE[\s\S]+actual.AdapterLuid.HighPart == selected.AdapterLuid.HighPart[\s\S]+actual.AdapterLuid.LowPart == selected.AdapterLuid.LowPart/);
  assert.match(hw, /CreateSwapChainForHwnd\(pDevice, m_hWnd, &sd, nullptr, nullptr, &m_pSwapChain\)/);
  assert.match(hw, /if \(!warp\)\s+{\s+IDXGISwapChain3\* swapchain3;/);
  assert.match(hw, /if \(!warp\) CHK_DX\(m_pSwapChain->ResizeTarget\(&mode\)\)/);
  assert.match(hw, /GetClientRect\(_hw->m_hWnd, &rect\)[\s\S]+vid_mode_token\[1\].name = nullptr;\s+return;\s+}\s+#endif\s+VERIFY\(_hw->m_pOutput\)/);
  assert.match(probe, /pD3D11CreateDeviceAndSwapChain\(NULL, warp \? D3D_DRIVER_TYPE_WARP : D3D_DRIVER_TYPE_HARDWARE/);
  assert.match(renderer, /if \(!IsZoneMWarpWorker\(\) && o.ssfx_core && o.dx10_msaa == 0\)\s+{\s+g_SLWrapper.SL_Init/);
  assert.match(gamma, /if \(IsZoneMWarpWorker\(\)\) return;[\s\S]+GetContainingOutput\(/);
});

const line = (mode, event) => `[15:20:01.049] ${marker} ${enginePin} ${mode} ${event}\r\n`;
const boot = '* [15:20:01.245]  [x-ray]: Starting Main Loop\r\n' +
  '* [15:20:04.232]  ZoneM worker: steady-state scene drawing and presentation disabled\r\n';
const warp = line('warp', 'adapter software no-output') + line('warp', 'device-request adapter-unknown') +
  line('warp', 'device-created software B100') + line('warp', 'chain-created windowed');
const control = line('control', 'device-request default-hardware') + line('control', 'device-created hardware B100') +
  line('control', 'chain-created windowed');

test('trace distinguishes temporary probes from the verified real adapter and chain', () => {
  const candidate = analyzeWorkerSoftware(line('warp', 'capability-request warp-driver') + warp + boot);
  assert.equal(candidate.ready, true);
  assert.equal(candidate.capabilityRequest, 'warp-driver');
  assert.equal(candidate.adapter, 'software');
  assert.equal(analyzeWorkerSoftware(warp + boot).capabilityRequest, null);
  assert.equal(analyzeWorkerSoftware(control + boot).ready, true);
  assert.equal(analyzeWorkerSoftware(control.replace('device-created hardware', 'device-created software') + boot).ready, false);
  assert.equal(analyzeWorkerSoftware(warp).ready, false);
  const failure = analyzeWorkerSoftware(warp + boot + line('warp', 'failure reset-windowed-required 80070057'));
  assert.equal(failure.ready, false);
  assert.deepEqual(failure.failure, { stage: 'reset-windowed-required', hresult: '80070057' });
  assert.throws(() => analyzeWorkerSoftware(warp.replace('device-created software', 'device-created hardware') + boot), /stage/);
  assert.throws(() => analyzeWorkerSoftware(warp + control + boot), /mixed/);
  assert.throws(() => analyzeWorkerSoftware(line('warp', 'device-request adapter-unknown')), /stage/);
});

test('the offline CLI gates real device and steady-worker evidence', (t) => {
  const root = directory(t);
  const log = join(root, 'engine.log');
  const cli = fileURLToPath(new URL('../harness/worker-software.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, [cli, log, '--require-ready'], { encoding: 'utf8', windowsHide: true });
  writeFileSync(log, warp + boot);
  assert.equal(run().status, 0);
  writeFileSync(log, warp);
  assert.equal(run().status, 1);
  writeFileSync(log, 'unrelated');
  assert.equal(run().status, 2);
});
